// Copyright 2026, Command Line Inc.
// SPDX-License-Identifier: Apache-2.0

import type { BlockNodeModel } from "@/app/block/blocktypes";
import { setBadge } from "@/app/store/badge";
import { getFileSubject } from "@/app/store/wps";
import { RpcApi } from "@/app/store/wshclientapi";
import { TabRpcClient } from "@/app/store/wshrpcutil";
import {
    fetchWaveFile,
    getApi,
    getOverrideConfigAtom,
    getSettingsKeyAtom,
    globalStore,
    isDev,
    openLink,
    WOS,
} from "@/store/global";
import * as services from "@/store/services";
import { PLATFORM } from "@/util/platformutil";
import { base64ToArray, fireAndForget } from "@/util/util";
import { FitAddon } from "@xterm/addon-fit";
import { SearchAddon } from "@xterm/addon-search";
import { SerializeAddon } from "@xterm/addon-serialize";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { WebglAddon } from "@xterm/addon-webgl";
import * as TermTypes from "@xterm/xterm";
import { Terminal } from "@xterm/xterm";
import debug from "debug";
import * as jotai from "jotai";
import { debounce } from "throttle-debounce";
import {
    markPanelReady,
    markPanelWaiting,
    PanelWaitingMaxMs,
} from "../../../moltenterm-shell/switch-layout/panel-ready"; // MOLTENTERM-PATCH (#2438)
import {
    nextTermCacheDelayMs,
    TermCacheBaseDelayMs,
    TermCacheSlowLogMs,
} from "../../../moltenterm-shell/term-cache-pace"; // MOLTENTERM-PATCH (#849)
import { defaultSelectionText, installTermCopy } from "../../../moltenterm-shell/term-copy/term-copy"; // MOLTENTERM-PATCH (#119)
import { makeTermLinkCallbacks } from "../../../moltenterm-shell/term-links/term-links"; // MOLTENTERM-PATCH (#2507)
import { clearSharedTextureAtlas, registerAtlasClearer } from "../../../moltenterm-shell/term-visibility/shared-atlas"; // MOLTENTERM-PATCH (#801)
import { ControllerSizeSync } from "../../../moltenterm-shell/term-visibility/term-controller-sync"; // MOLTENTERM-PATCH (#451)
import { TermFeed, termFetchRange } from "../../../moltenterm-shell/term-visibility/term-feed"; // MOLTENTERM-PATCH (#2750)
import { TermShowGate } from "../../../moltenterm-shell/term-visibility/term-show"; // MOLTENTERM-PATCH (#2685)
import { decideWebglLossRecovery } from "../../../moltenterm-shell/term-visibility/term-visibility"; // MOLTENTERM-PATCH (#290, #454)
import {
    loseWebglContext,
    TermWebglContexts,
    TermWebglGate,
} from "../../../moltenterm-shell/term-visibility/term-webgl"; // MOLTENTERM-PATCH (#2851)
import { onViewOnScreen, viewInTransit } from "../../../moltenterm-shell/term-visibility/view-transit"; // MOLTENTERM-PATCH (#2685)
import {
    bindTerminalAccessibility,
    localizeTerminalAccessibility,
    terminalScreenReaderEnabled,
} from "../../../moltenterm-shell/terminal-accessibility/model"; // MOLTENTERM-PATCH (#808)
import { isOffCarpet, offCarpetAtom } from "../../../moltenterm-shell/view360/offcarpet-model"; // MOLTENTERM-PATCH (#618)
import {
    handleOsc16162Command,
    handleOsc52Command,
    handleOsc7Command,
    isClaudeCodeCommand,
    type ShellIntegrationStatus,
} from "./osc-handlers";
import {
    bufferLinesToText,
    createTempFileFromBlob,
    extractAllClipboardData,
    normalizeCursorStyle,
    quoteForPosixShell,
    trimTerminalSelection,
} from "./termutil";

const dlog = debug("wave:termwrap");

const TermFileName = "term";
const TermCacheFileName = "cache:term:full";
const MinDataProcessedForCache = 100 * 1024;
export const SupportsImageInput = true;
const MaxRepaintTransactionMs = 2000;

// detect webgl support
function detectWebGLSupport(): boolean {
    try {
        const canvas = document.createElement("canvas");
        const ctx = canvas.getContext("webgl2");
        if (!ctx) {
            return false;
        }
        // MOLTENTERM-PATCH (#2851): the probe's context counts against the renderer's limit until it is collected
        ctx.getExtension("WEBGL_lose_context")?.loseContext();
        return true;
    } catch (e) {
        return false;
    }
}

export const WebGLSupported = detectWebGLSupport();
let loggedWebGL = false;
let webglGateSeq = 0; // MOLTENTERM-PATCH (#2851)

