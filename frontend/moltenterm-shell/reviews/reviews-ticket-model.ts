// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// A ticket and its parts in the Integration panel (FR-REV-037, DS-REV-020): each part of a ticket family
// (reviews-ticket-families.ts) with its state, and what each section lists of a ticket. In progress shows the whole
// ticket, read only; Ready to merge shows its ready parts, each with its own Validate; Needs you shows its parts that
// need the developer, each with its action. Pure, so the sections, the counts and the cards read the same parts.

import type { AgentStatesData } from "../agent-state-model";
import { phrase, type Phrase } from "../i18n/phrase";
import { duration } from "../time-format";
import type { CardState, CardTurn } from "./reviews-card-model";
import type { ReviewPr } from "./reviews-model";
import type { FamilyMember, TicketFamily } from "./reviews-ticket-families";
import { ticketAgent, type AgentBarFacts, type UpcomingAnswer } from "./reviews-upcoming-model";

export { groupedPrNumbers, ticketFamilies } from "./reviews-ticket-families";

export type PartState = "merged" | "ready" | "running" | "missing" | "todo";

// The parts are listed merged, ready, started, to do (FR-REV-037 AC1). A part that misses something and a part an agent
// works on are both started: the mockup lists them in the order they were read, not one state before the other.
const PartRanks: Record<PartState, number> = { merged: 0, ready: 1, missing: 2, running: 2, todo: 3 };

// A grouped pull request that only waits for an agent is in the ticket's In progress card, not in "With the agents" (the
// ticket's card is whole there): its turn reads In progress.
export function partTurn(card: CardState): CardTurn {
    return card.turn === "agents" ? "waiting" : card.turn;
}

// partCard: the card of a pull request that is a part of a ticket. Ready to merge is the only section with a merge
// action (AC3): a part that is not ready carries none, not even in its "…" menu, where a card of a pull request alone
// keeps today's "Validate anyway".
export function partCard(card: CardState): CardState {
    const turn = partTurn(card);
    if (turn === "ready") {
        return turn === card.turn ? card : { ...card, turn };
    }
    const merges = (a: CardState["primary"]) => a?.id === "validate";
    return {
        ...card,
        turn,
        primary: merges(card.primary) ? null : card.primary,
        menu: card.menu.filter((a) => !merges(a)),
    };
}

// The one fact of a part's CI the row repeats from the card.
export type PartCi = { text: Phrase; tone: "ok" | "soft" | "bad" | "muted" | "running" };

export type TicketPart = {
    key: string;
    kind: "task" | "pr";
    number: number;
    url: string;
    title: string;
    state: PartState;
    pr?: ReviewPr;
    // The pull request the row names: the open one, else the merged one.
    prNumber?: number;
    prUrl?: string;
    draft?: boolean;
    // What the row says of its state, worded by the caller; what is missing starts with "Missing:".
    text: Phrase;
    ci?: PartCi;
    // The agent at work on the part's branch when it has no pull request yet.
    agent?: AgentBarFacts;
};

export type TicketGroup = {
    key: string;
    ticket: number;
    title: string;
    url: string;
    by: "tasks" | "prs";
    parts: TicketPart[];
    // What the ticket counts as its parts (countedParts) and the sub-tickets GitHub counts beyond the ones read: the same
    // number for the card's heading and for the place a window draws.
    total: number;
};

// The parts a ticket's heading counts, ranks and tells apart: its sub-tickets when it is delivered by them, else its pull
// requests. A second pull request of a sub-ticket, or one of the ticket itself, is a row of the card and never one more
// part (FR-REV-037), so "3 parts" never counts a pull request as a sub-ticket.
export function countedParts(group: Pick<TicketGroup, "by" | "parts">): TicketPart[] {
    return group.by === "tasks" ? group.parts.filter((p) => p.kind === "task") : group.parts;
}

// How many of a section's rows are counted parts of the ticket, each part once: a sub-ticket's second pull request is the
// part its first one is, and a pull request of the ticket itself is none.
export function countedIn(group: Pick<TicketGroup, "by" | "parts">, rows: readonly TicketPart[]): number {
    if (group.by !== "tasks") {
        return rows.length;
    }
    const subs = subTickets(group);
    return new Set(rows.map((row) => subOf(subs, row)).filter((sub) => sub != null)).size;
}

function subTickets(group: Pick<TicketGroup, "parts">): Set<number> {
    return new Set(group.parts.filter((p) => p.kind === "task").map((p) => p.number));
}

