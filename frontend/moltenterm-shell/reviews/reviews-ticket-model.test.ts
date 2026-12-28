// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// FR-REV-037: a ticket and its parts. Which pull requests are the parts of a ticket, what state each part is in, what
// each section lists of a ticket and how the sections count it. Synthetic tickets and pull requests only.

import { describe, expect, it } from "vitest";
import { setTestMatrix } from "../agent-info/agent-features-fixture";
import { wordPhrase } from "../i18n/phrase";
import { groupedPrNumbers, ticketFamilies } from "./reviews-ticket-families";
import {
    answerOf,
    groupsOf,
    leadState,
    mergedPr,
    mockupAnswer,
    Now,
    Parent,
    pr,
    sectionsOf,
    statesOf,
    subagentOn,
    ticket,
    upcomingOf,
} from "./reviews-ticket-fixture";
import {
    entryPrs,
    partHome,
    partTally,
    readyParts,
    sectionCount,
    type SectionEntry,
    type TicketEntry,
} from "./reviews-ticket-model";
import { upcomingRows, type BranchAgent } from "./reviews-upcoming-model";

setTestMatrix();

function ticketEntry(entries: SectionEntry[], ticketNumber = Parent): TicketEntry {
    const found = entries?.find((e) => e.kind === "ticket" && e.group.ticket === ticketNumber);
    expect(found).toBeDefined();
    return found as TicketEntry;
}

describe("which pull requests are the parts of a ticket", () => {
    it("a ticket with sub-tickets is one family, a part per sub-ticket in GitHub's order", () => {
        const { families } = groupsOf(mockupAnswer());
        expect(families).toHaveLength(1);
        expect(families[0]).toMatchObject({ ticket: Parent, by: "tasks", unread: 0 });
        expect(families[0].members.map((m) => [m.kind, m.number])).toEqual([
            ["task", 421],
            ["task", 422],
            ["task", 423],
            ["task", 424],
        ]);
        expect(families[0].members.map((m) => m.open?.number ?? m.merged?.number ?? 0)).toEqual([430, 431, 432, 0]);
    });

    it("a ticket with several pull requests and no sub-ticket is a family of its pull requests", () => {
        const answer = answerOf({
            prs: [pr(501, 500, { title: "Parser" }), pr(502, 500, { title: "Printer", branch: "feature/500-printer" })],
        });
        const { families } = groupsOf(answer);
        expect(families).toHaveLength(1);
        expect(families[0]).toMatchObject({ ticket: 500, by: "prs" });
        expect(families[0].members.map((m) => [m.kind, m.number, m.title])).toEqual([
            ["pr", 501, "Parser"],
            ["pr", 502, "Printer"],
        ]);
    });

    it("counts a pull request merged lately among the several of a ticket with no sub-ticket", () => {
        const answer = answerOf({ prs: [pr(502, 500)], merged: [mergedPr(501, 500)] });
        const { families } = groupsOf(answer);
        expect(families).toHaveLength(1);
        expect(families[0].members.map((m) => m.number)).toEqual([502, 501]);
    });

    it("keeps the card of a ticket with one pull request and no sub-ticket", () => {
        const { families, cards } = groupsOf(answerOf({ prs: [pr(501, 500)] }));
        expect(families).toEqual([]);
        expect(cards[501].turn).toBe("ready");
    });

    it("keeps the card of a ticket whose one pull request has no sub-ticket read, though others exist elsewhere", () => {
        const answer = answerOf({ prs: [pr(501, 500)], ticketparts: [ticket(Parent, [421, 422])] });
        expect(groupsOf(answer).families).toEqual([]);
    });

    it("does not group an Epic: its Stories keep their own cards", () => {
        const answer = answerOf({
            prs: [pr(601, 601), pr(602, 602)],
            ticketparts: [ticket(600, [601, 602], { type: "sf-epic" })],
        });
        const { families, groups } = groupsOf(answer);
        expect(families).toEqual([]);
        expect(groups).toEqual([]);
    });

    it("does not group two pull requests that name an Epic itself either", () => {
        const answer = answerOf({
            prs: [pr(601, 600), pr(602, 600, { branch: "feature/600-other" })],
            ticketparts: [ticket(600, [601, 602], { type: "sf-epic" })],
        });
        expect(groupsOf(answer).families).toEqual([]);
    });

    it("shows every pull request as it always did when GitHub did not answer about the sub-tickets", () => {
        const answer = mockupAnswer({ partsread: false });
        const { families, groups, cards } = groupsOf(answer);
        expect(families).toEqual([]);
        expect(groups).toEqual([]);
        expect(cards[431].turn).toBe("ready");
        const rows = upcomingRows(upcomingOf([], [{ branch: "feature/424-todo", ticket: 424 } as never]), answer);
        expect(rows.map((b) => b.branch)).toEqual(["feature/424-todo"]);
    });

    it("lists no card for a ticket with sub-tickets and no open pull request", () => {
        const answer = answerOf({ prs: [], ticketparts: [ticket(Parent, [421, 422])], merged: [mergedPr(430, 421)] });
        expect(ticketFamilies({ listed: [], merged: answer.merged, parts: answer.ticketparts, read: true })).toEqual(
            []
        );
    });

    it("says how many sub-tickets GitHub counts beyond the ones it read", () => {
        const answer = mockupAnswer({ ticketparts: [ticket(Parent, [421, 422, 423, 424], { total: 60 })] });
        const { families, groups } = groupsOf(answer);
        expect(families[0].unread).toBe(56);
        expect(groups[0].total).toBe(60);
    });

    it("names the pull requests a ticket card holds", () => {
        const { families } = groupsOf(mockupAnswer());
        expect([...groupedPrNumbers(families)].sort()).toEqual([431, 432]);
    });
});

