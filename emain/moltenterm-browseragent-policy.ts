// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The DevTools operations an agent session may run on a browser panel tab (DS-BRW-012). emain is the last gate: wavesrv
// decides which tool runs which method, and emain executes only these, on registered panel webviews under agent
// control. Anything else is refused, raw passthrough included: no cookies, storage, IndexedDB, cache, targets, browser
// or request interception, ever.
//
// Runtime.evaluate / Runtime.callFunctionOn are not listed: emain runs them itself, for its fixed functions in
// MoltenTerm's isolated world only (Molten.inspect, Molten.setField). JavaScript in the page's world comes with its
// opt-in (FR-BRW-012). DOM.setFileInputFiles is not listed either: no tool supplies files, and a file input opens the
// user's own file chooser after the user's Allow (FR-BRW-010).
//
// The list is exactly the methods pkg/molten/browseragent sends (#663): Page.navigate in particular stays out, so a
// navigation always goes through Molten.navigate and its checks. moltenterm-browseragent-policy.test.ts reads the Go
// sources and fails when a method is allowed but unused, or used but not allowed.

export const CdpProtocolVersion = "1.3";

export const CdpAllowedMethods: ReadonlySet<string> = new Set([
    "Page.getNavigationHistory",
    "Page.getLayoutMetrics",
    "Accessibility.getFullAXTree",
    "Accessibility.disable",
    "DOM.getDocument",
    "DOM.describeNode",
    "DOM.getBoxModel",
    "DOM.scrollIntoViewIfNeeded",
    "Input.dispatchMouseEvent",
    // Never forwarded to the debugger: emain sends the keys to the page's own widget (guestKeyEvents, #2956).
    "Input.dispatchKeyEvent",
    "Emulation.setDeviceMetricsOverride",
]);

// The DevTools methods emain never sends to a page's debugger, whoever asks (#2956). Chromium commits them to the focused
// widget of the window, not to the page whose debugger runs them: while the user's focus is in a terminal of the tab
// view, an agent's text and keys, Enter included, would reach that terminal. Text goes through Molten.insertText and
// keys through the page's own widget instead.
export const NeverDebuggerMethods: ReadonlySet<string> = new Set([
    "Input.insertText",
    "Input.dispatchKeyEvent",
    "Input.imeSetComposition",
]);

export function cdpMethodAllowed(method: unknown): boolean {
    return typeof method === "string" && CdpAllowedMethods.has(method);
}

// MoltenTerm's own operations (FR-BRW-009): emain runs them with fixed code, so wavesrv names an operation and its
// bounded parameters, never a script. Must match the op* constants in pkg/molten/browseragent/pages.go.
export const OpNavigate = "Molten.navigate";
export const OpPageText = "Molten.pageText";
export const OpCapture = "Molten.capture";
export const OpInspect = "Molten.inspect";
export const OpSetField = "Molten.setField";
// The type action's text, committed in the page itself into its focused field (#2956).
export const OpInsertText = "Molten.insertText";
// Whether the tab waits for the developer's HTTP sign-in, and for which host: two fields, never a credential (#2726).
export const OpHttpAuthState = "Molten.httpAuthState";
export const MoltenOperations: ReadonlySet<string> = new Set([
    OpNavigate,
    OpPageText,
    OpCapture,
    OpInspect,
    OpSetField,
    OpInsertText,
    OpHttpAuthState,
]);

export function isMoltenOperation(method: unknown): boolean {
    return typeof method === "string" && MoltenOperations.has(method);
}

// history moves to the entry wavesrv checked: index, which must still hold the URL expect.
export type NavigateParams = { url?: string; history?: { index: number; expect: string }; timeoutMs: number };
export type PageTextParams = { maxChars: number };
export type CaptureParams = {
    clip?: { x: number; y: number; width: number; height: number };
    maxSide: number;
    scale: number;
    format: "jpeg" | "png";
    quality: number;
    maxBytes: number;
};

const MaxNavigateTimeoutMs = 30000;
const MaxUrlLength = 8192;
const MaxPageTextChars = 2_000_000;
const MaxClipSide = 20000;

function finiteNumber(v: unknown): v is number {
    return typeof v === "number" && Number.isFinite(v);
}

function clamp(v: number, lo: number, hi: number): number {
    return Math.min(Math.max(v, lo), hi);
}

// Only http(s) pages, without credentials in the URL (DS-BRW-015); wavesrv checks the same, emain is the last gate.
export function webPageUrl(url: unknown): string {
    if (typeof url !== "string" || url.length > MaxUrlLength) {
        return null;
    }
    try {
        const u = new URL(url);
        if ((u.protocol !== "http:" && u.protocol !== "https:") || u.username !== "" || u.password !== "") {
            return null;
        }
        return u.toString();
    } catch {
        return null;
    }
}

export function navigateParams(params: any): NavigateParams {
    const timeoutMs = finiteNumber(params?.timeoutms)
        ? clamp(params.timeoutms, 1000, MaxNavigateTimeoutMs)
        : MaxNavigateTimeoutMs;
    if (params?.history != null) {
        const index = params.history.index;
        const expect = params.history.expect;
        if (params.url != null || !Number.isInteger(index) || index < 0 || typeof expect !== "string") {
            return null;
        }
        if (expect !== "about:blank" && webPageUrl(expect) == null) {
            return null;
        }
        return { history: { index, expect }, timeoutMs };
    }
    const url = webPageUrl(params?.url);
    return url == null ? null : { url, timeoutMs };
}

// The properties read_page and find use (pkg/molten/browseragent/axtree.go); the rest of a node stays in emain.
const AxProperties = new Set([
    "editable",
    "checked",
    "selected",
    "expanded",
    "pressed",
    "disabled",
    "required",
    "level",
    "url",
]);

function axValue(v: any): any {
    if (v == null || v.value == null) {
        return undefined;
    }
    const value = typeof v.value === "string" ? v.value.slice(0, 2000) : v.value;
    return typeof value === "object" ? undefined : { value };
}

