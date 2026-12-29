// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The place a window draws and the ticket card of the Integration panel never disagree (FR-REV-040 AC-3): the window's
// parts are the card's parts, in its order and in its states, and its counts are the card's own.

import { describe, expect, it } from "vitest";
import { setTestMatrix } from "../agent-info/agent-features-fixture";
import { translate } from "../i18n/i18n-core";
import type { ExplainTicket } from "../review/review-explain-facts";
import { buildPlace } from "../review/review-place-model";
import type { Translate } from "../review/review-stepper";
import { groupOfPr, placeFamilyOf } from "./reviews-place-family";
import { answerOf, groupsOf, mergedPr, mockupAnswer, Parent, pr, sectionsOf, ticket } from "./reviews-ticket-fixture";
import { countedIn, partTally } from "./reviews-ticket-model";

setTestMatrix();

const en: Translate = (key, vars) => translate("en", key, vars);

describe("a sub-ticket's place, read from the ticket's card", () => {
    const { groups } = groupsOf(mockupAnswer());
    const group = groupOfPr(groups, 431);

    it("finds the card of the pull request's ticket, and none for a pull request in no card", () => {
        expect(group?.ticket).toBe(Parent);
        expect(groupOfPr(groups, 999)).toBeUndefined();
        expect(placeFamilyOf(undefined, 431)).toBeUndefined();
    });

    it("takes the card's parts as they are, this pull request's own part marked", () => {
        const family = placeFamilyOf(group, 431);
        expect(family).toMatchObject({ ticket: Parent, by: "tasks", total: 4 });
        expect(family.parts.map((p) => [p.kind, p.number, p.state])).toEqual(
            group.parts.map((p) => [p.kind, p.number, p.state])
        );
        expect(family.parts.filter((p) => p.mine).map((p) => p.number)).toEqual([422]);
    });

    it("counts the sub-tickets done as the card's heading does", () => {
        const tally = partTally(group);
        const sub: ExplainTicket = {
            number: 422,
            title: "Ledger totals",
            state: "open",
            type: "sf-task",
            closes: true,
            parent: {
                number: Parent,
                title: "Ticket 420",
                state: "open",
                type: "sf-story",
                parts: [],
                counts: { done: 0, total: 9 },
            },
        };
        const view = buildPlace(en, {
            prNumber: 431,
            prTitle: "Ledger totals",
            facts: null,
            primary: sub,
            closed: [],
            family: placeFamilyOf(group, 431),
        });
        expect(view.levels[0].count).toBe(`${tally.merged} sub-ticket done of ${tally.total}`);
        expect(tally).toMatchObject({ merged: 1, total: 4 });
    });
});

describe("the place of a pull request among the pull requests of a ticket", () => {
    const answer = answerOf({
        prs: [pr(502, 500, { title: "Printer" }), pr(503, 500, { title: "Linker", draft: true })],
        merged: [mergedPr(501, 500, { title: "Parser" })],
    });
    const { groups } = groupsOf(answer);
    const group = groupOfPr(groups, 502);

    it("lists the card's pull requests, the merged first, and marks this one", () => {
        const family = placeFamilyOf(group, 502);
        expect(family.by).toBe("prs");
        expect(family.parts.map((p) => [p.number, p.state, p.mine ?? false])).toEqual([
            [501, "merged", false],
            [502, "ready", true],
            [503, expect.any(String), false],
        ]);
        expect(family.parts[2].draft).toBe(true);
    });

    it("draws the bar from them, and tells the same count as the card's heading", () => {
        const tally = partTally(group);
        const story: ExplainTicket = {
            number: 500,
            title: "Ticket 500",
            state: "open",
            type: "sf-story",
            closes: false,
        };
        const view = buildPlace(en, {
            prNumber: 502,
            prTitle: "Printer",
            facts: null,
            primary: story,
            closed: [],
            family: placeFamilyOf(group, 502),
            panelCloses: false,
        });
        expect(view.parts.marks).toEqual(["merged", "me", "open"]);
        expect(view.parts.rows.map((r) => [r.word, r.state])).toEqual([
            ["PR #501", "Merged"],
            ["PR #502", "This PR"],
            ["PR #503", "Draft"],
        ]);
        expect(view.levels.map((l) => l.count)).toEqual([
            `${tally.merged} part merged of ${tally.total}`,
            "Part 2 of 3",
        ]);
        expect(view.end).toBe("After the merge, ticket #500 stays open: it misses 1 part.");
    });
});

