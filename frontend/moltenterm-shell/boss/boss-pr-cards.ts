// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The grouped cards of the pull requests of a place (FR-BOSS-016, #2948). The pull requests of one project that wait
// for the developer are one card per kind of wait: those that wait for the developer's merge, and those that wait for the
// developer to unblock them (a failing CI, a conflict, changes requested, a branch behind its base, a merge GitHub blocks).
// The two are never mixed. A card holds a set of items, each in a state of the heat scale: blocked by a failure (red),
// waiting for the developer's action (violet), ready to merge (green).
//
// What the developer has seen of a card is kept per card, keyed on its identity (kind and place), not per item: an item
// that joins the card in a state that asks for the developer makes it unread again; an item that leaves or improves
// changes nothing; when the last item leaves, the card goes and so does what was kept of it. The marks are shared by every
// page through the client's meta, like the rows the developer settled (boss-handled.ts, boss-store.ts). Pure, so the rules
// are tested without a window.
//
// It is part of the bubble's up-front JavaScript: it imports nothing of the portrait.

import type { AgentSeenView } from "../agent-state-model";
import { projectInView } from "../source-in-view";
import type { TextRef, ToHandleItem } from "./boss-to-handle-model";

export type CardKind = "prUnblock" | "prMerge";

// The states of the heat scale a pull request of a card is in, in the order the card lists them: the numbers are sorted by
// state, the gravest first.
export type CardState = "blocked" | "waiting" | "ready";

export const CardStates: CardState[] = ["blocked", "waiting", "ready"];

const CardStateRank: Record<CardState, number> = { blocked: 3, waiting: 2, ready: 1 };

// What a row To handle that stands for a pull request knows of it, for the card it joins.
export type PrFacts = {
    number: number;
    title: string;
    state: CardState;
    // Why it is in this state, as a line: "CI failing: vitest", "Conflicts with develop".
    reason: TextRef;
};

// The card a set of pull requests make: its members are the rows each one stands for on its own, with their buttons.
export type ToHandleCard = {
    kind: CardKind;
    dir: string;
    members: ToHandleItem[];
    // The pull requests that are news to the developer: joined since he saw the card, or got worse. None means seen.
    news: number[];
};

export type PrGroup = { cardKey: string; kind: CardKind; dir: string; members: ToHandleItem[] };

export function cardKeyOf(kind: CardKind, dir: string): string {
    return `card:${kind}:${dir}`;
}

export function isCardKey(key: string): boolean {
    return typeof key === "string" && key.startsWith("card:");
}

// The project folder a card's key names: a folder may hold a colon itself.
export function cardDirOf(key: string): string {
    const rest = key.replace(/^card:[^:]*:/, "");
    return rest === key ? "" : rest;
}

// A pull request that is ready to merge is in the merge card; every other state waits for the developer to unblock it.
export function cardKindOf(state: CardState): CardKind {
    return state === "ready" ? "prMerge" : "prUnblock";
}

export function memberState(item: ToHandleItem): CardState {
    return item.pr?.state ?? "ready";
}

export function stateRank(state: CardState): number {
    return CardStateRank[state];
}

// The pull request as the arrivals remember it, whatever card or row it is in: a pull request that gets better is the
// same one, not an arrival.
export function memberIdOf(item: ToHandleItem): string {
    return `${item.dir ?? ""}:${item.pr?.number ?? 0}`;
}

// The card of the other kind of wait in the same place: where a pull request goes when it gets better or worse.
export function siblingKeyOf(cardKey: string): string {
    const kind: CardKind = cardKey.startsWith("card:prMerge:") ? "prUnblock" : "prMerge";
    return cardKeyOf(kind, cardDirOf(cardKey));
}

// The numbers of a card are sorted by state, then by number.
export function sortMembers(members: ToHandleItem[]): ToHandleItem[] {
    return [...members].sort(
        (a, b) =>
            CardStateRank[memberState(b)] - CardStateRank[memberState(a)] ||
            (a.pr?.number ?? 0) - (b.pr?.number ?? 0) ||
            (a.key < b.key ? -1 : 1)
    );
}

// The rows that stand for a pull request, grouped by kind of wait and place, in the order their places first appear.
export function prGroupsOf(items: ToHandleItem[]): PrGroup[] {
    const groups = new Map<string, PrGroup>();
    for (const item of items) {
        if (item.pr == null) {
            continue;
        }
        const kind = cardKindOf(item.pr.state);
        const dir = item.dir ?? "";
        const cardKey = cardKeyOf(kind, dir);
        const group = groups.get(cardKey) ?? { cardKey, kind, dir, members: [] };
        group.members.push(item);
        groups.set(cardKey, group);
    }
    return [...groups.values()].map((group) => ({ ...group, members: sortMembers(group.members) }));
}

// ---- what the developer saw ------------------------------------------------------------------------------------------

// A mark outlives its card by a month at most: the shared record must not grow for ever. A card that lasts is written
// again once a day, so that a long wait does not lose what was seen of it.
export const CardKeepMs = 30 * 24 * 60 * 60 * 1000;
export const CardRefreshMs = 24 * 60 * 60 * 1000;

// What is kept of a card: that it was grouped (a card born grouped stays grouped, in the singular, until it goes) and the
// items the developer saw in it, by pull request number, with the state each was in.
export type CardMark = { at: number; grouped: boolean; seen: Record<string, CardState> };