// A large page's tree is tens of megabytes as DevTools sends it (name sources, ignored reasons, every property): only
// what the reading tools use crosses to wavesrv.
export function slimAxTree(tree: any): any {
    const nodes = Array.isArray(tree?.nodes) ? tree.nodes : [];
    return {
        nodes: nodes.map((n: any) => {
            const slim: any = { nodeId: n?.nodeId, ignored: n?.ignored === true };
            for (const field of ["role", "name", "value", "description"]) {
                const v = axValue(n?.[field]);
                if (v !== undefined) {
                    slim[field] = v;
                }
            }
            const props = (Array.isArray(n?.properties) ? n.properties : [])
                .filter((p: any) => AxProperties.has(p?.name))
                .map((p: any) => ({ name: p.name, value: axValue(p.value) ?? {} }));
            if (props.length > 0) {
                slim.properties = props;
            }
            if (Array.isArray(n?.childIds) && n.childIds.length > 0) {
                slim.childIds = n.childIds;
            }
            if (n?.parentId != null) {
                slim.parentId = n.parentId;
            }
            if (Number.isInteger(n?.backendDOMNodeId)) {
                slim.backendDOMNodeId = n.backendDOMNodeId;
            }
            return slim;
        }),
    };
}

// A main-frame redirect to another host stops, so wavesrv can ask for its site before it loads (NFR-BRW-005).
export function redirectLeavesHost(from: string, to: string): boolean {
    try {
        return new URL(from).host.toLowerCase() !== new URL(to).host.toLowerCase();
    } catch {
        return true;
    }
}

export function pageTextParams(params: any): PageTextParams {
    if (!finiteNumber(params?.maxchars) || params.maxchars < 1) {
        return null;
    }
    return { maxChars: Math.floor(Math.min(params.maxchars, MaxPageTextChars)) };
}

export function captureParams(params: any): CaptureParams {
    if (params?.format !== "jpeg" && params?.format !== "png") {
        return null;
    }
    const rtn: CaptureParams = {
        maxSide: finiteNumber(params.maxside) ? Math.round(clamp(params.maxside, 64, 4096)) : 1568,
        scale: finiteNumber(params.scale) ? clamp(params.scale, 0.1, 1) : 1,
        format: params.format,
        quality: finiteNumber(params.quality) ? Math.round(clamp(params.quality, 10, 100)) : 80,
        maxBytes: finiteNumber(params.maxbytes) ? Math.round(clamp(params.maxbytes, 50_000, 4 << 20)) : 1 << 20,
    };
    if (params.clip != null) {
        const { x, y, width, height } = params.clip;
        if (![x, y, width, height].every(finiteNumber) || x < 0 || y < 0 || width < 1 || height < 1) {
            return null;
        }
        if (x + width > MaxClipSide || y + height > MaxClipSide) {
            return null;
        }
        rtn.clip = { x, y, width, height };
    }
    return rtn;
}

// The image size for a capture: at most maxSide on the long side, times scale, never larger than the capture itself.
export function captureTargetSize(
    width: number,
    height: number,
    maxSide: number,
    scale: number
): { width: number; height: number } {
    const long = Math.max(width, height);
    if (long <= 0) {
        return { width: 0, height: 0 };
    }
    const factor = (Math.min(long, maxSide) / long) * scale;
    return { width: Math.max(1, Math.round(width * factor)), height: Math.max(1, Math.round(height * factor)) };
}

// Composites a premultiplied BGRA bitmap over white, in place: each channel gains what the pixel's alpha leaves.
export function flattenBitmapOnWhite(bitmap: Uint8Array): void {
    for (let i = 0; i + 3 < bitmap.length; i += 4) {
        const rest = 255 - bitmap[i + 3];
        if (rest === 0) {
            continue;
        }
        bitmap[i] = Math.min(255, bitmap[i] + rest);
        bitmap[i + 1] = Math.min(255, bitmap[i + 1] + rest);
        bitmap[i + 2] = Math.min(255, bitmap[i + 2] + rest);
        bitmap[i + 3] = 255;
    }
}

// The fixed script get_page_text runs in an isolated world (DS-BRW-014): the page's own scripts cannot change what it
// reads, and form field values are not part of innerText. maxChars is a validated integer.
export function pageTextScript(maxChars: number): string {
    const max = Math.floor(maxChars);
    return `(() => {
    const text = (el) => (el && typeof el.innerText === "string" ? el.innerText : "");
    let source = "body";
    let root = document.body;
    const main = document.querySelector("main, [role=main]");
    const articles = document.querySelectorAll("article");
    if (main && text(main).trim() !== "") {
        source = "main";
        root = main;
    } else if (articles.length === 1 && text(articles[0]).trim() !== "") {
        source = "article";
        root = articles[0];
    }
    const all = text(root);
    const chars = Array.from(all);
    return { text: chars.slice(0, ${max}).join(""), length: chars.length, source, title: String(document.title || "") };
})()`;
}

// A world of its own for MoltenTerm's reading script: 0 is the page's, 999 Electron's preload world.
export const ReaderWorldId = 1301;

// The agent's own input (Input.* through the debugger) must not read as the user's.
export function isSyntheticInputMethod(method: string): boolean {
    return method.startsWith("Input.");
}

const MouseEventTypes = new Set(["mousePressed", "mouseReleased", "mouseMoved", "mouseWheel"]);
// No middle button: on Linux it pastes the selection, outside the page.
const MouseButtons = new Set(["none", "left", "right"]);
const KeyEventTypes = new Set(["keyDown", "keyUp", "rawKeyDown", "char"]);
// Selection and undo only: copy, cut and paste would reach the user's clipboard, outside the page (FR-BRW-010 AC6).
export const AllowedEditingCommands: ReadonlySet<string> = new Set(["selectAll", "undo", "redo"]);
const MaxInsertText = 10000;
const MaxKeyField = 32;
const MaxCoordinate = 100000;
const MaxWheelDelta = 10000;

