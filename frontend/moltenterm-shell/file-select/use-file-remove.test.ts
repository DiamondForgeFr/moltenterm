// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What the panel holds of Move to trash and Delete permanently (FR-FILE-006 AC-6, AC-7, AC-11, TC-FILE-006): the question
// before anything is touched, the answers, the run, Stop and the report. The controller is the one the panel's model holds
// and is driven by calls: no React, a fake trash and a fake connection. Where a clock matters (how long Stop waits for an
// entry) the timers are fake, so no test waits for real time.

import { afterEach, describe, expect, it, vi } from "vitest";
import { planRemoval } from "./file-remove";
import type { SelectionEntry } from "./selection";
import {
    attachFileRemove,
    coversListing,
    FileRemove,
    listingFacts,
    StopGraceMs,
    type ListingFacts,
    type ListingStamp,
} from "./use-file-remove";

// The listing of this computer names an entry below the home folder "~/..." (#2899 review).
const file = (name: string): SelectionEntry => ({ path: `~/work/demo/${name}`, name, isDir: false });
const folder = (name: string): SelectionEntry => ({ path: `~/work/demo/${name}`, name, isDir: true });

function makeGate() {
    let open: () => void;
    const promise = new Promise<void>((resolve) => {
        open = resolve;
    });
    return { promise, open: () => open() };
}

type Trash = (path: string) => Promise<"trashed" | "invalid" | "missing" | "denied" | "failed">;

function makeRemoval(
    options: {
        conn?: string;
        trash?: Trash;
        deleteOnConnection?: (e: SelectionEntry, conn: string) => Promise<void>;
        graceMs?: number;
    } = {}
) {
    const trash = vi.fn(options.trash ?? (async () => "trashed" as const));
    const deleteOnConnection = vi.fn(options.deleteOnConnection ?? (async () => {}));
    const refresh = vi.fn();
    const closedRun = vi.fn();
    const removal = new FileRemove({ trash, deleteOnConnection, refresh, closedRun }, options.graceMs);
    // What the view says the listing is: the rows' own connection, and whether they are the ones shown now.
    const listing: ListingFacts = { conn: options.conn ?? "", current: true };
    removal.listing = () => ({ ...listing });
    return { removal, trash, deleteOnConnection, refresh, closedRun, listing };
}

const Deadline = { timeout: 30_000 };

afterEach(() => vi.useRealTimers());

describe("the question", () => {
    it("opens for two entries, freezes them, and touches nothing before the answer", () => {
        const { removal, trash, deleteOnConnection, refresh } = makeRemoval();
        const entries = [file("a.md"), file("b.md")];
        removal.ask(entries);
        expect(removal.phase).toBe("asking");
        expect(removal.busy).toBe(true);
        expect(trash).not.toHaveBeenCalled();
        expect(deleteOnConnection).not.toHaveBeenCalled();
        expect(refresh).not.toHaveBeenCalled();
        entries.length = 0;
        const state = removal.state;
        expect(state.phase === "asking" && state.plan.entries.map((e) => e.name)).toEqual(["a.md", "b.md"]);
    });

    it("opens for one folder, and for one entry on a connection", () => {
        const folderCase = makeRemoval();
        folderCase.removal.ask([folder("drafts")]);
        expect(folderCase.removal.phase).toBe("asking");
        const connectionCase = makeRemoval({ conn: "dev-box" });
        connectionCase.removal.ask([file("a.md")]);
        expect(connectionCase.removal.phase).toBe("asking");
        expect(connectionCase.deleteOnConnection).not.toHaveBeenCalled();
    });

    it("does not open for nothing, nor while another question or run is the panel's", () => {
        const { removal } = makeRemoval();
        removal.ask([]);
        expect(removal.phase).toBe("idle");
        removal.ask([file("a.md"), file("b.md")]);
        removal.ask([file("c.md"), file("d.md")]);
        const state = removal.state;
        expect(state.phase === "asking" && state.plan.entries.map((e) => e.name)).toEqual(["a.md", "b.md"]);
    });

    it("answers Cancel on Escape, and nothing is touched", () => {
        const { removal, trash, refresh } = makeRemoval();
        removal.ask([file("a.md"), file("b.md")]);
        expect(removal.keyWhileBusy({ key: "Escape" })).toBe(true);
        expect(removal.phase).toBe("idle");
        expect(trash).not.toHaveBeenCalled();
        expect(refresh).not.toHaveBeenCalled();
    });

    it("answers Cancel when the dialog is closed, when the view of the folder goes and when the panel goes", () => {
        for (const cancel of [
            (r: FileRemove) => r.cancelQuestion(),
            (r: FileRemove) => r.viewGone(),
            (r: FileRemove) => r.endAll(),
        ]) {
            const { removal, trash, deleteOnConnection, refresh } = makeRemoval();
            removal.ask([file("a.md"), folder("drafts")]);
            cancel(removal);
            expect(removal.phase).toBe("idle");
            removal.confirm();
            expect(removal.phase).toBe("idle");
            expect(trash).not.toHaveBeenCalled();
            expect(deleteOnConnection).not.toHaveBeenCalled();
            expect(refresh).not.toHaveBeenCalled();
        }
    });

    it("holds the keys of the listing while it is open: an arrow, a letter, Enter and Delete do nothing to it", () => {
        const { removal, trash } = makeRemoval();
        removal.ask([file("a.md"), file("b.md")]);
        for (const key of ["ArrowDown", "ArrowUp", "a", "Enter", " ", "Delete", "Backspace", "Home", "PageDown"]) {
            expect(removal.keyWhileBusy({ key }), key).toBe(true);
        }
        for (const key of ["Tab", "Shift", "Control", "Alt", "Meta"]) {
            expect(removal.keyWhileBusy({ key }), key).toBe(false);
        }
        expect(removal.phase).toBe("asking");
        expect(trash).not.toHaveBeenCalled();
    });

    it("leaves every key to the listing when nothing is asked", () => {
        const { removal } = makeRemoval();
        for (const key of ["Escape", "ArrowDown", "a", "Delete"]) {
            expect(removal.keyWhileBusy({ key }), key).toBeNull();
        }
    });
});

