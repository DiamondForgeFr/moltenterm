// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import type { PrimitiveAtom } from "jotai";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
    store: null as any,
    workspaceAtom: null as PrimitiveAtom<unknown>,
    listener: null as (sources: any[]) => void,
    unsubscribed: 0,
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
vi.mock("../workspace-sources", () => ({
    subscribeWorkspaceSources: (listener: (sources: any[]) => void) => {
        h.listener = listener;
        return () => {
            h.unsubscribed++;
        };
    },
}));
vi.mock("./reviews-client", () => ({ watchReviewsRail: vi.fn() }));

import { followedProjectDirs, followProjectReviews } from "./reviews-followed";

function workspace(oid: string, dir: string, extra: Record<string, unknown> = {}): any {
    return { oid, meta: { ...(dir ? { "molten:project": dir } : {}), ...extra } };
}

const source = (ws: any) => ({ workspace: ws, windowId: "win" });

describe("the projects MoltenTerm follows (FR-BOSS-013, AC-2)", () => {
    it("are the projects of every workspace, each once", () => {
        const dirs = followedProjectDirs([
            workspace("w1", "/src/forge"),
            workspace("w2", "/src/novel"),
            workspace("w3", "/src/forge"),
        ]);
        expect(dirs).toEqual(["/src/forge", "/src/novel"]);
    });

    it("count every project of a workspace that has several, and name the repository inside a project's folder", () => {
        const many = workspace("w1", "/src/app", {
            "molten:projectrepo": "/src/app/code",
            "molten:projects": [
                { id: "p1", type: "desktop", dir: "/src/app", branch: "" },
                { id: "p2", type: "site", dir: "/src/site", branch: "" },
            ],
        });
        expect(followedProjectDirs([many])).toEqual(["/src/app/code", "/src/site"]);
    });

    it("leave out a workspace with no project", () => {
        expect(followedProjectDirs([workspace("w1", ""), workspace("w2", "/src/novel")])).toEqual(["/src/novel"]);
        expect(followedProjectDirs([])).toEqual([]);
    });
});

describe("the watch of every followed project", () => {
    const watched: string[] = [];
    const stopped: string[] = [];
    const watch = (dir: string) => {
        watched.push(dir);
        return () => {
            stopped.push(dir);
        };
    };

    beforeEach(() => {
        watched.length = 0;
        stopped.length = 0;
        h.unsubscribed = 0;
        h.store.set(h.workspaceAtom, null);
    });

    it("starts one watch for each project of each workspace, the window's own workspace included", () => {
        h.store.set(h.workspaceAtom, workspace("w1", "/src/forge"));
        followProjectReviews(watch);
        h.listener([source(workspace("w2", "/src/novel")), source(workspace("w3", "/src/site"))]);
        expect(watched.sort()).toEqual(["/src/forge", "/src/novel", "/src/site"]);
    });

    it("starts none twice when the workspaces are read again, and follows what changes", () => {
        followProjectReviews(watch);
        h.listener([source(workspace("w1", "/src/forge")), source(workspace("w2", "/src/novel"))]);
        h.listener([source(workspace("w1", "/src/forge")), source(workspace("w2", "/src/novel"))]);
        expect(watched).toEqual(["/src/forge", "/src/novel"]);
        h.listener([source(workspace("w1", "/src/forge")), source(workspace("w3", "/src/site"))]);
        expect(watched).toEqual(["/src/forge", "/src/novel", "/src/site"]);
        expect(stopped).toEqual(["/src/novel"]);
    });

    it("keeps a project that another workspace still follows", () => {
        followProjectReviews(watch);
        h.listener([source(workspace("w1", "/src/forge")), source(workspace("w2", "/src/forge"))]);
        h.listener([source(workspace("w1", "/src/forge"))]);
        expect(stopped).toEqual([]);
    });

    it("stops every watch, and the follow of the workspaces, when it stops", () => {
        const stop = followProjectReviews(watch);
        h.listener([source(workspace("w1", "/src/forge")), source(workspace("w2", "/src/novel"))]);
        stop();
        expect(stopped.sort()).toEqual(["/src/forge", "/src/novel"]);
        expect(h.unsubscribed).toBe(1);
    });
});
