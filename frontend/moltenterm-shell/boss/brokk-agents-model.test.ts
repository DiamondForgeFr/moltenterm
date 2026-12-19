// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from "vitest";
import type { LaunchGroup } from "../agent-queue/agent-queue-groups";
import type { QueueLaunch } from "../agent-queue/agent-queue-model";
import type { AgentStateInfo } from "../agent-state-model";
import type { CardGroup, CardRow } from "./boss-card-model";
import {
    applyView,
    bucketOf,
    buildEntries,
    countText,
    headCounts,
    isSearching,
    noMatchText,
    NoView,
    shownCounts,
    toggleBucket,
    totalOf,
    visibleItems,
    type Bucket,
    type WorkspaceEntry,
} from "./brokk-agents-model";

function row(id: string, extra: Partial<CardRow> = {}): CardRow {
    return {
        id,
        blockId: `block-${id}`,
        depth: 0,
        name: id,
        kind: "agent",
        agentName: "Claude Code",
        model: "",
        ticket: 0,
        title: "",
        parent: "",
        canReconnect: false,
        workspaceId: "wsA",
        state: "idle",
        stateText: "",
        project: "",
        branch: "",
        up: "",
        host: "",
        hostState: "connected" as any,
        hostTitle: "",
        shown: true,
        canShow: true,
        blockedTitle: "",
        ...extra,
    };
}

function group(id: string, rows: CardRow[], extra: Partial<LaunchGroup<CardGroup>> = {}): LaunchGroup<CardGroup> {
    return { id, title: id, color: "", current: false, unplaced: false, rows, waiting: [], ...extra };
}

const launch = { id: "l1", state: "waiting" } as unknown as QueueLaunch;

function workspaces(...ids: string[]): Map<string, Workspace> {
    return new Map(ids.map((id) => [id, { oid: id, name: `Name ${id}`, color: "#4cc38a", meta: {} } as any]));
}

function build(groups: LaunchGroup<CardGroup>[], infos: Record<string, AgentStateInfo> = {}): WorkspaceEntry[] {
    return buildEntries({ groups, infos, workspaces: workspaces("wsA", "wsB", "wsC") });
}

describe("bucketOf", () => {
    it("tells waiting, failed, working and idle apart, and counts a finished agent as idle", () => {
        expect(bucketOf("waiting")).toBe("waiting");
        expect(bucketOf("error")).toBe("failed");
        expect(bucketOf("working")).toBe("working");
        expect(bucketOf("idle")).toBe("idle");
        expect(bucketOf("done")).toBe("idle");
        expect(bucketOf("")).toBe("idle");
    });
});

describe("the workspaces of the panel (AC121)", () => {
    it("puts the window's own first, then the active ones, then the ones at rest", () => {
        const entries = build([
            group("wsA", [row("a1", { state: "idle" })]),
            group("wsB", [row("b1", { state: "working" })]),
            group("wsC", [row("c1", { state: "idle" })], { current: true }),
        ]);
        expect(entries.map((e) => e.id)).toEqual(["wsC", "wsB", "wsA"]);
        expect(entries.map((e) => e.active)).toEqual([false, true, false]);
    });

    it("keeps the groups in the order they came within a rank, and the launches of no workspace last", () => {
        const entries = build([
            group("queue-no-workspace", [], { unplaced: true, waiting: [launch] }),
            group("wsA", [row("a1", { state: "working" })]),
            group("wsB", [row("b1", { state: "waiting" })]),
        ]);
        expect(entries.map((e) => e.id)).toEqual(["wsA", "wsB", "queue-no-workspace"]);
    });

    it("counts a workspace with a launch in line as active, whatever its agents do", () => {
        const [entry] = build([group("wsA", [row("a1", { state: "idle" })], { waiting: [launch] })]);
        expect(entry.active).toBe(true);
    });

    it("counts a workspace as active when only a sub-agent works", () => {
        const [entry] = build([group("wsA", [row("a1", { state: "idle" })])], {
            "block-a1": { work: [{ id: "w1", description: "#12 lint" }] } as AgentStateInfo,
        });
        expect(entry.active).toBe(true);
        expect(entry.counts.working).toBe(0);
        expect(entry.lineCounts.working).toBe(1);
    });

    it("takes the name and the colour from the workspace when the group has none", () => {
        const [entry] = build([group("wsA", [row("a1")], { title: "", color: "" })]);
        expect(entry.title).toBe("Name wsA");
        expect(entry.color).toBe("#4cc38a");
    });

    it("orders the agents of a workspace: waiting, failed, working, then idle", () => {
        const [entry] = build([
            group("wsA", [
                row("idle1", { state: "idle" }),
                row("work1", { state: "working" }),
                row("done1", { state: "done" }),
                row("fail1", { state: "error" }),
                row("wait1", { state: "waiting" }),
                row("work2", { state: "working" }),
            ]),
        ]);
        expect(entry.mains.map((m) => m.row.id)).toEqual(["wait1", "fail1", "work1", "work2", "idle1", "done1"]);
    });

    it("says a finished agent is done and an idle one is idle", () => {
        const [entry] = build([group("wsA", [row("a", { state: "done" }), row("b", { state: "idle" })])]);
        expect(entry.mains.map((m) => m.stateText)).toEqual(["Done", "Idle"]);
    });
});

