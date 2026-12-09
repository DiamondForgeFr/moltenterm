// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { readFileSync } from "fs";
import { resolve } from "path";
import { describe, expect, it } from "vitest";
import {
    addressOfPage,
    BrowserActiveMetaKey,
    browserMeta,
    BrowserTabsMetaKey,
    isBlankPage,
    readBrowserState,
    readPrivateBrowserState,
    sameSavedTabs,
} from "./browser-model";
import {
    BrowserHandoffMetaKey,
    BrowserJoinMetaKey,
    BrowserModeMetaKey,
    browserModeOf,
    BrowserSignInSheetMetaKey,
    forgetSheetPane,
    hasPrivateTransientKeys,
    isPrivateBrowserMeta,
    isPrivatePartitionName,
    isPrivateStartPage,
    isSignInSheetPage,
    isSignInSheetPane,
    partitionNameVerdict,
    privateBlockDef,
    privateHostOf,
    PrivateStartUrl,
    recallSheetPane,
    rememberSheetPane,
    stashPrivateUrl,
    takePrivateUrl,
    validSessionRequest,
    withoutQueryAndFragment,
} from "./private-page";

const Secret = "https://bank.invented.example/account/4242?session=tok-invented-123";

describe("the mode of a panel (#2727)", () => {
    it("is read from the block meta, and only private and discreet are modes", () => {
        expect(browserModeOf({ [BrowserModeMetaKey]: "private" })).toBe("private");
        expect(browserModeOf({ [BrowserModeMetaKey]: "discreet" })).toBe("discreet");
        for (const value of ["", "normal", "Private", 1, true, null, undefined, {}]) {
            expect(browserModeOf({ [BrowserModeMetaKey]: value })).toBeNull();
        }
        expect(browserModeOf(null)).toBeNull();
        expect(browserModeOf({})).toBeNull();
    });

    it("is what every recorder asks: isPrivateBrowserMeta", () => {
        expect(isPrivateBrowserMeta({ [BrowserModeMetaKey]: "discreet" })).toBe(true);
        expect(isPrivateBrowserMeta({ view: "molten-browser", url: "https://example.org/" })).toBe(false);
    });
});

describe("a private panel's block (#2727)", () => {
    it("starts on the private start page and holds no address, the one it opens on included", () => {
        const def = privateBlockDef("private", { url: Secret, joinBlockId: "opener" });
        const meta = def.meta as Record<string, any>;
        expect(meta.view).toBe("molten-browser");
        expect(meta.url).toBe(PrivateStartUrl);
        expect(meta[BrowserModeMetaKey]).toBe("private");
        expect(meta[BrowserJoinMetaKey]).toBe("opener");
        expect(meta[BrowserTabsMetaKey]).toBeUndefined();
        expect(JSON.stringify(def)).not.toContain("invented");
        expect(JSON.stringify(def)).not.toContain("session=");
    });

    it("hands the address over in memory, once, by a token", () => {
        const def = privateBlockDef("discreet", { url: Secret });
        const token = (def.meta as Record<string, any>)[BrowserHandoffMetaKey];
        expect(typeof token).toBe("string");
        expect(token).not.toContain("invented");
        expect(takePrivateUrl(token)).toBe(Secret);
        expect(takePrivateUrl(token)).toBeNull();
        expect(takePrivateUrl("nobody")).toBeNull();
        expect(takePrivateUrl(undefined)).toBeNull();
        expect(takePrivateUrl({})).toBeNull();
    });

    it("keeps the hand-offs bounded: a panel that never reads its token does not make memory grow", () => {
        const first = stashPrivateUrl("https://first.invented.example/");
        for (let i = 0; i < 200; i++) {
            stashPrivateUrl(`https://page${i}.invented.example/`);
        }
        expect(takePrivateUrl(first)).toBeNull();
    });

    it("knows the keys a panel removes once it has read them", () => {
        expect(hasPrivateTransientKeys({ [BrowserJoinMetaKey]: "x" })).toBe(true);
        expect(hasPrivateTransientKeys({ [BrowserHandoffMetaKey]: "x" })).toBe(true);
        expect(hasPrivateTransientKeys({ [BrowserModeMetaKey]: "private" })).toBe(false);
    });

    it("is an empty page: blank for a page to replace, with no address to show", () => {
        expect(isPrivateStartPage(PrivateStartUrl)).toBe(true);
        expect(isPrivateStartPage(` ${PrivateStartUrl} `)).toBe(true);
        expect(isPrivateStartPage("about:blank")).toBe(false);
        expect(isBlankPage(PrivateStartUrl)).toBe(true);
        expect(addressOfPage(PrivateStartUrl)).toBe("");
        expect(addressOfPage("https://example.org/")).toBe("https://example.org/");
    });

    it("names the host of the page a question is about, and nothing for a page without one", () => {
        expect(privateHostOf(Secret)).toBe("bank.invented.example");
        expect(privateHostOf(PrivateStartUrl)).toBe("");
        expect(privateHostOf("not a url")).toBe("");
    });
});

