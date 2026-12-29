// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from "vitest";
import { translate } from "../i18n/i18n-core";
import type { ExplainFacts, ExplainParent, ExplainTicket } from "./review-explain-facts";
import type { PrExplanation } from "./review-explanation";
import {
    buildExplanation,
    ExplainInput,
    kindOfBranch,
    kindOfType,
    partOf,
    plainGoal,
    ticketsOf,
} from "./review-explanation-model";
import type { Translate } from "./review-stepper";

const en: Translate = (key, vars) => translate("en", key, vars);
const fr: Translate = (key, vars) => translate("fr", key, vars);

function facts(over: Partial<ExplainFacts> = {}): ExplainFacts {
    return {
        number: 415,
        title: "Put the logo on the PDF",
        state: "open",
        headoid: "a".repeat(40),
        headref: "feature/414-pdf-logo",
        baseref: "develop",
        files: 3,
        additions: 71,
        deletions: 6,
        top: [
            { path: "server/invoices/invoice-pdf.ts", additions: 24, deletions: 5 },
            { path: "server/invoices/template.html", additions: 11, deletions: 1 },
        ],
        closing: [414],
        ticket: 414,
        tickets: [],
        ticketsread: true,
        ...over,
    };
}

function ticket(over: Partial<ExplainTicket> = {}): ExplainTicket {
    return { number: 414, title: "PDF logo", state: "open", type: "sf-task", closes: true, ...over };
}

const parent: ExplainParent = {
    number: 410,
    title: "Export invoices to PDF",
    url: "https://example.invalid/o/r/issues/410",
    state: "open",
    type: "sf-story",
    parts: [
        { number: 413, state: "closed", type: "sf-task" },
        { number: 414, state: "open", type: "sf-task" },
        { number: 416, state: "open", type: "sf-task" },
    ],
};

function input(over: Partial<ExplainInput> = {}): ExplainInput {
    return {
        prNumber: 415,
        prTitle: "Put the logo on the PDF",
        headref: "feature/414-pdf-logo",
        facts: facts({ tickets: [ticket({ parent })] }),
        explanation: null,
        agent: "Augustin",
        canAsk: true,
        explainOn: true,
        language: "French",
        ...over,
    };
}

const ready: PrExplanation = {
    state: "ready",
    lang: "en",
    title: "Your logo shows on the PDFs",
    goal: "Give the exported invoices your company's image.",
    done: "The logo chosen in the settings is placed at the top of every page.",
    tech: { approach: "The logo is read once.", tests: "3 tests added.", left: "" },
};

describe("the kind of a ticket", () => {
    it.each([
        ["sf-issue", "fix"],
        ["Bug", "fix"],
        ["sf-story", "feature"],
        ["Feature", "feature"],
        ["sf-epic", "feature"],
        ["sf-task", "task"],
        ["Chore", "task"],
        ["", ""],
        [undefined, ""],
        ["Initiative", ""],
        ["Issue tracker thing", "fix"],
    ])("%s reads as %s", (type, kind) => {
        expect(kindOfType(type)).toBe(kind);
    });

    it("tells a fix or a feature from a branch that names no ticket", () => {
        expect(kindOfBranch("fix/typo")).toBe("fix");
        expect(kindOfBranch("feature/export")).toBe("feature");
        expect(kindOfBranch("deps/postcss")).toBe("");
        expect(kindOfBranch(undefined)).toBe("");
    });
});

describe("the text of a ticket as a goal", () => {
    it("takes the first paragraph that says something, without markup", () => {
        const body =
            "<!-- note -->\n## Context\n\nGive **invoices** a [logo](https://x.invalid).\nSecond line.\n\n## Done when\n- a thing";
        expect(plainGoal(body)).toBe("Give invoices a logo. Second line.");
    });

    it("skips fences, rules and tables, and a list item loses its bullet", () => {
        expect(plainGoal("```\ncode\n```\n---\n| a | b |\n- [ ] check the invoice")).toBe("check the invoice");
    });

    it("cuts a long text on a word and says so", () => {
        const cut = plainGoal(`${"word ".repeat(100)}`, 40);
        expect(cut.endsWith("…")).toBe(true);
        expect(cut.length).toBeLessThanOrEqual(41);
        expect(cut).not.toMatch(/wor…$/);
    });

    it("is empty for nothing", () => {
        expect(plainGoal(undefined)).toBe("");
        expect(plainGoal("## Only a heading")).toBe("");
    });

    it("keeps markup as text: nothing is interpreted", () => {
        expect(plainGoal("<img src=x onerror=alert(1)> shows")).toBe("shows");
    });
});