// Started work is never lost to the ticket card: a branch leaves Upcoming only when a part row stands for its work, an
// open pull request or an agent at work on it. Any other keeps its row, with Resume, as it did before the ticket was
// shown as parts, and its part says it is started, not "To do".
describe("the branches of a ticket's parts and Upcoming", () => {
    const Todo = { branch: "feature/424-todo", ticket: 424 };
    const Other = { branch: "feature/999-unrelated", ticket: 999 };

    function rowsAndParts(agents: BranchAgent[], branches: object[], states = statesOf(leadState())) {
        const answer = mockupAnswer();
        const upcoming = upcomingOf(agents, branches as never);
        const part = groupsOf(answer, upcoming, states).groups[0].parts.find((p) => p.number === 424);
        return { rows: upcomingRows(upcoming, answer, states).map((b) => b.branch), part };
    }

    it("keeps a pushed branch that no agent works on, and its part says started, not to do", () => {
        const { rows, part } = rowsAndParts([], [Todo, Other]);
        expect(rows).toEqual([Todo.branch, Other.branch]);
        expect(part.state).toBe("missing");
        expect(wordPhrase(part.text)).toBe("Started, no pull request yet");
    });

    it("keeps the branch a sub-agent stopped on, or went quiet on", () => {
        for (const state of ["done", "quiet"] as const) {
            const { rows, part } = rowsAndParts([subagentOn(Todo.branch, "#424 the part", { state })], [Todo]);
            expect(rows).toEqual([Todo.branch]);
            expect(part.state).toBe("missing");
        }
    });

    it("keeps the branch of an agent that waits for the developer: the answer is asked for in Upcoming", () => {
        const panel: BranchAgent = {
            kind: "panel",
            branch: Todo.branch,
            worktree: "/w/feature-424-todo",
            blockid: "lead",
            firstname: "Odile",
            started: Now - 3_600_000,
        };
        const { rows, part } = rowsAndParts([panel], [Todo], statesOf(leadState({ state: "waiting" })));
        expect(rows).toEqual([Todo.branch]);
        expect(part.state).toBe("missing");
    });

    it("takes out the branch a part row stands for: an agent at work on it", () => {
        const { rows, part } = rowsAndParts([subagentOn(Todo.branch, "#424 the part")], [Todo, Other]);
        expect(rows).toEqual([Other.branch]);
        expect(part.state).toBe("running");
    });

    it("takes out the branch of a ticket that has a pull request listed, as it always did", () => {
        const listed = { branch: "feature/422-other", ticket: 422 };
        const { rows } = rowsAndParts([], [listed, Other]);
        expect(rows).toEqual([Other.branch]);
    });

    it("keeps a branch of the parent ticket that no part row shows, an agent at work on it included", () => {
        const parent = { branch: `feature/${Parent}-parent`, ticket: Parent };
        expect(rowsAndParts([], [parent]).rows).toEqual([parent.branch]);
        expect(rowsAndParts([subagentOn(parent.branch, `#${Parent} the parent`)], [parent]).rows).toEqual([
            parent.branch,
        ]);
    });

    it("keeps every branch when GitHub did not answer about the sub-tickets", () => {
        const answer = mockupAnswer({ partsread: false });
        const upcoming = upcomingOf([subagentOn(Todo.branch, "#424 the part")], [Todo] as never);
        expect(upcomingRows(upcoming, answer, statesOf(leadState())).map((b) => b.branch)).toEqual([Todo.branch]);
    });
});

