// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The rules of Move to trash and Delete permanently (FR-FILE-006 AC-6, AC-7, AC-11, TC-FILE-006): when the panel asks,
// what the question says, what runs after the answer, and what is reported. Pure: the trash and the connection's delete
// are fakes, nothing here touches a file.

import { describe, expect, it, vi } from "vitest";
import { t, tCount } from "../i18n/i18n";
import { makeBulkCancel, type BulkReport } from "./bulk";
import {
    closedNotice,
    connectionDeleteData,
    DeleteTimeoutMs,
    DeleteWindowTimeoutMs,
    deleteWhy,
    displayName,
    isNoAnswer,
    makeRemoveServices,
    entryCounts,
    hasNothingToReport,
    needsQuestion,
    planRemoval,
    removalQuestion,
    removeModeFor,
    reportText,
    runRemoval,
    trashReason,
    type RemoveServices,
    type Say,
} from "./file-remove";
import type { SelectionEntry } from "./selection";

const say: Say = { t, tc: tCount };

const file = (name: string): SelectionEntry => ({ path: `~/work/demo/${name}`, name, isDir: false });
const folder = (name: string): SelectionEntry => ({ path: `~/work/demo/${name}`, name, isDir: true });

function makeServices(overrides: Partial<RemoveServices> = {}) {
    const calls: string[] = [];
    const services = {
        trash: vi.fn(async (path: string) => {
            calls.push(`trash ${path}`);
            return "trashed" as const;
        }),
        deleteOnConnection: vi.fn(async (entry: SelectionEntry, conn: string) => {
            calls.push(`delete ${conn} ${entry.path}`);
        }),
        refresh: vi.fn(() => {
            calls.push("refresh");
        }),
        ...overrides,
    };
    return { services, calls };
}

describe("where an entry goes", () => {
    it("is the trash on this computer and a permanent deletion on a connection, which has no trash", () => {
        for (const conn of ["", "local", "local:main", undefined, null]) {
            expect(removeModeFor(conn), String(conn)).toBe("trash");
        }
        for (const conn of ["dev-box", "user@host:22", "wsl://Ubuntu"]) {
            expect(removeModeFor(conn), conn).toBe("delete");
        }
    });
});

describe("the plan", () => {
    it("freezes the entries it was given, whatever happens to the selection afterwards", () => {
        const entries = [file("a.md"), folder("drafts")];
        const plan = planRemoval("", entries);
        entries[0].name = "changed.md";
        entries[0].path = "/elsewhere/changed.md";
        entries.push(file("late.md"));
        entries.length = 1;
        expect(plan.entries).toEqual([file("a.md"), folder("drafts")]);
        expect(plan.mode).toBe("trash");
        expect(Object.isFrozen(plan)).toBe(true);
        expect(Object.isFrozen(plan.entries)).toBe(true);
        expect(() => (plan.entries as SelectionEntry[]).push(file("x"))).toThrow();
        expect(() => ((plan.entries[0] as SelectionEntry).path = "/x")).toThrow();
    });

    it("reads the mode from the connection it is made for", () => {
        expect(planRemoval("", [file("a")]).mode).toBe("trash");
        expect(planRemoval("dev-box", [file("a")])).toMatchObject({ mode: "delete", conn: "dev-box" });
    });
});

describe("when the panel asks", () => {
    it("does not ask for one file of this computer, which the trash can give back", () => {
        expect(needsQuestion(planRemoval("", [file("a.md")]))).toBe(false);
        expect(needsQuestion(planRemoval("local", [file("a.md")]))).toBe(false);
    });

    it("asks at two entries or more, and as soon as one is a folder", () => {
        expect(needsQuestion(planRemoval("", [file("a.md"), file("b.md")]))).toBe(true);
        expect(needsQuestion(planRemoval("", [folder("drafts")]))).toBe(true);
        expect(needsQuestion(planRemoval("", [file("a.md"), folder("drafts")]))).toBe(true);
    });

    it("always asks on a connection, for one entry as for many", () => {
        expect(needsQuestion(planRemoval("dev-box", [file("a.md")]))).toBe(true);
        expect(needsQuestion(planRemoval("dev-box", [folder("drafts")]))).toBe(true);
        expect(needsQuestion(planRemoval("dev-box", [file("a.md"), file("b.md")]))).toBe(true);
    });
});

