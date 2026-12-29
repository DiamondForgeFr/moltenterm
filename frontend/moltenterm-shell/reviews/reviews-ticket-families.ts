// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Which pull requests are the parts of one ticket (FR-REV-037, DS-REV-020). A ticket delivered in several parts is one
// card that holds a row per part: a part is a sub-ticket with its pull request or, when the ticket has no sub-ticket, one
// of its pull requests. A ticket with one pull request and no sub-ticket keeps its card, and an Epic is not grouped: its
// Stories keep their own cards. Pure and free of any card state, so the card states, the upcoming branches and the
// sections all read the same families (reviews-ticket-model.ts gives each part its state).

import type { ReviewMergedPr } from "./reviews-merged-model";
import type { ReviewPr, ReviewTicketParts } from "./reviews-model";
import type { PrDelivery, UpcomingCarry } from "./reviews-upcoming-model";

// The Epic is a grouper, not a ticket delivered in parts: its Stories keep their own cards. Same rule as the Go side's
// IsEpicType (pkg/molten/mission/reviews_parts.go): the issue type's name says it.
export function isEpicType(name: string | undefined): boolean {
    return (name ?? "").toLowerCase().includes("epic");
}

// What the families are read from: the open pull requests of the panel, the ones merged lately, the tickets that hold
// parts and whether GitHub answered about them (without it the panel shows the pull requests as it always did, AC10).
export type FamilyInput = {
    listed: readonly ReviewPr[];
    merged: readonly ReviewMergedPr[];
    parts: readonly ReviewTicketParts[];
    read: boolean;
};

// One row of a ticket before its state is known: a sub-ticket ("task") with its open pull request or the one merged
// lately, or a pull request of the ticket ("pr").
export type FamilyMember = {
    key: string;
    kind: "task" | "pr";
    number: number;
    title: string;
    url: string;
    closed: boolean;
    open?: ReviewPr;
    merged?: ReviewMergedPr;
};

export type TicketFamily = {
    ticket: number;
    title: string;
    url: string;
    // The ticket's parts are its sub-tickets, or its pull requests when it has no sub-ticket.
    by: "tasks" | "prs";
    members: FamilyMember[];
    // The sub-tickets GitHub counts beyond the ones read: the ticket never claims to show every part.
    unread: number;
};

function newest(merged: readonly ReviewMergedPr[]): ReviewMergedPr {
    return [...merged].sort((a, b) => Date.parse(b.mergedat ?? "") - Date.parse(a.mergedat ?? ""))[0];
}

function prMember(pr: ReviewPr): FamilyMember {
    return {
        key: `pr:${pr.number}`,
        kind: "pr",
        number: pr.number,
        title: pr.title,
        url: pr.url,
        closed: false,
        open: pr,
    };
}

function mergedMember(m: ReviewMergedPr): FamilyMember {
    return {
        key: `pr:${m.number}`,
        kind: "pr",
        number: m.number,
        title: m.title,
        url: m.url,
        closed: false,
        merged: m,
    };
}

