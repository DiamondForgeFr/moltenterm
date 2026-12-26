// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The rules of copy, cut, paste and drag (FR-FILE-006 AC-8, AC-9, AC-11, AC-12, TC-FILE-008): which gestures do nothing
// before any call, what the check is asked and what it says, what is sent for each answer, what is reported and in which
// words. Pure: the engine is the fake of transfer-test-kit.ts, so every call of `transfer` is a write a test can count.

import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { t, tCount } from "../i18n/i18n";
import { makeBulkCancel } from "./bulk";
import type { Say } from "./file-remove";
import {
    blockedBy,
    canReplace,
    checkData,
    clashQuestion,
    closedNotice,
    dragCopyKeyLabel,
    dragHint,
    dropBlockedBy,
    dropSpot,
    freshId,
    hasNothingToReport,
    isRefusedReplace,
    notWritten,
    onClashFor,
    outcomeOf,
    outsideQuestion,
    planTransfer,
    progressText,
    readCheck,
    reportOfProblem,
    reportOfRefusal,
    reportText,
    runTransfer,
    touchedPanels,
    TransferWindowTimeoutMs,
    uriOf,
    whyOfCode,
    type CheckedTransfer,
    type ClashChoice,
    type TransferMode,
    type TransferPlan,
    type TransferServices,
} from "./file-transfer";
import type { SelectionEntry } from "./selection";
import { Archive, Demo, file, folder, makeEngine, makeGate, type EngineScript } from "./transfer-test-kit";

const say: Say = { t, tc: tCount };

// The codes the engine can answer with, read from its source when the file is collected (a scan has no timeout).
const EngineDir = new URL("../../../pkg/molten/filetransfer/", import.meta.url);
const EngineCodes = readdirSync(EngineDir)
    .filter((name) => name.endsWith(".go") && !name.endsWith("_test.go"))
    .flatMap((name) =>
        [...readFileSync(new URL(name, EngineDir), "utf8").matchAll(/^\s*Code[A-Za-z]+\s*=\s*"([a-z]+)"/gm)].map(
            (match) => match[1]
        )
    );

type PlanOptions = {
    conn?: string;
    destConn?: string;
    destFolder?: string;
    bound?: string;
    scope?: { name: string; level: string } | null;
    sourcePanel?: string;
    destPanel?: string;
    op?: string;
};

function makePlan(mode: TransferMode, entries: SelectionEntry[], options: PlanOptions = {}) {
    const sourceRefresh = vi.fn();
    const destRefresh = vi.fn();
    const plan = planTransfer({
        mode,
        op: options.op,
        source: {
            conn: options.conn ?? "",
            dir: Demo,
            entries,
            panel: options.sourcePanel ?? "source-panel",
            refresh: sourceRefresh,
        },
        dest: {
            conn: options.destConn ?? "",
            folder: options.destFolder ?? Archive,
            panel: options.destPanel ?? "dest-panel",
            refresh: destRefresh,
            bound: options.bound ?? "",
            scope: options.scope ?? null,
        },
    });
    return { plan, sourceRefresh, destRefresh };
}

async function checkedOf(plan: TransferPlan, script: EngineScript = {}) {
    const engine = makeEngine(script);
    const checked = readCheck(plan, await engine.check(checkData(plan)));
    return { engine, checked };
}

function servicesOf(engine: ReturnType<typeof makeEngine>): TransferServices {
    return { check: engine.check, transfer: engine.transfer, cancel: engine.cancel };
}

const Approved = { choice: null as ClashChoice | null, outsideApproved: false };

describe("the plan", () => {
    it("freezes the entries it was given, whatever the caller does to its list afterwards", () => {
        const entries = [file("a.md"), file("b.md")];
        const { plan } = makePlan("copy", entries);
        entries.length = 0;
        entries[0] = file("z.md");
        expect(plan.entries.map((entry) => entry.name)).toEqual(["a.md", "b.md"]);
        expect(Object.isFrozen(plan)).toBe(true);
        expect(Object.isFrozen(plan.entries)).toBe(true);
        expect(Object.isFrozen(plan.entries[0])).toBe(true);
    });

    it("names each gesture with a value of its own, and keeps the one it is given", () => {
        const first = makePlan("copy", [file("a.md")]).plan;
        const second = makePlan("copy", [file("a.md")]).plan;
        expect(first.op).not.toBe(second.op);
        expect(makePlan("copy", [file("a.md")], { op: "op-given" }).plan.op).toBe("op-given");
    });

    it("never gives the same id twice, even when the source of randomness repeats", () => {
        const spy = vi.spyOn(globalThis.crypto, "randomUUID").mockReturnValue("00000000-0000-4000-8000-000000000000");
        try {
            const ids = new Set(Array.from({ length: 50 }, () => freshId("token")));
            expect(ids.size).toBe(50);
        } finally {
            spy.mockRestore();
        }
    });

    it("sends an entry once, and a move leaves out what lies under a folder of the same move", () => {
        const inside = file("a.md", `${Demo}/drafts`);
        const entries = [folder("drafts"), inside, file("b.md"), file("b.md")];
        expect(makePlan("move", entries).plan.entries.map((entry) => entry.path)).toEqual([
            `${Demo}/drafts`,
            `${Demo}/b.md`,
        ]);
        expect(makePlan("copy", entries).plan.entries.map((entry) => entry.path)).toEqual([
            `${Demo}/drafts`,
            `${Demo}/drafts/a.md`,
            `${Demo}/b.md`,
        ]);
    });
});

