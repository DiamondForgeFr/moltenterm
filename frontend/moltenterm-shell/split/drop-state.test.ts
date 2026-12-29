// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What a panel reads of the drag to split (FR-SHELL-060, #2899): the state is written at each move of the pointer, and a
// panel that read it whole would render at the pointer's rate, every listing of every tab with it. It reads only whether a
// split zone is shown over itself.

import { createStore } from "jotai";
import { describe, expect, it } from "vitest";
import type { DropZone } from "./drop-model";
import type { DropState } from "./drop-session";
import { panelDropStateAtom, splitZoneOver, splitZoneOverAtom } from "./drop-state";

function state(blockId: string, zone: DropZone, x: number, y: number): DropState {
    return {
        item: { kind: "file", path: "/work/a.md", connection: "", name: "a.md", isDir: false },
        x,
        y,
        target: { blockId, rect: { left: 0, top: 0, width: 400, height: 300 }, view: "preview" },
        zone,
    };
}

function watch(store: ReturnType<typeof createStore>, blockId: string) {
    const seen: boolean[] = [];
    const unsub = store.sub(splitZoneOverAtom(blockId), () => seen.push(store.get(splitZoneOverAtom(blockId))));
    return { seen, unsub };
}

describe("the split zone a panel reads", () => {
    it("is shown over a panel only for the panel the zone is over", () => {
        expect(splitZoneOver(state("a", "left", 5, 5), "a")).toBe(true);
        expect(splitZoneOver(state("a", "left", 5, 5), "b")).toBe(false);
        expect(splitZoneOver(state("a", null, 5, 5), "a")).toBe(false);
        expect(splitZoneOver(null, "a")).toBe(false);
    });

    it("changes only when the zone appears over the panel or leaves it, never as the pointer moves", () => {
        const store = createStore();
        const mine = watch(store, "a");
        const other = watch(store, "b");

        store.set(panelDropStateAtom, state("a", null, 1, 1));
        for (let x = 2; x < 40; x++) {
            store.set(panelDropStateAtom, state("a", null, x, x));
        }
        expect(mine.seen).toEqual([]);

        store.set(panelDropStateAtom, state("a", "left", 40, 40));
        for (let x = 41; x < 80; x++) {
            store.set(panelDropStateAtom, state("a", "left", x, 40));
        }
        store.set(panelDropStateAtom, state("a", "right", 90, 40));
        expect(mine.seen).toEqual([true]);

        store.set(panelDropStateAtom, state("a", null, 100, 40));
        expect(mine.seen).toEqual([true, false]);
        expect(other.seen).toEqual([]);

        store.set(panelDropStateAtom, state("b", "left", 120, 40));
        store.set(panelDropStateAtom, null);
        expect(mine.seen).toEqual([true, false]);
        expect(other.seen).toEqual([true, false]);
        mine.unsub();
        other.unsub();
    });

    it("is the one atom of a panel, however often it is asked for", () => {
        expect(splitZoneOverAtom("a")).toBe(splitZoneOverAtom("a"));
        expect(splitZoneOverAtom("a")).not.toBe(splitZoneOverAtom("b"));
    });
});
