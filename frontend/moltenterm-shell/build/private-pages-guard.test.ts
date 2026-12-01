// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// A private or discreet page leaves no trace (#2727). Every place that reads a browser panel's saved page, or records
// what a page does, asks whether the panel is private (isPrivateBrowserMeta in the window, IsPrivateBrowser in wavesrv,
// the family of a session in Electron main), or is listed here with the reason it does not need to. A recorder added
// later (a history, usage, a visit count) fails this test until it skips private panels: the list is the review.

import { readdirSync, readFileSync } from "fs";
import { join, relative, resolve } from "path";
import { describe, expect, it } from "vitest";

const Root = resolve(__dirname, "../../..");

function files(dir: string, extensions: string[], skip: RegExp): { path: string; text: string }[] {
    const rtn: { path: string; text: string }[] = [];
    for (const name of readdirSync(join(Root, dir), { recursive: true }).map(String)) {
        const path = join(dir, name).split("\\").join("/");
        if (!extensions.some((e) => name.endsWith(e)) || skip.test(path)) {
            continue;
        }
        rtn.push({ path, text: readFileSync(join(Root, path), "utf8") });
    }
    return rtn;
}

const NotTest = /(\.test\.tsx?|_test\.go)$|\/build\/|node_modules/;

// ---- the window: what reads a panel's saved page -----------------------------------------------------------------------