describe("the answer", () => {
    it("trashes exactly the list the question showed, whatever the selection became meanwhile", async () => {
        const { removal, trash, refresh } = makeRemoval();
        const shown = [file("a.md"), file("b.md")];
        removal.ask(shown);
        shown.splice(0, 2, file("other.md"), file("another.md"), file("third.md"));
        removal.confirm();
        await removal.settled;
        expect(trash.mock.calls.map(([path]) => path)).toEqual(["~/work/demo/a.md", "~/work/demo/b.md"]);
        expect(refresh).toHaveBeenCalledTimes(1);
        expect(removal.phase).toBe("idle");
    });

    it("runs a single file of this computer at once, with no question", async () => {
        const { removal, trash, refresh } = makeRemoval();
        removal.ask([file("a.md")]);
        await removal.settled;
        expect(trash).toHaveBeenCalledExactlyOnceWith("~/work/demo/a.md");
        expect(refresh).toHaveBeenCalledTimes(1);
        expect(removal.phase).toBe("idle");
    });

    it("shows its progress entry by entry while it runs", async () => {
        const gate = makeGate();
        const { removal } = makeRemoval({
            trash: async (path) => {
                if (path.endsWith("b.md")) {
                    await gate.promise;
                }
                return "trashed";
            },
        });
        removal.ask([file("a.md"), file("b.md"), file("c.md")]);
        removal.confirm();
        await vi.waitFor(() => {
            const state = removal.state;
            expect(state.phase === "running" && state.index).toBe(1);
        }, Deadline);
        const state = removal.state;
        expect(state.phase === "running" && state.total).toBe(3);
        gate.open();
        await removal.settled;
        expect(removal.phase).toBe("idle");
    });

    it("deletes on a connection after the answer, through the connection and never the trash", async () => {
        const { removal, trash, deleteOnConnection, refresh } = makeRemoval({ conn: "dev-box" });
        removal.ask([file("a.md"), folder("drafts")]);
        expect(deleteOnConnection).not.toHaveBeenCalled();
        removal.confirm();
        await removal.settled;
        expect(deleteOnConnection.mock.calls.map(([entry, conn]) => [entry.path, conn])).toEqual([
            ["~/work/demo/a.md", "dev-box"],
            ["~/work/demo/drafts", "dev-box"],
        ]);
        expect(trash).not.toHaveBeenCalled();
        expect(refresh).toHaveBeenCalledTimes(1);
    });

    it("does not start a second run on a second answer", async () => {
        const gate = makeGate();
        const { removal, trash } = makeRemoval({
            trash: async () => {
                await gate.promise;
                return "trashed";
            },
        });
        removal.ask([file("a.md"), file("b.md")]);
        removal.confirm();
        removal.confirm();
        removal.ask([file("c.md"), file("d.md")]);
        gate.open();
        await removal.settled;
        expect(trash.mock.calls.map(([path]) => path)).toEqual(["~/work/demo/a.md", "~/work/demo/b.md"]);
    });
});

