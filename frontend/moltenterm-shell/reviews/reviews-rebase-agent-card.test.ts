// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// #2890: a conflicting pull request whose rebase was handed to an agent agrees with the agent line it shows. The agent
// rebases in the branch's worktree, whose HEAD a rebase detaches, so wavesrv places it on no branch while it works; the
// card still reads it from the task it was handed, as its agent line does.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { AgentStateInfo, AgentStatesData } from "../agent-state-model";
import { I18nModel } from "../i18n/i18n";
import { wordPhrase } from "../i18n/phrase";
import { cardState, type CardState } from "./reviews-card-model";
import type { RebaseAsk, ReviewPr } from "./reviews-model";
import { cardInputOf, type CardContext } from "./reviews-sections-model";
import { StuckGraceMs } from "./reviews-task-model";
import type { UpcomingAnswer } from "./reviews-upcoming-model";

const Branch = "fix/2890-rebase";
const Asked = Date.UTC(2026, 11, 8, 15, 10);

function conflicted(): ReviewPr {
    return {
        number: 2890,
        title: "Rebase agent card",
        url: "https://github.com/acme/app/pull/2890",
        branch: Branch,
        base: "develop",
        headoid: "abc1234",
        createdat: "",
        updatedat: "",
        merge: "conflicts",
        ci: { state: "success", success: 1, failure: 0, pending: 0, checks: [{ name: "Build", state: "success" }] },
        report: { state: "present" },
        unpublished: 0,
    };
}

// The ask "Hand the rebase over" records (ReviewsModel.noteTask): its agent's name and terminal.
const Ask: RebaseAsk = { kind: "rebase", name: "Pierre", blockId: "pierre", head: "abc1234", at: Asked };

function pierre(state: AgentStateInfo["state"], since: number): AgentStatesData {
    return {
        states: {
            pierre: {
                blockid: "pierre",
                version: 1,
                agent: "claude",
                firstname: "Pierre",
                state,
                since,
                model: "claude-opus-5-5",
                effort: "medium",
            },
        },
        versions: { pierre: 1 },
    };
}

// wavesrv's answer: the rebase detached the worktree's HEAD, so it places Pierre's terminal on no branch (placed: none),
// on the PR's branch (here), or on another branch (elsewhere).
function upcoming(placed: "none" | "here" | "elsewhere"): UpcomingAnswer {
    const branch = placed === "here" ? Branch : "feature/2901-other";
    return {
        dir: "/p",
        branches: [],
        at: Asked,
        agents:
            placed === "none"
                ? []
                : [{ branch, worktree: "/w/x", kind: "panel", blockid: "pierre", agent: "claude", started: Asked }],
    };
}

function card(states: AgentStatesData, now: number, ask: RebaseAsk = Ask, placed: "none" | "here" = "none"): CardState {
    const ctx: CardContext = { upcoming: upcoming(placed), states, now, boardText: (s) => s };
    return cardState(cardInputOf(conflicted(), ask, ctx));
}

function actionIds(s: CardState): string[] {
    return [s.primary?.id, ...s.menu.map((a) => a.id)].filter((id) => id != null);
}

describe("a conflicting pull request whose rebase an agent works on (#2890)", () => {
    it("is in progress while the agent works, rebasing onto its base, with no second rebase to hand over", () => {
        const s = card(pierre("working", Asked + 5_000), Asked + 5 * 60_000);
        expect(s.kind).toBe("agent-working");
        expect(s.turn).toBe("waiting");
        expect(wordPhrase(s.sentence)).toBe("Pierre is rebasing onto develop");
        expect(wordPhrase(s.why)).toBe("");
        expect(s.primary.id).toBe("follow");
        expect(s.primary.blockId).toBe("pierre");
        expect(s.molten).toBe(false);
        expect(actionIds(s)).not.toContain("rebase");
        expect(actionIds(s)).toContain("stop");
        expect(s.status.running).toBe(true);
        expect(wordPhrase(s.status.line)).toMatch(/^Pierre is working on it/);
        expect(s.facts.map((f) => wordPhrase(f.text))).not.toContain("conflicts with develop");
    });

    it("is in progress as soon as it was started, before the agent's first move", () => {
        const s = card(pierre("idle", Asked - 1_000), Asked + 30_000);
        expect(s.kind).toBe("agent-working");
        expect(wordPhrase(s.sentence)).toBe("Pierre is rebasing onto develop");
        expect(actionIds(s)).not.toContain("rebase");
        expect(wordPhrase(s.status.line)).not.toMatch(/Nothing runs/);
        expect(wordPhrase(s.why)).not.toMatch(/nobody/i);
    });

    it("reads the same when wavesrv places the agent on the pull request's branch", () => {
        const working = card(pierre("working", Asked + 5_000), Asked + 5 * 60_000, Ask, "here");
        expect([working.kind, wordPhrase(working.sentence)]).toEqual([
            "agent-working",
            "Pierre is rebasing onto develop",
        ]);
        const started = card(pierre("idle", Asked - 1_000), Asked + 30_000, Ask, "here");
        expect(started.kind).toBe("agent-working");
        expect(actionIds(started)).not.toContain("rebase");
    });

    it("goes back to the developer, interrupted, once the agent stopped without pushing a resolution", () => {
        const s = card(pierre("idle", Asked + 3 * 60_000), Asked + 4 * 60_000);
        expect(s.kind).toBe("interrupted");
        expect(s.turn).toBe("yours");
        expect(wordPhrase(s.why)).toBe("Pierre stopped before finishing the rebase");
        expect(s.primary.id).toBe("relaunch");
        expect(s.molten).toBe(true);
        expect(s.status.running).toBe(false);
        // An agent just started that never moved reads stopped once its grace is over.
        expect(card(pierre("idle", Asked - 1_000), Asked + StuckGraceMs).kind).toBe("interrupted");
    });

    it("keeps today's card with no agent on it: nobody on it, Hand the rebase over", () => {
        const ctx: CardContext = {
            upcoming: upcoming("none"),
            states: { states: {}, versions: {} },
            now: Asked,
            boardText: (x) => x,
        };
        const s = cardState(cardInputOf(conflicted(), null, ctx));
        expect(s.kind).toBe("conflicts");
        expect(s.turn).toBe("yours");
        expect(wordPhrase(s.why)).toBe("nobody on it");
        expect(s.primary.id).toBe("rebase");
        expect(s.molten).toBe(true);
        expect(wordPhrase(s.status.line)).toMatch(/^Nothing runs/);
    });

    it("an agent placed on another branch is no runner once its grace is over", () => {
        const ctx: CardContext = {
            upcoming: upcoming("elsewhere"),
            states: pierre("working", Asked + 5_000),
            now: Asked + 5 * 60_000,
            boardText: (x) => x,
        };
        expect(cardState(cardInputOf(conflicted(), Ask, ctx)).kind).toBe("interrupted");
    });
});

describe("in French (#2890)", () => {
    beforeAll(() => I18nModel.getInstance().setLanguageSetting("fr"));
    afterAll(() => I18nModel.getInstance().setLanguageSetting("en"));

    it("says the agent rebases it, and never that nobody is on it or that nothing runs", () => {
        const s = card(pierre("working", Asked + 5_000), Asked + 5 * 60_000);
        expect(wordPhrase(s.sentence)).toBe("Pierre rebase sur develop");
        expect(wordPhrase(s.status.line)).not.toMatch(/Rien ne tourne|personne dessus/);
        expect(actionIds(s)).not.toContain("rebase");
    });
});
