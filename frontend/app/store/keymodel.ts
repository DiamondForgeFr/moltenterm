// Copyright 2026, Command Line Inc.
// SPDX-License-Identifier: Apache-2.0

import { WaveAIModel } from "@/app/aipanel/waveai-model";
import { FocusManager } from "@/app/store/focusManager";
import {
    atoms,
    getAllBlockComponentModels,
    getApi,
    getBlockComponentModel,
    getFocusedBlockId,
    getSettingsKeyAtom,
    globalStore,
    recordTEvent,
    refocusNode,
    replaceBlock,
    WOS,
} from "@/app/store/global";
import { getActiveTabModel } from "@/app/store/tab-model";
import { WorkspaceLayoutModel } from "@/app/workspace/workspace-layout-model";
import { deleteLayoutModelForTab, getLayoutModelForStaticTab, NavigateDirection } from "@/layout/index";
import * as keyutil from "@/util/keyutil";
import { MoltentermNoAI } from "@/util/moltenterm-noai"; // MOLTENTERM-PATCH (#25)
import { isMacOS, isWindows } from "@/util/platformutil"; // MOLTENTERM-PATCH (#1722): isMacOS
import { CHORD_TIMEOUT } from "@/util/sharedconst";
import { fireAndForget } from "@/util/util";
import * as jotai from "jotai";
import { registerBrowserHistoryKeys, windowHistoryKey } from "../../moltenterm-shell/browser/browser-history-window"; // MOLTENTERM-PATCH (#1744)
import { blockIdOfPage, browserPageKeys, routeBrowserPageKey } from "../../moltenterm-shell/browser/browser-keys"; // MOLTENTERM-PATCH (#1722, #1742)
import { registerEqualizeKeys } from "../../moltenterm-shell/equalize/equalize-actions"; // MOLTENTERM-PATCH (#825)
import { visibleTabIds } from "../../moltenterm-shell/hidden-tabs"; // MOLTENTERM-PATCH (#758)
import { modalHoldsFocus } from "../../moltenterm-shell/modal-open"; // MOLTENTERM-PATCH (#2899)
import { openNewPanel } from "../../moltenterm-shell/newpanel/new-panel"; // MOLTENTERM-PATCH (#1241)
import { placementFallbackBlockId, runWithKeyOrigin } from "../../moltenterm-shell/newpanel/new-panel-focus"; // MOLTENTERM-PATCH (#1742, #1759)
import { installPointerTracker } from "../../moltenterm-shell/newpanel/pointer-tracker"; // MOLTENTERM-PATCH (#1241)
import { openNewView, registerNewViewKeys } from "../../moltenterm-shell/newview/new-view"; // MOLTENTERM-PATCH (#1232)
import { registerCommandPaletteKeys } from "../../moltenterm-shell/palette/palette-keys"; // MOLTENTERM-PATCH (#111)
import { recordPaneClose, reopenKeys, reopenLastClosed } from "../../moltenterm-shell/reopen/reopen-store"; // MOLTENTERM-PATCH (#512)
import { stepFind } from "../../moltenterm-shell/shortcuts/find-step"; // MOLTENTERM-PATCH (#1759)
import { stepPanel } from "../../moltenterm-shell/shortcuts/panel-step"; // MOLTENTERM-PATCH (#1759)
import { openNewPrivatePage } from "../../moltenterm-shell/browser/private-page-open"; // MOLTENTERM-PATCH (#2727)
import { registerWindowKeys } from "../../moltenterm-shell/shortcuts/window-keys"; // MOLTENTERM-PATCH (#1759)
import { keyboardFocusInTerminalOrEditor } from "../../moltenterm-shell/shortcuts/window-keys-focus"; // MOLTENTERM-PATCH (#1759)
import { conversationInFront } from "../../moltenterm-shell/conversation/look-focus"; // MOLTENTERM-PATCH (#3068)
import { dispatchKeyToBlock, registerConversationKeys } from "../../moltenterm-shell/conversation/look-keys"; // MOLTENTERM-PATCH (#3068)
import { registerSidebarKeys } from "../../moltenterm-shell/sidebar/sidebar-keys"; // MOLTENTERM-PATCH (#1183)
import { openTopFieldFromKey, registerTopFieldKeys } from "../../moltenterm-shell/sidebar/top-field-store"; // MOLTENTERM-PATCH (#1187, #1759)
import {
    announceClosedViews,
    ClosedKindCleared,
    ClosedKindView,
    pinnedViewKeepsTab,
} from "../../moltenterm-shell/sidebar/view-pins-store"; // MOLTENTERM-PATCH (#1185, #1345)
import { splitFocusedPanel } from "../../moltenterm-shell/split/split"; // MOLTENTERM-PATCH (#370)
import { newTerminalBlockDef } from "../../moltenterm-shell/split/split-model"; // MOLTENTERM-PATCH (#1839)
import { enterSplitPlacementFocused } from "../../moltenterm-shell/split/split-place"; // MOLTENTERM-PATCH (#677)
import { registerCarpetKeys } from "../../moltenterm-shell/view360/carpet-keys"; // MOLTENTERM-PATCH (#617)
import { revealPanelOnCarpet } from "../../moltenterm-shell/view360/carpet-reveal"; // MOLTENTERM-PATCH (#747)
import { closeTabAskingFirst, interceptTerminalClose } from "../../moltenterm-shell/worktree-close"; // MOLTENTERM-PATCH (#114, #134, #489)
import { modalsModel } from "./modalmodel";
import { isBuilderWindow, isTabWindow } from "./windowtype";