describe("what the question says", () => {
    it("counts the files and the folders and names the first three", () => {
        const plan = planRemoval("", [
            file("alpha.md"),
            file("bravo.md"),
            folder("charlie"),
            file("delta.md"),
            folder("echo"),
        ]);
        const question = removalQuestion(plan, say);
        expect(question.title).toBe("Move 5 items to the trash?");
        expect(question.body).toBe("3 files and 2 folders: alpha.md, bravo.md, charlie and 2 more.");
        expect(question.note).toBe("You can restore them from the trash of this computer.");
        expect(question.confirm).toBe("Move to trash");
        expect(question.callout).toBeUndefined();
    });

    it("says files when there are only files, and folders when there are only folders", () => {
        const files = removalQuestion(planRemoval("", [file("a.md"), file("b.md"), file("c.md")]), say);
        expect(files.title).toBe("Move 3 files to the trash?");
        expect(files.body).toBe("3 files: a.md, b.md, c.md.");
        const one = removalQuestion(planRemoval("", [folder("drafts")]), say);
        expect(one.title).toBe("Move 1 item to the trash?");
        expect(one.body).toBe("1 folder: drafts.");
        expect(one.note).toBe("You can restore it from the trash of this computer.");
    });

    it("on a connection says it cannot be undone, names the connection, and asks for Delete permanently", () => {
        const question = removalQuestion(planRemoval("dev-box", [file("a.md")]), say);
        expect(question.title).toBe("Delete 1 file permanently?");
        expect(question.callout).toBe("dev-box has no trash: this cannot be undone.");
        expect(question.confirm).toBe("Delete permanently");
        expect(question.note).toBeUndefined();
        const many = removalQuestion(planRemoval("dev-box", [file("a.md"), folder("drafts")]), say);
        expect(many.title).toBe("Delete 2 items permanently?");
        expect(many.body).toBe("1 file and 1 folder: a.md, drafts.");
    });

    it("shows a name that holds control or bidirectional characters as the replacement character", () => {
        const hostile = "report\u202Efdp.exe\u0007\nseen";
        expect(displayName(hostile)).toBe("report\ufffdfdp.exe\ufffd\ufffdseen");
        expect(displayName("résumé 日本語.md")).toBe("résumé 日本語.md");
        const question = removalQuestion(planRemoval("", [file(hostile), file("b.md")]), say);
        const hostileChars = Array.from(question.body).filter((char) => {
            const code = char.codePointAt(0);
            return code < 0x20 || (code >= 0x202a && code <= 0x202e);
        });
        expect(hostileChars).toEqual([]);
    });

    it("counts the files and the folders of a list", () => {
        expect(entryCounts([file("a"), folder("b"), folder("c")])).toEqual({ files: 1, folders: 2 });
        expect(entryCounts([])).toEqual({ files: 0, folders: 0 });
    });
});

