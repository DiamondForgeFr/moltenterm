// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import type { PrimitiveAtom } from "jotai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
    store: null as any,
    workspaceAtom: null as PrimitiveAtom<unknown>,
    clientAtom: null as PrimitiveAtom<unknown>,
    workspaces: {} as Record<string, any>,
    onEvent: null as () => void,
    listCalls: 0,
    getCalls: 0,
}));

vi.mock("@/app/store/jotaiStore", async () => {
    h.store = (await import("jotai")).createStore();
    return { globalStore: h.store };
});
vi.mock("@/app/store/global", async () => {
    const { atom } = await import("jotai");
    h.workspaceAtom = atom(null) as PrimitiveAtom<unknown>;
    return { atoms: { workspace: h.workspaceAtom } };
});
vi.mock("@/app/store/client-model", async () => {
    const { atom } = await import("jotai");
    h.clientAtom = atom({ meta: {} }) as PrimitiveAtom<unknown>;
    return { ClientModel: { getInstance: () => ({ clientAtom: h.clientAtom }) } };
});
vi.mock("@/app/store/services", () => ({
    WorkspaceService: {
        ListWorkspaces: async () => {
            h.listCalls++;
            return Object.keys(h.workspaces).map((workspaceid) => ({ workspaceid }));
        },
        GetWorkspace: async (id: string) => {
            h.getCalls++;
            return h.workspaces[id] ?? null;
        },
    },
}));
vi.mock("@/app/store/wos", async () => {
    const { atom } = await import("jotai");
    return {
        getWaveObjectAtom: () => atom(null),
        makeORef: (otype: string, oid: string) => `${otype}:${oid}`,
    };
});
vi.mock("@/app/store/wps", () => ({
    waveEventSubscribeSingle: (sub: { handler: () => void }) => {
        h.onEvent = sub.handler;
        return () => {};
    },
}));

import { resetWorkspaceSourcesForTest, subscribeWorkspaceSources } from "../workspace-sources";
import { ContextScope } from "./context-scope";

function workspace(oid: string, context: string, dir = "", meta: Record<string, unknown> = {}): any {
    return {
        oid,
        meta: { ...(context ? { "molten:context": context } : {}), ...(dir ? { "molten:project": dir } : {}), ...meta },
    };
}

// Waits for what the store reads asynchronously: it polls, with a deadline that only bounds a failing run.
const until = (check: () => void) => vi.waitFor(check, { timeout: 30000, interval: 5 });

const otherOf = (workspaceid: string) => h.store.get(ContextScope.getInstance().otherContextAtom)({ workspaceid });
const otherDir = (dir: string) => h.store.get(ContextScope.getInstance().otherContextAtom)({ dir });

// FR-BOSS-013 (#2927): in a window Brokk reads every context; the window's context orders his rows.
describe("Brokk's context in a window", () => {
    beforeEach(() => {
        ContextScope.resetInstance();
        resetWorkspaceSourcesForTest();
        h.listCalls = 0;
        h.getCalls = 0;
        h.workspaces = { w1: workspace("w1", ""), w2: workspace("w2", "two") };
        h.store.set(h.clientAtom, { meta: { "molten:contexts": [{ id: "one" }, { id: "two", name: "Two" }] } });
        h.store.set(h.workspaceAtom, h.workspaces.w1);
        vi.spyOn(console, "log").mockImplementation(() => {});
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it("tells no row apart until the window has read where the workspaces are", () => {
        ContextScope.getInstance();
        expect(otherOf("w2")).toBe(false);
    });

    it("tells the rows of the context of the workspace on screen from the others, and follows a switch of context", async () => {
        const scope = ContextScope.getInstance();
        scope.start();
        await until(() => expect(otherOf("w2")).toBe(true));
        expect(otherOf("w1")).toBe(false);
        h.store.set(h.workspaceAtom, h.workspaces.w2);
        expect(otherOf("w1")).toBe(true);
        expect(otherOf("w2")).toBe(false);
    });

    it("reads the workspaces again when one changes, so a workspace moved to another context follows", async () => {
        const scope = ContextScope.getInstance();
        scope.start();
        await until(() => expect(otherOf("w2")).toBe(true));
        h.workspaces.w2 = workspace("w2", "");
        h.onEvent();
        await until(() => expect(otherOf("w2")).toBe(false));
    });

    it("places a pull request by any project of any workspace, and by the repository inside a project's folder", async () => {
        h.workspaces = {
            w1: workspace("w1", "", "/src/forge"),
            w2: workspace("w2", "two", "/src/novel", {
                "molten:projectrepo": "/src/novel/app",
                "molten:projects": [
                    { id: "p1", type: "desktop", dir: "/src/novel", branch: "" },
                    { id: "p2", type: "site", dir: "/src/site", branch: "" },
                ],
            }),
        };
        h.store.set(h.workspaceAtom, h.workspaces.w1);
        ContextScope.getInstance().start();
        await until(() => expect(otherDir("/src/novel")).toBe(true));
        expect(otherDir("/src/novel/app")).toBe(true);
        expect(otherDir("/src/site")).toBe(true);
        expect(otherDir("/src/forge")).toBe(false);
    });

    // The sidebar of the page reads the same workspaces: Brokk's context follows that read instead of making its own.
    it("shares one read of the workspaces with the sidebar, at the start and at each change", async () => {
        const seen: number[] = [];
        subscribeWorkspaceSources((sources) => seen.push(sources.length));
        const scope = ContextScope.getInstance();
        scope.start();
        await until(() => expect(otherOf("w2")).toBe(true));
        expect(h.listCalls).toBe(1);
        expect(h.getCalls).toBe(2);

        h.workspaces.w2 = workspace("w2", "");
        h.onEvent();
        await until(() => expect(otherOf("w2")).toBe(false));
        expect(seen.length).toBe(2);
        expect(h.listCalls).toBe(2);
        expect(h.getCalls).toBe(4);
    });

    it("starts once", async () => {
        const scope = ContextScope.getInstance();
        scope.start();
        const handler = h.onEvent;
        scope.start();
        expect(h.onEvent).toBe(handler);
    });
});