describe("what a private panel saves (#2727)", () => {
    const state = {
        tabs: [{ id: "t1", url: Secret, title: "Invented account", engine: "chrome", allowed: true }],
        activeId: "t1",
    };

    it("is one tab on the start page with its id, whatever the panel shows", () => {
        for (const mode of ["private", "discreet"] as const) {
            const meta = browserMeta(state, mode);
            expect(meta).toEqual({
                [BrowserTabsMetaKey]: [{ id: "t1", url: PrivateStartUrl }],
                [BrowserActiveMetaKey]: "t1",
            });
            expect(JSON.stringify(meta)).not.toMatch(/invented|session=|chrome|allowed/);
        }
    });

    it("is the real state for a normal panel, as before", () => {
        expect(
            browserMeta({ tabs: [{ id: "t1", url: "https://example.org/", title: "Example" }], activeId: "t1" })
        ).toEqual({
            [BrowserTabsMetaKey]: [{ id: "t1", url: "https://example.org/", title: "Example" }],
            [BrowserActiveMetaKey]: "t1",
        });
    });

    it("tells whether the block already holds it, so the same save is not sent again", () => {
        const saved = browserMeta(state, "private");
        expect(
            sameSavedTabs(
                saved,
                browserMeta({ ...state, tabs: [{ id: "t1", url: "https://other.example/" }] }, "private")
            )
        ).toBe(true);
        expect(sameSavedTabs({}, saved)).toBe(false);
        expect(sameSavedTabs(saved, browserMeta({ tabs: [{ id: "t2", url: "x" }], activeId: "t2" }, "private"))).toBe(
            false
        );
    });

    it("comes back on the start page with the saved id, or the address handed over in memory", () => {
        const meta = {
            [BrowserTabsMetaKey]: [{ id: "saved", url: Secret, title: "T" }],
            [BrowserActiveMetaKey]: "saved",
        };
        expect(readPrivateBrowserState(meta)).toEqual({
            tabs: [{ id: "saved", url: PrivateStartUrl }],
            activeId: "saved",
        });
        expect(readPrivateBrowserState({}, undefined, () => "new")).toEqual({
            tabs: [{ id: "new", url: PrivateStartUrl }],
            activeId: "new",
        });
        expect(readPrivateBrowserState({}, "https://x.invented.example/", () => "n").tabs[0].url).toBe(
            "https://x.invented.example/"
        );
        expect(readBrowserState({}, "about:blank", () => "n").tabs[0].url).toBe("about:blank");
    });
});

describe("the session request (#2727)", () => {
    it("accepts a mode and an opener's block id, and nothing else", () => {
        expect(validSessionRequest({ mode: "private" })).toEqual({ mode: "private", join: undefined });
        expect(validSessionRequest({ mode: "discreet", join: "block-1" })).toEqual({
            mode: "discreet",
            join: "block-1",
        });
        expect(validSessionRequest({ mode: "private", join: "" })).toEqual({ mode: "private", join: undefined });
        expect(validSessionRequest({ mode: "private", join: "x".repeat(300) })).toEqual({
            mode: "private",
            join: undefined,
        });
        expect(validSessionRequest({ mode: "private", join: 5 })).toEqual({ mode: "private", join: undefined });
        for (const bad of [null, undefined, "private", 3, {}, { mode: "normal" }, { mode: "persist:x" }]) {
            expect(validSessionRequest(bad)).toBeNull();
        }
    });
});

describe("the partition names (#2727)", () => {
    const Good = "moltenterm-private-1b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bed";

    it("are a uuid under the private prefix", () => {
        expect(isPrivatePartitionName(Good)).toBe(true);
        for (const bad of [
            "",
            "moltenterm-private-",
            "moltenterm-private-x",
            `persist:${Good}`,
            `${Good}x`,
            ` ${Good}`,
            null,
        ]) {
            expect(isPrivatePartitionName(bad as string)).toBe(false);
        }
    });

    it("let a webview ask for a name main made, never a private one it did not, and never one kept on disk", () => {
        const known = (name: string) => name === Good;
        expect(partitionNameVerdict(Good, known)).toBe(true);
        expect(partitionNameVerdict("", known)).toBe(true);
        expect(partitionNameVerdict("persist:elsewhere", known)).toBe(true);
        expect(partitionNameVerdict("moltenterm-private-1b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bee", known)).toBe(false);
        expect(partitionNameVerdict(`persist:${Good}`, known)).toBe(false);
        expect(partitionNameVerdict("persist:moltenterm-private-x", known)).toBe(false);
        expect(partitionNameVerdict("moltenterm-private-x", known)).toBe(false);
    });
});