describe("what runs after the answer", () => {
    it("trashes each entry of the plan, in order, and refreshes once", async () => {
        const { services, calls } = makeServices();
        const plan = planRemoval("", [file("a.md"), folder("drafts"), file("b.md")]);
        const report = await runRemoval(plan, services);
        expect(calls).toEqual([
            "trash ~/work/demo/a.md",
            "trash ~/work/demo/drafts",
            "trash ~/work/demo/b.md",
            "refresh",
        ]);
        expect(report.done).toEqual(plan.entries);
        expect(report.failed).toEqual([]);
        expect(services.deleteOnConnection).not.toHaveBeenCalled();
        expect(hasNothingToReport(report)).toBe(true);
    });

    it("hands the trash the path of the entry as listed, a link's own path included", async () => {
        const link: SelectionEntry = { path: "~/work/demo/shared", name: "shared", isDir: true };
        const { services } = makeServices();
        await runRemoval(planRemoval("", [link]), services);
        expect(services.trash).toHaveBeenCalledExactlyOnceWith("~/work/demo/shared");
    });

    it("keeps what the trash did not take, says why, and carries on with the others", async () => {
        const { services, calls } = makeServices({
            trash: vi.fn(async (path: string) => {
                calls.push(`trash ${path}`);
                if (path.endsWith("b.md")) {
                    return "denied" as const;
                }
                if (path.endsWith("c.md")) {
                    return "missing" as const;
                }
                if (path.endsWith("d.md")) {
                    return "invalid" as const;
                }
                if (path.endsWith("e.md")) {
                    return "failed" as const;
                }
                return "trashed" as const;
            }),
        });
        const plan = planRemoval("", ["a", "b", "c", "d", "e", "f"].map((n) => file(`${n}.md`)));
        const report = await runRemoval(plan, services);
        expect(report.done.map((e) => e.name)).toEqual(["a.md", "f.md"]);
        expect(report.failed.map((f) => [f.item.name, f.reason])).toEqual([
            ["b.md", "Permission denied"],
            ["c.md", "Missing: removed meanwhile"],
            ["d.md", "This path cannot be moved to the trash"],
            ["e.md", "The trash did not take it"],
        ]);
        expect(calls.filter((c) => c.startsWith("trash"))).toHaveLength(6);
        expect(calls.filter((c) => c === "refresh")).toHaveLength(1);
    });

    it("never falls back to a permanent deletion when the trash refuses or throws", async () => {
        const { services } = makeServices({
            trash: vi.fn(async (path: string) => {
                if (path.endsWith("a.md")) {
                    throw new Error("the window cannot reach the main process");
                }
                return "failed" as const;
            }),
        });
        const report = await runRemoval(planRemoval("", [file("a.md"), file("b.md")]), services);
        expect(report.done).toEqual([]);
        expect(report.failed.map((f) => f.item.name)).toEqual(["a.md", "b.md"]);
        expect(services.deleteOnConnection).not.toHaveBeenCalled();
    });

    it("deletes on a connection through the backend, never through the trash", async () => {
        const { services, calls } = makeServices();
        const plan = planRemoval("dev-box", [file("a.md"), folder("drafts")]);
        const report = await runRemoval(plan, services);
        expect(calls).toEqual([
            "delete dev-box ~/work/demo/a.md",
            "delete dev-box ~/work/demo/drafts",
            "refresh",
        ]);
        expect(services.trash).not.toHaveBeenCalled();
        expect(report.done).toHaveLength(2);
    });

    it("words a connection's refusal in the panel's words, or by its last clause", async () => {
        const failures: Record<string, string> = {
            "a.md": 'cannot delete file "~/work/demo/a.md": remove ~/work/demo/a.md: permission denied',
            "b.md": "remove ~/work/demo/b.md: no such file or directory",
            "c.md": "remove ~/work/demo/c.md: device or resource busy",
            "d.md": "connection reset by peer",
        };
        const { services } = makeServices({
            deleteOnConnection: vi.fn(async (entry: SelectionEntry) => {
                const failure = failures[entry.name];
                if (failure != null) {
                    throw new Error(failure);
                }
            }),
        });
        const plan = planRemoval("dev-box", ["a", "b", "c", "d", "e"].map((n) => file(`${n}.md`)));
        const report = await runRemoval(plan, services);
        expect(report.done.map((e) => e.name)).toEqual(["e.md"]);
        expect(report.failed.map((f) => f.reason)).toEqual([
            "Permission denied",
            "Missing: removed meanwhile",
            "In use by another app",
            "It could not be removed",
        ]);
        expect(report.failed.map((f) => f.detail)).toEqual([undefined, undefined, undefined, "Connection reset by peer"]);
    });

    it("runs the list of the plan, not the selection that came after it", async () => {
        const selection = [file("a.md"), file("b.md")];
        const plan = planRemoval("", selection);
        selection.splice(0, 2, file("other.md"));
        const { services } = makeServices();
        await runRemoval(plan, services);
        expect(vi.mocked(services.trash).mock.calls.map(([path]) => path)).toEqual([
            "~/work/demo/a.md",
            "~/work/demo/b.md",
        ]);
    });

    it("stops between two entries when asked, leaves the rest alone and still refreshes once", async () => {
        const cancel = makeBulkCancel();
        const { services } = makeServices({
            trash: vi.fn(async (path: string) => {
                if (path.endsWith("b.md")) {
                    cancel.cancel();
                }
                return "trashed" as const;
            }),
        });
        const plan = planRemoval("", ["a", "b", "c", "d"].map((n) => file(`${n}.md`)));
        const report = await runRemoval(plan, services, { cancel });
        expect(services.trash).toHaveBeenCalledTimes(2);
        expect(report.cancelled).toBe(true);
        expect(report.done.map((e) => e.name)).toEqual(["a.md", "b.md"]);
        expect(report.left.map((e) => e.name)).toEqual(["c.md", "d.md"]);
        expect(services.refresh).toHaveBeenCalledTimes(1);
        expect(hasNothingToReport(report)).toBe(false);
    });

    it("tells its progress entry by entry", async () => {
        const { services } = makeServices();
        const seen: string[] = [];
        await runRemoval(planRemoval("", [file("a.md"), file("b.md")]), services, {
            onProgress: ({ index, total, item }) => seen.push(`${index + 1}/${total} ${item.name}`),
        });
        expect(seen).toEqual(["1/2 a.md", "2/2 b.md"]);
    });
});