function wholeIn(v: unknown, lo: number, hi: number): v is number {
    return Number.isInteger(v) && (v as number) >= lo && (v as number) <= hi;
}

function shortString(v: unknown, max: number): v is string {
    return typeof v === "string" && v.length <= max;
}

const ModCtrl = 2;
const ModMeta = 4;
const ModShift = 8;

// Copy, cut and paste shortcuts on every system (FR-BRW-010 AC6): on Windows and Linux the page's engine runs them from
// the key itself, without any editing command, so dropping the commands is not enough.
export function isClipboardChord(key: string, code: string, modifiers: number): boolean {
    const k = String(key ?? "").toLowerCase();
    const c = String(code ?? "");
    if (
        (modifiers & (ModCtrl | ModMeta)) !== 0 &&
        (["c", "x", "v"].includes(k) || ["KeyC", "KeyX", "KeyV"].includes(c))
    ) {
        return true;
    }
    if (k === "insert" || c === "Insert") {
        return (modifiers & (ModCtrl | ModShift)) !== 0;
    }
    if (k === "delete" || c === "Delete") {
        return (modifiers & ModShift) !== 0;
    }
    return k === "paste" || k === "copy" || k === "cut";
}

// The host of the page an input action was planned on must still be the tab's (FR-BRW-008 AC7): a key or a chunk of
// text that reaches a page of another site has skipped that site's permission.
export function inputHostMatches(pageUrl: string, expected: unknown): boolean {
    if (typeof expected !== "string" || expected === "") {
        return false;
    }
    try {
        const u = new URL(pageUrl);
        if (u.protocol !== "http:" && u.protocol !== "https:") {
            return false;
        }
        return u.host.toLowerCase() === expected;
    } catch {
        return false;
    }
}

export const SiteChangedError = "molten:site-changed";
// emain's refusal of a key while the page's focus is in a frame of another site (#2956): must match focusInFrameMarker
// in pkg/molten/browseragent/input.go.
export const FocusInFrameError = "molten:focus-in-frame";

// The Input.* events emain sends for wavesrv, rebuilt from known fields with bounded values; anything else is refused.
export function sanitizeInputParams(method: string, params: any): any {
    const modifiers = params?.modifiers ?? 0;
    if (!wholeIn(modifiers, 0, 15)) {
        return null;
    }
    if (method === "Input.dispatchMouseEvent") {
        const { type, x, y } = params ?? {};
        if (!MouseEventTypes.has(type) || !finiteNumber(x) || !finiteNumber(y)) {
            return null;
        }
        if (Math.abs(x) > MaxCoordinate || Math.abs(y) > MaxCoordinate) {
            return null;
        }
        const out: any = { type, x, y, modifiers };
        const button = params.button ?? "none";
        const buttons = params.buttons ?? 0;
        const clickCount = params.clickCount ?? 0;
        if (!MouseButtons.has(button) || !wholeIn(buttons, 0, 7) || !wholeIn(clickCount, 0, 3)) {
            return null;
        }
        out.button = button;
        out.buttons = buttons;
        out.clickCount = clickCount;
        if (type === "mouseWheel") {
            const deltaX = params.deltaX ?? 0;
            const deltaY = params.deltaY ?? 0;
            if (!finiteNumber(deltaX) || !finiteNumber(deltaY)) {
                return null;
            }
            if (Math.abs(deltaX) > MaxWheelDelta || Math.abs(deltaY) > MaxWheelDelta) {
                return null;
            }
            out.deltaX = deltaX;
            out.deltaY = deltaY;
        }
        return out;
    }
    if (method === "Input.dispatchKeyEvent") {
        const { type, key, code } = params ?? {};
        if (!KeyEventTypes.has(type) || !shortString(key, MaxKeyField) || !shortString(code ?? "", MaxKeyField)) {
            return null;
        }
        const keyCode = params.windowsVirtualKeyCode ?? 0;
        if (!wholeIn(keyCode, 0, 255)) {
            return null;
        }
        if (isClipboardChord(key, code ?? "", modifiers)) {
            return null;
        }
        const out: any = { type, key, code: code ?? "", windowsVirtualKeyCode: keyCode, modifiers };
        for (const field of ["text", "unmodifiedText"]) {
            if (params[field] == null) {
                continue;
            }
            if (!shortString(params[field], 8)) {
                return null;
            }
            out[field] = params[field];
        }
        if (Array.isArray(params.commands)) {
            const commands = params.commands.filter(
                (c: unknown) => typeof c === "string" && AllowedEditingCommands.has(c)
            );
            if (commands.length > 0) {
                out.commands = commands;
            }
        }
        return out;
    }
    return null;
}

const MinViewportSide = 100;
const MaxViewportSide = 4096;

// Emulation.setDeviceMetricsOverride for resize: a bounded size, the panel's own scale, never a mobile emulation.
export function sanitizeEmulationParams(params: any): {
    width: number;
    height: number;
    deviceScaleFactor: 0;
    mobile: false;
} {
    const { width, height } = params ?? {};
    if (!wholeIn(width, MinViewportSide, MaxViewportSide) || !wholeIn(height, MinViewportSide, MaxViewportSide)) {
        return null;
    }
    return { width, height, deviceScaleFactor: 0, mobile: false };
}

// What emain dispatched itself and what it then sees: a mouse press with its button and point (CSS pixels), or a key
// down with its key and code.
export type InputSignature =
    | { kind: "mouse"; button: string; x: number; y: number }
    | { kind: "key"; key: string; code: string };

export type InputChannel = "native" | "page";

type LedgerEntry = { seq: number; at: number; signature: InputSignature; claimed: Set<InputChannel> };

// An entry the page never reports (input into a frame, a page that stopped it) is forgotten after this long; it never
// covers anything but its own match.
export const SyntheticInputExpiryMs = 2000;
const PointTolerance = 2;