describe("what a gesture does before any call", () => {
    it("does nothing for a move whose entries sit in the folder already, and a copy there is a duplicate", () => {
        const entries = [file("a.md"), file("b.md")];
        expect(blockedBy("move", entries, "", "", Demo)).toBe("here");
        expect(blockedBy("move", entries, "", "", `${Demo}/`)).toBe("here");
        expect(blockedBy("copy", entries, "", "", Demo)).toBeNull();
    });

    it("does nothing for a folder dropped into itself or into what it holds, in either mode", () => {
        const drafts = folder("drafts");
        for (const mode of ["move", "copy"] as const) {
            expect(blockedBy(mode, [drafts], "", "", drafts.path), mode).toBe("itself");
            expect(blockedBy(mode, [drafts], "", "", `${drafts.path}/sub/deeper`), mode).toBe("itself");
        }
        expect(blockedBy("move", [drafts], "", "", Archive)).toBeNull();
        expect(blockedBy("move", [folder("draftsy")], "", "", drafts.path)).toBeNull();
    });

    it("lets a gesture through as soon as one entry can go, and says nothing about the entries from another computer", () => {
        expect(blockedBy("move", [file("a.md"), file("c.md", Archive)], "", "", Demo)).toBeNull();
        expect(blockedBy("move", [file("a.md")], "", "dev-box", Demo)).toBeNull();
        expect(blockedBy("move", [file("a.md")], "local", "", Demo)).toBe("here");
        expect(blockedBy("move", [], "", "", Demo)).toBeNull();
    });

    it("reads a drop as a move for this: the folder the entries sit in refuses both the move and the copy key", () => {
        expect(dropBlockedBy([file("a.md")], "", "", Demo)).toBe("here");
        expect(dropBlockedBy([file("a.md")], "", "", Archive)).toBeNull();
        expect(dropBlockedBy([folder("drafts")], "", "", `${Demo}/drafts`)).toBe("itself");
    });

    it("does nothing for a drop on one of the rows that is dragged: the flat list of a filter is not a folder to drop on", () => {
        // A recursive filter lists a folder's rows apart from the folder: a drop on one of the dragged rows is a drop on
        // that row, which is not where the entries would land (the root of the listing).
        const entries = [file("a.md"), file("b.md"), folder("drafts")];
        expect(dropBlockedBy(entries, "", "", `${Demo}/drafts`)).toBe("itself");
        expect(dropBlockedBy(entries, "", "", `${Demo}/drafts/`)).toBe("itself");
        expect(dropBlockedBy(entries, "", "local", `${Demo}/drafts`)).toBe("itself");
        // On another computer the same path is another folder.
        expect(dropBlockedBy(entries, "", "dev-box", `${Demo}/drafts`)).toBeNull();
        // A row that is not dragged is a folder to drop on.
        expect(dropBlockedBy(entries, "", "", `${Demo}/other`)).toBeNull();
    });
});

describe("where a drop lands in the list", () => {
    const Sub = `${Demo}/sub`;
    const entries = [file("a.md", Sub), file("b.md", `${Demo}/other`), folder("drafts")];
    const onRow = (path: string, isFolder = false) => ({ path, folder: isFolder });

    it("is the folder row under the pointer, and the folder the list shows anywhere else", () => {
        expect(dropSpot(entries, "", "", onRow(Archive, true), Demo, false)).toEqual({
            folder: Archive,
            row: true,
            over: null,
        });
        expect(dropSpot(entries, "", "", null, Demo, false)).toEqual({ folder: Demo, row: false, over: null });
        expect(dropSpot(entries, "", "", onRow(Archive, true), Demo, true).folder).toBe(Archive);
        expect(dropSpot(entries, "", "", null, Demo, true)).toEqual({ folder: Demo, row: false, over: null });
    });

    it("keeps a file row of the folder shown a drop on that folder, as before", () => {
        expect(dropSpot(entries, "", "", onRow(`${Demo}/notes.md`), Demo, false)).toEqual({
            folder: Demo,
            row: false,
            over: null,
        });
        // One of the entries dragged, in the list that holds them: the folder is where they sit, which says "here".
        const here = [file("a.md")];
        expect(dropSpot(here, "", "", onRow(`${Demo}/a.md`), Demo, false)).toEqual({
            folder: Demo,
            row: false,
            over: null,
        });
        expect(dropBlockedBy(here, "", "", Demo)).toBe("here");
    });

    it("does nothing over a file row that is dragged, in the flat list of a filter, whichever of them it is", () => {
        for (const path of [`${Sub}/a.md`, `${Demo}/other/b.md`]) {
            expect(dropSpot(entries, "", "", onRow(path), Demo, true)).toEqual({
                folder: Demo,
                row: false,
                over: "dragged",
            });
        }
        // The same path on another computer is another file.
        expect(dropSpot(entries, "", "dev-box", onRow(`${Sub}/a.md`), Demo, true).over).toBe("flat");
    });

    it("does nothing over a file row that is not dragged, in the flat list: the root is the ground's, not a file's", () => {
        expect(dropSpot(entries, "", "", onRow(`${Sub}/c.md`), Demo, true)).toEqual({
            folder: Demo,
            row: false,
            over: "flat",
        });
    });

    it("leaves a dragged folder row to the rule of the folder: it cannot go into itself", () => {
        const spot = dropSpot(entries, "", "", onRow(`${Demo}/drafts`, true), Demo, true);
        expect(spot).toEqual({ folder: `${Demo}/drafts`, row: true, over: null });
        expect(dropBlockedBy(entries, "", "", spot.folder)).toBe("itself");
    });

    it("says why, in words of its own", () => {
        const dragged = dragHint(entries, "", "", Demo, false, true, say, "dragged");
        expect(dragged).toEqual({
            action: "Nothing moves when dropped on an item being dragged",
            copy: false,
            blocked: true,
        });
        const flat = dragHint(entries, "", "", Demo, true, true, say, "flat");
        expect(flat).toEqual({
            action: "Drop on a folder, or below the rows for demo",
            copy: false,
            blocked: true,
        });
        expect(dragHint(entries, "", "", Archive, false, true, say, null).blocked).toBe(false);
    });
});

