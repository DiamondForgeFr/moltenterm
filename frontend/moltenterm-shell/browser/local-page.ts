// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Local and inline pages in the browser panel (FR-BRW-014, #1978). A page of `file:` or `data:` runs script next to
// this computer's files, and a terminal or an agent can queue one in a panel (wsh web open, molten open, a block
// created with a url, a page queued in the panel's meta). Such a tab does not load until the user says so, in the tab
// itself. Pure: the panel applies it, and nothing here blocks: every page opens with one click.
//
// A tab is allowed when the user typed its address, answered Open, or the file is remembered in browser:localpages.
// The allowance is saved with the tab (BrowserTab.allowed in the panel's saved tabs, a meta key a terminal cannot
// write), so a restart does not ask again.

import base64 from "base64-js";

// must match ConfigKey_BrowserLocalPages in pkg/wconfig/metaconsts.go
export const LocalPagesKey = "browser:localpages";
export const LocalPageAllow = "allow";

export const LocalFile = "file";
export const LocalData = "data";

// The file path or the start of the inline page a question shows is cut here.
const ShownPathMax = 300;
const ShownStartMax = 160;
const ShownHalf = 140;
const Base64Re = /^[A-Za-z0-9+/_-]*={0,2}$/;

export type LocalPages = Record<string, string>;

// file: path is the absolute path on this computer (a network location keeps its host in front: //host/share/x).
// data: mediaType, the start of the content and its length.
export type LocalPage = {
    kind: string;
    path?: string;
    mediaType?: string;
    start?: string;
    length?: number;
};

// What an address without a scheme (`/etc/hosts`, `report.html`, `../../x`) is relative to (#2847). A webview tag reads
// such a src against the app page, which a packaged app serves by its own scheme (molten-app://app/): a guest has no
// handler for that scheme, so the page would not load, and the question would no longer show the page the tab asked for.
// The panel resolves it itself, against the root of this computer's files, where it used to land when the app page was
// a file: a scheme-less address is a file, asks like any file, and never an address of the app. The same base in the
// dev server, whose page used to take a relative address for one of its own.
export const SchemelessBase = "file:///";

function safeDecode(text: string): string {
    try {
        return decodeURIComponent(text);
    } catch {
        return text;
    }
}

function filePathOf(u: URL): string {
    const path = safeDecode(u.pathname);
    if (u.hostname !== "" && u.hostname !== "localhost") {
        return "//" + u.hostname + path;
    }
    return /^\/[A-Za-z]:[/\\]/.test(path) ? path.slice(1) : path;
}

function dataStart(header: string, payload: string): string {
    if (/;\s*base64$/i.test(header)) {
        const chunk = payload.slice(0, ShownStartMax * 2);
        const whole = chunk.slice(0, chunk.length - (chunk.length % 4));
        if (!Base64Re.test(whole)) {
            return payload.slice(0, ShownStartMax);
        }
        try {
            return new TextDecoder().decode(base64.toByteArray(whole)).slice(0, ShownStartMax);
        } catch {
            return payload.slice(0, ShownStartMax);
        }
    }
    return safeDecode(payload.slice(0, ShownStartMax * 3)).slice(0, ShownStartMax);
}

function dataPageOf(href: string): LocalPage {
    const rest = href.slice("data:".length);
    const comma = rest.indexOf(",");
    const header = comma < 0 ? rest : rest.slice(0, comma);
    const payload = comma < 0 ? "" : rest.slice(comma + 1);
    const mediaType = header.split(";")[0].trim().toLowerCase() || "text/plain";
    return { kind: LocalData, mediaType, start: dataStart(header, payload), length: payload.length };
}

// The address a webview is given for a tab's address (#2847): the same text, except that one without a scheme is made
// absolute against SchemelessBase, so that the webview tag never reads it against the app page. What the tab holds back
// and asks about (localPageOf) and what the webview loads are one address. An address with a scheme is left as it is,
// an address of the app's own scheme included: the guest has no handler for it, and Electron main refuses to attach a
// webview that starts on it.
export function panelAddress(url: string): string {
    const text = String(url ?? "").trim();
    if (text === "" || URL.canParse(text)) {
        return url;
    }
    return URL.canParse(text, SchemelessBase) ? new URL(text, SchemelessBase).href : url;
}