type TermWrapOptions = {
    keydownHandler?: (e: KeyboardEvent) => boolean;
    useWebGl?: boolean;
    sendDataHandler?: (data: string) => void;
    nodeModel?: BlockNodeModel;
};

export class TermWrap {
    tabId: string;
    blockId: string;
    ptyOffset: number;
    dataBytesProcessed: number;
    terminal: Terminal;
    connectElem: HTMLDivElement;
    fitAddon: FitAddon;
    searchAddon: SearchAddon;
    serializeAddon: SerializeAddon;
    mainFileSubject: SubjectWithRef<WSFileEventData>;
    loaded: boolean;
    heldData: Uint8Array[];
    handleResize_debounced: () => void;
    hasResized: boolean;
    multiInputCallback: (data: string) => void;
    sendDataHandler: (data: string) => void;
    onSearchResultsDidChange?: (result: { resultIndex: number; resultCount: number }) => void;
    toDispose: TermTypes.IDisposable[] = [];
    disposeAccessibility: () => void; // MOLTENTERM-PATCH (#808)
    webglAddon: WebglAddon | null = null;
    webglContextLossDisposable: TermTypes.IDisposable | null = null;
    webglEnabledAtom: jotai.PrimitiveAtom<boolean>;
    webglLossTimes: number[] = []; // MOLTENTERM-PATCH (#290)
    isDisposed: boolean = false; // MOLTENTERM-PATCH (#290)
    drawnTimer: ReturnType<typeof setTimeout> = null; // MOLTENTERM-PATCH (#2438)
    webglGate: TermWebglGate; // MOLTENTERM-PATCH (#454, #2851)
    controllerSizeSync: ControllerSizeSync; // MOLTENTERM-PATCH (#451)
    showGate: TermShowGate; // MOLTENTERM-PATCH (#2685)
    feed: TermFeed; // MOLTENTERM-PATCH (#2750)
    pasteActive: boolean = false;
    lastUpdated: number;
    promptMarkers: TermTypes.IMarker[] = [];
    shellIntegrationStatusAtom: jotai.PrimitiveAtom<ShellIntegrationStatus | null>;
    lastCommandAtom: jotai.PrimitiveAtom<string | null>;
    claudeCodeActiveAtom: jotai.PrimitiveAtom<boolean>;
    nodeModel: BlockNodeModel; // this can be null
    hoveredLinkUri: string | null = null;
    onLinkHover?: (uri: string | null, mouseX: number, mouseY: number) => void;

    // Paste deduplication
    // xterm.js paste() method triggers onData event, which can cause duplicate sends
    lastPasteData: string = "";
    lastPasteTime: number = 0;

    // dev only (for debugging)
    recentWrites: { idx: number; data: string; ts: number }[] = [];
    recentWritesCounter: number = 0;

    // for repaint transaction scrolling behavior
    lastClearScrollbackTs: number = 0;
    lastMode2026SetTs: number = 0;
    lastMode2026ResetTs: number = 0;
    inSyncTransaction: boolean = false;
    inRepaintTransaction: boolean = false;