type KeyHandler = (event: WaveKeyboardEvent) => boolean;

const simpleControlShiftAtom = jotai.atom(false);
const globalKeyMap = new Map<string, (waveEvent: WaveKeyboardEvent) => boolean>();
const globalChordMap = new Map<string, Map<string, KeyHandler>>();
let globalKeybindingsDisabled = false;

// track current chord state and timeout (for resetting)
let activeChord: string | null = null;
let chordTimeout: NodeJS.Timeout = null;

function resetChord() {
    activeChord = null;
    if (chordTimeout) {
        clearTimeout(chordTimeout);
        chordTimeout = null;
    }
}

function setActiveChord(activeChordArg: string) {
    getApi().setKeyboardChordMode();
    if (chordTimeout) {
        clearTimeout(chordTimeout);
    }
    activeChord = activeChordArg;
    chordTimeout = setTimeout(() => resetChord(), CHORD_TIMEOUT);
}

export function keyboardMouseDownHandler(e: MouseEvent) {
    if (!e.ctrlKey || !e.shiftKey) {
        unsetControlShift();
    }
}

function getFocusedBlockInStaticTab(): string {
    const layoutModel = getLayoutModelForStaticTab();
    const focusedNode = globalStore.get(layoutModel.focusedNode);
    return focusedNode.data?.blockId;
}

function getSimpleControlShiftAtom() {
    return simpleControlShiftAtom;
}

function setControlShift() {
    globalStore.set(simpleControlShiftAtom, true);
    const disableDisplay = globalStore.get(getSettingsKeyAtom("app:disablectrlshiftdisplay"));
    if (!disableDisplay) {
        setTimeout(() => {
            const simpleState = globalStore.get(simpleControlShiftAtom);
            if (simpleState) {
                globalStore.set(atoms.controlShiftDelayAtom, true);
            }
        }, 400);
    }
}

function unsetControlShift() {
    globalStore.set(simpleControlShiftAtom, false);
    globalStore.set(atoms.controlShiftDelayAtom, false);
}

function disableGlobalKeybindings() {
    globalKeybindingsDisabled = true;
}

function enableGlobalKeybindings() {
    globalKeybindingsDisabled = false;
}

function shouldDispatchToBlock(e: WaveKeyboardEvent): boolean {
    if (globalStore.get(atoms.modalOpen)) {
        return false;
    }
    // MOLTENTERM-PATCH (#2899): the focus is in one of our modals (a button of its own is no input), so the key is not
    // the focused panel's: Enter on a dialog's button opened a file of the panel behind it.
    if (modalHoldsFocus()) {
        return false;
    }
    const activeElem = document.activeElement;
    if (activeElem != null && activeElem instanceof HTMLElement) {
        if (activeElem.tagName == "INPUT" || activeElem.tagName == "TEXTAREA" || activeElem.contentEditable == "true") {
            if (activeElem.classList.contains("dummy-focus") || activeElem.classList.contains("dummy")) {
                return true;
            }
            if (keyutil.isInputEvent(e)) {
                return false;
            }
            return true;
        }
    }
    return true;
}

function getStaticTabBlockCount(): number {
    const tabId = globalStore.get(atoms.staticTabId);
    const tabORef = WOS.makeORef("tab", tabId);
    const tabAtom = WOS.getWaveObjectAtom<Tab>(tabORef);
    const tabData = globalStore.get(tabAtom);
    return tabData?.blockids?.length ?? 0;
}

function simpleCloseStaticTab() {
    const workspaceId = globalStore.get(atoms.workspaceId);
    const tabId = globalStore.get(atoms.staticTabId);
    const confirmClose = globalStore.get(getSettingsKeyAtom("tab:confirmclose")) ?? false;
    // MOLTENTERM-PATCH (#134, #489): a tab holding terminals linked to worktrees, or in which something runs, asks once
    // for all of them
    // MOLTENTERM-PATCH (#1760): a pinned view closes in every project of the workspace: the toast counts the views
    let closedCount = 1;
    closeTabAskingFirst(getApi().closeTab, workspaceId, tabId, confirmClose, {
        closed: (count) => {
            closedCount = count;
        },
    })
        .then((didClose) => {
            if (didClose) {
                deleteLayoutModelForTab(tabId);
                // MOLTENTERM-PATCH (#1345): the view now on screen says so with Undo, so Cmd+Z after Cmd+W reopens it
                return announceClosedViews(
                    workspaceId,
                    closedCount,
                    closedCount > 1 ? ClosedKindCleared : ClosedKindView
                );
            }
        })
        .catch((e) => {
            console.log("error closing tab", e);
        });
}