describe("what the check is asked", () => {
    it("names the sources and the destination as addresses, the connection included", () => {
        const { plan } = makePlan("copy", [file("a.md")], { conn: "dev-box", destConn: "dev-box" });
        expect(checkData(plan)).toEqual({
            srcuris: ["wsh://dev-box/~/work/demo/a.md"],
            desturi: "wsh://dev-box/~/work/archive",
            move: undefined,
            bound: undefined,
        });
        expect(uriOf("~/a", "")).toBe("wsh://local/~/a");
        expect(uriOf("~/a", "local")).toBe("wsh://local/~/a");
    });

    it("asks for a move as a move, and gives the bound only when the panel has one", () => {
        const plain = checkData(makePlan("move", [file("a.md")]).plan);
        expect(plain.move).toBe(true);
        expect(plain.bound).toBeUndefined();
        const confined = checkData(makePlan("move", [file("a.md")], { bound: "~/work/demo" }).plan);
        expect(confined.bound).toBe("~/work/demo");
    });
});

describe("what the check said", () => {
    it("separates the entries that can go, the ones refused and the ones whose name is taken", async () => {
        const { plan } = makePlan("copy", [file("a.md"), file("b.md"), file("c.md")]);
        const { checked } = await checkedOf(plan, {
            taken: ["b.md"],
            checks: { "c.md": { code: "missing" } },
        });
        expect(checked.goers.map(({ entry }) => entry.name)).toEqual(["a.md", "b.md"]);
        expect(checked.refused.map(({ entry }) => entry.name)).toEqual(["c.md"]);
        expect(checked.clashing.map(({ entry }) => entry.name)).toEqual(["b.md"]);
    });

    it("counts two entries of one operation that share a name as a clash, and a name taken only by a refused entry as none", async () => {
        const { plan } = makePlan("copy", [file("a.md"), file("a.md", `${Demo}/other`), file("z.md")]);
        const { checked } = await checkedOf(plan, { checks: { "z.md": { code: "special", clash: true } } });
        expect(checked.clashing.map(({ entry }) => entry.path)).toEqual([`${Demo}/other/a.md`]);
    });

    it("gives an entry the check did not answer for the code `invalid`, so it is never sent", () => {
        const { plan } = makePlan("copy", [file("a.md"), file("b.md")]);
        const checked = readCheck(plan, { entries: [{ srcuri: "x", name: "a.md" }], clashes: 0 });
        expect(checked.goers.map(({ entry }) => entry.name)).toEqual(["a.md"]);
        expect(checked.refused.map(({ entry, check }) => [entry.name, check.code])).toEqual([["b.md", "invalid"]]);
        expect(readCheck(plan, null).refused).toHaveLength(2);
    });

    it("refuses each entry with the destination's code when the destination itself is refused", async () => {
        const { plan } = makePlan("copy", [file("a.md"), file("b.md")]);
        const { checked } = await checkedOf(plan, { destcode: "destnotdir" });
        expect(checked.goers).toHaveLength(0);
        expect(checked.refused.map(({ check }) => check.code)).toEqual(["destnotdir", "destnotdir"]);
    });

    it("asks the outside question only when something can go there", async () => {
        const { plan } = makePlan("copy", [file("a.md")], { bound: "~/work/demo" });
        expect((await checkedOf(plan, { outside: true })).checked.outside).toBe(true);
        expect((await checkedOf(plan, {})).checked.outside).toBe(false);
        const refused = await checkedOf(plan, { outside: true, checks: { "a.md": { code: "missing" } } });
        expect(refused.checked.outside).toBe(false);
    });

    it("takes the kind of files another application copied from the check, since they come with none", async () => {
        const { plan } = makePlan("copy", [file("a.md"), file("drafts")]);
        const unknown = planTransfer({
            mode: "copy",
            source: { ...plan.source, kindsUnknown: true, entries: plan.entries },
            dest: plan.dest,
        });
        const { checked } = await checkedOf(unknown, { folders: ["drafts"] });
        expect(checked.entries.map(({ entry }) => [entry.name, entry.isDir])).toEqual([
            ["a.md", false],
            ["drafts", true],
        ]);
    });
});

