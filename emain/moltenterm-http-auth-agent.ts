// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// How the browser agent's navigation meets a page's HTTP sign-in (#2726). Only the developer answers the
// dialog, in the tab: the agent never sees it and never receives a credential. What it gets is a fixed refusal, "waiting
// for the developer", the moment the page asks, and a state of two fields (is the tab waiting, for which host) when it
// reads the page. The HTTP auth module (emain/moltenterm-http-auth.ts) supplies the probe once it is installed; kept apart
// so the agent module does not import its Electron and settings dependencies.

// The code the agent's navigation reports while the page waits for the sign-in; wavesrv turns it into a fixed
// "waiting for the developer" result (pkg/molten/browseragent/pages.go), and must match it.
export const SignInWaitingCode = "ERR_SIGNIN_WAITING";

// All the agent learns of a pending sign-in. Never a user name, a password or a realm.
export type HttpAuthState = { waiting: boolean; host: string };

const NotWaiting: HttpAuthState = { waiting: false, host: "" };

let probe: (webContentsId: number) => HttpAuthState = () => NotWaiting;
const listeners = new Set<(webContentsId: number) => void>();

export function setHttpAuthProbe(next: (webContentsId: number) => HttpAuthState): void {
    probe = next;
}

export function httpAuthStateOf(webContentsId: number): HttpAuthState {
    const state = probe(webContentsId);
    return { waiting: state?.waiting === true, host: typeof state?.host === "string" ? state.host : "" };
}

// The listener hears every ask of every tab: it keeps the ones of its own tab. The returned function stops it.
export function onHttpAuthAsked(listener: (webContentsId: number) => void): () => void {
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
    };
}

export function noteHttpAuthAsked(webContentsId: number): void {
    for (const listener of Array.from(listeners)) {
        listener(webContentsId);
    }
}