// #3141 review: a parent split in sub-tickets that also holds pull-request rows counted the pull requests as sub-tickets
// ("0 of 3" for two sub-tickets, "Part 1 of 3", "misses 2"). The card and the place read the parts the same way, through
// the families, the groups and the family a window takes, never through a copy of the rule.
describe("a ticket split in sub-tickets, one of which has two pull requests", () => {
    const Top = 100;
    const parent = (total?: number, counts?: { done: number; total: number }): ExplainTicket["parent"] => ({
        number: Top,
        title: `Ticket ${Top}`,
        state: "open",
        type: "sf-story",
        parts: [],
        ...(counts == null ? {} : { counts }),
        ...(total == null ? {} : { total }),
    });
    const sub = (number: number, over: Partial<ExplainTicket> = {}): ExplainTicket => ({
        number,
        title: `Task ${number}`,
        state: "open",
        type: "sf-task",
        closes: true,
        parent: parent(undefined, { done: 0, total: 2 }),
        ...over,
    });
    const place = (answer: ReturnType<typeof answerOf>, prNumber: number, tk: ExplainTicket) => {
        const { groups } = groupsOf(answer);
        const group = groupOfPr(groups, prNumber);
        return {
            group,
            tally: partTally(group),
            family: placeFamilyOf(group, prNumber),
            view: buildPlace(en, {
                prNumber,
                prTitle: `PR ${prNumber}`,
                facts: null,
                primary: tk,
                closed: [tk],
                family: placeFamilyOf(group, prNumber),
                panelCloses: true,
            }),
        };
    };
    const open = answerOf({
        prs: [pr(501, 101), pr(502, 102), pr(503, 102)],
        ticketparts: [ticket(Top, [101, 102])],
    });

    it("counts two sub-tickets, as the card's heading does, whichever pull request is asked", () => {
        const first = place(open, 501, sub(101));
        expect(first.group.parts.map((p) => [p.kind, p.number])).toEqual([
            ["task", 101],
            ["task", 102],
            ["pr", 503],
        ]);
        expect(first.tally).toMatchObject({ merged: 0, total: 2, shown: 2 });
        expect(first.family.parts.map((p) => [p.kind, p.number])).toEqual([
            ["task", 101],
            ["task", 102],
        ]);
        expect(first.family.total).toBe(2);
        expect(first.view.levels[0].count).toBe("0 sub-tickets done of 2");
        expect(first.view.levels[1].count).toBe("Part 1 of 2");
        expect(first.view.end).toBe(
            "The merge finishes sub-ticket #101. Ticket #100 stays open: it misses 1 sub-ticket."
        );
    });

    it("ranks the second pull request of a sub-ticket as the sub-ticket's own place", () => {
        const second = place(open, 503, sub(102));
        expect(second.view.levels[1].count).toBe("Part 2 of 2");
        expect(second.view.levels[0].count).toBe("0 sub-tickets done of 2");
        expect(second.view.end).toBe(
            "The merge finishes sub-ticket #102. Ticket #100 stays open: it misses 1 sub-ticket."
        );
    });

    it("tells the same merged and total as the card, in any state of the parts", () => {
        const done = answerOf({
            prs: [pr(502, 102), pr(503, 102)],
            merged: [mergedPr(490, 101)],
            ticketparts: [ticket(Top, [101, 102])],
        });
        const view = place(done, 502, sub(102));
        expect(view.tally).toMatchObject({ merged: 1, total: 2 });
        expect(view.view.levels[0].count).toBe(`${view.tally.merged} sub-ticket done of ${view.tally.total}`);
        expect(view.view.levels[1].count).toBe("Part 2 of 2");
        expect(view.view.end).toBe("The merge finishes sub-ticket #102.");
    });

    it("takes the total from GitHub's count when it knows more sub-tickets than were read", () => {
        const more = answerOf({
            prs: [pr(501, 101), pr(502, 102), pr(503, 102)],
            ticketparts: [ticket(Top, [101, 102], { total: 5 })],
        });
        const view = place(more, 501, sub(101));
        expect(view.tally).toMatchObject({ merged: 0, total: 5, shown: 2 });
        expect(view.view.levels[0].count).toBe("0 sub-tickets done of 5");
        expect(view.view.levels[1].count).toBe("Part 1 of 5");
        expect(view.view.end).toContain("it misses 4 sub-tickets");
    });

    it("counts the pull requests of a ticket delivered by pull requests, and only those", () => {
        const byPrs = answerOf({ prs: [pr(502, 500), pr(503, 500)], merged: [mergedPr(501, 500)] });
        const { groups } = groupsOf(byPrs);
        const group = groupOfPr(groups, 502);
        expect(group.by).toBe("prs");
        expect(partTally(group)).toMatchObject({ merged: 1, total: 3, shown: 3 });
        expect(placeFamilyOf(group, 502).parts).toHaveLength(3);
    });

    it("counts, in the heading of a section, the sub-tickets it lists and not their pull requests", () => {
        const ready = sectionsOf(open).entries.ready;
        const entry = ready.find((e) => e.kind === "ticket");
        expect(entry.parts.map((p) => [p.kind, p.number])).toEqual([
            ["task", 101],
            ["task", 102],
            ["pr", 503],
        ]);
        expect(countedIn(entry.group, entry.parts)).toBe(2);
    });
});

describe("a ticket with several sub-tickets and no pull request of this one", () => {
    it("is no part the pull request is in", () => {
        const { groups } = groupsOf(answerOf({ prs: [pr(501, 500)], ticketparts: [ticket(Parent, [421, 422])] }));
        expect(groupOfPr(groups, 501)).toBeUndefined();
    });
});