describe("when something does not go through", () => {
    it("reports the entries that failed, keeps the others done, and refreshes once", async () => {
        const { removal, refresh, trash } = makeRemoval({
            trash: async (path) => (path.endsWith("b.md") ? "denied" : "trashed"),
        });
        removal.ask([file("a.md"), file("b.md"), file("c.md")]);
        removal.confirm();
        await removal.settled;
        const state = removal.state;
        expect(state.phase).toBe("report");
        if (state.phase !== "report") {
            return;
        }
        expect(state.report.done.map((e) => e.name)).toEqual(["a.md", "c.md"]);
        expect(state.report.failed.map((f) => f.item.name)).toEqual(["b.md"]);
        expect(trash).toHaveBeenCalledTimes(3);
        expect(refresh).toHaveBeenCalledTimes(1);
        expect(removal.busy).toBe(true);
    });

    it("closes the report on OK or on Escape, and the panel is the listing's again", async () => {
        for (const close of [(r: FileRemove) => r.dismissReport(), (r: FileRemove) => r.keyWhileBusy({ key: "Escape" })]) {
            const { removal } = makeRemoval({ trash: async () => "failed" });
            removal.ask([file("a.md")]);
            await removal.settled;
            expect(removal.phase).toBe("report");
            expect(removal.keyWhileBusy({ key: "ArrowDown" })).toBe(true);
            close(removal);
            expect(removal.phase).toBe("idle");
            expect(removal.keyWhileBusy({ key: "ArrowDown" })).toBeNull();
        }
    });

    it("reports a trash that rejects as failed entries, and never deletes instead", async () => {
        const { removal, deleteOnConnection } = makeRemoval({
            trash: async () => {
                throw new Error("the window cannot reach the main process");
            },
        });
        removal.ask([file("a.md")]);
        await removal.settled;
        const state = removal.state;
        expect(state.phase === "report" && state.report.failed.map((f) => f.item.name)).toEqual(["a.md"]);
        expect(deleteOnConnection).not.toHaveBeenCalled();
    });
});

describe("Stop", () => {
    it("takes effect between two entries: the one in progress finishes, the rest is left alone", async () => {
        const gate = makeGate();
        const { removal, trash, refresh } = makeRemoval({
            trash: async (path) => {
                if (path.endsWith("b.md")) {
                    await gate.promise;
                }
                return "trashed";
            },
        });
        removal.ask([file("a.md"), file("b.md"), file("c.md"), file("d.md")]);
        removal.confirm();
        await vi.waitFor(() => expect(trash).toHaveBeenCalledTimes(2), Deadline);
        removal.stop();
        const stopping = removal.state;
        expect(stopping.phase === "running" && stopping.stopping).toBe(true);
        expect(refresh).not.toHaveBeenCalled();
        gate.open();
        await removal.settled;
        expect(trash.mock.calls.map(([path]) => path)).toEqual(["~/work/demo/a.md", "~/work/demo/b.md"]);
        const state = removal.state;
        expect(state.phase).toBe("report");
        if (state.phase !== "report") {
            return;
        }
        expect(state.report.cancelled).toBe(true);
        expect(state.report.done.map((e) => e.name)).toEqual(["a.md", "b.md"]);
        expect(state.report.left.map((e) => e.name)).toEqual(["c.md", "d.md"]);
        expect(state.report.unknown).toEqual([]);
        expect(refresh).toHaveBeenCalledTimes(1);
    });

    it("is Escape while it runs, and every other key is held", async () => {
        const gate = makeGate();
        const { removal, trash } = makeRemoval({
            trash: async () => {
                await gate.promise;
                return "trashed";
            },
        });
        removal.ask([file("a.md"), file("b.md")]);
        removal.confirm();
        expect(removal.keyWhileBusy({ key: "ArrowDown" })).toBe(true);
        expect(removal.keyWhileBusy({ key: "Delete" })).toBe(true);
        expect(removal.keyWhileBusy({ key: "Escape" })).toBe(true);
        const state = removal.state;
        expect(state.phase === "running" && state.stopping).toBe(true);
        gate.open();
        await removal.settled;
        expect(trash).toHaveBeenCalledTimes(1);
    });

    it("is also what the end of the panel does to a run: nothing more is touched", async () => {
        const gate = makeGate();
        const { removal, trash } = makeRemoval({
            trash: async () => {
                await gate.promise;
                return "trashed";
            },
        });
        removal.ask([file("a.md"), file("b.md"), file("c.md")]);
        removal.confirm();
        removal.endAll();
        gate.open();
        await removal.settled;
        expect(trash).toHaveBeenCalledTimes(1);
    });

    it("does nothing when nothing runs", () => {
        const { removal } = makeRemoval();
        removal.stop();
        removal.dismissReport();
        removal.confirm();
        removal.cancelQuestion();
        expect(removal.phase).toBe("idle");
    });
});