describe("the delete request of a connection", () => {
    it("names the entry by its own address, recursive for a folder only", () => {
        expect(connectionDeleteData(file("a.md"), "dev-box")).toEqual({
            path: "wsh://dev-box/~/work/demo/a.md",
            recursive: false,
        });
        expect(connectionDeleteData(folder("drafts"), "dev-box")).toEqual({
            path: "wsh://dev-box/~/work/demo/drafts",
            recursive: true,
        });
        const link: SelectionEntry = { path: "~/work/demo/shared", name: "shared", isDir: false };
        expect(connectionDeleteData(link, "dev-box").recursive).toBe(false);
    });
});

describe("the reasons", () => {
    it("words what the system trash answers", () => {
        expect(trashReason("denied")).toBe("Permission denied");
        expect(trashReason("missing")).toBe("Missing: removed meanwhile");
        expect(trashReason("invalid")).toBe("This path cannot be moved to the trash");
        expect(trashReason("failed")).toBe("The trash did not take it");
        expect(trashReason("trashed")).toBe("The trash did not take it");
    });

    it("words a backend error it knows in the panel's words, whatever it is made of", () => {
        expect(deleteWhy(new Error("x: y: Access is denied"))).toEqual({ reason: "Permission denied" });
        expect(deleteWhy("remove /a: operation not permitted")).toEqual({ reason: "Permission denied" });
        expect(deleteWhy({ message: "remove /a: file does not exist" })).toEqual({ reason: "Missing: removed meanwhile" });
        expect(deleteWhy(new Error(""))).toEqual({ reason: "It could not be removed" });
        expect(deleteWhy(undefined)).toEqual({ reason: "It could not be removed" });
    });

    // #2899 review (item 10): a reason in the backend's English with no translation is never shown alone, since the
    // panel is in the developer's language: our sentence leads and the backend's words come under it.
    it("puts a backend reason it has no words for under its own sentence, never alone", () => {
        expect(deleteWhy(new Error("directory not empty"))).toEqual({
            reason: "It could not be removed",
            detail: "Directory not empty",
        });
        expect(deleteWhy(new Error('cannot delete "a": remove a: read-only file system'))).toEqual({
            reason: "It could not be removed",
            detail: "Read-only file system",
        });
    });
});