describe("sub-agents (AC124, AC125)", () => {
    it("puts a session another handed work to under its main agent", () => {
        const [entry] = build([
            group("wsA", [
                row("lead", { state: "working", name: "Ferrand" }),
                row("child", { parent: "lead", depth: 1, state: "waiting", name: "Zoë", ticket: 7, title: "Fix it" }),
            ]),
        ]);
        expect(entry.mains).toHaveLength(1);
        const [main] = entry.mains;
        expect(main.subs).toHaveLength(1);
        expect(main.subs[0]).toMatchObject({
            kind: "session",
            who: "Zoë",
            ticket: 7,
            title: "Fix it",
            bucket: "waiting",
        });
        expect(main.subs[0].goId).toBe("child");
    });

    it("follows a chain of hand-offs up to the first listed session", () => {
        const [entry] = build([
            group("wsA", [
                row("lead"),
                row("mid", { parent: "lead", depth: 1 }),
                row("leaf", { parent: "mid", depth: 2 }),
            ]),
        ]);
        expect(entry.mains.map((m) => m.row.id)).toEqual(["lead"]);
        expect(entry.mains[0].subs.map((s) => s.goId).sort()).toEqual(["leaf", "mid"]);
    });

    it("lists a session whose parent is not shown as a main agent of its own", () => {
        const [entry] = build([group("wsA", [row("orphan", { parent: "gone", depth: 1 })])]);
        expect(entry.mains.map((m) => m.row.id)).toEqual(["orphan"]);
    });

    it("never loops on a parent that points back", () => {
        const [entry] = build([group("wsA", [row("a", { parent: "b" }), row("b", { parent: "a" })])]);
        expect(entry.mains.map((m) => m.row.id).sort()).toEqual(["a", "b"]);
    });

    it("reads the sub-agents of the agent's own turn from its state, each at work", () => {
        const [entry] = build([group("wsA", [row("lead", { state: "working" })])], {
            "block-lead": {
                work: [
                    { id: "w1", description: "#2496 tree scans" },
                    { id: "w2", description: "check the locales" },
                ],
                subagents: 3,
            } as AgentStateInfo,
        });
        const subs = entry.mains[0].subs;
        expect(subs).toHaveLength(3);
        expect(subs[0]).toMatchObject({ kind: "task", ticket: 2496, title: "tree scans", bucket: "working" });
        expect(subs[1]).toMatchObject({ ticket: 0, title: "check the locales" });
        expect(subs[2].title).toBe("A sub-agent at work");
        expect(subs.every((s) => s.goId === "lead")).toBe(true);
    });

    it("lets a failed sub-agent speak on the main line before a waiting one", () => {
        const [entry] = build([
            group("wsA", [
                row("lead", { state: "working" }),
                row("c1", { parent: "lead", state: "waiting" }),
                row("c2", { parent: "lead", state: "error" }),
                row("c3", { parent: "lead", state: "error" }),
            ]),
        ]);
        expect(entry.mains[0].subAlert).toEqual({ bucket: "failed", text: "2 sub-agents failed" });
    });

    it("says a waiting sub-agent when none failed, and nothing when all is well", () => {
        const waiting = build([group("wsA", [row("lead"), row("c1", { parent: "lead", state: "waiting" })])]);
        expect(waiting[0].mains[0].subAlert).toEqual({ bucket: "waiting", text: "1 sub-agent waiting for you" });
        const calm = build([group("wsA", [row("lead"), row("c1", { parent: "lead", state: "working" })])]);
        expect(calm[0].mains[0].subAlert).toBeNull();
    });

    it("orders the sub-agents like the agents: waiting and failed first", () => {
        const [entry] = build([
            group("wsA", [
                row("lead"),
                row("c1", { parent: "lead", state: "working" }),
                row("c2", { parent: "lead", state: "error" }),
                row("c3", { parent: "lead", state: "waiting" }),
            ]),
        ]);
        expect(entry.mains[0].subs.map((s) => s.bucket)).toEqual(["waiting", "failed", "working"]);
    });
});