// The local page an address opens, null for any other address. The address is read as the webview tag reads it:
// the URL parser drops tabs and line breaks (da\nta: is data:), ignores case and surrounding spaces, and an address
// without a scheme is a file (SchemelessBase).
export function localPageOf(url: string, base: string = SchemelessBase): LocalPage {
    const text = String(url ?? "").trim();
    if (text === "") {
        return null;
    }
    let u: URL;
    try {
        u = new URL(text, base);
    } catch {
        return null;
    }
    if (u.protocol === "file:") {
        return { kind: LocalFile, path: filePathOf(u) };
    }
    if (u.protocol === "data:") {
        return dataPageOf(u.href);
    }
    return null;
}

export function isLocalPage(url: string, base?: string): boolean {
    return localPageOf(url, base) != null;
}

// A file of this computer the panel shows, as a comment or a bookmark names it (FR-BRW-027, #2932). Stricter than
// localPageOf, which reads an address the way the webview tag does: here only an address written out as file:///<path>
// counts, never a bare path, and nothing that could reach another computer or read as another path than the one shown.
// must match LocalFile in pkg/molten/materials/localfile.go
export type LocalFile = {
    // The address as the URL parser writes it, query and fragment kept: what a bookmark opens.
    url: string;
    // The absolute path on this computer, decoded: what the question of FR-BRW-014 shows and remembers.
    path: string;
    // The last name of the path, for a title and an icon.
    name: string;
};

// In UTF-8 bytes, as LocalFile counts them in pkg/molten/materials/localfile.go.
const LocalFileMaxBytes = 2048;
// Control and format characters (the direction marks and overrides among them) and the line and paragraph separators:
// they can make a path read as another, or end the line of a brief that quotes it.
const HiddenCharRe = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;
const FileSchemeRe = /^file:\/\//i;
const EncodedSeparatorRe = /%2f|%5c/i;
const ThisComputerRe = /^(localhost)?$/i;
const PipeDriveRe = /^\/[A-Za-z]\|(\/|$)/;

