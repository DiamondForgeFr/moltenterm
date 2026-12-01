// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// HTTP authentication for every session (#2726). Without a handler Electron cancels every 401 and 407
// challenge, so a site behind a user name and a password only shows its refusal. This handler asks the developer in
// the tab instead (a page that opened in a popup asks in its opener's tab), and hands the credentials to that one
// request: nothing is stored, and Chromium keeps what was accepted for the session by itself. MoltenTerm's own
// renderers, a request from no page and a page no panel shows get the cancel Electron gave them before, and so does a
// request that is not the page's own: an iframe or a sub-resource of another origin (frontend/moltenterm-shell/browser/http-auth.ts).
//
// A page cannot stack questions. One question waits per page and server (the server's realm is the server's own word and
// is no part of it), a tab holds a few at most, a cancel cancels the others of that server in the tab, and a question
// belongs to the page that asked it: a popup's closes with the popup, not with its opener.
//
// The question travels like the client certificate's (emain/moltenterm-client-certificates.ts): main sends it to the
// renderer holding the tab's webview, whose preload hands it to the webview element; the panel's dialog answers. The
// password goes from the dialog's own state, over the one answer channel, into Electron's callback, and nowhere else:
// no RPC, no setting, no atom, no log. So no line of this file logs an argument, an error or an object: each log is a
// fixed sentence (the guard in moltenterm-http-auth.test.ts reads this file for it).

import { randomUUID } from "crypto";
import * as electron from "electron";
import {
    authorityText,
    AuthRecord,
    HttpAuthAnswer,
    HttpAuthAsk,
    HttpAuthDismiss,
    httpAuthMayAsk,
    HttpAuthSignIn,
    LoginAuthInfo,
    LoginDetails,
    makeAuthRecord,
    MaxJoinedRequests,
    MaxPendingPerTab,
    nextAttempt,
    noteDeclined,
    noteGiven,
    requestScheme,
    validHttpAuthAnswer,
} from "../frontend/moltenterm-shell/browser/http-auth";
import { isAgentNavigating, noteHttpAuthAsked, setHttpAuthProbe } from "./moltenterm-http-auth-agent";
import { onAppIpc } from "./moltenterm-privileged-ipc";
import { isAppRenderer, panelGuestOf } from "./moltenterm-site-permissions";
import { liveWebContentsFromId } from "./moltenterm-webcontents-id";

// main -> the renderer holding the webview: (requestId, guestWebContentsId, ask)
export const HttpAuthAskChannel = "moltenterm-http-auth-ask";
// renderer -> main: (requestId, decision, username, password)
export const HttpAuthAnswerChannel = "moltenterm-http-auth-answer";
// main -> the renderer: (requestId), the question is gone (answered elsewhere, timed out, page closed or moved on)
export const HttpAuthDoneChannel = "moltenterm-http-auth-done";

// A question nobody answers cancels the request this time, so the page's request settles.
const AskTimeoutMs = 5 * 60 * 1000;

type LoginCallback = (username?: string, password?: string) => void;

type NavigationDetails = { isMainFrame?: boolean; isSameDocument?: boolean; url?: string };

type PendingAsk = {
    id: string;
    key: string;
    authority: string;
    hostId: number;
    // The panel tab the question shows in, and the page that raised it (the tab's page, or a popup it opened).
    guestId: number;
    sourceId: number;
    display: string;
    proxy: boolean;
    callbacks: LoginCallback[];
    timer: ReturnType<typeof setTimeout>;
    release: () => void;
};

// What main remembers of one page's challenges until the page is gone, in memory only: per authority, the refusals and the
// cancel; and the address of the main frame's navigation in flight, which says whose request a challenge is.
type PageState = { records: Map<string, AuthRecord>; mainFrameUrl: string };

const pending = new Map<string, PendingAsk>();
const pendingByKey = new Map<string, string>();
const pages = new Map<number, PageState>();
let installed = false;

// Electron settles a challenge once: a second call must not throw into a listener of the main process.
function once(callback: LoginCallback): LoginCallback {
    let called = false;
    return (username, password) => {
        if (called) {
            return;
        }
        called = true;
        try {
            if (username === undefined) {
                callback();
                return;
            }
            callback(username, password);
        } catch {
            console.log("http auth: the callback was refused");
        }
    };
}