    constructor(
        tabId: string,
        blockId: string,
        connectElem: HTMLDivElement,
        options: TermTypes.ITerminalOptions & TermTypes.ITerminalInitOnlyOptions,
        waveOptions: TermWrapOptions
    ) {
        this.loaded = false;
        this.tabId = tabId;
        this.blockId = blockId;
        this.sendDataHandler = waveOptions.sendDataHandler;
        this.nodeModel = waveOptions.nodeModel;
        this.ptyOffset = 0;
        this.dataBytesProcessed = 0;
        this.hasResized = false;
        // MOLTENTERM-PATCH (#451): the size reaches the controller only once the first resync created it
        this.controllerSizeSync = new ControllerSizeSync(
            () => this.resyncController("initial resize"),
            (termSize) => RpcApi.ControllerInputCommand(TabRpcClient, { blockid: this.blockId, termsize: termSize }),
            (e) => console.log("error sending terminal size", this.blockId, e)
        );
        // MOLTENTERM-PATCH (#290, #618, #2685): sizing and showing again, every path (term-show.ts)
        this.showGate = new TermShowGate({
            documentVisible: () => document.visibilityState === "visible",
            offCarpet: () => isOffCarpet(this.blockId),
            inTransit: () => viewInTransit(),
            disposed: () => this.isDisposed,
            measure: () => {
                const proposed = this.fitAddon.proposeDimensions();
                return {
                    elemWidth: this.connectElem.clientWidth,
                    elemHeight: this.connectElem.clientHeight,
                    proposedCols: proposed?.cols,
                    proposedRows: proposed?.rows,
                };
            },
            size: () => ({ cols: this.terminal.cols, rows: this.terminal.rows }),
            hasSized: () => this.hasResized,
            fit: () => this.fitAddon.fit(),
            sendSize: (termSize) => this.sendTermSize(termSize),
            repaint: () => this.repaintAll(),
            nextFrame: (fn) => window.requestAnimationFrame(fn),
            later: (fn, ms) => setTimeout(fn, ms),
        });
        // MOLTENTERM-PATCH (#2750): a hidden terminal hands xterm only what it can parse, then catches up (term-feed.ts)
        this.feed = new TermFeed({
            hidden: () => this.showGate.hidden(),
            disposed: () => this.isDisposed,
            write: (data, end, done) => {
                this.doTerminalWrite(data, end, true).then(done);
            },
            fetchFrom: async (offset) => {
                const { data, fileInfo } = await fetchWaveFile(this.getZoneId(), TermFileName, offset);
                return termFetchRange(offset, data, fileInfo);
            },
            redraw: () => this.showGate.askRedraw(),
            log: (line) => getApi().sendLog(`[#2750] terminal ${this.blockId}: ${line}`),
        });
        this.lastUpdated = Date.now();
        this.promptMarkers = [];
        this.shellIntegrationStatusAtom = jotai.atom(null) as jotai.PrimitiveAtom<ShellIntegrationStatus | null>;
        this.lastCommandAtom = jotai.atom(null) as jotai.PrimitiveAtom<string | null>;
        this.claudeCodeActiveAtom = jotai.atom(false);
        this.webglEnabledAtom = jotai.atom(false) as jotai.PrimitiveAtom<boolean>;
        // MOLTENTERM-PATCH (#808): enable accessibility before opening xterm, then update its live option.
        localizeTerminalAccessibility();
        // MOLTENTERM-PATCH (#2507): plain URLs and OSC 8 links share one handler; without linkHandler, xterm.js
        // activates OSC 8 links with a blocking window.confirm.
        const linkCallbacks = makeTermLinkCallbacks({
            platform: PLATFORM,
            open: (uri) => fireAndForget(() => openLink(uri)),
            hover: (uri, mouseX, mouseY) => {
                this.hoveredLinkUri = uri;
                this.onLinkHover?.(uri, mouseX, mouseY);
            },
            leave: () => {
                this.hoveredLinkUri = null;
                this.onLinkHover?.(null, 0, 0);
            },
        });
        this.terminal = new Terminal({
            ...options,
            screenReaderMode: terminalScreenReaderEnabled(),
            linkHandler: linkCallbacks,
        });
        this.fitAddon = new FitAddon();
        this.serializeAddon = new SerializeAddon();
        this.searchAddon = new SearchAddon();
        this.terminal.loadAddon(this.searchAddon);
        this.terminal.loadAddon(this.fitAddon);
        this.terminal.loadAddon(this.serializeAddon);
        this.terminal.loadAddon(
            new WebLinksAddon(linkCallbacks.activate, { hover: linkCallbacks.hover, leave: linkCallbacks.leave })
        );
        // MOLTENTERM-PATCH (#2851): only a terminal on screen holds a WebGL context (term-webgl.ts), and the contexts of
        // the window are capped
        this.webglGate = new TermWebglGate(
            {
                supported: () => WebGLSupported,
                budgetEnabled: () => globalStore.get(getSettingsKeyAtom("moltenterm:tabviewbudget")) !== false,
                documentVisible: () => document.visibilityState === "visible",
                offCarpet: () => isOffCarpet(this.blockId),
                disposed: () => this.isDisposed,
                loaded: () => this.webglAddon != null,
                load: () => this.loadWebglAddon(),
                unload: () => this.unloadWebglAddon(),
                granted: () => this.refitAfterRendererSwap(),
                later: (fn, ms) => {
                    const timer = setTimeout(fn, ms);
                    return () => clearTimeout(timer);
                },
            },
            TermWebglContexts,
            `${blockId}#${++webglGateSeq}`,
            WebGLSupported && !!waveOptions.useWebGl
        );
        this.webglGate.begin();
        // MOLTENTERM-PATCH (#801): another terminal's atlas clear resets this one's glyph model (shared-atlas.ts)
        this.toDispose.push({ dispose: registerAtlasClearer(() => this.resetSharedAtlasModel()) });
        // Register OSC handlers
        this.terminal.parser.registerOscHandler(7, (data: string) => {
            try {
                return handleOsc7Command(data, this.blockId, this.loaded);
            } catch (e) {
                console.error("[termwrap] osc 7 handler error", this.blockId, e);
                return false;
            }
        });
        this.terminal.parser.registerOscHandler(52, (data: string) => {
            try {
                return handleOsc52Command(data, this.blockId, this.loaded, this);
            } catch (e) {
                console.error("[termwrap] osc 52 handler error", this.blockId, e);
                return false;
            }
        });
        this.terminal.parser.registerOscHandler(16162, (data: string) => {
            try {
                return handleOsc16162Command(data, this.blockId, this.loaded, this);
            } catch (e) {
                console.error("[termwrap] osc 16162 handler error", this.blockId, e);
                return false;
            }
        });
        this.toDispose.push(
            this.terminal.parser.registerCsiHandler({ final: "J" }, (params) => {
                if (params == null || params.length < 1) {
                    return false;
                }
                if (params[0] === 3) {
                    this.lastClearScrollbackTs = Date.now();
                    if (this.inSyncTransaction) {
                        console.log("[termwrap] repaint transaction starting");
                        this.inRepaintTransaction = true;
                    }
                }
                return false;
            })
        );
        this.toDispose.push(
            this.terminal.parser.registerCsiHandler({ prefix: "?", final: "h" }, (params) => {
                if (params == null || params.length < 1) {
                    return false;
                }
                if (params[0] === 2026) {
                    this.lastMode2026SetTs = Date.now();
                    this.inSyncTransaction = true;
                }
                return false;
            })
        );
        this.toDispose.push(
            this.terminal.parser.registerCsiHandler({ prefix: "?", final: "l" }, (params) => {
                if (params == null || params.length < 1) {
                    return false;
                }
                if (params[0] === 2026) {
                    this.lastMode2026ResetTs = Date.now();
                    this.inSyncTransaction = false;
                    const wasRepaint = this.inRepaintTransaction;
                    this.inRepaintTransaction = false;
                    if (wasRepaint && Date.now() - this.lastClearScrollbackTs <= MaxRepaintTransactionMs) {
                        setTimeout(() => {
                            console.log("[termwrap] repaint transaction complete, scrolling to bottom");
                            this.terminal.scrollToBottom();
                        }, 20);
                    }
                }
                return false;
            })
        );
        this.toDispose.push(
            this.terminal.onBell(() => {
                if (!this.loaded) {
                    return true;
                }
                console.log("BEL received in terminal", this.blockId);
                const bellSoundEnabled =
                    globalStore.get(getOverrideConfigAtom(this.blockId, "term:bellsound")) ?? false;
                if (bellSoundEnabled) {
                    fireAndForget(() => RpcApi.ElectronSystemBellCommand(TabRpcClient, { route: "electron" }));
                }
                const bellIndicatorEnabled =
                    globalStore.get(getOverrideConfigAtom(this.blockId, "term:bellindicator")) ?? false;
                if (bellIndicatorEnabled) {
                    setBadge(this.blockId, { icon: "bell", color: "#fbbf24", priority: 1 });
                }
                return true;
            })
        );
        this.terminal.attachCustomKeyEventHandler((e: KeyboardEvent) => {
            if (!waveOptions.keydownHandler) {
                return true;
            }
            return waveOptions.keydownHandler(e);
        });
        this.connectElem = connectElem;
        this.mainFileSubject = null;
        this.heldData = [];
        this.handleResize_debounced = debounce(50, this.handleResize.bind(this));
        // MOLTENTERM-PATCH (#2438): a switch's frame keeps its domino until the terminal has drawn something.
        markPanelWaiting(this.connectElem);
        this.drawnTimer = setTimeout(() => this.noteDrawn(), PanelWaitingMaxMs);
        this.terminal.open(this.connectElem);
        this.disposeAccessibility = bindTerminalAccessibility(this.terminal); // MOLTENTERM-PATCH (#808)
        // MOLTENTERM-PATCH (#119): clean copy in agent terminals and links to the files a terminal mentions.
        this.toDispose.push(...installTermCopy(this));

        const dragoverHandler = (e: DragEvent) => {
            e.preventDefault();
            if (e.dataTransfer) {
                e.dataTransfer.dropEffect = "copy";
            }
        };
        const dropHandler = (e: DragEvent) => {
            e.preventDefault();
            if (!e.dataTransfer || e.dataTransfer.files.length === 0) {
                return;
            }
            const paths: string[] = [];
            for (let i = 0; i < e.dataTransfer.files.length; i++) {
                const file = e.dataTransfer.files[i];
                const filePath = getApi().getPathForFile(file);
                if (filePath) {
                    paths.push(quoteForPosixShell(filePath));
                }
            }
            if (paths.length > 0) {
                this.terminal.paste(paths.join(" ") + " ");
            }
        };
        this.connectElem.addEventListener("dragover", dragoverHandler);
        this.connectElem.addEventListener("drop", dropHandler);
        this.toDispose.push({
            dispose: () => {
                this.connectElem.removeEventListener("dragover", dragoverHandler);
                this.connectElem.removeEventListener("drop", dropHandler);
            },
        });
        this.handleResize();
        this.webglGate.sync(); // MOLTENTERM-PATCH (#2851): the first fit is measured, a terminal made off screen lets go
        // MOLTENTERM-PATCH (#290): a terminal shown again is repainted in full and takes the size it gained while hidden
        const visibilityHandler = () => this.handleVisibilityChange();
        document.addEventListener("visibilitychange", visibilityHandler);
        this.toDispose.push({
            dispose: () => document.removeEventListener("visibilitychange", visibilityHandler),
        });
        // MOLTENTERM-PATCH (#618): off-screen on the carpet counts as hidden; back on it, the same full repaint
        const offCarpet = offCarpetAtom(this.blockId);
        const unsubOffCarpet = globalStore.sub(offCarpet, () => {
            this.webglGate.sync(); // MOLTENTERM-PATCH (#2851): off the carpet the context goes back, on it it is made again first
            if (!globalStore.get(offCarpet)) {
                this.handleShownAgain();
            }
        });
        this.toDispose.push({ dispose: unsubOffCarpet });
        // MOLTENTERM-PATCH (#2685): main put the view on screen (a switch's end, a new view or the spare shown)
        this.toDispose.push({ dispose: onViewOnScreen(() => this.handleShownAgain()) });
        const pasteHandler = this.pasteHandler.bind(this);
        this.connectElem.addEventListener("paste", pasteHandler, true);
        this.toDispose.push({
            dispose: () => {
                this.connectElem.removeEventListener("paste", pasteHandler, true);
            },
        });
        this.webglGate.documentChanged(); // MOLTENTERM-PATCH (#2851): a view born hidden gives its context back too
    }

