// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// #2879: a ticket whose pull request was ready, its required checks green and GitHub reporting it mergeable, stayed in
// the Integration panel's "In progress" band, its agent row reading "Background agent · probably active · last change
// 9 min ago". The whole path is read here as the panel reads it: wavesrv's answer, the card context, the card's section,
// and the agent's own line.

import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { setTestMatrix } from "../agent-info/agent-features-fixture";
import type { AgentStatesData } from "../agent-state-model";
import { t } from "../i18n/i18n";
import { AgentBar, makeCardContext } from "./reviews-agent-bar";
import type { ReviewCheck, ReviewPr } from "./reviews-model";
import { cardStates, sectionsByTurn } from "./reviews-sections-model";
import { BackgroundActivityMs, branchAgents, type UpcomingAnswer } from "./reviews-upcoming-model";

setTestMatrix();

const Now = Date.UTC(2026, 11, 7, 9, 30);
const Branch = "feature/4100-billing-export";
const Required: ReviewCheck[] = [
    { name: "Build", state: "success" },
    { name: "Tests", state: "success" },
];
const NoStates: AgentStatesData = { states: {}, versions: {} };

function readyPr(over: Partial<ReviewPr> = {}): ReviewPr {
    return {
        number: 4101,
        ticket: 4100,
        title: "Billing export",
        url: "https://github.com/acme/app/pull/4101",
        branch: Branch,
        base: "develop",
        headoid: "abc",
        draft: false,
        createdat: "",
        updatedat: "",
        merge: "clean",
        ci: { state: "success", success: 2, failure: 0, pending: 0, checks: Required },
        report: { state: "present" },
        unpublished: 0,
        ...over,
    };
}

// What wavesrv answered: a Claude Code worktree on the branch whose last change was activeat.
function answer(activeat: number): UpcomingAnswer {
    return {
        dir: "/p",
        branches: [],
        agents: [{ branch: Branch, worktree: "/p/.claude/worktrees/agent-a1", kind: "background", activeat }],
        drafts: [],
        at: Now,
    };
}

function turnOf(upcoming: UpcomingAnswer, now: number, pr = readyPr()) {
    const ctx = makeCardContext("/p", t, upcoming, NoStates, now, {});
    const cards = cardStates([pr], {}, (n) => String(n), ctx);
    return { card: cards[pr.number], sections: sectionsByTurn([pr], cards, "state"), ctx };
}

describe("a ready, green, mergeable pull request whose agent changed something a few minutes ago (#2879)", () => {
    it("is listed among the pull requests ready to merge, not in progress", () => {
        const { card, sections } = turnOf(answer(Now - 3 * 60_000), Now);
        expect(card.kind).toBe("ready");
        expect(sections.map((s) => s.turn)).toEqual(["ready"]);
        expect(card.primary?.id).toBe("validate");
        expect(card.primary?.disabled).toBeUndefined();
    });

    it("still shows the agent attached to it", () => {
        const { ctx } = turnOf(answer(Now - 3 * 60_000), Now);
        const agents = branchAgents(ctx.upcoming, ctx.states, Branch, 4100, 4101);
        expect(agents.map((a) => a.kind)).toEqual(["background"]);
    });

    it("stays in progress while it is a draft: the guess is not overruled there", () => {
        const { card, sections } = turnOf(answer(Now - 3 * 60_000), Now, readyPr({ draft: true }));
        expect(card.kind).toBe("agent-working");
        expect(sections.map((s) => s.turn)).toEqual(["waiting"]);
    });
});

describe("an agent with no sign within the activity window (#2879, FR-SHELL-011)", () => {
    it("is not reported, so nothing calls it probably active", () => {
        const { ctx } = turnOf(answer(Now - BackgroundActivityMs - 60_000), Now);
        expect(branchAgents(ctx.upcoming, ctx.states, Branch, 4100, 4101)).toEqual([]);
    });

    it("an answer read within the window stops calling it active once the clock passes the window", () => {
        const upcoming = answer(Now - 9 * 60_000);
        const within = turnOf(upcoming, Now).ctx;
        const [facts] = branchAgents(within.upcoming, within.states, Branch, 4100, 4101);
        expect(renderToStaticMarkup(<AgentBar facts={facts} />)).toContain("probably active");
        const later = turnOf(upcoming, Now + 2 * 60_000).ctx;
        expect(branchAgents(later.upcoming, later.states, Branch, 4100, 4101)).toEqual([]);
    });
});
