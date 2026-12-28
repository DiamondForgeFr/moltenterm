// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Opening a bookmark that names a file of this computer (FR-BRW-027, #2932). A bookmark is data any program can write
// (molten:bookmarks), so the file it names is not an address the developer typed: the panel asks (FR-BRW-014) before it
// shows the file, unless the file is remembered or the tab already shows it with the developer's answer. The wavesrv calls
// are a fake, so what the model saved is read from what it sent.

import { globalStore } from "@/app/store/jotaiStore";
import { atom, type PrimitiveAtom } from "jotai";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
    blocks: new Map<string, any>(),
    atoms: new Map<string, any>(),
}));

vi.mock("@/app/store/wos", async (importOriginal) => {
    const real: any = await importOriginal();
    const { atom: makeAtom } = await import("jotai");
    return {
        ...real,
        getWaveObjectAtom: (oref: string) => {
            if (!m.atoms.has(oref)) {
                m.atoms.set(oref, makeAtom(m.blocks.get(oref) ?? null));
            }
            return m.atoms.get(oref);
        },
    };
});
vi.mock("@/app/store/wshclientapi", async (importOriginal) => {
    const real: any = await importOriginal();
    const rpc = {
        SetMetaCommand: async (_client: unknown, data: { oref: string; meta: Record<string, any> }) => {
            const block = m.blocks.get(data.oref);
            if (block != null) {
                const meta = { ...block.meta };
                for (const [key, value] of Object.entries(data.meta)) {
                    if (value == null) delete meta[key];
                    else meta[key] = value;
                }
                const next = { ...block, meta };
                m.blocks.set(data.oref, next);
                globalStore.set(m.atoms.get(data.oref) as PrimitiveAtom<any>, next);
            }
        },
    };
    return {
        ...real,
        RpcApi: new Proxy(rpc, { get: (target: any, key: string) => target[key] ?? (async () => null) }),
    };
});
vi.mock("@/app/store/wshrpcutil", () => ({ TabRpcClient: { wshRpcCall: async () => null } }));
vi.mock("./lookalike-known", () => ({ startLookalikeKnownSync: () => {} }));

import { initGlobalAtoms } from "@/app/store/global-atoms";
import { BrowserTabsMetaKey, MoltentermBrowserView } from "./browser-model";
import { BrowserViewModel } from "./browser-view-model";
import { LocalPageAllow } from "./local-page";

const File = "file:///home/dev/project/docs/spec.html";
const Other = "file:///home/dev/project/docs/other.html";

function blockOf(id: string, tab: Record<string, any>) {
    const block = {
        otype: "block",
        oid: id,
        version: 1,
        meta: { view: MoltentermBrowserView, [BrowserTabsMetaKey]: [{ id: "t1", ...tab }] },
    };
    m.blocks.set(`block:${id}`, block);
    m.atoms.delete(`block:${id}`);
    return block;
}

function modelFor(blockId: string, remembered: Record<string, string> = {}): BrowserViewModel {
    const model = new BrowserViewModel({
        blockId,
        nodeModel: {
            blockId,
            isFocused: atom(false),
            isMagnified: atom(false),
            focusNode() {},
            toggleMagnify() {},
            onClose() {},
        },
        tabModel: null,
        waveEnv: null,
    } as any);
    vi.spyOn(model, "rememberedLocalPages").mockReturnValue(remembered);
    // Its focus timer would outlive the test and find no layout on a loaded computer.
    vi.spyOn(model, "focusPanel").mockImplementation(() => {});
    return model;
}

beforeAll(() => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    initGlobalAtoms({ tabId: "tab1", windowId: "win1", clientId: "client1", platform: "darwin" } as any);
    vi.stubGlobal("window", { api: {} });
});

beforeEach(() => {
    m.blocks.clear();
    m.atoms.clear();
    vi.spyOn(console, "log").mockImplementation(() => {});
});

afterEach(() => {
    vi.restoreAllMocks();
});

