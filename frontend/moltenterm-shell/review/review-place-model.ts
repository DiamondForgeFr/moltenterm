// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The place of a pull request in its ticket and its Epic (FR-REV-040 AC-3, DS-REV-021), the pure part: a small tree with one
// line per level that exists and no other, how far each level is, a bar with one mark per part when the ticket is delivered
// in several pull requests, and one sentence that says what the merge leaves. It replaces the former "part" and "fate" lines
// of the Explanation, in the Validate window and in the window a click on a row opens.
//
// What is said comes from GitHub (ExplainFacts: the ticket, its parent and its Epic with their counts) and, for the parts of a
// ticket delivered in several pull requests or in sub-tickets the panel lists, from the Integration panel's own ticket card
// (PlaceFamily), so the two never disagree. A number GitHub did not give is left out, never made up. Every string is text,
// shown as text.

import { isEpicType } from "../reviews/reviews-ticket-families";
import type { ExplainCounts, ExplainFacts, ExplainParent, ExplainTicket } from "./review-explain-facts";
import type { Translate } from "./review-stepper";
import { plural, prRef } from "./review-stepper";

export type PlacePartState = "merged" | "ready" | "running" | "missing" | "todo";

// One part of a ticket the panel's card lists: a sub-ticket (its own number) or a pull request of the ticket.
export type PlaceFamilyPart = {
    key: string;
    kind: "task" | "pr";
    number: number;
    title: string;
    state: PlacePartState;
    draft?: boolean;
    // This pull request's own part.
    mine?: boolean;
};

// What the Integration panel knows of the ticket this pull request is a part of: the parts its ticket card counts, in the
// same order and with the same states (reviews-ticket-model.ts, countedParts). by: the parts are the sub-tickets, or the
// pull requests of a ticket that has no sub-ticket; a second pull request of a sub-ticket is a row of the card, never a part
// here. total counts the parts GitHub knows beyond the ones read.
export type PlaceFamily = {
    ticket: number;
    title: string;
    url?: string;
    by: "tasks" | "prs";
    total: number;
    parts: PlaceFamilyPart[];
};

export type PlaceLevelKind = "epic" | "ticket" | "subtask" | "pr" | "none";

export type PlaceLevel = {
    key: string;
    kind: PlaceLevelKind;
    // "Epic #3067", "Ticket #3069", "PR #3086"; the words "No ticket" for none.
    word: string;
    title: string;
    url?: string;
    // How far it is, at the end of the line: "2 tickets done of 6". "" when unknown.
    count: string;
    // This pull request.
    me: boolean;
    depth: number;
    // The word that introduces a ticket the pull request is also for ("Also:"): the line stands at the left edge, drawn with
    // no connector, so it never reads as a child of the line above it.
    also?: string;
};

export type PlaceMark = "merged" | "me" | "open";

export type PlacePartRow = { key: string; mark: PlaceMark; word: string; title: string; state: string };

// The bar of a ticket delivered in several pull requests and the list it opens.
export type PlaceParts = {
    marks: PlaceMark[];
    rows: PlacePartRow[];
    // The bar told in words, for assistive technology.
    label: string;
    show: string;
    hide: string;
};

export type PlaceView = {
    levels: PlaceLevel[];
    parts?: PlaceParts;
    // What the merge leaves: the ticket done, or still open and what it misses. "" when it is not known.
    end: string;
};

export type PlaceInput = {
    prNumber: number;
    prTitle: string;
    prUrl?: string;
    facts: ExplainFacts | null;
    // The ticket the pull request is for and the ones it closes (primaryTicket, closedTickets).
    primary: ExplainTicket | undefined;
    closed: readonly ExplainTicket[];
    // Every ticket the pull request is for, the ones it does not close included; the closed ones when absent. Two or more of
    // them make the several-tickets shape, since the ones that stay open are told too.
    tickets?: readonly ExplainTicket[];
    // What the panel's row said of the closing of its ticket, for the time GitHub's read is not there.
    panelCloses?: boolean;
    family?: PlaceFamily;
};

type Closing = "yes" | "no" | "unknown";

// Whether the merge closes the ticket. GitHub's read says it; before it, the row of the panel does; otherwise it is not
// known, and the window says nothing of the ticket's fate rather than guess it.
export function closingOf(
    ticket: ExplainTicket,
    facts: ExplainFacts | null,
    panelCloses: boolean | undefined
): Closing {
    if (facts) {
        return facts.closing.includes(ticket.number) ? "yes" : "no";
    }
    const known = ticket.closes ?? panelCloses;
    return known == null ? "unknown" : known ? "yes" : "no";
}

// The ancestors of a ticket, the highest first: its parent and the parent's own, as far as they were read. The panel's card
// stands in for the parent of a ticket GitHub's read did not reach yet.
function ancestorsOf(ticket: ExplainTicket, family: PlaceFamily | undefined): ExplainParent[] {
    const rtn: ExplainParent[] = [];
    for (let at = ticket.parent; at != null && rtn.length < 2; at = at.parent) {
        rtn.unshift(at);
    }
    if (rtn.length === 0 && family?.by === "tasks" && family.parts.some((p) => p.number === ticket.number)) {
        rtn.push({ number: family.ticket, title: family.title, url: family.url, state: "open", parts: [] });
    }
    return rtn;
}