// #2899 review (item 6): an entry that never answers must not hold the panel for ever.
describe("an entry that never answers", () => {
    it("is waited for a while after Stop, then given up: the panel is released and that entry is reported as unknown", async () => {
        vi.useFakeTimers();
        const never = new Promise<"trashed">(() => {});
        const { removal, trash, refresh } = makeRemoval({
            trash: (path) => (path.endsWith("b.md") ? never : Promise.resolve("trashed" as const)),
        });
        removal.ask([file("a.md"), file("b.md"), file("c.md")]);
        removal.confirm();
        await vi.waitFor(() => expect(trash).toHaveBeenCalledTimes(2), Deadline);
        removal.stop();
        // Within the wait, nothing is released: the entry may still answer.
        await vi.advanceTimersByTimeAsync(StopGraceMs - 1);
        expect(removal.phase).toBe("running");
        expect(refresh).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1);
        await removal.settled;
        const state = removal.state;
        expect(state.phase).toBe("report");
        if (state.phase !== "report") {
            return;
        }
        expect(state.report.done.map((e) => e.name)).toEqual(["a.md"]);
        expect(state.report.unknown.map((u) => u.item.name)).toEqual(["b.md"]);
        expect(state.report.failed).toEqual([]);
        expect(state.report.left.map((e) => e.name)).toEqual(["c.md"]);
        expect(trash).toHaveBeenCalledTimes(2);
        expect(refresh).toHaveBeenCalledTimes(1);
        // The report is the panel's: OK releases it.
        removal.dismissReport();
        expect(removal.phase).toBe("idle");
        expect(removal.keyWhileBusy({ key: "ArrowDown" })).toBeNull();
    });

    it("changes nothing when it answers after it was given up on", async () => {
        vi.useFakeTimers();
        const gate = makeGate();
        const { removal, trash, refresh } = makeRemoval({
            graceMs: 10,
            trash: async (path) => {
                if (path.endsWith("a.md")) {
                    await gate.promise;
                    throw new Error("late failure");
                }
                return "trashed";
            },
        });
        removal.ask([file("a.md"), file("b.md")]);
        removal.confirm();
        await vi.waitFor(() => expect(trash).toHaveBeenCalledTimes(1), Deadline);
        removal.stop();
        await vi.advanceTimersByTimeAsync(10);
        await removal.settled;
        const before = removal.state;
        gate.open();
        await vi.advanceTimersByTimeAsync(10);
        expect(removal.state).toBe(before);
        expect(trash).toHaveBeenCalledTimes(1);
        expect(refresh).toHaveBeenCalledTimes(1);
        const state = removal.state;
        expect(state.phase === "report" && state.report.unknown.map((u) => u.item.name)).toEqual(["a.md"]);
    });

    it("does not give up on an entry that answers within the wait: it is reported as it went", async () => {
        vi.useFakeTimers();
        const gate = makeGate();
        const { removal, trash } = makeRemoval({
            graceMs: 50,
            trash: async (path) => {
                if (path.endsWith("b.md")) {
                    await gate.promise;
                    return "denied";
                }
                return "trashed";
            },
        });
        removal.ask([file("a.md"), file("b.md"), file("c.md")]);
        removal.confirm();
        await vi.waitFor(() => expect(trash).toHaveBeenCalledTimes(2), Deadline);
        removal.stop();
        await vi.advanceTimersByTimeAsync(49);
        gate.open();
        await removal.settled;
        await vi.advanceTimersByTimeAsync(1000);
        const state = removal.state;
        expect(state.phase).toBe("report");
        if (state.phase !== "report") {
            return;
        }
        expect(state.report.unknown).toEqual([]);
        expect(state.report.failed.map((f) => f.item.name)).toEqual(["b.md"]);
        expect(state.report.left.map((e) => e.name)).toEqual(["c.md"]);
    });

    // #2899 round 2 (item 5): closing the panel must not leave the wait of a Stop that was pressed before, nor the run, hanging.
    it("is still given up on when the panel is closed after Stop: its wait goes on, and the run settles", async () => {
        vi.useFakeTimers();
        const { removal, trash, closedRun } = makeRemoval({
            graceMs: 10,
            trash: () => new Promise<"trashed">(() => {}),
        });
        removal.ask([file("a.md"), file("b.md")]);
        removal.confirm();
        await vi.waitFor(() => expect(trash).toHaveBeenCalledTimes(1), Deadline);
        removal.stop();
        removal.endAll();
        expect(removal.graceTimer).not.toBeNull();
        await vi.advanceTimersByTimeAsync(10);
        await removal.settled;
        expect(removal.phase).toBe("idle");
        expect(closedRun).toHaveBeenCalledTimes(1);
        expect(trash).toHaveBeenCalledTimes(1);
    });
});