describe("the report", () => {
    async function reportOf(
        plan: ReturnType<typeof planRemoval>,
        failing: string[],
        cancelAfter?: number
    ) {
        const cancel = makeBulkCancel();
        let done = 0;
        const { services } = makeServices({
            trash: vi.fn(async (path: string) => {
                done++;
                if (cancelAfter != null && done >= cancelAfter) {
                    cancel.cancel();
                }
                return failing.some((name) => path.endsWith(name)) ? ("denied" as const) : ("trashed" as const);
            }),
            deleteOnConnection: vi.fn(async (entry: SelectionEntry) => {
                done++;
                if (cancelAfter != null && done >= cancelAfter) {
                    cancel.cancel();
                }
                if (failing.some((name) => entry.path.endsWith(name))) {
                    throw new Error("permission denied");
                }
            }),
        });
        return runRemoval(plan, services, { cancel });
    }

    it("says nothing when everything went through", async () => {
        const plan = planRemoval("", [file("a.md"), file("b.md")]);
        expect(hasNothingToReport(await reportOf(plan, []))).toBe(true);
    });

    it("counts what went and what did not, and names each entry that failed with its reason", async () => {
        const plan = planRemoval("", [file("a.md"), folder("drafts"), file("c.md"), file("d.md"), file("e.md")]);
        const report = await reportOf(plan, ["drafts", "d.md"]);
        const text = reportText(plan, report, say, "/Users/sam");
        expect(text.title).toBe("3 moved, 2 not moved");
        expect(text.body).toBe("The others went through.");
        expect(text.rows).toEqual([
            { name: "drafts", isDir: true, why: "Permission denied" },
            { name: "d.md", isDir: false, why: "Permission denied" },
        ]);
        // The list is for a chat or a mail: the home folder's own path, not the "~" the listing shows.
        expect(text.copy).toBe("/Users/sam/work/demo/drafts: Permission denied\n/Users/sam/work/demo/d.md: Permission denied");
    });

    it("says nothing about the others when every entry failed, and nothing about how the app works", async () => {
        const plan = planRemoval("", [file("a.md"), file("b.md")]);
        const text = reportText(plan, await reportOf(plan, ["a.md", "b.md"]), say);
        expect(text.title).toBe("2 not moved");
        expect(text.body).toBe("");
        const mixed = reportText(plan, await reportOf(plan, ["a.md"]), say);
        expect(mixed.title + mixed.body).not.toMatch(/refresh/i);
    });

    it("words a connection's report as deleted, and copies each entry as the address the panel uses", async () => {
        const plan = planRemoval("dev-box", [file("a.md"), file("b.md"), file("c.md")]);
        const text = reportText(plan, await reportOf(plan, ["b.md"]), say);
        expect(text.title).toBe("2 deleted, 1 not deleted");
        expect(text.copy).toBe("wsh://dev-box/~/work/demo/b.md: Permission denied");
    });

    it("tells a run that was stopped, and how many entries were left alone", async () => {
        const plan = planRemoval("", ["a", "b", "c", "d", "e"].map((n) => file(`${n}.md`)));
        const report = await reportOf(plan, [], 2);
        const text = reportText(plan, report, say);
        expect(report.cancelled).toBe(true);
        expect(text.title).toBe("Stopped after 2 of 5");
        expect(text.body).toBe("3 items were left alone.");
        expect(text.rows).toEqual([]);
        expect(text.copy).toBe("");
        expect(hasNothingToReport(report)).toBe(false);
    });

    it("a stopped run that also had failures lists them without claiming the others went through", async () => {
        const plan = planRemoval("", ["a", "b", "c"].map((n) => file(`${n}.md`)));
        const report = await reportOf(plan, ["a.md"], 2);
        const text = reportText(plan, report, say);
        expect(text.title).toBe("Stopped after 1 of 3");
        expect(text.body).toBe("1 item was left alone.");
        expect(text.rows.map((r) => r.name)).toEqual(["a.md"]);
    });
});