describe("what each answer sends", () => {
    it("sends Replace only with an entry that clashed and that the engine lets replace", async () => {
        const { plan } = makePlan("copy", [file("a.md"), file("b.md"), file("c.md")]);
        const { checked } = await checkedOf(plan, {
            taken: ["a.md", "b.md"],
            checks: { "b.md": { replacecode: "typemismatch" } },
        });
        const [a, b, c] = checked.entries;
        expect(onClashFor("replace", a)).toBe("replace");
        expect(onClashFor("replace", b)).toBe("");
        expect(onClashFor("replace", c)).toBe("");
        expect(isRefusedReplace("replace", b)).toBe(true);
        expect(isRefusedReplace("replace", a)).toBe(false);
        expect(isRefusedReplace("keepboth", b)).toBe(false);
    });

    it("sends Keep both and Skip with every entry, and nothing when no answer was asked", async () => {
        const { plan } = makePlan("copy", [file("a.md"), file("b.md")]);
        const { checked } = await checkedOf(plan, { taken: ["a.md"] });
        for (const entry of checked.entries) {
            expect(onClashFor("keepboth", entry)).toBe("keepboth");
            expect(onClashFor("skip", entry)).toBe("skip");
            expect(onClashFor(null, entry)).toBe("");
        }
    });

    it("offers Replace only when it can settle at least one name", async () => {
        const { plan } = makePlan("copy", [file("a.md"), file("b.md")]);
        const both = await checkedOf(plan, { taken: ["a.md"] });
        expect(canReplace(both.checked)).toBe(true);
        const none = await checkedOf(plan, { taken: ["a.md"], checks: { "a.md": { replacecode: "holdssource" } } });
        expect(canReplace(none.checked)).toBe(false);
        const twin = makePlan("copy", [file("a.md"), file("a.md", `${Demo}/other`)]).plan;
        const same = await checkedOf(twin, {});
        expect(same.checked.clashing).toHaveLength(1);
        expect(canReplace(same.checked)).toBe(false);
    });
});