function uxCloseBlock(blockId: string) {
    // MOLTENTERM-PATCH (#114, #489): a terminal linked to a worktree asks first (remove, keep or cancel), one in which
    // something runs asks too (close anyway or cancel), then closes here again
    if (interceptTerminalClose(blockId, () => uxCloseBlock(blockId))) {
        return;
    }
    const workspaceLayoutModel = WorkspaceLayoutModel.getInstance();
    const isAIPanelOpen = workspaceLayoutModel.getAIPanelVisible();
    if (isAIPanelOpen && getStaticTabBlockCount() === 1) {
        const aiModel = WaveAIModel.getInstance();
        const shouldSwitchToAI = !globalStore.get(aiModel.isChatEmptyAtom) || aiModel.hasNonEmptyInput();
        if (shouldSwitchToAI) {
            replaceBlock(blockId, { meta: { view: "launcher" } }, false);
            setTimeout(() => WaveAIModel.getInstance().focusInput(), 50);
            return;
        }
    }

    const blockAtom = WOS.getWaveObjectAtom<Block>(WOS.makeORef("block", blockId));
    const blockData = globalStore.get(blockAtom);
    const isAIFileDiff = blockData?.meta?.view === "aifilediff";

    // If this is the last block, closing it will close the tab — route through simpleCloseStaticTab
    // so the tab:confirmclose setting is respected.
    // MOLTENTERM-PATCH (#1185): a pinned view keeps its tab, empty (FR-SHELL-081)
    if (getStaticTabBlockCount() === 1 && !pinnedViewKeepsTab(globalStore.get(atoms.staticTabId))) {
        simpleCloseStaticTab();
        return;
    }

    const layoutModel = getLayoutModelForStaticTab();
    const node = layoutModel.getNodeByBlockId(blockId);
    if (node) {
        layoutModel.moltenView360?.planClose(blockId); // MOLTENTERM-PATCH (#1415): the neighbour tab takes the freed place
        // MOLTENTERM-PATCH (#512): wavesrv keeps the pane before it goes, for Cmd+Shift+T
        fireAndForget(async () => {
            await recordPaneClose(blockId);
            await layoutModel.closeNode(node.id);
        });

        if (isAIFileDiff && isAIPanelOpen) {
            setTimeout(() => WaveAIModel.getInstance().focusInput(), 50);
        }
    }
}

function genericClose() {
    const focusType = FocusManager.getInstance().getFocusType();
    if (focusType === "waveai") {
        WorkspaceLayoutModel.getInstance().setAIPanelVisible(false);
        return;
    }
    // MOLTENTERM-PATCH (#114, #489): as uxCloseBlock, for the focused terminal, before anything replaces or closes it
    const closingBlockId = getFocusedBlockId();
    if (interceptTerminalClose(closingBlockId, () => uxCloseBlock(closingBlockId))) {
        return;
    }

    const workspaceLayoutModel = WorkspaceLayoutModel.getInstance();
    const isAIPanelOpen = workspaceLayoutModel.getAIPanelVisible();
    if (isAIPanelOpen && getStaticTabBlockCount() === 1) {
        const aiModel = WaveAIModel.getInstance();
        const shouldSwitchToAI = !globalStore.get(aiModel.isChatEmptyAtom) || aiModel.hasNonEmptyInput();
        if (shouldSwitchToAI) {
            const layoutModel = getLayoutModelForStaticTab();
            const focusedNode = globalStore.get(layoutModel.focusedNode);
            if (focusedNode) {
                replaceBlock(focusedNode.data.blockId, { meta: { view: "launcher" } }, false);
                setTimeout(() => WaveAIModel.getInstance().focusInput(), 50);
                return;
            }
        }
    }
    const blockCount = getStaticTabBlockCount();
    if (blockCount === 0) {
        simpleCloseStaticTab();
        return;
    }

    // If this is the last block, closing it will close the tab — route through simpleCloseStaticTab
    // so the tab:confirmclose setting is respected.
    // MOLTENTERM-PATCH (#1185): a pinned view keeps its tab, empty (FR-SHELL-081)
    if (blockCount === 1 && !pinnedViewKeepsTab(globalStore.get(atoms.staticTabId))) {
        simpleCloseStaticTab();
        return;
    }

    const layoutModel = getLayoutModelForStaticTab();
    const focusedNode = globalStore.get(layoutModel.focusedNode);
    const blockId = focusedNode?.data?.blockId;
    const blockAtom = blockId ? WOS.getWaveObjectAtom<Block>(WOS.makeORef("block", blockId)) : null;
    const blockData = blockAtom ? globalStore.get(blockAtom) : null;
    const isAIFileDiff = blockData?.meta?.view === "aifilediff";

    layoutModel.moltenView360?.planClose(blockId); // MOLTENTERM-PATCH (#1415): the neighbour tab takes the freed place
    // MOLTENTERM-PATCH (#512): wavesrv keeps the pane before it goes, for Cmd+Shift+T
    fireAndForget(async () => {
        await recordPaneClose(blockId);
        await layoutModel.closeFocusedNode();
    });

    if (isAIFileDiff && isAIPanelOpen) {
        setTimeout(() => WaveAIModel.getInstance().focusInput(), 50);
    }
}

function switchBlockByBlockNum(index: number) {
    const layoutModel = getLayoutModelForStaticTab();
    if (!layoutModel) {
        return;
    }
    layoutModel.switchNodeFocusByBlockNum(index);
    setTimeout(() => {
        globalRefocus();
    }, 10);
}

