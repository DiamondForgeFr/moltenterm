// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// #2900: a tab view's renderer closed by main could die before its websocket sent a close frame, and wavesrv logged
// every eviction, tab close or window close as "ReadPump error ... 1006". Before it closes a tab's renderer, main asks
// that renderer to close its own socket (window.moltentermCloseSocket, frontend/moltenterm-shell/ws-page-end.ts) and
// closes the renderer once it answered, or after CloseSocketTimeoutMs when it does not (hung, crashed, still booting):
// the view always closes. The close belongs to that renderer's socket, never to another view of the same tab.

export const CloseSocketTimeoutMs = 1000;
export const CloseSocketScript = `typeof globalThis.moltentermCloseSocket === "function" ? globalThis.moltentermCloseSocket() : null`;

export type EndingContents = {
    isDestroyed(): boolean;
    executeJavaScript(code: string): Promise<unknown>;
};

// hasSocket is false for the hot spare: no tab, no socket, nothing to wait for.
export function closeTabViewContents(wc: EndingContents, hasSocket: boolean, close: () => void): Promise<void> {
    if (wc == null || !hasSocket || wc.isDestroyed()) {
        close();
        return Promise.resolve();
    }
    let asked: Promise<unknown>;
    try {
        asked = wc.executeJavaScript(CloseSocketScript);
    } catch (e) {
        asked = Promise.reject(e);
    }
    let timer: ReturnType<typeof setTimeout> = null;
    const bound = new Promise<void>((resolve) => {
        timer = setTimeout(resolve, CloseSocketTimeoutMs);
    });
    const answered = asked.then(
        () => {},
        (e) => console.log("[#2900] a tab view did not close its socket", String(e))
    );
    return Promise.race([answered, bound]).then(() => {
        clearTimeout(timer);
        close();
    });
}