function signaturesMatch(expected: InputSignature, seen: InputSignature, zoom: number): boolean {
    if (expected.kind === "mouse" && seen.kind === "mouse") {
        if (expected.button !== seen.button) {
            return false;
        }
        const near = (a: number, b: number) =>
            Math.abs(a - b) <= PointTolerance || Math.abs(a / (zoom || 1) - b) <= PointTolerance;
        return near(seen.x, expected.x) && near(seen.y, expected.y);
    }
    if (expected.kind === "key" && seen.kind === "key") {
        if (expected.key !== seen.key) {
            return false;
        }
        return expected.code === "" || seen.code === "" || expected.code === seen.code;
    }
    return false;
}

// Takeover by sequence (FR-BRW-008 AC7, FR-BRW-010): each input the agent dispatches gets a sequence number. The
// native observer (before-input-event, before-mouse-event) and the page observer (the preload) each claim the oldest
// unclaimed entry that matches what they see, once; input that matches no entry is the user's, even while the agent
// is typing. No time window lets the user's own click through as the agent's.
export class SyntheticInputLedger {
    entries = new Map<number, LedgerEntry[]>();
    nextSeq = 1;

    // `settled` names the observers that will not see this input (#2852): the page's gate, while it does not ask yet,
    // never claims the entry, so it is born claimed by it instead of lingering for a later input to match.
    expect(wcId: number, signature: InputSignature, now: number, settled: InputChannel[] = []): number {
        const list = this.prune(wcId, now);
        const seq = this.nextSeq++;
        list.push({ seq, at: now, signature, claimed: new Set(settled) });
        this.entries.set(wcId, list);
        return seq;
    }

    claim(wcId: number, channel: InputChannel, seen: InputSignature, now: number, zoom = 1): boolean {
        const list = this.prune(wcId, now);
        const entry = list.find((e) => !e.claimed.has(channel) && signaturesMatch(e.signature, seen, zoom));
        if (entry == null) {
            return false;
        }
        entry.claimed.add(channel);
        if (entry.claimed.size >= 2) {
            list.splice(list.indexOf(entry), 1);
        }
        return true;
    }

    pending(wcId: number, now: number): number {
        return this.prune(wcId, now).length;
    }

    forget(wcId: number): void {
        this.entries.delete(wcId);
    }

    prune(wcId: number, now: number): LedgerEntry[] {
        const list = (this.entries.get(wcId) ?? []).filter((e) => now - e.at < SyntheticInputExpiryMs);
        if (list.length === 0) {
            this.entries.delete(wcId);
        } else {
            this.entries.set(wcId, list);
        }
        return list;
    }
}

// The signature an Input.* call will produce in the page, for the events that take over: presses and key downs.
export function expectedSignature(method: string, params: any): InputSignature {
    if (method === "Input.dispatchMouseEvent" && params?.type === "mousePressed") {
        return { kind: "mouse", button: params.button, x: params.x, y: params.y };
    }
    if (method === "Input.dispatchKeyEvent" && (params?.type === "keyDown" || params?.type === "rawKeyDown")) {
        return { kind: "key", key: params.key, code: params.code ?? "" };
    }
    return null;
}

const ElectronButtons: Record<string, string> = { left: "left", middle: "middle", right: "right" };
const DomButtons = ["left", "middle", "right"];

export function nativeMouseSignature(mouse: any): InputSignature {
    return {
        kind: "mouse",
        button: ElectronButtons[mouse?.button] ?? "none",
        x: finiteNumber(mouse?.x) ? mouse.x : -1,
        y: finiteNumber(mouse?.y) ? mouse.y : -1,
    };
}

export function nativeKeySignature(input: any): InputSignature {
    return { kind: "key", key: String(input?.key ?? ""), code: String(input?.code ?? "") };
}

// The keys an agent presses go to the page's own widget through webContents.sendInputEvent (#2956), which Chromium
// delivers to that page whatever has the window's focus. Its key names are Electron's accelerator names.
const ElectronKeyNames: Record<string, string> = {
    Enter: "Enter",
    Tab: "Tab",
    Backspace: "Backspace",
    Delete: "Delete",
    Escape: "Escape",
    " ": "Space",
    ArrowUp: "Up",
    ArrowDown: "Down",
    ArrowLeft: "Left",
    ArrowRight: "Right",
    Home: "Home",
    End: "End",
    PageUp: "PageUp",
    PageDown: "PageDown",
    Insert: "Insert",
    ...Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`F${i + 1}`, `F${i + 1}`])),
};

// What Electron's key derives for a shifted key of the US layout: the page and before-input-event see these keys, so the
// agent's own key is told from the user's by them.
const UsShiftedKeys: Record<string, string> = {
    "0": ")",
    "1": "!",
    "2": "@",
    "3": "#",
    "4": "$",
    "5": "%",
    "6": "^",
    "7": "&",
    "8": "*",
    "9": "(",
    "-": "_",
    "=": "+",
    "[": "{",
    "]": "}",
    "\\": "|",
    ";": ":",
    "'": '"',
    ",": "<",
    ".": ">",
    "/": "?",
    "`": "~",
};

type GuestModifier = "alt" | "control" | "meta" | "shift";
export type GuestKeyEvent = { type: "keyDown" | "char" | "keyUp"; keyCode: string; modifiers: GuestModifier[] };
export type GuestKeys = { events: GuestKeyEvent[]; signature: InputSignature };

function modifierNames(modifiers: number): GuestModifier[] {
    const names: GuestModifier[] = [];
    if (modifiers & 1) {
        names.push("alt");
    }
    if (modifiers & ModCtrl) {
        names.push("control");
    }
    if (modifiers & ModMeta) {
        names.push("meta");
    }
    if (modifiers & ModShift) {
        names.push("shift");
    }
    return names;
}

