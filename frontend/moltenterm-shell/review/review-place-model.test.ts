// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The place of a pull request in its ticket and Epic (FR-REV-040 AC-3): one line per level that exists, how far each is, the
// bar of a ticket delivered in several parts, and the sentence that says what the merge leaves.

import { describe, expect, it } from "vitest";
import { translate } from "../i18n/i18n-core";
import type { ExplainFacts, ExplainParent, ExplainTicket } from "./review-explain-facts";
import {
    buildPlace,
    PlaceFamily,
    PlaceFamilyPart,
    PlaceInput,
    PlaceLevel,
    PlacePartState,
    PlaceView,
} from "./review-place-model";
import type { Translate } from "./review-stepper";

const en: Translate = (key, vars) => translate("en", key, vars);
const fr: Translate = (key, vars) => translate("fr", key, vars);

function facts(over: Partial<ExplainFacts> = {}): ExplainFacts {
    return {
        number: 3086,
        title: "Put the logo on the PDF",
        state: "open",
        headoid: "a".repeat(40),
        headref: "feature/3069-pdf-logo",
        baseref: "develop",
        files: 3,
        additions: 71,
        deletions: 6,
        top: [],
        closing: [3069],
        ticket: 3069,
        tickets: [],
        ticketsread: true,
        ...over,
    };
}

function ticket(over: Partial<ExplainTicket> = {}): ExplainTicket {
    return { number: 3069, title: "The logo on the PDF", state: "open", type: "sf-story", closes: true, ...over };
}

function above(over: Partial<ExplainParent> = {}): ExplainParent {
    return { number: 3060, title: "Export invoices", state: "open", type: "sf-story", parts: [], ...over };
}

function epic(over: Partial<ExplainParent> = {}): ExplainParent {
    return above({ number: 3067, title: "Invoices for customers", type: "sf-epic", ...over });
}

function place(tk: ExplainTicket | undefined, over: Partial<PlaceInput> = {}, t: Translate = en): PlaceView {
    const f = over.facts !== undefined ? over.facts : facts({ tickets: tk ? [tk] : [], ticket: tk?.number });
    return buildPlace(t, {
        prNumber: 3086,
        prTitle: "Put the logo on the PDF",
        prUrl: "https://example.invalid/o/r/pull/3086",
        facts: f,
        primary: tk,
        closed: tk && f?.closing.includes(tk.number) ? [tk] : [],
        ...over,
    });
}

function part(number: number, state: PlacePartState, over: Partial<PlaceFamilyPart> = {}): PlaceFamilyPart {
    return { key: `pr:${number}`, kind: "pr", number, title: `Part ${number}`, state, ...over };
}

// A ticket delivered in five pull requests: three merged, this one the fourth, one still to come.
function fiveParts(over: Partial<PlaceFamily> = {}): PlaceFamily {
    const parts = [
        part(3080, "merged"),
        part(3081, "merged"),
        part(3082, "merged"),
        part(3086, "running", { mine: true }),
        part(3087, "todo"),
    ];
    return { ticket: 3069, title: "The logo on the PDF", by: "prs", total: 5, parts, ...over };
}

const lines = (view: PlaceView) =>
    view.levels.map((l: PlaceLevel) => [l.kind, l.word, l.title, l.count, l.depth, l.me]);

