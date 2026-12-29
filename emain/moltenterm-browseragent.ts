// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// emain's side of the agents in the browser panel (FR-BRW-008, DS-BRW-010/011/012). It keeps a registry of the panel
// tabs' webviews, fed by the panels themselves (the existing lookup by block id only finds a panel's first webview),
// runs the allow-listed DevTools methods wavesrv sends through webContents.debugger, and watches a controlled tab for
// the user's own clicks and keys, which it holds back while the agent drives (#971: taking over is explicit). For
// FR-BRW-010 it also tells the agent's own input from the user's by sequence, holds back the downloads of controlled
// tabs until the user answers, and clears the emulated viewport when control ends.

import { nativeImage, type WebContents } from "electron";
import { createHmac, timingSafeEqual } from "node:crypto";
import { AuthKey } from "./authkey";
import {
    armKeysScript,
    awaitKeysScript,
    captureParams,
    captureTargetSize,
    cdpMethodAllowed,
    CdpProtocolVersion,
    disarmKeysScript,
    downloadHost,
    expectedSignature,
    flattenBitmapOnWhite,
    FocusInFrameError,
    guestKeyEvents,
    holdsPage,
    inputHostMatches,
    InsertTextMs,
    insertTextParams,
    insertTextScript,
    InspectElementSource,
    inspectFocusedScript,
    inspectParams,
    inspectPointScript,
    isMoltenOperation,
    isSyntheticInputMethod,
    isTakeoverKey,
    isTakeoverMouse,
    KeyFenceMs,
    nativeKeySignature,
    nativeMouseSignature,
    navigateParams,
    NeverDebuggerMethods,
    OpCapture,
    OpHttpAuthState,
    OpInsertText,
    OpInspect,
    OpNavigate,
    OpPageText,
    OpSetField,
    PageNoAnswerError,
    pageSignature,
    pageTextParams,
    pageTextScript,
    ReaderWorldId,
    redirectLeavesHost,
    sanitizeEmulationParams,
    sanitizeInputParams,
    setFieldParams,
    SetFieldSource,
    SiteChangedError,
    slimAxTree,
    SyntheticInputLedger,
    validRegistration,
    webviewKey,
} from "./moltenterm-browseragent-policy";
import { markHeld, noteAgentDownload } from "./moltenterm-download-hold";
import {
    beginAgentHttpNavigation,
    endAgentHttpNavigation,
    httpAuthStateOf,
    onHttpAuthAsked,
    SignInWaitingCode,
} from "./moltenterm-http-auth-agent";
import {
    agentNavigationWasHeld,
    beginAgentNavigation,
    endAgentNavigation,
    LookalikeRefusalCode,
} from "./moltenterm-lookalike-agent"; // MOLTENTERM-PATCH (#2482)
import { popupOpenerIdOf } from "./moltenterm-popups";
import { isPrivateContents, onBlockConverted } from "./moltenterm-private-sessions"; // MOLTENTERM-PATCH (#2727)
import { onAppIpc, onGuestIpc } from "./moltenterm-privileged-ipc";
import { liveWebContentsFromId } from "./moltenterm-webcontents-id";
import { gateArmedSeq, isGateHello, WebviewGateChannel, WebviewInputChannel } from "./moltenterm-webview-input-gate";

// Sent by frontend/moltenterm-shell/browser/browser-webview.tsx when a tab's webview is ready.
export const WebviewRegisteredChannel = "moltenterm-webview-registered";
// WebviewInputChannel (emain/moltenterm-webview-input-gate.ts) is asked synchronously by a panel page's preload
// (emain/preload-webview.ts) on each trusted press or key down while an agent controls the page (#971, #2852).
// Sent to the window around an agent's mouse press (#971): the press would move the window's keyboard focus into the
// page, and the user's next key, typed for the terminal, would land in the page and take over.
export const AgentPressChannel = "moltenterm-agent-press";
// How long after the press the window still gives back a focus the page takes: the focus event follows the press.
const AgentPressSettleMs = 150;
// Sent to the window when the user's click or key in a page an agent drives was held back (#971): the panel shows how
// to take over.
export const UserInputHeldChannel = "moltenterm-agent-input-held";

// must match emainTokenLabel in pkg/molten/browseragent/waveenv.go: wavesrv proves it sent a command with a token
// derived from the auth key emain gave it, since any route can address emain.
const EmainTokenLabel = "molten:browseragent";
const ExpectedToken = createHmac("sha256", AuthKey).update(EmainTokenLabel).digest();

const RegistrationWaitMs = 5000;
const RegistrationPollMs = 50;

export type CdpCallData = { blockid: string; browsertabid: string; method: string; params?: any; token: string };
// privateconfirmed: the developer shared this tab while its page is private and confirmed it (#2727).
export type ControlData = {
    blockid: string;
    browsertabid: string;
    controlled: boolean;
    privateconfirmed?: boolean;
    token: string;
};
export const PrivateRefusedMessage = "This page is private: only the developer can share it with an agent";
// Asks wavesrv whether a download a controlled tab started may go on; resolves to the user's answer, with the agent's
// name when it is an Allow (the Downloads section shows who started the file, #1992).
export type DownloadAnswer = boolean | { allow: boolean; agentname?: string };
export type DownloadAsk = (blockId: string, browserTabId: string, host: string) => Promise<DownloadAnswer>;

type DownloadOpener = { blockId: string; browserTabId: string };

// tabId and workspaceId say where the panel lives, for the downloads that start in its page (#1992).
type Registration = {
    blockId: string;
    browserTabId: string;
    webContentsId: number;
    tabId: string;
    workspaceId: string;
    downloadOpener?: DownloadOpener;
};