describe("why an agent failed", () => {
    it("tells the agent's own message, and a generic line when it said nothing", () => {
        const [entry] = build(
            [
                group("wsA", [
                    row("a", { state: "error" }),
                    row("b", { state: "error" }),
                    row("c", { state: "working" }),
                ]),
            ],
            { "block-a": { message: "Rate limit reached" } as AgentStateInfo }
        );
        const by = Object.fromEntries(entry.mains.map((m) => [m.row.id, m.why]));
        expect(by.a).toBe("Rate limit reached");
        expect(by.b).toBe("Its last turn failed.");
        expect(by.c).toBe("");
    });
});

describe("what a workspace's head counts (AC121)", () => {
    it("counts an active workspace by what needs a look, and an inactive one by what rests", () => {
        const [active, rest] = build([
            group("wsA", [
                row("a1", { state: "waiting" }),
                row("a2", { state: "working" }),
                row("a3", { state: "working" }),
                row("a4", { state: "idle" }),
            ]),
            group("wsB", [row("b1", { state: "idle" }), row("b2", { state: "done" })]),
        ]);
        expect(headCounts(active)).toEqual([
            { bucket: "waiting", count: 1 },
            { bucket: "working", count: 2 },
        ]);
        expect(headCounts(rest)).toEqual([{ bucket: "idle", count: 2 }]);
    });

    it("counts the sub-agents of a workspace that only they keep active", () => {
        const [entry] = build([group("wsA", [row("a1", { state: "idle" })])], {
            "block-a1": { work: [{ id: "w1", description: "x" }] } as AgentStateInfo,
        });
        expect(headCounts(entry)).toEqual([{ bucket: "working", count: 1 }]);
    });

    it("counts nothing for a workspace held active by a launch alone", () => {
        const [entry] = build([group("wsA", [], { waiting: [launch] })]);
        expect(headCounts(entry)).toEqual([]);
    });
});