describe("one line per level that exists", () => {
    it("an Epic, a ticket, a sub-ticket and the pull request, each with how far it is", () => {
        const sub = ticket({
            number: 3070,
            type: "sf-task",
            title: "Draw the logo",
            parent: above({ counts: { done: 1, total: 3 }, parent: epic({ counts: { done: 2, total: 6 } }) }),
        });
        const view = place(sub, { facts: facts({ closing: [3070], ticket: 3070, tickets: [sub] }) });
        expect(lines(view)).toEqual([
            ["epic", "Epic #3067", "Invoices for customers", "2 tickets done of 6", 0, false],
            ["ticket", "Ticket #3060", "Export invoices", "1 sub-ticket done of 3", 1, false],
            ["subtask", "Sub-ticket #3070", "Draw the logo", "", 2, false],
            ["pr", "PR #3086", "Put the logo on the PDF", "", 3, true],
        ]);
    });

    it("a ticket alone shows two lines, and no Epic is made up", () => {
        const view = place(ticket());
        expect(lines(view)).toEqual([
            ["ticket", "Ticket #3069", "The logo on the PDF", "", 0, false],
            ["pr", "PR #3086", "Put the logo on the PDF", "", 1, true],
        ]);
        expect(view.parts).toBeUndefined();
    });

    it("a ticket under an Epic shows three lines", () => {
        const view = place(ticket({ parent: epic({ counts: { done: 2, total: 6 } }) }));
        expect(view.levels.map((l) => l.word)).toEqual(["Epic #3067", "Ticket #3069", "PR #3086"]);
        expect(view.levels[0].count).toBe("2 tickets done of 6");
    });

    it("leaves a count out when GitHub gave none, and never writes a made-up one", () => {
        const view = place(ticket({ parent: epic() }));
        expect(view.levels.map((l) => l.count)).toEqual(["", "", ""]);
    });

    it("says a single one in the singular", () => {
        const view = place(ticket({ parent: epic({ counts: { done: 1, total: 6 } }) }));
        expect(view.levels[0].count).toBe("1 ticket done of 6");
    });

    it("goes no higher than the parent and the parent's own parent", () => {
        const deep = ticket({ parent: above({ parent: epic({ parent: above({ number: 1, title: "Too high" }) }) }) });
        expect(place(deep).levels.map((l) => l.word)).toEqual([
            "Epic #3067",
            "Ticket #3060",
            "Sub-ticket #3069",
            "PR #3086",
        ]);
    });

    it("keeps the address of a level so that its number opens it", () => {
        const view = place(ticket({ url: "https://example.invalid/o/r/issues/3069" }));
        expect(view.levels.map((l) => l.url)).toEqual([
            "https://example.invalid/o/r/issues/3069",
            "https://example.invalid/o/r/pull/3086",
        ]);
    });

    it("shows what is written as text: markup stays markup", () => {
        const view = place(ticket({ title: "<b>x</b>" }));
        expect(view.levels[0].title).toBe("<b>x</b>");
    });

    it("says its words in French through the same keys", () => {
        const sub = ticket({
            type: "sf-task",
            parent: above({ counts: { done: 1, total: 3 }, parent: epic({ counts: { done: 2, total: 6 } }) }),
        });
        const view = place(sub, {}, fr);
        expect(view.levels.map((l) => [l.word, l.count])).toEqual([
            ["Épique #3067", "2 tickets terminés sur 6"],
            ["Ticket #3060", "1 sous-tâche terminée sur 3"],
            ["Sous-tâche #3069", ""],
            ["PR #3086", ""],
        ]);
    });
});

