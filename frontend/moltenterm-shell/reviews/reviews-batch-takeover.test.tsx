// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// #3002: the merge queue stopped on a pull request because its agent could not be started for the rebase, then an agent
// started on that branch and works on the rebase. The card showed the running agent and, at the same time, "Needs you",
// the launch error and Try again. A failed launch belongs to its attempt: the agent at work answers it.

import { beforeEach, describe, expect, it } from "vitest";
import { setTestMatrix } from "../agent-info/agent-features-fixture";
import type { AgentStateInfo, AgentStatesData } from "../agent-state-model";
import { I18nModel, t } from "../i18n/i18n";
import { makeCardContext } from "./reviews-agent-bar";
import { queueKey } from "./reviews-batch-client";
import { batchLaunchFailed, BatchItem, batchRowMark, BatchRun } from "./reviews-batch-model";
import { launchTakenOver } from "./reviews-card-model";
import type { ReviewPr } from "./reviews-model";
import { cardInputOf, cardStates, sectionsByTurn } from "./reviews-sections-model";
import type { BranchAgent, UpcomingAnswer } from "./reviews-upcoming-model";

setTestMatrix();

const Now = Date.UTC(2026, 11, 18, 9, 30);
const Branch = "fix/1435-ledger";
const Block = "rebase-block";
const Head = "c".repeat(40);

function conflicting(): ReviewPr {
    return {
        number: 1435,
        ticket: 1434,
        title: "Ledger",
        url: "https://github.com/acme/app/pull/1435",
        branch: Branch,
        base: "develop",
        headoid: Head,
        draft: false,
        createdat: "",
        updatedat: "",
        merge: "conflicts",
        ci: { state: "success", success: 1, failure: 0, pending: 0, checks: [{ name: "CI", state: "success" }] },
        report: { state: "present" },
        unpublished: 0,
    };
}

function stopped(extra: Partial<BatchItem> = {}): BatchItem {
    return {
        number: 1435,
        headref: Branch,
        headoid: Head,
        valid: Head,
        title: "Ledger",
        method: "rebase",
        source: "batch",
        state: "stopped",
        reason: "agentstart",
        detail: "the terminal showed no prompt",
        ...extra,
    };
}

function run(item: BatchItem): BatchRun {
    return { id: "r1", dir: "/p", repo: "acme/app", base: "develop", state: "done", current: -1, items: [item], ciruns: 0, startedat: 1 };
}

function info(state: AgentStateInfo["state"]): AgentStateInfo {
    return { blockid: Block, agent: "claude", firstname: "Odile", state, since: Now - 60_000, version: 1 };
}

function states(state?: AgentStateInfo["state"]): AgentStatesData {
    if (state == null) {
        return { states: {}, versions: {} };
    }
    const i = info(state);
    return { states: { [Block]: i }, versions: { [Block]: i.version } };
}

function upcoming(agents: BranchAgent[]): UpcomingAnswer {
    return { dir: "/p", branches: [], agents, drafts: [], at: Now };
}

const Panel: BranchAgent = { branch: Branch, worktree: "/p/.claude/worktrees/fix-1435", kind: "panel", blockid: Block, started: Now - 60_000 };

function cardOf(r: BatchRun, agents: BranchAgent[], data: AgentStatesData) {
    const pr = conflicting();
    const ctx = makeCardContext("/p", t, upcoming(agents), data, Now, { [queueKey("/p", "develop")]: r });
    const cards = cardStates([pr], {}, (n) => String(n), ctx);
    const card = cards[pr.number];
    // The row under the card, as reviews-view.tsx gives it.
    const mark = card.batchTakenOver ? null : batchRowMark(r, pr.number, pr);
    return { card, mark, input: cardInputOf(pr, null, ctx), turns: sectionsByTurn([pr], cards, "state").map((s) => s.turn) };
}

describe("a failed launch of the merge queue's agent (#3002)", () => {
    beforeEach(() => {
        I18nModel.getInstance().setLanguageSetting("en");
    });

    it("AC1: an agent at work on the branch since leaves the running agent only: no error, no Needs you, no Try again", () => {
        const { card, mark, turns } = cardOf(run(stopped()), [Panel], states("working"));
        expect(card.kind).toBe("agent-working");
        expect(card.batchTakenOver).toBe(true);
        expect(mark).toBeNull();
        expect(turns).not.toContain("yours");
    });

    it("AC1: an agent waiting for the developer on the branch takes it over too, and asks itself", () => {
        const { card, mark } = cardOf(run(stopped()), [Panel], states("waiting"));
        expect(card.kind).toBe("agent-waiting");
        expect(card.batchTakenOver).toBe(true);
        expect(mark).toBeNull();
    });

    it("AC1, AC3: a stop wavesrv marked superseded shows nothing, with no agent left on the branch", () => {
        const r = run(stopped({ superseded: true }));
        expect(batchLaunchFailed(r.items[0])).toBe(false);
        const { card, mark } = cardOf(r, [], states());
        expect(card.kind).toBe("conflicts");
        expect(mark).toBeNull();
    });

    it("AC2: with no agent running, the error, Needs you and Try again stay as they were", () => {
        const { card, mark, turns } = cardOf(run(stopped()), [], states());
        expect(card.batchTakenOver).toBeUndefined();
        expect(mark.label).toBe("Needs you");
        expect(mark.stop).toMatchObject({ action: "retry", sentence: "The agent could not be started for the rebase." });
        expect(turns).toContain("yours");
    });

    it("AC2: an idle panel, a guessed background agent or one that only passes through is no agent at work", () => {
        const background: BranchAgent = { branch: Branch, worktree: "/p/w", kind: "background", activeat: Now - 1_000 };
        for (const [agents, data] of [
            [[Panel], states("idle")],
            [[background], states()],
            [[{ ...Panel, visiting: true }], states("working")],
        ] as [BranchAgent[], AgentStatesData][]) {
            const { card, mark } = cardOf(run(stopped()), agents, data);
            expect(card.batchTakenOver).toBeUndefined();
            expect(mark?.label).toBe("Needs you");
        }
    });

    it("keeps every other stop: an agent at work does not answer a failing check or a refused merge", () => {
        for (const item of [stopped({ reason: "blocked" }), stopped({ reason: "mergefailed" }), stopped({ state: "failed", reason: "failing" })]) {
            expect(batchLaunchFailed(item), item.reason).toBe(false);
            const { input, mark } = cardOf(run(item), [Panel], states("working"));
            expect(input.batchTakenOver, item.reason).toBeUndefined();
            expect(mark, item.reason).not.toBeNull();
        }
    });

    it("never counts the merge queue's own agent as the one that took over", () => {
        const { input } = cardOf(run(stopped()), [], states());
        expect(launchTakenOver({ ...input, agents: [{ kind: "panel", name: "Odile", state: "working", since: Now, batch: true }] })).toBe(
            false
        );
    });
});
