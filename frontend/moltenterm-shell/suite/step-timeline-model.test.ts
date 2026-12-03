// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from "vitest";
import {
    StepDoneShown,
    type StepStatus,
    stepCounts,
    stepRailStop,
    stepRowKind,
    stepStrip,
    stepView,
} from "./step-timeline-model";

type Step = { text: string; status: StepStatus };

function steps(...statuses: StepStatus[]): Step[] {
    return statuses.map((status, i) => ({ text: `step ${i + 1}`, status }));
}

describe("stepView", () => {
    it("lists every step when at most StepDoneShown are done", () => {
        const view = stepView(steps("completed", "completed", "in_progress", "pending"));
        expect(view.folded).toBe(0);
        expect(view.rows.map((r) => r.kind)).toEqual(["done", "done", "current", "todo"]);
        expect(view.rows.map((r) => r.index)).toEqual([0, 1, 2, 3]);
    });

    it("folds the earlier done steps beyond StepDoneShown and keeps the latest ones", () => {
        const list = steps("completed", "completed", "completed", "completed", "completed", "in_progress", "pending");
        const view = stepView(list);
        expect(StepDoneShown).toBe(3);
        expect(view.folded).toBe(2);
        expect(view.rows.map((r) => r.index)).toEqual([2, 3, 4, 5, 6]);
    });

    it("folds every done step when none is to stay listed, and lists them all when all are", () => {
        const list = steps("completed", "completed", "in_progress", "pending");
        expect(stepView(list, 0).folded).toBe(2);
        expect(stepView(list, 0).rows.map((r) => r.index)).toEqual([2, 3]);
        expect(stepView(list, list.length).folded).toBe(0);
    });

    it("always shows the step that runs, however many steps are done", () => {
        const list = steps(...Array.from({ length: 12 }, () => "completed" as const), "in_progress");
        const view = stepView(list);
        expect(view.rows.at(-1)?.kind).toBe("current");
        expect(view.folded).toBe(9);
    });

    it("names a step that waits or failed as its own kind, which the rail takes for the step that runs", () => {
        expect(stepRowKind("waiting")).toBe("waiting");
        expect(stepRowKind("failed")).toBe("failed");
        expect(stepView(steps("completed", "failed", "pending")).rows.map((r) => r.kind)).toEqual([
            "done",
            "failed",
            "todo",
        ]);
        expect(stepRailStop(stepView(steps("completed", "failed", "pending", "pending")))).toBe(37.5);
        expect(stepRailStop(stepView(steps("completed", "waiting", "pending", "pending")))).toBe(37.5);
    });

    it("lists every step that runs, in the order of the steps, each as the current one (#2801)", () => {
        const view = stepView(steps("in_progress", "completed", "in_progress", "pending", "in_progress"), 0);
        expect(view.folded).toBe(1);
        expect(view.rows.map((r) => [r.index, r.kind])).toEqual([
            [0, "current"],
            [2, "current"],
            [3, "todo"],
            [4, "current"],
        ]);
    });

    it("shows nothing for an empty list", () => {
        expect(stepView([])).toEqual({ folded: 0, rows: [] });
        expect(stepView(undefined as unknown as Step[])).toEqual({ folded: 0, rows: [] });
    });
});

describe("stepStrip and stepCounts", () => {
    it("gives one status per step, in order", () => {
        expect(stepStrip(steps("pending", "in_progress", "completed"))).toEqual([
            "pending",
            "in_progress",
            "completed",
        ]);
    });

    it("counts the steps done and all of them", () => {
        expect(stepCounts(steps("completed", "in_progress", "pending", "completed"))).toEqual({ done: 2, total: 4 });
        expect(stepCounts(undefined as unknown as Step[])).toEqual({ done: 0, total: 0 });
    });
});

describe("stepRailStop", () => {
    it("turns at the middle of the step that runs", () => {
        // four steps, the second current: the boundary is 1.5 of 4 slots
        expect(stepRailStop(stepView(steps("completed", "in_progress", "pending", "pending")))).toBe(37.5);
    });

    it("turns at the first step that runs when several run (#2801)", () => {
        // five steps, the second and the fourth current: the boundary stays at 1.5 of 5 slots
        expect(
            stepRailStop(stepView(steps("completed", "in_progress", "pending", "in_progress", "pending")))
        ).toBe(30);
    });

    it("counts the fold line as a slot", () => {
        // six done steps: three fold into the line, three are listed, then the current step and one to do:
        // 1 (the line) + 3 + 0.5 of 6 slots
        const list = steps(...Array.from({ length: 6 }, () => "completed" as const), "in_progress", "pending");
        expect(stepRailStop(stepView(list))).toBe(75);
    });

    it("turns after the done steps when none runs", () => {
        expect(stepRailStop(stepView(steps("completed", "completed", "pending", "pending")))).toBe(50);
        expect(stepRailStop(stepView(steps("pending", "pending")))).toBe(0);
        expect(stepRailStop(stepView(steps("completed", "completed")))).toBe(100);
    });

    it("is zero for an empty list", () => {
        expect(stepRailStop(stepView([]))).toBe(0);
    });
});