// What stands between file:// and the first slash, question mark or hash, as it is written. The URL parser would map a
// spelling of localhost (an encoded letter, full-width letters) or a drive ("C:") to something else than what was
// written, so the host is judged before any parser reads it.
function writtenPath(text: string): { host: string; path: string } {
    const rest = text.replace(FileSchemeRe, "");
    const end = rest.search(/[/?#]/);
    return end < 0 ? { host: rest, path: "" } : { host: rest.slice(0, end), path: rest.slice(end) };
}

// A path that starts with a drive written "C|" (or its %7C spelling): the URL parser turns it into "C:" while a Go
// parser keeps the bar.
function hasPipeDrive(path: string): boolean {
    return PipeDriveRe.test(safeDecode(path.split(/[?#]/, 1)[0]));
}

// A segment of the written path that climbs or stays (`..`, `.`, and their %2e spellings): the URL parser would resolve
// it silently, so the path shown would not be the path typed.
function hasDotSegment(path: string): boolean {
    return path
        .split(/[?#]/, 1)[0]
        .split("/")
        .some((segment) => {
            const decoded = safeDecode(segment);
            return decoded === "." || decoded === "..";
        });
}

// The file an address names, null for anything else: another scheme, a bare path, an address without the two slashes
// after file:, a network location (file://server/…, or a path that starts with two slashes, which some systems read as
// one), a path with a backslash, an encoded separator, a dot segment, a control or direction character, or a
// credential or port. localhost is this computer.
export function localFileOf(address: string): LocalFile {
    // Only the space is stripped: String.prototype.trim and Go's TrimSpace strip different sets (U+FEFF, U+0085), so any
    // other character at an end is judged, and refused when it is hidden.
    const text = String(address ?? "").replace(/^ +| +$/g, "");
    if (
        !FileSchemeRe.test(text) ||
        new TextEncoder().encode(text).length > LocalFileMaxBytes ||
        HiddenCharRe.test(text) ||
        text.includes("\\")
    ) {
        return null;
    }
    const written = writtenPath(text);
    if (!ThisComputerRe.test(written.host) || hasPipeDrive(written.path) || hasDotSegment(written.path)) {
        return null;
    }
    let u: URL;
    try {
        u = new URL(text);
    } catch {
        return null;
    }
    if (u.protocol !== "file:" || (u.hostname !== "" && u.hostname !== "localhost")) {
        return null;
    }
    if (u.username !== "" || u.password !== "" || u.port !== "" || EncodedSeparatorRe.test(u.pathname)) {
        return null;
    }
    let decoded: string;
    try {
        decoded = decodeURIComponent(u.pathname);
    } catch {
        return null;
    }
    if (HiddenCharRe.test(decoded) || decoded.includes("\\") || decoded.startsWith("//") || !decoded.startsWith("/")) {
        return null;
    }
    const path = /^\/[A-Za-z]:\//.test(decoded) ? decoded.slice(1) : decoded;
    const name =
        decoded
            .split("/")
            .filter((segment) => segment !== "")
            .pop() ?? "";
    return { url: u.href, path, name: name === "" ? path : name };
}

// A file's icon is a page's (file-code) when it is one the panel draws as a page: HTML or SVG.
export function isPageFile(file: LocalFile): boolean {
    return /\.(html?|svg)$/i.test(file?.name ?? "");
}

// The address as a person reads it: the path of a file of this computer, else the address as it is.
export function readableAddress(address: string): string {
    const file = localFileOf(address);
    return file == null ? (address ?? "") : displayLocalText(file.path);
}

// A remembered file opens without a question in any panel. Only a file can be remembered: an inline page has no
// place to name.
export function canRememberLocalPage(page: LocalPage): boolean {
    return page?.kind === LocalFile && page.path !== "";
}

export function isRememberedLocalPage(page: LocalPage, remembered: LocalPages): boolean {
    return (
        canRememberLocalPage(page) &&
        remembered != null &&
        typeof remembered === "object" &&
        Object.prototype.hasOwnProperty.call(remembered, page.path) &&
        remembered[page.path] === LocalPageAllow
    );
}

// The setting once the user chose "Always open this file".
export function withRememberedLocalPage(remembered: LocalPages, page: LocalPage): LocalPages {
    if (!canRememberLocalPage(page)) {
        return remembered ?? null;
    }
    const next: LocalPages = {};
    for (const [path, decision] of Object.entries(remembered ?? {})) {
        if (typeof decision === "string") {
            next[path] = decision;
        }
    }
    next[page.path] = LocalPageAllow;
    return next;
}

export type LocalTab = { url: string; engine?: string; allowed?: boolean };

// Whether the tab holds back its page and asks: a page of this panel (not a handed-off entry) that is local and that
// the user neither typed, allowed nor remembered.
export function needsLocalAsk(tab: LocalTab, remembered: LocalPages, base?: string): boolean {
    if (tab == null || tab.engine || tab.allowed === true) {
        return false;
    }
    const page = localPageOf(tab.url, base);
    return page != null && !isRememberedLocalPage(page, remembered);
}

// The patch for a tab whose mounted page navigated to url: that page was let in when it mounted, so a local page it
// reaches stays allowed instead of unloading the tab under the user. Any other page grants nothing, and updateTab drops
// the allowance the tab had.
export function allowedWhenNavigated(url: string, base?: string): { allowed?: boolean } {
    return isLocalPage(url, base) ? { allowed: true } : {};
}

// C0 and C1 controls, the left-to-right and right-to-left marks, the embedding and override controls (U+202A to
// U+202E) and the isolates (U+2066 to U+2069).
function isHiddenChar(code: number): boolean {
    return (
        code <= 0x1f ||
        (code >= 0x7f && code <= 0x9f) ||
        code === 0x200e ||
        code === 0x200f ||
        (code >= 0x202a && code <= 0x202e) ||
        (code >= 0x2066 && code <= 0x2069)
    );
}

// A path or an inline page's start, as the question draws it: control and direction-changing characters (an
// overriding right-to-left mark can make a path read as another) become visible escapes, and a long text keeps both
// ends.
export function displayLocalText(text: string, max: number = ShownPathMax): string {
    const safe = Array.from(String(text ?? ""))
        .map((c) => (isHiddenChar(c.charCodeAt(0)) ? "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0") : c))
        .join("");
    if (safe.length <= max) {
        return safe;
    }
    const half = Math.min(ShownHalf, Math.floor((max - 3) / 2));
    return safe.slice(0, half) + " … " + safe.slice(safe.length - half);
}