// The sub-ticket a row is a part of: itself, or the one its pull request is for. A pull request of the ticket itself is
// none.
function subOf(subs: ReadonlySet<number>, row: TicketPart): number | undefined {
    const sub = row.kind === "task" ? row.number : row.pr?.ticket;
    return sub != null && subs.has(sub) ? sub : undefined;
}

// partStateOf: what a pull request's row says of the part. Ready is the card's own turn (not a draft, no conflict, the
// required checks green on the current head, no change requested, no thread open, nothing at work on that pull request,
// reviews-card-model.ts), so the row and the card never disagree; something that runs is running; the rest misses
// something.
export function partStateOf(card: CardState): PartState {
    if (card.turn === "ready") {
        return "ready";
    }
    return card.works ? "running" : "missing";
}

// The row's words for a pull request's card: its sentence when it is ready, what runs when something does, what is
// missing otherwise (a thread to settle is worded "Missing: …", the others say what holds the pull request).
function partText(state: PartState, card: CardState): Phrase {
    if (state === "running" && card.status.running) {
        return card.status.line;
    }
    if (state === "missing" && (card.kind === "threads-open" || card.kind === "threads-unread")) {
        return phrase("reviews.part.missing", { what: card.sentence });
    }
    return card.sentence;
}

function ciOf(card: CardState): PartCi {
    const fact = card.facts.find((f) => f.id === "ci");
    return fact == null ? undefined : { text: fact.text, tone: fact.tone };
}

// What the parts need besides the cards: the agents' placement and states, the minute clock and the heads of the open
// pull requests (a sub-agent on another open pull request's branch works on that part, not on this one).
export type PartsContext = {
    upcoming: UpcomingAnswer;
    states: AgentStatesData;
    now: number;
    prBranches?: ReadonlySet<string>;
};

// A sub-ticket with no pull request yet is started when a branch of it exists: pushed work an agent stopped on has its
// row in Upcoming, with Resume, and the part says so instead of "To do".
function startedTicket(ctx: PartsContext, ticket: number): boolean {
    return (ctx.upcoming?.branches ?? []).some((b) => b.ticket === ticket);
}

function partOf(member: FamilyMember, cards: Record<number, CardState>, ctx: PartsContext): TicketPart {
    const base = { key: member.key, kind: member.kind, number: member.number, url: member.url, title: member.title };
    if (member.open != null) {
        const card = cards[member.open.number];
        const state: PartState = card == null ? "missing" : partStateOf(card);
        return {
            ...base,
            state,
            pr: member.open,
            prNumber: member.open.number,
            prUrl: member.open.url,
            draft: member.open.draft,
            text: card == null ? phrase("reviews.part.todo") : partText(state, card),
            ci: card == null ? undefined : ciOf(card),
        };
    }
    if (member.merged != null || member.closed) {
        return {
            ...base,
            state: "merged",
            prNumber: member.merged?.number,
            prUrl: member.merged?.url,
            text: phrase(member.merged != null ? "reviews.part.merged" : "reviews.part.closed"),
        };
    }
    const agent = ticketAgent(ctx.upcoming, ctx.states, member.number, ctx.prBranches)?.agent;
    if (agent != null) {
        const since = agent.kind === "background" ? 0 : agent.since;
        const name = phrase("reviews.card.name", { name: agent.name });
        return {
            ...base,
            state: "running",
            agent,
            text:
                since > 0 && ctx.now > since
                    ? phrase("reviews.card.status.agentSince", { name, elapsed: duration(ctx.now - since, "coarse") })
                    : phrase("reviews.card.status.agent", { name }),
        };
    }
    if (startedTicket(ctx, member.number)) {
        return { ...base, state: "missing", text: phrase("reviews.part.started") };
    }
    return { ...base, state: "todo", text: phrase("reviews.part.todo") };
}

// ticketGroups: the families with their parts' states, the parts in the order merged, ready, started, to do and as they
// were read inside a rank.
export function ticketGroups(
    families: readonly TicketFamily[],
    cards: Record<number, CardState>,
    ctx: PartsContext
): TicketGroup[] {
    return families.map((f) => {
        const parts = f.members
            .map((m, i) => ({ p: partOf(m, cards, ctx), i }))
            .sort((a, b) => PartRanks[a.p.state] - PartRanks[b.p.state] || a.i - b.i)
            .map((x) => x.p);
        return {
            key: `ticket:${f.ticket}`,
            ticket: f.ticket,
            title: f.title,
            url: f.url,
            by: f.by,
            parts,
            total: countedParts({ by: f.by, parts }).length + f.unread,
        };
    });
}