describe("search and filter (AC126, AC127, AC128)", () => {
    const entries = () =>
        build([
            group(
                "wsA",
                [
                    row("lead", {
                        name: "Inès",
                        state: "working",
                        ticket: 41,
                        title: "Billing export",
                        project: "billing",
                    }),
                    row("c1", { parent: "lead", state: "error", name: "Marc", ticket: 42, title: "Retry the upload" }),
                    row("other", { name: "Zoë", state: "idle", agentName: "Gemini" }),
                ],
                { title: "Billing" }
            ),
            group("wsB", [row("w1", { name: "Paul", state: "waiting", ticket: 50, title: "Docs" })], {
                title: "Website",
            }),
        ]);

    it("lists everything when nothing is searched", () => {
        const shown = applyView(entries(), NoView);
        expect(shown.searching).toBe(false);
        expect(shown.workspaces).toHaveLength(2);
        expect(shown.total).toBe(4);
        expect(shown.count).toBe(4);
    });

    it("finds a first name without the accent", () => {
        const shown = applyView(entries(), { query: "ines", filters: [] });
        expect(shown.workspaces).toHaveLength(1);
        expect(shown.workspaces[0].mains.map((m) => m.main.row.id)).toEqual(["lead"]);
        expect(shown.workspaces[0].mains[0].found).toBe(true);
    });

    it("finds a ticket by its number, with or without the hash", () => {
        expect(applyView(entries(), { query: "#50", filters: [] }).workspaces.map((w) => w.entry.id)).toEqual(["wsB"]);
        expect(applyView(entries(), { query: "50", filters: [] }).workspaces.map((w) => w.entry.id)).toEqual(["wsB"]);
    });

    it("finds an agent by its tool", () => {
        const shown = applyView(entries(), { query: "gemini", filters: [] });
        expect(shown.workspaces.flatMap((w) => w.mains.map((m) => m.main.row.id))).toEqual(["other"]);
    });

    it("keeps every agent of a workspace whose name was found", () => {
        const shown = applyView(entries(), { query: "webs", filters: [] });
        expect(shown.workspaces).toHaveLength(1);
        expect(shown.workspaces[0].nameHit).toBe(true);
        expect(shown.workspaces[0].mains).toHaveLength(1);
    });

    it("shows the main agent of a sub-agent that was found and opens it", () => {
        const shown = applyView(entries(), { query: "retry", filters: [] });
        const [only] = shown.workspaces[0].mains;
        expect(only.main.row.id).toBe("lead");
        expect(only.found).toBe(false);
        expect(only.foundBelow).toBe(true);
        expect(only.subs.map((s) => s.goId)).toEqual(["c1"]);
        expect(shown.count).toBe(1);
    });

    it("does not open an agent for sub-agents found only through the workspace's name", () => {
        const view = { query: "billing", filters: ["failed" as Bucket, "waiting" as Bucket] };
        const withFailedMain = applyView(
            build([
                group(
                    "wsA",
                    [
                        row("h", { state: "error", name: "Hugo" }),
                        row("s1", { parent: "h", state: "error", title: "x" }),
                    ],
                    { title: "Billing" }
                ),
            ]),
            view
        );
        const [hugo] = withFailedMain.workspaces[0].mains;
        expect(hugo.found).toBe(true);
        expect(hugo.foundBelow).toBe(false);
        expect(hugo.subs).toHaveLength(1);
    });

    it("opens an agent that the filter cannot show by itself for its failed sub-agent", () => {
        const shown = applyView(
            build([
                group("wsA", [row("lead", { state: "working" }), row("s1", { parent: "lead", state: "error" })], {
                    title: "Billing",
                }),
            ]),
            { query: "billing", filters: ["failed"] }
        );
        const [lead] = shown.workspaces[0].mains;
        expect(lead.found).toBe(false);
        expect(lead.foundBelow).toBe(true);
        expect(lead.subs.map((s) => s.goId)).toEqual(["s1"]);
    });

    it("filters by state, and several states are an or", () => {
        const failed = applyView(entries(), { query: "", filters: ["failed"] });
        expect(failed.count).toBe(1);
        expect(failed.workspaces[0].mains[0].foundBelow).toBe(true);
        const both = applyView(entries(), { query: "", filters: ["failed", "waiting"] });
        expect(both.count).toBe(2);
        expect(both.workspaces.map((w) => w.entry.id)).toEqual(["wsA", "wsB"]);
    });

    it("narrows a search by a filter", () => {
        const shown = applyView(entries(), { query: "billing", filters: ["idle"] });
        expect(shown.workspaces.flatMap((w) => w.mains.map((m) => m.main.row.id))).toEqual(["other"]);
    });

    it("counts the chips by state whatever the search", () => {
        const shown = applyView(entries(), { query: "zzz", filters: [] });
        expect(shown.chips).toEqual({ waiting: 1, failed: 1, working: 1, idle: 1 });
        expect(shown.count).toBe(0);
        expect(shown.first).toBe("");
    });

    it("tells where Enter goes: the first agent shown", () => {
        const shown = applyView(entries(), { query: "", filters: ["waiting"] });
        expect(shown.first).toBe("w1");
        expect(applyView(entries(), NoView).first).toBe("lead");
    });

    it("words the count: all of them, or what matches of them", () => {
        const all = applyView(entries(), NoView);
        expect(countText(all, "4 · 1 waiting")).toBe("4 · 1 waiting");
        const some = applyView(entries(), { query: "", filters: ["failed", "waiting"] });
        expect(countText(some, "4 · 1 waiting")).toBe("2 of 4");
    });
});

