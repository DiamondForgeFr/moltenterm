// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The browser panel's model with a private page (#2727): what it saves in the block meta, how it asks for its session,
// what opens beside it and what it asks the developer before an agent reads the page. The wavesrv calls are a fake that
// records every meta the model writes, so "nothing is recorded" is read from what was sent, not assumed.

import { globalStore } from "@/app/store/jotaiStore";
import { atom, type PrimitiveAtom } from "jotai";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
    blocks: new Map<string, any>(),
    atoms: new Map<string, any>(),
    metaWrites: [] as { oref: string; meta: Record<string, any> }[],
    created: [] as { blockdef: any; targetblockid: string }[],
    api: {} as Record<string, any>,
    sessionCalls: [] as { blockId: string; request: any }[],
    sessionAnswer: null as any,
    shares: [] as any[],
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
            m.metaWrites.push({ oref: data.oref, meta: JSON.parse(JSON.stringify(data.meta)) });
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
        CreateBlockCommand: async (_client: unknown, data: { blockdef: any; targetblockid: string }) => {
            m.created.push({ blockdef: data.blockdef, targetblockid: data.targetblockid });
            return `block:created-${m.created.length}`;
        },
    };
    return {
        ...real,
        RpcApi: new Proxy(rpc, { get: (target: any, key: string) => target[key] ?? (async () => null) }),
    };
});
vi.mock("@/app/store/wshrpcutil", () => ({
    TabRpcClient: {
        wshRpcCall: async (command: string, data: any) => {
            if (command !== "moltenbrowseragentshare") {
                return null;
            }
            m.shares.push({ command, data });
            return { result: "shared" };
        },
    },
}));
vi.mock("./lookalike-known", () => ({ startLookalikeKnownSync: () => {} }));

import { initGlobalAtoms } from "@/app/store/global-atoms";
import en from "../i18n/locales/en.json";
import { Toasts } from "../toast-store";
import { takeAddressFocus } from "./address-focus";
import { OriginShared } from "./browser-agent";
import { besideBlockDef, BrowserTabsMetaKey, MoltentermBrowserView } from "./browser-model";
import { shareTargetKey } from "./browser-reconnect-store";
import { browserReconnects } from "./browser-reconnect-wire";
import { BrowserViewModel } from "./browser-view-model";
import {
    BrowserHandoffMetaKey,
    BrowserJoinMetaKey,
    BrowserModeMetaKey,
    BrowserSignInSheetMetaKey,
    forgetSheetPane,
    privateBlockDef,
    PrivateStartUrl,
    takePrivateUrl,
} from "./private-page";

const Secret = "https://bank.invented.example/account/4242?session=tok-invented-123";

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

function metaOf(blockId: string): Record<string, any> {
    return m.blocks.get(`block:${blockId}`).meta;
}

const settle = async () => {
    for (let i = 0; i < 6; i++) {
        await new Promise((resolve) => setImmediate(resolve));
    }
};

beforeAll(() => {
    // The atoms read the preload's api while they start, and the model reads it when it asks for a session: the window
    // exists only after the first, which has no browser to ask.
    vi.spyOn(console, "log").mockImplementation(() => {});
    initGlobalAtoms({ tabId: "tab1", windowId: "win1", clientId: "client1", platform: "darwin" } as any);
    vi.stubGlobal("window", { api: m.api });
});

beforeEach(() => {
    m.blocks.clear();
    m.atoms.clear();
    m.metaWrites.length = 0;
    m.created.length = 0;
    m.sessionCalls.length = 0;
    m.shares.length = 0;
    m.sessionAnswer = {
        partition: "moltenterm-private-aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
        mode: "private",
        fresh: true,
    };
    m.api.moltentermPrivateSession = async (blockId: string, request: any) => {
        m.sessionCalls.push({ blockId, request });
        return m.sessionAnswer;
    };
    vi.spyOn(console, "log").mockImplementation(() => {});
});

afterEach(() => {
    vi.restoreAllMocks();
});

