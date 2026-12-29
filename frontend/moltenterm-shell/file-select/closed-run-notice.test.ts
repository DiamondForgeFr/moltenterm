// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The notice of a run that ended after the file panel was closed (FR-FILE-006, #2899 round 2 item 5): what is pushed to the
// app's toasts, with a fake in place of the toast store.

import { describe, expect, it, vi } from "vitest";
import type { BulkReport } from "./bulk";
import { tellClosedRun } from "./closed-run-notice";
import { planRemoval } from "./file-remove";
import type { SelectionEntry } from "./selection";

const file = (name: string): SelectionEntry => ({ path: `~/work/demo/${name}`, name, isDir: false });
const entries = ["a", "b", "c"].map((n) => file(`${n}.md`));
const report = (parts: Partial<BulkReport<SelectionEntry>>): BulkReport<SelectionEntry> => ({
    total: entries.length,
    done: [],
    failed: [],
    unknown: [],
    left: [],
    cancelled: true,
    ...parts,
});

describe("the notice of a run that ended after the panel was closed", () => {
    it("is a warning toast, which stays until it is dismissed, with how many went and how many did not", () => {
        const show = vi.fn();
        tellClosedRun(planRemoval("", entries), report({ done: entries.slice(0, 1), left: entries.slice(1) }), show);
        expect(show).toHaveBeenCalledTimes(1);
        const toast = show.mock.calls[0][0];
        expect(toast.kind).toBe("warning");
        expect(toast.stays).toBeUndefined();
        expect(toast.title).toBe("Move to the trash cut short");
        expect(toast.message).toBe("The file panel was closed. Moved to the trash: 1 of 3. Not moved: 2.");
    });

    it("gives its words again when the toast renders, so a language switch while it waits is followed", () => {
        const show = vi.fn();
        tellClosedRun(planRemoval("dev-box", entries), report({ done: entries.slice(0, 1), left: entries.slice(1) }), show);
        const toast = show.mock.calls[0][0];
        expect(toast.text()).toEqual({ title: toast.title, message: toast.message });
    });

    it("says nothing when every entry went through", () => {
        const show = vi.fn();
        tellClosedRun(planRemoval("", entries), report({ done: entries, cancelled: false }), show);
        expect(show).not.toHaveBeenCalled();
    });
});