// #2899 review (item 7): the flat list of a recursive filter shows a folder and what it holds. Both selected, the folder
// takes the other with it, so it is not sent a second time (the trash answered "missing" for it, a report of a failure that
// was not one), and the question counts and names what will really be sent.
describe("an entry under another folder of the same plan", () => {
    const inside = (parent: string, name: string): SelectionEntry => ({
        path: `~/work/demo/${parent}/${name}`,
        name: `${parent}/${name}`,
        isDir: false,
    });

    it("is dropped from the plan: the folder takes it with it", () => {
        const plan = planRemoval("", [folder("drafts"), inside("drafts", "a.md"), file("b.md"), inside("drafts", "c.md")]);
        expect(plan.entries.map((entry) => entry.name)).toEqual(["drafts", "b.md"]);
    });

    it("is dropped whatever the order the entries were selected in", () => {
        const plan = planRemoval("", [inside("drafts", "a.md"), file("b.md"), folder("drafts")]);
        expect(plan.entries.map((entry) => entry.name)).toEqual(["b.md", "drafts"]);
    });

    it("is dropped at any depth, and a folder under a folder is dropped like a file", () => {
        const deep: SelectionEntry = { path: "~/work/demo/drafts/old/2025", name: "drafts/old/2025", isDir: true };
        const plan = planRemoval("", [folder("drafts"), deep, inside("drafts", "a.md")]);
        expect(plan.entries.map((entry) => entry.name)).toEqual(["drafts"]);
    });

    it("keeps an entry that only has the same beginning, and what lies under a file or under nothing selected", () => {
        const sibling = folder("drafts-old");
        const under: SelectionEntry = { path: "~/work/demo/drafts-old/a.md", name: "drafts-old/a.md", isDir: false };
        const plan = planRemoval("", [folder("drafts"), sibling, file("x"), { ...file("x/y"), path: "~/work/demo/x/y" }]);
        expect(plan.entries.map((entry) => entry.name)).toEqual(["drafts", "drafts-old", "x", "x/y"]);
        expect(planRemoval("", [folder("other"), under]).entries).toHaveLength(2);
    });

    it("compares paths whatever separator or trailing separator they came with", () => {
        const slash: SelectionEntry = { path: "~/work/demo/drafts/", name: "drafts", isDir: true };
        const nested: SelectionEntry = { path: "~/work/demo/drafts/a.md", name: "drafts/a.md", isDir: false };
        const windows: SelectionEntry = { path: "C:\\work\\demo\\drafts\\b.md", name: "drafts\\b.md", isDir: false };
        const windowsFolder: SelectionEntry = { path: "C:\\work\\demo\\drafts", name: "drafts", isDir: true };
        expect(planRemoval("", [slash, nested]).entries).toEqual([slash]);
        expect(planRemoval("", [windowsFolder, windows]).entries).toEqual([windowsFolder]);
    });

    it("sends a path once, whatever the number of times the selection holds it", () => {
        const plan = planRemoval("", [file("a.md"), file("b.md"), file("a.md")]);
        expect(plan.entries.map((entry) => entry.name)).toEqual(["a.md", "b.md"]);
    });

    it("makes the question say what will really be sent: its count, its names and whether it asks at all", () => {
        const plan = planRemoval("", [folder("drafts"), inside("drafts", "a.md"), inside("drafts", "b.md")]);
        const question = removalQuestion(plan, say);
        expect(question.title).toBe("Move 1 item to the trash?");
        expect(question.body).toBe("1 folder: drafts.");
        expect(question.note).toBe("You can restore it from the trash of this computer.");
        const files = removalQuestion(planRemoval("dev-box", [file("a.md"), file("a.md")]), say);
        expect(files.title).toBe("Delete 1 file permanently?");
    });

    it("sends the folder alone to the trash, and reports no failure for what it held", async () => {
        const onDisk = new Set(["~/work/demo/drafts", "~/work/demo/drafts/a.md"]);
        const { services } = makeServices({
            trash: vi.fn(async (path: string) => {
                if (!onDisk.has(path)) {
                    return "missing" as const;
                }
                for (const held of [...onDisk]) {
                    if (held === path || held.startsWith(path + "/")) {
                        onDisk.delete(held);
                    }
                }
                return "trashed" as const;
            }),
        });
        const plan = planRemoval("", [folder("drafts"), inside("drafts", "a.md")]);
        const report = await runRemoval(plan, services);
        expect(vi.mocked(services.trash).mock.calls.map(([path]) => path)).toEqual(["~/work/demo/drafts"]);
        expect(report.failed).toEqual([]);
        expect(hasNothingToReport(report)).toBe(true);
    });

    it("sends the folder alone on a connection too", async () => {
        const { services } = makeServices();
        await runRemoval(planRemoval("dev-box", [folder("drafts"), inside("drafts", "a.md")]), services);
        expect(vi.mocked(services.deleteOnConnection).mock.calls.map(([entry]) => entry.path)).toEqual([
            "~/work/demo/drafts",
        ]);
    });
});