function switchBlockInDirection(direction: NavigateDirection) {
    const layoutModel = getLayoutModelForStaticTab();
    const focusType = FocusManager.getInstance().getFocusType();

    if (direction === NavigateDirection.Left) {
        const numBlocks = globalStore.get(layoutModel.numLeafs);
        if (focusType === "waveai") {
            return;
        }
        if (numBlocks === 1) {
            FocusManager.getInstance().requestWaveAIFocus();
            setTimeout(() => {
                FocusManager.getInstance().refocusNode();
            }, 10);
            return;
        }
    }

    if (direction === NavigateDirection.Right && focusType === "waveai") {
        FocusManager.getInstance().requestNodeFocus();
        return;
    }

    const inWaveAI = focusType === "waveai";
    const navResult = layoutModel.switchNodeFocusInDirection(direction, inWaveAI);
    if (navResult.atLeft) {
        FocusManager.getInstance().requestWaveAIFocus();
        setTimeout(() => {
            FocusManager.getInstance().refocusNode();
        }, 10);
        return;
    }
    setTimeout(() => {
        globalRefocus();
    }, 10);
}

function getAllTabs(ws: Workspace): string[] {
    return visibleTabIds(ws); // MOLTENTERM-PATCH (#758): the keys skip the tabs of agents working out of sight
}

function switchTabAbs(index: number) {
    console.log("switchTabAbs", index);
    const ws = globalStore.get(atoms.workspace);
    const newTabIdx = index - 1;
    const tabids = getAllTabs(ws);
    if (newTabIdx < 0 || newTabIdx >= tabids.length) {
        return;
    }
    const newActiveTabId = tabids[newTabIdx];
    getApi().setActiveTab(newActiveTabId);
}

function switchTab(offset: number) {
    console.log("switchTab", offset);
    const ws = globalStore.get(atoms.workspace);
    const curTabId = globalStore.get(atoms.staticTabId);
    let tabIdx = -1;
    const tabids = getAllTabs(ws);
    for (let i = 0; i < tabids.length; i++) {
        if (tabids[i] == curTabId) {
            tabIdx = i;
            break;
        }
    }
    if (tabIdx == -1) {
        return;
    }
    const newTabIdx = (tabIdx + offset + tabids.length) % tabids.length;
    const newActiveTabId = tabids[newTabIdx];
    getApi().setActiveTab(newActiveTabId);
}

function handleCmdI() {
    globalRefocus();
}

function globalRefocusWithTimeout(timeoutVal: number) {
    setTimeout(() => {
        globalRefocus();
    }, timeoutVal);
}

function globalRefocus() {
    if (isBuilderWindow()) {
        return;
    }

    const layoutModel = getLayoutModelForStaticTab();
    const focusedNode = globalStore.get(layoutModel.focusedNode);
    if (focusedNode == null) {
        // focus a node
        layoutModel.focusFirstNode();
        return;
    }
    const blockId = focusedNode?.data?.blockId;
    if (blockId == null) {
        return;
    }
    refocusNode(blockId);
}

function getDefaultNewBlockDef(): BlockDef {
    const adnbAtom = getSettingsKeyAtom("app:defaultnewblock");
    const adnb = globalStore.get(adnbAtom) ?? "term";
    if (adnb == "launcher") {
        return {
            meta: {
                view: "launcher",
            },
        };
    }
    // "term", blank, anything else, fall back to terminal
    // MOLTENTERM-PATCH (#1839): a new terminal keeps the focused panel's connection but starts in the workspace folder
    // (the active project's, FR-SHELL-009), not in the focused terminal's folder: only a split carries that.
    const layoutModel = getLayoutModelForStaticTab();
    const focusedNode = globalStore.get(layoutModel.focusedNode);
    if (focusedNode == null) {
        return newTerminalBlockDef(null);
    }
    const blockAtom = WOS.getWaveObjectAtom<Block>(WOS.makeORef("block", focusedNode.data?.blockId));
    return newTerminalBlockDef(globalStore.get(blockAtom)?.meta);
}

// MOLTENTERM-PATCH (#1241, #1742): a new panel beside the panel under the pointer, its chooser selecting the type of
// the focused panel, its row evened out (FR-SHELL-086, frontend/moltenterm-shell/newpanel/); Terminal set to open
// directly gives what Wave's Cmd+N gave. Cmd+T since #1742: Cmd+N is the new view.
async function handleCmdT() {
    await openNewPanel(getDefaultNewBlockDef);
}

// MOLTENTERM-PATCH (#370): a split opens the content picker in the new panel (FR-SHELL-042,
// frontend/moltenterm-shell/split/); choosing Terminal there opens it in the source terminal's folder.
async function handleSplitHorizontal(position: "before" | "after") {
    splitFocusedPanel(position === "before" ? "left" : "right");
}

async function handleSplitVertical(position: "before" | "after") {
    splitFocusedPanel(position === "before" ? "up" : "down");
}

let lastHandledEvent: KeyboardEvent | null = null;

