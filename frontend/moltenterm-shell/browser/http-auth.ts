// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// HTTP authentication in the browser panel (#2726). A server or a proxy that answers 401 or 407 asks for a user
// name and a password, and without a handler Electron cancels the challenge, so the page only shows the server's refusal.
// emain/moltenterm-http-auth.ts handles Electron's `login` event instead and asks in the panel's tab (http-auth-dialog.tsx).
// Nothing is stored: the credentials live in the dialog's own state and in Electron's callback. Pure: shared by emain and
// the panel's dialog.

import { shownHost } from "./lookalike";

// The dialog's answer: Sign in carries the credentials, Escape, Cancel, a closed tab or no answer carry none.
export const HttpAuthSignIn = "signin";
export const HttpAuthDismiss = "dismiss";

// A credential longer than this is not a credential: the answer becomes a dismiss.
export const MaxCredentialLength = 4096;

// The third refusal for the same host cancels the request, and the dialog stops coming back until the page is loaded again.
export const MaxHttpAuthRefusals = 3;

// What a tab may hold at once, so a page cannot stack questions without limit: the questions waiting in it (its server, a
// proxy, a popup), and the requests that wait on one question.
export const MaxPendingPerTab = 3;
export const MaxJoinedRequests = 50;

const MaxHostChars = 255;

export type HttpAuthScheme = "http" | "https";

// What the tab shows of one challenge. host is the authority as the dialog says it (the host the way the address bar
// shows it, its port when it is not the scheme's own); scheme is the page's, which says whether the credentials travel in
// clear; site is the host of the page a proxy was asked for. The server's realm is not here: it is the server's own text,
// and a phishing page could word it as a request ("Enter your bank password"). user is the user name of the last try, sent
// on a retry only; left counts the tries before the request is cancelled, this one included.
export type HttpAuthAsk = {
    requestid: string;
    host: string;
    proxy: boolean;
    scheme: HttpAuthScheme;
    site: string;
    refused: boolean;
    left: number;
    user: string;
};

export function isHttpAuthAsk(value: any): value is HttpAuthAsk {
    return (
        value != null &&
        typeof value.requestid === "string" &&
        typeof value.host === "string" &&
        typeof value.proxy === "boolean" &&
        (value.scheme === "http" || value.scheme === "https") &&
        typeof value.site === "string" &&
        typeof value.refused === "boolean" &&
        Number.isInteger(value.left) &&
        value.left >= 0 &&
        value.left <= MaxHttpAuthRefusals &&
        typeof value.user === "string"
    );
}

// The parts of Electron's `login` arguments this module reads (electron.d.ts: AuthenticationResponseDetails, AuthInfo).
export type LoginDetails = { url?: string; isRequestForNavigation?: boolean; firstAuthAttempt?: boolean };
export type LoginAuthInfo = { isProxy?: boolean; scheme?: string; host?: string; port?: number; realm?: string };

function webOrigin(url: unknown): string {
    if (typeof url !== "string") {
        return null;
    }
    try {
        const u = new URL(url);
        return u.protocol === "http:" || u.protocol === "https:" ? u.origin : null;
    } catch {
        return null;
    }
}

// The scheme of the request the challenge answers, which says whether the credentials travel in clear.
export function requestScheme(url: unknown): HttpAuthScheme {
    try {
        return new URL(String(url)).protocol === "http:" ? "http" : "https";
    } catch {
        return "https";
    }
}

// A web address without its fragment, for telling whether two requests are for the same document.
function requestKey(url: unknown): string {
    if (typeof url !== "string") {
        return null;
    }
    try {
        const u = new URL(url);
        if (u.protocol !== "http:" && u.protocol !== "https:") {
            return null;
        }
        u.hash = "";
        return u.href;
    } catch {
        return null;
    }
}

// Whether a challenge may raise the dialog. A proxy always may: it is the network's own, named as such. A server may when
// the request is the navigation of the main frame that is in flight (mainFrameUrl, which main tracks from the page's
// did-start-navigation and did-redirect-navigation), or when it comes from the origin of the page shown, a frame or a
// sub-resource of its own. Everything else is cancelled without a word, as Chrome does: isRequestForNavigation is also
// true for the navigation of an iframe, so it says nothing of whose request it is, and a page could otherwise raise a
// prompt named after a host the user never opened.
export function httpAuthMayAsk(
    details: LoginDetails,
    authInfo: LoginAuthInfo,
    pageUrl: string,
    mainFrameUrl: string
): boolean {
    if (authInfo?.isProxy === true) {
        return true;
    }
    const request = requestKey(details?.url);
    if (request == null) {
        return false;
    }
    if (details?.isRequestForNavigation === true && request === requestKey(mainFrameUrl)) {
        return true;
    }
    return webOrigin(details?.url) === webOrigin(pageUrl);
}

function cleanText(value: unknown): string {
    if (typeof value !== "string") {
        return "";
    }
    let clean = "";
    for (const ch of value) {
        const code = ch.codePointAt(0);
        clean += code < 0x20 || code === 0x7f ? " " : ch;
    }
    return clean.trim().slice(0, MaxHostChars);
}

const DefaultPorts: Record<string, number> = { http: 80, https: 443 };