describe("the place of a ticket among the parts of its parent", () => {
    it("counts the position and the total", () => {
        const place = partOf(ticket({ parent }));
        expect(place?.n).toBe(2);
        expect(place?.m).toBe(3);
        expect(place?.parent.number).toBe(410);
    });

    it("uses GitHub's total when more parts exist than were read", () => {
        expect(partOf(ticket({ parent: { ...parent, total: 60 } }))?.m).toBe(60);
    });

    it("knows no position for a ticket the read did not list", () => {
        const place = partOf(ticket({ number: 999, parent }));
        expect(place?.n).toBeUndefined();
        expect(place?.m).toBe(3);
    });

    it("does not read an Epic as a ticket delivered in parts", () => {
        expect(partOf(ticket({ parent: { ...parent, type: "sf-epic" } }))).toBeUndefined();
        expect(partOf(ticket())).toBeUndefined();
    });
});

describe("Explanation for each shape of ticket", () => {
    const lines = (view: ReturnType<typeof buildExplanation>) =>
        view.place.levels.map((l) => [l.word, l.title, l.count, l.me]);

    it("a sub-ticket: its kind, its agent and its place in the parent", () => {
        const view = buildExplanation(en, input());
        expect(view.kind).toBe("subtask");
        expect(view.kindLabel).toBe("Sub-task");
        expect(view.agentText).toBe("by Augustin");
        expect(lines(view)).toEqual([
            ["Ticket #410", "Export invoices to PDF", "", false],
            ["Sub-ticket #414", "PDF logo", "Part 2 of 3", false],
            ["PR #415", "Put the logo on the PDF", "", true],
        ]);
        expect(view.place.levels[0].url).toBe("https://example.invalid/o/r/issues/410");
    });

    it("a fix keeps its kind even when it is a part of a ticket", () => {
        const view = buildExplanation(en, input({ facts: facts({ tickets: [ticket({ type: "sf-issue", parent })] }) }));
        expect(view.kind).toBe("fix");
        expect(view.place.levels.map((l) => l.word)).toEqual(["Ticket #410", "Sub-ticket #414", "PR #415"]);
    });

    it("a story of an Epic reads as a story, under its Epic", () => {
        const epic = { ...parent, type: "sf-epic" };
        const view = buildExplanation(
            en,
            input({ facts: facts({ tickets: [ticket({ type: "sf-story", parent: epic })] }) })
        );
        expect(view.kind).toBe("feature");
        expect(view.kindLabel).toBe("Feature");
        expect(view.place.levels.map((l) => [l.kind, l.word])).toEqual([
            ["epic", "Epic #410"],
            ["ticket", "Ticket #414"],
            ["pr", "PR #415"],
        ]);
    });

    it("a task with no parent is a task, with two lines in its place", () => {
        const view = buildExplanation(en, input({ facts: facts({ tickets: [ticket()] }) }));
        expect(view.kind).toBe("task");
        expect(view.place.levels.map((l) => l.word)).toEqual(["Ticket #414", "PR #415"]);
    });

    it("a PR that delivers a part of its ticket says the ticket stays open, and links it", () => {
        const f = facts({
            closing: [],
            ticket: 410,
            tickets: [ticket({ number: 410, title: "Export", url: "u410", type: "sf-story", closes: false })],
        });
        const view = buildExplanation(en, input({ facts: f }));
        expect(view.kind).toBe("feature");
        expect(view.place.levels[0]).toMatchObject({ word: "Ticket #410", title: "Export", url: "u410" });
        expect(view.place.end).toBe("This pull request does not finish Ticket #410: it stays open after the merge.");
    });

    it("a PR that closes several tickets draws the first with the PR, then the others one per line, flat (#3141 review)", () => {
        const f = facts({
            closing: [419, 420],
            ticket: 419,
            tickets: [
                ticket({ number: 419, title: "Dates follow the language", type: "sf-issue" }),
                ticket({ number: 420, title: "Hours are the same on each screen", type: "sf-issue" }),
            ],
        });
        const view = buildExplanation(en, input({ facts: f }));
        expect(view.kind).toBe("fix");
        expect(view.place.levels.map((l) => [l.word, l.title, l.depth, l.also])).toEqual([
            ["Ticket #419", "Dates follow the language", 0, undefined],
            ["PR #415", "Put the logo on the PDF", 1, undefined],
            ["Ticket #420", "Hours are the same on each screen", 0, "Also:"],
        ]);
        expect(view.place.end).toBe("The merge finishes tickets #419 and #420.");
    });

    it("a PR for two tickets that closes only one lists both and says the other stays open", () => {
        const f = facts({
            closing: [419],
            ticket: 419,
            tickets: [
                ticket({ number: 419, title: "Dates follow the language", type: "sf-issue" }),
                ticket({ number: 420, title: "Hours are the same on each screen", type: "sf-issue", closes: false }),
            ],
        });
        const view = buildExplanation(en, input({ facts: f }));
        expect(view.place.levels.map((l) => l.word)).toEqual(["Ticket #419", "PR #415", "Ticket #420"]);
        expect(view.place.end).toBe("The merge finishes ticket #419. Ticket #420 stays open.");
    });

    it("a PR for a part of a ticket that also closes another ticket keeps the part under its ticket (#3141 review)", () => {
        const f = facts({
            closing: [419],
            ticket: 414,
            tickets: [
                ticket({ closes: false, parent }),
                ticket({ number: 419, title: "Dates follow the language", type: "sf-issue" }),
            ],
        });
        const view = buildExplanation(en, input({ facts: f }));
        expect(view.place.levels.map((l) => [l.word, l.count, l.depth, l.also])).toEqual([
            ["Ticket #410", "", 0, undefined],
            ["Sub-ticket #414", "Part 2 of 3", 1, undefined],
            ["PR #415", "", 2, undefined],
            ["Ticket #419", "", 0, "Also:"],
        ]);
        expect(view.place.end).toBe("The merge finishes ticket #419. Ticket #414 stays open.");
    });

    it("a PR with no ticket is told from the PR itself", () => {
        const f = facts({
            closing: [],
            ticket: undefined,
            tickets: [],
            ticketsread: false,
            body: "Bumps postcss from 8.5.1 to 8.5.4.",
            headref: "deps/postcss",
        });
        const view = buildExplanation(en, input({ facts: f, headref: "deps/postcss", prTitle: "Bump postcss" }));
        expect(view.kind).toBe("change");
        expect(view.place.levels.map((l) => [l.kind, l.word])).toEqual([
            ["none", "No ticket"],
            ["pr", "PR #415"],
        ]);
        expect(view.title).toBe("Bump postcss");
        expect(view.goal).toBe("Bumps postcss from 8.5.1 to 8.5.4.");
        expect(view.note?.code).toBe("prtext");
    });

    it("a fix branch with no ticket reads as a fix", () => {
        const f = facts({ closing: [], ticket: undefined, tickets: [], ticketsread: false });
        expect(buildExplanation(en, input({ facts: f, headref: "fix/typo" })).kind).toBe("fix");
    });

    it("a type the project names its own way, or none, reads as the word Ticket", () => {
        const own = buildExplanation(en, input({ facts: facts({ tickets: [ticket({ type: "Initiative" })] }) }));
        expect(own.kindLabel).toBe("Ticket");
        const none = buildExplanation(en, input({ facts: facts({ tickets: [ticket({ type: undefined })] }) }));
        expect(none.kind).toBe("ticket");
        expect(none.kindLabel).toBe("Ticket");
    });

    it("has no agent text when no agent signed the PR", () => {
        expect(buildExplanation(en, input({ agent: "" })).agentText).toBe("");
    });

    it("says its words in French through the same keys", () => {
        const view = buildExplanation(fr, input());
        expect(view.kindLabel).toBe("Sous-tâche");
        expect(view.place.levels.map((l) => [l.word, l.count])).toEqual([
            ["Ticket #410", ""],
            ["Sous-tâche #414", "Partie 2 sur 3"],
            ["PR #415", ""],
        ]);
        expect(view.agentText).toBe("par Augustin");
        expect(
            buildExplanation(
                fr,
                input({ facts: facts({ closing: [], tickets: [], ticketsread: false, ticket: undefined }) })
            ).place.levels[0].word
        ).toBe("Sans ticket");
    });
});

