// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// FR-REV-037, DS-REV-020: a ticket delivered in several parts is one card of flat part rows. In progress reads it
// whole and offers no merge action; Ready to merge holds its ready part with Validate on the part's own row; a word
// stands before every number and the numbers are links. Synthetic tickets only.

import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { setTestMatrix } from "../agent-info/agent-features-fixture";
import { I18nModel } from "../i18n/i18n";
import type { CardTurn } from "./reviews-card-model";
import { PartSummaryRow, TicketCard } from "./reviews-ticket-card";
import { answerOf, mockupAnswer, pr, sectionsOf, ticket } from "./reviews-ticket-fixture";
import { partHome, type SectionEntry, type TicketEntry } from "./reviews-ticket-model";
import { ReviewRow } from "./reviews-view";

setTestMatrix();

const Shown = sectionsOf(mockupAnswer());

function ticketIn(turn: CardTurn): TicketEntry {
    const entry = (Shown.entries[turn] as SectionEntry[]).find((e) => e.kind === "ticket");
    return entry as TicketEntry;
}

function summaryRows(entry: TicketEntry): React.ReactNode {
    return entry.parts.map((part) => (
        <PartSummaryRow
            key={part.key}
            part={part}
            home={part.pr != null && partHome(part, Shown.cards) === "waiting"}
            selected={false}
            marked={false}
            onSelect={() => {}}
            onOpen={() => {}}
        />
    ));
}

function inProgress(): string {
    const entry = ticketIn("waiting");
    return renderToStaticMarkup(
        <TicketCard entry={entry} turn="waiting">
            {summaryRows(entry)}
        </TicketCard>
    );
}

function partRow(turn: CardTurn, number: number): string {
    const entry = ticketIn(turn);
    const part = entry.parts.find((p) => p.pr?.number === number);
    return renderToStaticMarkup(
        <ReviewRow
            pr={part.pr}
            card={Shown.cards[number]}
            part={{ kind: part.kind, number: part.number, url: part.url, title: part.title }}
            selected={false}
            marked={false}
            onSelect={() => {}}
            onOpen={() => {}}
            onValidate={() => {}}
            onAskRebase={async () => null}
            rebaseAsk={null}
            dir="/p"
            repo="acme/app"
        />
    );
}

describe("a ticket in In progress (AC2, AC6, AC8)", () => {
    it("holds every part, in the order merged, ready, missing something, to do, and counts them in its line", () => {
        const html = inProgress();
        const numbers = [...html.matchAll(/data-part="task:(\d+)"/g)].map((m) => Number(m[1]));
        expect(numbers).toEqual([421, 422, 423, 424]);
        expect(html).toContain("1 part merged of 4 · 1 ready");
        expect(html).toContain('data-testid="reviews-ticket"');
    });

    it("offers no merge action, no button but the numbers that are links", () => {
        const html = inProgress();
        expect(html).not.toContain("Validate");
        expect(html).not.toMatch(/molten-btn/);
        expect(html).not.toContain('data-testid="reviews-card-primary"');
        const buttons = [...html.matchAll(/<button[^>]*>/g)].map((m) => m[0]);
        expect(buttons.length).toBeGreaterThan(0);
        expect(buttons.every((b) => /data-link="(ticket|pr)"/.test(b))).toBe(true);
    });

    it("puts a word before every number, and keeps each number a link", () => {
        const html = inProgress();
        expect(html).toContain(">Ticket #420<");
        expect(html).toContain(">Task #421<");
        expect(html).toContain(">Task #424<");
        expect(html).toContain(">PR #430<");
        expect(html).toContain(">PR #431<");
        expect(html).toMatch(/data-link="ticket"[^>]*data-url="https:\/\/github.com\/acme\/app\/issues\/420"/);
        expect(html).toMatch(/data-link="pr"[^>]*data-url="https:\/\/github.com\/acme\/app\/pull\/431"/);
    });

    it("names what is missing from a part, and says a merged part is merged and a part to do is to do", () => {
        const html = inProgress();
        expect(html).toContain("Missing: 1 review thread to settle");
        expect(html).toContain("Merged");
        expect(html).toContain("To do");
        expect(html).toContain("CI 9/9");
    });

    it("shows a title as text, never as markup", () => {
        const entry = ticketIn("waiting");
        entry.group.title = "<img src=x onerror=alert(1)>";
        entry.parts[0].title = "<b>bold</b>";
        const html = inProgress();
        expect(html).not.toContain("<img");
        expect(html).not.toContain("<b>bold</b>");
        expect(html).toContain("&lt;img");
        entry.group.title = "Ticket 420";
        entry.parts[0].title = "Task 421";
    });

    it("gives a pull request's row its number for the keyboard where it is listed, and a part elsewhere none", () => {
        const html = inProgress();
        const tags = [...html.matchAll(/<div[^>]*data-part="task:(\d+)"[^>]*>/g)].map((m) => [m[1], m[0]]);
        const byTask = Object.fromEntries(tags);
        expect(byTask["421"]).not.toContain("data-pr=");
        expect(byTask["422"]).not.toContain("data-pr=");
        expect(byTask["423"]).not.toContain("data-pr=");
        expect(byTask["424"]).not.toContain("data-pr=");
    });
});