// #2899 round 2 (item 5): a run that was going when the panel closed has no report to show, and no one to read it.
describe("a run when the panel is closed", () => {
    it("says how many went through and how many did not, by the app's own notice, once it ends", async () => {
        const gate = makeGate();
        const { removal, closedRun, refresh, trash } = makeRemoval({
            trash: async (path) => {
                if (path.endsWith("b.md")) {
                    await gate.promise;
                }
                return "trashed";
            },
        });
        removal.ask([file("a.md"), file("b.md"), file("c.md"), file("d.md")]);
        removal.confirm();
        // The panel closes while b is the entry in progress.
        await vi.waitFor(() => expect(trash).toHaveBeenCalledTimes(2), Deadline);
        removal.endAll();
        expect(closedRun).not.toHaveBeenCalled();
        gate.open();
        await removal.settled;
        expect(closedRun).toHaveBeenCalledTimes(1);
        const [plan, report] = closedRun.mock.calls[0];
        expect(plan.mode).toBe("trash");
        expect(report.done.map((e: SelectionEntry) => e.name).sort()).toEqual(["a.md", "b.md"]);
        expect(report.left.map((e: SelectionEntry) => e.name)).toEqual(["c.md", "d.md"]);
        expect(report.cancelled).toBe(true);
        expect(removal.phase).toBe("idle");
        expect(refresh).toHaveBeenCalledTimes(1);
    });

    it("hands over the entries that failed with those that went and those it left alone", async () => {
        const gate = makeGate();
        const { removal, closedRun, trash } = makeRemoval({
            trash: async (path) => {
                if (path.endsWith("b.md")) {
                    await gate.promise;
                    return "denied";
                }
                return "trashed";
            },
        });
        removal.ask([file("a.md"), file("b.md"), file("c.md")]);
        removal.confirm();
        await vi.waitFor(() => expect(trash).toHaveBeenCalledTimes(2), Deadline);
        removal.endAll();
        gate.open();
        await removal.settled;
        const [, report] = closedRun.mock.calls[0];
        expect(report.done.map((e: SelectionEntry) => e.name)).toEqual(["a.md"]);
        expect(report.failed.map((f: { item: SelectionEntry }) => f.item.name)).toEqual(["b.md"]);
        expect(report.left.map((e: SelectionEntry) => e.name)).toEqual(["c.md"]);
    });

    it("tells nothing of a question that was open: nothing was touched", () => {
        const { removal, closedRun, trash } = makeRemoval();
        removal.ask([file("a.md"), file("b.md")]);
        removal.endAll();
        removal.confirm();
        expect(removal.phase).toBe("idle");
        expect(trash).not.toHaveBeenCalled();
        expect(closedRun).not.toHaveBeenCalled();
    });

    it("tells nothing when the run was over before the panel closed, whose report it already showed", async () => {
        const { removal, closedRun } = makeRemoval({ trash: async () => "denied" });
        removal.ask([file("a.md"), file("b.md")]);
        removal.confirm();
        await removal.settled;
        expect(removal.phase).toBe("report");
        removal.endAll();
        expect(closedRun).not.toHaveBeenCalled();
    });

    it("hands the notice a run that went through in full too, and leaves it to the notice to say nothing", async () => {
        const gate = makeGate();
        const { removal, closedRun } = makeRemoval({
            trash: async () => {
                await gate.promise;
                return "trashed";
            },
        });
        removal.ask([file("a.md")]);
        await vi.waitFor(() => expect(removal.phase).toBe("running"), Deadline);
        removal.endAll();
        gate.open();
        await removal.settled;
        expect(closedRun).toHaveBeenCalledTimes(1);
        expect(closedRun.mock.calls[0][1].done.map((e: SelectionEntry) => e.name)).toEqual(["a.md"]);
    });

    it("gives up on an entry that never answers after the panel is closed, so the run and its notice are not left hanging", async () => {
        vi.useFakeTimers();
        const { removal, trash, closedRun } = makeRemoval({
            graceMs: StopGraceMs,
            trash: (path) => (path.endsWith("b.md") ? new Promise<"trashed">(() => {}) : Promise.resolve("trashed" as const)),
        });
        removal.ask([file("a.md"), file("b.md"), file("c.md")]);
        removal.confirm();
        await vi.waitFor(() => expect(trash).toHaveBeenCalledTimes(2), Deadline);
        removal.endAll();
        expect(removal.graceTimer).not.toBeNull();
        await vi.advanceTimersByTimeAsync(StopGraceMs - 1);
        expect(closedRun).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1);
        await removal.settled;
        expect(closedRun).toHaveBeenCalledTimes(1);
        const [, report] = closedRun.mock.calls[0];
        expect(report.done.map((e: SelectionEntry) => e.name)).toEqual(["a.md"]);
        expect(report.unknown.map((u: { item: SelectionEntry }) => u.item.name)).toEqual(["b.md"]);
        expect(report.left.map((e: SelectionEntry) => e.name)).toEqual(["c.md"]);
        expect(removal.phase).toBe("idle");
        expect(trash).toHaveBeenCalledTimes(2);
    });

    it("keeps the wait of a Stop already pressed, never starting a second one", async () => {
        vi.useFakeTimers();
        const { removal, trash } = makeRemoval({ graceMs: 100, trash: () => new Promise<"trashed">(() => {}) });
        removal.ask([file("a.md"), file("b.md")]);
        removal.confirm();
        await vi.waitFor(() => expect(trash).toHaveBeenCalledTimes(1), Deadline);
        removal.stop();
        const timer = removal.graceTimer;
        expect(timer).not.toBeNull();
        await vi.advanceTimersByTimeAsync(60);
        removal.endAll();
        expect(removal.graceTimer).toBe(timer);
        await vi.advanceTimersByTimeAsync(40);
        await removal.settled;
        expect(removal.phase).toBe("idle");
    });
});