const registry = new Map<string, Registration>();
const controlled = new Set<string>();
// The tabs wavesrv says the developer shared while their page is private, and confirmed (#2727). A page of a private
// session is driven only for these, whatever else is known of the panel: the session is main's own fact, so a page that
// turned private cannot be driven on a control that predates it.
const privateShared = new Set<string>();
// A controlled opener's identity outlives its webContents so a child download cannot escape when that opener is gone.
const controlledRegistrations = new Map<string, Registration>();
const watchers = new Map<number, () => void>();
const synthetic = new SyntheticInputLedger();
// Numbers each arming of the key fence, so a refused key takes back its own editing commands only (#2956).
let keyArmings = 0;
// The classification of one native input event, shared by every listener that sees the same event object.
const nativeVerdicts = new WeakMap<object, boolean>();
// webContents whose viewport the agent emulates (resize), with the size, cleared when control ends.
const emulated = new Map<number, { width: number; height: number }>();
// A download the user allowed, started again by emain: it goes through once.
const allowedDownloads = new Map<number, { url: string; until: number }>();
const hookedSessions = new WeakSet<Electron.Session>();
// Downloads waiting for the user's answer: one question per tab at a time, so a page cannot pile them up.
const pendingDownloads = new Set<number>();
// A mouse button the agent holds down (a drag in progress), released when control ends.
const heldButtons = new Map<number, { x: number; y: number; button: string }>();
const DownloadAllowanceMs = 30000;
let askDownload: DownloadAsk = async () => false;
// Told when a tab comes under an agent's control (emain/moltenterm-webview-lifecycle.ts thaws a frozen page).
const controlListeners: ((webContentsId: number) => void)[] = [];

export function onBrowserAgentControl(listener: (webContentsId: number) => void): void {
    controlListeners.push(listener);
}

// Whether a webview's page is under an agent's control (FR-BRW-008): hidden, it is neither frozen nor discarded.
export function isAgentControlledContents(webContentsId: number): boolean {
    for (const key of controlled) {
        if (registry.get(key)?.webContentsId === webContentsId) {
            return true;
        }
    }
    return false;
}

// How long the agent's first input waits for the page's gate to say it asks (#2852), once per take of control.
const InputGateWaitMs = 1000;

// What the gate of a controlled page has said. `since` numbers the first message of the take and only an answer to a
// message of this take counts, so the answer to an earlier take cannot arm a later one. `deaf`: it did not answer in
// time, so the agent's next inputs do not wait for it again.
type InputGate = { since: number; armed: boolean; deaf: boolean; waiting: (() => void)[] };
const inputGates = new Map<number, InputGate>();
let inputGateSeq = 0;

// The page's preload asks emain about a press or key down only while an agent controls its page, so it keeps a copy of
// that fact (emain/moltenterm-webview-input-gate.ts). Every change of the fact is sent to it, and the sends to a frame
// arrive in order. A copy that lags behind a release only asks about a page nobody controls, which emain answers with
// true. One that lags behind a take is covered by the native observers of startWatching, which hold the user's input
// from the moment control is set, and by the agent's first input waiting for the gate to answer (whenInputGateArmed).
function pushInputGate(wc: WebContents): void {
    if (wc == null || wc.isDestroyed()) {
        return;
    }
    const controlledNow = isAgentControlledContents(wc.id);
    const seq = ++inputGateSeq;
    if (!controlledNow) {
        dropInputGate(wc.id);
    } else if (!inputGates.has(wc.id)) {
        inputGates.set(wc.id, { since: seq, armed: false, deaf: false, waiting: [] });
    }
    try {
        wc.send(WebviewGateChannel, controlledNow, seq);
    } catch (e) {
        console.log("molten browser agent: input gate push failed", e);
    }
}

function dropInputGate(wcId: number): void {
    const gate = inputGates.get(wcId);
    inputGates.delete(wcId);
    gate?.waiting.splice(0).forEach((wake) => wake());
}

// The gate of the page says it asks now: an answer to a message of this take, from the page itself.
function noteInputGateArmed(wc: WebContents, seq: number): void {
    const gate = inputGates.get(wc.id);
    if (gate == null || seq < gate.since || seq > inputGateSeq) {
        return;
    }
    gate.armed = true;
    gate.waiting.splice(0).forEach((wake) => wake());
}

// Resolves once the gate of the page asks about each press and key down, or after InputGateWaitMs. An input the agent
// dispatches while the gate does not ask yet reaches the page unasked, and the entry the ledger holds for it, which no
// question will claim, would sit there for two seconds for a later input of the user's to match. A page whose gate does
// not answer (no preload runs in it, or its thread is stuck) is waited for once per take.
function whenInputGateArmed(wc: WebContents): Promise<void> {
    let gate = inputGates.get(wc.id);
    if (gate == null) {
        pushInputGate(wc);
        gate = inputGates.get(wc.id);
    }
    if (gate == null || gate.armed || gate.deaf) {
        return Promise.resolve();
    }
    const waiting = gate;
    if (waiting.waiting.length === 0) {
        pushInputGate(wc);
    }
    return new Promise((resolve) => {
        const wake = () => {
            clearTimeout(timer);
            resolve();
        };
        const timer = setTimeout(() => {
            waiting.deaf = true;
            wake();
        }, InputGateWaitMs);
        waiting.waiting.push(wake);
    });
}

function inputGateArmed(wc: WebContents): boolean {
    return inputGates.get(wc.id)?.armed === true && isAgentControlledContents(wc.id);
}

function fromWavesrv(token: unknown): boolean {
    if (typeof token !== "string" || !/^[0-9a-f]{64}$/.test(token)) {
        return false;
    }
    return timingSafeEqual(Buffer.from(token, "hex"), ExpectedToken);
}

function liveContents(id: number): WebContents {
    return liveWebContentsFromId(id);
}

// The user's click or key in a page an agent drives is held back (#971, FR-BRW-008): taking a tab over is a deliberate
// act (Take over in the tab's bar), never a side effect of a click. The panel says how to take over.
function noteUserInput(wc: WebContents): void {
    const host = wc.isDestroyed() ? null : wc.hostWebContents;
    if (host == null || host.isDestroyed()) {
        return;
    }
    host.send(UserInputHeldChannel, wc.id);
}