// guestKeyEvents turns one sanitised Input.dispatchKeyEvent into the events sendInputEvent takes, and the key the page
// will then see (what Electron derives, which the takeover ledger matches). A key down that types sends its character as
// a char event; a key that types nothing never sends one, since Electron would type the key's name. null for a key it
// cannot name.
export function guestKeyEvents(params: any): GuestKeys {
    const key = params?.key;
    if (typeof key !== "string" || key === "") {
        return null;
    }
    const modifiers = modifierNames(params.modifiers ?? 0);
    let keyCode = ElectronKeyNames[key];
    let seenKey = key;
    let seenCode = typeof params.code === "string" ? params.code : "";
    if (keyCode == null) {
        const chars = Array.from(key);
        if (chars.length !== 1 || /[\p{Cc}\p{Cf}\s]/u.test(key)) {
            return null;
        }
        keyCode = key;
        const shifted = modifiers.includes("shift");
        if (/^[a-zA-Z]$/.test(key)) {
            // Electron types the letter as its keyCode is written, and its key follows the shift modifier.
            if (key === key.toUpperCase() || shifted) {
                keyCode = key.toUpperCase();
                seenKey = keyCode;
                if (!shifted) {
                    modifiers.push("shift");
                }
            }
        } else if (key.charCodeAt(0) < 128) {
            seenKey = shifted && UsShiftedKeys[key] != null ? UsShiftedKeys[key] : key;
        } else {
            // A character of no US key: Electron types it, with no key or code of its own.
            seenKey = "";
            seenCode = "";
        }
    }
    const text = typeof params.text === "string" && params.text !== "";
    const one = (type: GuestKeyEvent["type"]): GuestKeyEvent => ({ type, keyCode, modifiers: [...modifiers] });
    let events: GuestKeyEvent[];
    switch (params.type) {
        case "rawKeyDown":
            events = [one("keyDown")];
            break;
        case "keyDown":
            events = text ? [one("keyDown"), one("char")] : [one("keyDown")];
            break;
        case "char":
            if (!text) {
                return null;
            }
            events = [one("char")];
            break;
        case "keyUp":
            events = [one("keyUp")];
            break;
        default:
            return null;
    }
    const down = params.type === "keyDown" || params.type === "rawKeyDown";
    return { events, signature: down ? { kind: "key", key: seenKey, code: seenCode } : null };
}

// The preload's report (emain/preload-webview.ts); null when it is not one, which counts as the user's input.
export function pageSignature(report: any): InputSignature {
    if (report?.type === "mousedown" && Number.isInteger(report.button)) {
        if (!finiteNumber(report.x) || !finiteNumber(report.y)) {
            return null;
        }
        return { kind: "mouse", button: DomButtons[report.button] ?? "none", x: report.x, y: report.y };
    }
    if (report?.type === "keydown" && shortString(report.key, 64) && shortString(report.code ?? "", 64)) {
        return { kind: "key", key: report.key, code: report.code ?? "" };
    }
    return null;
}

export type InspectParams = {
    backendNodeId?: number;
    point?: { x: number; y: number };
    focused?: boolean;
    lean?: boolean;
};

export function inspectParams(params: any): InspectParams {
    if (params?.focused === true) {
        return params.lean === true ? { focused: true, lean: true } : { focused: true };
    }
    if (Number.isInteger(params?.backendnodeid) && params.backendnodeid > 0) {
        return { backendNodeId: params.backendnodeid };
    }
    if (finiteNumber(params?.x) && finiteNumber(params?.y) && params.x >= 0 && params.y >= 0) {
        if (params.x > MaxCoordinate || params.y > MaxCoordinate) {
            return null;
        }
        return { point: { x: params.x, y: params.y } };
    }
    return null;
}

export type SetFieldParams = { backendNodeId: number; value: string | number | boolean };

export function setFieldParams(params: any): SetFieldParams {
    const value = params?.value;
    if (!Number.isInteger(params?.backendnodeid) || params.backendnodeid <= 0) {
        return null;
    }
    if (typeof value === "string" ? value.length > MaxInsertText : typeof value !== "boolean" && !finiteNumber(value)) {
        return null;
    }
    return { backendNodeId: params.backendnodeid, value };
}

const SensitiveFrameSource = /\b(payment|checkout|billing|sign[-_]?in|log[-_]?in|auth(?:entication)?)\b/i;

export function sensitiveFrameSource(title: string, source: string): boolean {
    return SensitiveFrameSource.test(`${title ?? ""} ${source ?? ""}`);
}