describe("a private panel opens (#2727)", () => {
    it("starts on the private start page, with no session until main answers, then mounts on the partition", async () => {
        blockOf("p1", privateBlockDef("private").meta as any);
        const model = modelFor("p1");
        expect(model.state().tabs).toHaveLength(1);
        expect(model.state().tabs[0].url).toBe(PrivateStartUrl);
        expect(globalStore.get(model.partitionAtom)).toBeNull();
        expect(globalStore.get(model.modeAtom)).toBe("private");
        await settle();
        expect(m.sessionCalls).toEqual([{ blockId: "p1", request: { mode: "private", join: undefined } }]);
        expect(globalStore.get(model.partitionAtom)).toBe(m.sessionAnswer.partition);
        expect(globalStore.get(model.restartedAtom)).toBe(false);
    });

    it("leaves a normal panel on the default session, asking main for nothing", async () => {
        blockOf("n1", { url: "https://example.org/" });
        const model = modelFor("n1");
        await settle();
        expect(globalStore.get(model.partitionAtom)).toBe("");
        expect(globalStore.get(model.modeAtom)).toBeNull();
        expect(m.sessionCalls).toEqual([]);
    });

    it("shows no page and says so when main cannot make the session, and never falls back to the default one", async () => {
        m.sessionAnswer = null;
        blockOf("p2", privateBlockDef("private").meta as any);
        const model = modelFor("p2");
        await settle();
        expect(globalStore.get(model.partitionAtom)).toBeNull();
        expect(globalStore.get(model.noticeAtom)).toBeTruthy();
    });

    it("asks for the session of the panel it was opened from, and removes the keys that said so", async () => {
        blockOf("opener", privateBlockDef("private").meta as any);
        const def = privateBlockDef("private", { url: Secret, joinBlockId: "opener" });
        blockOf("p3", def.meta as any);
        expect(metaOf("p3")[BrowserJoinMetaKey]).toBe("opener");
        const model = modelFor("p3");
        await settle();
        expect(m.sessionCalls[0].request).toEqual({ mode: "private", join: "opener" });
        expect(metaOf("p3")[BrowserJoinMetaKey]).toBeUndefined();
        expect(metaOf("p3")[BrowserHandoffMetaKey]).toBeUndefined();
        expect(model.state().tabs[0].url).toBe(Secret);
    });

    it("tells the developer MoltenTerm restarted when the saved page has no session left, and not for a new panel", async () => {
        blockOf("p4", {
            ...(privateBlockDef("private").meta as any),
            [BrowserTabsMetaKey]: [{ id: "t1", url: PrivateStartUrl }],
        });
        const restarted = modelFor("p4");
        await settle();
        expect(globalStore.get(restarted.restartedAtom)).toBe(true);
        blockOf("p5", privateBlockDef("private").meta as any);
        const fresh = modelFor("p5");
        await settle();
        expect(globalStore.get(fresh.restartedAtom)).toBe(false);
    });

    it("is not told it restarted when main still holds the session (a reloaded window)", async () => {
        m.sessionAnswer = { ...m.sessionAnswer, fresh: false };
        blockOf("p6", {
            ...(privateBlockDef("private").meta as any),
            [BrowserTabsMetaKey]: [{ id: "t1", url: PrivateStartUrl }],
        });
        const model = modelFor("p6");
        await settle();
        expect(globalStore.get(model.restartedAtom)).toBe(false);
    });

    it("comes back private when main answers that a discreet page has no copy left", async () => {
        m.sessionAnswer = { ...m.sessionAnswer, mode: "private" };
        blockOf("p7", {
            ...(privateBlockDef("discreet").meta as any),
            [BrowserTabsMetaKey]: [{ id: "t1", url: PrivateStartUrl }],
        });
        modelFor("p7");
        await settle();
        expect(metaOf("p7")[BrowserModeMetaKey]).toBe("private");
    });
});

describe("what a private panel saves (#2727)", () => {
    it("writes only the start page and an id, whatever the page, its title or its address", async () => {
        blockOf("s1", privateBlockDef("private").meta as any);
        const model = modelFor("s1");
        await settle();
        const id = model.state().activeId;
        model.setState({
            tabs: [{ id, url: Secret, title: "Invented bank account 4242", allowed: true, engine: "app" } as any],
            activeId: id,
        });
        model.persistNow();
        await settle();
        const writes = m.metaWrites.filter((w) => w.oref === "block:s1" && w.meta[BrowserTabsMetaKey] != null);
        expect(writes).toHaveLength(1);
        expect(writes[0].meta[BrowserTabsMetaKey]).toEqual([{ id, url: PrivateStartUrl }]);
        const everything = JSON.stringify([m.metaWrites, m.blocks.get("block:s1")]);
        expect(everything).not.toContain("bank.invented");
        expect(everything).not.toContain("tok-invented");
        expect(everything).not.toContain("Invented bank");
        expect(metaOf("s1").url).toBe(PrivateStartUrl);
    });

    it("does not write the same saved page again for each navigation", async () => {
        blockOf("s2", privateBlockDef("private").meta as any);
        const model = modelFor("s2");
        await settle();
        const id = model.state().activeId;
        for (const url of ["https://a.invented.example/", "https://b.invented.example/x", Secret]) {
            model.setState({ tabs: [{ id, url, title: url }], activeId: id });
            model.persistNow();
            await settle();
        }
        const writes = m.metaWrites.filter((w) => w.oref === "block:s2" && w.meta[BrowserTabsMetaKey] != null);
        expect(writes).toHaveLength(1);
        expect(JSON.stringify(m.metaWrites)).not.toContain("invented.example");
    });

    it("saves a normal panel's page as before", async () => {
        blockOf("n2", { url: "https://example.org/" });
        const model = modelFor("n2");
        const id = model.state().activeId;
        model.setState({ tabs: [{ id, url: "https://example.org/page", title: "Example" }], activeId: id });
        model.persistNow();
        await settle();
        expect(metaOf("n2")[BrowserTabsMetaKey]).toEqual([{ id, url: "https://example.org/page", title: "Example" }]);
    });
});

