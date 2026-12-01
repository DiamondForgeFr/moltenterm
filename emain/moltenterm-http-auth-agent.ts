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

// The navigations an agent started, while they load (beginAgentNavigation marks them for the lookalike warning too). The
// HTTP auth module keeps what it remembers of a tab's refusals and cancels across them: only the developer's own
// navigation gives the dialog back, so an agent that navigates again and again can neither raise it after a cancel nor
// win the tries a wrong password used up.
const agentNavigations = new Map<number, number>();

export function beginAgentHttpNavigation(webContentsId: number): void {
    agentNavigations.set(webContentsId, (agentNavigations.get(webContentsId) ?? 0) + 1);
}

export function endAgentHttpNavigation(webContentsId: number): void {
    const left = (agentNavigations.get(webContentsId) ?? 0) - 1;
    if (left > 0) {
        agentNavigations.set(webContentsId, left);
        return;
    }
    agentNavigations.delete(webContentsId);
}

export function isAgentNavigating(webContentsId: number): boolean {
    return agentNavigations.has(webContentsId);
}

export function noteHttpAuthAsked(webContentsId: number): void {
    for (const listener of Array.from(listeners)) {
        listener(webContentsId);
    }
}
