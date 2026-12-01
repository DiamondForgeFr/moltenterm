// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// HTTP authentication for every session (#2726). Without a handler Electron cancels every 401 and 407
// challenge, so a site behind a user name and a password only shows its refusal. This handler asks the developer in
// the tab instead (a page that opened in a popup asks in its opener's tab), and hands the credentials to that one
// request: nothing is stored, and Chromium keeps what was accepted for the session by itself. MoltenTerm's own
// renderers, a request from no page and a page no panel shows get the cancel Electron gave them before.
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
    HttpAuthSignIn,
    httpAuthMayAsk,
    LoginAuthInfo,
    LoginDetails,
    makeAuthRecord,
    nextAttempt,
    noteDeclined,
    noteGiven,
    requestScheme,
    validHttpAuthAnswer,
} from "../frontend/moltenterm-shell/browser/http-auth";
import { noteHttpAuthAsked, setHttpAuthProbe } from "./moltenterm-http-auth-agent";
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

const MaxRealmChars = 256;

type LoginCallback = (username?: string, password?: string) => void;

type PendingAsk = {
    key: string;
    authority: string;
    hostId: number;
    guestId: number;
    display: string;
    proxy: boolean;
    callbacks: LoginCallback[];
    timer: ReturnType<typeof setTimeout>;
    release: () => void;
};

// What main remembers of a tab's challenges, per authority, until the tab is gone. In memory only.
type GuestState = { records: Map<string, AuthRecord> };

const pending = new Map<string, PendingAsk>();
const pendingByKey = new Map<string, string>();
const guests = new Map<number, GuestState>();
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

function guestState(guest: electron.WebContents): GuestState {
    const known = guests.get(guest.id);
    if (known != null) {
        return known;
    }
    const state: GuestState = { records: new Map() };
    guests.set(guest.id, state);
    // A page loaded again may ask again: the cancel and the three refusals last until the next main-frame document.
    guest.on("did-start-navigation", (details: { isMainFrame?: boolean; isSameDocument?: boolean }) => {
        if (details?.isMainFrame && !details.isSameDocument) {
            state.records.clear();
        }
    });
    guest.once("destroyed", () => guests.delete(guest.id));
    return state;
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
    const state = guests.get(ask.guestId);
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
    guest: electron.WebContents,
    host: electron.WebContents,
    ask: HttpAuthAsk,
    authority: string,
    key: string,
    callback: LoginCallback
): void {
    const requestId = ask.requestid;
    const dismiss: HttpAuthAnswer = { decision: HttpAuthDismiss };
    // The request that raised the question dies with its navigation: a question left behind would be stale.
    const onNavigate = (details: { isMainFrame?: boolean; isSameDocument?: boolean }) => {
        if (details?.isMainFrame && !details.isSameDocument) {
            finish(requestId, dismiss);
        }
    };
    const onGone = () => finish(requestId, dismiss);
    guest.on("did-start-navigation", onNavigate);
    guest.once("destroyed", onGone);
    // The window that asked reloaded or crashed: nothing is left to answer, and a webview of it is gone with it.
    host.on("did-start-navigation", onNavigate);
    host.once("destroyed", onGone);
    host.once("render-process-gone", onGone);
    pending.set(requestId, {
        key,
        authority,
        hostId: host.id,
        guestId: guest.id,
        display: ask.host,
        proxy: ask.proxy,
        callbacks: [callback],
        timer: setTimeout(() => {
            console.log("http auth: cancelled (no answer)");
            finish(requestId, dismiss);
        }, AskTimeoutMs),
        release: () => {
            guest.off("did-start-navigation", onNavigate);
            guest.off("destroyed", onGone);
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
    if (!httpAuthMayAsk(details, authInfo, wc.getURL())) {
        callback();
        return;
    }
    const authority = authorityOf(authInfo);
    const key = `${guest.id}|${authority}|${String(authInfo.realm ?? "").slice(0, MaxRealmChars)}`;
    const existing = pendingByKey.get(key);
    if (existing != null && pending.has(existing)) {
        pending.get(existing).callbacks.push(callback);
        return;
    }
    const state = guestState(guest);
    const plan = nextAttempt(state.records.get(authority) ?? makeAuthRecord(), details.firstAuthAttempt);
    state.records.set(authority, plan.record);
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
    openAsk(guest, host, ask, authority, key, callback);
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
    electron.app.on("login", onLogin);
    onAppIpc(HttpAuthAnswerChannel, onAnswer);
    setHttpAuthProbe((guestId) => {
        const ask = pendingHttpAuthOf(guestId);
        return { waiting: ask != null, host: ask?.host ?? "" };
    });
}