    getZoneId(): string {
        return this.blockId;
    }

    setCursorStyle(cursorStyle: string) {
        this.terminal.options.cursorStyle = normalizeCursorStyle(cursorStyle);
    }

    setCursorBlink(cursorBlink: boolean) {
        this.terminal.options.cursorBlink = cursorBlink ?? false;
    }

    // MOLTENTERM-PATCH (#2851): what the terminal asks for; the renderer it has follows the screen and the cap of
    // contexts (term-webgl.ts), so "webgl" on a terminal off screen takes effect when it is shown
    setTermRenderer(renderer: "webgl" | "dom") {
        this.webglGate.setWanted(renderer === "webgl");
    }

    // MOLTENTERM-PATCH (#2851): the gate's load
    loadWebglAddon(): boolean {
        const addon = new WebglAddon();
        const lossSub = addon.onContextLoss(() => {
            this.handleWebglContextLoss(); // MOLTENTERM-PATCH (#290)
        });
        try {
            this.terminal.loadAddon(addon);
        } catch (e) {
            console.log("[termwrap] webgl renderer not made", this.blockId, e);
            lossSub.dispose();
            try {
                addon.dispose();
            } catch (_) {
                /* nothing */
            }
            loseWebglContext(addon);
            return false;
        }
        this.webglContextLossDisposable = lossSub;
        this.webglAddon = addon;
        globalStore.set(this.webglEnabledAtom, true);
        if (!loggedWebGL) {
            console.log("loaded webgl!");
            loggedWebGL = true;
        }
        if (this.terminal.element != null && this.terminal.rows > 0) {
            this.terminal.refresh(0, this.terminal.rows - 1);
        }
        return true;
    }