describe("what opens beside a private panel (#2727)", () => {
    it("is a private panel that joins its session, the address held in memory and never in the new block's meta", async () => {
        blockOf("o1", privateBlockDef("private").meta as any);
        const model = modelFor("o1");
        await settle();
        // A panel still on its start page loads the address itself: the link is clicked in a page.
        const tabId = model.state().activeId;
        model.setState({ tabs: [{ id: tabId, url: "https://shop.invented.example/" }], activeId: tabId });
        model.openLink(Secret, tabId);
        await settle();
        expect(m.created).toHaveLength(1);
        const meta = m.created[0].blockdef.meta;
        expect(meta[BrowserModeMetaKey]).toBe("private");
        expect(meta[BrowserJoinMetaKey]).toBe("o1");
        expect(meta.url).toBe(PrivateStartUrl);
        expect(meta[BrowserTabsMetaKey]).toBeUndefined();
        expect(JSON.stringify(m.created)).not.toContain("bank.invented");
        expect(takePrivateUrl(meta[BrowserHandoffMetaKey])).toBe(Secret);
        expect(m.created[0].targetblockid).toBe("o1");
    });

    it("is a new private session for 'open in a private page', never the panel's own", async () => {
        blockOf("o2", { url: "https://example.org/" });
        const model = modelFor("o2");
        model.openNewPrivatePage("https://example.org/next");
        await settle();
        const meta = m.created[0].blockdef.meta;
        expect(meta[BrowserModeMetaKey]).toBe("private");
        expect(meta[BrowserJoinMetaKey]).toBeUndefined();
        expect(takePrivateUrl(meta[BrowserHandoffMetaKey])).toBe("https://example.org/next");
    });

    it("gives a new private page without an address the address field's focus, not one that opens at one (#2936)", async () => {
        blockOf("o5", { url: "https://example.org/" });
        const model = modelFor("o5");
        model.openNewPrivatePage();
        await settle();
        expect(m.created).toHaveLength(1);
        expect(takeAddressFocus("created-1")).toBe(true);
        model.openNewPrivatePage("https://example.org/next");
        await settle();
        expect(m.created).toHaveLength(2);
        expect(takeAddressFocus("created-2")).toBe(false);
        model.openNewPrivatePage(undefined, false);
        await settle();
        expect(m.created).toHaveLength(3);
        expect(takeAddressFocus("created-3")).toBe(false);
    });

    it("duplicates a private page as a private one in the same session", async () => {
        blockOf("o3", privateBlockDef("private").meta as any);
        const model = modelFor("o3");
        await settle();
        const id = model.state().activeId;
        model.setState({ tabs: [{ id, url: Secret }], activeId: id });
        model.duplicateTab(id);
        await settle();
        const meta = m.created[0].blockdef.meta;
        expect(meta[BrowserJoinMetaKey]).toBe("o3");
        expect(JSON.stringify(m.created)).not.toContain("bank.invented");
    });

    it("keeps a private page's discreet mode for what opens beside it", async () => {
        blockOf("o4", privateBlockDef("discreet").meta as any);
        m.sessionAnswer = { ...m.sessionAnswer, mode: "discreet", fresh: false };
        const model = modelFor("o4");
        await settle();
        model.newTab();
        await settle();
        expect(m.created[0].blockdef.meta[BrowserModeMetaKey]).toBe("discreet");
    });
});

describe("handing a private page to an agent (#2727)", () => {
    const agent = { blockId: "term", agentName: "Vesper", sessionId: "s1" } as any;

    async function privateModel(id: string) {
        blockOf(id, privateBlockDef("private").meta as any);
        const model = modelFor(id);
        await settle();
        const tabId = model.state().activeId;
        model.setState({ tabs: [{ id: tabId, url: Secret }], activeId: tabId });
        return { model, tabId };
    }

    it("asks before sharing, naming the agent and the site, and shares nothing until the developer confirms", async () => {
        const { model, tabId } = await privateModel("a1");
        model.shareTab(tabId, agent, false, false);
        await settle();
        const ask = globalStore.get(model.privateAskAtom);
        expect(ask).toMatchObject({ kind: "share", name: "Vesper", host: "bank.invented.example" });
        expect(m.shares).toEqual([]);
        ask.answer(true);
        await settle();
        expect(m.shares).toHaveLength(1);
        expect(m.shares[0].data).toMatchObject({
            blockid: "a1",
            browsertabid: tabId,
            sessionid: "s1",
            privateconfirmed: true,
        });
        expect(globalStore.get(model.privateAskAtom)).toBeNull();
    });

    it("shares nothing when the developer cancels", async () => {
        const { model, tabId } = await privateModel("a2");
        model.shareTab(tabId, agent, true, false);
        await settle();
        globalStore.get(model.privateAskAtom).answer(false);
        await settle();
        expect(m.shares).toEqual([]);
    });

    it("never sends the confirmation for a normal page, which asks nothing", async () => {
        blockOf("a3", { url: "https://example.org/" });
        const model = modelFor("a3");
        await settle();
        const id = model.state().activeId;
        model.shareTab(id, agent, false, false);
        await settle();
        expect(globalStore.get(model.privateAskAtom)).toBeNull();
        expect(m.shares).toHaveLength(1);
        expect(m.shares[0].data.privateconfirmed).toBeUndefined();
    });

    it("answers a second question with a no to the first", async () => {
        const { model, tabId } = await privateModel("a4");
        const first = model.confirmPrivate("share", "Vesper", tabId);
        const second = model.confirmPrivate("share", "Jérôme", tabId);
        expect(await first).toBe(false);
        globalStore.get(model.privateAskAtom).answer(true);
        expect(await second).toBe(true);
    });

    it("asks before the comment mode hands the page to an agent", async () => {
        const { model, tabId } = await privateModel("a5");
        const started: string[] = [];
        model.annotate.start = ((id: string) => (started.push(id), true)) as any;
        expect(model.startAnnotate(tabId)).toBe(true);
        await settle();
        expect(started).toEqual([]);
        expect(globalStore.get(model.privateAskAtom)).toMatchObject({ kind: "comment", host: "bank.invented.example" });
        globalStore.get(model.privateAskAtom).answer(true);
        await settle();
        expect(started).toEqual([tabId]);
    });
});