// returns [keymatch, T]
function checkKeyMap<T>(waveEvent: WaveKeyboardEvent, keyMap: Map<string, T>): [string, T] {
    for (const key of keyMap.keys()) {
        if (keyutil.checkKeyPressed(waveEvent, key)) {
            const val = keyMap.get(key);
            return [key, val];
        }
    }
    return [null, null];
}

function appHandleKeyDown(waveEvent: WaveKeyboardEvent): boolean {
    if (globalKeybindingsDisabled) {
        return false;
    }
    const nativeEvent = (waveEvent as any).nativeEvent;
    if (lastHandledEvent != null && nativeEvent != null && lastHandledEvent === nativeEvent) {
        return false;
    }
    lastHandledEvent = nativeEvent;
    if (activeChord) {
        console.log("handle activeChord", activeChord);
        // If we're in chord mode, look for the second key.
        const chordBindings = globalChordMap.get(activeChord);
        const [, handler] = checkKeyMap(waveEvent, chordBindings);
        if (handler) {
            resetChord();
            return handler(waveEvent);
        } else {
            // invalid chord; reset state and consume key
            resetChord();
            return true;
        }
    }
    const [chordKeyMatch] = checkKeyMap(waveEvent, globalChordMap);
    if (chordKeyMatch) {
        setActiveChord(chordKeyMatch);
        return true;
    }

    const [, globalHandler] = checkKeyMap(waveEvent, globalKeyMap);
    if (globalHandler) {
        const handled = globalHandler(waveEvent);
        if (handled) {
            return true;
        }
    }
    if (isTabWindow()) {
        const layoutModel = getLayoutModelForStaticTab();
        const focusedNode = globalStore.get(layoutModel.focusedNode);
        const blockId = focusedNode?.data?.blockId;
        // MOLTENTERM-PATCH (#3068): a terminal under its conversation takes no key (dispatchKeyToBlock)
        if (blockId != null && shouldDispatchToBlock(waveEvent) && dispatchKeyToBlock(blockId, waveEvent)) {
            return true;
        }
    }
    return false;
}

function registerControlShiftStateUpdateHandler() {
    getApi().onControlShiftStateUpdate((state: boolean) => {
        if (state) {
            setControlShift();
        } else {
            unsetControlShift();
        }
    });
}

function registerElectronReinjectKeyHandler() {
    getApi().onReinjectKey((event: WaveKeyboardEvent, guestId?: number) => {
        // MOLTENTERM-PATCH (#1722): a key held back from a page goes to the browser panel holding that page first, even
        // when the layout's focused panel is another one
        const pages = document.querySelectorAll("webview") as any;
        if (routeBrowserPageKey(event, guestId, pages, (id) => getBlockComponentModel(id)?.viewModel as any)) {
            return;
        }
        // MOLTENTERM-PATCH (#1742): Cmd+T pressed in a page counts as pressed in the panel holding that page
        runWithKeyOrigin(blockIdOfPage(guestId, pages), () => appHandleKeyDown(event));
    });
}

function tryReinjectKey(event: WaveKeyboardEvent): boolean {
    return appHandleKeyDown(event);
}

// MOLTENTERM-PATCH (#2310): a key a web page panel answers before the window's binding of the same keys
function focusedBrowserPanelTakes(waveEvent: WaveKeyboardEvent): boolean {
    const viewModel = getBlockComponentModel(getFocusedBlockInStaticTab())?.viewModel;
    if (viewModel?.viewType !== "molten-browser" || viewModel.keyDownHandler == null) {
        return false;
    }
    return viewModel.keyDownHandler(waveEvent);
}

function countTermBlocks(): number {
    const allBCMs = getAllBlockComponentModels();
    let count = 0;
    const gsGetBound = globalStore.get.bind(globalStore);
    for (const bcm of allBCMs) {
        const viewModel = bcm.viewModel;
        if (viewModel.viewType == "term" && viewModel.isBasicTerm?.(gsGetBound)) {
            count++;
        }
    }
    return count;
}

// MOLTENTERM-PATCH (#1759): the focused panel's find bar, open, goes to its next or previous match (FR-SHELL-139 AC10);
// false when it is closed or the panel has none
function stepFindInFocusedPanel(direction: 1 | -1): boolean {
    const searchAtoms = getBlockComponentModel(placementFallbackBlockId())?.viewModel?.searchAtoms;
    if (searchAtoms == null) {
        return false;
    }
    return stepFind(searchAtoms.isOpen, globalStore.get(searchAtoms.isOpen), direction);
}