// The fixed function Molten.inspect runs on an element in MoltenTerm's isolated world: the page's scripts cannot
// change what it reads. It says what the element is for the sensitive-action rules (DS-BRW-016) and the bar's line,
// never a field's value. Must match targetInfo in pkg/molten/browseragent/sensitive.go. With lean set (a key that
// types a character) it skips the label, the box and the form, which cost a layout on every key.
// Types are checked through the element's own window, never this world's constructors: an element of a same-origin
// frame comes from another realm, where instanceof would say it is no field at all and nothing would ask.
export const InspectElementSource = `(el, lean) => {
    const SensitiveAutocomplete = /(^|\\s)(cc-[a-z-]+|current-password|new-password|one-time-code)(\\s|$)/i;
    const CardName = /(card.?num|cc.?num|cc-?number|credit.?card|cvc|cvv|csc|card.?code|security.?code|card.?verif)/i;
    const SecretName = /(^|[^a-z])(pass(word|wd|code|phrase)?|pwd|otp|pin(code)?)([^a-z]|$)/i;
    const SensitiveFrameSource = /\b(payment|checkout|billing|sign[-_]?in|log[-_]?in|auth(?:entication)?)\b/i;
    const TextTypes = new Set(["", "text", "search", "email", "url", "tel", "number", "password", "date", "datetime-local", "month", "time", "week"]);
    if (el == null || el.nodeType !== 1) {
        return { found: false, kind: "element" };
    }
    const doc = el.ownerDocument || document;
    const win = doc.defaultView || window;
    const tagOf = (e) => (e && e.nodeType === 1 ? String(e.tagName).toLowerCase() : "");
    const isInput = (e) => tagOf(e) === "input";
    const isField = (e) => isInput(e) || tagOf(e) === "textarea";
    // Fields seen as passwords keep counting as one after a "show password" toggle made them text.
    const seenKey = "__moltentermSecretFields";
    const seen = globalThis[seenKey] || (globalThis[seenKey] = new WeakSet());
    try {
        for (const f of doc.querySelectorAll("input[type=password]")) {
            seen.add(f);
        }
    } catch {}
    const sensitive = (f) => {
        if (!isField(f)) {
            return false;
        }
        if ((f.getAttribute("type") || "").toLowerCase() === "password" || seen.has(f)) {
            return true;
        }
        if (SensitiveAutocomplete.test(f.getAttribute("autocomplete") || "")) {
            return true;
        }
        const names = ((f.getAttribute("name") || "") + " " + (f.getAttribute("id") || "")).replace(/([a-z])([A-Z])/g, "$1 $2");
        if (CardName.test(names) || SecretName.test(names)) {
            return true;
        }
        try {
            const masked = win.getComputedStyle(f).webkitTextSecurity;
            return Boolean(masked) && masked !== "none";
        } catch {
            return false;
        }
    };
    const tag = tagOf(el);
    if (tag === "iframe" || tag === "frame" || tag === "object" || tag === "embed") {
        const r = el.getBoundingClientRect();
        const title = el.getAttribute("title") || "";
        const source = el.getAttribute("src") || el.getAttribute("data") || "";
        const sensitiveDocument = Array.from(doc.querySelectorAll("input, textarea")).some(sensitive);
        const sensitiveFrame = SensitiveFrameSource.test(title + " " + source);
        return { found: true, kind: "frame", frame: true, framesensitive: sensitiveDocument || sensitiveFrame, framesource: source, label: title, rect: { x: r.x, y: r.y, width: r.width, height: r.height } };
    }
    const target = el.closest("a[href], button, input, select, textarea, label, [role=button], [role=link], [contenteditable=''], [contenteditable=true]") || el;
    const t = tagOf(target);
    const type = t === "input" ? (target.getAttribute("type") || "text").toLowerCase() : "";
    let control = target;
    if (t === "label" && target.control) {
        control = target.control;
    }
    const ctag = tagOf(control);
    const ctype = ctag === "input" ? String(control.type || "").toLowerCase() : "";
    const fileInput = ctag === "input" && ctype === "file";
    const editable = ctag === "textarea" || (ctag === "input" && TextTypes.has(ctype)) || Boolean(target.isContentEditable);
    let kind = "element";
    if (fileInput) {
        kind = "file";
    } else if (t === "a" || target.getAttribute("role") === "link") {
        kind = "link";
    } else if (ctag === "button" || target.getAttribute("role") === "button" || ["button", "submit", "reset", "image"].includes(ctype || type)) {
        kind = "button";
    } else if (ctype === "checkbox") {
        kind = "checkbox";
    } else if (ctype === "radio") {
        kind = "radio";
    } else if (ctag === "select") {
        kind = "select";
    } else if (editable) {
        kind = "textbox";
    }
    if (lean) {
        return { found: true, kind, sensitive: sensitive(control), editable, fileinput: fileInput, frame: false };
    }
    const form = control.form || target.closest("form");
    let scope = form != null ? Array.from(form.elements || []) : [];
    // A sign-in without a form element (a script sends it): the nearest few containers stand for the form, never the
    // whole page, where any button would ask.
    if (form == null && kind === "button") {
        let up = target.parentElement;
        for (let i = 0; i < 6 && up != null && up !== doc.body && up !== doc.documentElement && scope.length === 0; i++, up = up.parentElement) {
            const fields = Array.from(up.querySelectorAll("input, textarea"));
            if (fields.some(sensitive)) {
                scope = fields;
            }
        }
    }
    const formSensitive = scope.some(sensitive);
    // Any button of a form holding a sensitive field may send it, from script as well as as a submit button.
    const submitControl = kind === "button" && ctype !== "reset" && formSensitive;
    const text = (e) => (e && typeof e.innerText === "string" ? e.innerText : "");
    let label = control.getAttribute("aria-label") || target.getAttribute("aria-label") || "";
    if (!label && control.labels && control.labels.length > 0) {
        label = text(control.labels[0]);
    }
    if (!label) {
        label = control.getAttribute("placeholder") || target.getAttribute("title") || target.getAttribute("alt") || "";
    }
    if (!label && kind !== "textbox" && kind !== "select") {
        label = ["button", "submit", "reset"].includes(type) ? target.getAttribute("value") || "" : text(target);
    }
    const r = target.getBoundingClientRect();
    return {
        found: true,
        kind,
        label: String(label).slice(0, 200),
        sensitive: sensitive(control),
        editable,
        submitcontrol: submitControl,
        formsensitive: formSensitive,
        fileinput: fileInput,
        frame: false,
        link: target.closest("a[href]") != null,
        rect: { x: r.x, y: r.y, width: r.width, height: r.height },
    };
}`;

// The element under a point, through open shadow roots; a same-origin frame's own element is not looked into.
export function inspectPointScript(x: number, y: number): string {
    return `(() => {
    let el = document.elementFromPoint(${Number(x)}, ${Number(y)});
    while (el && el.shadowRoot && typeof el.shadowRoot.elementFromPoint === "function") {
        const inner = el.shadowRoot.elementFromPoint(${Number(x)}, ${Number(y)});
        if (inner == null || inner === el) {
            break;
        }
        el = inner;
    }
    return (${InspectElementSource})(el, false);
})()`;
}

