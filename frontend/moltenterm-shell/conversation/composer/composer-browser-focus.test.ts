// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The record of the browser panel the writer looked at last (FR-CONV-003, AC-8, #3070): kept while the window runs, followed
// across tabs, and never fooled by a block that is not a browser.

import { atoms } from "@/app/store/global";
import { globalStore } from "@/app/store/jotaiStore";
import { getLayoutModelForStaticTab } from "@/layout/index";
import { atom, PrimitiveAtom } from "jotai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { lastFocusedBrowser, stopBrowserFocusWatch, watchBrowserFocus } from "./composer-browser-focus";

vi.mock("@/app/store/global", async () => {
    const { atom: makeAtom } = await import("jotai");
    return { atoms: { staticTabId: makeAtom("tab1") } };
});
vi.mock("@/layout/index", () => ({ getLayoutModelForStaticTab: vi.fn() }));

type Focus = PrimitiveAtom<{ data?: { blockId?: string } }>;

function layoutFocusing(blockId: string): { focusedNode: Focus } {
    return { focusedNode: atom({ data: { blockId } }) as Focus };
}

const isBrowser = (blockId: string) => blockId.startsWith("web");

beforeEach(() => {
    stopBrowserFocusWatch();
    globalStore.set(atoms.staticTabId as PrimitiveAtom<string>, "tab1");
});

afterEach(() => {
    stopBrowserFocusWatch();
});

describe("the browser panel the writer looked at last", () => {
    it("is none until a browser panel had the focus", () => {
        vi.mocked(getLayoutModelForStaticTab).mockReturnValue(layoutFocusing("term1") as never);
        watchBrowserFocus(isBrowser);
        expect(lastFocusedBrowser()).toBe("");
    });

    it("is the focused one when the watch starts on a browser, and stays when the focus moves to a terminal", () => {
        const layout = layoutFocusing("web1");
        vi.mocked(getLayoutModelForStaticTab).mockReturnValue(layout as never);
        watchBrowserFocus(isBrowser);
        expect(lastFocusedBrowser()).toBe("web1");
        globalStore.set(layout.focusedNode, { data: { blockId: "term1" } });
        expect(lastFocusedBrowser()).toBe("web1");
        globalStore.set(layout.focusedNode, { data: { blockId: "web2" } });
        expect(lastFocusedBrowser()).toBe("web2");
        globalStore.set(layout.focusedNode, null);
        expect(lastFocusedBrowser()).toBe("web2");
    });

    it("follows the tab the window shows, and no longer the one it left", () => {
        const first = layoutFocusing("term1");
        const second = layoutFocusing("term2");
        vi.mocked(getLayoutModelForStaticTab).mockReturnValue(first as never);
        watchBrowserFocus(isBrowser);
        globalStore.set(first.focusedNode, { data: { blockId: "web1" } });
        expect(lastFocusedBrowser()).toBe("web1");
        vi.mocked(getLayoutModelForStaticTab).mockReturnValue(second as never);
        globalStore.set(atoms.staticTabId as PrimitiveAtom<string>, "tab2");
        globalStore.set(first.focusedNode, { data: { blockId: "web9" } });
        expect(lastFocusedBrowser()).toBe("web1");
        globalStore.set(second.focusedNode, { data: { blockId: "web3" } });
        expect(lastFocusedBrowser()).toBe("web3");
    });

    it("is watched once, however many fields ask, and forgotten when the watch stops", () => {
        const layout = layoutFocusing("web1");
        vi.mocked(getLayoutModelForStaticTab).mockReturnValue(layout as never);
        watchBrowserFocus(isBrowser);
        watchBrowserFocus(() => false);
        expect(lastFocusedBrowser()).toBe("web1");
        globalStore.set(layout.focusedNode, { data: { blockId: "web2" } });
        expect(lastFocusedBrowser()).toBe("web2");
        stopBrowserFocusWatch();
        expect(lastFocusedBrowser()).toBe("");
        globalStore.set(layout.focusedNode, { data: { blockId: "web3" } });
        expect(lastFocusedBrowser()).toBe("");
    });

    it("waits for a layout when the window has none yet", () => {
        vi.mocked(getLayoutModelForStaticTab).mockReturnValue(undefined as never);
        watchBrowserFocus(isBrowser);
        expect(lastFocusedBrowser()).toBe("");
        const layout = layoutFocusing("web4");
        vi.mocked(getLayoutModelForStaticTab).mockReturnValue(layout as never);
        globalStore.set(atoms.staticTabId as PrimitiveAtom<string>, "tab2");
        expect(lastFocusedBrowser()).toBe("web4");
    });
});