function registerGlobalKeys() {
    globalKeyMap.set("Cmd:]", () => {
        // MOLTENTERM-PATCH (#1744): back and forward are the page's while the focus is in a browser panel (FR-SHELL-139)
        if (windowHistoryKey(1)) {
            return true;
        }
        switchTab(1);
        return true;
    });
    globalKeyMap.set("Shift:Cmd:]", () => {
        switchTab(1);
        return true;
    });
    globalKeyMap.set("Cmd:[", () => {
        if (windowHistoryKey(-1)) {
            return true; // MOLTENTERM-PATCH (#1744)
        }
        switchTab(-1);
        return true;
    });
    globalKeyMap.set("Shift:Cmd:[", () => {
        switchTab(-1);
        return true;
    });
    installPointerTracker(); // MOLTENTERM-PATCH (#1241)
    // MOLTENTERM-PATCH (#1742): a new view starts with the chooser, or the type chosen to open directly (FR-SHELL-089)
    globalKeyMap.set("Cmd:n", () => {
        openNewView();
        return true;
    });
    globalKeyMap.set("Cmd:d", () => {
        handleSplitHorizontal("after");
        return true;
    });
    globalKeyMap.set("Shift:Cmd:d", () => {
        handleSplitVertical("after");
        return true;
    });
    // MOLTENTERM-PATCH (#677): split left and up directly, and the split placement mode (frontend/moltenterm-shell/split/)
    globalKeyMap.set("Ctrl:Shift:d", () => {
        handleSplitHorizontal("before");
        return true;
    });
    globalKeyMap.set("Ctrl:Shift:e", () => {
        handleSplitVertical("before");
        return true;
    });
    globalKeyMap.set("Shift:Cmd:s", () => {
        enterSplitPlacementFocused();
        return true;
    });
    globalKeyMap.set("Cmd:i", () => {
        handleCmdI();
        return true;
    });
    // MOLTENTERM-PATCH (#1232, #1742): a new panel, its chooser selecting the focused panel's type (FR-SHELL-086)
    globalKeyMap.set("Cmd:t", () => {
        handleCmdT();
        return true;
    });
    globalKeyMap.set("Cmd:w", () => {
        genericClose();
        return true;
    });
    globalKeyMap.set("Cmd:Shift:w", () => {
        simpleCloseStaticTab();
        return true;
    });
    // MOLTENTERM-PATCH (#512): the last closed pane or tab comes back (Cmd+Shift+T, also Ctrl+Shift+T off macOS)
    for (const key of reopenKeys()) {
        globalKeyMap.set(key, () => {
            fireAndForget(reopenLastClosed);
            return true;
        });
    }
    globalKeyMap.set("Cmd:m", () => {
        const layoutModel = getLayoutModelForStaticTab();
        const focusedNode = globalStore.get(layoutModel.focusedNode);
        if (focusedNode != null) {
            layoutModel.magnifyNodeToggle(focusedNode.id);
        }
        return true;
    });
    globalKeyMap.set("Ctrl:Shift:ArrowUp", () => {
        const disableCtrlShiftArrows = globalStore.get(getSettingsKeyAtom("app:disablectrlshiftarrows"));
        if (disableCtrlShiftArrows) {
            return false;
        }
        switchBlockInDirection(NavigateDirection.Up);
        return true;
    });
    globalKeyMap.set("Ctrl:Shift:ArrowDown", () => {
        const disableCtrlShiftArrows = globalStore.get(getSettingsKeyAtom("app:disablectrlshiftarrows"));
        if (disableCtrlShiftArrows) {
            return false;
        }
        switchBlockInDirection(NavigateDirection.Down);
        return true;
    });
    globalKeyMap.set("Ctrl:Shift:ArrowLeft", () => {
        const disableCtrlShiftArrows = globalStore.get(getSettingsKeyAtom("app:disablectrlshiftarrows"));
        if (disableCtrlShiftArrows) {
            return false;
        }
        switchBlockInDirection(NavigateDirection.Left);
        return true;
    });
    globalKeyMap.set("Ctrl:Shift:ArrowRight", () => {
        const disableCtrlShiftArrows = globalStore.get(getSettingsKeyAtom("app:disablectrlshiftarrows"));
        if (disableCtrlShiftArrows) {
            return false;
        }
        switchBlockInDirection(NavigateDirection.Right);
        return true;
    });
    // Vim-style aliases for block focus navigation.
    globalKeyMap.set("Ctrl:Shift:h", () => {
        const disableCtrlShiftArrows = globalStore.get(getSettingsKeyAtom("app:disablectrlshiftarrows"));
        if (disableCtrlShiftArrows) {
            return false;
        }
        switchBlockInDirection(NavigateDirection.Left);
        return true;
    });
    globalKeyMap.set("Ctrl:Shift:j", () => {
        const disableCtrlShiftArrows = globalStore.get(getSettingsKeyAtom("app:disablectrlshiftarrows"));
        if (disableCtrlShiftArrows) {
            return false;
        }
        switchBlockInDirection(NavigateDirection.Down);
        return true;
    });
    globalKeyMap.set("Ctrl:Shift:k", () => {
        const disableCtrlShiftArrows = globalStore.get(getSettingsKeyAtom("app:disablectrlshiftarrows"));
        if (disableCtrlShiftArrows) {
            return false;
        }
        switchBlockInDirection(NavigateDirection.Up);
        return true;
    });
    globalKeyMap.set("Ctrl:Shift:l", () => {
        const disableCtrlShiftArrows = globalStore.get(getSettingsKeyAtom("app:disablectrlshiftarrows"));
        if (disableCtrlShiftArrows) {
            return false;
        }
        switchBlockInDirection(NavigateDirection.Right);
        return true;
    });
    globalKeyMap.set("Ctrl:Shift:x", () => {
        const blockId = getFocusedBlockId();
        if (blockId == null) {
            return true;
        }
        // MOLTENTERM-PATCH (#134, #489): replacing a terminal linked to a worktree, or in which something runs, asks as
        // closing it does
        const replaceLinked = () => {
            if (interceptTerminalClose(blockId, replaceLinked, "replace")) {
                return;
            }
            replaceBlock(blockId, { meta: { view: "launcher" } }, true);
        };
        if (interceptTerminalClose(blockId, replaceLinked, "replace")) {
            return true;
        }
        replaceBlock(
            blockId,
            {
                meta: {
                    view: "launcher",
                },
            },
            true
        );
        return true;
    });
    globalKeyMap.set("F2", () => {
        const tabModel = getActiveTabModel();
        if (tabModel?.startRenameCallback != null) {
            tabModel.startRenameCallback();
            return true;
        }
        return false;
    });
    globalKeyMap.set("Cmd:g", () => {
        // MOLTENTERM-PATCH (#1759): ⌘G is find next while a find bar is open in the focused panel; off macOS it is Alt+G
        // and stays the connection (Ctrl+G is find next there, window-keys.ts)
        if (isMacOS() && stepFindInFocusedPanel(1)) {
            return true;
        }
        const bcm = getBlockComponentModel(getFocusedBlockInStaticTab());
        if (bcm.openSwitchConnection != null) {
            revealPanelOnCarpet(getFocusedBlockInStaticTab()); // MOLTENTERM-PATCH (#747)
            recordTEvent("action:other", { "action:type": "conndropdown", "action:initiator": "keyboard" });
            bcm.openSwitchConnection();
            return true;
        }
    });
    globalKeyMap.set("Ctrl:Shift:i", (waveEvent) => {
        // MOLTENTERM-PATCH (#2310): off macOS, Ctrl+Shift+I is a web page panel's inspector while it has the focus, as
        // in a browser (FR-BRW-022); multi-input everywhere else
        if (!isMacOS() && focusedBrowserPanelTakes(waveEvent)) {
            return true;
        }
        const tabModel = getActiveTabModel();
        if (tabModel == null) {
            return true;
        }
        const curMI = globalStore.get(tabModel.isTermMultiInput);
        if (!curMI && countTermBlocks() <= 1) {
            // don't turn on multi-input unless there are 2 or more basic term blocks
            return true;
        }
        globalStore.set(tabModel.isTermMultiInput, !curMI);
        return true;
    });
    for (let idx = 1; idx <= 9; idx++) {
        globalKeyMap.set(`Cmd:${idx}`, () => {
            switchTabAbs(idx);
            return true;
        });
        globalKeyMap.set(`Ctrl:Shift:c{Digit${idx}}`, () => {
            switchBlockByBlockNum(idx);
            return true;
        });
        globalKeyMap.set(`Ctrl:Shift:c{Numpad${idx}}`, () => {
            switchBlockByBlockNum(idx);
            return true;
        });
    }
    // MOLTENTERM-PATCH (#25): no "focus Wave AI" shortcut.
    if (MoltentermNoAI) {
        // bound to nothing: the keys reach the focused block
    } else if (isWindows()) {
        globalKeyMap.set("Alt:c{Digit0}", () => {
            WaveAIModel.getInstance().focusInput();
            return true;
        });
        globalKeyMap.set("Alt:c{Numpad0}", () => {
            WaveAIModel.getInstance().focusInput();
            return true;
        });
    } else {
        globalKeyMap.set("Ctrl:Shift:c{Digit0}", () => {
            WaveAIModel.getInstance().focusInput();
            return true;
        });
        globalKeyMap.set("Ctrl:Shift:c{Numpad0}", () => {
            WaveAIModel.getInstance().focusInput();
            return true;
        });
    }
    function activateSearch(event: WaveKeyboardEvent): boolean {
        // MOLTENTERM-PATCH (#3068): the find bar of a terminal searches what the conversation hides
        if (conversationInFront(getFocusedBlockInStaticTab())) {
            return false;
        }
        const bcm = getBlockComponentModel(getFocusedBlockInStaticTab());
        // Ctrl+f is reserved in most shells
        if (event.control && bcm.viewModel.viewType == "term") {
            return false;
        }
        if (bcm.viewModel.searchAtoms) {
            // MOLTENTERM-PATCH (#747): the find bar opens on the focused panel, which may lie off the 360 carpet
            revealPanelOnCarpet(getFocusedBlockInStaticTab());
            if (globalStore.get(bcm.viewModel.searchAtoms.isOpen)) {
                // Already open — increment the focusInput counter so this block's
                // SearchComponent focuses its own input (avoids a global DOM query
                // that could target the wrong block when multiple searches are open).
                const cur = globalStore.get(bcm.viewModel.searchAtoms.focusInput) as number;
                globalStore.set(bcm.viewModel.searchAtoms.focusInput, cur + 1);
            } else {
                globalStore.set(bcm.viewModel.searchAtoms.isOpen, true);
            }
            return true;
        }
        return false;
    }
    function deactivateSearch(): boolean {
        const bcm = getBlockComponentModel(getFocusedBlockInStaticTab());
        if (bcm.viewModel.searchAtoms && globalStore.get(bcm.viewModel.searchAtoms.isOpen)) {
            globalStore.set(bcm.viewModel.searchAtoms.isOpen, false);
            return true;
        }
        return false;
    }
    globalKeyMap.set("Cmd:f", activateSearch);
    globalKeyMap.set("Escape", () => {
        if (modalsModel.hasOpenModals()) {
            modalsModel.popModal();
            return true;
        }
        if (deactivateSearch()) {
            return true;
        }
        return false;
    });
    // MOLTENTERM-PATCH (#25): no AI panel shortcut; Cmd+Shift+A reaches the terminal like any other key.
    if (!MoltentermNoAI) {
        globalKeyMap.set("Cmd:Shift:a", () => {
            const currentVisible = WorkspaceLayoutModel.getInstance().getAIPanelVisible();
            WorkspaceLayoutModel.getInstance().setAIPanelVisible(!currentVisible);
            return true;
        });
    }
    // MOLTENTERM-PATCH (#111): Cmd+Shift+K toggles the command palette (Cmd+K stays the terminal's clear).
    registerCommandPaletteKeys(globalKeyMap);
    // MOLTENTERM-PATCH (#617): previous / next panel on the carpet in 360 view (FR-SHELL-068)
    registerCarpetKeys(globalKeyMap);
    // MOLTENTERM-PATCH (#825): equalize the tab's panel widths
    registerEqualizeKeys(globalKeyMap);
    // MOLTENTERM-PATCH (#3068): Cmd+Shift+Y (Ctrl+Shift+Y elsewhere) switches a terminal between Terminal and Conversation
    registerConversationKeys(globalKeyMap);
    // MOLTENTERM-PATCH (#1183): Cmd+S hides or shows the workspace sidebar
    registerSidebarKeys(globalKeyMap);
    registerNewViewKeys(globalKeyMap); // MOLTENTERM-PATCH (#1232)
    registerBrowserHistoryKeys(globalKeyMap); // MOLTENTERM-PATCH (#1744): Alt+← and Alt+→ off macOS
    // MOLTENTERM-PATCH (#1187): Cmd+L and Cmd+K open the sidebar's top field
    registerTopFieldKeys(globalKeyMap);
    // MOLTENTERM-PATCH (#1759, FR-SHELL-139): off macOS the browser's Ctrl+T, N, W, Shift+W and L (not in a terminal or a
    // code editor), F6, previous / next panel, find next / previous (frontend/moltenterm-shell/shortcuts/window-keys.ts)
    registerWindowKeys(globalKeyMap, isMacOS(), {
        newPanel: () => {
            fireAndForget(handleCmdT);
        },
        newPrivatePage: openNewPrivatePage, // MOLTENTERM-PATCH (#2727): ⇧⌘N, Ctrl+Shift+N off macOS
        newView: openNewView,
        closePanel: genericClose,
        closeView: simpleCloseStaticTab,
        topField: openTopFieldFromKey,
        findStep: stepFindInFocusedPanel,
        stepPanel,
        inTerminalOrEditor: keyboardFocusInTerminalOrEditor,
    });
    const allKeys = Array.from(globalKeyMap.keys());
    // special case keys, handled by web view
    allKeys.push("Cmd:l", "Cmd:r", "Cmd:ArrowRight", "Cmd:ArrowLeft", "Cmd:o");
    // MOLTENTERM-PATCH (#210): the browser panel reloads its page ignoring the cache; left to the app menu, a page
    // with the focus would reload the whole MoltenTerm tab instead.
    allKeys.push("Cmd:Shift:r");
    allKeys.push(...browserPageKeys(isMacOS())); // MOLTENTERM-PATCH (#1722): reload, back, find, zoom, address, F5
    getApi().registerGlobalWebviewKeys(allKeys);

    const splitBlockKeys = new Map<string, KeyHandler>();
    splitBlockKeys.set("ArrowUp", () => {
        handleSplitVertical("before");
        return true;
    });
    splitBlockKeys.set("ArrowDown", () => {
        handleSplitVertical("after");
        return true;
    });
    splitBlockKeys.set("ArrowLeft", () => {
        handleSplitHorizontal("before");
        return true;
    });
    splitBlockKeys.set("ArrowRight", () => {
        handleSplitHorizontal("after");
        return true;
    });
    globalChordMap.set("Ctrl:Shift:s", splitBlockKeys);
}

function registerBuilderGlobalKeys() {
    globalKeyMap.set("Cmd:w", () => {
        getApi().closeBuilderWindow();
        return true;
    });
    const allKeys = Array.from(globalKeyMap.keys());
    getApi().registerGlobalWebviewKeys(allKeys);
}

function getAllGlobalKeyBindings(): string[] {
    const allKeys = Array.from(globalKeyMap.keys());
    return allKeys;
}

export {
    appHandleKeyDown,
    disableGlobalKeybindings,
    enableGlobalKeybindings,
    getSimpleControlShiftAtom,
    globalRefocus,
    globalRefocusWithTimeout,
    registerBuilderGlobalKeys,
    registerControlShiftStateUpdateHandler,
    registerElectronReinjectKeyHandler,
    registerGlobalKeys,
    tryReinjectKey,
    unsetControlShift,
    uxCloseBlock,
};