describe("where the words of the step come from", () => {
    it("uses the agent's text once it is written, and shows no note", () => {
        const view = buildExplanation(en, input({ explanation: ready }));
        expect(view.title).toBe("Your logo shows on the PDFs");
        expect(view.goal).toBe("Give the exported invoices your company's image.");
        expect(view.done).toBe("The logo chosen in the settings is placed at the top of every page.");
        expect(view.note).toBeUndefined();
        expect(view.tech.map((r) => [r.id, r.label, r.text])).toEqual([
            ["approach", "Approach", "The logo is read once."],
            ["tests", "Tests", "3 tests added."],
        ]);
    });

    it("an absent field shows no row and an empty one neither", () => {
        const view = buildExplanation(
            en,
            input({ explanation: { ...ready, tech: { cause: " ", fix: "One module." } } })
        );
        expect(view.tech.map((r) => r.id)).toEqual(["fix"]);
        expect(buildExplanation(en, input({ explanation: { ...ready, tech: undefined } })).tech).toEqual([]);
    });

    it("without an explanation it shows the ticket's own text and offers to explain", () => {
        const f = facts({ tickets: [ticket({ body: "## Context\n\nThe PDFs carry no logo yet.", parent })] });
        const view = buildExplanation(en, input({ facts: f }));
        expect(view.title).toBe("PDF logo");
        expect(view.goal).toBe("The PDFs carry no logo yet.");
        expect(view.done).toBe("");
        expect(view.tech).toEqual([]);
        expect(view.note).toEqual({
            code: "none",
            text: "The explanation is not written yet: here is the ticket's text.",
            ask: "Explain in French",
            tip: `${en("review.validate.note.sends")} ${en("review.validate.note.sendsOff")}`,
        });
        expect(view.note.tip).toContain("coding agent");
    });

    // #3140 review finding 4: the tips say that the titles of the ticket's other parts go too and that the files that usually
    // hold secrets stay out, and tell where to turn the writing off only while it is on.
    it("tells in its tips what is sent, the other parts and the files left out included, and where to turn it off only while it is on", () => {
        for (const on of [true, false]) {
            const view = buildExplanation(en, input({ explainOn: on, explanation: ready }));
            const byline = view.bylineTip;
            const note = buildExplanation(en, input({ explainOn: on })).note.tip;
            for (const tip of [byline, note]) {
                expect(tip).toContain("titles of");
                expect(tip).toContain("other parts");
                expect(tip).toContain("the files that usually hold secrets");
                expect(tip).toContain("coding agent");
                expect(tip.includes("Settings \u203a Agents \u203a Code review"), `on ${on}: ${tip}`).toBe(on);
            }
        }
        const off = buildExplanation(en, input({ explainOn: false, explanation: ready }));
        expect(off.bylineTip).toBe(en("review.validate.bylineTip"));
        expect(buildExplanation(en, input({ explainOn: false })).note.tip).toBe(en("review.validate.note.sends"));
    });

    it("offers no button when nothing can write it", () => {
        expect(buildExplanation(en, input({ canAsk: false })).note?.ask).toBe("");
    });

    it("while it is written, it says so and offers nothing to click", () => {
        const view = buildExplanation(en, input({ explanation: { state: "writing" } }));
        expect(view.note?.code).toBe("writing");
        expect(view.note?.ask).toBe("");
        expect(view.title).toBe("PDF logo");
    });

    it("after a failure it says so in one sentence and offers to try again", () => {
        const view = buildExplanation(en, input({ explanation: { state: "failed", retry: true } }));
        expect(view.note).toMatchObject({ code: "failed", ask: "Try again" });
    });

    it("offers to try again after a failure that is final too: a click tries again, whatever it was", () => {
        const view = buildExplanation(
            en,
            input({ explanation: { state: "failed", reason: "toolarge", retry: false } })
        );
        expect(view.note).toMatchObject({ code: "failed", ask: "Try again" });
        expect(view.note.tip).toBe(`${en("review.validate.note.sends")} ${en("review.validate.note.sendsOff")}`);
    });

    it("names the commit a text was written for when the window shows another one", () => {
        const head = "b".repeat(40);
        const other = buildExplanation(en, input({ headoid: "a".repeat(40), explanation: { ...ready, head } }));
        expect(other.note).toMatchObject({ code: "stale", ask: "Explain again in French" });
        expect(other.note.text).toBe("The code or the ticket changed since this explanation.");
        expect(other.note.about).toBe("Written for commit bbbbbbb.");
        expect(other.note.about).not.toContain(head);
        const same = buildExplanation(en, input({ headoid: head, explanation: { ...ready, head } }));
        expect(same.note).toBeUndefined();
        const unknown = buildExplanation(en, input({ explanation: { ...ready, head } }));
        expect(unknown.note).toBeUndefined();
    });

    it("with no agent that can write it, it says so and offers nothing", () => {
        const view = buildExplanation(en, input({ explanation: { state: "noagent" } }));
        expect(view.note).toMatchObject({ code: "noagent", ask: "" });
    });

    it("an explanation written for a former head shows as such and can be asked again", () => {
        const view = buildExplanation(en, input({ explanation: { ...ready, stale: true } }));
        expect(view.title).toBe("Your logo shows on the PDFs");
        expect(view.note).toMatchObject({ code: "stale", ask: "Explain again in French" });
    });

    it("keeps the agent's text for a field it wrote and the ticket's for one it did not", () => {
        const view = buildExplanation(en, input({ explanation: { state: "ready", title: "A title" } }));
        expect(view.title).toBe("A title");
        expect(view.goal).toBe("");
    });

    it("falls back to the PR's title when the ticket has none", () => {
        const f = facts({ tickets: [ticket({ title: undefined })] });
        expect(buildExplanation(en, input({ facts: f })).title).toBe("Put the logo on the PDF");
    });

    it("shows text as text: a title with markup stays a plain string", () => {
        const view = buildExplanation(en, input({ explanation: { ...ready, title: "<b>x</b>" } }));
        expect(view.title).toBe("<b>x</b>");
    });
});