describe("the state of each part", () => {
    it("lists merged, ready, started and to do, the started ones in the order they were read", () => {
        const answer = mockupAnswer();
        const upcoming = upcomingOf([subagentOn("feature/425-export", `#425 export the ledger`)], [
            { branch: "feature/425-export", ticket: 425 },
        ] as never);
        const withRunning = {
            ...answer,
            ticketparts: [ticket(Parent, [421, 422, 423, 424, 425])],
        };
        const { groups } = groupsOf(withRunning, upcoming);
        expect(groups).toHaveLength(1);
        expect(groups[0].parts.map((p) => [p.number, p.state])).toEqual([
            [421, "merged"],
            [422, "ready"],
            [423, "missing"],
            [425, "running"],
            [424, "todo"],
        ]);
    });

    it("words what is missing from a part: a review thread to settle", () => {
        const { groups } = groupsOf(mockupAnswer());
        const missing = groups[0].parts.find((p) => p.state === "missing");
        expect(wordPhrase(missing.text)).toBe("Missing: 1 review thread to settle");
        expect(missing.prNumber).toBe(432);
    });

    it("words a merged part and a part still to do", () => {
        const { groups } = groupsOf(mockupAnswer());
        const byState = Object.fromEntries(groups[0].parts.map((p) => [p.state, p]));
        expect(wordPhrase(byState.merged.text)).toBe("Merged");
        expect(byState.merged.prNumber).toBe(430);
        expect(wordPhrase(byState.todo.text)).toBe("To do");
        expect(byState.todo.pr).toBeUndefined();
    });

    it("tells a ready part's CI: every check that ran, and the skipped ones apart", () => {
        const skipped = pr(431, 422, {
            ci: {
                state: "success",
                success: 9,
                failure: 0,
                pending: 0,
                checks: [
                    ...Array.from({ length: 9 }, (_, i) => ({ name: `Check ${i}`, state: "success" as const })),
                    { name: "Optional", state: "neutral" as const },
                ],
            },
        });
        const answer = answerOf({
            prs: [skipped, pr(432, 423)],
            ticketparts: [ticket(Parent, [422, 423])],
        });
        const { groups, cards } = groupsOf(answer);
        expect(cards[431].turn).toBe("ready");
        const part = groups[0].parts.find((p) => p.number === 422);
        expect(part.state).toBe("ready");
        expect(wordPhrase(part.ci.text)).toBe("CI 9/9, 1 skipped");
        const other = groups[0].parts.find((p) => p.number === 423);
        expect(wordPhrase(other.ci.text)).toBe("CI 9/9");
    });

    it("counts a draft part as missing something, never ready", () => {
        const answer = answerOf({
            prs: [pr(431, 422, { draft: true }), pr(432, 423)],
            ticketparts: [ticket(Parent, [422, 423])],
        });
        const { groups } = groupsOf(answer);
        expect(groups[0].parts.find((p) => p.number === 422).state).not.toBe("ready");
    });

    it("an agent at work on another part does not hold a ready part, one on its own branch does", () => {
        const answer = answerOf({
            prs: [pr(431, 422), pr(432, 423)],
            ticketparts: [ticket(Parent, [422, 423])],
        });
        const aside = groupsOf(answer, upcomingOf([subagentOn("feature/423-part", `#423 settle the thread`)]));
        expect(aside.groups[0].parts.map((p) => [p.number, p.state])).toEqual([
            [422, "ready"],
            [423, "running"],
        ]);
        expect(aside.cards[431].works).toBe(false);
        expect(aside.cards[432].works).toBe(true);
    });

    it("an agent that only names the ticket but works in the worktree of another part does not hold this one", () => {
        const answer = answerOf({
            prs: [pr(431, Parent), pr(432, Parent, { branch: "feature/420-second" })],
        });
        const aside = groupsOf(answer, upcomingOf([subagentOn("feature/420-second", `#${Parent} second part`)]));
        expect(aside.cards[431].works).toBe(false);
        expect(aside.cards[432].works).toBe(true);
        expect(aside.groups[0].parts.map((p) => [p.number, p.state])).toEqual([
            [431, "ready"],
            [432, "running"],
        ]);
    });

    it("a lead on this part whose only background work is in the worktree of another part does not hold this one", () => {
        const answer = answerOf({
            prs: [pr(431, Parent), pr(432, Parent, { branch: "feature/420-second" })],
        });
        const panel = {
            kind: "panel" as const,
            branch: "feature/420-part",
            worktree: "/w/feature-420-part",
            blockid: "lead",
            firstname: "Odile",
            started: Now - 3_600_000,
        };
        const upcoming = upcomingOf([panel, subagentOn("feature/420-second", `#${Parent} second part`)]);
        const states = statesOf(leadState({ state: "working", background: true, subagents: 1 }));
        const aside = groupsOf(answer, upcoming, states);
        expect(aside.cards[431].works).toBe(false);
        expect(aside.cards[432].works).toBe(true);
        expect(aside.groups[0].parts.map((p) => [p.number, p.state])).toEqual([
            [431, "ready"],
            [432, "running"],
        ]);
    });
});