describe("an open page turns private, discreet or back to normal (#2727)", () => {
    const Site = "https://app.facturo.example/invoices/4242?token=tok-invented-9";
    const Partition = "moltenterm-private-bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";
    const converts: { blockId: string; request: any }[] = [];
    const erases: { blockId: string; request: any }[] = [];
    let convertAnswer: any;

    beforeEach(() => {
        converts.length = 0;
        erases.length = 0;
        convertAnswer = null;
        m.api.moltentermPrivateConvert = async (blockId: string, request: any) => {
            converts.push({ blockId, request });
            return (
                convertAnswer ??
                (request.to === "normal"
                    ? { ok: true, partition: "" }
                    : { ok: true, partition: Partition, mode: request.to })
            );
        };
        m.api.moltentermPrivateErase = async (blockId: string, request: any) => {
            erases.push({ blockId, request });
            return { ok: true, carpet: 1, icons: 1, downloads: 0 };
        };
    });

    async function normalPage(id: string) {
        blockOf(id, { url: Site });
        const model = modelFor(id);
        await settle();
        const tabId = model.state().activeId;
        model.setState({ tabs: [{ id: tabId, url: Site, title: "Invoice 4242" }], activeId: tabId });
        model.webviews.set(tabId, { getWebContentsId: () => 77 } as any);
        return { model, tabId };
    }

    it("goes private: a session of its own, the page saved as the start page, and the traces erased when asked", async () => {
        const { model, tabId } = await normalPage("c1");
        m.metaWrites.length = 0;
        expect(await model.convertMode(tabId, "private", { eraseTraces: true })).toBe(true);
        expect(converts).toEqual([{ blockId: "c1", request: { to: "private", webContentsId: 77 } }]);
        expect(globalStore.get(model.modeAtom)).toBe("private");
        expect(globalStore.get(model.partitionAtom)).toBe(Partition);
        expect(metaOf("c1")[BrowserModeMetaKey]).toBe("private");
        expect(metaOf("c1").url).toBe(PrivateStartUrl);
        expect(metaOf("c1")[BrowserTabsMetaKey]).toEqual([{ id: tabId, url: PrivateStartUrl }]);
        expect(JSON.stringify([m.metaWrites, metaOf("c1")])).not.toMatch(/facturo|tok-invented|Invoice 4242/);
        expect(erases).toEqual([{ blockId: "c1", request: { origins: ["https://app.facturo.example"] } }]);
        expect(globalStore.get(model.noticeAtom)).toBeTruthy();
    });

    it("keeps what it recorded when the developer unchecks the erasing, and still saves nothing more", async () => {
        const { model, tabId } = await normalPage("c2");
        m.metaWrites.length = 0;
        await model.convertMode(tabId, "private", { eraseTraces: false });
        expect(erases).toEqual([]);
        expect(metaOf("c2")[BrowserTabsMetaKey]).toEqual([{ id: tabId, url: PrivateStartUrl }]);
        expect(JSON.stringify(m.metaWrites)).not.toContain("facturo");
    });

    it("goes discreet from a normal page, asking main to copy the site's sign-in from this very page", async () => {
        const { model, tabId } = await normalPage("c3");
        await model.convertMode(tabId, "discreet", { eraseTraces: true });
        expect(converts[0].request).toEqual({ to: "discreet", webContentsId: 77 });
        expect(globalStore.get(model.modeAtom)).toBe("discreet");
        expect(metaOf("c3")[BrowserModeMetaKey]).toBe("discreet");
        expect(metaOf("c3")[BrowserTabsMetaKey]).toEqual([{ id: tabId, url: PrivateStartUrl }]);
    });

    it("never goes discreet from a private page, which has no sign-in to copy", async () => {
        blockOf("c4", privateBlockDef("private").meta as any);
        const model = modelFor("c4");
        await settle();
        const tabId = model.state().activeId;
        model.setState({ tabs: [{ id: tabId, url: Site }], activeId: tabId });
        expect(await model.convertMode(tabId, "discreet", { eraseTraces: true })).toBe(false);
        model.askConvert("discreet", tabId);
        expect(globalStore.get(model.convertAskAtom)).toBeNull();
        expect(converts).toEqual([]);
    });

    it("asks first, naming the site, and moves nothing until the developer confirms", async () => {
        const { model, tabId } = await normalPage("c5");
        model.askConvert("private", tabId);
        const ask = globalStore.get(model.convertAskAtom);
        expect(ask).toMatchObject({ to: "private", host: "app.facturo.example", sharedWith: "" });
        await settle();
        expect(converts).toEqual([]);
        ask.answer({ confirmed: true, eraseTraces: true });
        await settle();
        expect(globalStore.get(model.convertAskAtom)).toBeNull();
        expect(converts).toHaveLength(1);
        expect(erases).toHaveLength(1);
    });

    it("moves nothing when the developer cancels", async () => {
        const { model, tabId } = await normalPage("c6");
        model.askConvert("discreet", tabId);
        globalStore.get(model.convertAskAtom).answer({ confirmed: false, eraseTraces: true });
        await settle();
        expect(converts).toEqual([]);
        expect(erases).toEqual([]);
        expect(globalStore.get(model.modeAtom)).toBeNull();
    });

    it("offers nothing for a page that is not a web address", async () => {
        blockOf("c7", {});
        const model = modelFor("c7");
        await settle();
        const tabId = model.state().activeId;
        model.setState({ tabs: [{ id: tabId, url: "about:blank" }], activeId: tabId });
        model.askConvert("private", tabId);
        expect(globalStore.get(model.convertAskAtom)).toBeNull();
        expect(model.privacyMenuItems(model.state().tabs[0])).toEqual([]);
    });

    it("stays where it was, says so, and erases nothing when main cannot change the session", async () => {
        const { model, tabId } = await normalPage("c8");
        convertAnswer = { ok: false, error: "copy" };
        expect(await model.convertMode(tabId, "private", { eraseTraces: true })).toBe(false);
        expect(globalStore.get(model.modeAtom)).toBeNull();
        expect(globalStore.get(model.partitionAtom)).toBe("");
        expect(metaOf("c8")[BrowserModeMetaKey]).toBeUndefined();
        expect(erases).toEqual([]);
        expect(globalStore.get(model.noticeAtom)).toBeTruthy();
    });

    it("stays where it was in a window that cannot change the session", async () => {
        const { model, tabId } = await normalPage("c9");
        m.api.moltentermPrivateConvert = undefined;
        expect(await model.convertMode(tabId, "private", { eraseTraces: true })).toBe(false);
        expect(globalStore.get(model.modeAtom)).toBeNull();
        expect(globalStore.get(model.noticeAtom)).toBeTruthy();
    });

    it("ends the sharing with an agent before the page moves, and names the agent", async () => {
        const { model, tabId } = await normalPage("c10");
        const order: string[] = [];
        model.agents.tabs = (() => ({
            [tabId]: { browsertabid: tabId, agentname: "Vesper", origin: OriginShared, state: "idle" },
        })) as any;
        model.agents.stop = (async (id: string) => (order.push(`stop:${id}`), true)) as any;
        const convert = m.api.moltentermPrivateConvert;
        m.api.moltentermPrivateConvert = async (blockId: string, request: any) => {
            order.push("convert");
            return convert(blockId, request);
        };
        model.askConvert("private", tabId);
        expect(globalStore.get(model.convertAskAtom).sharedWith).toBe("Vesper");
        globalStore.get(model.convertAskAtom).answer({ confirmed: true, eraseTraces: true });
        await settle();
        expect(order).toEqual([`stop:${tabId}`, "convert"]);
        expect(globalStore.get(model.noticeAtom)).toContain("Vesper");
    });

    // #2727, review: an agent keeps control of a page it opened itself unless the conversion ends it too.
    it("ends the hold of an agent that opened the page itself, not only one it was shared with", async () => {
        const { model, tabId } = await normalPage("c15");
        const order: string[] = [];
        model.agents.tabs = (() => ({
            [tabId]: { browsertabid: tabId, agentname: "Vesper", origin: "opened", state: "active" },
        })) as any;
        model.agents.stop = (async (id: string) => (order.push(`stop:${id}`), true)) as any;
        const convert = m.api.moltentermPrivateConvert;
        m.api.moltentermPrivateConvert = async (blockId: string, request: any) => {
            order.push("convert");
            return convert(blockId, request);
        };
        model.askConvert("discreet", tabId);
        const ask = globalStore.get(model.convertAskAtom);
        expect(ask.openedBy).toBe("Vesper");
        expect(ask.sharedWith).toBe("");
        ask.answer({ confirmed: true, eraseTraces: true });
        await settle();
        expect(order).toEqual([`stop:${tabId}`, "convert"]);
        expect(globalStore.get(model.noticeAtom)).toContain("Vesper");
    });

    it("stops whichever agent holds the page when it goes back to normal too", async () => {
        blockOf("c16", privateBlockDef("private").meta as any);
        const model = modelFor("c16");
        await settle();
        const tabId = model.state().activeId;
        model.setState({ tabs: [{ id: tabId, url: Site }], activeId: tabId });
        const stops: string[] = [];
        model.agents.tabs = (() => ({
            [tabId]: { browsertabid: tabId, agentname: "Vesper", origin: OriginShared, state: "active" },
        })) as any;
        model.agents.stop = (async (id: string) => (stops.push(id), true)) as any;
        model.revertToNormal();
        await settle();
        expect(stops).toEqual([tabId]);
        expect(globalStore.get(model.modeAtom)).toBeNull();
    });

    it("leaves the page as it was, and says so, when the agent's hold could not be ended", async () => {
        const { model, tabId } = await normalPage("c17");
        model.agents.tabs = (() => ({
            [tabId]: { browsertabid: tabId, agentname: "Vesper", origin: "opened", state: "active" },
        })) as any;
        model.agents.stop = (async () => false) as any;
        expect(await model.convertMode(tabId, "private", { eraseTraces: true })).toBe(false);
        expect(converts).toEqual([]);
        expect(erases).toEqual([]);
        expect(globalStore.get(model.modeAtom)).toBeNull();
        expect(globalStore.get(model.partitionAtom)).toBe("");
        expect(metaOf("c17")[BrowserModeMetaKey]).toBeUndefined();
        expect(globalStore.get(model.noticeAtom)).toBe(en.browser.private.stopFailed);
    });

    it("never claims the agent's hold ended when nothing held the page", async () => {
        const { model, tabId } = await normalPage("c18");
        let stopped = false;
        model.agents.stop = (async () => ((stopped = true), true)) as any;
        await model.convertMode(tabId, "private", { eraseTraces: false });
        expect(stopped).toBe(false);
        expect(globalStore.get(model.noticeAtom)).not.toMatch(/Sharing|ended|no longer/);
    });

    // #2727, review: a confirmation is the answer of the real dialog, never a flag a path passes on.
    describe("the confirmation to share a private page", () => {
        const agent = { blockId: "term", agentName: "Vesper", sessionId: "s1" } as any;

        async function privatePage(id: string) {
            blockOf(id, privateBlockDef("private").meta as any);
            const model = modelFor(id);
            await settle();
            const tabId = model.state().activeId;
            model.setState({ tabs: [{ id: tabId, url: Site }], activeId: tabId });
            return { model, tabId };
        }

        it("is asked for a share that was queued while the page was normal and runs once it is private", async () => {
            const { model, tabId } = await normalPage("g1");
            // The reconnect's own callback: a share the developer queued on a normal page, with no grant to give.
            const queued = () => model.shareTab(tabId, agent, false, false);
            await model.convertMode(tabId, "private", { eraseTraces: false });
            queued();
            await settle();
            const ask = globalStore.get(model.privateAskAtom);
            expect(ask).toMatchObject({ kind: "share", name: "Vesper" });
            expect(m.shares).toEqual([]);
            ask.answer(false);
            await settle();
            expect(m.shares).toEqual([]);
        });

        it("goes through with the confirmation only after the developer answered the dialog", async () => {
            const { model, tabId } = await privatePage("g2");
            model.shareTab(tabId, agent, false, false);
            await settle();
            expect(m.shares).toEqual([]);
            globalStore.get(model.privateAskAtom).answer(true);
            await settle();
            expect(m.shares).toHaveLength(1);
            expect(m.shares[0].data.privateconfirmed).toBe(true);
        });

        it("uses the grant of a dialog the developer answered, once, while the page has not changed session", async () => {
            const { model, tabId } = await privatePage("g3");
            const answered = model.askPrivate("share", "Vesper", tabId);
            globalStore.get(model.privateAskAtom).answer(true);
            const grant = await answered;
            expect(grant).not.toBeNull();
            model.shareTab(tabId, agent, false, false, grant);
            await settle();
            expect(globalStore.get(model.privateAskAtom)).toBeNull();
            expect(m.shares).toHaveLength(1);
            expect(m.shares[0].data.privateconfirmed).toBe(true);
        });

        it("gives no grant for a no, for a question withdrawn, and for a page that changed session meanwhile", async () => {
            const { model, tabId } = await privatePage("g7");
            const refused = model.askPrivate("share", "Vesper", tabId);
            globalStore.get(model.privateAskAtom).answer(false);
            expect(await refused).toBeNull();
            const withdrawn = model.askPrivate("share", "Vesper", tabId);
            model.askPrivate("comment", "", tabId);
            expect(await withdrawn).toBeNull();
            const changed = model.askPrivate("share", "Vesper", tabId);
            const ask = globalStore.get(model.privateAskAtom);
            model.privateEpoch++;
            ask.answer(true);
            expect(await changed).toBeNull();
        });

        it("drops a grant when the page changes session in between: it asks again", async () => {
            const { model, tabId } = await privatePage("g4");
            const answered = model.askPrivate("share", "Vesper", tabId);
            globalStore.get(model.privateAskAtom).answer(true);
            const grant = await answered;
            await model.convertMode(tabId, "normal", { eraseTraces: false });
            await model.convertMode(tabId, "private", { eraseTraces: false });
            model.shareTab(tabId, agent, false, false, grant);
            await settle();
            expect(globalStore.get(model.privateAskAtom)).toMatchObject({ kind: "share" });
            expect(m.shares).toEqual([]);
        });

        it("keeps the Move toast of a share from claiming a confirmation the page changed under", async () => {
            const { model, tabId } = await privatePage("g5");
            model.agents.share = (async () => ({ result: "move", holder: "Jérôme" })) as any;
            model.shareTab(tabId, agent, false, false);
            await settle();
            globalStore.get(model.privateAskAtom).answer(true);
            await settle();
            const toastId = `molten-share-move-g5-${tabId}`;
            const toast = Toasts.getInstance()
                .stack()
                .find((entry) => entry.id === toastId);
            expect(toast).toBeDefined();
            const shared: any[] = [];
            model.agents.share = (async (...args: any[]) => (shared.push(args), { result: "shared" })) as any;
            await model.convertMode(tabId, "normal", { eraseTraces: false });
            expect(
                Toasts.getInstance()
                    .stack()
                    .find((entry) => entry.id === toastId)
            ).toBeUndefined();
            toast.actions.find((action) => action.id === "move").run();
            await settle();
            expect(shared.every((args) => args[3] !== true)).toBe(true);
        });

        it("ends the reconnects waiting to share the tab, and the question still open", async () => {
            const { model, tabId } = await normalPage("g6");
            const dropped: string[] = [];
            const coordinator = browserReconnects();
            const drop = vi
                .spyOn(coordinator, "dropTarget")
                .mockImplementation((key: string) => void dropped.push(key));
            model.confirmPrivate("share", "Vesper", tabId);
            await model.convertMode(tabId, "private", { eraseTraces: false });
            expect(dropped).toEqual([shareTargetKey("g6", tabId)]);
            drop.mockRestore();
        });
    });

    it("goes back to normal with no question: the default session, the real pages saved again, the mode gone", async () => {
        blockOf("c11", privateBlockDef("private").meta as any);
        const model = modelFor("c11");
        await settle();
        const tabId = model.state().activeId;
        model.setState({ tabs: [{ id: tabId, url: Site, title: "Invoice 4242" }], activeId: tabId });
        model.revertToNormal();
        await settle();
        expect(converts).toEqual([{ blockId: "c11", request: { to: "normal", webContentsId: undefined } }]);
        expect(globalStore.get(model.modeAtom)).toBeNull();
        expect(globalStore.get(model.partitionAtom)).toBe("");
        expect(metaOf("c11")[BrowserModeMetaKey]).toBeUndefined();
        expect(metaOf("c11")[BrowserTabsMetaKey]).toEqual([{ id: tabId, url: Site, title: "Invoice 4242" }]);
        expect(erases).toEqual([]);
    });

    it("lists what the page can become: both modes from a normal page, normal and private from a discreet one", async () => {
        const { model } = await normalPage("c12");
        const tab = model.state().tabs[0];
        expect(model.privacyMenuItems(tab).map((item) => item.label)).toEqual(["Go discreet…", "Go private…"]);
        blockOf("c13", privateBlockDef("discreet").meta as any);
        m.sessionAnswer = { ...m.sessionAnswer, mode: "discreet", fresh: false };
        const discreet = modelFor("c13");
        await settle();
        expect(discreet.privacyMenuItems(discreet.state().tabs[0]).map((item) => item.label)).toEqual([
            "Back to normal",
            "Go private…",
        ]);
        m.sessionAnswer = { ...m.sessionAnswer, mode: "private" };
        blockOf("c14", privateBlockDef("private").meta as any);
        const priv = modelFor("c14");
        await settle();
        expect(priv.privacyMenuItems(priv.state().tabs[0]).map((item) => item.label)).toEqual(["Back to normal"]);
    });
});