describe("the empty result (AC128)", () => {
    it("names the search, the filter or both", () => {
        expect(noMatchText({ query: "gemini", filters: [] })).toBe("No agent matches “gemini”.");
        expect(noMatchText({ query: "", filters: ["waiting"] })).toBe("No agent is waiting.");
        expect(noMatchText({ query: " gemini ", filters: ["waiting", "working"] })).toBe(
            "No agent matches “gemini” while working, waiting."
        );
    });

    it("knows when a search or a filter is on", () => {
        expect(isSearching(NoView)).toBe(false);
        expect(isSearching({ query: "  ", filters: [] })).toBe(false);
        expect(isSearching({ query: "a", filters: [] })).toBe(true);
        expect(isSearching({ query: "", filters: ["idle"] })).toBe(true);
    });

    it("toggles a state in and out of the filter", () => {
        const on: Bucket[] = toggleBucket([], "failed");
        expect(on).toEqual(["failed"]);
        expect(toggleBucket(on, "waiting")).toEqual(["failed", "waiting"]);
        expect(toggleBucket(on, "failed")).toEqual([]);
    });
});

describe("visibleItems: the lines the arrow keys walk (AC129)", () => {
    const entries = () =>
        build([
            group("wsA", [row("lead", { state: "working" }), row("child", { parent: "lead", state: "waiting" })]),
            group("wsB", [row("rest", { state: "idle", workspaceId: "wsB" })]),
        ]);

    it("lists a folded workspace by its head alone, an open one with its agents, and a folded agent without its subs", () => {
        const shown = applyView(entries(), NoView);
        const items = visibleItems(
            shown,
            (entry) => entry.id === "wsA",
            () => false
        );
        expect(items.map((i) => i.key)).toEqual(["ws:wsA", "a:lead", "ws:wsB"]);
        expect(items.map((i) => i.kind)).toEqual(["ws", "agent", "ws"]);
        expect(items[0]).toMatchObject({ expandable: true, expanded: true });
        expect(items[1]).toMatchObject({ expandable: true, expanded: false, parent: "ws:wsA" });
        expect(items[2]).toMatchObject({ expandable: true, expanded: false });
    });

    it("lists the sub-agents under an agent that is open", () => {
        const shown = applyView(entries(), NoView);
        const items = visibleItems(
            shown,
            (entry) => entry.id === "wsA",
            () => true
        );
        expect(items.map((i) => i.key)).toEqual(["ws:wsA", "a:lead", "s:s:child", "ws:wsB"]);
        expect(items[2]).toMatchObject({ kind: "sub", parent: "a:lead", expandable: false });
    });

    it("opens every workspace shown while a search is on, whatever was left folded", () => {
        const shown = applyView(entries(), { query: "rest", filters: [] });
        const items = visibleItems(
            shown,
            () => false,
            () => false
        );
        expect(items.map((i) => i.key)).toEqual(["ws:wsB", "a:rest"]);
        expect(items[0].expanded).toBe(true);
    });
});

describe("shownCounts: what a head counts while something is searched", () => {
    it("counts the main agents that are shown by state, those at rest last, and none at zero", () => {
        const [entry] = build([
            group("wsA", [
                row("w1", { state: "working" }),
                row("w2", { state: "working" }),
                row("a1", { state: "waiting" }),
                row("i1", { state: "done" }),
            ]),
        ]);
        const shown = applyView([entry], { query: "", filters: ["working", "idle"] });
        expect(shownCounts(shown.workspaces[0].mains)).toEqual([
            { bucket: "working", count: 2 },
            { bucket: "idle", count: 1 },
        ]);
    });
});

describe("totalOf", () => {
    it("counts every agent, the sub-agents too", () => {
        const entries = build([group("wsA", [row("a"), row("b", { parent: "a" })]), group("wsB", [row("c")])]);
        expect(totalOf(entries)).toBe(3);
    });
});