    // MOLTENTERM-PATCH (#2851): the gate's unload
    unloadWebglAddon() {
        const addon = this.webglAddon;
        if (addon == null) {
            return;
        }
        this.webglContextLossDisposable?.dispose();
        this.webglContextLossDisposable = null;
        this.webglAddon = null;
        globalStore.set(this.webglEnabledAtom, false);
        addon.dispose();
        loseWebglContext(addon);
    }

    getTermRenderer(): "webgl" | "dom" {
        return this.webglAddon != null ? "webgl" : "dom";
    }

    isWebGlEnabled(): boolean {
        return this.webglAddon != null;
    }

    async initTerminal() {
        const copyOnSelectAtom = getSettingsKeyAtom("term:copyonselect");
        const trimTrailingWhitespaceAtom = getSettingsKeyAtom("term:trimtrailingwhitespace");
        this.toDispose.push(this.terminal.onData(this.handleTermData.bind(this)));
        this.toDispose.push(
            this.terminal.onSelectionChange(
                debounce(50, () => {
                    if (!globalStore.get(copyOnSelectAtom)) {
                        return;
                    }
                    // Don't copy-on-select when the search bar has focus — navigating
                    // search results changes the terminal selection programmatically.
                    const active = document.activeElement;
                    if (active != null && active.closest(".search-container") != null) {
                        return;
                    }
                    // MOLTENTERM-PATCH (#119): copy-on-select copies clean in agent terminals, like Cmd+C.
                    let selectedText = defaultSelectionText(this) || this.terminal.getSelection();
                    if (selectedText.length > 0) {
                        if (globalStore.get(trimTrailingWhitespaceAtom) !== false) {
                            selectedText = trimTerminalSelection(selectedText);
                        }
                        navigator.clipboard.writeText(selectedText);
                    }
                })
            )
        );
        if (this.onSearchResultsDidChange != null) {
            this.toDispose.push(this.searchAddon.onDidChangeResults(this.onSearchResultsDidChange.bind(this)));
        }

        this.mainFileSubject = getFileSubject(this.getZoneId(), TermFileName);
        this.mainFileSubject.subscribe(this.handleNewFileSubjectData.bind(this));

        try {
            const rtInfo = await RpcApi.GetRTInfoCommand(TabRpcClient, {
                oref: WOS.makeORef("block", this.blockId),
            });
            let shellState: ShellIntegrationStatus = null;

            if (rtInfo && rtInfo["shell:integration"]) {
                shellState = rtInfo["shell:state"] as ShellIntegrationStatus;
                globalStore.set(this.shellIntegrationStatusAtom, shellState || null);
            } else {
                globalStore.set(this.shellIntegrationStatusAtom, null);
            }

            const lastCmd = rtInfo ? rtInfo["shell:lastcmd"] : null;
            const isCC = shellState === "running-command" && isClaudeCodeCommand(lastCmd);
            globalStore.set(this.lastCommandAtom, lastCmd || null);
            globalStore.set(this.claudeCodeActiveAtom, isCC);
        } catch (e) {
            console.log("Error loading runtime info:", e);
        }

        try {
            await this.loadInitialTerminalData();
        } catch (e) {
            this.noteDrawn(); // MOLTENTERM-PATCH (#2438): nothing to restore, nothing to wait for
            throw e;
        } finally {
            this.loaded = true;
        }
        this.runProcessIdleTimeout();
    }