function countText(t: Translate, key: string, counts: ExplainCounts | undefined): string {
    return counts == null ? "" : plural(t, key, counts.done, { total: counts.total });
}

function stateWord(t: Translate, part: PlaceFamilyPart): string {
    if (part.mine) {
        return t("review.place.state.me");
    }
    if (part.state === "merged") {
        return t("review.place.state.merged");
    }
    return part.draft ? t("review.place.state.draft") : t(`review.place.state.${part.state}`);
}

function partsOf(t: Translate, family: PlaceFamily, mine: number): PlaceParts {
    const marks: PlaceMark[] = family.parts.map((p) => (p.mine ? "me" : p.state === "merged" ? "merged" : "open"));
    return {
        marks,
        rows: family.parts.map((p, i) => ({
            key: p.key,
            mark: marks[i],
            word: p.kind === "task" ? t("review.place.subtask", { number: p.number }) : prRef(t, p.number),
            title: p.title,
            state: stateWord(t, p),
        })),
        label: plural(t, "review.place.bar", marks.filter((m) => m === "merged").length, {
            total: family.parts.length,
            n: mine + 1,
        }),
        show: plural(t, "review.place.seeParts", family.parts.length),
        hide: t("review.place.hideParts"),
    };
}

// What the merge leaves when it closes the ticket: it finishes it, and the level above says what it still misses. A level
// that misses nothing else says nothing more: nothing is known of it beyond its count.
function finishes(
    t: Translate,
    ticket: ExplainTicket,
    above: ExplainParent | undefined,
    counts: ExplainCounts | undefined
) {
    const subtask = above != null && !isEpicType(above.type);
    const head = t(subtask ? "review.place.end.finishesSubtask" : "review.place.end.finishesTicket", {
        number: ticket.number,
    });
    if (above == null || counts == null) {
        return head;
    }
    // The ticket is one of the open ones now, and the merge closes it.
    const missing = Math.max(0, counts.total - counts.done - (ticket.state === "closed" ? 0 : 1));
    if (missing <= 0) {
        return head;
    }
    const tail = subtask
        ? plural(t, "review.place.end.parentStays", missing, { number: above.number })
        : t("review.place.end.epicGoesOn", { number: above.number });
    return `${head} ${tail}`;
}

// "#3111", "#3111 and #3112", "#3111, #3112 and #3113": the language's own "and" is a key, the commas are the same in both.
function numbersList(t: Translate, numbers: number[]): string {
    const items = numbers.map((n) => `#${n}`);
    if (items.length < 2) {
        return items.join("");
    }
    return t("review.place.list.and", { rest: items.slice(0, -1).join(", "), last: items[items.length - 1] });
}

// What the merge leaves of the tickets a pull request is for: the ones it finishes, then the ones that stay open, or that it
// finishes none. A ticket already closed has nothing left to say, and one whose fate is not known is not told, never guessed.
function severalEnd(t: Translate, tickets: readonly ExplainTicket[], input: PlaceInput): string {
    const finish: number[] = [];
    const stay: number[] = [];
    for (const tk of tickets) {
        if (tk.state === "closed") {
            continue;
        }
        const panelCloses = tk.number === input.primary?.number ? input.panelCloses : undefined;
        const closing = closingOf(tk, input.facts, panelCloses);
        if (closing === "yes") {
            finish.push(tk.number);
        } else if (closing === "no") {
            stay.push(tk.number);
        }
    }
    if (finish.length === 0 && stay.length === tickets.length) {
        return t("review.place.end.manyNone");
    }
    const said: string[] = [];
    if (finish.length > 0) {
        said.push(plural(t, "review.place.end.manyFinish", finish.length, { list: numbersList(t, finish) }));
    }
    if (stay.length > 0) {
        said.push(plural(t, "review.place.end.manyStay", stay.length, { list: numbersList(t, stay) }));
    }
    return said.join(" ");
}

function levelOf(t: Translate, up: ExplainParent, depth: number, counts: ExplainCounts | undefined): PlaceLevel {
    const epic = isEpicType(up.type);
    return {
        key: `up:${up.number}`,
        kind: epic ? "epic" : "ticket",
        word: epic
            ? t("review.place.epic", { number: up.number })
            : t("review.validate.ticketRef", { number: up.number }),
        title: up.title ?? "",
        url: up.url,
        count: countText(t, epic ? "review.place.count.epic" : "review.place.count.subtask", counts),
        me: false,
        depth,
    };
}