// The focused element, through open shadow roots and same-origin frames; the page's body counts as no field.
export function inspectFocusedScript(lean: boolean): string {
    return `(() => {
    let el = document.activeElement;
    for (let i = 0; i < 20 && el; i++) {
        if (el.shadowRoot && el.shadowRoot.activeElement) {
            el = el.shadowRoot.activeElement;
            continue;
        }
        let inner = null;
        try {
            inner = el.contentDocument ? el.contentDocument.activeElement : null;
        } catch {
            inner = null;
        }
        if (inner && inner !== el.contentDocument.body) {
            el = inner;
            continue;
        }
        break;
    }
    if (el == null || el === document.body || el === document.documentElement || el === (el.ownerDocument && el.ownerDocument.body)) {
        return { found: false, kind: "element" };
    }
    return (${InspectElementSource})(el, ${lean ? "true" : "false"});
})()`;
}

export const InspectFocusedScript = inspectFocusedScript(false);

// The page's deep focused element, through open shadow roots and same-origin frames, and whether the focus is in a frame
// MoltenTerm's world cannot enter (a frame of another site): what the agent types there would reach nothing it can check.
const FocusedSource = `() => {
    let el = document.activeElement;
    for (let i = 0; i < 20 && el; i++) {
        if (el.shadowRoot && el.shadowRoot.activeElement) {
            el = el.shadowRoot.activeElement;
            continue;
        }
        const tag = String(el.tagName || "").toLowerCase();
        if (tag !== "iframe" && tag !== "frame") {
            break;
        }
        let inner = null;
        try {
            inner = el.contentDocument ? el.contentDocument.activeElement : null;
        } catch {
            inner = null;
        }
        if (inner == null) {
            return { el, frame: true };
        }
        el = inner;
    }
    return { el, frame: false };
}`;

export type InsertTextParams = { text: string; host: string };

export function insertTextParams(params: any): InsertTextParams {
    if (typeof params?.text !== "string" || params.text === "" || params.text.length > MaxInsertText) {
        return null;
    }
    return { text: params.text, host: typeof params.moltenhost === "string" ? params.moltenhost : "" };
}

// Molten.insertText's fixed function (#2956): the text is committed in the page itself, into its focused field, so it
// cannot land anywhere else, whatever has the window's focus. A beforeinput the page can cancel comes first, as a typed
// text's does (rich editors insert it themselves), then the editing command, which fires input and keeps the undo stack.
// It answers ok, or why nothing was typed: nofield (nothing that takes text has the focus), frame (the focus is in a frame
// of another site) or rejected (the field refused it).
export function insertTextScript(text: string): string {
    return `((text) => {
    const found = (${FocusedSource})();
    if (found.frame) {
        return { ok: false, error: "frame" };
    }
    const el = found.el;
    const doc = el && el.ownerDocument;
    if (el == null || doc == null || el === doc.body || el === doc.documentElement) {
        return { ok: false, error: "nofield" };
    }
    const win = doc.defaultView || window;
    const TextTypes = new Set(["", "text", "search", "email", "url", "tel", "number", "password", "date", "datetime-local", "month", "time", "week"]);
    const tag = String(el.tagName || "").toLowerCase();
    const field = tag === "textarea" || (tag === "input" && TextTypes.has(String(el.type || "").toLowerCase()));
    if (!field && !el.isContentEditable) {
        return { ok: false, error: "nofield" };
    }
    if (field && (el.disabled || el.readOnly)) {
        return { ok: false, error: "rejected" };
    }
    if (!field) {
        // An editing host takes the text at its caret: one outside it would put the text elsewhere in the page.
        const root = el.getRootNode();
        const sel = typeof root.getSelection === "function" ? root.getSelection() : doc.getSelection();
        if (sel == null || sel.rangeCount === 0 || !el.contains(sel.anchorNode)) {
            return { ok: false, error: "nofield" };
        }
    }
    const before = new win.InputEvent("beforeinput", { inputType: "insertText", data: text, bubbles: true, cancelable: true, composed: true });
    if (!el.dispatchEvent(before)) {
        return { ok: true };
    }
    // A beforeinput listener that moved the focus would have the text land in a field the confirmation never showed.
    if ((${FocusedSource})().el !== el) {
        return { ok: false, error: "rejected" };
    }
    return doc.execCommand("insertText", false, text) ? { ok: true } : { ok: false, error: "rejected" };
})(${JSON.stringify(text)})`;
}

// How long emain waits for the page to have handled an agent's key before the next step (#2956): sendInputEvent does not
// answer, so the next look at the focused element could otherwise come before the key moved the focus. A page that never
// lets the key reach MoltenTerm's listener costs this once per key, never a key that lands elsewhere.
export const KeyFenceMs = 2000;

// How long the type action waits for the page to commit its text: a page whose main thread is stuck answers rejected.
export const InsertTextMs = 5000;

// A key down whose target the page did not let MoltenTerm check in time is not sent (#2956): it could land in a frame of
// another site. The agent may try again.
export const PageNoAnswerError =
    "The page did not answer in time, so the key was not sent: wait for the page to load, then try again";

