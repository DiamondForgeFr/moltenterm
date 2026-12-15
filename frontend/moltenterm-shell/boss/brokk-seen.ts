// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// A card whose source is in view is seen (FR-BOSS-014, FR-BOSS-009 AC120, amends AC63): the rows To handle of a failing
// CI and of a pull request ready, and the card of an agent that finished, leave the badge and the active list as soon as
// the developer has their source in front of them (the Integration panel of the pull request's project, the agent's pane:
// source-in-view.ts), and stay away until the fact is new. The mark is the one of every row the developer settles
// (boss-handled.ts): it holds for the episode the row shows (its `since` and its tone), so a CI that fails again or a
// pull request updated is a new card, and leaving the view brings nothing back.
//
// An agent that waits or stopped is not settled by looking at it (AC16.2), with a question or without one: its row stays
// listed and counted while its pane is in view, and Brokk does not come for it (AC63, brokk-hub.ts). Nor is a hand-off
// request. A pull request's notification, the blocked one included, is settled by the notification watcher
// (notification-settle.ts), which follows the same rule. Pure, so the rules are tested without a window.
//
// It is part of the bubble's up-front JavaScript: it imports nothing of the portrait.

import type { Atom, createStore } from "jotai";
import type { AgentSeenView } from "../agent-state-model";
import { eventSourceInView, notificationInView, projectInView } from "../source-in-view";
import type { HandledRow } from "./boss-handled";
import { CardMarks, reconcileCardMarks } from "./boss-pr-cards";
import { infoHandledRow, InfoItem, ToHandleItem, ToHandleList } from "./boss-to-handle-model";

// A row whose moment is unknown cannot tell a new episode from the one that was seen, so it is never settled by looking.
// Every `agent:` row is an agent that waits or stopped on an error, whether or not a notification carries its question.
export function rowSeenInView(item: ToHandleItem, view: AgentSeenView): boolean {
    if (item.since <= 0 || item.seen || item.key.startsWith("agent:")) {
        return false;
    }
    return eventSourceInView(item.key, view);
}

export function infoSeenInView(info: InfoItem, view: AgentSeenView): boolean {
    return (info.since ?? 0) > 0 && notificationInView({ blockid: info.blockid }, view);
}

// The card of pull requests whose place is in view is seen (FR-BOSS-016, FR-BOSS-014): it stays listed, since it still
// asks for the developer (FR-BOSS-009, AC16.2), and no longer counts. Its mark is written by the reconciliation of the
// cards (reconcileCardMarks); this is what shows before it lands.
function cardSeenInView(item: ToHandleItem, view: AgentSeenView): ToHandleItem {
    if (item.card == null || item.seen || !projectInView(item.card.dir, view)) {
        return item;
    }
    return { ...item, seen: true, card: { ...item.card, news: [] } };
}

// The list without what the developer sees: the very same object when nothing is in view.
export function hideSeen(list: ToHandleList, view: AgentSeenView): ToHandleList {
    if (!view?.active || list == null) {
        return list;
    }
    const kept = list.items.filter((item) => !rowSeenInView(item, view));
    const items = kept.map((item) => cardSeenInView(item, view));
    const info = list.info.filter((item) => !infoSeenInView(item, view));
    if (
        items.length === list.items.length &&
        info.length === list.info.length &&
        items.every((item, i) => item === list.items[i])
    ) {
        return list;
    }
    return { ...list, items, info };
}

// The marks to write for what the developer sees: each holds for the episode shown.
export function seenMarks(list: ToHandleList, view: AgentSeenView): HandledRow[] {
    if (!view?.active || list == null) {
        return [];
    }
    return [
        ...list.items
            .filter((item) => rowSeenInView(item, view))
            .map((item) => ({ key: item.key, since: item.since, tone: item.tone })),
        ...list.info.filter((item) => infoSeenInView(item, view)).map(infoHandledRow),
    ];
}

type Store = Pick<ReturnType<typeof createStore>, "get" | "sub">;

export type CardMarksSources = {
    store: Store;
    // The rows as they are before what is in view is hidden: their groups of pull requests are what the marks follow.
    listAtom: Atom<ToHandleList>;
    viewAtom: Atom<AgentSeenView>;
    marksAtom: Atom<CardMarks>;
    // Writes a change of the shared marks, applied to what they hold.
    write: (change: (marks: CardMarks, now: number) => CardMarks) => void;
    now?: () => number;
};

// Keeps the marks of the cards of pull requests as the rows are: a card of a place in view is seen, one that holds two
// pull requests is grouped for good, and one that holds none is gone (FR-BOSS-016). Nothing is written when nothing
// changes, so the marks settle after one write. Returns the stop.
export function startCardMarks(src: CardMarksSources): () => void {
    const check = () => {
        const list = src.store.get(src.listAtom);
        const view = src.store.get(src.viewAtom);
        const groups = list?.groups ?? [];
        const loadedDirs = list?.loadedDirs ?? [];
        const now = (src.now ?? Date.now)();
        const marks = src.store.get(src.marksAtom);
        if (reconcileCardMarks(marks, groups, view, loadedDirs, now) === marks) {
            return;
        }
        src.write((held, at) => reconcileCardMarks(held, groups, view, loadedDirs, at));
    };
    const stops = [src.store.sub(src.listAtom, check), src.store.sub(src.viewAtom, check)];
    check();
    return () => stops.forEach((stop) => stop());
}

export type SeenRowsSources = {
    store: Store;
    // The rows as they are before what is in view is hidden: the ones to mark.
    listAtom: Atom<ToHandleList>;
    viewAtom: Atom<AgentSeenView>;
    settle: (rows: HandledRow[]) => void;
};

// Marks what the developer sees, now and at every change of the rows or of the view. A marked row leaves the list, so
// nothing is marked twice. Returns the stop.
export function startSeenRows(src: SeenRowsSources): () => void {
    const check = () => {
        const marks = seenMarks(src.store.get(src.listAtom), src.store.get(src.viewAtom));
        if (marks.length > 0) {
            src.settle(marks);
        }
    };
    const stops = [src.store.sub(src.listAtom, check), src.store.sub(src.viewAtom, check)];
    check();
    return () => stops.forEach((stop) => stop());
}