function startWatching(reg: Registration, wc: WebContents): void {
    if (watchers.has(wc.id)) {
        return;
    }
    const onKey = (e: Electron.Event, input: Electron.Input) => {
        if (isTakeoverKey(input) && !isAgentInput(wc.id, input)) {
            e.preventDefault();
            noteUserInput(wc);
        }
    };
    const onMouse = (e: Electron.Event, mouse: Electron.MouseInputEvent) => {
        if (!isTakeoverMouse(mouse)) {
            return;
        }
        if (!synthetic.claim(wc.id, "native", nativeMouseSignature(mouse), Date.now(), wc.getZoomFactor())) {
            e.preventDefault();
            noteUserInput(wc);
        }
    };
    wc.on("before-input-event", onKey);
    wc.on("before-mouse-event", onMouse);
    // A page under control keeps running while its Wave tab or panel tab is hidden.
    wc.setBackgroundThrottling(false);
    // A key the agent sends that its page does not handle goes back to the window, whose menu accelerators and edit roles
    // (quit, new window, undo in the focused terminal) would run it (#2956): DevTools marked its keys skip-if-unhandled,
    // sendInputEvent cannot.
    wc.setIgnoreMenuShortcuts(true);
    hookDownloads(wc);
    watchers.set(wc.id, () => {
        wc.off("before-input-event", onKey);
        wc.off("before-mouse-event", onMouse);
        wc.setBackgroundThrottling(true);
        wc.setIgnoreMenuShortcuts(false);
    });
}

// isAgentInput tells whether a native key event of a webview is the agent's own (FR-BRW-010 AC6): Wave's webview key
// handling (emain/emain-ipc.ts) skips it, so a cmd+w the agent sends to the page never closes anything of MoltenTerm.
// Every listener of the same event gets the same answer.
export function isAgentInput(wcId: number, input: Electron.Input): boolean {
    if (input == null || typeof input !== "object") {
        return false;
    }
    const known = nativeVerdicts.get(input);
    if (known != null) {
        return known;
    }
    const verdict = isTakeoverKey(input) && synthetic.claim(wcId, "native", nativeKeySignature(input), Date.now());
    nativeVerdicts.set(input, verdict);
    return verdict;
}

function stopWatching(wc: WebContents): void {
    const stop = watchers.get(wc.id);
    watchers.delete(wc.id);
    stop?.();
    synthetic.forget(wc.id);
    allowedDownloads.delete(wc.id);
    readerContexts.delete(wc.id);
    const held = heldButtons.get(wc.id);
    heldButtons.delete(wc.id);
    if (!wc.debugger.isAttached()) {
        emulated.delete(wc.id);
        return;
    }
    const detach = () => {
        try {
            if (wc.debugger.isAttached()) {
                wc.debugger.detach();
            }
        } catch (e) {
            console.log("molten browser agent: detach failed", e);
        }
    };
    // A drag cut short by Stop must not leave the page with a button held down.
    const release: Promise<unknown> =
        held == null
            ? Promise.resolve()
            : wc.debugger
                  .sendCommand("Input.dispatchMouseEvent", {
                      type: "mouseReleased",
                      ...held,
                      buttons: 0,
                      clickCount: 1,
                  })
                  .catch(() => {});
    if (!emulated.delete(wc.id)) {
        release.then(detach);
        return;
    }
    // The page returns to the panel's size when control ends (FR-BRW-010 AC3).
    release.then(() => wc.debugger.sendCommand("Emulation.clearDeviceMetricsOverride", {})).then(detach, detach);
}

type DownloadControl = { registration: Registration; failClosed: boolean };

function controlledRegistrationOfContents(wcId: number): Registration {
    for (const reg of controlledRegistrations.values()) {
        if (reg.webContentsId === wcId) {
            return reg;
        }
    }
    return null;
}

function controlOfRegistration(reg: Registration, seen: Set<string>): DownloadControl {
    if (reg == null) {
        return null;
    }
    const key = webviewKey(reg.blockId, reg.browserTabId);
    if (seen.has(key)) {
        return null;
    }
    seen.add(key);
    if (controlled.has(key)) {
        return { registration: reg, failClosed: liveContents(reg.webContentsId) == null };
    }
    if (reg.downloadOpener == null) {
        return null;
    }
    const openerKey = webviewKey(reg.downloadOpener.blockId, reg.downloadOpener.browserTabId);
    return controlOfRegistration(registry.get(openerKey) ?? controlledRegistrations.get(openerKey), seen);
}

function downloadControlOf(sourceId: number, seenSources = new Set<number>()): DownloadControl {
    if (seenSources.has(sourceId)) {
        return null;
    }
    seenSources.add(sourceId);
    const reg = registrationOf(sourceId) ?? controlledRegistrationOfContents(sourceId);
    if (reg != null) {
        return controlOfRegistration(reg, new Set());
    }
    const openerId = popupOpenerIdOf(sourceId);
    return openerId == null ? null : downloadControlOf(openerId, seenSources);
}

// Downloads of a tab under an agent's control wait for the user (DS-BRW-016): emain cancels them and asks wavesrv,
// which shows Allow / Deny on the tab; on Allow emain starts the same URL again, and it goes through once. A child panel
// or popup asks on its controlling opener, but the download restarts on the child and the child gains no control (#1985).
function hookDownloads(wc: WebContents): void {
    const ses = wc.session;
    if (ses == null || hookedSessions.has(ses)) {
        return;
    }
    hookedSessions.add(ses);
    ses.on("will-download", (event, item, source) => {
        const control = source == null ? null : downloadControlOf(source.id);
        if (control == null) {
            return;
        }
        const url = item.getURL();
        const allowance = allowedDownloads.get(source.id);
        if (allowance != null && allowance.url === url && Date.now() < allowance.until) {
            allowedDownloads.delete(source.id);
            return;
        }
        event.preventDefault();
        markHeld(item);
        if (control.failClosed || pendingDownloads.has(source.id)) {
            return;
        }
        pendingDownloads.add(source.id);
        const sourceId = source.id;
        const controlKey = webviewKey(control.registration.blockId, control.registration.browserTabId);
        askDownload(control.registration.blockId, control.registration.browserTabId, downloadHost(url)).then(
            (answer) => {
                pendingDownloads.delete(sourceId);
                const current = downloadControlOf(sourceId);
                const currentKey = current
                    ? webviewKey(current.registration.blockId, current.registration.browserTabId)
                    : "";
                const allow = typeof answer === "object" ? answer?.allow === true : answer === true;
                if (!allow || source.isDestroyed() || current?.failClosed !== false || currentKey !== controlKey) {
                    return;
                }
                allowedDownloads.set(source.id, { url, until: Date.now() + DownloadAllowanceMs });
                if (typeof answer === "object") {
                    noteAgentDownload(source.id, url, answer.agentname);
                }
                source.downloadURL(url);
            },
            (e) => {
                pendingDownloads.delete(sourceId);
                console.log("molten browser agent: download question failed", e);
            }
        );
    });
}