describe("the browser pane of a sign-in sheet (#2904)", () => {
    const Start = "https://sign-in.example/start";
    const Next = "https://sign-in.example/oauth?step=2";

    function pane(id: string) {
        blockOf(id, { url: Start, [BrowserSignInSheetMetaKey]: "term1" });
        return modelFor(id);
    }

    it("is a pane of the shared session, not a private one: it asks main for no session of its own", async () => {
        const model = pane("s1");
        await settle();
        expect(model.isSignInSheetPane()).toBe(true);
        expect(globalStore.get(model.partitionAtom)).toBe("");
        expect(globalStore.get(model.modeAtom)).toBeNull();
        expect(m.sessionCalls).toEqual([]);
        expect(model.state().tabs.map((tab) => tab.url)).toEqual([Start]);
    });

    it("loads a page it is sent in its own tab, and adds no panel beside it", async () => {
        const model = pane("s2");
        await settle();
        const created = await model.createBeside(besideBlockDef({ url: Next }), "s2", true);
        expect(created).toBeNull();
        expect(m.created).toEqual([]);
        expect(model.state().tabs).toHaveLength(1);
        expect(model.state().tabs[0].url).toBe(Next);
    });

    it("loads a web page only: a file or a script address is dropped, and still adds no panel", async () => {
        const model = pane("s3");
        await settle();
        for (const url of ["file:///etc/passwd", "javascript:alert(1)", "data:text/html,x"]) {
            expect(await model.createBeside(besideBlockDef({ url }), "s3", true)).toBeNull();
        }
        expect(m.created).toEqual([]);
        expect(model.state().tabs[0].url).toBe(Start);
    });

    it("takes the pages a terminal queues for it as its own page, and clears the queue", async () => {
        const model = pane("s4");
        await settle();
        model.handleOpenRequests({
            "molten:browser:open:01": { url: Next, keepfocus: true },
        });
        await settle();
        expect(m.created).toEqual([]);
        expect(model.state().tabs[0].url).toBe(Next);
        expect(m.metaWrites.some((w) => w.meta["molten:browser:open:01"] === null)).toBe(true);
    });

    it("saves its pages without the query, the fragment or a title: any terminal of the workspace reads the block", async () => {
        const Callback = "https://sign-in.example/cb?code=SECRET&state=abc#access=SECRET";
        const model = pane("s5");
        await settle();
        await model.createBeside(besideBlockDef({ url: Callback }), "s5", true);
        model.setState({
            ...model.state(),
            tabs: model.state().tabs.map((tab) => ({ ...tab, title: "Authorize SECRET" })),
        });
        model.persistNow();
        await settle();
        const saves = m.metaWrites.filter((w) => w.oref === "block:s5" && w.meta[BrowserTabsMetaKey] != null);
        expect(saves.length).toBeGreaterThan(0);
        for (const save of saves) {
            expect(save.meta[BrowserTabsMetaKey]).toEqual([
                { id: model.state().activeId, url: "https://sign-in.example/cb" },
            ]);
        }
        expect(JSON.stringify(m.metaWrites)).not.toContain("SECRET");
        expect(JSON.stringify(metaOf("s5"))).not.toContain("SECRET");
        expect(model.state().tabs[0].url).toBe(Callback);
    });

    it("goes on from the whole address when it is drawn again, and from the saved one once the window forgot it", async () => {
        const Callback = "https://sign-in.example/cb?code=SECRET&state=abc";
        const first = pane("s6");
        await settle();
        await first.createBeside(besideBlockDef({ url: Callback }), "s6", true);
        first.persistNow();
        first.dispose();
        await settle();
        expect(
            modelFor("s6")
                .state()
                .tabs.map((tab) => tab.url)
        ).toEqual([Callback]);
        forgetSheetPane("s6");
        expect(
            modelFor("s6")
                .state()
                .tabs.map((tab) => tab.url)
        ).toEqual(["https://sign-in.example/cb"]);
    });

    it("remembers what it shows the moment the page changes, before its block is saved", async () => {
        const Callback = "https://sign-in.example/cb?code=SECRET";
        const first = pane("s7");
        await settle();
        await first.createBeside(besideBlockDef({ url: Callback }), "s7", true);
        first.dispose();
        expect(
            modelFor("s7")
                .state()
                .tabs.map((tab) => tab.url)
        ).toEqual([Callback]);
        forgetSheetPane("s7");
    });

    it("keeps a panel of the workspace saving its pages whole, with their titles", async () => {
        const Page = "https://docs.example/read?page=2#top";
        blockOf("n10", { url: Start });
        const model = modelFor("n10");
        await settle();
        model.setState({
            ...model.state(),
            tabs: model.state().tabs.map((tab) => ({ ...tab, url: Page, title: "Docs" })),
        });
        model.persistNow();
        await settle();
        const save = m.metaWrites.filter((w) => w.oref === "block:n10" && w.meta[BrowserTabsMetaKey] != null).pop();
        expect(save.meta[BrowserTabsMetaKey]).toEqual([{ id: model.state().activeId, url: Page, title: "Docs" }]);
        expect(
            modelFor("n10")
                .state()
                .tabs.map((tab) => tab.url)
        ).toEqual([Page]);
    });

    it("leaves a panel of the workspace as it was: its pages still open beside it", async () => {
        blockOf("n9", { url: Start });
        const model = modelFor("n9");
        await settle();
        expect(model.isSignInSheetPane()).toBe(false);
        await model.createBeside(besideBlockDef({ url: Next }), "n9", true);
        expect(m.created).toHaveLength(1);
        expect(model.state().tabs[0].url).toBe(Start);
    });
});