describe("the run", () => {
    it("sends one call per entry, in the order of the plan, with one operation and a token of its own for each", async () => {
        const { plan } = makePlan("copy", [file("a.md"), file("b.md"), file("c.md")]);
        const { engine, checked } = await checkedOf(plan);
        const report = await runTransfer(checked, Approved, servicesOf(engine));
        expect(engine.writes.map((data) => data.srcuri)).toEqual([
            "wsh://local/~/work/demo/a.md",
            "wsh://local/~/work/demo/b.md",
            "wsh://local/~/work/demo/c.md",
        ]);
        expect(new Set(engine.writes.map((data) => data.op))).toEqual(new Set([plan.op]));
        expect(new Set(engine.writes.map((data) => data.token)).size).toBe(3);
        expect(engine.writes.every((data) => data.desturi === "wsh://local/~/work/archive")).toBe(true);
        expect(engine.writes.every((data) => data.move === undefined)).toBe(true);
        expect(report.written.map((entry) => entry.name)).toEqual(["a.md", "b.md", "c.md"]);
        for (const [, opts] of engine.transfer.mock.calls) {
            expect(opts.timeout).toBe(TransferWindowTimeoutMs);
        }
    });

    it("asks a move as a move, and gives the bound and the approval only when they exist", async () => {
        const { plan } = makePlan("move", [file("a.md")], { bound: "~/work/demo" });
        const { engine, checked } = await checkedOf(plan, { outside: true });
        await runTransfer(checked, { choice: null, outsideApproved: true }, servicesOf(engine));
        expect(engine.writes[0].move).toBe(true);
        expect(engine.writes[0].bound).toBe("~/work/demo");
        expect(engine.writes[0].outsideapproved).toBe(true);

        const open = makePlan("copy", [file("a.md")]).plan;
        const second = await checkedOf(open);
        await runTransfer(second.checked, Approved, servicesOf(second.engine));
        expect(second.engine.writes[0].bound).toBeUndefined();
        expect(second.engine.writes[0].outsideapproved).toBeUndefined();
        expect(second.engine.writes[0].onclash).toBeUndefined();
    });

    it("never sends an entry the check refused, and says why", async () => {
        const { plan } = makePlan("copy", [file("a.md"), file("b.md")]);
        const { engine, checked } = await checkedOf(plan, { checks: { "a.md": { code: "missing" } } });
        const report = await runTransfer(checked, Approved, servicesOf(engine));
        expect(engine.writes.map((data) => data.srcuri)).toEqual(["wsh://local/~/work/demo/b.md"]);
        expect(report.refused.map(({ item, reason }) => [item.name, reason])).toEqual([
            ["a.md", "Missing: removed meanwhile"],
        ]);
    });

    it("sends Replace for the entries that may be replaced, and leaves the others out with the engine's reason", async () => {
        const { plan } = makePlan("copy", [file("a.md"), file("b.md")]);
        const { engine, checked } = await checkedOf(plan, {
            taken: ["a.md", "b.md"],
            checks: { "b.md": { replacecode: "holdssource" } },
        });
        const report = await runTransfer(checked, { choice: "replace", outsideApproved: false }, servicesOf(engine));
        expect(engine.writes.map((data) => [data.srcuri.split("/").pop(), data.onclash])).toEqual([
            ["a.md", "replace"],
        ]);
        expect(report.refused.map(({ item, reason }) => [item.name, reason])).toEqual([
            ["b.md", "The item it would replace holds the source"],
        ]);
    });

    it("counts what the developer skipped as skipped, not as failed, and not as written", async () => {
        const { plan } = makePlan("copy", [file("a.md"), file("b.md")]);
        const { engine, checked } = await checkedOf(plan, {
            taken: ["a.md"],
            answers: { "a.md": { status: "skipped" } },
        });
        const report = await runTransfer(checked, { choice: "skip", outsideApproved: false }, servicesOf(engine));
        expect(engine.writes.map((data) => data.onclash)).toEqual(["skip", "skip"]);
        expect(report.skippedByChoice).toBe(1);
        expect(report.written.map((entry) => entry.name)).toEqual(["b.md"]);
        expect(report.run.failed).toHaveLength(0);
    });

    it("carries on after an entry fails, and leaves the failed one where it was", async () => {
        const { plan } = makePlan("move", [file("a.md"), file("b.md"), file("c.md")]);
        const { engine, checked } = await checkedOf(plan, {
            answers: { "b.md": { status: "error", code: "permission" } },
        });
        const report = await runTransfer(checked, Approved, servicesOf(engine));
        expect(engine.writes).toHaveLength(3);
        expect(report.written.map((entry) => entry.name)).toEqual(["a.md", "c.md"]);
        expect(report.run.failed.map(({ item, reason }) => [item.name, reason])).toEqual([
            ["b.md", "Permission denied"],
        ]);
        expect(notWritten(plan, report).map((entry) => entry.name)).toEqual(["b.md"]);
    });

    it("words a code of the engine, and gives the engine's own message under a code it has no sentence for", () => {
        expect(whyOfCode("diskfull")).toEqual({ reason: "Not enough room on the disk" });
        expect(whyOfCode("brand-new", "disk exploded")).toEqual({
            reason: "It could not be copied or moved",
            detail: "Disk exploded",
        });
        expect(whyOfCode("brand-new").detail).toBeUndefined();
        expect(outcomeOf({ status: "done" })).toEqual({ ok: true });
        expect(outcomeOf({ status: "skipped" })).toEqual({ ok: true });
        expect(outcomeOf({ status: "clash" })).toEqual({ ok: false, reason: "The name is already taken" });
        expect(outcomeOf({ status: "clash", code: "sameoperation" }).reason).toBe(
            "Two items share this name: only Keep both can settle that"
        );
        expect(outcomeOf({ status: "canceled" })).toEqual({ ok: false, reason: "Stopped" });
        expect(outcomeOf({ status: "error", code: "readonly" }).reason).toBe("The destination is read-only");
    });

    it("has a sentence of its own for every code the engine can answer with, and none for a code it does not have", () => {
        expect(EngineCodes.length).toBeGreaterThanOrEqual(22);
        for (const code of EngineCodes) {
            const why = whyOfCode(code, "engine message");
            expect(why.detail, code).toBeUndefined();
            expect(why.reason, code).not.toBe("It could not be copied or moved");
        }
    });

    it("stops between two entries: the one in progress finishes, the ones after it are not sent", async () => {
        const { plan } = makePlan("copy", [file("a.md"), file("b.md"), file("c.md")]);
        const gate = makeGate<FileTransferRtnData>();
        const { engine, checked } = await checkedOf(plan, { answers: { "a.md": () => gate.promise } });
        const cancel = makeBulkCancel();
        const started = makeGate<void>();
        const running = runTransfer(checked, Approved, servicesOf(engine), {
            cancel,
            onCall: () => started.open(),
        });
        await started.promise;
        cancel.cancel();
        gate.open({ status: "done" });
        const report = await running;
        expect(engine.writes).toHaveLength(1);
        expect(report.written.map((entry) => entry.name)).toEqual(["a.md"]);
        expect(report.run.left.map((entry) => entry.name)).toEqual(["b.md", "c.md"]);
        expect(report.run.cancelled).toBe(true);
    });

    it("reports an entry that gave no answer in time as unknown, never as failed, and the call still ends", async () => {
        const { plan } = makePlan("move", [file("a.md"), file("b.md")]);
        const { engine, checked } = await checkedOf(plan, {
            answers: { "a.md": new Error("EC-TIME: timeout waiting for response") },
        });
        const report = await runTransfer(checked, Approved, servicesOf(engine));
        expect(report.run.unknown.map(({ item, reason }) => [item.name, reason])).toEqual([
            ["a.md", "No answer in time, it may still be running"],
        ]);
        expect(report.run.failed).toHaveLength(0);
        expect(report.written.map((entry) => entry.name)).toEqual(["b.md"]);
        expect(notWritten(plan, report).map((entry) => entry.name)).toEqual(["a.md"]);
    });

    it("reports a call that was refused outright as that entry's failure, with the engine's words", async () => {
        const { plan } = makePlan("copy", [file("a.md"), file("b.md")]);
        const { engine, checked } = await checkedOf(plan, { answers: { "a.md": new Error("socket closed") } });
        const report = await runTransfer(checked, Approved, servicesOf(engine));
        expect(report.run.failed.map(({ item, detail }) => [item.name, detail])).toEqual([["a.md", "socket closed"]]);
        expect(report.written.map((entry) => entry.name)).toEqual(["b.md"]);
    });

    it("tells what the engine says it left, skipped or could not carry over", async () => {
        const { plan } = makePlan("move", [file("a.md")]);
        const { engine, checked } = await checkedOf(plan, {
            answers: {
                "a.md": {
                    status: "done",
                    leftovers: ["x", "y"],
                    leftovercount: 2,
                    skippedcount: 5,
                    skipped: ["s1", "s2", "s3", "s4"],
                    warningcount: 1,
                    warnings: ["w"],
                },
            },
        });
        const report = await runTransfer(checked, Approved, servicesOf(engine));
        expect(report.notes.map((note) => [note.kind, note.count, note.first.length])).toEqual([
            ["leftovers", 2, 2],
            ["skipped", 5, 3],
            ["warnings", 1, 1],
        ]);
        expect(hasNothingToReport(report)).toBe(false);
    });

    it("says nothing when everything went through and the engine had nothing to add", async () => {
        const { plan } = makePlan("copy", [file("a.md"), file("b.md")]);
        const { engine, checked } = await checkedOf(plan);
        expect(hasNothingToReport(await runTransfer(checked, Approved, servicesOf(engine)))).toBe(true);
    });
});

