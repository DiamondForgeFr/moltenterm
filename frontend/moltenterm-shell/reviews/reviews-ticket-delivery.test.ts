// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// FR-REV-037 AC-5: a sub-agent on another branch of a ticket holds a pull request only when it is known to work for it:
// its task names the pull request or its branch, or the pull request is the whole delivery of its ticket (the one it has,
// and it closes it). Otherwise it is starting another part, and the ready pull request stays ready. The reported
// incident: a ticket without sub-tickets, a ready "Part of #N" pull request, and a sub-agent starting the next part on a
// branch that has no pull request yet. Whole paths, from the answer to each card; synthetic tickets, agents, branches.

import { describe, expect, it } from "vitest";
import { setTestMatrix } from "../agent-info/agent-features-fixture";
import type { ReviewPr } from "./reviews-model";
import { wholeDelivery } from "./reviews-ticket-families";
import {
    answerOf,
    cardsOf,
    contextOf,
    leadState,
    mergedPr,
    Parent,
    pr,
    sectionsOf,
    statesOf,
    subagentOn,
    ticket,
    upcomingOf,
} from "./reviews-ticket-fixture";
import type { BranchAgent } from "./reviews-upcoming-model";

setTestMatrix();

const Branch = `feature/${Parent}-part`;
const NextPart = `feature/${Parent}-part3`;

// The pull request a ready part is, closing or keeping its ticket (the value the reports read from its body).
function partPr(over: Partial<ReviewPr> = {}): ReviewPr {
    return pr(431, Parent, { ticketcloses: "no", ...over });
}

function cardOf(prs: ReviewPr[], agents: BranchAgent[], over: Parameters<typeof answerOf>[0] = {}) {
    const answer = answerOf({ prs, ...over });
    const ctx = contextOf(answer, upcomingOf(agents));
    return cardsOf(answer, ctx);
}

describe("a sub-agent starting the next part (FR-REV-037 AC-5)", () => {
    const starting = subagentOn(NextPart, `#${Parent} part 3`);

    it("holds nothing of the ready pull request that is one part of its ticket, alone or not", () => {
        const cards = cardOf([partPr()], [starting]);
        expect(cards[431].works).toBe(false);
        expect(cards[431].turn).toBe("ready");
        expect(cards[431].primary?.id).toBe("validate");
    });

    it("keeps the pull request in Ready to merge, with its Validate", () => {
        const answer = answerOf({ prs: [partPr()] });
        const { entries } = sectionsOf(answer, upcomingOf([starting]));
        expect(Object.keys(entries)).toEqual(["ready"]);
    });

    it("holds nothing of a pull request that closes its ticket when the ticket has another pull request", () => {
        const second = pr(432, Parent, { branch: `feature/${Parent}-second`, ticketcloses: "no" });
        const cards = cardOf([partPr({ ticketcloses: "yes" }), second], [starting]);
        expect(cards[431].works).toBe(false);
        expect(cards[432].works).toBe(false);
    });

    it("holds nothing of a pull request that closes its ticket when the ticket has merged one lately", () => {
        const cards = cardOf([partPr({ ticketcloses: "yes" })], [starting], { merged: [mergedPr(430, Parent)] });
        expect(cards[431].works).toBe(false);
    });

    it("holds nothing of a pull request that closes a ticket that holds sub-tickets", () => {
        const cards = cardOf([partPr({ ticketcloses: "yes" })], [starting], {
            ticketparts: [ticket(Parent, [421, 422])],
        });
        expect(cards[431].works).toBe(false);
    });

    it("holds the pull request when its task names the pull request", () => {
        const named = subagentOn(NextPart, `#${Parent} part 3, after PR #431 merges`);
        expect(cardOf([partPr()], [named])[431].works).toBe(true);
    });

    it("holds the pull request when its task names the pull request's branch, and only that branch", () => {
        const named = subagentOn(NextPart, `Finish the work on ${Branch}.`);
        expect(cardOf([partPr()], [named])[431].works).toBe(true);
        const longer = subagentOn(NextPart, `Finish the work on ${Branch}-two.`);
        expect(cardOf([partPr()], [longer])[431].works).toBe(false);
    });

    it("holds the pull request that is the whole delivery of its ticket: the #2634 retry that pushes to it", () => {
        const retry = subagentOn(`feature/${Parent}-retry`, `#${Parent} finish the work (retry)`);
        const cards = cardOf([partPr({ ticketcloses: "yes" })], [retry]);
        expect(cards[431].works).toBe(true);
        expect(cards[431].turn).not.toBe("ready");
    });

    it("keeps today's hold when it is not known whether the pull request closes its ticket", () => {
        const cards = cardOf([partPr({ ticketcloses: undefined })], [starting]);
        expect(cards[431].works).toBe(true);
    });

    it("keeps an agent on the pull request's own branch holding it, whatever the pull request closes", () => {
        const own = subagentOn(Branch, `#${Parent} the part`);
        expect(cardOf([partPr()], [own])[431].works).toBe(true);
    });

    it("applies to a sub-agent not yet on its ticket's branch: the worktree's own branch, naming only the ticket", () => {
        const unplaced = subagentOn("worktree-agent-4f2a", `#${Parent} part 3`);
        expect(cardOf([partPr()], [unplaced])[431].works).toBe(false);
        expect(cardOf([partPr({ ticketcloses: "yes" })], [unplaced])[431].works).toBe(true);
    });
});