describe("the size and the files come from GitHub", () => {
    it("counts the files and the lines, and names how many are not listed", () => {
        const view = buildExplanation(en, input());
        expect(view.size).toMatchObject({ files: 3, additions: 71, deletions: 6, text: "3 files" });
        expect(view.files).toHaveLength(2);
        expect(view.more).toBe(1);
        expect(view.moreText).toBe("and 1 other, in the review");
        expect(buildExplanation(fr, input()).moreText).toBe("et 1 autre, dans la revue");
    });

    it("names no file left out when all are listed", () => {
        const view = buildExplanation(en, input({ facts: facts({ files: 2, tickets: [ticket()] }) }));
        expect(view.more).toBe(0);
        expect(view.moreText).toBe("");
    });

    it("is not there while the facts are being read, and never comes from the explanation", () => {
        const view = buildExplanation(en, input({ facts: null, explanation: ready }));
        expect(view.reading).toBe(true);
        expect(view.size).toBeUndefined();
        expect(view.files).toEqual([]);
    });

    it("uses what the Integration panel read while the facts are not there", () => {
        const view = buildExplanation(
            en,
            input({ facts: null, panel: { number: 414, title: "PDF logo", url: "u", closes: false, type: "sf-story" } })
        );
        expect(view.kind).toBe("feature");
        expect(view.place.levels.map((l) => l.word)).toEqual(["Ticket #414", "PR #415"]);
        expect(view.place.end).toContain("Ticket #414");
    });

    it("keeps the panel's ticket when GitHub did not answer for the tickets", () => {
        const view = buildExplanation(
            en,
            input({
                facts: facts({ ticketsread: false, tickets: [] }),
                panel: { number: 414, title: "From the panel", type: "sf-issue" },
            })
        );
        expect(view.kind).toBe("fix");
        expect(view.title).toBe("From the panel");
    });
});