function registrationOf(wcId: number): Registration {
    for (const reg of registry.values()) {
        if (reg.webContentsId === wcId) {
            return reg;
        }
    }
    return null;
}

// Where a panel tab's page lives, for the downloads module: null for a page no panel registered (a Wave web block).
export function webviewOwner(wcId: number): {
    blockId: string;
    browserTabId: string;
    tabId: string;
    workspaceId: string;
} {
    const reg = registrationOf(wcId);
    return reg == null
        ? null
        : { blockId: reg.blockId, browserTabId: reg.browserTabId, tabId: reg.tabId, workspaceId: reg.workspaceId };
}

function privateRefused(key: string, wc: WebContents): boolean {
    return wc != null && isPrivateContents(wc) && !privateShared.has(key);
}

// A panel moved to another session: what its agent held in the old one ends, whatever wavesrv last said (#2727).
function revokeControlOfBlock(blockId: string): void {
    const prefix = `${blockId}/`;
    for (const key of Array.from(privateShared)) {
        if (key.startsWith(prefix)) {
            privateShared.delete(key);
        }
    }
    for (const key of Array.from(controlled)) {
        if (key.startsWith(prefix)) {
            controlled.delete(key);
            applyControl(key);
        }
    }
}

function applyControl(key: string): void {
    const reg = registry.get(key);
    const wc = reg ? liveContents(reg.webContentsId) : null;
    if (controlled.has(key) && privateRefused(key, wc)) {
        controlled.delete(key);
    }
    if (controlled.has(key)) {
        if (reg != null) {
            controlledRegistrations.set(key, reg);
        }
        if (wc == null) {
            return;
        }
        startWatching(reg, wc);
        pushInputGate(wc);
        for (const listener of controlListeners) {
            listener(wc.id);
        }
        return;
    }
    controlledRegistrations.delete(key);
    if (wc != null) {
        stopWatching(wc);
        pushInputGate(wc);
    }
}

function placeId(id: unknown): string {
    return typeof id === "string" && id.length <= 200 ? id : "";
}

function validDownloadOpener(value: unknown): DownloadOpener {
    const opener = value as DownloadOpener;
    return validRegistration(opener?.blockId, opener?.browserTabId, 1)
        ? { blockId: opener.blockId, browserTabId: opener.browserTabId }
        : null;
}

function register(
    event: Electron.IpcMainEvent,
    blockId: unknown,
    browserTabId: unknown,
    webContentsId: unknown,
    tabId?: unknown,
    workspaceId?: unknown,
    downloadOpener?: unknown
): void {
    if (!validRegistration(blockId, browserTabId, webContentsId)) {
        return;
    }
    const wc = liveContents(webContentsId as number);
    // Only a webview guest of the window that reports it: a page cannot register itself or another window's tab.
    if (wc == null || wc.getType() !== "webview" || wc.hostWebContents?.id !== event.sender.id) {
        return;
    }
    const key = webviewKey(blockId as string, browserTabId as string);
    const previous = registry.get(key);
    // dom-ready comes again with each page load of the same webview.
    if (previous?.webContentsId === wc.id) {
        previous.tabId = placeId(tabId);
        previous.workspaceId = placeId(workspaceId);
        previous.downloadOpener = validDownloadOpener(downloadOpener) ?? undefined;
        applyControl(key);
        return;
    }
    if (previous != null) {
        const old = liveContents(previous.webContentsId);
        if (old != null) {
            stopWatching(old);
        }
    }
    const reg: Registration = {
        blockId: blockId as string,
        browserTabId: browserTabId as string,
        webContentsId: wc.id,
        tabId: placeId(tabId),
        workspaceId: placeId(workspaceId),
        downloadOpener: validDownloadOpener(downloadOpener) ?? undefined,
    };
    registry.set(key, reg);
    if (previous != null) {
        pushInputGate(liveContents(previous.webContentsId));
    }
    wc.once("destroyed", () => {
        watchers.delete(reg.webContentsId);
        synthetic.forget(reg.webContentsId);
        emulated.delete(reg.webContentsId);
        allowedDownloads.delete(reg.webContentsId);
        pendingDownloads.delete(reg.webContentsId);
        heldButtons.delete(reg.webContentsId);
        readerContexts.delete(reg.webContentsId);
        dropInputGate(reg.webContentsId);
        if (registry.get(key)?.webContentsId === reg.webContentsId) {
            registry.delete(key);
        }
    });
    applyControl(key);
}

// moltenbrowsercontrol: wavesrv marks a tab as driven by an agent, or releases it (Stop, the agent left).
export function setBrowserAgentControl(data: ControlData): void {
    if (!fromWavesrv(data?.token) || !validRegistration(data?.blockid, data?.browsertabid, 1)) {
        return;
    }
    const key = webviewKey(data.blockid, data.browsertabid);
    if (data.controlled && data.privateconfirmed === true) {
        privateShared.add(key);
    } else {
        privateShared.delete(key);
    }
    if (data.controlled) {
        controlled.add(key);
    } else {
        controlled.delete(key);
    }
    applyControl(key);
}

// A tab the agent just opened registers its webview once the panel has mounted it: the first call waits for it a
// moment instead of failing.
async function registeredContents(key: string): Promise<WebContents> {
    const deadline = Date.now() + RegistrationWaitMs;
    for (;;) {
        const reg = registry.get(key);
        const wc = reg ? liveContents(reg.webContentsId) : null;
        if (wc != null || Date.now() >= deadline || !controlled.has(key)) {
            return wc;
        }
        await new Promise((resolve) => setTimeout(resolve, RegistrationPollMs));
    }
}