describe("what is read again at the end", () => {
    it("is the destination alone for a copy, and the source too for a move, each panel once", async () => {
        for (const [mode, expected] of [
            ["copy", ["dest-panel"]],
            ["move", ["dest-panel", "source-panel"]],
        ] as const) {
            const { plan, sourceRefresh, destRefresh } = makePlan(mode, [file("a.md"), file("b.md")]);
            const { engine, checked } = await checkedOf(plan);
            const refresh = vi.fn((panels: { panel: string; refresh: () => void }[]) =>
                panels.forEach((entry) => entry.refresh())
            );
            await runTransfer(checked, Approved, servicesOf(engine), { refresh });
            expect(refresh).toHaveBeenCalledTimes(1);
            expect(
                refresh.mock.calls[0][0].map((entry) => entry.panel),
                mode
            ).toEqual(expected);
            expect(destRefresh).toHaveBeenCalledTimes(1);
            expect(sourceRefresh).toHaveBeenCalledTimes(mode === "move" ? 1 : 0);
        }
    });

    it("is one panel once when a move stays in the same panel, and nothing for the entries of another application", () => {
        const same = makePlan("move", [file("a.md")], { sourcePanel: "p", destPanel: "p" }).plan;
        expect(touchedPanels(same).map((entry) => entry.panel)).toEqual(["p"]);
        const other = planTransfer({
            mode: "move",
            source: { conn: "", dir: "", entries: [file("a.md")], panel: "", refresh: () => {} },
            dest: same.dest,
        });
        expect(touchedPanels(other).map((entry) => entry.panel)).toEqual(["p"]);
    });

    it("happens when the run ends on failures and when it is stopped, since the disk may have changed", async () => {
        const { plan } = makePlan("copy", [file("a.md"), file("b.md")]);
        const { engine, checked } = await checkedOf(plan, { answers: { "a.md": new Error("boom") } });
        const refresh = vi.fn();
        const cancel = makeBulkCancel();
        cancel.cancel();
        await runTransfer(checked, Approved, servicesOf(engine), { refresh, cancel });
        expect(engine.writes).toHaveLength(0);
        expect(refresh).toHaveBeenCalledTimes(1);
    });
});

describe("what the report says", () => {
    it("counts what was copied and what was not, and says the others went through", async () => {
        const { plan } = makePlan("copy", [file("a.md"), file("b.md"), file("c.md")]);
        const { engine, checked } = await checkedOf(plan, {
            answers: { "c.md": { status: "error", code: "diskfull" } },
        });
        const report = await runTransfer(checked, Approved, servicesOf(engine));
        const text = reportText(report, plan, say, "/Users/sam");
        expect(text.title).toBe("2 copied, 1 not copied");
        expect(text.body).toBe("The others went through.");
        expect(text.rows.map((row) => [row.name, row.why])).toEqual([["c.md", "Not enough room on the disk"]]);
        expect(text.copy).toBe("/Users/sam/work/demo/c.md: Not enough room on the disk");
    });

    it("says moved for a move, and stopped after how many when it was stopped", async () => {
        const { plan } = makePlan("move", [file("a.md"), file("b.md"), file("c.md")]);
        const { engine, checked } = await checkedOf(plan);
        const cancel = makeBulkCancel();
        const report = await runTransfer(checked, Approved, servicesOf(engine), {
            cancel,
            onProgress: ({ index }) => {
                if (index === 1) {
                    cancel.cancel();
                }
            },
        });
        const text = reportText(report, plan, say, "");
        expect(report.written.map((entry) => entry.name)).toEqual(["a.md", "b.md"]);
        expect(text.title).toBe("Stopped after 2 of 3");
        expect(text.body).toBe("1 item was left alone.");
    });

    it("says nothing was copied when nothing went, and what the developer skipped", async () => {
        const { plan } = makePlan("copy", [file("a.md")]);
        const { checked } = await checkedOf(plan, { checks: { "a.md": { code: "missing" } } });
        const refusal = reportText(reportOfRefusal(checked), plan, say, "");
        expect(refusal.title).toBe("Nothing was copied");
        expect(refusal.rows.map((row) => [row.name, row.why])).toEqual([["a.md", "Missing: removed meanwhile"]]);
        const skipped = await checkedOf(plan, { taken: ["a.md"], answers: { "a.md": { status: "skipped" } } });
        const skippedReport = await runTransfer(
            skipped.checked,
            { choice: "skip", outsideApproved: false },
            servicesOf(skipped.engine)
        );
        expect(reportText(skippedReport, plan, say, "").body).toBe("1 was skipped, as you chose.");
    });

    it("says a check that failed wrote nothing, with the failure's words in the copy of the list", async () => {
        const { plan } = makePlan("copy", [file("a.md")]);
        const text = reportText(reportOfProblem(plan, new Error("socket closed")), plan, say, "");
        expect(text.title).toBe("Nothing was copied");
        expect(text.body).toBe("MoltenTerm could not check the destination, so nothing was written.");
        expect(text.copy).toBe("socket closed");
    });

    it("shows a hostile name as the replacement character, never as the control it carries", async () => {
        const hostile = file("a\u202e.md");
        const { plan } = makePlan("copy", [hostile]);
        const { engine, checked } = await checkedOf(plan, {
            answers: { "a\u202e.md": { status: "error", code: "io" } },
        });
        const text = reportText(await runTransfer(checked, Approved, servicesOf(engine)), plan, say, "");
        expect(text.rows[0].name).toBe("a\ufffd.md");
    });

    it("tells, once the panel is closed, how many went through and how many did not, and says nothing when all went", async () => {
        const { plan } = makePlan("move", [file("a.md"), file("b.md"), file("c.md")]);
        const { engine, checked } = await checkedOf(plan, {
            answers: { "b.md": new Error("EC-TIME: timeout waiting for response") },
        });
        const report = await runTransfer(checked, Approved, servicesOf(engine));
        const notice = closedNotice(plan, report, say);
        expect(notice?.title).toBe("Move cut short");
        expect(notice?.message).toBe(
            "The file panel was closed. Moved: 2 of 3. Not moved: 1. 1 did not answer in time and may still go through."
        );
        const whole = await checkedOf(plan);
        expect(
            closedNotice(plan, await runTransfer(whole.checked, Approved, servicesOf(whole.engine)), say)
        ).toBeNull();
    });
});

