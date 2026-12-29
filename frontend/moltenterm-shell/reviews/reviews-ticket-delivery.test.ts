// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// FR-REV-037 AC-5: a sub-agent on another branch of a ticket holds a pull request when it is known to work for it: its
// task names the pull request or its branch, or the pull request is the whole delivery of its ticket (the one it has, and
// it closes it), or git says its branch carries the pull request's commits (a retry, or work built on it: a pull request
// with corrections coming is not ready to merge). It holds nothing only when the pull request is one part of its ticket
// and git says the branch carries none of its commits: the next part, started from the trunk. What git could not say
// keeps the hold. The reported incident: a ticket without sub-tickets, a ready "Part of #N" pull request, and a sub-agent
// starting the next part on a branch that has no pull request yet. Whole paths, from the answer to each card; synthetic
// tickets, agents, branches.

import { describe, expect, it } from "vitest";
import { setTestMatrix } from "../agent-info/agent-features-fixture";
import type { ReviewPr } from "./reviews-model";
import { wholeDelivery } from "./reviews-ticket-families";
import {
    answerOf,
    cardsOf,
    carry,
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
import type { BranchAgent, UpcomingCarry } from "./reviews-upcoming-model";

setTestMatrix();

const Branch = `feature/${Parent}-part`;
const NextPart = `feature/${Parent}-part3`;
const RetryBranch = `feature/${Parent}-retry`;

// The pull request a ready part is, closing or keeping its ticket (the value the reports read from its body).
function partPr(over: Partial<ReviewPr> = {}): ReviewPr {
    return pr(431, Parent, { ticketcloses: "no", ...over });
}

function cardOf(
    prs: ReviewPr[],
    agents: BranchAgent[],
    over: Parameters<typeof answerOf>[0] = {},
    carries?: UpcomingCarry[]
) {
    const answer = answerOf({ prs, ...over });
    const ctx = contextOf(answer, upcomingOf(agents, [], carries));
    return cardsOf(answer, ctx);
}

describe("a sub-agent starting the next part, from the trunk (FR-REV-037 AC-5)", () => {
    const starting = subagentOn(NextPart, `#${Parent} part 3`);
    const fromTrunk = [carry(NextPart, false)];

    it("holds nothing of the ready pull request that is one part of its ticket, alone or not", () => {
        const cards = cardOf([partPr()], [starting], {}, fromTrunk);
        expect(cards[431].works).toBe(false);
        expect(cards[431].turn).toBe("ready");
        expect(cards[431].primary?.id).toBe("validate");
    });

    it("keeps the pull request in Ready to merge, with its Validate", () => {
        const answer = answerOf({ prs: [partPr()] });
        const { entries } = sectionsOf(answer, upcomingOf([starting], [], fromTrunk));
        expect(Object.keys(entries)).toEqual(["ready"]);
    });

    it("holds nothing of a pull request that closes its ticket when the ticket has another pull request", () => {
        const second = pr(432, Parent, { branch: `feature/${Parent}-second`, ticketcloses: "no" });
        const cards = cardOf([partPr({ ticketcloses: "yes" }), second], [starting], {}, [
            carry(NextPart, false),
            carry(NextPart, false, { pr: 432, head: "head432" }),
        ]);
        expect(cards[431].works).toBe(false);
        expect(cards[432].works).toBe(false);
    });

    it("holds nothing of a pull request that closes its ticket when the ticket has merged one lately", () => {
        const cards = cardOf(
            [partPr({ ticketcloses: "yes" })],
            [starting],
            { merged: [mergedPr(430, Parent)] },
            fromTrunk
        );
        expect(cards[431].works).toBe(false);
    });

    it("holds nothing of a pull request that closes a ticket that holds sub-tickets", () => {
        const cards = cardOf(
            [partPr({ ticketcloses: "yes" })],
            [starting],
            { ticketparts: [ticket(Parent, [421, 422])] },
            fromTrunk
        );
        expect(cards[431].works).toBe(false);
    });

    it("applies to a sub-agent not yet on its ticket's branch: the worktree's own branch, naming only the ticket", () => {
        const unplaced = subagentOn("worktree-agent-4f2a", `#${Parent} part 3`);
        const fact = [carry("worktree-agent-4f2a", false)];
        expect(cardOf([partPr()], [unplaced], {}, fact)[431].works).toBe(false);
        expect(cardOf([partPr({ ticketcloses: "yes" })], [unplaced], {}, fact)[431].works).toBe(true);
    });
});

describe("a sub-agent that may retry the pull request, whatever the ticket's shape (FR-REV-037 AC-5)", () => {
    const retry = subagentOn(RetryBranch, `#${Parent} fix the review (retry)`);
    const carried = [carry(RetryBranch, true)];

    function heldNotReady(cards: ReturnType<typeof cardOf>) {
        expect(cards[431].works).toBe(true);
        expect(cards[431].turn).not.toBe("ready");
        expect(cards[431].primary?.id).not.toBe("validate");
    }

    it('holds a lone pull request that keeps its ticket ("Part of #N"), the retry naming only the ticket', () => {
        heldNotReady(cardOf([partPr()], [retry], {}, carried));
    });

    it("holds the pull request of a ticket whose first part merged lately", () => {
        heldNotReady(cardOf([partPr({ ticketcloses: "yes" })], [retry], { merged: [mergedPr(430, Parent)] }, carried));
        heldNotReady(cardOf([partPr()], [retry], { merged: [mergedPr(430, Parent)] }, carried));
    });

    it("holds the pull request of a ticket that holds sub-tickets", () => {
        const parts = { ticketparts: [ticket(Parent, [421, 422])] };
        heldNotReady(cardOf([partPr({ ticketcloses: "yes" })], [retry], parts, carried));
        heldNotReady(cardOf([partPr()], [retry], parts, carried));
    });

    it("holds the pull request of a ticket that has another pull request", () => {
        const second = pr(432, Parent, { branch: `feature/${Parent}-second`, ticketcloses: "no" });
        const cards = cardOf([partPr(), second], [retry], {}, carried);
        heldNotReady(cards);
        expect(cards[432].works).toBe(true);
    });

    it("keeps it out of Ready to merge, where Validate is", () => {
        const answer = answerOf({ prs: [partPr()] });
        const { entries } = sectionsOf(answer, upcomingOf([retry], [], carried));
        expect(Object.keys(entries)).not.toContain("ready");
    });

    it("holds it when the sub-agent builds on the pull request's work as well, a task naming nothing of it", () => {
        const building = subagentOn(NextPart, `#${Parent} part 3, on top of part 2`);
        heldNotReady(cardOf([partPr()], [building], {}, [carry(NextPart, true)]));
    });

    it("holds it for each pull request the branch carries, and releases the one it does not", () => {
        const second = pr(432, Parent, { branch: `feature/${Parent}-second`, ticketcloses: "no" });
        const cards = cardOf([partPr(), second], [retry], {}, [
            carry(RetryBranch, true),
            carry(RetryBranch, false, { pr: 432, head: "head432" }),
        ]);
        expect(cards[431].works).toBe(true);
        expect(cards[432].works).toBe(false);
    });

    it("holds nothing of a pull request the fact was read for another head of", () => {
        const stale = [carry(RetryBranch, false, { head: "an-older-head" })];
        expect(cardOf([partPr()], [retry], {}, stale)[431].works).toBe(true);
    });
});

describe("what git could not say keeps the hold (FR-REV-037 AC-5)", () => {
    const starting = subagentOn(NextPart, `#${Parent} part 3`);

    it("holds the pull request when wavesrv listed no fact at all", () => {
        const cards = cardOf([partPr()], [starting]);
        expect(cards[431].works).toBe(true);
        expect(cards[431].turn).not.toBe("ready");
        expect(cards[431].primary?.id).not.toBe("validate");
    });

    it("holds it when the facts are about another branch, another pull request or another head", () => {
        expect(cardOf([partPr()], [starting], {}, [carry("feature/other", false)])[431].works).toBe(true);
        expect(cardOf([partPr()], [starting], {}, [carry(NextPart, false, { pr: 999 })])[431].works).toBe(true);
        expect(cardOf([partPr()], [starting], {}, [carry(NextPart, false, { head: "elsewhere" })])[431].works).toBe(
            true
        );
    });

    it("holds it when the pull request has no head to compare the fact with", () => {
        const headless = partPr({ headoid: undefined });
        expect(cardOf([headless], [starting], {}, [carry(NextPart, false, { head: "" })])[431].works).toBe(true);
    });

    it("holds it when it is not known whether the pull request closes its ticket", () => {
        const cards = cardOf([partPr({ ticketcloses: undefined })], [starting], {}, [carry(NextPart, false)]);
        expect(cards[431].works).toBe(true);
    });
});

describe("what the task and the ticket say still holds (FR-REV-037 AC-5)", () => {
    const fromTrunk = [carry(NextPart, false)];

    it("holds the pull request when its task names the pull request, whatever git says", () => {
        const named = subagentOn(NextPart, `#${Parent} part 3, after PR #431 merges`);
        expect(cardOf([partPr()], [named], {}, fromTrunk)[431].works).toBe(true);
    });

    it("holds the pull request when its task names the pull request's branch, and only that branch", () => {
        const named = subagentOn(NextPart, `Finish the work on ${Branch}.`);
        expect(cardOf([partPr()], [named], {}, fromTrunk)[431].works).toBe(true);
        const longer = subagentOn(NextPart, `Finish the work on ${Branch}-two.`);
        expect(cardOf([partPr()], [longer], {}, fromTrunk)[431].works).toBe(false);
    });

    it("holds the pull request that is the whole delivery of its ticket, whatever git says: the #2634 retry", () => {
        const retry = subagentOn(RetryBranch, `#${Parent} finish the work (retry)`);
        for (const carries of [undefined, [carry(RetryBranch, true)], [carry(RetryBranch, false)]]) {
            const cards = cardOf([partPr({ ticketcloses: "yes" })], [retry], {}, carries);
            expect(cards[431].works).toBe(true);
            expect(cards[431].turn).not.toBe("ready");
        }
    });

    it("keeps an agent on the pull request's own branch holding it, whatever the pull request closes", () => {
        const own = subagentOn(Branch, `#${Parent} the part`);
        expect(cardOf([partPr()], [own], {}, [carry(Branch, false)])[431].works).toBe(true);
    });

    it("holds nothing of a pull request for a sub-agent that went quiet or finished, as it did", () => {
        const done = subagentOn(RetryBranch, `#${Parent} fix the review (retry)`, { state: "done" });
        expect(cardOf([partPr()], [done], {}, [carry(RetryBranch, true)])[431].works).toBe(false);
    });
});

describe("a lead whose background work is on another branch of the ticket (FR-REV-037 AC-5)", () => {
    const panel: BranchAgent = {
        kind: "panel",
        branch: Branch,
        worktree: `/w/${Branch.replace(/\W/g, "-")}`,
        blockid: "lead",
        firstname: "Odile",
        started: 0,
    };
    const states = statesOf(leadState({ state: "working", background: true, subagents: 1 }));

    function leadCards(prs: ReviewPr[], carries?: UpcomingCarry[], branch = NextPart) {
        const answer = answerOf({ prs });
        const ctx = contextOf(
            answer,
            upcomingOf([panel, subagentOn(branch, `#${Parent} part 3`)], [], carries),
            states
        );
        return cardsOf(answer, ctx);
    }

    it("is busy elsewhere, and does not hold the ready pull request of another part", () => {
        expect(leadCards([partPr()], [carry(NextPart, false)])[431].works).toBe(false);
    });

    it("works on the pull request when git says the background work carries its commits", () => {
        expect(leadCards([partPr()], [carry(NextPart, true)])[431].works).toBe(true);
    });

    it("works on the pull request when git could not say", () => {
        expect(leadCards([partPr()])[431].works).toBe(true);
    });

    it("works on the pull request that is the whole delivery of its ticket", () => {
        expect(leadCards([partPr({ ticketcloses: "yes" })], [carry(NextPart, false)])[431].works).toBe(true);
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

describe("whether a sub-agent's branch is another part's work", () => {
    const part = input431();

    function input431(over: Partial<ReviewPr> = {}) {
        return { listed: [partPr(over)], merged: [], parts: [], read: true };
    }

    it("is false only when the pull request is a part of its ticket and git says the branch carries none of its commits", () => {
        expect(wholeDelivery(part, [carry(NextPart, false)])(431, NextPart)).toBe(false);
    });

    it("is true when the branch carries the pull request's commits", () => {
        expect(wholeDelivery(part, [carry(NextPart, true)])(431, NextPart)).toBe(true);
    });

    it("is not known without a fact for this pull request, this branch and this head", () => {
        const whole = wholeDelivery(part, [carry(NextPart, false)]);
        expect(whole(431, "feature/other")).toBeUndefined();
        expect(wholeDelivery(part, [carry(NextPart, false, { pr: 432 })])(431, NextPart)).toBeUndefined();
        expect(wholeDelivery(part, [carry(NextPart, false, { head: "old" })])(431, NextPart)).toBeUndefined();
        expect(wholeDelivery(part)(431, NextPart)).toBeUndefined();
        expect(wholeDelivery(part, [])(431, NextPart)).toBeUndefined();
    });

    it("answers by the ticket's shape alone without a branch", () => {
        expect(wholeDelivery(part, [carry(NextPart, false)])(431)).toBe(false);
        expect(wholeDelivery(part, [carry(NextPart, false)])(431, "")).toBe(false);
    });

    it("never lets git release the whole delivery of a ticket", () => {
        const whole = input431({ ticketcloses: "yes" });
        expect(wholeDelivery(whole, [carry(NextPart, false)])(431, NextPart)).toBe(true);
    });

    it("keeps a delivery not known as not known", () => {
        const unknown = input431({ ticketcloses: undefined });
        expect(wholeDelivery(unknown, [carry(NextPart, false)])(431, NextPart)).toBeUndefined();
    });
});