describe("a ticket delivered in several parts", () => {
    it("draws one mark per part and says it in words", () => {
        const view = place(ticket(), { family: fiveParts() });
        expect(view.parts?.marks).toEqual(["merged", "merged", "merged", "me", "open"]);
        expect(view.parts?.label).toBe("3 parts merged of 5. This pull request is part 4.");
        expect(view.parts?.show).toBe("See the 5 parts");
        expect(view.parts?.hide).toBe("Hide the parts");
    });

    it("counts the merged parts on the ticket and tells which part this is on the pull request", () => {
        const view = place(ticket(), { family: fiveParts() });
        expect(view.levels.map((l) => [l.word, l.count])).toEqual([
            ["Ticket #3069", "3 parts merged of 5"],
            ["PR #3086", "Part 4 of 5"],
        ]);
    });

    it("lists each part with its state, this one marked", () => {
        const view = place(ticket(), {
            family: fiveParts({ parts: fiveParts().parts.map((p) => (p.number === 3087 ? { ...p, draft: true } : p)) }),
        });
        expect(view.parts?.rows.map((r) => [r.word, r.mark, r.state])).toEqual([
            ["PR #3080", "merged", "Merged"],
            ["PR #3081", "merged", "Merged"],
            ["PR #3082", "merged", "Merged"],
            ["PR #3086", "me", "This PR"],
            ["PR #3087", "open", "Draft"],
        ]);
    });

    it("says what the merge leaves: the ticket stays open and what it misses", () => {
        const open = ticket({ closes: false });
        const view = place(open, { family: fiveParts(), facts: facts({ closing: [], tickets: [open] }) });
        expect(view.end).toBe("After the merge, ticket #3069 stays open: it misses 1 part.");
        const two = fiveParts({ parts: [...fiveParts().parts, part(3088, "todo")], total: 6 });
        const more = place(open, { family: two, facts: facts({ closing: [], tickets: [open] }) });
        expect(more.end).toBe("After the merge, ticket #3069 stays open: it misses 2 parts.");
    });

    it("says only that the ticket stays open when it misses no other part", () => {
        const open = ticket({ closes: false });
        const last = fiveParts({
            parts: [part(3080, "merged"), part(3086, "running", { mine: true })],
            total: 2,
        });
        const view = place(open, { family: last, facts: facts({ closing: [], tickets: [open] }) });
        expect(view.end).toBe("This pull request does not finish Ticket #3069: it stays open after the merge.");
    });

    it("shows no bar for a ticket with one pull request, nor for one the panel does not list this pull request in", () => {
        const one = fiveParts({ parts: [part(3086, "running", { mine: true })], total: 1 });
        expect(place(ticket(), { family: one }).parts).toBeUndefined();
        const other = fiveParts({ parts: fiveParts().parts.map((p) => ({ ...p, mine: undefined })) });
        expect(place(ticket(), { family: other }).parts).toBeUndefined();
        expect(place(ticket()).parts).toBeUndefined();
    });

    it("tells each state of a part in its own word", () => {
        const view = place(ticket(), {
            family: fiveParts({
                parts: [
                    part(1, "ready"),
                    part(2, "running"),
                    part(3, "missing"),
                    part(4, "todo"),
                    part(3086, "running", { mine: true }),
                ],
            }),
        });
        expect(view.parts?.rows.map((r) => r.state)).toEqual(["Ready", "In progress", "Open", "To do", "This PR"]);
    });

    it("says its words in French", () => {
        const open = ticket({ closes: false });
        const view = place(open, { family: fiveParts(), facts: facts({ closing: [], tickets: [open] }) }, fr);
        expect(view.parts?.label).toBe("3 parties fusionnées sur 5. Cette PR est la partie 4.");
        expect(view.parts?.show).toBe("Voir les 5 parties");
        expect(view.parts?.hide).toBe("Masquer les parties");
        expect(view.levels.map((l) => l.count)).toEqual(["3 parties fusionnées sur 5", "Partie 4 sur 5"]);
        expect(view.end).toBe("Après la fusion, le ticket #3069 reste ouvert\u00a0: il lui manque 1 partie.");
    });
});

describe("a sub-ticket and the card of its ticket", () => {
    const tasks = (merged: number, total: number): PlaceFamily => ({
        ticket: 3060,
        title: "Export invoices",
        by: "tasks",
        total,
        parts: Array.from({ length: total }, (_, i) =>
            part(3069 + i, i < merged ? "merged" : "todo", { kind: "task", key: `task:${3069 + i}` })
        ),
    });

    it("counts the sub-tickets as the panel's card does, whatever GitHub's summary said", () => {
        const sub = ticket({ type: "sf-task", parent: above({ counts: { done: 1, total: 3 } }) });
        const view = place(sub, { family: tasks(2, 4) });
        expect(view.levels[0]).toMatchObject({ word: "Ticket #3060", count: "2 sub-tickets done of 4" });
    });

    it("stands in for the parent the first read did not reach yet", () => {
        const sub = ticket({ type: "sf-task" });
        const view = place(sub, { family: tasks(0, 3), facts: null, primary: sub });
        expect(view.levels.map((l) => l.word)).toEqual(["Ticket #3060", "Sub-ticket #3069", "PR #3086"]);
        expect(view.levels[0].count).toBe("0 sub-tickets done of 3");
        expect(view.levels[1].count).toBe("Part 1 of 3");
    });

    it("tells which sub-ticket this is among its siblings when GitHub counted none", () => {
        const sub = ticket({
            number: 3071,
            type: "sf-task",
            parent: above({
                parts: [
                    { number: 3069, state: "closed", type: "sf-task" },
                    { number: 3070, state: "closed", type: "sf-task" },
                    { number: 3071, state: "open", type: "sf-task" },
                ],
            }),
        });
        const view = place(sub);
        expect(view.levels[1]).toMatchObject({ word: "Sub-ticket #3071", count: "Part 3 of 3" });
    });
});