    dispose() {
        this.isDisposed = true; // MOLTENTERM-PATCH (#290)
        this.disposeAccessibility?.(); // MOLTENTERM-PATCH (#808): detach before xterm is disposed.
        this.webglGate.dispose(); // MOLTENTERM-PATCH (#454, #2851)
        clearTimeout(this.drawnTimer); // MOLTENTERM-PATCH (#2438)
        this.promptMarkers.forEach((marker) => {
            try {
                marker.dispose();
            } catch (_) {
                /* nothing */
            }
        });
        this.promptMarkers = [];
        this.webglContextLossDisposable?.dispose();
        this.webglContextLossDisposable = null;
        const webglAddon = this.webglAddon;
        this.terminal.dispose();
        loseWebglContext(webglAddon); // MOLTENTERM-PATCH (#2851): the context goes back now, not when it is collected
        this.toDispose.forEach((d) => {
            try {
                d.dispose();
            } catch (_) {
                /* nothing */
            }
        });
        this.mainFileSubject.release();
    }

    handleTermData(data: string) {
        if (!this.loaded) {
            return;
        }

        this.sendDataHandler?.(data);
        this.multiInputCallback?.(data);
    }

    addFocusListener(focusFn: () => void) {
        this.terminal.textarea.addEventListener("focus", focusFn);
    }

    handleNewFileSubjectData(msg: WSFileEventData) {
        if (msg.fileop == "truncate") {
            this.terminal.clear();
            this.heldData = [];
            this.feed.start(0); // MOLTENTERM-PATCH (#2750)
        } else if (msg.fileop == "append") {
            const decodedData = base64ToArray(msg.data64);
            if (this.loaded) {
                this.feed.receive(decodedData); // MOLTENTERM-PATCH (#2750)
            } else {
                this.heldData.push(decodedData);
            }
        } else {
            console.log("bad fileop for terminal", msg);
            return;
        }
    }