// moltenbrowsercdp: one allow-listed DevTools method on a controlled, registered tab. The debugger attaches on first
// use and detaches when control ends.
export async function runBrowserAgentCdp(data: CdpCallData): Promise<any> {
    if (!fromWavesrv(data?.token)) {
        throw new Error("only MoltenTerm's agent sessions can drive a browser tab");
    }
    const operation = isMoltenOperation(data?.method);
    if (!operation && !cdpMethodAllowed(data?.method)) {
        throw new Error(`DevTools method not allowed: ${String(data?.method).slice(0, 80)}`);
    }
    if (!validRegistration(data.blockid, data.browsertabid, 1)) {
        throw new Error("no such tab");
    }
    const key = webviewKey(data.blockid, data.browsertabid);
    if (!controlled.has(key)) {
        throw new Error("This tab is not under agent control");
    }
    const wc = await registeredContents(key);
    if (wc == null) {
        throw new Error("The tab's page is not loaded: show its MoltenTerm tab");
    }
    // The wait may have outlived the agent's control of the tab.
    if (!controlled.has(key)) {
        throw new Error("This tab is not under agent control");
    }
    if (privateRefused(key, wc)) {
        applyControl(key);
        throw new Error(PrivateRefusedMessage);
    }
    if (operation) {
        return runOperation(wc, data.method, data.params);
    }
    if (isSyntheticInputMethod(data.method)) {
        await whenInputGateArmed(wc);
        // The wait may have outlived the agent's control of the tab, or the page.
        if (!controlled.has(key) || wc.isDestroyed()) {
            throw new Error("This tab is not under agent control");
        }
        if (privateRefused(key, wc)) {
            applyControl(key);
            throw new Error(PrivateRefusedMessage);
        }
    }
    attachDebugger(wc);
    let params = data.params ?? {};
    if (isSyntheticInputMethod(data.method)) {
        if (!inputHostMatches(wc.getURL(), params.moltenhost)) {
            throw new Error(SiteChangedError);
        }
        params = sanitizeInputParams(data.method, params);
        if (params == null) {
            throw new Error("bad input parameters");
        }
        if (data.method === "Input.dispatchKeyEvent") {
            return pressInPage(
                wc,
                params,
                data.params.moltenhost,
                () => controlled.has(key) && !privateRefused(key, wc)
            );
        }
        const signature = expectedSignature(data.method, params);
        if (signature != null) {
            synthetic.expect(wc.id, signature, Date.now(), inputGateArmed(wc) ? [] : ["page"]);
        }
    } else if (data.method === "Emulation.setDeviceMetricsOverride") {
        params = sanitizeEmulationParams(params);
        if (params == null) {
            throw new Error("bad viewport size");
        }
    }
    const pressing = data.method === "Input.dispatchMouseEvent" && params.type === "mousePressed";
    if (pressing) {
        notePress(wc, true);
    }
    let result: any;
    try {
        result = await sendToDebugger(wc, data.method, params);
    } finally {
        if (pressing) {
            setTimeout(() => notePress(wc, false), AgentPressSettleMs);
        }
    }
    if (data.method === "Emulation.setDeviceMetricsOverride") {
        emulated.set(wc.id, { width: params.width, height: params.height });
    } else if (data.method === "Input.dispatchMouseEvent") {
        noteHeldButton(wc.id, params);
    }
    return data.method === "Accessibility.getFullAXTree" ? slimAxTree(result) : result;
}

// Every agent's DevTools call to a page goes through here: text and keys never do (#2956), since Chromium would commit
// them to the window's focused widget, a terminal of the tab view included.
function sendToDebugger(wc: WebContents, method: string, params: any): Promise<any> {
    if (NeverDebuggerMethods.has(method)) {
        return Promise.reject(new Error(`DevTools method not allowed: ${method}`));
    }
    return wc.debugger.sendCommand(method, params);
}

// A script that ran out of time is still queued in the page and may run later: timedOut, when given, tells that apart
// from a page that refused it.
function inPageWithin<T>(wc: WebContents, code: string, ms: number, fallback: T, timedOut: T = fallback): Promise<T> {
    return new Promise((resolve) => {
        const timer = setTimeout(() => resolve(timedOut), ms);
        wc.executeJavaScriptInIsolatedWorld(ReaderWorldId, [{ code }]).then(
            (value) => {
                clearTimeout(timer);
                resolve(value as T);
            },
            () => {
                // The document went (the key submitted a form, say): nothing is left to wait for.
                clearTimeout(timer);
                resolve(fallback);
            }
        );
    });
}

// One of the agent's key events, sent to the page's own widget (#2956): webContents.sendInputEvent delivers it to this
// page whatever has the window's focus, where DevTools' Input.dispatchKeyEvent goes to the window's focused widget. A key
// release waits until the page has handled it, so the next look at the focused element sees where the key moved it.
async function pressInPage(wc: WebContents, params: any, host: unknown, stillControlled: () => boolean): Promise<any> {
    const keys = guestKeyEvents(params);
    if (keys == null) {
        throw new Error("bad input parameters");
    }
    const armId = ++keyArmings;
    const armed = await inPageWithin<{ released: number; frame: boolean }>(
        wc,
        armKeysScript(Array.isArray(params.commands) ? params.commands : [], armId),
        KeyFenceMs,
        null
    );
    const refuse = (message: string): never => {
        // The commands armed for this key would otherwise run on the user's next key in the page.
        if (!wc.isDestroyed()) {
            void inPageWithin(wc, disarmKeysScript(armId), KeyFenceMs, null);
        }
        throw new Error(message);
    };
    // The user may have taken the tab over, or the page gone, while the page was asked.
    if (wc.isDestroyed() || !stillControlled()) {
        refuse("This tab is not under agent control");
    }
    // A navigation may have committed while the page was asked: the key must reach the site it was planned on only
    // (FR-BRW-008 AC7).
    if (!inputHostMatches(wc.getURL(), host)) {
        refuse(SiteChangedError);
    }
    const down = params.type !== "keyUp";
    // A key down whose target could not be checked is not sent; a release goes, so no key is left held down.
    if (down && armed == null) {
        refuse(PageNoAnswerError);
    }
    if (down && armed.frame === true) {
        refuse(FocusInFrameError);
    }
    if (keys.signature != null) {
        synthetic.expect(wc.id, keys.signature, Date.now(), inputGateArmed(wc) ? [] : ["page"]);
    }
    for (const event of keys.events) {
        wc.sendInputEvent(event);
    }
    if (!down && armed != null) {
        await inPageWithin(wc, awaitKeysScript(armed.released), KeyFenceMs + 500, false);
    }
    return {};
}

