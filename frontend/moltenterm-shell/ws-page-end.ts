// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// #2900: a tab's socket ends with a close frame whenever MoltenTerm ends the page, so wavesrv never reads the 1006 of
// a renderer that went under it, which it logs as a fault. Two ways a page ends:
// - main closes the view (eviction, tab or window close): before it closes the renderer it calls
//   window.moltentermCloseSocket() (emain/moltenterm-tabview-end.ts), which resolves once this very socket is closed;
// - the page unloads (a reload): pagehide closes the socket.
// A socket that drops while its page lives is not touched here, and stays an error in wavesrv's log.

export const CloseSocketFnName = "moltentermCloseSocket";

type EndingSocket = { shutdown(): void; shutdownAndWait(): Promise<void> };
type PageHideTarget = { addEventListener(type: "pagehide", listener: (e: PageTransitionEvent) => void): void };

export function closeSocketWhenPageEnds(
    ws: EndingSocket,
    target: PageHideTarget & Record<string, any> = window as any
) {
    if (ws == null) {
        return;
    }
    target[CloseSocketFnName] = () => ws.shutdownAndWait();
    target.addEventListener("pagehide", (e) => {
        if (e?.persisted) {
            return;
        }
        ws.shutdown();
    });
}
