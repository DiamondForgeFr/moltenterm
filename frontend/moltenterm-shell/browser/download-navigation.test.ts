// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// A navigation that ended in a download never stays the page a tab loads again (#2945). The engine commits no page for
// it, so the tab kept the download's address: every webview created again for the panel (its workspace coming back, a
// discarded page shown again) loaded that address and downloaded the same file once more. A panel restored from what the
// model saved is the panel a workspace switch mounts again, so these tests read the saved block back into a new model.
// The wavesrv calls are a fake, so what the model saved is read from what it sent.

import { globalStore } from "@/app/store/jotaiStore";
import { atom, type PrimitiveAtom } from "jotai";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
    blocks: new Map<string, any>(),
    atoms: new Map<string, any>(),
    closed: [] as string[],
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
vi.mock("@/app/store/keymodel", async (importOriginal) => {
    const real: any = await importOriginal();
    return { ...real, uxCloseBlock: (blockId: string) => m.closed.push(blockId) };
});
vi.mock("./lookalike-known", () => ({ startLookalikeKnownSync: () => {} }));

import { initGlobalAtoms } from "@/app/store/global-atoms";
import { besideBlockDef, BrowserTabsMetaKey, MoltentermBrowserView, readBrowserState } from "./browser-model";
import { BrowserViewModel } from "./browser-view-model";
import { afterDownload, DownloadNavigation, isDownloadNavigation } from "./download-navigation";
import { panelAddress } from "./local-page";

const Page = "https://intranet.example.org/docs/";
const Export = "https://intranet.example.org/docs/export?id=42&format=docx";
const Signed = "https://files.example.org/signed/report.docx?sig=abc";
const AdminList = "https://intranet.example.org/admin/orders/";

function nav(urls: string[], page: string, held = false): DownloadNavigation {
    return { urls, page, held };
}

function blockOf(id: string, meta: Record<string, any>) {
    const block = { otype: "block", oid: id, version: 1, meta: { view: MoltentermBrowserView, ...meta } };
    m.blocks.set(`block:${id}`, block);
    m.atoms.delete(`block:${id}`);
    return block;
}