// #2899 review (item 5): a delete on a connection can take longer than the 5 seconds a request waits by default.
describe("a delete on a connection that takes long", () => {
    it("waits as long as the drop copy does on the window's hop, a little longer than the backend's own", async () => {
        const deleteFile = vi.fn(async () => {});
        const services = makeRemoveServices({ trashItem: vi.fn(), deleteFile, refresh: () => {} });
        await services.deleteOnConnection(folder("drafts"), "dev-box");
        expect(deleteFile).toHaveBeenCalledExactlyOnceWith(
            { path: "wsh://dev-box/~/work/demo/drafts", recursive: true },
            { timeout: DeleteWindowTimeoutMs }
        );
        expect(DeleteWindowTimeoutMs).toBeGreaterThanOrEqual(10 * 60 * 1000);
        expect(DeleteWindowTimeoutMs).toBeGreaterThan(DeleteTimeoutMs);
    });

    it("hands the trash call and the refresh through as they are", async () => {
        const trashItem = vi.fn(async () => "trashed" as const);
        const refresh = vi.fn();
        const services = makeRemoveServices({ trashItem, deleteFile: vi.fn(), refresh });
        expect(await services.trash("~/a.md")).toBe("trashed");
        expect(trashItem).toHaveBeenCalledExactlyOnceWith("~/a.md");
        services.refresh();
        expect(refresh).toHaveBeenCalledTimes(1);
    });

    it("knows an answer that never came, in the words of the window's transport and of the backend's", () => {
        for (const e of [
            new Error("EC-TIME: timeout waiting for response"),
            "EC-TIME: timeout waiting for response",
            { message: "context deadline exceeded" },
            new Error("read tcp 10.0.0.2:22: i/o timeout"),
            new Error('cannot delete file "/srv/a": context deadline exceeded'),
            new Error("RpcError: EC-TIME: timeout waiting for response"),
            new Error("dial tcp 10.0.0.2:22: connect: operation timed out"),
            new Error("dial tcp 10.0.0.2:22: connect: connection timed out"),
        ]) {
            expect(isNoAnswer(e), String((e as Error).message ?? e)).toBe(true);
        }
        for (const e of [new Error("permission denied"), "no such file or directory", undefined, new Error("")]) {
            expect(isNoAnswer(e), String((e as Error)?.message ?? e)).toBe(false);
        }
    });

    // #2899 round 2 (item 2): the words are in the backend's own text when a path holds them, and a refusal that names such
    // a folder is a refusal that answered, which says what happened to it; "it may still be running" is for the silence.
    it("does not take a word in a path for the transport's silence", () => {
        for (const message of [
            'cannot delete file "/srv/timeout-cases": permission denied',
            'cannot delete file "/srv/timeout-cases": remove /srv/timeout-cases: device or resource busy',
            'cannot delete "/srv/timed out/a.md": permission denied',
            'cannot delete file "/srv/EC-TIME: timeout waiting for response/a": no such file or directory',
            'cannot delete file "/srv/context deadline exceeded": permission denied',
            'cannot delete file "/srv/a": remove /srv/a/i/o timeout: directory not empty',
            "timeout waiting for the lock",
        ]) {
            expect(isNoAnswer(new Error(message)), message).toBe(false);
        }
    });

    it("reports a refused delete of a folder named for a timeout as refused, with the reason it gave", async () => {
        const { services } = makeServices({
            deleteOnConnection: vi.fn(async () => {
                throw new Error('cannot delete file "~/work/demo/timeout-cases": permission denied');
            }),
        });
        const plan = planRemoval("dev-box", [folder("timeout-cases")]);
        const report = await runRemoval(plan, services);
        expect(report.unknown).toEqual([]);
        expect(report.failed.map((f) => [f.item.name, f.reason])).toEqual([["timeout-cases", "Permission denied"]]);
    });

    it("reports an entry whose answer did not come as without an answer, never as not deleted", async () => {
        const { services } = makeServices({
            deleteOnConnection: vi.fn(async (entry: SelectionEntry) => {
                if (entry.name === "b.md") {
                    throw new Error("EC-TIME: timeout waiting for response");
                }
            }),
        });
        const plan = planRemoval("dev-box", [file("a.md"), file("b.md"), file("c.md")]);
        const report = await runRemoval(plan, services);
        expect(report.done.map((e) => e.name)).toEqual(["a.md", "c.md"]);
        expect(report.failed).toEqual([]);
        expect(report.unknown.map((u) => [u.item.name, u.reason])).toEqual([
            ["b.md", "No answer in time, it may still be running"],
        ]);
        expect(hasNothingToReport(report)).toBe(false);
        const text = reportText(plan, report, say, "");
        expect(text.title).toBe("2 deleted, 1 without an answer");
        expect(text.title + text.body).not.toMatch(/not deleted/i);
        expect(text.body).toBe("The others went through.");
        expect(text.rows).toEqual([
            { name: "b.md", isDir: false, why: "No answer in time, it may still be running", unknown: true },
        ]);
        expect(text.copy).toBe("wsh://dev-box/~/work/demo/b.md: No answer in time, it may still be running");
    });

    it("keeps a refusal that did answer a failure, beside the entry that did not", async () => {
        const { services } = makeServices({
            deleteOnConnection: vi.fn(async (entry: SelectionEntry) => {
                if (entry.name === "a.md") {
                    throw new Error("remove a.md: permission denied");
                }
                if (entry.name === "b.md") {
                    throw new Error("context deadline exceeded");
                }
            }),
        });
        const plan = planRemoval("dev-box", [file("a.md"), file("b.md")]);
        const text = reportText(plan, await runRemoval(plan, services), say, "");
        expect(text.title).toBe("1 not deleted, 1 without an answer");
        expect(text.rows.map((row) => [row.name, row.unknown ?? false])).toEqual([
            ["a.md", false],
            ["b.md", true],
        ]);
    });
});