describe("what the merge leaves", () => {
    it("a ticket the merge closes is finished, and its Epic goes on while it misses others", () => {
        const view = place(ticket({ parent: epic({ counts: { done: 2, total: 6 } }) }));
        expect(view.end).toBe("The merge finishes ticket #3069. Epic #3067 goes on.");
    });

    it("says no more than the ticket is finished when the Epic misses nothing else", () => {
        expect(place(ticket({ parent: epic({ counts: { done: 5, total: 6 } }) })).end).toBe(
            "The merge finishes ticket #3069."
        );
        expect(place(ticket({ parent: epic() })).end).toBe("The merge finishes ticket #3069.");
        expect(place(ticket()).end).toBe("The merge finishes ticket #3069.");
    });

    it("a sub-ticket the merge closes is finished, and its ticket stays open while it misses sub-tickets", () => {
        const sub = ticket({ type: "sf-task", parent: above({ counts: { done: 1, total: 3 } }) });
        expect(place(sub).end).toBe(
            "The merge finishes sub-ticket #3069. Ticket #3060 stays open: it misses 1 sub-ticket."
        );
        const wide = ticket({ type: "sf-task", parent: above({ counts: { done: 1, total: 5 } }) });
        expect(place(wide).end).toBe(
            "The merge finishes sub-ticket #3069. Ticket #3060 stays open: it misses 3 sub-tickets."
        );
    });

    it("a ticket the merge leaves open says so, in French with the no-break space", () => {
        const open = ticket({ closes: false });
        const f = facts({ closing: [], tickets: [open] });
        expect(place(open, { facts: f }).end).toBe(
            "This pull request does not finish Ticket #3069: it stays open after the merge."
        );
        expect(place(open, { facts: f }, fr).end).toBe(
            "Cette PR ne termine pas le ticket #3069\u00a0: il restera ouvert après la fusion."
        );
    });

    it("says nothing of a ticket that is closed already", () => {
        expect(place(ticket({ state: "closed" })).end).toBe("");
    });

    it("says nothing of the fate while GitHub's read is not there, unless the panel said it", () => {
        const known = ticket({ closes: undefined });
        expect(place(known, { facts: null, primary: known }).end).toBe("");
        expect(place(known, { facts: null, primary: known, panelCloses: false }).end).toBe(
            "This pull request does not finish Ticket #3069: it stays open after the merge."
        );
        expect(place(known, { facts: null, primary: known, panelCloses: true }).end).toBe(
            "The merge finishes ticket #3069."
        );
    });
});