describe("opening a bookmark of a file of this computer (FR-BRW-027)", () => {
    it("asks before it shows the file: the tab holds the file and is not allowed", () => {
        blockOf("b1", { url: "https://example.org/" });
        const model = modelFor("b1");
        model.openBookmarked(File);
        const tab = model.state().tabs[0];
        expect(tab.url).toBe(File);
        expect(tab.allowed).toBe(false);
        expect(model.asksLocalPage(tab)).toBe(true);
        expect(model.canAnnotate(tab.id)).toBe(false);
    });

    it("does not ask for a file the developer remembered", () => {
        blockOf("b2", { url: "https://example.org/" });
        const model = modelFor("b2", { "/home/dev/project/docs/spec.html": LocalPageAllow });
        model.openBookmarked(File);
        const tab = model.state().tabs[0];
        expect(tab.url).toBe(File);
        expect(model.asksLocalPage(tab)).toBe(false);
        expect(model.canAnnotate(tab.id)).toBe(true);
    });

    it("asks again for another file, even when one file is remembered", () => {
        blockOf("b3", { url: "https://example.org/" });
        const model = modelFor("b3", { "/home/dev/project/docs/spec.html": LocalPageAllow });
        model.openBookmarked(Other);
        expect(model.asksLocalPage(model.state().tabs[0])).toBe(true);
    });

    it("opens without a question the very file the tab shows with the developer's answer", () => {
        blockOf("b4", { url: File, allowed: true });
        const model = modelFor("b4");
        model.openBookmarked(File);
        const tab = model.state().tabs[0];
        expect(tab.allowed).toBe(true);
        expect(model.asksLocalPage(tab)).toBe(false);
    });

    it("asks when the tab shows another file with the developer's answer: an answer is for one file", () => {
        blockOf("b5", { url: Other, allowed: true });
        const model = modelFor("b5");
        model.openBookmarked(File);
        const tab = model.state().tabs[0];
        expect(tab.url).toBe(File);
        expect(tab.allowed).toBe(false);
        expect(model.asksLocalPage(tab)).toBe(true);
    });

    it("asks for a file when the tab was handed off to an installed browser, whatever answer it kept", () => {
        blockOf("e1", { url: "https://example.org/", engine: "firefox", allowed: true });
        const model = modelFor("e1");
        expect(model.state().tabs[0]).toMatchObject({ engine: "firefox", allowed: true });
        model.openBookmarked(File);
        const tab = model.state().tabs[0];
        expect(tab.engine).toBeUndefined();
        expect(tab.url).toBe(File);
        expect(tab.allowed).toBe(false);
        expect(model.asksLocalPage(tab)).toBe(true);
        expect(model.canAnnotate(tab.id)).toBe(false);
    });

    it("brings a handed-off tab back for a remembered file, which then shows without a question", () => {
        blockOf("e2", { url: "https://example.org/", engine: "firefox", allowed: true });
        const model = modelFor("e2", { "/home/dev/project/docs/spec.html": LocalPageAllow });
        model.openBookmarked(File);
        const tab = model.state().tabs[0];
        expect(tab.engine).toBeUndefined();
        expect(tab.url).toBe(File);
        expect(model.asksLocalPage(tab)).toBe(false);
    });

    it("asks again for a file when a tab allowed for one went to a web page and was brought back to another", () => {
        blockOf("e3", { url: File, allowed: true });
        const model = modelFor("e3");
        model.navigate("https://example.org/");
        expect(model.state().tabs[0].url).toBe("https://example.org/");
        expect(model.state().tabs[0].allowed).toBeUndefined();
        model.openHere("t1", Other);
        const tab = model.state().tabs[0];
        expect(tab.url).toBe(Other);
        expect(model.asksLocalPage(tab)).toBe(true);
    });

    it("asks for a file a handed-off tab is brought back to, when its answer was for a page it left", () => {
        blockOf("e4", { url: File, allowed: true, engine: "firefox" });
        const model = modelFor("e4");
        model.openHere("t1", Other);
        const tab = model.state().tabs[0];
        expect(tab.engine).toBeUndefined();
        expect(tab.url).toBe(Other);
        expect(tab.allowed).toBeUndefined();
        expect(model.asksLocalPage(tab)).toBe(true);
    });

    it("keeps the answer for the address the developer typed", () => {
        blockOf("e5", { url: "https://example.org/" });
        const model = modelFor("e5");
        model.navigate(File);
        const tab = model.state().tabs[0];
        expect(tab.allowed).toBe(true);
        expect(model.asksLocalPage(tab)).toBe(false);
    });

    it("opens a web page as typed", () => {
        blockOf("b6", { url: File, allowed: true });
        const model = modelFor("b6");
        model.openBookmarked("https://example.org/docs");
        const tab = model.state().tabs[0];
        expect(tab.url).toBe("https://example.org/docs");
        expect(model.asksLocalPage(tab)).toBe(false);
    });

    it("does not offer to bookmark or comment on a file that is still asking", () => {
        blockOf("b7", { url: File });
        const model = modelFor("b7");
        const tab = model.state().tabs[0];
        expect(model.asksLocalPage(tab)).toBe(true);
        expect(model.canAnnotate(tab.id)).toBe(false);
        model.allowLocalPage(tab.id);
        expect(model.asksLocalPage(model.state().tabs[0])).toBe(false);
        expect(model.canAnnotate(tab.id)).toBe(true);
    });
});