// #2899 review (item 6): an entry that never answers must not hold the panel for ever.
describe("an entry that never answers", () => {
    it("is reported as without an answer once the run gives up on it, with the rest left alone", async () => {
        const cancel = makeBulkCancel();
        const started: string[] = [];
        const { services } = makeServices({
            trash: vi.fn((path: string) => {
                started.push(path);
                return path.endsWith("b.md") ? new Promise<never>(() => {}) : Promise.resolve("trashed" as const);
            }),
        });
        const plan = planRemoval("", ["a", "b", "c"].map((n) => file(`${n}.md`)));
        const running = runRemoval(plan, services, { cancel });
        await vi.waitFor(() => expect(started).toHaveLength(2), { timeout: 30_000 });
        cancel.abandon();
        const report = await running;
        expect(report.done.map((e) => e.name)).toEqual(["a.md"]);
        expect(report.unknown.map((u) => [u.item.name, u.reason])).toEqual([
            ["b.md", "No answer in time, it may still be running"],
        ]);
        expect(report.left.map((e) => e.name)).toEqual(["c.md"]);
        expect(services.refresh).toHaveBeenCalledTimes(1);
        const text = reportText(plan, report, say, "");
        expect(text.title).toBe("Stopped after 1 of 3");
        expect(text.rows.map((row) => row.name)).toEqual(["b.md"]);
    });
});

// #2899 round 2 (item 5): what the app's own notice says of a run that ended after the panel was closed.
describe("the notice of a run that ended after the panel was closed", () => {
    const entries = ["a", "b", "c", "d"].map((n) => file(`${n}.md`));
    const reportOf = (parts: Partial<BulkReport<SelectionEntry>>): BulkReport<SelectionEntry> => ({
        total: entries.length,
        done: [],
        failed: [],
        unknown: [],
        left: [],
        cancelled: true,
        ...parts,
    });

    it("says how many went to the trash and how many did not", () => {
        const plan = planRemoval("", entries);
        const notice = closedNotice(plan, reportOf({ done: entries.slice(0, 1), left: entries.slice(1) }), say);
        expect(notice.title).toBe("Move to the trash cut short");
        expect(notice.message).toBe(
            "The file panel was closed. Moved to the trash: 1 of 4. Not moved: 3."
        );
    });

    it("says how many were deleted and how many were not, on a connection", () => {
        const plan = planRemoval("dev-box", entries);
        const notice = closedNotice(
            plan,
            reportOf({ done: entries.slice(0, 2), failed: [{ item: entries[2], reason: "Permission denied" }], left: entries.slice(3) }),
            say
        );
        expect(notice.title).toBe("Delete cut short");
        expect(notice.message).toBe("The file panel was closed. Deleted: 2 of 4. Not deleted: 2.");
    });

    it("adds that the entries without an answer may still go through, counting them", () => {
        const plan = planRemoval("dev-box", entries);
        const one = closedNotice(
            plan,
            reportOf({ done: entries.slice(0, 1), unknown: [{ item: entries[1], reason: "No answer" }], left: entries.slice(2) }),
            say
        );
        expect(one.message).toBe(
            "The file panel was closed. Deleted: 1 of 4. Not deleted: 3. 1 did not answer in time and may still go through."
        );
        const two = closedNotice(
            plan,
            reportOf({
                unknown: [
                    { item: entries[0], reason: "No answer" },
                    { item: entries[1], reason: "No answer" },
                ],
                left: entries.slice(2),
            }),
            say
        );
        expect(two.message).toContain("Deleted: 0 of 4. Not deleted: 4. 2 did not answer in time");
    });

    it("says nothing when every entry went through", () => {
        const plan = planRemoval("", entries);
        expect(closedNotice(plan, reportOf({ done: entries, cancelled: false }), say)).toBeNull();
    });
});
