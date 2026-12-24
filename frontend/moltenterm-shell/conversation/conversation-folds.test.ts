// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What the developer unfolded stays unfolded (FR-CONV-002, #3069, AC-2): the store of the folds, the memory it keeps, and
// the draft seam the starting points write through (AC-8).

import { afterEach, describe, expect, it } from "vitest";
import { fillDraft, hasDraftField, holdDraftField } from "./conversation-draft";
import { makeFoldStore } from "./conversation-folds";
import { forgetKept, keep, keptOf, MaxFolds, withFold } from "./conversation-kept";

afterEach(() => forgetKept("b1"));

describe("the folds", () => {
    it("say nothing until the developer chose, then what they chose, and tell who listens", () => {
        const seen: unknown[] = [];
        const store = makeFoldStore({}, (folds) => seen.push({ ...folds }));
        let heard = 0;
        const stop = store.subscribe(() => heard++);
        expect(store.get("step")).toBeUndefined();
        store.set("step", true);
        expect(store.get("step")).toBe(true);
        store.set("step", true);
        store.set("step", false);
        expect(store.get("step")).toBe(false);
        expect(heard).toBe(2);
        expect(seen).toEqual([{ step: true }, { step: false }]);
        stop();
        store.set("other", true);
        expect(heard).toBe(2);
    });

    it("start from what the view kept, without changing it", () => {
        const kept = { a: true };
        const store = makeFoldStore(kept);
        expect(store.get("a")).toBe(true);
        store.set("b", false);
        expect(kept).toEqual({ a: true });
        expect(store.all()).toEqual({ a: true, b: false });
    });

    it("keep the most recent choices when there are more than the memory holds", () => {
        let folds = {};
        for (let i = 0; i < MaxFolds + 25; i++) {
            folds = withFold(folds, `k${i}`, true);
        }
        const keys = Object.keys(folds);
        expect(keys).toHaveLength(MaxFolds);
        expect(keys[0]).toBe("k25");
        expect(keys[keys.length - 1]).toBe(`k${MaxFolds + 24}`);
        // A choice made again is the most recent.
        const again = withFold(folds, "k25", false);
        expect(Object.keys(again).pop()).toBe("k25");
        expect(again["k25"]).toBe(false);
    });

    it("come back with the view, in the window's memory", () => {
        keep("b1", { folds: { a: true } });
        expect(keptOf("b1").folds).toEqual({ a: true });
        expect(keptOf("b1").earlier.turns).toEqual([]);
    });
});

describe("the draft seam", () => {
    it("offers nothing to write into until a message field holds it, and keeps what a hand-off says for the field to show", () => {
        expect(hasDraftField("b1")).toBe(false);
        expect(fillDraft("b1", "Explain this")).toBe(false);
        expect(keptOf("b1").draft).toBe("Explain this");
    });

    it("fills the field and the kept draft with a starting point, and sends nothing", () => {
        const filled: string[] = [];
        const release = holdDraftField("b1", (text) => filled.push(text));
        expect(hasDraftField("b1")).toBe(true);
        expect(fillDraft("b1", "Explain how this project is organised")).toBe(true);
        expect(filled).toEqual(["Explain how this project is organised"]);
        expect(keptOf("b1").draft).toBe("Explain how this project is organised");
        release();
        expect(hasDraftField("b1")).toBe(false);
        expect(fillDraft("b1", "again")).toBe(false);
        expect(filled).toHaveLength(1);
    });

    it("lets a newer field take the seam, and the older one's release leave it alone", () => {
        const first = holdDraftField("b1", () => {});
        const second = holdDraftField("b1", () => {});
        first();
        expect(hasDraftField("b1")).toBe(true);
        second();
        expect(hasDraftField("b1")).toBe(false);
    });
});