const ReadsSavedPage = /BrowserTabsMetaKey|pageUrlOfMeta|molten:browser:tabs|readBrowserState\(|browserMeta\(/;
const AsksIfPrivate = /isPrivateBrowserMeta|browserModeOf|PrivateStartUrl|readPrivateBrowserState/;

// file -> why it does not need to ask. A private panel saves one page, the start page, with no title: a reader that only
// shows or compares what is saved shows nothing of the page.
export const SavedPageReaders: Record<string, string> = {
    "frontend/moltenterm-shell/favicon/site.ts":
        "the reader of the saved page itself: a private panel saves the start page, which has no site",
    "frontend/moltenterm-shell/sidebar/top-field.tsx":
        "shows addressOfPage of the saved page, which is empty for the start page",
    "frontend/moltenterm-shell/sidebar/view-folders-ui.tsx":
        "groups views by the site of the saved page: the start page has none",
    "frontend/moltenterm-shell/agent-info/agent-info-window.tsx":
        "lists the pages an agent holds, a private one only once the developer shared it; its saved tab holds no address",
    "frontend/moltenterm-shell/view360/places-names.ts":
        "names a place by the saved title, then panelTitle, which names a private page by its mode",
    "frontend/moltenterm-shell/view360/carpet-agent-page.ts": "reads the ids of the saved tabs, never an address",
    "frontend/moltenterm-shell/library/sent-panels.ts":
        "lists the tabs an agent was sent: a private one only once shared, and its saved tab holds no address",
    "frontend/moltenterm-shell/library/materials-section.tsx":
        "finds a saved tab by the address of a material: a private panel's saved tab never matches one",
};

describe("the window asks whether a panel is private before it reads its saved page (#2727)", () => {
    // Scanned while the file is collected, not in the test: collection has no timeout (AGENTS.md, "Whole-tree scans").
    const readers = files("frontend/moltenterm-shell", [".ts", ".tsx"], NotTest).filter((f) =>
        ReadsSavedPage.test(f.text)
    );

    it("finds the readers it guards", () => {
        expect(readers.length).toBeGreaterThan(8);
        expect(readers.map((f) => f.path)).toContain("frontend/moltenterm-shell/browser/browser-view-model.ts");
    });

    it("has a reason for every reader that does not ask, and none for one that does", () => {
        const silent = readers.filter((f) => !AsksIfPrivate.test(f.text)).map((f) => f.path);
        expect(silent.filter((p) => SavedPageReaders[p] == null)).toEqual([]);
        const stale = Object.keys(SavedPageReaders).filter((p) => !readers.some((f) => f.path === p));
        expect(stale).toEqual([]);
        const askingButListed = readers.filter((f) => AsksIfPrivate.test(f.text) && SavedPageReaders[f.path] != null);
        expect(askingButListed.map((f) => f.path)).toEqual([]);
    });
});

// ---- Electron main: what keeps something about a page --------------------------------------------------------------------

// The modules that keep, on disk or in a setting, something about the pages a guest shows. Each one knows the private
// sessions (emain/moltenterm-private-sessions.ts) and skips, or keeps in memory, what a private page does.
const PageRecorders = [
    "emain/moltenterm-favicons.ts",
    "emain/moltenterm-lookalike.ts",
    "emain/moltenterm-downloads.ts",
    "emain/moltenterm-site-permissions.ts",
    "emain/moltenterm-client-certificates.ts",
];

// The modules that write in the data folder and are not a record of pages.
export const DataFolderWriters: Record<string, string> = {
    "emain/emain-wavesrv.ts": "the backend's own process and folders",
    "emain/emain-platform.ts": "defines where the data folder is",
    "emain/emain.ts": "starts the app and its folders",
    "emain/emain-log.ts": "the log files: a page's address is never logged (fixed sentences)",
    "emain/moltenterm-logs.ts": "the size and the clearing of the logs",
    "emain/moltenterm-renderer-gone.ts": "a crashed window's report, which names no page",
    "emain/moltenterm-release-install.ts": "the in-app update's download",
    "emain/moltenterm-release-feed.ts": "the list of releases",
    "emain/moltenterm-update.ts": "the gold build's update",
    "emain/moltenterm-carpet-thumbs.ts":
        "keeps the thumbnails the window puts; the window never captures a column that holds a private panel",
};

describe("Electron main knows the private sessions wherever it records a page (#2727)", () => {
    const main = files("emain", [".ts"], /\.test\.ts$/);
    const writers = main.filter((f) => /getWaveDataDir\(/.test(f.text)).map((f) => f.path);

    it("has every recorder ask for the session of a page", () => {
        for (const path of PageRecorders) {
            const text = main.find((f) => f.path === path)?.text ?? "";
            expect(text, path).toMatch(/moltenterm-private-sessions/);
            expect(text, path).toMatch(/familyOf(Contents|Session)|isPrivate(Contents|Session)/);
        }
    });

    it("has a reason for every other module that writes in the data folder", () => {
        const unknown = writers.filter((p) => !PageRecorders.includes(p) && DataFolderWriters[p] == null);
        expect(unknown).toEqual([]);
        const stale = Object.keys(DataFolderWriters).filter((p) => !writers.includes(p));
        expect(stale).toEqual([]);
    });

    it("never logs an address, a cookie or a page's data in the private sessions' module", () => {
        const text = main.find((f) => f.path === "emain/moltenterm-private-sessions.ts").text;
        const logs = [...text.matchAll(/console\.(?:log|error|warn)\(([^)]*)\)/g)].map((m) => m[1]);
        expect(logs.length).toBeGreaterThan(0);
        for (const args of logs) {
            expect(args, args).toMatch(/^(?:"[^"$`]*"|[A-Z]\w*)$/);
        }
    });

    // A discreet page starts from a copy of the site's sign-in (#2727): the normal session is read and never written,
    // so no page of the discreet session can sign the developer out of, or change, what the normal session holds.
    it("only reads the normal session when it copies a site's sign-in into a discreet one", () => {
        const copy = main.find((f) => f.path === "emain/moltenterm-private-copy.ts").text;
        expect(copy).toMatch(/source\.cookies\.get\(/);
        expect(copy).not.toMatch(/source\.(?:cookies\.(?:set|remove)|clearStorageData|clearCache|flushStorageData)\(/);
        expect(copy).toMatch(/target\.cookies\.set\(/);
        expect(copy).not.toMatch(/console\./);
    });

    // An agent drives a page of a private session only when the developer shared that tab with the private confirmation
    // (#2727). Main knows the session as a fact of its own: the control that applies a drive, the call that attaches the
    // debugger and the end of a panel's session each ask it.
    it("has the agent's control and DevTools paths ask main whether the page is in a private session", () => {
        const agent = main.find((f) => f.path === "emain/moltenterm-browseragent.ts").text;
        expect(agent).toMatch(/isPrivateContents\(/);
        const control = agent.slice(agent.indexOf("function applyControl("), agent.indexOf("function placeId("));
        expect(control).toMatch(/privateRefused\(key, wc\)/);
        const cdp = agent.slice(agent.indexOf("export async function runBrowserAgentCdp("), agent.indexOf("function noteHeldButton("));
        expect(cdp.indexOf("privateRefused(key, wc)")).toBeGreaterThan(0);
        expect(cdp.indexOf("privateRefused(key, wc)")).toBeLessThan(cdp.indexOf("attachDebugger(wc)"));
        expect(cdp.indexOf("privateRefused(key, wc)")).toBeLessThan(cdp.indexOf("runOperation(wc"));
        expect(agent).toMatch(/onBlockConverted\(/);
    });

    it("logs nothing when a page's traces are erased, and keeps no file of its own", () => {
        const erase = main.find((f) => f.path === "emain/moltenterm-private-erase.ts").text;
        expect(erase).not.toMatch(/console\.|getWaveDataDir\(|writeFile/);
    });
});

// ---- wavesrv: what reads a panel's saved page -----------------------------------------------------------------------

const ReadsSavedPageGo = /BrowserTabsMetaKey|BrowserPageURL|BrowserPanelTabs|molten:browser:tabs|browserTabsMetaKey/;

export const SavedPageReadersGo: Record<string, string> = {
    "pkg/molten/browser.go": "defines the readers, and IsPrivateBrowser beside them",
    "pkg/molten/viewpin/viewpin.go":
        "a pin keeps the saved page it was made from: a private panel's is the start page, and its mode is kept",
    "cmd/wsh/cmd/wshcmd-blocks.go":
        "prints the page a block shows from the meta the terminal may read: a private panel's is the start page",
};

describe("wavesrv and wsh ask whether a panel is private before they use its saved page (#2727)", () => {
    const go = [...files("pkg", [".go"], NotTest), ...files("cmd", [".go"], NotTest)];
    const readers = go.filter((f) => ReadsSavedPageGo.test(f.text));

    it("finds the readers it guards", () => {
        expect(readers.map((f) => f.path)).toContain("pkg/molten/browseragent/waveenv.go");
        expect(readers.map((f) => f.path)).toContain("cmd/wsh/cmd/wshcmd-molten-browser.go");
    });

    it("has a reason for every reader that does not ask", () => {
        const silent = readers.filter((f) => !/IsPrivateBrowser/.test(f.text)).map((f) => relative(Root, join(Root, f.path)));
        expect(silent.filter((p) => SavedPageReadersGo[p] == null)).toEqual([]);
        const stale = Object.keys(SavedPageReadersGo).filter((p) => !readers.some((f) => f.path === p));
        expect(stale).toEqual([]);
    });

    it("lets no pick of a browser panel for a page from a terminal or an agent ignore the mode", () => {
        for (const path of [
            "cmd/wsh/cmd/wshcmd-molten-browser.go",
            "pkg/molten/browseragent/waveenv.go",
            "pkg/wcore/moltenterm_reopen.go",
        ]) {
            expect(readFileSync(join(Root, path), "utf8"), path).toMatch(/IsPrivateBrowser/);
        }
    });
});
