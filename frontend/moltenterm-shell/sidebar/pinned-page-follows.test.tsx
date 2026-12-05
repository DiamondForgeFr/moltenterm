// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// A pinned web view follows the page it shows (#2817): after a navigation its block and its tile take the new page's
// name and icon once the page is there, the pin keeps the address it was pinned with, and a name typed by hand stays.

import { initGlobalAtoms } from "@/app/store/global-atoms";
import { globalStore } from "@/app/store/jotaiStore";
import * as WOS from "@/app/store/wos";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { noteFaviconChanged, noteSiteLoading } from "../favicon/favicon-store";
import { followedTopRowBlock, heldPageName, pinNameFollowsPage, topRowBlocks } from "./sidebar-blocks";
import { pageNameAtom, viewGlyphAtom } from "./view-glyph";
import { isGlyphFavicon, type GlyphFavicon } from "./view-menu-model";
import { GlobalPin, GlobalPinMetaKey, PinConfig } from "./view-pins-model";

vi.mock("@/util/fetchutil", () => ({ fetch: () => new Promise(() => {}) }));

beforeAll(() => {
    initGlobalAtoms({ tabId: "tab-a", windowId: "win-a", clientId: "c", platform: "darwin" } as any);
});

const Home = "https://search.example.test";
const Other = "https://www.stories.example.org";
const page = (url: string) => ({ view: "molten-browser", url });
const config = (...panes: Record<string, any>[]): PinConfig => ({
    tree: panes.length === 1 ? { pane: 0 } : { dir: "row", children: panes.map((_, i) => ({ pane: i })) },
    panes,
});
const pagePin = (extra: Partial<GlobalPin> = {}): GlobalPin => ({
    id: "p-page",
    name: "search.example.test",
    rev: 1,
    config: config(page(`${Home}/`)),
    ...extra,
});

function seedTab(tabId: string, blockId: string, url: string) {
    globalStore.get(WOS.getWaveObjectAtom(WOS.makeORef("block", blockId)));
    WOS.setObjectValue({ otype: "block", oid: blockId, version: 1, meta: page(url) } as any);
    globalStore.get(WOS.getWaveObjectAtom(WOS.makeORef("tab", tabId)));
    WOS.setObjectValue({
        otype: "tab",
        oid: tabId,
        version: 1,
        name: "T1",
        blockids: [blockId],
        meta: { [GlobalPinMetaKey]: "p-page" },
    } as any);
}

function navigate(blockId: string, url: string, version: number) {
    WOS.setObjectValue({ otype: "block", oid: blockId, version, meta: page(url) } as any);
}

describe("which pinned names follow their page (#2817)", () => {
    it("follows a pin of one page named after that page when it was pinned", () => {
        expect(pinNameFollowsPage("search.example.test", config(page(`${Home}/`)))).toBe(true);
    });

    it("keeps a name typed by hand, a seeded name and the name of a view that is not one page", () => {
        expect(pinNameFollowsPage("My search", config(page(`${Home}/`)))).toBe(false);
        expect(pinNameFollowsPage("search.example.test", config(page(`${Home}/`)), "palette.panelNames.browser")).toBe(
            false
        );
        expect(pinNameFollowsPage("search.example.test", config(page(`${Home}/`), { view: "term" }))).toBe(false);
        expect(pinNameFollowsPage("Terminal", config({ view: "term", controller: "shell" }))).toBe(false);
        expect(pinNameFollowsPage("", config(page(`${Home}/`)))).toBe(false);
        expect(pinNameFollowsPage("search.example.test", null)).toBe(false);
    });

    it("keeps the name shown before while a new page loads", () => {
        expect(heldPageName("search.example.test", "stories.example.org", true)).toBe("search.example.test");
        expect(heldPageName("search.example.test", "stories.example.org", false)).toBe("stories.example.org");
        expect(heldPageName("", "stories.example.org", true)).toBe("stories.example.org");
    });
});