// #2899 review (item 3): one press, one action; and nothing while the rows are not the ones shown.
describe("a held key and a listing that has not come back", () => {
    it("does not take an auto-repeat for a press: it answers nothing, whatever the key", () => {
        const asking = makeRemoval();
        asking.removal.ask([file("a.md"), file("b.md")]);
        for (const key of ["Escape", "Enter", " ", "Delete", "Backspace", "a"]) {
            expect(asking.removal.keyWhileBusy({ key, repeat: true }), key).toBe(true);
        }
        expect(asking.removal.phase).toBe("asking");
        expect(asking.removal.keyWhileBusy({ key: "Escape", repeat: false })).toBe(true);
        expect(asking.removal.phase).toBe("idle");
    });

    it("does not stop a run, nor close a report, on the repeat of Escape", async () => {
        const gate = makeGate();
        const running = makeRemoval({
            trash: async (path) => {
                await gate.promise;
                return path.endsWith("a.md") ? "denied" : "trashed";
            },
        });
        running.removal.ask([file("a.md"), file("b.md")]);
        running.removal.confirm();
        expect(running.removal.keyWhileBusy({ key: "Escape", repeat: true })).toBe(true);
        const state = running.removal.state;
        expect(state.phase === "running" && state.stopping).toBe(false);
        gate.open();
        await running.removal.settled;
        expect(running.removal.phase).toBe("report");
        expect(running.removal.keyWhileBusy({ key: "Escape", repeat: true })).toBe(true);
        expect(running.removal.phase).toBe("report");
        running.removal.keyWhileBusy({ key: "Escape" });
        expect(running.removal.phase).toBe("idle");
    });

    it("still lets Tab and the modifiers move on, repeating or not", () => {
        const { removal } = makeRemoval();
        removal.ask([file("a.md"), file("b.md")]);
        for (const key of ["Tab", "Shift", "Control", "Alt", "Meta"]) {
            expect(removal.keyWhileBusy({ key, repeat: true }), key).toBe(false);
        }
    });

    it("asks nothing while the listing is not the one shown, and asks again once it is", async () => {
        const { removal, trash, listing } = makeRemoval();
        listing.current = false;
        removal.ask([file("a.md")]);
        removal.ask([file("a.md"), file("b.md")]);
        await removal.settled;
        expect(removal.phase).toBe("idle");
        expect(trash).not.toHaveBeenCalled();
        listing.current = true;
        removal.ask([file("a.md"), file("b.md")]);
        expect(removal.phase).toBe("asking");
    });

    it("takes a second press only once the listing is back from the run: the rows slid under the cursor", async () => {
        const { removal, trash, refresh, listing } = makeRemoval();
        refresh.mockImplementation(() => {
            listing.current = false;
        });
        removal.ask([file("a.md")]);
        await removal.settled;
        expect(trash).toHaveBeenCalledTimes(1);
        // The next row moved under the cursor, but the listing has not been read again.
        removal.ask([file("b.md")]);
        await removal.settled;
        expect(trash).toHaveBeenCalledTimes(1);
        expect(removal.phase).toBe("idle");
        listing.current = true;
        removal.ask([file("c.md")]);
        await removal.settled;
        expect(trash.mock.calls.map(([path]) => path)).toEqual(["~/work/demo/a.md", "~/work/demo/c.md"]);
    });
});