describe("what a drag says", () => {
    const entries = [file("a.md"), file("b.md")];

    it("says what the drop will do, and how to do the other thing", () => {
        const move = dragHint(entries, "", "", Archive, false, true, say);
        expect(move).toEqual({
            action: "Move 2 files to archive",
            other: "hold ⌥ to copy",
            copy: false,
            blocked: false,
        });
        const copy = dragHint(entries, "", "", Archive, true, true, say);
        expect(copy).toEqual({ action: "Copy 2 files to archive", copy: true, blocked: false });
        expect(dragHint(entries, "", "", Archive, false, false, say).other).toBe("hold Ctrl to copy");
        expect(dragCopyKeyLabel(true)).toBe("⌥");
        expect(dragCopyKeyLabel(false)).toBe("Ctrl");
    });

    it("says why a drop will do nothing, with the copy key held too", () => {
        for (const held of [false, true]) {
            expect(dragHint(entries, "", "", Demo, held, true, say)).toEqual({
                action: "These are in this folder already",
                copy: false,
                blocked: true,
            });
        }
        const itself = dragHint([folder("drafts")], "", "", `${Demo}/drafts`, false, true, say);
        expect(itself.action).toBe("A folder cannot be dropped into itself");
        expect(itself.blocked).toBe(true);
    });

    it("calls the entries items as soon as one is a folder", () => {
        expect(dragHint([file("a.md"), folder("drafts")], "", "", Archive, false, true, say).action).toBe(
            "Move 2 items to archive"
        );
    });
});