describe("a top-row block of a pinned page (#2817)", () => {
    const live = [{ favicon: true, origin: Other, url: "data:image/png;base64,U1RPUklFUw==" } as GlyphFavicon];

    it("shows this workspace's instance: the page's name and icon", () => {
        const [block] = topRowBlocks([pagePin()], { "p-page": "tab-here" });
        const shown = followedTopRowBlock(block, "stories.example.org", live);
        expect(shown.name).toBe("stories.example.org");
        expect(shown.glyph).toEqual(live);
    });

    it("never changes the pin: its address and its name stay what it was pinned with", () => {
        const pin = pagePin();
        const [block] = topRowBlocks([pin], { "p-page": "tab-here" });
        const shown = followedTopRowBlock(block, "stories.example.org", live);
        expect(shown.pin).toBe(pin);
        expect(shown.pin.name).toBe("search.example.test");
        expect(shown.pin.config.panes[0].url).toBe(`${Home}/`);
    });

    it("keeps the pin's own name and glyph where the workspace has no page yet, or the name was typed", () => {
        const [unopened] = topRowBlocks([pagePin()], {});
        expect(followedTopRowBlock(unopened, "stories.example.org", live)).toBe(unopened);
        const [loadingFirst] = topRowBlocks([pagePin()], { "p-page": "tab-here" });
        expect(followedTopRowBlock(loadingFirst, "", live)).toBe(loadingFirst);
        const [typed] = topRowBlocks([pagePin({ name: "My search" })], { "p-page": "tab-here" });
        expect(followedTopRowBlock(typed, "stories.example.org", live).name).toBe("My search");
    });

    it("keeps the pin's glyph when the instance draws none yet", () => {
        const [block] = topRowBlocks([pagePin()], { "p-page": "tab-here" });
        expect(followedTopRowBlock(block, "stories.example.org", []).glyph).toEqual(block.glyph);
    });
});

describe("the live page of a pinned view, end to end (#2817)", () => {
    it("names and draws the page the instance shows, after a navigation, once the page is there", () => {
        noteFaviconChanged({ origin: Home, url: "data:image/png;base64,SE9NRQ==", dark: false });
        seedTab("tab-nav", "blk-nav", `${Home}/`);
        const origin = () => (globalStore.get(viewGlyphAtom("tab-nav"))[0] as GlyphFavicon)?.origin;
        expect(globalStore.get(pageNameAtom("tab-nav"))).toBe("search.example.test");
        expect(isGlyphFavicon(globalStore.get(viewGlyphAtom("tab-nav"))[0])).toBe(true);
        expect(origin()).toBe(Home);

        noteSiteLoading("blk-nav", true);
        navigate("blk-nav", `${Other}/`, 2);
        expect(globalStore.get(pageNameAtom("tab-nav"))).toBe("search.example.test");
        expect(origin()).toBe(Home);

        noteFaviconChanged({ origin: Other, url: "data:image/png;base64,U1RPUklFUw==", dark: false });
        noteSiteLoading("blk-nav", false);
        expect(globalStore.get(pageNameAtom("tab-nav"))).toBe("stories.example.org");
        expect(origin()).toBe(Other);
    });

    it("names nothing for a tab that shows no page", () => {
        expect(globalStore.get(pageNameAtom(""))).toBe("");
        globalStore.get(WOS.getWaveObjectAtom(WOS.makeORef("block", "blk-term")));
        WOS.setObjectValue({ otype: "block", oid: "blk-term", version: 1, meta: { view: "term" } } as any);
        globalStore.get(WOS.getWaveObjectAtom(WOS.makeORef("tab", "tab-term")));
        WOS.setObjectValue({ otype: "tab", oid: "tab-term", version: 1, blockids: ["blk-term"], meta: {} } as any);
        expect(globalStore.get(pageNameAtom("tab-term"))).toBe("");
    });
});
