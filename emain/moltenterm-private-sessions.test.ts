// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// A session as Electron keeps it: a partition without `persist:` is one object in memory per name, a `persist:` one is
// another. The fake holds a cookie jar so isolation is read from what a session holds, not from a name.
const Mocks = vi.hoisted(() => {
    const made = new Map<string, any>();
    const created: any[] = [];
    const sessionCreated: ((session: any) => void)[] = [];
    const makeSession = (name: string) => {
        const s: any = {
            name,
            jar: new Map<string, string>(),
            // The cookies the session holds, for the conversion's copy: each one is { name, domain, ... }.
            cookieList: [] as any[],
            cookies: {
                get: vi.fn(async (filter: { url?: string }) =>
                    filter?.url == null
                        ? [...s.cookieList]
                        : s.cookieList.filter((c: any) => new URL(filter.url).hostname === c.domain.replace(/^\./, ""))
                ),
                set: vi.fn(async (details: any) => {
                    s.cookieList.push({
                        name: details.name,
                        value: details.value,
                        domain: details.domain ?? details.url,
                    });
                }),
                remove: vi.fn(async () => {}),
            },
            clearStorageData: vi.fn(async () => s.jar.clear()),
            clearCache: vi.fn(async () => {}),
            clearAuthCache: vi.fn(async () => {}),
            clearHostResolverCache: vi.fn(async () => {}),
            closeAllConnections: vi.fn(async () => {}),
        };
        created.push(s);
        return s;
    };
    return {
        made,
        created,
        sessionCreated,
        defaultSession: makeSession("default"),
        fromPartition: (name: string) => {
            let s = made.get(name);
            if (s == null) {
                s = makeSession(name);
                made.set(name, s);
                for (const fn of sessionCreated) fn(s);
            }
            return s;
        },
        handlers: new Map<string, (...args: any[]) => any>(),
        appListeners: new Map<string, (...args: any[]) => void>(),
        blockClose: null as ((event: any) => void) | null,
        pages: new Map<number, any>(),
    };
});

vi.mock("electron", () => ({
    session: { defaultSession: Mocks.defaultSession, fromPartition: Mocks.fromPartition },
    app: {
        on: (event: string, fn: any) => {
            if (event === "session-created") Mocks.sessionCreated.push(fn);
            else Mocks.appListeners.set(event, fn);
        },
    },
}));
vi.mock("@/app/store/wps", () => ({
    waveEventSubscribeSingle: (sub: { eventType: string; handler: (event: any) => void }) => {
        if (sub.eventType === "blockclose") Mocks.blockClose = sub.handler;
        return () => {};
    },
}));
vi.mock("./moltenterm-privileged-ipc", () => ({
    handleAppIpc: (channel: string, handler: (...args: any[]) => any) => Mocks.handlers.set(channel, handler),
}));
vi.mock("./moltenterm-webcontents-id", () => ({
    liveWebContentsFromId: (id: unknown) => Mocks.pages.get(id as number) ?? null,
}));

import {
    allowsWebviewPartition,
    clearAllFamilies,
    ClearLogLine,
    familyOfBlock,
    familyOfContents,
    initMoltentermPrivateSessions,
    installMoltentermPrivateSessions,
    isPrivateContents,
    isPrivateSession,
    onBlockConverted,
    onPrivateFamilyCleared,
    PrivateConvertChannel,
    privateFamilyCount,
    privatePartitionName,
    PrivateSessionChannel,
    releaseBlock,
    sessionForBlock,
} from "./moltenterm-private-sessions";

const Event = { sender: { id: 1 } };

function ask(blockId: unknown, request: unknown): any {
    return Mocks.handlers.get(PrivateSessionChannel)(Event, blockId, request);
}

function pageOf(session: any): any {
    return { session, isDestroyed: () => false };
}

beforeAll(() => {
    installMoltentermPrivateSessions();
    initMoltentermPrivateSessions();
});

let log: ReturnType<typeof vi.spyOn>;

beforeEach(async () => {
    log = vi.spyOn(console, "log").mockImplementation(() => {});
    await clearAllFamilies();
    log.mockClear();
    Mocks.created.forEach((s) => {
        s.clearStorageData.mockClear();
        s.clearCache.mockClear();
        s.clearAuthCache.mockClear();
        s.clearHostResolverCache.mockClear();
        s.closeAllConnections.mockClear();
    });
});