// Molten.insertText: the type action's text, committed in the page itself into its focused field (#2956).
async function insertTextOp(wc: WebContents, raw: any): Promise<any> {
    const params = insertTextParams(raw);
    if (params == null) {
        throw new Error("bad input parameters");
    }
    if (!inputHostMatches(wc.getURL(), params.host)) {
        throw new Error(SiteChangedError);
    }
    const out = await inPageWithin<any>(
        wc,
        insertTextScript(params.text),
        InsertTextMs,
        { ok: false, error: "rejected" },
        // The text may still be typed once the page's main thread is free: the agent must look before it types again.
        { ok: false, error: "timeout" }
    );
    if (out?.ok === true) {
        return { ok: true };
    }
    const error = ["nofield", "frame", "rejected", "timeout"].includes(out?.error) ? out.error : "rejected";
    return { ok: false, error };
}

function noteHeldButton(wcId: number, params: any): void {
    if (params.type === "mousePressed") {
        heldButtons.set(wcId, { x: params.x, y: params.y, button: params.button });
        return;
    }
    if (params.type === "mouseReleased") {
        heldButtons.delete(wcId);
    }
}

// The window keeps its keyboard focus where the user left it while the agent clicks (#971).
function notePress(wc: WebContents, pressing: boolean): void {
    const host = wc.isDestroyed() ? null : wc.hostWebContents;
    if (host == null || host.isDestroyed()) {
        return;
    }
    host.send(AgentPressChannel, wc.id, pressing);
}

// The developer's own developer tools may be open on the tab, docked or in their window (FR-BRW-022): the DevTools
// frontend and this debugger are separate clients of the page, and neither stops the other (DS-BRW-012).
function attachDebugger(wc: WebContents): void {
    if (!wc.debugger.isAttached()) {
        wc.debugger.attach(CdpProtocolVersion);
        // The page acts as focused although the window's focus stays with the user (#971): menus and fields the agent
        // opens do not close on a blur.
        wc.debugger.sendCommand("Emulation.setFocusEmulationEnabled", { enabled: true }).catch(() => {});
    }
}

// MoltenTerm's own isolated world in the page's main frame, for the fixed functions below; a new document gets a new
// one.
const readerContexts = new Map<number, { loaderId: string; contextId: number }>();

async function readerContext(wc: WebContents): Promise<number> {
    const tree = await wc.debugger.sendCommand("Page.getFrameTree", {});
    const frame = tree?.frameTree?.frame;
    if (typeof frame?.id !== "string") {
        throw new Error("no main frame");
    }
    const cached = readerContexts.get(wc.id);
    if (cached != null && cached.loaderId === frame.loaderId) {
        return cached.contextId;
    }
    const world = await wc.debugger.sendCommand("Page.createIsolatedWorld", {
        frameId: frame.id,
        worldName: "moltenterm-agent",
        grantUniveralAccess: false,
    });
    if (!Number.isInteger(world?.executionContextId)) {
        throw new Error("no isolated world");
    }
    readerContexts.set(wc.id, { loaderId: frame.loaderId, contextId: world.executionContextId });
    if (readerContexts.size > 200) {
        readerContexts.delete(readerContexts.keys().next().value);
    }
    return world.executionContextId;
}

// callOnNode runs a fixed function on a DOM node in MoltenTerm's isolated world: the node's wrapper there is not the
// page's, so page scripts cannot fake its properties.
async function callOnNode(
    wc: WebContents,
    backendNodeId: number,
    functionDeclaration: string,
    args: any[]
): Promise<any> {
    attachDebugger(wc);
    let contextId = await readerContext(wc);
    let resolved: any;
    try {
        resolved = await wc.debugger.sendCommand("DOM.resolveNode", { backendNodeId, executionContextId: contextId });
    } catch {
        // The world went with its document: make a new one, once.
        readerContexts.delete(wc.id);
        contextId = await readerContext(wc);
        resolved = await wc.debugger.sendCommand("DOM.resolveNode", { backendNodeId, executionContextId: contextId });
    }
    const objectId = resolved?.object?.objectId;
    if (typeof objectId !== "string") {
        throw new Error("node not found");
    }
    try {
        const out = await wc.debugger.sendCommand("Runtime.callFunctionOn", {
            objectId,
            functionDeclaration,
            arguments: args.map((value) => ({ value })),
            returnByValue: true,
            awaitPromise: false,
        });
        if (out?.exceptionDetails != null) {
            throw new Error("the function failed");
        }
        return out?.result?.value;
    } finally {
        wc.debugger.sendCommand("Runtime.releaseObject", { objectId }).catch(() => {});
    }
}

// Molten.inspect: what the element at a point, of a node, or with the focus is (DS-BRW-016), from fixed code.
async function inspectOp(wc: WebContents, raw: any): Promise<any> {
    const params = inspectParams(raw);
    if (params == null) {
        throw new Error("bad inspect parameters");
    }
    if (params.backendNodeId != null) {
        return callOnNode(
            wc,
            params.backendNodeId,
            `function () { return (${InspectElementSource})(this, false); }`,
            []
        );
    }
    const code = params.focused
        ? inspectFocusedScript(params.lean === true)
        : inspectPointScript(params.point.x, params.point.y);
    return wc.executeJavaScriptInIsolatedWorld(ReaderWorldId, [{ code }]);
}

// Molten.setField: form_input's fixed function on the field's node.
async function setFieldOp(wc: WebContents, raw: any): Promise<any> {
    const params = setFieldParams(raw);
    if (params == null) {
        throw new Error("bad field parameters");
    }
    try {
        return await callOnNode(wc, params.backendNodeId, SetFieldSource, [params.value]);
    } catch {
        return { ok: false, error: "gone" };
    }
}

