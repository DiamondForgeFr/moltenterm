// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// "New private page" from a key or the app menu (#2727) opens with its address field focused (#2936).

import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
    created: [] as BlockDef[],
    viewModel: null as { wantAddressFocus: () => void },
}));

vi.mock("@/app/store/global", () => ({
    getBlockComponentModel: () => (h.viewModel == null ? undefined : { viewModel: h.viewModel }),
}));
vi.mock("../app-panel", () => ({
    createBesideFocused: async (def: BlockDef) => {
        h.created.push(def);
        return "p1";
    },
}));

import { takeAddressFocus } from "./address-focus";
import { BrowserModeMetaKey } from "./private-page";
import { openNewPrivatePage } from "./private-page-open";

// The open runs in the background: its end is the focus request, seen through the view model or the pending set.
async function opened(): Promise<void> {
    await vi.waitFor(() => expect(h.created).toHaveLength(1), { timeout: 30_000 });
    for (let i = 0; i < 6; i++) {
        await new Promise((resolve) => setImmediate(resolve));
    }
}

beforeEach(() => {
    h.created = [];
    h.viewModel = null;
    takeAddressFocus("p1");
});

describe("openNewPrivatePage (#2936)", () => {
    it("asks the new private page's view for the address field's focus when it exists", async () => {
        const wantAddressFocus = vi.fn();
        h.viewModel = { wantAddressFocus };
        openNewPrivatePage();
        await vi.waitFor(() => expect(wantAddressFocus).toHaveBeenCalledTimes(1), { timeout: 30_000 });
        expect((h.created[0].meta as Record<string, any>)[BrowserModeMetaKey]).toBe("private");
        expect(takeAddressFocus("p1")).toBe(false);
    });

    it("keeps the request for the page's view until it is made", async () => {
        openNewPrivatePage();
        await opened();
        await vi.waitFor(() => expect(takeAddressFocus("p1")).toBe(true), { timeout: 30_000 });
        expect(takeAddressFocus("p1")).toBe(false);
    });
});
