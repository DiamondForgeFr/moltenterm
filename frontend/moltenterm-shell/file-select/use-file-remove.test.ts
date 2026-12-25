// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What the panel holds of Move to trash and Delete permanently (FR-FILE-006 AC-6, AC-7, AC-11, TC-FILE-006): the question
// before anything is touched, the answers, the run, Stop and the report. The controller is built as the hook builds it
// and driven by calls: no React, no clock, a fake trash and a fake connection.

import { describe, expect, it, vi } from "vitest";
import type { SelectionEntry } from "./selection";
import { FileRemove, type FileRemoveOptions, type RemovalState } from "./use-file-remove";

const file = (name: string): SelectionEntry => ({ path: `/work/demo/${name}`, name, isDir: false });
const folder = (name: string): SelectionEntry => ({ path: `/work/demo/${name}`, name, isDir: true });

function makeGate() {
    let open: () => void;
    const promise = new Promise<void>((resolve) => {
        open = resolve;
    });
    return { promise, open: () => open() };
}

type Trash = (path: string) => Promise<"trashed" | "invalid" | "missing" | "denied" | "failed">;

function makeRemoval(
    options: { conn?: string; trash?: Trash; deleteOnConnection?: (e: SelectionEntry, conn: string) => Promise<void> } = {}
) {
    const trash = vi.fn(options.trash ?? (async () => "trashed" as const));
    const deleteOnConnection = vi.fn(options.deleteOnConnection ?? (async () => {}));
    const refresh = vi.fn();
    const removal = new FileRemove();
    removal.opts = {
        folderKey: "local\u0000/work/demo",
        conn: options.conn ?? "",
        services: { trash, deleteOnConnection, refresh },
    } as FileRemoveOptions;
    const states: RemovalState[] = [];
    removal.setState = (state) => states.push(state);
    return { removal, trash, deleteOnConnection, refresh, states };
}

const Deadline = { timeout: 30_000 };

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

    it("answers Cancel when the dialog is closed, when the folder changes and when the panel goes", () => {
        for (const cancel of [
            (r: FileRemove) => r.cancelQuestion(),
            (r: FileRemove) => r.reset(),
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
        expect(trash.mock.calls.map(([path]) => path)).toEqual(["/work/demo/a.md", "/work/demo/b.md"]);
        expect(refresh).toHaveBeenCalledTimes(1);
        expect(removal.phase).toBe("idle");
    });

    it("runs a single file of this computer at once, with no question", async () => {
        const { removal, trash, refresh } = makeRemoval();
        removal.ask([file("a.md")]);
        await removal.settled;
        expect(trash).toHaveBeenCalledExactlyOnceWith("/work/demo/a.md");
        expect(refresh).toHaveBeenCalledTimes(1);
        expect(removal.phase).toBe("idle");
    });

    it("shows its progress entry by entry while it runs", async () => {
        const gate = makeGate();
        const { removal, states } = makeRemoval({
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
        expect(states.filter((s) => s.phase === "running").length).toBeGreaterThanOrEqual(3);
        expect(removal.phase).toBe("idle");
    });

    it("deletes on a connection after the answer, through the connection and never the trash", async () => {
        const { removal, trash, deleteOnConnection, refresh } = makeRemoval({ conn: "dev-box" });
        removal.ask([file("a.md"), folder("drafts")]);
        expect(deleteOnConnection).not.toHaveBeenCalled();
        removal.confirm();
        await removal.settled;
        expect(deleteOnConnection.mock.calls.map(([entry, conn]) => [entry.path, conn])).toEqual([
            ["/work/demo/a.md", "dev-box"],
            ["/work/demo/drafts", "dev-box"],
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
        expect(trash.mock.calls.map(([path]) => path)).toEqual(["/work/demo/a.md", "/work/demo/b.md"]);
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
        expect(trash.mock.calls.map(([path]) => path)).toEqual(["/work/demo/a.md", "/work/demo/b.md"]);
        const state = removal.state;
        expect(state.phase).toBe("report");
        if (state.phase !== "report") {
            return;
        }
        expect(state.report.cancelled).toBe(true);
        expect(state.report.done.map((e) => e.name)).toEqual(["a.md", "b.md"]);
        expect(state.report.left.map((e) => e.name)).toEqual(["c.md", "d.md"]);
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