describe("the browser pane of a sign-in sheet (#2904)", () => {
    it("names the terminal it belongs to, with the key the Go side writes", () => {
        const go = readFileSync(resolve(__dirname, "../../../pkg/molten/browser.go"), "utf8");
        expect(go).toContain(`BrowserSignInSheetMetaKey = "${BrowserSignInSheetMetaKey}"`);
        expect(isSignInSheetPane({ [BrowserSignInSheetMetaKey]: "term1" })).toBe(true);
        for (const value of ["", null, undefined, true, 1, {}]) {
            expect(isSignInSheetPane({ [BrowserSignInSheetMetaKey]: value })).toBe(false);
        }
        expect(isSignInSheetPane({ view: "molten-browser" })).toBe(false);
        expect(isSignInSheetPane(null)).toBe(false);
    });

    it("is hidden from every recorder, as a private panel is, and is no private mode: the session is the shared one", () => {
        const meta = { view: "molten-browser", [BrowserSignInSheetMetaKey]: "term1" };
        expect(isPrivateBrowserMeta(meta)).toBe(true);
        expect(browserModeOf(meta)).toBeNull();
    });

    it("loads a web page only: a file, a script or a bare word is no sign-in page", () => {
        expect(isSignInSheetPage("https://sign-in.example/oauth?code=1")).toBe(true);
        expect(isSignInSheetPage("http://localhost:8080/cb")).toBe(true);
        for (const bad of [
            "",
            "file:///etc/passwd",
            "javascript:alert(1)",
            "data:text/html,x",
            "example.org",
            "https://",
            null,
            3,
        ]) {
            expect(isSignInSheetPage(bad)).toBe(false);
        }
    });

    it("saves an address without its query and fragment, where a sign-in's one-time code is", () => {
        expect(withoutQueryAndFragment("https://auth.example/cb?code=SECRET&state=abc")).toBe(
            "https://auth.example/cb"
        );
        expect(withoutQueryAndFragment("https://auth.example/cb#access_token=SECRET")).toBe("https://auth.example/cb");
        expect(withoutQueryAndFragment("https://auth.example/cb#a?b=SECRET")).toBe("https://auth.example/cb");
        expect(withoutQueryAndFragment("https://auth.example/cb?x=1#a\nb")).toBe("https://auth.example/cb");
        expect(withoutQueryAndFragment("http://localhost:8080/")).toBe("http://localhost:8080/");
        expect(withoutQueryAndFragment("")).toBe("");
        expect(withoutQueryAndFragment(null)).toBe("");
    });

    it("saves its tabs that way and keeps no title, while a panel of the workspace saves them whole", () => {
        const state = {
            tabs: [{ id: "t1", url: "https://auth.example/cb?code=SECRET#frag", title: "Code SECRET" }],
            activeId: "t1",
        };
        expect(browserMeta(state, null, true)).toEqual({
            [BrowserTabsMetaKey]: [{ id: "t1", url: "https://auth.example/cb" }],
            [BrowserActiveMetaKey]: "t1",
        });
        expect(browserMeta(state, null)[BrowserTabsMetaKey]).toEqual(state.tabs);
        expect(browserMeta(state, "private", true)[BrowserTabsMetaKey]).toEqual([{ id: "t1", url: PrivateStartUrl }]);
    });

    it("is remembered whole by the window, forgotten on request, and bounded", () => {
        const state = { tabs: [{ id: "t1", url: "https://auth.example/cb?code=SECRET" }], activeId: "t1" };
        expect(recallSheetPane("pane-a")).toBeNull();
        rememberSheetPane("pane-a", state);
        expect(recallSheetPane("pane-a")).toBe(state);
        forgetSheetPane("pane-a");
        expect(recallSheetPane("pane-a")).toBeNull();
        for (let i = 0; i < 40; i++) {
            rememberSheetPane(`pane-${i}`, state);
        }
        expect(recallSheetPane("pane-0")).toBeNull();
        expect(recallSheetPane("pane-39")).toBe(state);
        for (let i = 0; i < 40; i++) {
            forgetSheetPane(`pane-${i}`);
        }
    });
});