// Followed from the creation of every page, so the first navigation of a page is known when its challenge comes.
function trackPage(wc: electron.WebContents): PageState {
    const known = pages.get(wc.id);
    if (known != null) {
        return known;
    }
    const state: PageState = { records: new Map(), mainFrameUrl: null };
    pages.set(wc.id, state);
    wc.on("did-start-navigation", (details: NavigationDetails) => {
        if (!details?.isMainFrame || details.isSameDocument) {
            return;
        }
        state.mainFrameUrl = typeof details.url === "string" ? details.url : null;
        // A page the developer loads again may ask again. A navigation an agent starts gives nothing back: it could
        // otherwise raise the dialog after a cancel, and win the tries a wrong password used up, as often as it likes.
        if (!isAgentNavigating(wc.id)) {
            state.records.clear();
        }
    });
    wc.on("did-redirect-navigation", (details: NavigationDetails) => {
        if (details?.isMainFrame && typeof details.url === "string") {
            state.mainFrameUrl = details.url;
        }
    });
    const settled = () => {
        state.mainFrameUrl = null;
    };
    wc.on("did-navigate", settled);
    wc.on(
        "did-fail-load",
        (_event: unknown, _code: number, _description: string, _url: string, isMainFrame: boolean) => {
            if (isMainFrame) {
                settled();
            }
        }
    );
    wc.once("destroyed", () => pages.delete(wc.id));
    return state;
}

function pendingCountOf(guestId: number): number {
    let count = 0;
    for (const ask of pending.values()) {
        if (ask.guestId === guestId) {
            count++;
        }
    }
    return count;
}

function finish(requestId: string, answer: HttpAuthAnswer, byUser = false): void {
    const ask = pending.get(requestId);
    if (ask == null) {
        return;
    }
    pending.delete(requestId);
    pendingByKey.delete(ask.key);
    clearTimeout(ask.timer);
    ask.release();
    const state = pages.get(ask.sourceId);
    if (state != null) {
        const record = state.records.get(ask.authority) ?? makeAuthRecord();
        if (answer.decision === HttpAuthSignIn) {
            state.records.set(ask.authority, noteGiven(record, answer.user));
        } else if (byUser) {
            state.records.set(ask.authority, noteDeclined(record));
        }
    }
    // The requests must settle even when the window cannot be told.
    try {
        liveWebContentsFromId(ask.hostId)?.send(HttpAuthDoneChannel, requestId);
    } catch {
        console.log("http auth: the window did not take the end of the question");
    }
    for (const callback of ask.callbacks) {
        if (answer.decision === HttpAuthSignIn) {
            callback(answer.user, answer.pass);
        } else {
            callback();
        }
    }
    // The developer said no to this server in this tab: no other question of it stays open behind the one they closed.
    if (byUser) {
        for (const other of Array.from(pending.values())) {
            if (other.guestId === ask.guestId && other.authority === ask.authority) {
                finish(other.id, answer, true);
            }
        }
    }
}

function authorityOf(authInfo: LoginAuthInfo): string {
    return `${authInfo.isProxy === true ? "proxy" : "server"}|${String(authInfo.host).toLowerCase()}:${authInfo.port}`;
}

function siteOf(url: string): string {
    try {
        const u = new URL(url);
        const scheme = requestScheme(url);
        return authorityText(u.hostname, u.port === "" ? 0 : Number(u.port), scheme, false);
    } catch {
        return "";
    }
}

function openAsk(
    source: electron.WebContents,
    guest: electron.WebContents,
    host: electron.WebContents,
    ask: HttpAuthAsk,
    authority: string,
    key: string,
    callback: LoginCallback
): void {
    const requestId = ask.requestid;
    const dismiss: HttpAuthAnswer = { decision: HttpAuthDismiss };
    // The request that raised the question dies with its page's navigation: a question left behind would be stale. A popup's
    // question follows the popup, never its opener's own moves; the tab it shows in going away takes it too.
    const onNavigate = (details: NavigationDetails) => {
        if (details?.isMainFrame && !details.isSameDocument) {
            finish(requestId, dismiss);
        }
    };
    const onGone = () => finish(requestId, dismiss);
    const popup = source !== guest;
    source.on("did-start-navigation", onNavigate);
    source.once("destroyed", onGone);
    if (popup) {
        guest.once("destroyed", onGone);
    }
    // The window that asked reloaded or crashed: nothing is left to answer, and a webview of it is gone with it.
    host.on("did-start-navigation", onNavigate);
    host.once("destroyed", onGone);
    host.once("render-process-gone", onGone);
    pending.set(requestId, {
        id: requestId,
        key,
        authority,
        hostId: host.id,
        guestId: guest.id,
        sourceId: source.id,
        display: ask.host,
        proxy: ask.proxy,
        callbacks: [callback],
        timer: setTimeout(() => {
            console.log("http auth: cancelled (no answer)");
            finish(requestId, dismiss);
        }, AskTimeoutMs),
        release: () => {
            source.off("did-start-navigation", onNavigate);
            source.off("destroyed", onGone);
            if (popup) {
                guest.off("destroyed", onGone);
            }
            host.off("did-start-navigation", onNavigate);
            host.off("destroyed", onGone);
            host.off("render-process-gone", onGone);
        },
    });
    pendingByKey.set(key, requestId);
    try {
        host.send(HttpAuthAskChannel, requestId, guest.id, ask);
    } catch {
        console.log("http auth: cancelled (the window did not take the question)");
        finish(requestId, dismiss);
        return;
    }
    noteHttpAuthAsked(guest.id);
}