function modelFor(blockId: string): BrowserViewModel {
    return new BrowserViewModel({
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
}

// What the panel's webview loads once it is created again: its tab's address, read back from the saved block.
function srcAfterRemount(blockId: string): string {
    const saved = m.blocks.get(`block:${blockId}`).meta;
    const state = readBrowserState(saved, "about:blank");
    const shown = state.tabs.find((t) => t.id === state.activeId);
    return panelAddress(shown.url);
}

beforeAll(() => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    initGlobalAtoms({ tabId: "tab1", windowId: "win1", clientId: "client1", platform: "darwin" } as any);
    vi.stubGlobal("window", { api: {} });
});

beforeEach(() => {
    m.blocks.clear();
    m.atoms.clear();
    m.closed.length = 0;
    vi.spyOn(console, "log").mockImplementation(() => {});
});

afterEach(() => {
    vi.restoreAllMocks();
});

describe("what a tab keeps once its page started a download (#2945)", () => {
    it("keeps everything when its own address is not the download's", () => {
        expect(afterDownload({ id: "t1", url: Page }, nav([Export, Signed], Page))).toEqual({ kind: "keep" });
    });

    it("goes back to the page it shows when the address it went to was the download", () => {
        expect(afterDownload({ id: "t1", url: Export }, nav([Export, Signed], Page))).toEqual({
            kind: "page",
            url: Page,
        });
    });

    it("matches the download's first address and every redirect after it", () => {
        expect(afterDownload({ id: "t1", url: Signed }, nav([Export, Signed], Page))).toEqual({
            kind: "page",
            url: Page,
        });
        expect(
            afterDownload({ id: "t1", url: "https://files.example.org" }, nav(["https://files.example.org/"], Page))
        ).toEqual({ kind: "page", url: Page });
    });

    it("keeps a page that answered a post to its own address with a file (an admin's Export selected)", () => {
        expect(afterDownload({ id: "t1", url: AdminList }, nav([AdminList], AdminList))).toEqual({ kind: "keep" });
        expect(
            afterDownload({ id: "t1", url: AdminList }, nav(["https://INTRANET.example.org/admin/orders/"], AdminList))
        ).toEqual({ kind: "keep" });
    });

    it("closes a tab whose webview never showed a page", () => {
        expect(afterDownload({ id: "t1", url: Export }, nav([Export], ""))).toEqual({ kind: "close" });
    });

    it("never closes a tab whose download waits for the user there: it only forgets the address", () => {
        expect(afterDownload({ id: "t1", url: Export }, nav([Export], "", true))).toEqual({
            kind: "page",
            url: "about:blank",
        });
    });

    it("keeps the start page the user typed the download's address on", () => {
        expect(afterDownload({ id: "t1", url: Export }, nav([Export], "about:blank#moltenterm-start"))).toEqual({
            kind: "page",
            url: "about:blank#moltenterm-start",
        });
    });

    it("reads only well-formed events", () => {
        expect(isDownloadNavigation(nav([Export], ""))).toBe(true);
        expect(isDownloadNavigation({ urls: [Export] })).toBe(false);
        expect(isDownloadNavigation({ urls: [1], page: "", held: false })).toBe(false);
        expect(isDownloadNavigation({})).toBe(false);
        expect(isDownloadNavigation(null)).toBe(false);
    });
});

describe("a panel whose last navigation was a download, mounted again (#2945)", () => {
    it("loads the page it showed, not the download, after the user typed the download's address", () => {
        blockOf("b1", { url: Page, [BrowserTabsMetaKey]: [{ id: "t1", url: Page }] });
        const model = modelFor("b1");
        model.navigate(Export);
        model.noteDownloadNavigation("t1", nav([Export, Signed], Page));
        model.persistNow();
        expect(srcAfterRemount("b1")).toBe(Page);
        // The workspace comes back: the panel's model is made again from the block.
        const again = modelFor("b1");
        expect(again.state().tabs[0].url).toBe(Page);
        expect(m.closed).toEqual([]);
    });

    it("closes the panel a page's new window opened for the download alone, so nothing is mounted again", () => {
        const def = besideBlockDef(
            { url: Export, downloadOpener: { blockId: "b0", browserTabId: "t0" } },
            undefined
        );
        blockOf("b2", def.meta as Record<string, any>);
        const model = modelFor("b2");
        const id = model.state().activeId;
        expect(srcAfterRemount("b2")).toBe(Export);
        model.noteDownloadNavigation(id, nav([Export], ""));
        expect(m.closed).toEqual(["b2"]);
    });

    it("leaves a page alone whose link with a download attribute started the download", () => {
        blockOf("b3", { url: Page, [BrowserTabsMetaKey]: [{ id: "t1", url: Page }] });
        const model = modelFor("b3");
        model.noteDownloadNavigation("t1", nav([Export], Page));
        model.persistNow();
        expect(srcAfterRemount("b3")).toBe(Page);
        expect(m.closed).toEqual([]);
    });

    it("never closes a page that answered a post to its own address with a file", () => {
        blockOf("b5", { url: AdminList, [BrowserTabsMetaKey]: [{ id: "t1", url: AdminList }] });
        const model = modelFor("b5");
        model.noteDownloadNavigation("t1", nav([AdminList], AdminList));
        model.persistNow();
        expect(m.closed).toEqual([]);
        expect(srcAfterRemount("b5")).toBe(AdminList);
    });

    it("keeps the panel whose download waits for the user's Allow, without the download's address", () => {
        const def = besideBlockDef(
            { url: Export, downloadOpener: { blockId: "b0", browserTabId: "t0" } },
            undefined
        );
        blockOf("b6", def.meta as Record<string, any>);
        const model = modelFor("b6");
        const id = model.state().activeId;
        model.noteDownloadNavigation(id, nav([Export], "", true));
        model.persistNow();
        expect(m.closed).toEqual([]);
        expect(srcAfterRemount("b6")).toBe("about:blank");
        // Allow restarts the download in the same page: the tab no longer holds its address, and stays.
        model.noteDownloadNavigation(id, nav([Export], "", false));
        expect(m.closed).toEqual([]);
    });

    it("keeps an agent's tab open on an empty page instead of closing it", () => {
        blockOf("b4", { url: Export, [BrowserTabsMetaKey]: [{ id: "agent-1", url: Export }] });
        const model = modelFor("b4");
        vi.spyOn(model, "isAgentDriven").mockReturnValue(true);
        model.noteDownloadNavigation("agent-1", nav([Export], ""));
        model.persistNow();
        expect(m.closed).toEqual([]);
        expect(srcAfterRemount("b4")).toBe("about:blank");
    });
});