// The section a part's row is listed in: its pull request's own turn, where the merge action or the developer's action
// lives; the parts that are merged, to do or run by an agent without a pull request are in In progress only.
export function partHome(part: TicketPart, cards: Record<number, CardState>): CardTurn {
    if (part.pr == null) {
        return "waiting";
    }
    const card = cards[part.pr.number];
    return card == null ? "waiting" : partTurn(card);
}

// A ticket in a section: its card with the parts that section shows.
export type TicketEntry = { kind: "ticket"; key: string; group: TicketGroup; parts: TicketPart[] };

export type PrEntry = { kind: "pr"; key: string; pr: ReviewPr };

export type SectionEntry = PrEntry | TicketEntry;

// sectionEntries: what a section lists, in the order of its pull requests. In progress holds every ticket whole and
// read only; Ready to merge and Needs you hold a ticket by its parts that are there; each pull request not in a ticket
// is a card of its own.
export function sectionEntries(
    turn: CardTurn,
    prs: readonly ReviewPr[],
    groups: readonly TicketGroup[],
    cards: Record<number, CardState>
): SectionEntry[] {
    const groupOf = new Map<number, TicketGroup>();
    for (const g of groups) {
        for (const p of g.parts) {
            if (p.pr != null) {
                groupOf.set(p.pr.number, g);
            }
        }
    }
    const listedHere = new Set(prs.map((pr) => pr.number));
    const entries: SectionEntry[] = [];
    const seen = new Set<string>();
    const add = (g: TicketGroup) => {
        if (seen.has(g.key)) {
            return;
        }
        const parts =
            turn === "waiting"
                ? g.parts
                : g.parts.filter((p) => p.pr != null && listedHere.has(p.pr.number) && partHome(p, cards) === turn);
        if (parts.length === 0) {
            return;
        }
        seen.add(g.key);
        entries.push({ kind: "ticket", key: g.key, group: g, parts });
    };
    for (const pr of prs) {
        const g = groupOf.get(pr.number);
        if (g == null) {
            entries.push({ kind: "pr", key: `pr:${pr.number}`, pr });
            continue;
        }
        add(g);
    }
    if (turn === "waiting") {
        groups.forEach(add);
    }
    return entries;
}

// The pull requests of an entry that are listed in its section: the row each of them is, with its number on it.
export function entryPrs(
    entry: SectionEntry,
    turn: CardTurn,
    cards: Record<number, CardState>,
    listed: ReadonlySet<number>
): ReviewPr[] {
    if (entry.kind === "pr") {
        return [entry.pr];
    }
    return entry.parts
        .filter((p) => p.pr != null && listed.has(p.pr.number) && partHome(p, cards) === turn)
        .map((p) => p.pr);
}

// What the section counts: the pull requests of Ready to merge and Needs you (each one once, whatever its ticket), the
// cards of In progress and With the agents (a ticket counts once).
export function sectionCount(turn: CardTurn, entries: readonly SectionEntry[], prs: readonly ReviewPr[]): number {
    return turn === "waiting" || turn === "agents" ? entries.length : prs.length;
}

// The numbers of the parts a ticket card says in its heading.
export type PartTally = { merged: number; ready: number; running: number; total: number; shown: number };

export function partTally(group: TicketGroup): PartTally {
    const counted = countedParts(group);
    const merged = counted.filter((p) => p.state === "merged").length;
    // A sub-ticket is ready or running when any of its pull requests is, and a pull request of the ticket itself that is
    // ready or running is still said, so a heading never denies a row it stands over.
    const subs = group.by === "tasks" ? subTickets(group) : new Set<number>();
    const count = (state: PartState) =>
        new Set(group.parts.filter((p) => p.state === state).map((p) => subOf(subs, p) ?? p.key)).size;
    return { merged, ready: count("ready"), running: count("running"), total: group.total, shown: counted.length };
}

// The ticket entries' parts that are ready: their pull requests wait in Ready to merge.
export function readyParts(entries: readonly SectionEntry[]): number {
    return entries.reduce(
        (sum, e) => sum + (e.kind === "ticket" ? e.parts.filter((p) => p.state === "ready").length : 0),
        0
    );
}

// Whether something runs in an entry: a pull request's card, or one of the ticket's parts.
export function entryWorks(entry: SectionEntry, cards: Record<number, CardState>): boolean {
    if (entry.kind === "pr") {
        return cards[entry.pr.number]?.works === true;
    }
    return entry.parts.some((p) => p.state === "running");
}