function handleLogin(
    wc: electron.WebContents | null,
    details: LoginDetails,
    authInfo: LoginAuthInfo,
    callback: LoginCallback
): void {
    if (wc == null || wc.isDestroyed() || isAppRenderer(wc)) {
        callback();
        return;
    }
    const guest = panelGuestOf(wc);
    const host = guest?.hostWebContents;
    if (guest == null || guest.isDestroyed() || host == null || host.isDestroyed()) {
        callback();
        return;
    }
    const page = trackPage(wc);
    if (!httpAuthMayAsk(details, authInfo, wc.getURL(), page.mainFrameUrl)) {
        callback();
        return;
    }
    const authority = authorityOf(authInfo);
    const key = `${wc.id}|${authority}`;
    const existing = pendingByKey.get(key);
    if (existing != null && pending.has(existing)) {
        const joined = pending.get(existing);
        if (joined.callbacks.length >= MaxJoinedRequests) {
            callback();
            return;
        }
        joined.callbacks.push(callback);
        return;
    }
    if (pendingCountOf(guest.id) >= MaxPendingPerTab) {
        callback();
        return;
    }
    const plan = nextAttempt(page.records.get(authority) ?? makeAuthRecord(), details.firstAuthAttempt);
    page.records.set(authority, plan.record);
    if (plan.action !== "ask") {
        callback();
        return;
    }
    const proxy = authInfo.isProxy === true;
    const scheme = requestScheme(details.url);
    const shown = authorityText(authInfo.host, authInfo.port, scheme, proxy);
    if (shown === "") {
        callback();
        return;
    }
    const ask: HttpAuthAsk = {
        requestid: randomUUID(),
        host: shown,
        proxy,
        scheme,
        site: proxy ? siteOf(details.url) : "",
        refused: plan.refused,
        left: plan.left,
        user: plan.user,
    };
    openAsk(wc, guest, host, ask, authority, key, callback);
}

function onLogin(
    event: electron.Event,
    wc: electron.WebContents | null,
    details: LoginDetails,
    authInfo: LoginAuthInfo,
    callback: LoginCallback
): void {
    // Synchronously and always: the default of Electron is to cancel the challenge.
    event.preventDefault();
    const settle = once(callback);
    try {
        handleLogin(wc, details, authInfo, settle);
    } catch {
        console.log("http auth: cancelled (error)");
        settle();
    }
}

// The oldest question of a tab, for the agent that drives it: a host to name and nothing else.
export function pendingHttpAuthOf(guestId: number): { host: string; proxy: boolean } {
    for (const ask of pending.values()) {
        if (ask.guestId === guestId) {
            return { host: ask.display, proxy: ask.proxy };
        }
    }
    return null;
}

function onAnswer(event: electron.IpcMainEvent, requestId: unknown, decision: unknown, user: unknown, pass: unknown) {
    if (typeof requestId !== "string") {
        return;
    }
    const ask = pending.get(requestId);
    if (ask == null || ask.hostId !== event.sender.id) {
        return;
    }
    const answer = validHttpAuthAnswer(decision, user, pass);
    finish(requestId, answer, answer.decision === HttpAuthDismiss);
}

// Before any window, like the permission and certificate handlers.
export function installMoltentermHttpAuthHandler(): void {
    if (installed) {
        return;
    }
    installed = true;
    electron.app.on("web-contents-created", (_event, wc) => {
        trackPage(wc);
    });
    electron.app.on("login", onLogin);
    onAppIpc(HttpAuthAnswerChannel, onAnswer);
    setHttpAuthProbe((guestId) => {
        const ask = pendingHttpAuthOf(guestId);
        return { waiting: ask != null, host: ask?.host ?? "" };
    });
}