type NavigateOutcome = { url: string; title: string; status: number; error: string; redirect?: string };

// Molten.navigate: loads a URL or moves in the history, and answers once the load ends (or at the timeout) with the
// final URL, the main frame's HTTP status and the load error, if any.
function navigateOp(wc: WebContents, raw: any): Promise<NavigateOutcome> {
    const params = navigateParams(raw);
    if (params == null) {
        return Promise.reject(new Error("Only http and https pages can be opened"));
    }
    return new Promise((resolve) => {
        let status = 0;
        let error = "";
        let started = false;
        let finished = false;
        let redirect = "";
        let waitingForSignIn = false;
        // A history move is stopped too when the entry's server now redirects elsewhere.
        let current = params.url ?? params.history?.expect;
        const onNavigate = (_e: Electron.Event, _url: string, code: number) => {
            status = code;
        };
        const onStart = () => {
            started = true;
        };
        const onFail = (_e: Electron.Event, code: number, description: string, _url: string, isMainFrame: boolean) => {
            // -3 is ERR_ABORTED: another navigation (a redirect by script, a download) replaced this one.
            if (isMainFrame && code !== -3) {
                error = description || `ERR_${-code}`;
            }
        };
        const finish = () => {
            if (finished) {
                return;
            }
            finished = true;
            clearTimeout(timer);
            offAsked();
            endAgentHttpNavigation(wc.id);
            wc.off("did-navigate", onNavigate);
            wc.off("did-start-loading", onStart);
            wc.off("did-fail-load", onFail);
            wc.off("did-stop-loading", onStop);
            wc.off("did-navigate-in-page", onInPage);
            wc.off("will-redirect", onRedirect);
            if (wc.isDestroyed()) {
                resolve({ url: "", title: "", status, error: error || "ERR_TAB_CLOSED" });
                return;
            }
            // MOLTENTERM-PATCH (#2482): the agent's navigation was held as a lookalike domain: a refusal only the
            // developer can lift, from the tab (FR-BRW-024 AC7).
            endAgentNavigation(wc.id);
            if (agentNavigationWasHeld(wc.id)) {
                resolve({ url: wc.getURL(), title: "", status: 0, error: LookalikeRefusalCode });
                return;
            }
            // MOLTENTERM-PATCH (#2726): the page asks for a sign-in only the developer can give: the agent is told to wait,
            // and the question stays open in the tab.
            if (waitingForSignIn) {
                resolve({ url: current ?? wc.getURL(), title: "", status: 0, error: SignInWaitingCode });
                return;
            }
            if (redirect !== "") {
                resolve({ url: wc.getURL(), title: "", status: 0, error: "", redirect });
                return;
            }
            resolve({ url: wc.getURL(), title: wc.getTitle(), status, error });
        };
        const onStop = () => {
            if (started) {
                finish();
            }
        };
        const onInPage = (_e: Electron.Event, _url: string, isMainFrame: boolean) => {
            if (isMainFrame && !wc.isLoading()) {
                finish();
            }
        };
        const onRedirect = (details: Electron.Event<Electron.WebContentsWillRedirectEventParams>) => {
            if (!details.isMainFrame || current == null) {
                return;
            }
            if (!redirectLeavesHost(current, details.url)) {
                current = details.url;
                return;
            }
            details.preventDefault();
            redirect = details.url.slice(0, 8192);
            finish();
        };
        const timer = setTimeout(finish, params.timeoutMs);
        const offAsked = onHttpAuthAsked((webContentsId) => {
            if (webContentsId === wc.id) {
                waitingForSignIn = true;
                finish();
            }
        });
        wc.on("will-redirect", onRedirect);
        wc.on("did-navigate", onNavigate);
        wc.on("did-start-loading", onStart);
        wc.on("did-fail-load", onFail);
        wc.on("did-stop-loading", onStop);
        wc.on("did-navigate-in-page", onInPage);
        beginAgentNavigation(wc.id); // MOLTENTERM-PATCH (#2482)
        beginAgentHttpNavigation(wc.id);
        if (params.url != null) {
            wc.loadURL(params.url).then(finish, finish);
            return;
        }
        const history = wc.navigationHistory;
        const { index, expect } = params.history;
        // The tab may have moved since wavesrv checked the entry: go only to the entry it allowed.
        if (index >= history.length() || history.getEntryAtIndex(index)?.url !== expect) {
            error = "ERR_HISTORY_CHANGED";
            finish();
            return;
        }
        history.goToIndex(index);
    });
}

// Molten.pageText: the fixed reading script, in a world of MoltenTerm's own.
async function pageTextOp(wc: WebContents, raw: any): Promise<any> {
    const params = pageTextParams(raw);
    if (params == null) {
        throw new Error("bad page text parameters");
    }
    const result = await wc.executeJavaScriptInIsolatedWorld(ReaderWorldId, [
        { code: pageTextScript(params.maxChars) },
    ]);
    return {
        text: typeof result?.text === "string" ? result.text.slice(0, params.maxChars) : "",
        length: Number.isFinite(result?.length) ? result.length : 0,
        source: typeof result?.source === "string" ? result.source : "body",
        title: typeof result?.title === "string" ? result.title.slice(0, 1000) : "",
    };
}

// The panel's pages are drawn on a transparent background; a page without a background of its own would come out
// black in a JPEG. The agent sees what a browser draws: the page over white.
function flattenOnWhite(image: Electron.NativeImage): Electron.NativeImage {
    const size = image.getSize();
    const bitmap = image.toBitmap();
    if (bitmap.length !== size.width * size.height * 4) {
        return image;
    }
    flattenBitmapOnWhite(bitmap);
    return nativeImage.createFromBitmap(bitmap, { width: size.width, height: size.height });
}

function encodeImage(image: Electron.NativeImage, format: "jpeg" | "png", quality: number): Buffer {
    return format === "png" ? image.toPNG() : image.toJPEG(quality);
}