// #2899 review (item 8): the plan is about the rows the panel holds, with the connection they came with.
describe("the rows and the connection they came with", () => {
    it("plans with the connection of the rows, not the one the panel names now", async () => {
        const { removal, deleteOnConnection, trash, listing } = makeRemoval({ conn: "old-box" });
        removal.ask([file("a.md")]);
        const asking = removal.state;
        expect(asking.phase === "asking" && [asking.plan.mode, asking.plan.conn]).toEqual(["delete", "old-box"]);
        removal.cancelQuestion();
        listing.conn = "";
        removal.ask([file("a.md")]);
        await removal.settled;
        expect(trash).toHaveBeenCalledExactlyOnceWith("~/work/demo/a.md");
        expect(deleteOnConnection).not.toHaveBeenCalled();
    });

    it("never acts on the old connection's rows while the new connection's listing loads", async () => {
        const { removal, deleteOnConnection, trash } = makeRemoval({ conn: "old-box" });
        // The panel now names another connection: the rows are not its own, so the facts say they are not current.
        removal.listing = () => listingFacts({ conn: "old-box", dirPath: "~/work/demo", version: 3 }, { conn: "new-box", dirPath: "~/work/demo", version: 3 });
        removal.ask([file("a.md"), file("b.md")]);
        await removal.settled;
        expect(removal.phase).toBe("idle");
        expect(deleteOnConnection).not.toHaveBeenCalled();
        expect(trash).not.toHaveBeenCalled();
    });
});

describe("listingFacts", () => {
    const rows: ListingStamp = { conn: "dev-box", dirPath: "~/work/demo", version: 4 };

    it("is current only for the connection, the folder and the refresh the rows were read for", () => {
        expect(listingFacts(rows, { ...rows })).toEqual({ conn: "dev-box", current: true });
        expect(listingFacts(rows, { ...rows, conn: "other-box" }).current).toBe(false);
        expect(listingFacts(rows, { ...rows, dirPath: "~/work/other" }).current).toBe(false);
        expect(listingFacts(rows, { ...rows, version: 5 }).current).toBe(false);
    });

    it("is not current while the rows are being computed, and names the connection of the rows even then", () => {
        expect(listingFacts(rows, { ...rows, ready: false })).toEqual({ conn: "dev-box", current: false });
        expect(listingFacts(rows, { ...rows, ready: true }).current).toBe(true);
        expect(listingFacts({ conn: null, dirPath: null, version: -1 }, { ...rows }).current).toBe(false);
        expect(listingFacts({ conn: null, dirPath: null, version: -1 }, { ...rows }).conn).toBe("");
    });
});

// #2899 review (item 4): the view is made again for each folder; the run is on the panel's model.
describe("a folder change during a run", () => {
    it("keeps the run going and its report: the view that went was only a view", async () => {
        const gate = makeGate();
        const { removal, trash } = makeRemoval({
            trash: async (path) => {
                if (path.endsWith("a.md")) {
                    await gate.promise;
                    return "denied";
                }
                return "trashed";
            },
        });
        removal.ask([file("a.md"), file("b.md"), file("c.md")]);
        removal.confirm();
        await vi.waitFor(() => expect(trash).toHaveBeenCalledTimes(1), Deadline);
        // The view of the folder is gone, the view of the next one comes.
        removal.viewGone();
        expect(removal.phase).toBe("running");
        gate.open();
        await removal.settled;
        expect(trash).toHaveBeenCalledTimes(3);
        const state = removal.state;
        expect(state.phase).toBe("report");
        expect(state.phase === "report" && state.report.failed.map((f) => f.item.name)).toEqual(["a.md"]);
    });

    it("keeps a report that was open, and cancels a question that was open", async () => {
        const reported = makeRemoval({ trash: async () => "failed" });
        reported.removal.ask([file("a.md")]);
        await reported.removal.settled;
        reported.removal.viewGone();
        expect(reported.removal.phase).toBe("report");
        const asking = makeRemoval();
        asking.removal.ask([file("a.md"), file("b.md")]);
        asking.removal.viewGone();
        expect(asking.removal.phase).toBe("idle");
        expect(asking.trash).not.toHaveBeenCalled();
    });

    it("ends the run between two entries when the panel is closed, whatever view is shown", async () => {
        const gate = makeGate();
        const { removal, trash } = makeRemoval({
            trash: async () => {
                await gate.promise;
                return "trashed";
            },
        });
        removal.ask([file("a.md"), file("b.md"), file("c.md")]);
        removal.confirm();
        removal.viewGone();
        removal.endAll();
        gate.open();
        await removal.settled;
        expect(trash).toHaveBeenCalledTimes(1);
    });
});

