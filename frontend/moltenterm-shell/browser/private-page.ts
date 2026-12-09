// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Private and discreet pages of the browser panel (#2727). A private page lives in a session of its own, in memory, that
// MoltenTerm never records and clears when the panel closes. A discreet page is the same, seeded with the site's sign-in.
//
// The mode is one block meta key, and it holds no address. What a private panel would otherwise leave in the block meta
// (its tabs, their addresses and titles) is replaced by a single start page (browserMeta in browser-model.ts), and every
// recorder asks isPrivateBrowserMeta before it keeps anything. The session itself, its partition name and what is
// cleared when it ends belong to Electron main (emain/moltenterm-private-sessions.ts): the partition is never in meta, so
// a restart gets an empty session by construction.

import type { BrowserState } from "./browser-model";

// must match BrowserModeMetaKey in pkg/molten/browser.go
export const BrowserModeMetaKey = "molten:browser:mode";
// Block meta of a panel just created from another private panel: the block the new panel joins the session of (a link
// opened from a private page stays in its session). Read once by the new panel, which then removes it.
export const BrowserJoinMetaKey = "molten:browser:private:join";
// Block meta of a panel just created for an address: a token, not the address, which the window keeps in memory
// (stashPrivateUrl). Read once by the new panel, which then removes it.
export const BrowserHandoffMetaKey = "molten:browser:private:handoff";

export const ModePrivate = "private";
export const ModeDiscreet = "discreet";
export const PrivateModes = [ModePrivate, ModeDiscreet] as const;

export type PrivateMode = (typeof PrivateModes)[number];

export function isPrivateMode(value: unknown): value is PrivateMode {
    return value === ModePrivate || value === ModeDiscreet;
}

// The mode a panel's block meta declares, or null for a normal panel.
export function browserModeOf(meta: Record<string, any>): PrivateMode {
    const mode = meta?.[BrowserModeMetaKey];
    return isPrivateMode(mode) ? mode : null;
}

// Block meta of the browser pane of a sign-in sheet (#2904): the id of the sign-in terminal it belongs to. The pane runs
// hidden, in the session every panel shares (it is no private mode: browserModeOf stays null), and no workspace lists,
// shows, records or sends a page to it. must match BrowserSignInSheetMetaKey in pkg/molten/browser.go
export const BrowserSignInSheetMetaKey = "molten:browser:signinsheet";

export function isSignInSheetPane(meta: Record<string, any>): boolean {
    const owner = meta?.[BrowserSignInSheetMetaKey];
    return typeof owner === "string" && owner !== "";
}

// The pane loads a web page only: any terminal can write a page request into block meta, and a file or a script address
// is no sign-in page (the local-page question of FR-BRW-014 is never skipped for it).
export function isSignInSheetPage(url: unknown): url is string {
    return typeof url === "string" && /^https?:\/\/[^\s]+$/i.test(url);
}

