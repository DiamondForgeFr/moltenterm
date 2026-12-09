// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// #2900: a page that unloads (a reload, a navigation) closes its websocket itself, so wavesrv reads a close frame
// instead of a dropped connection (1006) it would log as a fault. A view main closes is told to wavesrv by main
// (emain/moltenterm-tabview-end.ts): its renderer may go without running pagehide.

type ShutdownSocket = { shutdown(): void };
type PageHideTarget = { addEventListener(type: "pagehide", listener: (e: PageTransitionEvent) => void): void };

export function closeSocketOnPageHide(ws: ShutdownSocket, target: PageHideTarget = window) {
    if (ws == null) {
        return;
    }
    target.addEventListener("pagehide", (e) => {
        if (e?.persisted) {
            return;
        }
        ws.shutdown();
    });
}