describe("what each section lists of a ticket", () => {
    it("In progress shows the whole ticket with every part, ready or not, and Ready to merge only its ready parts", () => {
        const { entries, turns } = sectionsOf(mockupAnswer());
        expect(turns.map((s) => s.turn)).toEqual(["yours", "ready", "waiting"]);
        const whole = ticketEntry(entries.waiting);
        expect(whole.parts.map((p) => [p.number, p.state])).toEqual([
            [421, "merged"],
            [422, "ready"],
            [423, "missing"],
            [424, "todo"],
        ]);
        const ready = ticketEntry(entries.ready);
        expect(ready.parts.map((p) => p.number)).toEqual([422]);
    });

    it("Needs you holds the parts that need the developer, by part", () => {
        const { entries } = sectionsOf(mockupAnswer());
        const yours = ticketEntry(entries.yours);
        expect(yours.parts.map((p) => [p.number, p.state, p.pr.number])).toEqual([[423, "missing", 432]]);
    });

    it("lists each part's pull request in one home section, and a ticket in the others by what is there", () => {
        const { groups, cards } = sectionsOf(mockupAnswer());
        expect(groups[0].parts.map((p) => [p.number, partHome(p, cards)])).toEqual([
            [421, "waiting"],
            [422, "ready"],
            [423, "yours"],
            [424, "waiting"],
        ]);
    });

    it("counts a pull request once in the section it waits in, and a ticket once in In progress", () => {
        const { entries, turns, listed, cards } = sectionsOf(mockupAnswer());
        const counts = Object.fromEntries(turns.map((s) => [s.turn, sectionCount(s.turn, entries[s.turn], s.prs)]));
        expect(counts).toEqual({ ready: 1, yours: 1, waiting: 1 });
        const all = new Set(listed.map((p) => p.number));
        const homes = turns.flatMap((s) => entries[s.turn].flatMap((e) => entryPrs(e, s.turn, cards, all)));
        expect(homes.map((p) => p.number).sort()).toEqual([431, 432]);
    });

    it("counts the ready parts of the tickets of In progress", () => {
        const { entries } = sectionsOf(mockupAnswer());
        expect(readyParts(entries.waiting)).toBe(1);
        expect(partTally(ticketEntry(entries.waiting).group)).toEqual({
            merged: 1,
            ready: 1,
            running: 0,
            total: 4,
            shown: 4,
        });
    });

    it("keeps a single pull request as its own card, whole, beside a ticket's", () => {
        const answer = mockupAnswer();
        answer.ready = [...answer.ready, pr(403, 403)];
        const { entries } = sectionsOf(answer);
        expect(entries.ready.map((e) => e.kind).sort()).toEqual(["pr", "ticket"]);
        expect(entries.ready.find((e) => e.kind === "pr")).toMatchObject({ pr: { number: 403 } });
        expect(entries.waiting.every((e) => e.kind === "ticket")).toBe(true);
    });

    it("waits for an agent in In progress, never in With the agents, for a part of a ticket", () => {
        const answer = answerOf({
            prs: [pr(431, 422, { draft: true }), pr(432, 423)],
            ticketparts: [ticket(Parent, [422, 423])],
        });
        const upcoming = {
            ...upcomingOf([subagentOn("feature/422-part", "#422 finish the part")]),
            humantesting: "no",
        } as ReturnType<typeof upcomingOf>;
        const { cards, turns } = sectionsOf(answer, upcoming);
        expect(cards[431].turn).not.toBe("agents");
        expect(turns.map((s) => s.turn)).not.toContain("agents");
    });
});