// The ticket the pull request is for, under its parent and its Epic, each with how far it is. withParts: the bar of the parts of a
// ticket delivered in several pull requests, which a pull request for several tickets has none of.
function chainOf(t: Translate, input: PlaceInput, primary: ExplainTicket, withParts: boolean) {
    const { family } = input;
    const ancestors = ancestorsOf(primary, family);
    const near = ancestors[ancestors.length - 1];
    const subtask = near != null && !isEpicType(near.type);
    const byTasks = family?.by === "tasks" && subtask && family.ticket === near.number;
    const byPrs = withParts && family?.by === "prs" && family.ticket === primary.number;
    // A ticket delivered by its sub-tickets counts them as its card in the panel does.
    const tally: ExplainCounts | undefined = byTasks
        ? { done: family.parts.filter((p) => p.state === "merged").length, total: family.total }
        : undefined;
    const levels = ancestors.map((up, i) => levelOf(t, up, i, up === near ? (tally ?? up.counts) : up.counts));

    const mine = byPrs ? family.parts.findIndex((p) => p.mine) : -1;
    const parts = mine >= 0 && family.parts.length >= 2 ? partsOf(t, family, mine) : undefined;
    let count = "";
    if (parts != null) {
        const merged = family.parts.filter((p) => p.state === "merged" && !p.mine).length;
        count = plural(t, "reviews.ticket.merged", merged, { total: family.parts.length });
    } else if (primary.counts != null) {
        count = countText(t, "review.place.count.subtask", primary.counts);
    } else if (byTasks) {
        const index = family.parts.findIndex((p) => p.number === primary.number);
        count = index < 0 ? "" : t("review.place.partOf", { n: index + 1, m: family.total });
    } else if (subtask && near.parts.length > 0) {
        const index = near.parts.findIndex((p) => p.number === primary.number);
        const m = Math.max(near.total ?? 0, near.parts.length);
        count = index < 0 ? "" : t("review.place.partOf", { n: index + 1, m });
    }
    levels.push(ticketLevel(t, primary, subtask, levels.length, count));
    return { levels, near, tally, parts, mine };
}

function ticketLevel(t: Translate, tk: ExplainTicket, subtask: boolean, depth: number, count = ""): PlaceLevel {
    return {
        key: `ticket:${tk.number}`,
        kind: subtask ? "subtask" : "ticket",
        word: subtask
            ? t("review.place.subtask", { number: tk.number })
            : t("review.validate.ticketRef", { number: tk.number }),
        title: tk.title ?? "",
        url: tk.url,
        count,
        me: false,
        depth,
    };
}

export function buildPlace(t: Translate, input: PlaceInput): PlaceView {
    const { facts, primary, closed, family } = input;
    const prLevel = (depth: number, count = ""): PlaceLevel => ({
        key: `pr:${input.prNumber}`,
        kind: "pr",
        word: prRef(t, input.prNumber),
        title: input.prTitle,
        url: input.prUrl,
        count,
        me: true,
        depth,
    });

    const everyTicket = input.tickets != null && input.tickets.length > closed.length ? input.tickets : closed;
    if (everyTicket.length >= 2) {
        // Several tickets: the one the row is for is drawn whole, from its Epic down to the pull request, and a flat line
        // below it for each of the others, introduced by a word. A tree line says "child of the one above" and GitHub did
        // not say it of these, so only a ticket whose parent as read is the row's ticket's own parent stays beside it in
        // the tree; none of the others is ever nested under another.
        const lead =
            primary != null && everyTicket.some((tk) => tk.number === primary.number) ? primary : everyTicket[0];
        const { levels, near } = chainOf(t, input, lead, false);
        const subtask = near != null && !isEpicType(near.type);
        const depth = levels.length - 1;
        const beside = (tk: ExplainTicket) => near != null && tk.parent?.number === near.number;
        const rest = everyTicket.filter((tk) => tk.number !== lead.number);
        const also = t("review.place.also");
        levels.push(
            prLevel(depth + 1),
            ...rest.filter(beside).map((tk) => ticketLevel(t, tk, subtask, depth)),
            ...rest.filter((tk) => !beside(tk)).map((tk) => ({ ...ticketLevel(t, tk, false, 0), also }))
        );
        return { levels, end: severalEnd(t, everyTicket, input) };
    }

    if (primary == null) {
        // Said only once GitHub's read tells it: an unread ticket is never told as absent.
        const none = facts != null && !facts.ticket && facts.closing.length === 0;
        const levels: PlaceLevel[] = none
            ? [
                  {
                      key: "none",
                      kind: "none",
                      word: t("review.validate.noTicket"),
                      title: "",
                      count: "",
                      me: false,
                      depth: 0,
                  },
              ]
            : [];
        return { levels: [...levels, prLevel(levels.length)], end: none ? t("review.validate.fate.none") : "" };
    }

    const { levels, near, tally, parts, mine } = chainOf(t, input, primary, true);
    levels.push(
        prLevel(levels.length, parts != null ? t("review.place.partOf", { n: mine + 1, m: family.parts.length }) : "")
    );

    let end = "";
    if (primary.state !== "closed") {
        switch (closingOf(primary, facts, input.panelCloses)) {
            case "no": {
                const others = parts != null ? family.parts.filter((p) => !p.mine && p.state !== "merged").length : 0;
                end =
                    others > 0
                        ? plural(t, "review.place.end.staysParts", others, { number: primary.number })
                        : t("review.validate.fate.open", { number: primary.number });
                break;
            }
            case "yes":
                end = finishes(t, primary, near, near == null ? undefined : (tally ?? near.counts));
                break;
        }
    }
    return { levels, parts, end };
}