    // MOLTENTERM-PATCH (#2750): countData marks output to save in the cache; a restored save is not
    doTerminalWrite(
        data: string | Uint8Array,
        setPtyOffset?: number,
        countData: boolean = setPtyOffset == null
    ): Promise<void> {
        if (isDev() && this.loaded) {
            const dataStr = data instanceof Uint8Array ? new TextDecoder().decode(data) : data;
            this.recentWrites.push({ idx: this.recentWritesCounter++, ts: Date.now(), data: dataStr });
            if (this.recentWrites.length > 50) {
                this.recentWrites.shift();
            }
        }
        let resolve: () => void = null;
        const prtn = new Promise<void>((presolve, _) => {
            resolve = presolve;
        });
        this.terminal.write(data, () => {
            if (setPtyOffset != null) {
                this.ptyOffset = setPtyOffset;
            } else {
                this.ptyOffset += data.length;
            }
            if (countData) {
                this.dataBytesProcessed += data.length;
            }
            this.lastUpdated = Date.now();
            if (data.length > 0) {
                this.noteDrawn(); // MOLTENTERM-PATCH (#2438): restored scrollback or first output
            }
            resolve();
        });
        return prtn;
    }

    // MOLTENTERM-PATCH (#2438): the terminal's content is there (panel-ready.ts).
    noteDrawn() {
        clearTimeout(this.drawnTimer);
        this.drawnTimer = null;
        markPanelReady(this.connectElem);
    }

    async loadInitialTerminalData(): Promise<void> {
        const startTs = Date.now();
        const zoneId = this.getZoneId();
        const { data: cacheData, fileInfo: cacheFile } = await fetchWaveFile(zoneId, TermCacheFileName);
        let ptyOffset = 0;
        if (cacheFile != null) {
            ptyOffset = cacheFile.meta["ptyoffset"] ?? 0;
            if (cacheData.byteLength > 0) {
                const curTermSize: TermSize = { rows: this.terminal.rows, cols: this.terminal.cols };
                const fileTermSize: TermSize = cacheFile.meta["termsize"];
                let didResize = false;
                if (
                    fileTermSize != null &&
                    (fileTermSize.rows != curTermSize.rows || fileTermSize.cols != curTermSize.cols)
                ) {
                    console.log("terminal restore size mismatch, temp resize", fileTermSize, curTermSize);
                    this.terminal.resize(fileTermSize.cols, fileTermSize.rows);
                    didResize = true;
                }
                // MOLTENTERM-PATCH (#2750): the save is laid out at its own size before the terminal is resized back
                await this.doTerminalWrite(cacheData, ptyOffset);
                if (didResize) {
                    this.terminal.resize(curTermSize.cols, curTermSize.rows);
                }
            }
        }
        const { data: mainData, fileInfo: mainFile } = await fetchWaveFile(zoneId, TermFileName, ptyOffset);
        console.log(
            `terminal loaded cachefile:${cacheData?.byteLength ?? 0} main:${mainData?.byteLength ?? 0} bytes, ${Date.now() - startTs}ms`
        );
        // MOLTENTERM-PATCH (#2750): a save older than what wavesrv keeps lost the bytes in between (term-feed.ts)
        if (mainFile != null) {
            await this.feed.restore(ptyOffset, termFetchRange(ptyOffset, mainData, mainFile));
        } else {
            this.feed.start(ptyOffset);
        }
    }

    async resyncController(reason: string) {
        dlog("resync controller", this.blockId, reason);
        const rtOpts: RuntimeOpts = { termsize: { rows: this.terminal.rows, cols: this.terminal.cols } };
        try {
            await RpcApi.ControllerResyncCommand(TabRpcClient, {
                tabid: this.tabId,
                blockid: this.blockId,
                rtopts: rtOpts,
            });
        } catch (e) {
            console.log(`error controller resync (${reason})`, this.blockId, e);
        }
    }

    handleResize() {
        this.showGate.resize(); // MOLTENTERM-PATCH (#290, #2685): the PTY never gets a size the user did not choose
    }

    // MOLTENTERM-PATCH (#451, #2685): termSize is null for the first sync of a size that did not change; the controller
    // is resynced before any size (term-controller-sync.ts)
    sendTermSize(termSize: TermSize) {
        if (termSize != null) {
            console.log("[termwrap] resize", `${termSize.rows}x${termSize.cols}`);
        }
        dlog("resize", `${this.terminal.rows}x${this.terminal.cols}`, this.hasResized);
        this.hasResized = true;
        fireAndForget(() => this.controllerSizeSync.sync(termSize));
    }

    // MOLTENTERM-PATCH (#290)
    handleVisibilityChange() {
        this.webglGate.documentChanged(); // MOLTENTERM-PATCH (#454, #2851): hidden, the context goes after a while; shown, it is back first
        if (document.visibilityState !== "visible" || this.isDisposed) {
            return;
        }
        this.handleShownAgain(); // MOLTENTERM-PATCH (#618)
    }

    // MOLTENTERM-PATCH (#290, #618, #2685): the document shown again, the terminal back in view on the carpet, or the
    // view put on screen by main at the end of a switch
    handleShownAgain() {
        this.showGate.shown();
        fireAndForget(() => this.feed.shown()); // MOLTENTERM-PATCH (#2750): output held back while hidden catches up
    }

