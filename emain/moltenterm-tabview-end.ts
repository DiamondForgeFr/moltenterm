// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// #2900: closing a tab view's renderer drops its websocket without a close frame, and wavesrv logged every eviction,
// tab close or window close as "ReadPump error ... 1006". Main tells wavesrv first that it ends the view
// (pkg/web/moltenterm_viewend.go), then closes the renderer once wavesrv answered, or after TellTimeoutMs when it does
// not (wavesrv gone, main's own socket reconnecting): the view always closes.

export const TabViewsRoute = "molten:tabviews";
export const TabViewEndingCommand = "ending";
export const TellTimeoutMs = 1000;

export type TellViewEnding = (tabId: string) => Promise<unknown>;

export function closeEndedTabView(tabId: string, close: () => void, tell: TellViewEnding): Promise<void> {
    if (!tabId) {
        close();
        return Promise.resolve();
    }
    let told: Promise<unknown>;
    try {
        told = tell(tabId);
    } catch (e) {
        told = Promise.reject(e);
    }
    let timer: ReturnType<typeof setTimeout> = null;
    const bound = new Promise<void>((resolve) => {
        timer = setTimeout(resolve, TellTimeoutMs);
    });
    const answered = told.then(
        () => {},
        (e) => console.log("[#2900] wavesrv was not told that a tab view ends", tabId, String(e))
    );
    return Promise.race([answered, bound]).then(() => {
        clearTimeout(timer);
        close();
    });
}