describe("a ticket in Ready to merge (AC3)", () => {
    it("holds its ready part alone, with Validate on the part's own row", () => {
        const entry = ticketIn("ready");
        expect(entry.parts.map((p) => p.number)).toEqual([422]);
        const html = partRow("ready", 431);
        expect(html).toContain('data-testid="reviews-card-primary"');
        expect(html).toContain('data-action="validate"');
        expect(html).toContain("Validate");
        expect(html).toContain('data-part="task:422"');
        expect(html).toContain(">Task #422<");
    });

    it("reads its line by its ready parts: 1 part ready of 4", () => {
        const entry = ticketIn("ready");
        const html = renderToStaticMarkup(
            <TicketCard entry={entry} turn="ready">
                {null}
            </TicketCard>
        );
        expect(html).toContain("1 part ready of 4");
        expect(html).toContain(">Ticket #420<");
    });
});

describe("a ticket in Needs you (AC4)", () => {
    it("holds the part that needs the developer, with its action and no merge action", () => {
        const entry = ticketIn("yours");
        expect(entry.parts.map((p) => p.number)).toEqual([423]);
        const html = partRow("yours", 432);
        expect(html).not.toContain('data-action="validate"');
        expect(html).toContain(">Task #423<");
        expect(html).toContain('data-testid="reviews-card-primary"');
    });

    it("reads its line by the parts that need the developer: 1 part needs you of 4", () => {
        const entry = ticketIn("yours");
        const html = renderToStaticMarkup(
            <TicketCard entry={entry} turn="yours">
                {null}
            </TicketCard>
        );
        expect(html).toContain("1 part needs you of 4");
    });
});

describe("a ticket whose sub-ticket has a second pull request (#3141 review)", () => {
    const split = sectionsOf(
        answerOf({
            prs: [pr(501, 101), pr(502, 102), pr(503, 102)],
            ticketparts: [ticket(100, [101, 102])],
        })
    );
    const entry = (turn: CardTurn) =>
        (split.entries[turn] as SectionEntry[]).find((e) => e.kind === "ticket") as TicketEntry;

    it("counts the sub-tickets in its heading, never the three pull requests it lists", () => {
        const heading = (turn: CardTurn) =>
            renderToStaticMarkup(
                <TicketCard entry={entry(turn)} turn={turn}>
                    {null}
                </TicketCard>
            );
        expect(entry("waiting").parts).toHaveLength(3);
        expect(heading("waiting")).toContain("0 parts merged of 2");
        expect(heading("ready")).toContain("2 parts ready of 2");
    });
});

describe("a head line never denies a row it stands over (#3141 review)", () => {
    const Held = { threads: { read: true, unresolved: 1 } };

    function heading(answer: ReturnType<typeof answerOf>, turn: CardTurn): string {
        const shown = sectionsOf(answer);
        const entry = (shown.entries[turn] as SectionEntry[]).find((e) => e.kind === "ticket") as TicketEntry;
        return renderToStaticMarkup(
            <TicketCard entry={entry} turn={turn}>
                {null}
            </TicketCard>
        );
    }

    function state(html: string): string {
        return html.match(/data-testid="reviews-ticket-state"[\s\S]*?<span[^>]*data-tip="([^"]*)"/)[1];
    }

    describe("a ticket of two sub-tickets with a pull request of its own", () => {
        const own = (over = {}) => answerOf({ prs: [pr(501, 100, over)], ticketparts: [ticket(100, [101, 102])] });

        it("reads Ready to merge as the parts of the ticket, not as 0 parts ready of 2", () => {
            expect(state(heading(own(), "ready"))).toBe("Parts of ticket 100");
        });

        it("reads Needs you as the parts of the ticket, not as 0 parts needing you of 2", () => {
            expect(state(heading(own(Held), "yours"))).toBe("Parts of ticket 100");
        });

        it("still says in In progress that one is ready", () => {
            expect(state(heading(own(), "waiting"))).toBe("0 parts merged of 2 · 1 ready");
        });
    });

    describe("a sub-ticket whose second pull request is the one that counts", () => {
        const second = (first: object, next: object) =>
            answerOf({
                prs: [pr(502, 102, first), pr(503, 102, next)],
                ticketparts: [ticket(100, [101, 102])],
            });

        it("counts it ready in In progress when its second pull request is", () => {
            expect(state(heading(second(Held, {}), "waiting"))).toBe("0 parts merged of 2 · 1 ready");
        });

        it("counts it once when both its pull requests are ready", () => {
            expect(state(heading(second({}, {}), "waiting"))).toBe("0 parts merged of 2 · 1 ready");
            expect(state(heading(second({}, {}), "ready"))).toBe("1 part ready of 2");
        });

        it("counts it ready in Ready to merge, and needing the developer in Needs you", () => {
            expect(state(heading(second(Held, {}), "ready"))).toBe("1 part ready of 2");
            expect(state(heading(second({}, Held), "yours"))).toBe("1 part needs you of 2");
        });
    });
});

describe("in French (AC8)", () => {
    beforeAll(() => I18nModel.getInstance().setLanguageSetting("fr"));
    afterAll(() => I18nModel.getInstance().setLanguageSetting("en"));

    it("puts Ticket, Tâche and PR before the numbers, and names what is missing in French", () => {
        const html = inProgress();
        expect(html).toContain(">Ticket #420<");
        expect(html).toContain(">Tâche #421<");
        expect(html).toContain(">PR #431<");
        expect(html).toContain("1 partie fusionnée sur 4 · 1 prête");
        expect(html).toContain("Il manque\u202f: 1 conversation de revue à régler");
    });
});