describe("the partition of a private session (#2727)", () => {
    it("is unique, a uuid under the private prefix, and never one Electron keeps on disk", () => {
        const names = new Set<string>();
        for (let i = 0; i < 20; i++) {
            const name = privatePartitionName();
            expect(name).toMatch(/^moltenterm-private-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
            expect(name.startsWith("persist:")).toBe(false);
            names.add(name);
        }
        expect(names.size).toBe(20);
    });

    it("is made by main for the panel that asks, and the panel gets the same one again", () => {
        const first = sessionForBlock("b1");
        expect(first.fresh).toBe(true);
        expect(first.mode).toBe("private");
        expect(Mocks.made.has(first.partition)).toBe(true);
        const again = sessionForBlock("b1");
        expect(again).toEqual({ ...first, fresh: false });
    });

    it("gives two panels two sessions with no shared object, and none is the default session", () => {
        const a = sessionForBlock("a");
        const b = sessionForBlock("b");
        expect(a.partition).not.toBe(b.partition);
        const sessionA = Mocks.made.get(a.partition);
        const sessionB = Mocks.made.get(b.partition);
        expect(sessionA).not.toBe(sessionB);
        expect(sessionA).not.toBe(Mocks.defaultSession);
        expect(sessionB).not.toBe(Mocks.defaultSession);
    });

    it("keeps a cookie of one private panel from another, and from the normal session", () => {
        const a = Mocks.made.get(sessionForBlock("a").partition);
        const b = Mocks.made.get(sessionForBlock("b").partition);
        a.jar.set("sid", "invented-value");
        expect(a.jar.get("sid")).toBe("invented-value");
        expect(b.jar.has("sid")).toBe(false);
        expect(Mocks.defaultSession.jar.has("sid")).toBe(false);
    });

    it("lets a panel opened from a private one join its session, and a new private page start its own", () => {
        const opener = sessionForBlock("opener");
        const joined = sessionForBlock("link", "opener");
        expect(joined.partition).toBe(opener.partition);
        expect(joined.fresh).toBe(false);
        const other = sessionForBlock("other");
        expect(other.partition).not.toBe(opener.partition);
        expect(familyOfBlock("link")).toBe(familyOfBlock("opener"));
    });

    it("never joins a panel that holds no session, nor itself", () => {
        const alone = sessionForBlock("x", "nobody");
        expect(alone.fresh).toBe(true);
        const self = sessionForBlock("y", "y");
        expect(self.fresh).toBe(true);
        expect(privateFamilyCount()).toBe(2);
    });

    it("recognises the pages of a private session by their session, popups included", () => {
        const answer = sessionForBlock("a");
        const session = Mocks.made.get(answer.partition);
        expect(isPrivateSession(session)).toBe(true);
        expect(isPrivateSession(Mocks.defaultSession)).toBe(false);
        expect(isPrivateContents(pageOf(session))).toBe(true);
        expect(isPrivateContents(pageOf(Mocks.defaultSession))).toBe(false);
        expect(familyOfContents(pageOf(session))).toBe(familyOfBlock("a"));
    });
});

describe("the window's request for a session", () => {
    it("answers a valid request with a partition, and refuses anything else", () => {
        const answer = ask("block-1", { mode: "private" });
        expect(answer.partition).toMatch(/^moltenterm-private-/);
        expect(ask("", { mode: "private" })).toBeNull();
        expect(ask(42, { mode: "private" })).toBeNull();
        expect(ask("x".repeat(300), { mode: "private" })).toBeNull();
        expect(ask("block-2", { mode: "persist:evil" })).toBeNull();
        expect(ask("block-2", null)).toBeNull();
        expect(ask("block-2", "private")).toBeNull();
    });

    it("answers a discreet panel that has no copy to come from with a private session (after a restart)", () => {
        const answer = ask("block-restart", { mode: "discreet" });
        expect(answer.mode).toBe("private");
        expect(answer.fresh).toBe(true);
    });

    it("joins the opener only when the request names a block that holds a session", () => {
        const opener = ask("opener", { mode: "private" });
        const joined = ask("link", { mode: "private", join: "opener" });
        expect(joined.partition).toBe(opener.partition);
        const alone = ask("lonely", { mode: "private", join: "nobody" });
        expect(alone.partition).not.toBe(opener.partition);
    });
});

describe("the webview attach check (#2727)", () => {
    it("keeps today's rules for the default and the other partitions", () => {
        expect(allowsWebviewPartition("")).toBe(true);
        expect(allowsWebviewPartition(undefined)).toBe(true);
        expect(allowsWebviewPartition("persist:somewhere")).toBe(true);
    });

    it("accepts a private name main made, and only while its session lives", async () => {
        const { partition } = sessionForBlock("a");
        expect(allowsWebviewPartition(partition)).toBe(true);
        await releaseBlock("a");
        expect(allowsWebviewPartition(partition)).toBe(false);
    });

    it("refuses a private name main did not make, and any private session asked to be kept on disk", () => {
        const { partition } = sessionForBlock("a");
        expect(allowsWebviewPartition("moltenterm-private-x")).toBe(false);
        expect(allowsWebviewPartition(privatePartitionName())).toBe(false);
        expect(allowsWebviewPartition(`persist:${partition}`)).toBe(false);
        expect(allowsWebviewPartition("persist:moltenterm-private-x")).toBe(false);
        expect(allowsWebviewPartition(`${partition} `)).toBe(false);
    });
});

describe("clearing a private session (#2727)", () => {
    it("clears the storage, the cache, the sign-ins and the connections once, when the last panel closes", async () => {
        const { partition } = sessionForBlock("a");
        const session = Mocks.made.get(partition);
        session.jar.set("sid", "invented-value");
        await releaseBlock("a");
        expect(session.clearStorageData).toHaveBeenCalledTimes(1);
        expect(session.clearCache).toHaveBeenCalledTimes(1);
        expect(session.clearAuthCache).toHaveBeenCalledTimes(1);
        expect(session.clearHostResolverCache).toHaveBeenCalledTimes(1);
        expect(session.closeAllConnections).toHaveBeenCalledTimes(1);
        expect(session.jar.size).toBe(0);
        expect(familyOfBlock("a")).toBeNull();
        expect(privateFamilyCount()).toBe(0);
    });

    it("clears nothing while another panel of the family lives", async () => {
        const { partition } = sessionForBlock("opener");
        sessionForBlock("link", "opener");
        const session = Mocks.made.get(partition);
        await releaseBlock("opener");
        expect(session.clearStorageData).not.toHaveBeenCalled();
        expect(familyOfBlock("link")).not.toBeNull();
        await releaseBlock("link");
        expect(session.clearStorageData).toHaveBeenCalledTimes(1);
    });

    it("clears when wavesrv says the block closed, and ignores a block that holds no session", async () => {
        const { partition } = sessionForBlock("a");
        const session = Mocks.made.get(partition);
        Mocks.blockClose({ data: "not-a-private-block" });
        Mocks.blockClose({ data: 12 });
        Mocks.blockClose({});
        await Promise.resolve();
        expect(session.clearStorageData).not.toHaveBeenCalled();
        Mocks.blockClose({ data: "a" });
        await vi.waitFor(() => expect(session.clearStorageData).toHaveBeenCalledTimes(1), { timeout: 30000 });
    });

    it("clears every session at quit", async () => {
        const a = Mocks.made.get(sessionForBlock("a").partition);
        const b = Mocks.made.get(sessionForBlock("b").partition);
        Mocks.appListeners.get("before-quit")();
        await vi.waitFor(
            () => {
                expect(a.clearStorageData).toHaveBeenCalledTimes(1);
                expect(b.clearStorageData).toHaveBeenCalledTimes(1);
            },
            { timeout: 30000 }
        );
        expect(privateFamilyCount()).toBe(0);
    });

    it("tells the listeners, once, which session is gone", async () => {
        const seen: string[] = [];
        const off = onPrivateFamilyCleared((family) => seen.push(family.partition));
        const { partition } = sessionForBlock("a");
        await releaseBlock("a");
        await releaseBlock("a");
        off();
        expect(seen).toEqual([partition]);
    });

    it("keeps clearing the rest when one step fails, and says so without naming anything", async () => {
        const { partition } = sessionForBlock("a");
        const session = Mocks.made.get(partition);
        session.clearCache.mockRejectedValueOnce(new Error("https://bank.invented.example/secret?token=abc"));
        await releaseBlock("a");
        expect(session.clearAuthCache).toHaveBeenCalledTimes(1);
        expect(session.closeAllConnections).toHaveBeenCalledTimes(1);
        const lines = log.mock.calls.map((call) => call.join(" "));
        expect(lines).toContain(ClearLogLine);
        for (const line of lines) {
            expect(line).not.toMatch(/invented|secret|token|bank|https?:/);
        }
    });
});

// An open page of the calling window: a webview on a session, showing an address.
function pageOnSession(id: number, session: any, url: string, hostId = Event.sender.id): any {
    const page = {
        id,
        session,
        getType: () => "webview",
        hostWebContents: { id: hostId },
        getURL: () => url,
        isDestroyed: () => false,
    };
    Mocks.pages.set(id, page);
    return page;
}

function convert(blockId: unknown, request: unknown): Promise<any> {
    return Mocks.handlers.get(PrivateConvertChannel)(Event, blockId, request);
}

const FacturoCookie = (name: string, domain: string) => ({
    name,
    value: `invented-${name}`,
    domain,
    hostOnly: !domain.startsWith("."),
    path: "/",
    secure: true,
    httpOnly: true,
    session: true,
    sameSite: "lax",
});

describe("a page turns private, discreet or back to normal (#2727)", () => {
    it("goes private into an empty session of its own, with nothing copied", async () => {
        const normal = Mocks.defaultSession;
        normal.cookieList = [FacturoCookie("sid", "app.facturo.example")];
        const answer = await convert("b1", { to: "private" });
        expect(answer).toMatchObject({ ok: true, mode: "private" });
        expect(answer.partition).toMatch(/^moltenterm-private-/);
        const session = Mocks.made.get(answer.partition);
        expect(session.cookieList).toEqual([]);
        expect(normal.cookies.get).not.toHaveBeenCalled();
        expect(familyOfBlock("b1").mode).toBe("private");
        expect(allowsWebviewPartition(answer.partition)).toBe(true);
    });

    it("goes discreet with the site's cookies and no other site's, read from the page's own session", async () => {
        const source = Mocks.defaultSession;
        source.cookies.get.mockClear();
        source.cookieList = [
            FacturoCookie("app", "app.facturo.example"),
            FacturoCookie("site", ".facturo.example"),
            FacturoCookie("other", "autre.example"),
        ];
        pageOnSession(10, source, "https://app.facturo.example/invoices?x=1");
        const answer = await convert("b2", { to: "discreet", webContentsId: 10 });
        expect(answer).toMatchObject({ ok: true, mode: "discreet" });
        const session = Mocks.made.get(answer.partition);
        expect(session.cookies.set.mock.calls.map((c: any) => c[0].name).sort()).toEqual(["app", "site"]);
        expect(source.cookies.set).not.toHaveBeenCalled();
        expect(source.cookies.remove).not.toHaveBeenCalled();
        expect(familyOfBlock("b2").mode).toBe("discreet");
    });

    it("reads the page's address from the page, never from the request", async () => {
        const source = Mocks.defaultSession;
        source.cookieList = [FacturoCookie("app", "app.facturo.example"), FacturoCookie("planted", "planted.example")];
        pageOnSession(11, source, "https://app.facturo.example/");
        const answer = await convert("b3", { to: "discreet", webContentsId: 11, pageUrl: "https://planted.example/" });
        const session = Mocks.made.get(answer.partition);
        expect(session.cookies.set.mock.calls.map((c: any) => c[0].name)).toEqual(["app"]);
    });

    it("refuses a discreet page that comes from a page of another window, from nothing, or from a private session", async () => {
        const source = Mocks.defaultSession;
        pageOnSession(12, source, "https://app.facturo.example/", 99);
        expect(await convert("b4", { to: "discreet", webContentsId: 12 })).toEqual({ ok: false, error: "source" });
        expect(await convert("b4", { to: "discreet" })).toEqual({ ok: false, error: "source" });
        expect(await convert("b4", { to: "discreet", webContentsId: 404 })).toEqual({ ok: false, error: "source" });
        const own = sessionForBlock("b5");
        pageOnSession(13, Mocks.made.get(own.partition), "https://app.facturo.example/");
        expect(await convert("b6", { to: "discreet", webContentsId: 13 })).toEqual({ ok: false, error: "source" });
        expect(familyOfBlock("b4")).toBeNull();
        expect(familyOfBlock("b6")).toBeNull();
    });

    it("never offers the discreet mode to a page that is already private or discreet", async () => {
        sessionForBlock("b7");
        pageOnSession(14, Mocks.defaultSession, "https://app.facturo.example/");
        expect(await convert("b7", { to: "discreet", webContentsId: 14 })).toEqual({ ok: false, error: "source" });
    });

    it("leaves the page where it was when the copy fails, and clears what it began", async () => {
        const source = Mocks.defaultSession;
        source.cookies.get.mockRejectedValueOnce(new Error("https://app.facturo.example invented-app"));
        pageOnSession(15, source, "https://app.facturo.example/");
        const before = privateFamilyCount();
        expect(await convert("b8", { to: "discreet", webContentsId: 15 })).toEqual({ ok: false, error: "copy" });
        expect(familyOfBlock("b8")).toBeNull();
        expect(privateFamilyCount()).toBe(before);
        for (const call of log.mock.calls) {
            expect(call.join(" ")).not.toMatch(/invented|facturo|https?:/);
        }
    });

    it("moves a discreet page to a private one in a new session, clearing the old one when it was the last", async () => {
        const source = Mocks.defaultSession;
        source.cookieList = [FacturoCookie("app", "app.facturo.example")];
        pageOnSession(16, source, "https://app.facturo.example/");
        const discreet = await convert("b9", { to: "discreet", webContentsId: 16 });
        const discreetSession = Mocks.made.get(discreet.partition);
        const priv = await convert("b9", { to: "private" });
        expect(priv.partition).not.toBe(discreet.partition);
        expect(familyOfBlock("b9").mode).toBe("private");
        await vi.waitFor(() => expect(discreetSession.clearStorageData).toHaveBeenCalledTimes(1), { timeout: 30000 });
        expect(allowsWebviewPartition(discreet.partition)).toBe(false);
        expect(Mocks.made.get(priv.partition).cookieList).toEqual([]);
    });

    it("keeps the old session while another panel of its family holds it", async () => {
        const first = sessionForBlock("opener");
        sessionForBlock("link", "opener");
        const answer = await convert("link", { to: "private" });
        expect(answer.partition).not.toBe(first.partition);
        expect(familyOfBlock("opener").partition).toBe(first.partition);
        expect(Mocks.made.get(first.partition).clearStorageData).not.toHaveBeenCalled();
    });

    it("goes back to normal on the default partition, clearing the session it leaves", async () => {
        const { partition } = sessionForBlock("b10");
        const session = Mocks.made.get(partition);
        expect(await convert("b10", { to: "normal" })).toEqual({ ok: true, partition: "" });
        expect(familyOfBlock("b10")).toBeNull();
        expect(session.clearStorageData).toHaveBeenCalledTimes(1);
        expect(await convert("b11", { to: "normal" })).toEqual({ ok: true, partition: "" });
    });

    it("tells the listeners, before it answers, that a panel moved to another session, and not when nothing moved", async () => {
        const seen: string[] = [];
        const off = onBlockConverted((blockId) => seen.push(blockId));
        await convert("m1", { to: "private" });
        const { partition } = sessionForBlock("m2");
        expect(partition).toBeTruthy();
        await convert("m2", { to: "normal" });
        pageOnSession(20, Mocks.defaultSession, "https://app.facturo.example/", 99);
        await convert("m3", { to: "discreet", webContentsId: 20 });
        const source = Mocks.defaultSession;
        source.cookies.get.mockRejectedValueOnce(new Error("copy"));
        pageOnSession(21, source, "https://app.facturo.example/");
        await convert("m4", { to: "discreet", webContentsId: 21 });
        await convert("m5", { to: "persist:x" });
        off();
        expect(seen).toEqual(["m1", "m2"]);
    });

    it("refuses what is not a request", async () => {
        for (const bad of [null, "private", {}, { to: "persist:x" }, { to: 3 }]) {
            expect(await convert("b12", bad)).toEqual({ ok: false, error: "request" });
        }
        expect(await convert("", { to: "private" })).toEqual({ ok: false, error: "request" });
        expect(await convert(5, { to: "private" })).toEqual({ ok: false, error: "request" });
    });
});