// The authority the dialog names: the host as the address bar shows it (a mixed-script host in its xn-- form), then the
// port when it is not the scheme's own. A proxy always shows its port, since the proxy is told apart by it.
export function authorityText(host: unknown, port: unknown, scheme: HttpAuthScheme, proxy: boolean): string {
    const name = cleanText(shownHost(cleanText(host)));
    if (name === "") {
        return "";
    }
    const shown = name.includes(":") && !name.startsWith("[") ? `[${name}]` : name;
    const number = typeof port === "number" && Number.isInteger(port) && port > 0 && port < 65536 ? port : 0;
    if (number === 0 || (!proxy && number === DefaultPorts[scheme])) {
        return shown;
    }
    return `${shown}:${number}`;
}

// What main remembers per tab and per authority (a server or a proxy, with its host and port), in memory only.
export type AuthRecord = {
    // The refusals in a row: wrong credentials we gave that the server or proxy refused.
    refusals: number;
    // The user name of the last try, kept for the retry only.
    lastUser: string;
    // Credentials were given and the answer to them has not come yet.
    gave: boolean;
    // The third refusal cancelled the request: nothing asks again until the page is loaded again.
    stopped: boolean;
    // The user cancelled: the page's other requests do not raise the dialog again until it is loaded again.
    declined: boolean;
};

export function makeAuthRecord(): AuthRecord {
    return { refusals: 0, lastUser: "", gave: false, stopped: false, declined: false };
}

export type AttemptPlan =
    | { action: "cancel"; record: AuthRecord }
    | { action: "stop"; record: AuthRecord }
    | { action: "ask"; record: AuthRecord; refused: boolean; left: number; user: string };

// What to do with a challenge. firstAuthAttempt is false when the server or proxy refused the credentials this request
// carried. Several requests may be refused for one wrong password: the refusal counts once, for the credentials given.
// A new request gives the tries back only when the credentials given were accepted (a challenge that is not their refusal
// came after them): a page, or an agent, that makes a new request cannot reset the count of wrong passwords by it.
export function nextAttempt(record: AuthRecord, firstAuthAttempt: boolean): AttemptPlan {
    if (record.stopped || record.declined) {
        return { action: "cancel", record };
    }
    if (firstAuthAttempt !== false && record.gave) {
        const fresh = { ...record, refusals: 0, gave: false, lastUser: "" };
        return { action: "ask", record: fresh, refused: false, left: MaxHttpAuthRefusals, user: "" };
    }
    if (!record.gave) {
        const refused = record.refusals > 0;
        return {
            action: "ask",
            record,
            refused,
            left: MaxHttpAuthRefusals - record.refusals,
            user: refused ? record.lastUser : "",
        };
    }
    const refusals = record.refusals + 1;
    if (refusals >= MaxHttpAuthRefusals) {
        return { action: "stop", record: { ...record, refusals, gave: false, stopped: true } };
    }
    const next = { ...record, refusals, gave: false };
    return { action: "ask", record: next, refused: true, left: MaxHttpAuthRefusals - refusals, user: record.lastUser };
}

export function noteGiven(record: AuthRecord, user: string): AuthRecord {
    return { ...record, gave: true, lastUser: user };
}

export function noteDeclined(record: AuthRecord): AuthRecord {
    return { ...record, gave: false, declined: true };
}

// The page is loaded again (a new main-frame document): the dialog may come back.
export function noteNavigation(): AuthRecord {
    return makeAuthRecord();
}

export type HttpAuthAnswer = { decision: "signin"; user: string; pass: string } | { decision: "dismiss" };

// The answer as main accepts it: credentials only as two strings of a bounded length, anything else is a dismiss.
export function validHttpAuthAnswer(decision: unknown, user: unknown, pass: unknown): HttpAuthAnswer {
    if (
        decision !== HttpAuthSignIn ||
        typeof user !== "string" ||
        typeof pass !== "string" ||
        user.length > MaxCredentialLength ||
        pass.length > MaxCredentialLength
    ) {
        return { decision: HttpAuthDismiss };
    }
    return { decision: HttpAuthSignIn, user, pass };
}

// What the dialog says for one challenge, as keys and flags: the words are worded where they show (FR-I18N-001).
export type HttpAuthView = {
    titleKey: string;
    sentenceKey: string;
    // The page is plain http: the credentials travel in clear. Never for a proxy, whose own connection we cannot tell.
    insecure: boolean;
    // The credentials go to the network's proxy and serve every page that goes through it, not to the page's site.
    proxyNote: boolean;
    // "" when this is not a retry.
    refusedKey: string;
    // A retry keeps the user name and asks for the password again.
    focus: "user" | "password";
};

export function httpAuthView(ask: HttpAuthAsk): HttpAuthView {
    return {
        titleKey: ask.proxy ? "browser.httpAuth.titleProxy" : "browser.httpAuth.title",
        sentenceKey: ask.proxy ? "browser.httpAuth.asksProxy" : "browser.httpAuth.asks",
        insecure: !ask.proxy && ask.scheme === "http",
        proxyNote: ask.proxy,
        refusedKey: !ask.refused ? "" : ask.left <= 1 ? "browser.httpAuth.refusedLast" : "browser.httpAuth.refused",
        focus: ask.refused ? "password" : "user",
    };
}

// The field that takes the focus when the dialog appears: none unless the panel already had the focus, since stealing it
// from a terminal would send what the developer types there to a password field.
export function httpAuthFocusTarget(view: HttpAuthView, panelFocused: boolean): "user" | "password" | null {
    return panelFocused ? view.focus : null;
}

// Enter signs in and Escape cancels, as in any dialog. Enter while an input method is composing only ends the composition.
export function httpAuthKeyAction(key: string, composing: boolean): "submit" | "dismiss" | null {
    if (key === "Escape") {
        return "dismiss";
    }
    if (key === "Enter" && !composing) {
        return "submit";
    }
    return null;
}
