// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from "vitest";
import { closeSocketOnPageHide } from "./ws-page-end";

function makePage() {
    const listeners: ((e: PageTransitionEvent) => void)[] = [];
    return {
        addEventListener(type: "pagehide", listener: (e: PageTransitionEvent) => void) {
            expect(type).toBe("pagehide");
            listeners.push(listener);
        },
        hide(persisted: boolean) {
            for (const fn of listeners) {
                fn({ persisted } as PageTransitionEvent);
            }
        },
    };
}

// #2900: a reload unloads the page; its socket goes with a close frame (1005, a close for wavesrv), never dropped.
describe("closeSocketOnPageHide", () => {
    it("closes the socket, for good, when the page unloads (a reload)", () => {
        const page = makePage();
        let shutdowns = 0;
        closeSocketOnPageHide({ shutdown: () => shutdowns++ }, page);
        expect(shutdowns).toBe(0);
        page.hide(false);
        expect(shutdowns).toBe(1);
    });

    it("keeps the socket of a page kept to come back (back/forward cache)", () => {
        const page = makePage();
        let shutdowns = 0;
        closeSocketOnPageHide({ shutdown: () => shutdowns++ }, page);
        page.hide(true);
        expect(shutdowns).toBe(0);
    });

    it("does nothing without a socket", () => {
        const page = makePage();
        closeSocketOnPageHide(null, page);
        page.hide(false);
    });
});