describe("a lead whose background work is the next part (FR-REV-037 AC-5)", () => {
    const panel: BranchAgent = {
        kind: "panel",
        branch: Branch,
        worktree: `/w/${Branch.replace(/\W/g, "-")}`,
        blockid: "lead",
        firstname: "Odile",
        started: 0,
    };
    const states = statesOf(leadState({ state: "working", background: true, subagents: 1 }));

    function leadCards(prs: ReviewPr[]) {
        const answer = answerOf({ prs });
        const ctx = contextOf(answer, upcomingOf([panel, subagentOn(NextPart, `#${Parent} part 3`)]), states);
        return cardsOf(answer, ctx);
    }

    it("is busy elsewhere, and does not hold the ready pull request of another part", () => {
        expect(leadCards([partPr()])[431].works).toBe(false);
    });

    it("works on the pull request that is the whole delivery of its ticket", () => {
        expect(leadCards([partPr({ ticketcloses: "yes" })])[431].works).toBe(true);
    });
});

describe("whether a pull request is the whole delivery of its ticket", () => {
    const input = (listed: ReviewPr[], over: Partial<Parameters<typeof wholeDelivery>[0]> = {}) => ({
        listed,
        merged: [],
        parts: [],
        read: true,
        ...over,
    });

    it("is not known for a pull request the panel does not list, or one with no ticket", () => {
        const whole = wholeDelivery(input([pr(431, 0, { ticketcloses: "yes" })]));
        expect(whole(431)).toBeUndefined();
        expect(whole(999)).toBeUndefined();
    });

    it("is the closing the pull request reports, once it is the one pull request of its ticket", () => {
        expect(wholeDelivery(input([partPr({ ticketcloses: "yes" })]))(431)).toBe(true);
        expect(wholeDelivery(input([partPr({ ticketcloses: "no" })]))(431)).toBe(false);
        expect(wholeDelivery(input([partPr({ ticketcloses: undefined })]))(431)).toBeUndefined();
    });

    it("is false whatever it closes once the ticket has other pull requests or sub-tickets", () => {
        const second = pr(432, Parent, { ticketcloses: "yes" });
        expect(wholeDelivery(input([partPr({ ticketcloses: undefined }), second]))(431)).toBe(false);
        expect(wholeDelivery(input([partPr({ ticketcloses: "yes" })], { merged: [mergedPr(430, Parent)] }))(431)).toBe(
            false
        );
        expect(
            wholeDelivery(input([partPr({ ticketcloses: "yes" })], { parts: [ticket(Parent, [421, 422])] }))(431)
        ).toBe(false);
    });

    it("ignores sub-tickets GitHub did not answer about", () => {
        const unread = input([partPr({ ticketcloses: "yes" })], { parts: [ticket(Parent, [421, 422])], read: false });
        expect(wholeDelivery(unread)(431)).toBe(true);
    });
});