// The key fence's arming, in MoltenTerm's isolated world (#2956): listeners on the windows of the page and its
// same-origin frames count each key release, run the macOS editing commands of a key down (select all, undo, redo)
// unless the page prevented it, as Chromium does for DevTools' commands, and wake the fence. It answers the count so far
// and whether the focus is in a frame of another site, where the key would reach nothing.
//
// The commands wait for the agent's own key down only: one emain then refuses to send is disarmed (disarmKeysScript), and
// commands never taken lapse after KeyFenceMs, so the user's next key never runs an agent's undo or select all.
export function armKeysScript(commands: string[], armId = 0): string {
    const allowed = commands.filter((c) => AllowedEditingCommands.has(c));
    return `((commands, armId) => {
    const state = globalThis.__moltentermKeys || (globalThis.__moltentermKeys = { released: 0, wake: [], hooked: new WeakSet(), commands: null, down: null });
    const wakeAll = () => state.wake.splice(0).forEach((wake) => wake());
    const hook = (w, depth) => {
        if (w == null || depth > 5) {
            return;
        }
        try {
            if (!state.hooked.has(w)) {
                state.hooked.add(w);
                // Only the keys the browser delivers count: a page's own dispatchEvent must not release the fence.
                w.addEventListener("keydown", (e) => {
                    if (!e.isTrusted) {
                        return;
                    }
                    const armed = state.commands;
                    state.commands = null;
                    // Any key down the agent did not arm forgets an earlier one's commands: the user's own key, after a
                    // takeover between the agent's key down and its release, must never run the agent's undo.
                    state.down =
                        armed != null && Date.now() <= armed.until
                            ? { event: e, commands: armed.list, id: armed.id, until: Date.now() + ${KeyFenceMs} }
                            : null;
                }, true);
                w.addEventListener("keyup", (e) => {
                    if (!e.isTrusted) {
                        return;
                    }
                    const down = state.down;
                    state.down = null;
                    if (down != null && Date.now() <= down.until && !down.event.defaultPrevented) {
                        const doc = (down.event.target && down.event.target.ownerDocument) || w.document;
                        for (const c of down.commands) {
                            try {
                                doc.execCommand(c);
                            } catch {}
                        }
                    }
                    state.released++;
                    wakeAll();
                }, true);
            }
            for (let i = 0; i < w.frames.length; i++) {
                hook(w.frames[i], depth + 1);
            }
        } catch {}
    };
    hook(window, 0);
    state.commands = commands.length > 0 ? { list: commands, id: armId, until: Date.now() + ${KeyFenceMs} } : null;
    return { released: state.released, frame: (${FocusedSource})().frame };
})(${JSON.stringify(allowed)}, ${Number(armId) | 0})`;
}

// Takes back the commands of an arming whose key down emain refused to send, and those a key of the user's took
// meanwhile: an arming after it keeps its own.
export function disarmKeysScript(armId: number): string {
    return `((armId) => {
    const state = globalThis.__moltentermKeys;
    if (state == null) {
        return true;
    }
    if (state.commands != null && state.commands.id === armId) {
        state.commands = null;
    }
    if (state.down != null && state.down.id === armId) {
        state.down = null;
    }
    return true;
})(${Number(armId) | 0})`;
}

// Resolves once the page has handled a key release after the count armKeysScript answered, or after KeyFenceMs.
export function awaitKeysScript(released: number): string {
    return `new Promise((resolve) => {
    const state = globalThis.__moltentermKeys;
    if (state == null) {
        resolve(false);
        return;
    }
    const timer = setTimeout(() => resolve(false), ${KeyFenceMs});
    const check = () => {
        if (state.released > ${Number(released) | 0}) {
            clearTimeout(timer);
            resolve(true);
            return;
        }
        state.wake.push(check);
    };
    check();
})`;
}

// The fixed function form_input runs on its field in MoltenTerm's isolated world: it sets the value, the checked
// state or the option, then fires input and change so the page's own code sees the change.
export const SetFieldSource = `function (value) {
    const el = this;
    if (el == null || !el.isConnected) {
        return { ok: false, error: "gone" };
    }
    const fire = () => {
        el.dispatchEvent(new Event("input", { bubbles: true }));
        el.dispatchEvent(new Event("change", { bubbles: true }));
    };
    if (el instanceof HTMLSelectElement) {
        const want = String(value);
        const options = Array.from(el.options);
        const option = options.find((o) => o.value === want) || options.find((o) => o.text.trim() === want.trim());
        if (option == null) {
            return { ok: false, error: "option" };
        }
        option.selected = true;
        fire();
        return { ok: true };
    }
    if (el instanceof HTMLInputElement) {
        const type = el.type;
        if (type === "file") {
            return { ok: false, error: "file" };
        }
        if (type === "checkbox" || type === "radio") {
            el.checked = value === true || value === 1 || ["true", "on", "1", "checked", "yes"].includes(String(value).toLowerCase());
            fire();
            return { ok: true };
        }
        if (["button", "submit", "reset", "image", "hidden"].includes(type)) {
            return { ok: false, error: "unsupported" };
        }
        el.focus();
        el.value = String(value);
        fire();
        return { ok: true };
    }
    if (el instanceof HTMLTextAreaElement) {
        el.focus();
        el.value = String(value);
        fire();
        return { ok: true };
    }
    return { ok: false, error: "unsupported" };
}`;

// The host a download comes from, for the confirmation; "" for a URL without one (blob:, data:).
export function downloadHost(url: string): string {
    try {
        const u = new URL(url);
        if (u.protocol === "blob:") {
            return downloadHost(u.pathname);
        }
        return u.protocol === "http:" || u.protocol === "https:" ? u.host.toLowerCase() : "";
    } catch {
        return "";
    }
}

// The user's click or key in a controlled page is held back (FR-BRW-008, #971: taking over is explicit); wheel and
// moves stay free.
export function isTakeoverKey(input: { type: string }): boolean {
    return input?.type === "keyDown" || input?.type === "rawKeyDown";
}

export function isTakeoverMouse(mouse: { type: string }): boolean {
    return mouse?.type === "mouseDown";
}

const MaxIdLength = 200;

function validId(id: unknown): id is string {
    return typeof id === "string" && id !== "" && id.length <= MaxIdLength;
}

export function validRegistration(blockId: unknown, browserTabId: unknown, webContentsId: unknown): boolean {
    return (
        validId(blockId) && validId(browserTabId) && Number.isInteger(webContentsId) && (webContentsId as number) > 0
    );
}

export function webviewKey(blockId: string, browserTabId: string): string {
    return `${blockId}/${browserTabId}`;
}

// A panel tab holds a page worth keeping once it has loaded anything but a blank document: its state (a sign-in, a
// half-filled form) would be lost with its webview.
export function holdsPage(url: unknown): boolean {
    return typeof url === "string" && url !== "" && !url.startsWith("about:");
}