// Molten.capture: the viewport or a region of it, in CSS pixels. capturePage paints a page whose MoltenTerm tab is
// hidden (stayHidden keeps it hidden from the page's point of view); the image is scaled down and encoded until it
// fits maxBytes.
async function captureOp(wc: WebContents, raw: any): Promise<any> {
    const params = captureParams(raw);
    if (params == null) {
        throw new Error("bad capture parameters");
    }
    const zoom = wc.getZoomFactor() || 1;
    const rect = params.clip
        ? {
              x: Math.round(params.clip.x * zoom),
              y: Math.round(params.clip.y * zoom),
              width: Math.max(1, Math.round(params.clip.width * zoom)),
              height: Math.max(1, Math.round(params.clip.height * zoom)),
          }
        : undefined;
    let image = await wc.capturePage(rect, { stayHidden: true });
    if (image.isEmpty()) {
        throw new Error("The page could not be captured: show its MoltenTerm tab once");
    }
    // An emulated viewport is drawn from the panel's top-left corner, unscaled: the screenshot is that area, as far as
    // the panel shows it, and says which CSS size it covers.
    const emulatedSize = params.clip ? null : emulated.get(wc.id);
    let cssSize: { csswidth: number; cssheight: number } = null;
    if (emulatedSize != null) {
        const full = image.getSize();
        const crop = {
            x: 0,
            y: 0,
            width: Math.max(1, Math.min(full.width, Math.round(emulatedSize.width * zoom))),
            height: Math.max(1, Math.min(full.height, Math.round(emulatedSize.height * zoom))),
        };
        image = image.crop(crop);
        cssSize = { csswidth: crop.width / zoom, cssheight: crop.height / zoom };
    }
    const dip = image.getSize();
    const pixelScale = Math.max(1, ...(image.getScaleFactors?.() ?? [1]));
    let size = captureTargetSize(dip.width * pixelScale, dip.height * pixelScale, params.maxSide, params.scale);
    let format = params.format;
    let quality = params.quality;
    let resized: Electron.NativeImage = null;
    let resizedFor = "";
    for (let attempt = 0; attempt < 8; attempt++) {
        const sizeKey = `${size.width}x${size.height}`;
        if (resizedFor !== sizeKey) {
            resized = flattenOnWhite(image.resize({ width: size.width, height: size.height, quality: "good" }));
            resizedFor = sizeKey;
        }
        const data = encodeImage(resized, format, quality);
        if (data.length <= params.maxBytes || size.width <= 64) {
            const out = resized.getSize();
            return {
                data: data.toString("base64"),
                mimetype: format === "png" ? "image/png" : "image/jpeg",
                width: out.width,
                height: out.height,
                ...cssSize,
            };
        }
        if (format === "png") {
            format = "jpeg";
            quality = 90;
        } else if (quality > 50) {
            quality = Math.max(50, quality - 20);
        } else {
            size = { width: Math.round(size.width * 0.75), height: Math.round(size.height * 0.75) };
        }
    }
    throw new Error("The capture is too large");
}

function runOperation(wc: WebContents, method: string, params: any): Promise<any> {
    switch (method) {
        case OpNavigate:
            return navigateOp(wc, params);
        case OpPageText:
            return pageTextOp(wc, params);
        case OpCapture:
            return captureOp(wc, params);
        case OpInspect:
            return inspectOp(wc, params);
        case OpSetField:
            return setFieldOp(wc, params);
        case OpInsertText:
            return insertTextOp(wc, params);
        case OpHttpAuthState:
            return Promise.resolve(httpAuthStateOf(wc.id));
    }
    return Promise.reject(new Error("unknown operation"));
}

// A Wave tab view showing a tab under agent control stays in emain's cache (DS-BRW-010): evicting it would destroy the
// page the agent drives and reads.
export function hostsControlledTab(hostWebContentsId: number): boolean {
    for (const key of controlled) {
        const reg = registry.get(key);
        const wc = reg ? liveContents(reg.webContentsId) : null;
        if (wc?.hostWebContents?.id === hostWebContentsId) {
            return true;
        }
    }
    return false;
}

// A Wave tab view showing a browser panel with a loaded page stays too, whoever drives it (#375): the wake refresh and
// the cache eviction would otherwise destroy a page the user signed in to and an agent's next run relies on.
export function hostsBrowserPage(hostWebContentsId: number): boolean {
    for (const reg of registry.values()) {
        const wc = liveContents(reg.webContentsId);
        if (wc?.hostWebContents?.id === hostWebContentsId && holdsPage(wc.getURL())) {
            return true;
        }
    }
    return false;
}

// The preload asks, synchronously, whether a press or key down in the page's main frame may reach the page
// (emain/moltenterm-webview-input-gate.ts): yes for a page under no agent's control and for the agent's own input,
// claimed by sequence; the user's is held back (#971). before-input-event and before-mouse-event also hold back native
// input the page's frames get. The preload asks only while an agent controls the page, or until it has been told it
// does not: its hello, sent once per document, is answered with the state, and it answers a message that says an agent
// controls the page with the number of that message (a synchronous caller of either is not left waiting).
function pageInput(event: Electron.IpcMainEvent, report: unknown): void {
    if (isGateHello(report)) {
        pushInputGate(event.sender);
        event.returnValue = true;
        return;
    }
    const armedSeq = gateArmedSeq(report);
    if (armedSeq != null) {
        noteInputGateArmed(event.sender, armedSeq);
        event.returnValue = true;
        return;
    }
    event.returnValue = pageInputAllowed(event.sender, report);
}

function pageInputAllowed(sender: WebContents, report: unknown): boolean {
    for (const [key, reg] of registry) {
        if (reg.webContentsId !== sender.id || !controlled.has(key)) {
            continue;
        }
        const signature = pageSignature(report);
        if (signature != null && synthetic.claim(sender.id, "page", signature, Date.now())) {
            return true;
        }
        noteUserInput(sender);
        return false;
    }
    return true;
}

export function initMoltentermBrowserAgent(ask: DownloadAsk): void {
    askDownload = ask;
    onAppIpc(WebviewRegisteredChannel, register);
    onGuestIpc(WebviewInputChannel, pageInput);
    onBlockConverted(revokeControlOfBlock); // MOLTENTERM-PATCH (#2727)
}