export type CardMarks = Record<string, CardMark>;

export const EmptyCardMarks: CardMarks = {};

function readState(value: unknown): CardState {
    return value === "blocked" || value === "waiting" || value === "ready" ? value : null;
}

// What the storage holds, read defensively: anything odd is empty.
export function readCardMarks(raw: unknown, now: number): CardMarks {
    let value: any = raw;
    if (typeof raw === "string") {
        try {
            value = JSON.parse(raw);
        } catch {
            return EmptyCardMarks;
        }
    }
    if (value == null || typeof value !== "object" || Array.isArray(value)) {
        return EmptyCardMarks;
    }
    const marks: CardMarks = {};
    for (const [key, mark] of Object.entries(value as Record<string, any>)) {
        if (
            !isCardKey(key) ||
            typeof mark?.at !== "number" ||
            !Number.isFinite(mark.at) ||
            now - mark.at >= CardKeepMs
        ) {
            continue;
        }
        const seen: Record<string, CardState> = {};
        for (const [number, state] of Object.entries(mark.seen ?? {})) {
            const read = readState(state);
            if (read != null) {
                seen[number] = read;
            }
        }
        marks[key] = { at: mark.at, grouped: mark.grouped === true, seen };
    }
    return marks;
}

export function cardMarksText(marks: CardMarks): string {
    return JSON.stringify(marks);
}

function sameSeen(a: Record<string, CardState>, b: Record<string, CardState>): boolean {
    const keys = Object.keys(a ?? {});
    return keys.length === Object.keys(b ?? {}).length && keys.every((key) => b?.[key] === a[key]);
}

function sameMark(a: CardMark, b: CardMark): boolean {
    return a != null && b != null && a.grouped === b.grouped && sameSeen(a.seen, b.seen);
}

// What the developer saw of a pull request: in this card, or in the other card of the place when it was worse there (a pull
// request that got better and moved over is no news, one that got worse and moved over is).
function seenState(member: ToHandleItem, mark: CardMark, sibling: CardMark): CardState {
    const number = String(member.pr?.number ?? 0);
    const own = mark?.seen?.[number];
    const state = memberState(member);
    const other = sibling?.seen?.[number];
    const improved = other != null && CardStateRank[other] > CardStateRank[state];
    if (own == null) {
        return improved ? state : null;
    }
    return own;
}

// The pull requests that joined the card since the developer saw it, or that got worse (a failure where a conflict was):
// the card asks for the developer again. One that left or improved is no news. A card never seen is all news.
export function cardNews(members: ToHandleItem[], mark: CardMark, sibling: CardMark = null): number[] {
    return members
        .filter((member) => {
            const was = seenState(member, mark, sibling);
            return was == null || CardStateRank[memberState(member)] > CardStateRank[was];
        })
        .map((member) => member.pr?.number ?? 0);
}

// What the developer has seen of a card after this reading. Looking at the place shows every item it holds; any other
// time the card forgets what left it, and an item that improved is seen at its better state, so that it is news again if
// it gets worse (an item that left and comes back is news too).
function nextSeen(
    mark: CardMark,
    sibling: CardMark,
    members: ToHandleItem[],
    inView: boolean
): Record<string, CardState> {
    const seen: Record<string, CardState> = {};
    for (const member of members) {
        const number = String(member.pr?.number ?? 0);
        const state = memberState(member);
        if (inView) {
            seen[number] = state;
            continue;
        }
        const was = seenState(member, mark, sibling);
        if (was != null) {
            seen[number] = CardStateRank[was] <= CardStateRank[state] ? was : state;
        }
    }
    return seen;
}

// The marks after a reading of the pull requests: a card with two items or more is grouped for good, the card of a place
// in view is seen, and a card that holds nothing leaves its mark, once its project's pull requests were read (a project
// not read yet says nothing: its cards are not gone). The very same object when nothing changes.
export function reconcileCardMarks(
    marks: CardMarks,
    groups: PrGroup[],
    view: AgentSeenView,
    loadedDirs: readonly string[],
    now: number
): CardMarks {
    const loaded = new Set(loadedDirs ?? []);
    const live = new Set(groups.map((group) => group.cardKey));
    const next: CardMarks = {};
    let changed = false;
    for (const [key, mark] of Object.entries(marks)) {
        if (live.has(key)) {
            continue;
        }
        if (loaded.has(cardDirOf(key))) {
            changed = true;
            continue;
        }
        next[key] = mark;
    }
    for (const group of groups) {
        const before = marks[group.cardKey];
        const grouped = before?.grouped === true || group.members.length >= 2;
        if (!grouped) {
            continue;
        }
        const seen = nextSeen(
            before,
            marks[siblingKeyOf(group.cardKey)],
            group.members,
            projectInView(group.dir, view)
        );
        const mark: CardMark = { at: before?.at ?? now, grouped: true, seen };
        if (before != null && sameMark(before, mark)) {
            next[group.cardKey] = now - before.at >= CardRefreshMs ? { ...before, at: now } : before;
            changed = changed || next[group.cardKey] !== before;
            continue;
        }
        changed = true;
        next[group.cardKey] = { ...mark, at: now };
    }
    return changed ? next : marks;
}