describe("several tickets, and none", () => {
    // The lines that are introduced by a word, and the word.
    const alsoOf = (view: PlaceView) => view.levels.map((l) => l.also);

    it("a pull request that closes several tickets shows the row's ticket and the pull request, then the others flat, each introduced by a word (#3141 review)", () => {
        const a = ticket({ number: 419, title: "Dates follow the language", type: "sf-issue" });
        const b = ticket({ number: 420, title: "Hours are the same", type: "sf-issue" });
        const f = facts({ closing: [419, 420], ticket: 419, tickets: [a, b] });
        const view = place(a, { facts: f, closed: [a, b] });
        expect(lines(view)).toEqual([
            ["ticket", "Ticket #419", "Dates follow the language", "", 0, false],
            ["pr", "PR #3086", "Put the logo on the PDF", "", 1, true],
            ["ticket", "Ticket #420", "Hours are the same", "", 0, false],
        ]);
        expect(alsoOf(view)).toEqual([undefined, undefined, "Also:"]);
        expect(view.end).toBe("The merge finishes tickets #419 and #420.");
    });

    it("tells the word of the other tickets in French, with a no-break space before the colon", () => {
        const a = ticket({ number: 419, title: "Dates", type: "sf-issue" });
        const b = ticket({ number: 420, title: "Hours", type: "sf-issue" });
        const view = place(
            a,
            { facts: facts({ closing: [419, 420], ticket: 419, tickets: [a, b] }), closed: [a, b] },
            fr
        );
        expect(alsoOf(view)).toEqual([undefined, undefined, "Aussi\u00a0:"]);
    });

    it("draws every other ticket flat at the left edge, never nested under the one before it", () => {
        const [a, b, c] = [419, 420, 421].map((n) => ticket({ number: n, title: `T${n}`, type: "sf-issue" }));
        const view = place(a, {
            facts: facts({ closing: [419, 420, 421], ticket: 419, tickets: [a, b, c] }),
            closed: [a, b, c],
        });
        expect(view.levels.map((l) => [l.word, l.depth, l.also])).toEqual([
            ["Ticket #419", 0, undefined],
            ["PR #3086", 1, undefined],
            ["Ticket #420", 0, "Also:"],
            ["Ticket #421", 0, "Also:"],
        ]);
    });

    it("takes the first ticket for the row's when the read does not name one", () => {
        const a = ticket({ number: 419, title: "Dates", type: "sf-issue" });
        const b = ticket({ number: 420, title: "Hours", type: "sf-issue" });
        const view = place(undefined, {
            facts: facts({ closing: [419, 420], ticket: undefined, tickets: [a, b] }),
            closed: [a, b],
        });
        expect(view.levels.map((l) => [l.word, l.depth, l.also])).toEqual([
            ["Ticket #419", 0, undefined],
            ["PR #3086", 1, undefined],
            ["Ticket #420", 0, "Also:"],
        ]);
    });

    describe("the sentence on what the merge leaves of several tickets", () => {
        const tk = (number: number, over: Partial<ExplainTicket> = {}) =>
            ticket({ number, title: `Ticket ${number}`, type: "sf-issue", closes: false, ...over });
        const several = (numbers: number[], closing: number[], t: Translate = en): PlaceView => {
            const all = numbers.map((n) => tk(n, { closes: closing.includes(n) }));
            return place(
                all[0],
                {
                    facts: facts({ closing, ticket: numbers[0], tickets: all }),
                    closed: all.filter((x) => closing.includes(x.number)),
                    tickets: all,
                },
                t
            );
        };

        it("tells the tickets it finishes, in a list that reads naturally in English and in French", () => {
            expect(several([419, 420], [419, 420]).end).toBe("The merge finishes tickets #419 and #420.");
            expect(several([419, 420, 421], [419, 420, 421]).end).toBe(
                "The merge finishes tickets #419, #420 and #421."
            );
            expect(several([1, 2, 3, 4, 5], [1, 2, 3, 4, 5]).end).toBe(
                "The merge finishes tickets #1, #2, #3, #4 and #5."
            );
            expect(several([419, 420], [419, 420], fr).end).toBe("La fusion termine les tickets #419 et #420.");
            expect(several([419, 420, 421], [419, 420, 421], fr).end).toBe(
                "La fusion termine les tickets #419, #420 et #421."
            );
        });

        it("tells the ones that stay open after the ones it finishes", () => {
            expect(several([419, 420], [419]).end).toBe("The merge finishes ticket #419. Ticket #420 stays open.");
            expect(several([419, 420], [419], fr).end).toBe(
                "La fusion termine le ticket #419. Le ticket #420 reste ouvert."
            );
            expect(several([419, 420, 421, 422], [420]).end).toBe(
                "The merge finishes ticket #420. Tickets #419, #421 and #422 stay open."
            );
            expect(several([419, 420, 421], [419], fr).end).toBe(
                "La fusion termine le ticket #419. Les tickets #420 et #421 restent ouverts."
            );
        });

        it("says that it finishes none of them when none closes", () => {
            const view = several([419, 420], []);
            expect(view.end).toBe("The merge finishes none of these tickets.");
            expect(view.levels.map((l) => l.word)).toEqual(["Ticket #419", "PR #3086", "Ticket #420"]);
            expect(several([419, 420], [], fr).end).toBe("La fusion ne termine aucun de ces tickets.");
        });

        it("says nothing of a ticket whose fate is not known, and of one that is closed already", () => {
            const known = tk(419, { closes: true });
            const unknown = tk(420, { closes: undefined });
            const unread = place(known, { facts: null, closed: [known], tickets: [known, unknown] });
            expect(unread.end).toBe("The merge finishes ticket #419.");
            const nothing = place(unknown, {
                facts: null,
                closed: [],
                tickets: [unknown, tk(421, { closes: undefined })],
            });
            expect(nothing.end).toBe("");
            const done = tk(420, { state: "closed" });
            const withClosed = place(known, {
                facts: facts({ closing: [419], ticket: 419, tickets: [known, done] }),
                closed: [known],
                tickets: [known, done],
            });
            expect(withClosed.end).toBe("The merge finishes ticket #419.");
        });

        it("keeps the single-ticket tree for a pull request that is for one ticket", () => {
            const one = tk(419, { closes: true });
            const view = place(one, { facts: facts({ closing: [419], ticket: 419, tickets: [one] }), tickets: [one] });
            expect(view.levels.map((l) => l.kind)).toEqual(["ticket", "pr"]);
            expect(view.end).toBe("The merge finishes ticket #419.");
        });
    });

    describe("a ticket that stays open beside one the pull request closes (#3141 review)", () => {
        const stays = ticket({
            number: 3069,
            type: "sf-task",
            title: "Draw the logo",
            closes: false,
            parent: above({ counts: { done: 1, total: 3 }, parent: epic({ counts: { done: 2, total: 6 } }) }),
        });
        const closed = ticket({ number: 3200, title: "Other fix", type: "sf-issue", closes: true });
        const family: PlaceFamily = {
            ticket: 3060,
            title: "Export invoices",
            by: "tasks",
            total: 3,
            parts: [3069, 3070, 3071].map((n) => part(n, "todo", { kind: "task", key: `task:${n}` })),
        };
        const both = (t: Translate = en): PlaceView =>
            place(
                stays,
                {
                    facts: facts({ closing: [3200], ticket: 3069, tickets: [stays, closed] }),
                    closed: [closed],
                    tickets: [stays, closed],
                    family,
                },
                t
            );

        it("draws the row's ticket whole, from its Epic down to the pull request, then the other ticket flat below, introduced by a word", () => {
            const view = both();
            expect(lines(view)).toEqual([
                ["epic", "Epic #3067", "Invoices for customers", "2 tickets done of 6", 0, false],
                ["ticket", "Ticket #3060", "Export invoices", "0 sub-tickets done of 3", 1, false],
                ["subtask", "Sub-ticket #3069", "Draw the logo", "Part 1 of 3", 2, false],
                ["pr", "PR #3086", "Put the logo on the PDF", "", 3, true],
                ["ticket", "Ticket #3200", "Other fix", "", 0, false],
            ]);
            expect(alsoOf(view)).toEqual([undefined, undefined, undefined, undefined, "Also:"]);
        });

        it("keeps beside the row's ticket, in the tree, only a ticket whose parent as read is the same one", () => {
            const sibling = ticket({
                number: 3070,
                type: "sf-task",
                title: "Print the logo",
                closes: true,
                parent: above({ counts: { done: 1, total: 3 }, parent: epic({ counts: { done: 2, total: 6 } }) }),
            });
            const view = place(stays, {
                facts: facts({ closing: [3070, 3200], ticket: 3069, tickets: [stays, sibling, closed] }),
                closed: [sibling, closed],
                tickets: [stays, sibling, closed],
                family,
            });
            expect(view.levels.map((l) => [l.kind, l.word, l.depth, l.also])).toEqual([
                ["epic", "Epic #3067", 0, undefined],
                ["ticket", "Ticket #3060", 1, undefined],
                ["subtask", "Sub-ticket #3069", 2, undefined],
                ["pr", "PR #3086", 3, undefined],
                ["subtask", "Sub-ticket #3070", 2, undefined],
                ["ticket", "Ticket #3200", 0, "Also:"],
            ]);
        });

        it("never puts under the parent a ticket whose parent is another one, or was not read", () => {
            const elsewhere = ticket({
                number: 3119,
                type: "sf-task",
                title: "Hide the key in the logs",
                closes: true,
                parent: above({ number: 3072, title: "Keys" }),
            });
            const view = place(stays, {
                facts: facts({ closing: [3119], ticket: 3069, tickets: [stays, elsewhere, closed] }),
                closed: [elsewhere, closed],
                tickets: [stays, elsewhere, closed],
                family,
            });
            expect(view.levels.map((l) => [l.word, l.depth, l.also])).toEqual([
                ["Epic #3067", 0, undefined],
                ["Ticket #3060", 1, undefined],
                ["Sub-ticket #3069", 2, undefined],
                ["PR #3086", 3, undefined],
                ["Ticket #3119", 0, "Also:"],
                ["Ticket #3200", 0, "Also:"],
            ]);
        });

        it("draws the same layout when the row's ticket has no parent as read, so two tickets never look nested", () => {
            const alone = ticket({ number: 3069, type: "sf-task", title: "Draw the logo", closes: false });
            const other = ticket({
                number: 3119,
                type: "sf-task",
                title: "Hide the key",
                closes: true,
                parent: above({ number: 3060 }),
            });
            const view = place(alone, {
                facts: facts({ closing: [3119], ticket: 3069, tickets: [alone, other] }),
                closed: [other],
                tickets: [alone, other],
            });
            expect(view.levels.map((l) => [l.word, l.depth, l.also])).toEqual([
                ["Ticket #3069", 0, undefined],
                ["PR #3086", 1, undefined],
                ["Ticket #3119", 0, "Also:"],
            ]);
        });

        it("tells what the merge leaves of both, after the pull request", () => {
            expect(both().end).toBe("The merge finishes ticket #3200. Ticket #3069 stays open.");
            expect(both(fr).end).toBe("La fusion termine le ticket #3200. Le ticket #3069 reste ouvert.");
        });

        it("shows no parts bar: the tickets are the parts here", () => {
            expect(both().parts).toBeUndefined();
        });
    });

    it("says there is no ticket, and what the merge closes, only once GitHub's read says so", () => {
        const f = facts({ closing: [], ticket: undefined, tickets: [], ticketsread: false });
        const view = place(undefined, { facts: f });
        expect(lines(view)).toEqual([
            ["none", "No ticket", "", "", 0, false],
            ["pr", "PR #3086", "Put the logo on the PDF", "", 1, true],
        ]);
        expect(view.end).toBe("This pull request is linked to no ticket: the merge closes none.");
    });

    it("never tells a ticket that could not be read as absent", () => {
        const view = place(undefined, { facts: null });
        expect(view.levels.map((l) => l.kind)).toEqual(["pr"]);
        expect(view.end).toBe("");
        const unread = place(undefined, {
            facts: facts({ closing: [], ticket: 3069, tickets: [], ticketsread: false }),
        });
        expect(unread.levels.map((l) => l.kind)).toEqual(["pr"]);
        expect(unread.end).toBe("");
    });
});