// #2899 round 2 (item 4): the view of a folder is keyed by its path, so the same path on another connection keeps the
// view, and `viewGone` is never called. The view says which connection and folder it shows, and a question asked for
// another one is Cancel: the entries it names are on the connection that was left.
describe("a connection that changes under a question", () => {
    const here = `\u0000~/work/demo`;
    const there = `dev-box\u0000~/work/demo`;

    it("cancels the question when the connection changes and the path stays the same", () => {
        const { removal, trash } = makeRemoval();
        removal.shownFolder(here);
        removal.ask([file("a.md"), file("b.md")]);
        expect(removal.phase).toBe("asking");
        removal.shownFolder(there);
        expect(removal.phase).toBe("idle");
        removal.confirm();
        expect(trash).not.toHaveBeenCalled();
    });

    it("cancels it when the folder changes too, and keeps it while the same folder is said again", () => {
        const { removal } = makeRemoval();
        removal.shownFolder(here);
        removal.ask([file("a.md"), file("b.md")]);
        removal.shownFolder(here);
        expect(removal.phase).toBe("asking");
        removal.shownFolder(`\u0000~/work/other`);
        expect(removal.phase).toBe("idle");
    });

    it("never answers for the developer: the connection changing over a question cannot confirm it", () => {
        const { removal, deleteOnConnection, trash } = makeRemoval({ conn: "dev-box" });
        removal.shownFolder(there);
        removal.ask([file("a.md")]);
        expect(removal.phase).toBe("asking");
        removal.shownFolder(here);
        expect(removal.phase).toBe("idle");
        expect(deleteOnConnection).not.toHaveBeenCalled();
        expect(trash).not.toHaveBeenCalled();
    });

    it("leaves a run and a report alone: they are drawn by the view of whichever folder is shown", async () => {
        const gate = makeGate();
        const running = makeRemoval({
            trash: async () => {
                await gate.promise;
                return "failed";
            },
        });
        running.removal.shownFolder(here);
        running.removal.ask([file("a.md"), file("b.md")]);
        running.removal.confirm();
        running.removal.shownFolder(there);
        expect(running.removal.phase).toBe("running");
        gate.open();
        await running.removal.settled;
        expect(running.removal.phase).toBe("report");
        running.removal.shownFolder(here);
        expect(running.removal.phase).toBe("report");
    });
});

describe("the controller of a panel's model", () => {
    function makeModel() {
        const disposed = vi.fn();
        const model = { dispose: disposed };
        const trash = vi.fn(async () => "trashed" as const);
        const removal = attachFileRemove(model, { trash, deleteOnConnection: vi.fn(), refresh: vi.fn() });
        removal.listing = () => ({ conn: "", current: true });
        return { model, removal, disposed, trash };
    }

    it("is one controller for the model, which is what the view of each folder finds", () => {
        const { removal } = makeModel();
        expect(removal).toBeInstanceOf(FileRemove);
    });

    it("ends the run and calls the model's own disposal when the model is disposed", async () => {
        const gate = makeGate();
        const disposed = vi.fn();
        const model = { dispose: disposed };
        const trash = vi.fn(async () => {
            await gate.promise;
            return "trashed" as const;
        });
        const removal = attachFileRemove(model, { trash, deleteOnConnection: vi.fn(), refresh: vi.fn() });
        removal.listing = () => ({ conn: "", current: true });
        removal.ask([file("a.md"), file("b.md"), file("c.md")]);
        removal.confirm();
        model.dispose();
        expect(disposed).toHaveBeenCalledTimes(1);
        gate.open();
        await removal.settled;
        expect(trash).toHaveBeenCalledTimes(1);
    });

    it("cancels an open question when the model is disposed", () => {
        const { model, removal } = makeModel();
        removal.ask([file("a.md"), file("b.md")]);
        model.dispose();
        expect(removal.phase).toBe("idle");
    });

    it("tells what a run left when the model is disposed during it, through the notice the services were given", async () => {
        const gate = makeGate();
        const closedRun = vi.fn();
        const model = { dispose: vi.fn() };
        const trash = vi.fn(async () => {
            await gate.promise;
            return "trashed" as const;
        });
        const removal = attachFileRemove(model, { trash, deleteOnConnection: vi.fn(), refresh: vi.fn(), closedRun });
        removal.listing = () => ({ conn: "", current: true });
        removal.ask([file("a.md"), file("b.md"), file("c.md")]);
        removal.confirm();
        model.dispose();
        gate.open();
        await removal.settled;
        expect(closedRun).toHaveBeenCalledTimes(1);
        const [plan, report] = closedRun.mock.calls[0];
        expect(plan.entries).toHaveLength(3);
        expect([report.done.length, report.left.length]).toEqual([1, 2]);
    });
});

describe("coversListing", () => {
    it("is true while a question or a report stands over the listing, and only then", () => {
        const plan = planRemoval("", [file("a.md"), file("b.md")]);
        const report = { total: 2, done: [], failed: [], unknown: [], left: [], cancelled: false };
        expect(coversListing({ phase: "idle" })).toBe(false);
        expect(coversListing({ phase: "asking", plan })).toBe(true);
        expect(coversListing({ phase: "running", plan, index: 0, total: 2, stopping: false })).toBe(false);
        expect(coversListing({ phase: "report", plan, report })).toBe(true);
    });
});