// The address of a page of a sign-in sheet's pane as its block saves it: the origin and the path, without the query or
// the fragment, which carry a sign-in's one-time code and state, and without a title. The block's meta is read by every
// terminal of the workspace (#2904).
export function withoutQueryAndFragment(url: string): string {
    return (url ?? "").replace(/[?#][\s\S]*$/, "");
}

const SheetPaneMax = 16;
const sheetPanes = new Map<string, BrowserState>();

// What the window remembers of a sign-in sheet's pane: its tabs with their whole addresses. The block saves them without
// the query and the fragment (withoutQueryAndFragment), so the pane of a sheet that is drawn again (the dock, the dialog)
// goes on from the exact page it was on from this memory, and a window that restarts has no sheet to go on from.
export function rememberSheetPane(blockId: string, state: BrowserState): void {
    sheetPanes.set(blockId, state);
    while (sheetPanes.size > SheetPaneMax) {
        sheetPanes.delete(sheetPanes.keys().next().value);
    }
}

export function recallSheetPane(blockId: string): BrowserState {
    return sheetPanes.get(blockId) ?? null;
}

export function forgetSheetPane(blockId: string): void {
    sheetPanes.delete(blockId);
}

// What every recorder of a page asks before it keeps an address, a title, an icon or a picture of a panel, and every list
// of a tab's panels asks before it shows one: a private or discreet page, or the pane of a sign-in sheet.
export function isPrivateBrowserMeta(meta: Record<string, any>): boolean {
    return browserModeOf(meta) != null || isSignInSheetPane(meta);
}

// The one page a private panel saves in place of its own, and shows while it has no address: an empty page the panel
// draws its private start page over, like the repository page of a project without a remote (StartPageUrl).
export const PrivateStartUrl = "about:blank#moltenterm-private";

export function isPrivateStartPage(url: string): boolean {
    return (url ?? "").trim() === PrivateStartUrl;
}

// The site a page shows, for a question that names it ("" for a page with no host).
export function privateHostOf(url: string): string {
    try {
        return new URL(url).host;
    } catch {
        return "";
    }
}

const HandoffMax = 64;
const handoffs = new Map<string, string>();
let handoffCounter = 0;

// An address for a panel about to be created: the window keeps it, and the block carries the token. The address never
// reaches the block meta, which wavesrv stores.
export function stashPrivateUrl(url: string): string {
    handoffCounter += 1;
    const token = `${Date.now().toString(36)}-${handoffCounter}`;
    handoffs.set(token, url);
    while (handoffs.size > HandoffMax) {
        handoffs.delete(handoffs.keys().next().value);
    }
    return token;
}

export function takePrivateUrl(token: unknown): string {
    if (typeof token !== "string" || !handoffs.has(token)) {
        return null;
    }
    const url = handoffs.get(token);
    handoffs.delete(token);
    return url;
}

export type PrivateBlockOpts = {
    // The address the panel opens on, handed over in memory.
    url?: string;
    // The block of the panel that opened it: the new panel joins its session.
    joinBlockId?: string;
};

// A panel in a private mode. Its saved page is the start page whatever address it opens on.
export function privateBlockDef(mode: PrivateMode, opts?: PrivateBlockOpts): BlockDef {
    const meta: Record<string, any> = {
        view: "molten-browser",
        url: PrivateStartUrl,
        [BrowserModeMetaKey]: mode,
    };
    if (opts?.joinBlockId) {
        meta[BrowserJoinMetaKey] = opts.joinBlockId;
    }
    if (opts?.url) {
        meta[BrowserHandoffMetaKey] = stashPrivateUrl(opts.url);
    }
    return { meta: meta as MetaType };
}

// The chooser's, the palette's and the + menu's entry for a new private page.
export const PrivatePageEntryId = "panel:privatepage";

// The keys a panel removes once it has read them.
export const PrivateTransientKeys = [BrowserJoinMetaKey, BrowserHandoffMetaKey];

export function hasPrivateTransientKeys(meta: Record<string, any>): boolean {
    return PrivateTransientKeys.some((key) => meta?.[key] != null);
}

// ---- the session, asked of Electron main ---------------------------------------------------------------------------

// renderer to main: (blockId, request) -> PrivateSessionAnswer
export type PrivateSessionRequest = {
    mode: PrivateMode;
    // The block of the panel this one opens from: it joins that panel's session when main holds one.
    join?: string;
};

// partition: the name to give the webview. mode: the mode of the session (a discreet panel that main no longer holds a
// copy for comes back private). fresh: main made this session now.
export type PrivateSessionAnswer = { partition: string; mode: PrivateMode; fresh: boolean };

const MaxBlockIdLength = 200;

export function validBlockId(value: unknown): value is string {
    return typeof value === "string" && value !== "" && value.length <= MaxBlockIdLength;
}

export function validSessionRequest(value: unknown): PrivateSessionRequest {
    const req = value as PrivateSessionRequest;
    if (req == null || typeof req !== "object" || !isPrivateMode(req.mode)) {
        return null;
    }
    return { mode: req.mode, join: validBlockId(req.join) ? req.join : undefined };
}

// A partition name Electron main made for a private session. The prefix is never "persist:", so Electron keeps the
// session in memory: no storage path, nothing under the user data folder.
export const PrivatePartitionPrefix = "moltenterm-private-";
export const PrivatePartitionRe = /^moltenterm-private-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function isPrivatePartitionName(name: string): boolean {
    return PrivatePartitionRe.test(name ?? "");
}

// Whether a webview may ask for this partition. Any private name that is not Electron main's own, and any attempt to
// keep a private session on disk (a `persist:` name), is refused; every other partition keeps today's rules.
export function partitionNameVerdict(name: string, known: (name: string) => boolean): boolean {
    const text = name ?? "";
    const bare = text.startsWith("persist:") ? text.slice("persist:".length) : text;
    if (!bare.startsWith(PrivatePartitionPrefix)) {
        return true;
    }
    return text === bare && isPrivatePartitionName(text) && known(text);
}

// ---- conversion: an open page moves to a private or discreet session, or back to the normal one ----------------------------

// renderer to main (invoke): (blockId, request) -> PrivateConvertAnswer
export type PrivateConvertRequest = {
    // The mode to move to: "normal" leaves the private session.
    to: PrivateMode | "normal";
    // The page being converted, whose session a discreet page copies the site's sign-in from. Main reads the address from
    // the page itself, never from the request.
    webContentsId?: number;
};

// partition: the session to mount the page on, "" for the normal one. error: a code, never a page's data.
export type PrivateConvertAnswer = { ok: boolean; partition?: string; mode?: PrivateMode; error?: string };

export const ConvertTargets = [ModePrivate, ModeDiscreet, "normal"] as const;

export function validConvertRequest(value: unknown): PrivateConvertRequest {
    const req = value as PrivateConvertRequest;
    if (req == null || typeof req !== "object" || !(ConvertTargets as readonly unknown[]).includes(req.to)) {
        return null;
    }
    const id = req.webContentsId;
    return { to: req.to, webContentsId: typeof id === "number" && Number.isInteger(id) && id > 0 ? id : undefined };
}

// renderer to main (invoke): (blockId, request) -> PrivateEraseAnswer. What MoltenTerm already kept of a page that turns
// private: its 360 carpet preview, the icon of the sites it showed, and the page address in its downloads' records.
export type PrivateEraseRequest = {
    // The origins the panel showed, whose cached icons are dropped.
    origins: string[];
};

export type PrivateEraseAnswer = { ok: boolean; carpet: number; icons: number; downloads: number };

const MaxEraseOrigins = 32;
const MaxOriginLength = 300;

export function validEraseRequest(value: unknown): PrivateEraseRequest {
    const req = value as PrivateEraseRequest;
    if (req == null || typeof req !== "object" || !Array.isArray(req.origins)) {
        return null;
    }
    const origins = req.origins
        .filter((o): o is string => typeof o === "string" && o !== "" && o.length <= MaxOriginLength)
        .slice(0, MaxEraseOrigins);
    return { origins };
}

// What the preload exposes (emain/preload.ts, #2727), cast the way client-certificate-store.ts casts its own.
export type PrivateSessionApi = {
    moltentermPrivateSession?: (blockId: string, request: PrivateSessionRequest) => Promise<PrivateSessionAnswer>;
    moltentermPrivateConvert?: (blockId: string, request: PrivateConvertRequest) => Promise<PrivateConvertAnswer>;
    moltentermPrivateErase?: (blockId: string, request: PrivateEraseRequest) => Promise<PrivateEraseAnswer>;
};

export function privateSessionApi(api: unknown): PrivateSessionApi {
    return (api ?? {}) as PrivateSessionApi;
}
