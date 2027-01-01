// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Which sub-agents count as at work, which wait for the developer and which failed (#3211). The companion's Agents block and the
// message field's element read the same records with this one rule, so the figures below are checked against the block's rows.

import { describe, expect, it } from "vitest";
import type { AgentStateInfo } from "../agent-state-model";
import type { CompanionSubagent, CompanionView } from "./companion-model";
import { agentsView } from "./companion-recap-model";
import {
    allFailuresSeen,
    asksDeveloper,
    atWorkCounts,
    isAtWork,
    readFailuresSeen,
    unseenFailures,
} from "./subagents-at-work";

const now = Date.UTC(2026, 11, 30, 12, 0, 0);
const Min = 60_000;

const lead = (extra: Partial<AgentStateInfo> = {}): AgentStateInfo => ({
    blockid: "b1",
    version: 1,
    agent: "claude",
    agentname: "Claude Code",
    firstname: "Jules",
    state: "working",
    ...extra,
});

const sub = (id: string, extra: Partial<CompanionSubagent> = {}): CompanionSubagent => ({
    id,
    agentid: `a-${id}`,
    description: `#21 ${id}`,
    background: true,
    state: "running",
    started: now - 5 * Min,
    ...extra,
});

const countsOf = (subs: CompanionSubagent[], agent = lead(), ended = false, seen = {}) =>
    atWorkCounts(subs, ended, agent, seen);

const blockRows = (subs: CompanionSubagent[], agent = lead(), ended = false) =>
    agentsView(
        { blockid: "b1", version: 1, status: "live", agent: "claude", ended, subagents: subs } as CompanionView,
        agent,
        now
    ).rows.filter((row) => !row.main);

describe("the sub-agents at work", () => {
    const mixed = [
        sub("build"),
        sub("mockup", { kind: "sf-plan", description: "#22 Mockup of the cart" }),
        sub("study", { kind: "Explore", description: "Study of three engines" }),
        sub("tests", { waiting: true }),
        sub("front", { background: undefined }),
        sub("quiet", { state: "quiet" }),
        sub("over", { state: "done", ended: now - Min }),
        sub("cut", { state: "stopped", ended: now - Min }),
        sub("broken", { state: "failed", ended: now - Min }),
    ];

    it("are every one that runs, whatever it works on: a mockup, a study, or its own tests", () => {
        expect(countsOf(mixed).working).toBe(5);
    });

    it("are the same number as the rows of the companion's block, whatever the lead does", () => {
        for (const state of ["working", "waiting", "done", "idle", "error"] as const) {
            for (const ended of [false, true]) {
                for (const asking of [undefined, ["a-quiet"], ["a-build", "a-front"]]) {
                    const agent = lead({ state, asking });
                    const counts = countsOf(mixed, agent, ended);
                    const rows = blockRows(mixed, agent, ended);
                    expect(counts.working, `${state} ${ended} ${asking}`).toBe(rows.length);
                    expect(counts.asking, `${state} ${ended} ${asking}`).toBe(
                        rows.filter((row) => row.state === "waiting").length
                    );
                }
            }
        }
    });

    it("leave with a lead whose turn is over when they run in it, and with a session that ended", () => {
        const front = sub("front", { background: undefined });
        expect(isAtWork(front, false, lead())).toBe(true);
        expect(isAtWork(front, false, lead({ state: "done" }))).toBe(false);
        expect(isAtWork(front, false, undefined)).toBe(false);
        expect(isAtWork(sub("back"), false, lead({ state: "done" }))).toBe(true);
        expect(isAtWork(sub("back"), true, lead())).toBe(false);
    });

    it("are none of a list that is not there", () => {
        expect(countsOf(undefined)).toEqual({ working: 0, asking: 0, failed: 0 });
    });
});

describe("the ones that wait for the developer", () => {
    it("are those the agent's state names by their own id", () => {
        const subs = [sub("one"), sub("two"), sub("three")];
        expect(countsOf(subs, lead({ asking: ["a-two"] })).asking).toBe(1);
        expect(countsOf(subs, lead({ asking: ["a-two", "a-three"] })).asking).toBe(2);
        expect(countsOf(subs, lead({ asking: [] })).asking).toBe(0);
        expect(countsOf(subs, lead()).asking).toBe(0);
    });

    it("count as at work though their files say they are quiet, or their lead's turn is over", () => {
        const quiet = sub("one", { state: "quiet", background: undefined });
        const agent = lead({ state: "done", asking: ["a-one"] });
        expect(countsOf([quiet], agent)).toMatchObject({ working: 1, asking: 1 });
    });

    it("are not one that ended, one with no id, nor one of an agent that exited", () => {
        const agent = lead({ asking: ["a-one", undefined] });
        expect(asksDeveloper(sub("one", { state: "done" }), false, agent)).toBe(false);
        expect(asksDeveloper(sub("one", { agentid: undefined }), false, agent)).toBe(false);
        expect(asksDeveloper(sub("one"), true, agent)).toBe(false);
        expect(asksDeveloper(sub("one"), false, agent)).toBe(true);
    });
});

describe("the ones that failed", () => {
    const failed = sub("one", { state: "failed", ended: now - 2 * Min });

    it("count until the developer saw them, a stopped one never", () => {
        expect(countsOf([failed, sub("two", { state: "stopped", ended: now })]).failed).toBe(1);
        expect(countsOf([failed], lead(), false, allFailuresSeen([failed])).failed).toBe(0);
    });

    it("count in a session that ended: the developer may not have seen them", () => {
        expect(countsOf([failed], lead({ state: "idle" }), true)).toEqual({ working: 0, asking: 0, failed: 1 });
    });

    it("count again when one that was seen ran and failed again, and when another fails", () => {
        const seen = allFailuresSeen([failed]);
        expect(unseenFailures([{ ...failed, ended: now }], seen)).toHaveLength(1);
        expect(unseenFailures([failed, sub("two", { state: "failed", ended: now })], seen).map((s) => s.id)).toEqual([
            "two",
        ]);
    });

    it("are kept as seen without growing past the failures there are", () => {
        expect(allFailuresSeen([failed, sub("two"), sub("three", { state: "failed", started: 7 })])).toEqual({
            one: now - 2 * Min,
            three: 7,
        });
    });

    it("are read from what was kept, whatever it holds", () => {
        expect(readFailuresSeen({ one: 5, two: "x", three: null })).toEqual({ one: 5 });
        for (const kept of [null, undefined, "x", 5, ["one"]]) {
            expect(readFailuresSeen(kept)).toEqual({});
        }
    });
});