describe("which references make a ticket one the pull request is for (#3141 review)", () => {
    const body = "See #99 and #98.\n\nRelated to #97, part of #96, refs #95.";
    const words = (over: Partial<ExplainInput>) =>
        JSON.stringify(buildExplanation(en, input(over)).place.levels.map((level) => level.word));

    it("are the ticket of the row and the ones GitHub's read gives, never a number found in the text", () => {
        const read = facts({ body, closing: [414], tickets: [ticket({ parent })] });
        expect(ticketsOf(read, undefined).map((tk) => tk.number)).toEqual([414]);
        expect(words({ facts: read })).toContain("#414");
        expect(words({ facts: read })).not.toMatch(/#9[5-9]/);
        expect(buildExplanation(en, input({ facts: read })).place.end).toBe("The merge finishes sub-ticket #414.");
    });

    it("are the row's alone while the read has not answered, whatever the text says", () => {
        const unread = facts({ body, closing: [], ticket: undefined, tickets: [], ticketsread: false });
        expect(ticketsOf(unread, { number: 414 }).map((tk) => tk.number)).toEqual([414]);
        expect(ticketsOf(unread, undefined)).toEqual([]);
    });

    it("make the several-tickets shape only when the read gives several", () => {
        const one = facts({ body, closing: [414], tickets: [ticket()] });
        const two = facts({ body, closing: [414, 420], tickets: [ticket(), ticket({ number: 420 })] });
        expect(buildExplanation(en, input({ facts: one })).place.end).toBe("The merge finishes ticket #414.");
        expect(buildExplanation(en, input({ facts: two })).place.end).toBe("The merge finishes tickets #414 and #420.");
    });
});

describe("what the merge leaves to the ticket (#3137)", () => {
    const fate = (over: Partial<ExplainInput>, t = en) => buildExplanation(t, input(over)).place.end;

    it("says a ticket the pull request does not finish stays open, a part of a bigger one included", () => {
        const open = "This pull request does not finish Ticket #414: it stays open after the merge.";
        expect(fate({ facts: facts({ closing: [], tickets: [ticket({ closes: false })] }) })).toBe(open);
        expect(fate({ facts: facts({ closing: [], tickets: [ticket({ closes: false, parent })] }) })).toBe(open);
        expect(fate({ facts: facts({ closing: [], tickets: [ticket()] }) }, fr)).toBe(
            "Cette PR ne termine pas le ticket #414\u00a0: il restera ouvert après la fusion."
        );
    });

    it("says it when the pull request has no ticket", () => {
        const none = facts({ closing: [], ticket: undefined, tickets: [], ticketsread: false });
        expect(fate({ facts: none })).toBe("This pull request is linked to no ticket: the merge closes none.");
    });

    it("says the merge finishes a ticket it closes, and nothing of one closed already", () => {
        expect(fate({})).toBe("The merge finishes sub-ticket #414.");
        expect(fate({ facts: facts({ tickets: [ticket()] }) })).toBe("The merge finishes ticket #414.");
        expect(fate({ facts: facts({ closing: [], tickets: [ticket({ state: "closed" })] }) })).toBe("");
    });

    it("says which of several tickets the merge finishes, in both languages", () => {
        const two = [ticket(), ticket({ number: 420 })];
        expect(fate({ facts: facts({ closing: [414, 420], tickets: two }) })).toBe(
            "The merge finishes tickets #414 and #420."
        );
        expect(fate({ facts: facts({ closing: [414, 420], tickets: two }) }, fr)).toBe(
            "La fusion termine les tickets #414 et #420."
        );
        expect(fate({ facts: facts({ closing: [414], tickets: two }) }, fr)).toBe(
            "La fusion termine le ticket #414. Le ticket #420 reste ouvert."
        );
        expect(fate({ facts: facts({ closing: [], tickets: two }) })).toBe("The merge finishes none of these tickets.");
    });

    it("never tells a ticket that could not be read as absent", () => {
        expect(fate({ facts: null })).toBe("");
        expect(fate({ facts: facts({ closing: [], ticket: 414, tickets: [], ticketsread: false }) })).toBe("");
        expect(fate({ facts: null, panel: { number: 414 } })).toBe("");
    });
});