// ticketFamilies: the tickets shown as one card with parts, from the open pull requests. Only a ticket with an open pull
// request is one: a family that only has branches or merged work stays where it was (Upcoming, Recently merged). Without
// GitHub's answer about sub-tickets there is none, whatever the pull requests say (AC10).
export function ticketFamilies(input: FamilyInput): TicketFamily[] {
    if (!input.read) {
        return [];
    }
    const open = input.listed.filter((pr) => pr.ticket > 0 && pr.ticket !== pr.number);
    const epics = new Set(input.parts.filter((e) => isEpicType(e.type)).map((e) => e.number));
    const entries = input.parts.filter((e) => !isEpicType(e.type) && e.parts.length > 0);
    const entryOf = new Map(entries.map((e) => [e.number, e]));
    const parentOf = new Map<number, number>();
    for (const e of entries) {
        for (const p of e.parts) {
            if (!parentOf.has(p.number)) {
                parentOf.set(p.number, e.number);
            }
        }
    }
    const familyOf = (pr: ReviewPr) => parentOf.get(pr.ticket) ?? (entryOf.has(pr.ticket) ? pr.ticket : 0);
    const mergedOf = (ticket: number) => input.merged.filter((m) => m.ticket === ticket);
    const families: TicketFamily[] = [];
    const claimed = new Set<number>();
    for (const e of entries) {
        const mine = open.filter((pr) => familyOf(pr) === e.number);
        if (mine.length === 0) {
            continue;
        }
        const members: FamilyMember[] = [];
        for (const sub of e.parts) {
            const prs = mine.filter((pr) => pr.ticket === sub.number);
            const merged = mergedOf(sub.number);
            members.push({
                key: `task:${sub.number}`,
                kind: "task",
                number: sub.number,
                title: sub.title,
                url: sub.url ?? "",
                closed: sub.state === "closed",
                open: prs[0],
                merged: prs.length === 0 && merged.length > 0 ? newest(merged) : undefined,
            });
            members.push(...prs.slice(1).map(prMember));
            if (prs.length > 0) {
                members.push(...merged.map(mergedMember));
            }
        }
        members.push(...mine.filter((pr) => pr.ticket === e.number).map(prMember));
        members.push(...mergedOf(e.number).map(mergedMember));
        mine.forEach((pr) => claimed.add(pr.number));
        families.push({
            ticket: e.number,
            title: e.title,
            url: e.url ?? "",
            by: "tasks",
            members,
            unread: Math.max(0, (e.total ?? 0) - e.parts.length),
        });
    }
    const byTicket = new Map<number, ReviewPr[]>();
    for (const pr of open) {
        if (claimed.has(pr.number) || epics.has(pr.ticket)) {
            continue;
        }
        byTicket.set(pr.ticket, [...(byTicket.get(pr.ticket) ?? []), pr]);
    }
    for (const [ticket, prs] of byTicket) {
        const merged = mergedOf(ticket);
        if (prs.length + merged.length < 2) {
            continue;
        }
        families.push({
            ticket,
            title: prs[0].tickettitle || prs[0].title,
            url: prs[0].ticketurl ?? "",
            by: "prs",
            members: [...prs.map(prMember), ...merged.map(mergedMember)],
            unread: 0,
        });
    }
    return families;
}

// The numbers of the open pull requests that are parts of a ticket card: each is listed once, under its ticket.
export function groupedPrNumbers(families: readonly TicketFamily[]): Set<number> {
    return new Set(families.flatMap((f) => f.members.map((m) => m.open?.number).filter((n) => n != null)));
}

// wholeDelivery (FR-REV-037, AC-5): whether an open pull request is the whole delivery of its ticket, the one the ticket
// has (open or merged lately, no sub-ticket) and the one that closes it. In any other ticket a sub-agent on another branch
// of the ticket may be starting another part, and git says which it is (carries: what wavesrv read of the sub-agent's
// branch, for the head the pull request has now): a branch that carries the pull request's commits is a retry of it or
// work built on it, and holds it whatever the ticket's shape. false only when the pull request is not the whole delivery
// and git says the branch carries none of its commits (another part started from the trunk); undefined: not known (the
// pull request is not listed, has no ticket, its closing is not known, or git could not say), which keeps the hold.
export function wholeDelivery(input: FamilyInput, carries?: readonly UpcomingCarry[]): PrDelivery {
    const whole = (number: number): boolean | undefined => {
        const pr = input.listed.find((p) => p.number === number);
        if (pr == null || !(pr.ticket > 0)) {
            return undefined;
        }
        const others =
            input.listed.filter((p) => p.ticket === pr.ticket && p.number !== number).length +
            input.merged.filter((m) => m.ticket === pr.ticket).length;
        const withParts = input.read && input.parts.some((e) => e.number === pr.ticket && e.parts.length > 0);
        if (others > 0 || withParts) {
            return false;
        }
        return pr.ticketcloses == null ? undefined : pr.ticketcloses === "yes";
    };
    return (number, sibling) => {
        const delivery = whole(number);
        if (delivery !== false || !sibling) {
            return delivery;
        }
        const head = input.listed.find((p) => p.number === number)?.headoid;
        const fact = (carries ?? []).find((c) => c.pr === number && c.branch === sibling && !!head && c.head === head);
        return fact == null ? undefined : fact.carries ? true : false;
    };
}
