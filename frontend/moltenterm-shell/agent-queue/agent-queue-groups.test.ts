// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Where Brokk's Agents panel puts the launches in line (FR-MC-056, AC2): under the agents of the workspace that carries
// their project, in a group of their own when no workspace does. Synthetic workspaces and launches only.

import { describe, expect, it } from "vitest";
import {
    groupWaiting,
    launchesByGroup,
    NoWorkspaceGroupId,
    totalWaiting,
    withLaunches,
    workspaceOfProject,
} from "./agent-queue-groups";
import type { QueueLaunch } from "./agent-queue-model";

function workspace(oid: string, name: string, project: string): Workspace {
    return { oid, name, color: "#ff7c0d", meta: project ? { "molten:project": project } : {} } as unknown as Workspace;
}

function launch(id: string, dir: string): QueueLaunch {
    return { id, dir, ticket: 1, provider: "claude", branch: "b", priority: "normal", state: "waiting" };
}

type Group = {
    id: string;
    title: string;
    color: string;
    current: boolean;
    unplaced: boolean;
    rows: unknown[];
};

function group(id: string, over: Partial<Group> = {}): Group {
    return { id, title: id, color: "#fff", current: false, unplaced: false, rows: [{}], ...over };
}

const Workspaces = new Map<string, Workspace>([
    ["wsA", workspace("wsA", "Alpha", "/p/orbit")],
    ["wsB", workspace("wsB", "Beta", "/p/forge/")],
    ["wsC", workspace("wsC", "Gamma", "")],
]);

describe("the workspace that carries a launch's project", () => {
    it("is the first whose project is the launch's, a trailing slash and all", () => {
        expect(workspaceOfProject(Workspaces, "/p/orbit")).toBe("wsA");
        expect(workspaceOfProject(Workspaces, "/p/forge")).toBe("wsB");
    });

    it("is none for a project that no workspace carries", () => {
        expect(workspaceOfProject(Workspaces, "/p/none")).toBe("");
        expect(workspaceOfProject(Workspaces, "")).toBe("");
    });
});

describe("the launches by group", () => {
    it("puts a launch under its workspace, and a launch with no workspace in the group that says how to link one", () => {
        const by = launchesByGroup(
            [launch("a", "/p/orbit"), launch("b", "/p/none"), launch("c", "/p/orbit")],
            Workspaces
        );
        expect(by.get("wsA")?.map((l) => l.id)).toEqual(["a", "c"]);
        expect(by.get(NoWorkspaceGroupId)?.map((l) => l.id)).toEqual(["b"]);
    });
});

describe("the panel's groups with their launches", () => {
    const by = launchesByGroup(
        [launch("a", "/p/orbit"), launch("b", "/p/forge"), launch("c", "/p/none"), launch("d", "/p/forge")],
        Workspaces
    );

    it("keeps the agents of a group and adds the launches of its workspace after them", () => {
        const groups = withLaunches([group("wsA", { current: true }), group("wsB")], by, Workspaces, "wsA");
        expect(groups.map((g) => [g.id, g.rows.length, g.waiting.map((l) => l.id)])).toEqual([
            ["wsA", 1, ["a"]],
            ["wsB", 1, ["b", "d"]],
            [NoWorkspaceGroupId, 0, ["c"]],
        ]);
    });

    it("makes a group for a workspace that has launches and no agent", () => {
        const groups = withLaunches([group("wsA", { current: true })], by, Workspaces, "wsA");
        const made = groups.find((g) => g.id === "wsB");
        expect(made?.title).toBe("Beta");
        expect(made?.rows).toEqual([]);
        expect(made?.waiting.map((l) => l.id)).toEqual(["b", "d"]);
    });

    it("puts the current workspace first and the launches of no workspace last", () => {
        const groups = withLaunches([group("wsA"), group("wsB", { current: true })], by, Workspaces, "wsB");
        expect(groups.map((g) => g.id)).toEqual(["wsB", "wsA", NoWorkspaceGroupId]);
    });

    it("makes the group of a workspace the current one when it is the window's own", () => {
        const groups = withLaunches([], by, Workspaces, "wsB");
        expect(groups.map((g) => [g.id, g.current])).toEqual([
            ["wsB", true],
            ["wsA", false],
            [NoWorkspaceGroupId, false],
        ]);
    });

    it("names the group of the launches with no workspace, and marks it as unplaced", () => {
        const groups = withLaunches([], by, Workspaces, "wsA");
        const none = groups.find((g) => g.id === NoWorkspaceGroupId);
        expect(none?.title).toBe("Not in a workspace");
        expect(none?.unplaced).toBe(true);
        expect(none?.current).toBe(false);
    });

    it("draws no group for a workspace that has neither agents nor launches", () => {
        const groups = withLaunches([group("wsA")], new Map(), Workspaces, "wsA");
        expect(groups.map((g) => g.id)).toEqual(["wsA"]);
        expect(groups[0].waiting).toEqual([]);
    });
});

describe("the counts", () => {
    it("counts the launches of a group and of all the groups", () => {
        const groups = [
            { waiting: [launch("a", "/p"), launch("b", "/p")] },
            { waiting: [] as QueueLaunch[] },
            {} as { waiting?: QueueLaunch[] },
        ];
        expect(groupWaiting(groups[0])).toBe(2);
        expect(groupWaiting(groups[2])).toBe(0);
        expect(totalWaiting(groups)).toBe(2);
    });
});