    // MOLTENTERM-PATCH (#290): a terminal that sat hidden can keep a stale or half-drawn frame (the compositor or the GPU
    // dropped it); xterm only redraws rows it knows changed, so the whole viewport and the glyph atlas are rebuilt.
    repaintAll() {
        if (this.isDisposed || document.visibilityState !== "visible" || this.terminal.rows <= 0) {
            return;
        }
        // MOLTENTERM-PATCH (#801): the atlas is shared with the other WebGL terminals, so they all redraw with it
        if (this.webglAddon != null) {
            clearSharedTextureAtlas();
        }
        this.terminal.refresh(0, this.terminal.rows - 1);
    }

    // MOLTENTERM-PATCH (#801): the first call empties the shared atlas; on an empty one, xterm only drops this
    // terminal's cached glyph positions and redraws every row, which is what every other terminal needs
    resetSharedAtlasModel() {
        if (this.isDisposed || this.webglAddon == null || this.terminal.rows <= 0) {
            return;
        }
        this.webglAddon.clearTextureAtlas();
        this.terminal.refresh(0, this.terminal.rows - 1);
    }

    // MOLTENTERM-PATCH (#290): the GPU took the context back; try WebGL again, then settle on the DOM renderer.
    handleWebglContextLoss() {
        const recovery = decideWebglLossRecovery(this.webglLossTimes, Date.now());
        this.webglLossTimes = recovery.losses;
        console.log("[termwrap] webgl context lost", this.blockId, recovery.action);
        if (recovery.action === "recreate") {
            this.webglGate.reload(); // MOLTENTERM-PATCH (#2851): a terminal off screen takes its new context when shown
        } else {
            this.webglGate.setWanted(false);
        }
        this.refitAfterRendererSwap();
    }

    // MOLTENTERM-PATCH (#2851): a terminal that was on screen without a context got one, or lost its own and has another
    refitAfterRendererSwap() {
        // cell metrics belong to the renderer, so the size is fitted again once the new one has measured them
        window.requestAnimationFrame(() => {
            if (this.isDisposed) {
                return;
            }
            this.handleResize();
            this.repaintAll();
        });
    }

    // MOLTENTERM-PATCH (#849): returns what the save cost, which paces the next one (term-cache-pace.ts)
    processAndCacheData(): number {
        if (this.dataBytesProcessed < MinDataProcessedForCache) {
            return 0;
        }
        const start = performance.now();
        const serializedOutput = this.serializeAddon.serialize();
        const took = performance.now() - start;
        const termSize: TermSize = { rows: this.terminal.rows, cols: this.terminal.cols };
        console.log("idle timeout term", this.dataBytesProcessed, serializedOutput.length, termSize);
        if (took >= TermCacheSlowLogMs) {
            getApi().sendLog(
                `hang: terminal ${this.blockId.slice(0, 8)} cache save took ${Math.round(took)} ms (${serializedOutput.length} chars)`
            );
        }
        fireAndForget(() =>
            services.BlockService.SaveTerminalState(this.blockId, serializedOutput, "full", this.ptyOffset, termSize)
        );
        this.dataBytesProcessed = 0;
        return took;
    }

    runProcessIdleTimeout(delayMs: number = TermCacheBaseDelayMs) {
        setTimeout(() => {
            window.requestIdleCallback(() => {
                const took = this.processAndCacheData();
                this.runProcessIdleTimeout(nextTermCacheDelayMs(took)); // MOLTENTERM-PATCH (#849)
            });
        }, delayMs);
    }

    async pasteHandler(e?: ClipboardEvent): Promise<void> {
        this.pasteActive = true;
        e?.preventDefault();
        e?.stopPropagation();

        try {
            const clipboardData = await extractAllClipboardData(e);
            let firstImage = true;
            for (const data of clipboardData) {
                if (data.image && SupportsImageInput) {
                    if (!firstImage) {
                        await new Promise((r) => setTimeout(r, 150));
                    }
                    const tempPath = await createTempFileFromBlob(data.image);
                    this.terminal.paste(tempPath + " ");
                    firstImage = false;
                }
                if (data.text) {
                    this.terminal.paste(data.text);
                }
            }
        } catch (err) {
            console.error("Paste error:", err);
        } finally {
            setTimeout(() => {
                this.pasteActive = false;
            }, 30);
        }
    }

    getScrollbackContent(): string {
        if (!this.terminal) {
            return "";
        }
        const buffer = this.terminal.buffer.active;
        const lines = bufferLinesToText(buffer, 0, buffer.length);
        return lines.join("\n");
    }
}
