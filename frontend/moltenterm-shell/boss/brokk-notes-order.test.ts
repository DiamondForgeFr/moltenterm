// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from "vitest";
import { ContextScopeFacts, EmptyScopeFacts, otherContextOf } from "../contexts/context-scope-model";
import type { MoltentermNotification } from "../notifications-model";
import type { ToHandleItem, ToHandleList } from "./boss-to-handle-model";
import { buildNotes, NotePriority, NoteRow } from "./brokk-notes-model";
import { notesOwnContextFirst } from "./brokk-notes-order";
import { DefaultVisitSettings } from "./brokk-visit-events";

const facts: ContextScopeFacts = {
    loaded: true,
    contextOf: { w1: "work", w2: "book" },
    dirContext: { "/src/forge": "work", "/src/novel": "book" },
};

function row(key: string, priority: NotePriority, over: Partial<NoteRow> = {}): NoteRow {
    return { key, priority, source: "todo", since: 0, workspaceid: "", dir: "", ...over } as NoteRow;
}

const keys = (rows: NoteRow[]) => rows.map((r) => r.key);

describe("the Notifications panel across contexts (FR-BOSS-013, AC-3)", () => {
    const rows = [
        row("urgent-other", "urgent", { workspaceid: "w2" }),
        row("urgent-own", "urgent", { workspaceid: "w1" }),
        row("answer-other-pr", "answer", { dir: "/src/novel" }),
        row("answer-own-pr", "answer", { dir: "/src/forge" }),
        row("info-app", "info"),
        row("done-other", "done", { workspaceid: "w2" }),
    ];

    it("lists the window's own context first inside a priority, and keeps the priorities in order", () => {
        expect(keys(notesOwnContextFirst(rows, otherContextOf(facts, "work")))).toEqual([
            "urgent-own",
            "urgent-other",
            "answer-own-pr",
            "answer-other-pr",
            "info-app",
            "done-other",
        ]);
        expect(keys(notesOwnContextFirst(rows, otherContextOf(facts, "book")))).toEqual([
            "urgent-other",
            "urgent-own",
            "answer-other-pr",
            "answer-own-pr",
            "info-app",
            "done-other",
        ]);
    });

    it("lists the same cards in every window", () => {
        const work = keys(notesOwnContextFirst(rows, otherContextOf(facts, "work")));
        const book = keys(notesOwnContextFirst(rows, otherContextOf(facts, "book")));
        expect([...work].sort()).toEqual([...book].sort());
        expect(work).toHaveLength(rows.length);
    });

    it("gives the rows back as they are when none is of another context", () => {
        expect(notesOwnContextFirst(rows, otherContextOf(EmptyScopeFacts, "work"))).toBe(rows);
    });

    it("keeps the newest first inside each context, as the panel lists them", () => {
        const item = (key: string, workspaceid: string, since: number) =>
            ({ key, tone: "error", workspaceid, since, rank: 0, seen: false, actions: [] }) as unknown as ToHandleItem;
        const list: ToHandleList = {
            items: [item("old-own", "w1", 10), item("new-other", "w2", 40), item("new-own", "w1", 30)],
            info: [],
            parked: 0,
        };
        const notes = buildNotes({
            toHandle: list,
            entries: [] as MoltentermNotification[],
            settings: DefaultVisitSettings,
            now: 100,
        });
        const ordered = notesOwnContextFirst(notes, otherContextOf(facts, "work"));
        expect(ordered.filter((n) => n.priority === notes[0].priority).map((n) => n.item.key)).toEqual([
            "new-own",
            "old-own",
            "new-other",
        ]);
    });
});