describe("what the questions say", () => {
    it("names the destination and the level of the bound, for a move and for a copy", async () => {
        const scopes = [
            ["project", "outside the project demo", "Move outside the project?"],
            ["workspace", "outside demo, the folder of this workspace", "Move outside the workspace folder?"],
            ["context", "outside demo, the folder of this context", "Move outside the context folder?"],
        ] as const;
        for (const [level, bound, title] of scopes) {
            const { plan } = makePlan("move", [file("a.md"), file("b.md")], {
                bound: "~/work/demo",
                scope: { name: "demo", level },
            });
            const { checked } = await checkedOf(plan, { outside: true });
            const question = outsideQuestion(checked, say);
            expect(question.title, level).toBe(title);
            expect(question.body, level).toBe(`2 files would be moved to ~/work/archive, ${bound}.`);
            expect(question.note).toBe("Nothing is written before you answer.");
        }
        const { plan } = makePlan("copy", [file("a.md")], {
            bound: "~/work/demo",
            scope: { name: "demo", level: "project" },
        });
        const { checked } = await checkedOf(plan, { outside: true });
        expect(outsideQuestion(checked, say).body).toBe(
            "1 file would be copied to ~/work/archive, outside the project demo."
        );
        expect(outsideQuestion(checked, say).go).toBe("Copy outside the project");
    });

    it("names the place the check resolved, never the last segment of a folder that is a link to somewhere else", async () => {
        const { plan } = makePlan("move", [file("a.md")], {
            destFolder: "/Users/dev/work/shortcut",
            bound: "~/work/demo",
            scope: { name: "demo", level: "project" },
        });
        const engine = makeEngine({ outside: true });
        const rtn = await engine.check(checkData(plan));
        // The link the developer named leads to the downloads folder: that is where the files would go.
        const checked = readCheck(plan, { ...rtn, destpath: "/Users/dev/Downloads" });
        expect(outsideQuestion(checked, say, "/Users/dev").body).toBe(
            "1 file would be moved to ~/Downloads, outside the project demo."
        );
        expect(outsideQuestion(checked, say, "/Users/dev").body).not.toContain("shortcut");
        // The home folder itself, a path outside the home, and a home that is not known are told as they are.
        expect(outsideQuestion(readCheck(plan, { ...rtn, destpath: "/Users/dev" }), say, "/Users/dev").body).toContain(
            "to ~,"
        );
        expect(outsideQuestion(readCheck(plan, { ...rtn, destpath: "/opt/shared" }), say, "/Users/dev").body).toContain(
            "to /opt/shared,"
        );
        expect(outsideQuestion(checked, say, "").body).toContain("to /Users/dev/Downloads,");
        // A home that only starts like the path's first folders is not its home.
        expect(
            outsideQuestion(readCheck(plan, { ...rtn, destpath: "/Users/devops/Downloads" }), say, "/Users/dev").body
        ).toContain("to /Users/devops/Downloads,");
    });

    it("tells a connection's path as it is, home folder or not: it is that machine's own", async () => {
        const { plan } = makePlan("copy", [file("a.md")], {
            conn: "dev-box",
            destConn: "dev-box",
            destFolder: "/home/dev/shortcut",
            bound: "~/work/demo",
            scope: { name: "demo", level: "project" },
        });
        const engine = makeEngine({ outside: true });
        const rtn = await engine.check(checkData(plan));
        const checked = readCheck(plan, { ...rtn, destpath: "/Users/dev/Downloads" });
        expect(outsideQuestion(checked, say, "/Users/dev").body).toContain("to /Users/dev/Downloads,");
    });

    it("falls back on the folder the panel shows when the check gave no path", async () => {
        const { plan } = makePlan("copy", [file("a.md")], {
            destFolder: "~/work/archive",
            bound: "~/work/demo",
            scope: { name: "demo", level: "project" },
        });
        const engine = makeEngine({ outside: true });
        const rtn = await engine.check(checkData(plan));
        const checked = readCheck(plan, { ...rtn, destpath: "" });
        expect(outsideQuestion(checked, say, "/Users/dev").body).toContain("to ~/work/archive,");
    });

    it("counts only what would really go in the outside question", async () => {
        const { plan } = makePlan("copy", [file("a.md"), file("b.md")], {
            bound: "~/work/demo",
            scope: { name: "demo", level: "project" },
        });
        const { checked } = await checkedOf(plan, { outside: true, checks: { "b.md": { code: "missing" } } });
        expect(outsideQuestion(checked, say).body).toContain("1 file would be copied");
    });

    it("names the entries whose name is taken, and what each way of settling it does", async () => {
        const { plan } = makePlan("copy", [folder("drafts"), file("a.md"), file("b.md"), file("c.md")]);
        const { checked } = await checkedOf(plan, {
            folders: ["drafts"],
            taken: ["drafts", "a.md", "b.md", "c.md"],
            checks: {
                drafts: { replacemerges: true },
                "b.md": { replacecode: "typemismatch" },
            },
        });
        const question = clashQuestion(checked, say);
        expect(question.title).toBe("4 items already exist in archive");
        expect(question.body).toBe("drafts, a.md, b.md and 1 more. Your choice applies to the whole copy.");
        expect(question.notes).toEqual([
            "Keep both adds a number: drafts (2)",
            "Replace merges 1 folder into the one already there: what is only there stays.",
            "Replace cannot be used for 1 of them: it is left alone and listed in the report.",
        ]);
        expect(question.canReplace).toBe(true);
    });

    it("says only Keep both can settle two entries that share a name, and does not offer Replace for them", async () => {
        const { plan } = makePlan("move", [file("a.md"), file("a.md", `${Demo}/other`)]);
        const { checked } = await checkedOf(plan, {});
        const question = clashQuestion(checked, say);
        expect(question.notes).toContain("Two of them share a name: only Keep both can settle that.");
        expect(question.body).toContain("Your choice applies to the whole move.");
        expect(question.canReplace).toBe(false);
    });

    it("counts the entry in progress and never says more than the total", () => {
        const { plan } = makePlan("move", [file("a.md"), file("b.md")]);
        expect(progressText(plan, 0, 2, false, say)).toBe("Moving 1 of 2 to archive");
        expect(progressText(plan, 5, 2, false, say)).toBe("Moving 2 of 2 to archive");
        expect(progressText(plan, 1, 2, true, say)).toBe("Stopping after the item in progress");
        expect(progressText(makePlan("copy", [file("a.md")]).plan, 0, 1, false, say)).toBe("Copying 1 of 1 to archive");
    });
});

describe("what the questions never need", () => {
    it("builds the whole operation from what the check saw, so a name that appeared since is never replaced", async () => {
        const { plan } = makePlan("copy", [file("a.md"), file("b.md")]);
        const { engine, checked } = await checkedOf(plan, { taken: ["a.md"] });
        engine.taken.add("b.md");
        await runTransfer(checked, { choice: "replace", outsideApproved: false }, servicesOf(engine));
        expect(engine.writes.map((data) => [data.srcuri.split("/").pop(), data.onclash])).toEqual([
            ["a.md", "replace"],
            ["b.md", undefined],
        ]);
    });
});

describe("a check that is not the one that was asked", () => {
    it("is read against the plan, entry by entry, so a shorter or longer answer sends nothing it should not", async () => {
        const { plan } = makePlan("copy", [file("a.md"), file("b.md")]);
        const checked = readCheck(plan, {
            entries: [
                { srcuri: "x", name: "a.md" },
                { srcuri: "y", name: "b.md" },
                { srcuri: "z", name: "extra.md" },
            ],
            clashes: 0,
        });
        expect(checked.entries).toHaveLength(2);
        expect(checked.goers.map(({ entry }) => entry.name)).toEqual(["a.md", "b.md"]);
        const engine = makeEngine();
        const report = await runTransfer(checked, Approved, servicesOf(engine));
        expect(engine.writes).toHaveLength(2);
        expect(report.written).toHaveLength(2);
    });

    it("keeps the type of the plan's own checked transfer, whatever the answer", () => {
        const { plan } = makePlan("copy", [file("a.md")]);
        const checked: CheckedTransfer = readCheck(plan, { entries: [], clashes: 0 });
        expect(checked.plan).toBe(plan);
    });
});
