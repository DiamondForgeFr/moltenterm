// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Copy, cut, paste and drag of the file panel (FR-FILE-006 AC-8, AC-9, AC-11, AC-12). This file is the rules and the words;
// the runner is bulk.ts, the engine is wavesrv's filetransfer calls, and the panel's state is use-file-transfer.ts.
//
//   check    before any question or write, `filetransfercheck` says for each entry whether it can go, which names clash at the
//            destination, whether the destination is outside the project's bound and what Replace would do. Nothing is
//            written by it.
//   asking   at most two questions, both over the listing and both before any write: outside the project first (Stay
//            writes nothing), then the name clash (one answer for the whole operation).
//   run      one `filetransfer` call per entry, in the order given, through bulk.ts: Stop between two entries, a cancel call
//            for the one in progress, one refresh at the end of each panel the run touched, one report.
//
// What is asked is what the check saw: the entries, their names at the destination and the answer are frozen in the plan.
// Replace is sent only for an entry that clashed when the question was asked and that the engine allows to replace: a name
// that appears after the check is never replaced, since the developer never saw it. Skip and Keep both destroy nothing, so
// they go with every entry.

import { formatRemoteUri } from "@/util/waveutil";
import { t as translate } from "../i18n/i18n";
import {
    makeBulkCancel,
    runBulk,
    type BulkCancel,
    type BulkFailure,
    type BulkOutcome,
    type BulkProgress,
    type BulkReport,
    type BulkWhy,
} from "./bulk";
import { localHome, pathText } from "./copy-paths";
import {
    displayName,
    entryCounts,
    FirstNames,
    isNoAnswer,
    type RemoveReportRow,
    type RemoveReportText,
    type Say,
} from "./file-remove";
import type { SelectionEntry } from "./selection";

export type TransferMode = "copy" | "move";

export type ClashChoice = "replace" | "keepboth" | "skip";

// A folder with a long way to go (a big tree over a slow link) is not given up after the default 5 seconds of a call. The hop
// from the window to the backend waits a little longer than the one from the backend to the computer, so the backend's own
// answer reaches the report first (the deletion of file-remove.ts does the same).
export const TransferTimeoutMs = 60 * 60 * 1000;
export const TransferWindowTimeoutMs = TransferTimeoutMs + 60 * 1000;

// After a Stop, the entry in progress is given a little longer than a deletion's: a copy has a staging copy to take down.
export const TransferStopGraceMs = 30 * 1000;

// Where entries come from.
export type TransferSource = {
    // The connection the entries are on, empty or "local" for this computer.
    conn: string;
    // The folder the panel showed when they were taken, as its listing names it ("" when no panel: files of another app).
    dir: string;
    entries: readonly SelectionEntry[];
    // The panel (its block) they were taken from and how to read its listing again, which a move does once at the end. Empty
    // for files that come from another application.
    panel: string;
    refresh: () => void;
    // The entries come with no kind (files of another application): the check says whether each is a folder.
    kindsUnknown?: boolean;
};

// Where entries go.
export type TransferDest = {
    conn: string;
    folder: string;
    panel: string;
    refresh: () => void;
    // The project's folder, or the narrowest bound that applies, which the check and every call of the run are given; ""
    // when the panel is not confined. Its name and level are what the outside question says.
    bound: string;
    scope: { name: string; level: string } | null;
};

export type TransferPlan = {
    readonly mode: TransferMode;
    readonly source: Readonly<TransferSource>;
    readonly dest: Readonly<TransferDest>;
    readonly entries: readonly SelectionEntry[];
    // Names the whole gesture: the same value on each of its calls, a new one for each gesture.
    readonly op: string;
};

let idCounter = 0;

// A value never given twice: random, and counted so that a source of randomness that repeats still cannot repeat it.
export function freshId(prefix: string): string {
    idCounter++;
    const random =
        typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
            ? crypto.randomUUID()
            : Math.random().toString(36).slice(2) + Date.now().toString(36);
    return `${prefix}-${random}-${idCounter}`;
}

// The address of a path on a computer, "local" for this one.
export function uriOf(path: string, conn: string): string {
    const name = conn == null || conn === "" ? "local" : conn;
    return formatRemoteUri(path, name);
}

function sameComputer(a: string, b: string): boolean {
    const norm = (conn: string) => (conn == null || conn === "" ? "local" : conn);
    return norm(a) === norm(b);
}

function pathKey(path: string): string {
    const key = String(path ?? "")
        .replace(/\\/g, "/")
        .replace(/\/+$/, "");
    return key === "" && String(path ?? "").startsWith("/") ? "/" : key;
}

export function sameFolder(a: string, b: string): boolean {
    return pathKey(a) === pathKey(b);
}

export function parentOf(path: string): string {
    const key = pathKey(path);
    const at = key.lastIndexOf("/");
    if (at < 0) {
        return "";
    }
    return at === 0 ? "/" : key.slice(0, at);
}

export function lastSegment(path: string): string {
    const key = pathKey(path);
    if (key === "/" || key === "~") {
        return key;
    }
    return key.slice(key.lastIndexOf("/") + 1);
}

function isInside(path: string, folder: string): boolean {
    const f = pathKey(folder);
    const p = pathKey(path);
    if (f === "" || p.length <= f.length) {
        return false;
    }
    return p.startsWith(f === "/" ? "/" : f + "/");
}

// What a move keeps a folder's own entries out of: a folder takes what it holds with it, so an entry under another folder of
// the same move is not sent a second time (the flat list of a recursive filter shows both). A copy sends each as asked.
function entriesToSend(mode: TransferMode, entries: readonly SelectionEntry[]): SelectionEntry[] {
    const seen = new Set<string>();
    const unique: SelectionEntry[] = [];
    for (const entry of entries) {
        const key = pathKey(entry.path);
        if (!seen.has(key)) {
            seen.add(key);
            unique.push(entry);
        }
    }
    if (mode === "copy") {
        return unique;
    }
    const folders = unique.filter((entry) => entry.isDir === true).map((entry) => pathKey(entry.path));
    return unique.filter((entry) => !folders.some((folder) => isInside(entry.path, folder)));
}

export function planTransfer(args: {
    mode: TransferMode;
    source: TransferSource;
    dest: TransferDest;
    op?: string;
}): TransferPlan {
    const entries = entriesToSend(args.mode, args.source.entries).map((entry) => Object.freeze({ ...entry }));
    return Object.freeze({
        mode: args.mode,
        source: Object.freeze({ ...args.source, entries: Object.freeze(entries) }),
        dest: Object.freeze({ ...args.dest }),
        entries: Object.freeze(entries),
        op: args.op ?? freshId("op"),
    });
}

// Why nothing can be done with these entries here, by what the paths say before any call: the entries are in this folder
// already (a move only: a copy into its own folder is a duplicate, which the engine offers as Keep both), or each is the folder
// itself or a folder that holds it. Null when at least one entry can go; the check refuses the others one by one.
export type Blocked = "here" | "itself";

export function blockedBy(
    mode: TransferMode,
    entries: readonly SelectionEntry[],
    sourceConn: string,
    destConn: string,
    destFolder: string
): Blocked | null {
    if (entries.length === 0 || !sameComputer(sourceConn, destConn)) {
        return null;
    }
    const reasons = entries.map((entry): Blocked | null => {
        if (entry.isDir && (pathKey(entry.path) === pathKey(destFolder) || isInside(destFolder, entry.path))) {
            return "itself";
        }
        if (mode === "move" && pathKey(parentOf(entry.path)) === pathKey(destFolder)) {
            return "here";
        }
        return null;
    });
    if (reasons.some((reason) => reason == null)) {
        return null;
    }
    return reasons.includes("here") ? "here" : "itself";
}

export function checkData(plan: TransferPlan): CommandFileTransferCheckData {
    return {
        srcuris: plan.entries.map((entry) => uriOf(entry.path, plan.source.conn)),
        desturi: uriOf(plan.dest.folder, plan.dest.conn),
        move: plan.mode === "move" ? true : undefined,
        bound: plan.dest.bound !== "" ? plan.dest.bound : undefined,
    };
}

export type CheckedEntry = { entry: SelectionEntry; check: FileTransferCheckEntry };

export type CheckedTransfer = {
    plan: TransferPlan;
    // Every entry of the plan, in order, with what the check said of it.
    entries: CheckedEntry[];
    goers: CheckedEntry[];
    refused: CheckedEntry[];
    // The goers whose name is taken at the destination, or by another entry of the same operation.
    clashing: CheckedEntry[];
    outside: boolean;
    boundPath: string;
    destPath: string;
};

// What the check said, read against the plan. A destination that is refused as a whole refuses each entry with its reason.
export function readCheck(plan: TransferPlan, rtn: FileTransferCheckRtnData): CheckedTransfer {
    const destCode = rtn?.destcode ?? "";
    const entries: CheckedEntry[] = plan.entries.map((entry, i) => {
        const said = rtn?.entries?.[i];
        const check: FileTransferCheckEntry = said ?? {
            srcuri: uriOf(entry.path, plan.source.conn),
            name: entry.name,
            code: "invalid",
        };
        const refusedAsAWhole = (check.code ?? "") === "" && destCode !== "";
        const kindIsKnown = check.kind === "folder" || check.kind === "file" || check.kind === "link";
        const isDir = plan.source.kindsUnknown && kindIsKnown ? check.kind === "folder" : entry.isDir === true;
        return {
            entry: isDir === entry.isDir ? entry : Object.freeze({ ...entry, isDir }),
            check: refusedAsAWhole ? { ...check, code: destCode, message: rtn.destmessage } : check,
        };
    });
    const goers = entries.filter(({ check }) => (check.code ?? "") === "");
    return {
        plan,
        entries,
        goers,
        refused: entries.filter(({ check }) => (check.code ?? "") !== ""),
        clashing: goers.filter(({ check }) => check.clash === true || check.samename === true),
        outside: rtn?.outside === true && goers.length > 0,
        boundPath: rtn?.boundpath ?? "",
        destPath: rtn?.destpath ?? "",
    };
}

export function needsOutsideQuestion(checked: CheckedTransfer): boolean {
    return checked.outside;
}

export function needsClashQuestion(checked: CheckedTransfer): boolean {
    return checked.clashing.length > 0;
}

// Replace is offered when it can settle at least one name: an entry that clashes with a name at the destination and that the
// engine allows to replace.
function replaceable({ check }: CheckedEntry): boolean {
    return check.clash === true && (check.replacecode ?? "") === "";
}

export function canReplace(checked: CheckedTransfer): boolean {
    return checked.clashing.some(replaceable);
}

// What each entry is sent with. Replace goes only with an entry that clashed at the check and that may be replaced; an entry
// whose replace the engine refuses is not sent at all and is reported with its reason.
export function onClashFor(choice: ClashChoice | null, entry: CheckedEntry): string {
    if (choice === "keepboth" || choice === "skip") {
        return choice;
    }
    return choice === "replace" && replaceable(entry) ? "replace" : "";
}

export function isRefusedReplace(choice: ClashChoice | null, { check }: CheckedEntry): boolean {
    return choice === "replace" && check.clash === true && (check.replacecode ?? "") !== "";
}

export type TransferAnswers = { choice: ClashChoice | null; outsideApproved: boolean };

export type TransferServices = {
    check: (data: CommandFileTransferCheckData) => Promise<FileTransferCheckRtnData>;
    transfer: (data: CommandFileTransferData, opts: { timeout: number }) => Promise<FileTransferRtnData>;
    cancel: (token: string) => Promise<void>;
    // A run that was going on when the panel was closed ended: the app tells the developer, since no report is shown.
    closedRun?: (plan: TransferPlan, report: TransferReport) => void;
    // A fresh value for an operation's name or a call's token.
    id?: (prefix: string) => string;
};

export type TransferNote = {
    item: SelectionEntry;
    kind: "leftovers" | "skipped" | "warnings";
    count: number;
    // The first few paths, as the engine named them.
    first: string[];
};

export type TransferReport = {
    mode: TransferMode;
    // The entries the gesture was about.
    total: number;
    // What the calls did: the entries that went (done), those that did not, those that did not answer and the ones a Stop
    // never reached.
    run: BulkReport<SelectionEntry>;
    // Refused by the check, or whose replace the engine refuses, in the order of the plan. Never sent.
    refused: BulkFailure<SelectionEntry>[];
    // Entries that went through: written, as opposed to skipped by the developer's choice.
    written: SelectionEntry[];
    skippedByChoice: number;
    notes: TransferNote[];
    // The whole gesture could not be started (the check itself failed).
    problem: BulkWhy | null;
};

export function emptyReport(mode: TransferMode, total: number): TransferReport {
    return {
        mode,
        total,
        run: { total: 0, done: [], failed: [], unknown: [], left: [], cancelled: false },
        refused: [],
        written: [],
        skippedByChoice: 0,
        notes: [],
        problem: null,
    };
}

const WhyCodes = [
    "invalid",
    "missing",
    "special",
    "destmissing",
    "destnotdir",
    "intoitself",
    "onitself",
    "typemismatch",
    "crosshost",
    "outside",
    "permission",
    "diskfull",
    "readonly",
    "nametoolong",
    "changed",
    "notwhole",
    "io",
    "canceled",
    "holdssource",
    "sameoperation",
    "mounted",
    "unsupported",
];

// Our sentence for a code of the engine, and the engine's own English message under it when we have no sentence for the code
// (never alone, and never for a code we word).
export function whyOfCode(code: string, message?: string): BulkWhy {
    if (WhyCodes.includes(code)) {
        return { reason: translate(`fileTransfer.why.${code}`) };
    }
    const detail = String(message ?? "").trim();
    return {
        reason: translate("fileTransfer.why.other"),
        detail: detail === "" ? undefined : detail.charAt(0).toUpperCase() + detail.slice(1),
    };
}

// One call's answer as the runner reads it. A skip is the developer's own choice, so it is not a failure.
export function outcomeOf(res: FileTransferRtnData): BulkOutcome {
    switch (res?.status) {
        case "done":
        case "skipped":
            return { ok: true };
        case "clash":
            return {
                ok: false,
                ...(res.code === "sameoperation"
                    ? whyOfCode("sameoperation")
                    : { reason: translate("fileTransfer.why.clash") }),
            };
        case "canceled":
            return { ok: false, reason: translate("fileTransfer.why.canceled") };
        default:
            return { ok: false, ...whyOfCode(res?.code ?? "", res?.message) };
    }
}

function noteOf(item: SelectionEntry, res: FileTransferRtnData): TransferNote[] {
    const notes: TransferNote[] = [];
    const add = (kind: TransferNote["kind"], count: number | undefined, first: string[] | undefined) => {
        const n = count ?? first?.length ?? 0;
        if (n > 0) {
            notes.push({ item, kind, count: n, first: (first ?? []).slice(0, FirstNames) });
        }
    };
    add("leftovers", res.leftovercount, res.leftovers);
    add("skipped", res.skippedcount, res.skipped);
    add("warnings", res.warningcount, res.warnings);
    return notes;
}

export type TransferRun = {
    cancel?: BulkCancel;
    onProgress?: (progress: BulkProgress<SelectionEntry>) => void;
    // The token of the call that is about to start, for the Stop that cancels it.
    onCall?: (token: string) => void;
    // Called once, when the run is over, with the panels the run touched (each once).
    refresh?: (panels: { panel: string; refresh: () => void }[]) => void;
};

// The panels a run changed: where the entries went, and where a move took them from (a copy changes nothing there).
export function touchedPanels(plan: TransferPlan): { panel: string; refresh: () => void }[] {
    const touched = new Map<string, () => void>();
    touched.set(plan.dest.panel, plan.dest.refresh);
    if (plan.mode === "move" && plan.source.panel !== "" && !touched.has(plan.source.panel)) {
        touched.set(plan.source.panel, plan.source.refresh);
    }
    return [...touched.entries()].map(([panel, refresh]) => ({ panel, refresh }));
}

// The run of a checked and answered transfer: one call per entry that can go, in the order of the plan.
export async function runTransfer(
    checked: CheckedTransfer,
    answers: TransferAnswers,
    services: TransferServices,
    run: TransferRun = {}
): Promise<TransferReport> {
    const { plan } = checked;
    const report = emptyReport(plan.mode, plan.entries.length);
    const makeId = services.id ?? freshId;
    const rank = new Map<SelectionEntry, number>(plan.entries.map((entry, i) => [entry, i]));
    const byOrder = <T extends { item: SelectionEntry }>(rows: T[]) =>
        [...rows].sort((a, b) => (rank.get(a.item) ?? 0) - (rank.get(b.item) ?? 0));
    const refused: BulkFailure<SelectionEntry>[] = checked.refused.map(({ entry, check }) => ({
        item: entry,
        ...whyOfCode(check.code, check.message),
    }));
    const sendable: CheckedEntry[] = [];
    for (const goer of checked.goers) {
        if (isRefusedReplace(answers.choice, goer)) {
            refused.push({ item: goer.entry, ...whyOfCode(goer.check.replacecode, goer.check.message) });
            continue;
        }
        sendable.push(goer);
    }
    const checkedOf = new Map<SelectionEntry, CheckedEntry>(sendable.map((goer) => [goer.entry, goer]));
    const results = new Map<SelectionEntry, FileTransferRtnData>();
    const bulk = await runBulk<SelectionEntry>({
        items: sendable.map(({ entry }) => entry),
        cancel: run.cancel ?? makeBulkCancel(),
        onProgress: run.onProgress,
        refresh: () => run.refresh?.(touchedPanels(plan)),
        describeError: (e) => {
            const detail = String((e as { message?: string })?.message ?? e ?? "").trim();
            return { reason: translate("fileTransfer.why.other"), detail: detail === "" ? undefined : detail };
        },
        unknownReason: () => translate("fileTransfer.why.noAnswer"),
        run: async (entry) => {
            const goer = checkedOf.get(entry);
            const token = makeId("token");
            run.onCall?.(token);
            const data: CommandFileTransferData = {
                srcuri: goer.check.srcuri,
                desturi: uriOf(plan.dest.folder, plan.dest.conn),
                move: plan.mode === "move" ? true : undefined,
                onclash: onClashFor(answers.choice, goer) || undefined,
                op: plan.op,
                bound: plan.dest.bound !== "" ? plan.dest.bound : undefined,
                outsideapproved: answers.outsideApproved ? true : undefined,
                token,
            };
            try {
                const res = await services.transfer(data, { timeout: TransferWindowTimeoutMs });
                results.set(entry, res);
                return outcomeOf(res);
            } catch (e) {
                if (isNoAnswer(e)) {
                    return { ok: false, unknown: true, reason: translate("fileTransfer.why.noAnswer") };
                }
                throw e;
            }
        },
    });
    report.run = bulk;
    report.refused = byOrder(refused);
    report.run.failed = byOrder(bulk.failed);
    for (const entry of bulk.done) {
        const res = results.get(entry);
        if (res?.status === "skipped") {
            report.skippedByChoice++;
            continue;
        }
        report.written.push(entry);
        if (res != null) {
            report.notes.push(...noteOf(entry, res));
        }
    }
    return report;
}

// Nothing was sent: the gesture ended at the check (everything refused, or the check itself failed).
export function reportOfRefusal(checked: CheckedTransfer): TransferReport {
    const report = emptyReport(checked.plan.mode, checked.plan.entries.length);
    report.refused = checked.refused.map(({ entry, check }) => ({
        item: entry,
        ...whyOfCode(check.code, check.message),
    }));
    return report;
}

export function reportOfProblem(plan: TransferPlan, e: unknown): TransferReport {
    const report = emptyReport(plan.mode, plan.entries.length);
    const detail = String((e as { message?: string })?.message ?? e ?? "").trim();
    report.problem = { reason: translate("fileTransfer.why.checkFailed"), detail: detail === "" ? undefined : detail };
    return report;
}

// The report is shown when something did not go through, did not answer, was refused, was left alone or was told by the
// engine (what stayed in the source, what was left out, what could not be carried over): a gesture that went through in full
// says nothing more than the listing, which has been read again.
export function hasNothingToReport(report: TransferReport): boolean {
    return (
        report.problem == null &&
        report.refused.length === 0 &&
        report.run.failed.length === 0 &&
        report.run.unknown.length === 0 &&
        report.run.left.length === 0 &&
        report.notes.length === 0
    );
}

// The entries a cut still holds after a run: the ones that were not written. A move that was refused, failed, did not answer,
// was never reached or was skipped is still wanted where it was.
export function notWritten(plan: TransferPlan, report: TransferReport): SelectionEntry[] {
    const written = new Set(report.written.map((entry) => pathKey(entry.path)));
    return plan.entries.filter((entry) => !written.has(pathKey(entry.path)));
}

// ---- words

function namesText(entries: readonly { name: string }[], say: Say): string {
    const shown = entries.slice(0, FirstNames).map((entry) => displayName(entry.name));
    const names = shown.join(", ");
    const more = entries.length - shown.length;
    return more > 0 ? say.tc("fileRemove.question.andMore", more, { names }) : names;
}

export function itemsText(entries: readonly SelectionEntry[], say: Say): string {
    const { folders } = entryCounts(entries);
    return say.tc(folders === 0 ? "fileRemove.files" : "fileRemove.items", entries.length);
}

// The folder as the words name it: its last segment, or the path itself for the root and the home folder.
export function folderLabel(path: string): string {
    return displayName(lastSegment(path));
}

// What the platform's key that copies instead of moving is called, for the hint: Option on macOS, Ctrl elsewhere.
export function dragCopyKeyLabel(mac: boolean): string {
    return mac ? "⌥" : "Ctrl";
}

// Whether a drop of these entries on this folder would do anything: not on the folder they all sit in (their drop there is
// nothing, with the copy key held too: a copy into the same folder is a paste's, which asks about the name), and not a folder
// into itself, nor on a row that is one of the entries dragged (the flat list of a recursive filter shows such rows apart
// from their folders, and a drop on one of them is not a drop on the list's root). Each is said by the hint rather than
// refused after the drop.
export function dropBlockedBy(
    entries: readonly SelectionEntry[],
    sourceConn: string,
    destConn: string,
    destFolder: string
): "here" | "itself" | null {
    if (isDragged(entries, sourceConn, destConn, destFolder)) {
        return "itself";
    }
    return blockedBy("move", entries, sourceConn, destConn, destFolder);
}

function isDragged(entries: readonly SelectionEntry[], sourceConn: string, destConn: string, path: string): boolean {
    return sameComputer(sourceConn, destConn) && entries.some((entry) => pathKey(entry.path) === pathKey(path));
}

// A row of the list under the pointer: its path, and whether it is a folder.
export type RowHit = { path: string; folder: boolean };

// Where a drop of these entries lands for the row (or none) under the pointer. A folder row is its own folder (whether it
// takes the drop is `dropBlockedBy`'s). Anywhere else it is the folder the list shows, with one exception: in the flat list of
// a recursive filter a file row stands in some folder below the root, and a drop on it is not a drop on the root (#2899), so
// it does nothing, and says so: `over` is "dragged" for a row that is one of the entries (a drop on itself), "flat" for any
// other file row. The root is the ground's, and a folder row's. The list of one folder keeps its folder for a file row.
export type DropSpot = {
    folder: string;
    // A folder row is the destination: it is the row to mark when it takes the drop.
    row: boolean;
    over: "dragged" | "flat" | null;
};

export function dropSpot(
    entries: readonly SelectionEntry[],
    sourceConn: string,
    destConn: string,
    hit: RowHit | null,
    dirPath: string,
    flatList: boolean
): DropSpot {
    if (hit?.folder) {
        return { folder: hit.path, row: true, over: null };
    }
    if (hit == null || !flatList) {
        return { folder: dirPath, row: false, over: null };
    }
    const dragged = isDragged(entries, sourceConn, destConn, hit.path);
    return { folder: dirPath, row: false, over: dragged ? "dragged" : "flat" };
}

export type DragHint = {
    // What the drop will do ("Move 3 files to archive"), or why it will not.
    action: string;
    // How to do the other thing ("hold ⌥ to copy").
    other?: string;
    copy: boolean;
    blocked: boolean;
};

// The line a panel shows while a drag is over it, where the selection bar would be: the mockup's "Move {items} to {folder} ·
// hold ⌥ to copy". `copyHeld` is the platform's copy key as of the last drag event.
export function dragHint(
    entries: readonly SelectionEntry[],
    sourceConn: string,
    destConn: string,
    folder: string,
    copyHeld: boolean,
    mac: boolean,
    say: Say,
    over: DropSpot["over"] = null
): DragHint {
    if (over != null) {
        return {
            action: say.t(over === "dragged" ? "fileTransfer.hint.dragged" : "fileTransfer.hint.flat", {
                folder: folderLabel(folder),
            }),
            copy: false,
            blocked: true,
        };
    }
    const blocked = dropBlockedBy(entries, sourceConn, destConn, folder);
    if (blocked != null) {
        return {
            action: say.t(blocked === "here" ? "fileTransfer.hint.here" : "fileTransfer.hint.itself"),
            copy: false,
            blocked: true,
        };
    }
    const vars = { items: itemsText(entries, say), folder: folderLabel(folder) };
    if (copyHeld) {
        return { action: say.t("fileTransfer.hint.copy", vars), copy: true, blocked: false };
    }
    return {
        action: say.t("fileTransfer.hint.move", vars),
        other: say.t("fileTransfer.hint.holdCopy", { key: dragCopyKeyLabel(mac) }),
        copy: false,
        blocked: false,
    };
}

export type OutsideQuestion = {
    title: string;
    body: string;
    note: string;
    stay: string;
    go: string;
};

const Levels = ["project", "workspace", "context"];

// The path with the home folder as "~", for a path of this computer only: a connection's paths are its own.
export function shortenHome(path: string, home: string): string {
    const base = pathKey(home);
    if (base === "" || base === "/") {
        return path;
    }
    if (pathKey(path) === base) {
        return "~";
    }
    const key = String(path ?? "").replace(/\\/g, "/");
    return key.startsWith(base + "/") ? "~" + key.slice(base.length) : path;
}

// Where the entries would land, as the outside question names it: the path the check resolved (a link followed to where it
// really leads), never the folder's last segment, which a link folder makes say nothing about the place. The folder the panel
// shows stands in when the check gave none.
export function destinationText(checked: CheckedTransfer, home: string = localHome()): string {
    const { dest } = checked.plan;
    const path = checked.destPath !== "" ? checked.destPath : dest.folder;
    return displayName(sameComputer(dest.conn, "local") ? shortenHome(path, home) : path);
}

export function outsideQuestion(checked: CheckedTransfer, say: Say, home?: string): OutsideQuestion {
    const { plan } = checked;
    const scope = plan.dest.scope;
    const level = scope != null && Levels.includes(scope.level) ? scope.level : "project";
    const verb = plan.mode === "move" ? "move" : "copy";
    const items = itemsText(
        checked.goers.map(({ entry }) => entry),
        say
    );
    const folder = destinationText(checked, home);
    const bound = say.t(`fileTransfer.outside.${level}.bound`, { name: displayName(scope?.name ?? "") });
    return {
        title: say.t(`fileTransfer.outside.${level}.${verb}Title`),
        body: say.t(`fileTransfer.outside.${verb}Body`, { items, folder, bound }),
        note: say.t("fileTransfer.outside.note"),
        stay: say.t("fileConfine.stay"),
        go: say.t(`fileTransfer.outside.${level}.${verb}`),
    };
}

export type ClashQuestion = {
    title: string;
    body: string;
    // What the answer will do beyond what its button says: each sentence is true of this operation.
    notes: string[];
    canReplace: boolean;
};

export function clashQuestion(checked: CheckedTransfer, say: Say): ClashQuestion {
    const { plan, clashing } = checked;
    const folder = folderLabel(plan.dest.folder);
    const names = clashing.map(({ check, entry }) => ({ name: check.name || entry.name }));
    const notes: string[] = [];
    const keep = clashing.find(({ check }) => (check.keepname ?? "") !== "");
    if (keep != null) {
        notes.push(say.t("fileTransfer.clash.keepHint", { example: displayName(keep.check.keepname) }));
    }
    const merges = clashing.filter(({ check }) => check.replacemerges === true).length;
    if (merges > 0) {
        notes.push(say.tc("fileTransfer.clash.merges", merges));
    }
    const refusedReplace = clashing.filter(
        ({ check }) => check.clash === true && (check.replacecode ?? "") !== ""
    ).length;
    if (refusedReplace > 0) {
        notes.push(say.tc("fileTransfer.clash.noReplace", refusedReplace));
    }
    if (clashing.some(({ check }) => check.samename === true)) {
        notes.push(say.t("fileTransfer.clash.sameName"));
    }
    return {
        title: say.tc("fileTransfer.clash.title", clashing.length, {
            items: say.tc("fileRemove.items", clashing.length),
            folder,
        }),
        body: say.t(plan.mode === "move" ? "fileTransfer.clash.bodyMove" : "fileTransfer.clash.bodyCopy", {
            names: namesText(names, say),
        }),
        notes,
        canReplace: canReplace(checked),
    };
}

// The line that takes the selection bar's place while a long run goes on.
export function progressText(plan: TransferPlan, index: number, total: number, stopping: boolean, say: Say): string {
    if (stopping) {
        return say.t("fileRemove.progress.stopping");
    }
    return say.t(plan.mode === "move" ? "fileTransfer.progress.move" : "fileTransfer.progress.copy", {
        index: Math.min(index + 1, total),
        total,
        folder: folderLabel(plan.dest.folder),
    });
}

function noteWhy(note: TransferNote, say: Say): RemoveReportRow {
    const key = `fileTransfer.note.${note.kind}`;
    const more = note.count - note.first.length;
    const shown = note.first.map((path) => displayName(lastSegment(path))).join(", ");
    return {
        name: displayName(note.item.name),
        isDir: note.item.isDir,
        why: say.tc(key, note.count),
        detail:
            shown === "" ? undefined : more > 0 ? say.tc("fileRemove.question.andMore", more, { names: shown }) : shown,
    };
}

export function reportText(
    report: TransferReport,
    plan: TransferPlan,
    say: Say,
    home: string = localHome()
): RemoveReportText {
    const move = report.mode === "move";
    const written = report.written.length;
    const failed = report.run.failed.length + report.refused.length;
    const unknown = report.run.unknown.length;
    const noneWent = report.run.total === 0 && written === 0;
    const failedText = say.tc(move ? "fileTransfer.report.notMoved" : "fileTransfer.report.notCopied", failed);
    const nothing = say.t(move ? "fileTransfer.report.nothingMoved" : "fileTransfer.report.nothingCopied");
    const parts: string[] = [];
    if (written > 0) {
        parts.push(say.tc(move ? "fileTransfer.report.moved" : "fileTransfer.report.copied", written));
    }
    if (failed > 0) {
        parts.push(failedText);
    }
    if (unknown > 0) {
        parts.push(say.tc("fileTransfer.report.unknown", unknown));
    }
    let title: string;
    if (report.problem != null) {
        title = nothing;
    } else if (report.run.cancelled) {
        title = say.t("fileTransfer.report.stopped", { done: written, total: report.total });
    } else if (noneWent) {
        title = nothing;
    } else {
        title = parts.length > 0 ? parts.join(", ") : failedText;
    }
    const sentences: string[] = [];
    if (report.problem != null) {
        sentences.push(report.problem.reason);
    }
    if (written > 0 && failed + unknown > 0 && !report.run.cancelled) {
        sentences.push(say.t("fileTransfer.report.othersWent"));
    }
    if (report.skippedByChoice > 0) {
        sentences.push(say.tc("fileTransfer.report.skipped", report.skippedByChoice));
    }
    if (report.run.left.length > 0) {
        sentences.push(say.tc("fileTransfer.report.left", report.run.left.length));
    }
    const failures = [...report.refused, ...report.run.failed].sort(
        (a, b) => plan.entries.indexOf(a.item) - plan.entries.indexOf(b.item)
    );
    const listed: { row: RemoveReportRow; path: string }[] = [
        ...failures.map(({ item, reason, detail }) => ({
            row: { name: displayName(item.name), isDir: item.isDir, why: reason, detail },
            path: item.path,
        })),
        ...report.run.unknown.map(({ item, reason, detail }) => ({
            row: { name: displayName(item.name), isDir: item.isDir, why: reason, detail, unknown: true },
            path: item.path,
        })),
        ...report.notes.map((note) => ({ row: noteWhy(note, say), path: note.item.path })),
    ];
    const lines = listed.map(
        ({ row, path }) =>
            `${pathText(path, plan.source.conn, home)}: ${row.why}${row.detail ? ` (${row.detail})` : ""}`
    );
    if (report.problem?.detail != null) {
        lines.unshift(report.problem.detail);
    }
    return { title, body: sentences.join(" "), rows: listed.map(({ row }) => row), copy: lines.join("\n") };
}

export type ClosedTransferNotice = { title: string; message: string };

// The panel was closed while a run went on, so nobody is there to read its report: the app's own notice says how many went
// through and how many did not. Nothing when everything went through.
export function closedNotice(plan: TransferPlan, report: TransferReport, say: Say): ClosedTransferNotice | null {
    const total = plan.entries.length;
    const done = report.written.length + report.skippedByChoice;
    const rest = total - done;
    if (rest <= 0) {
        return null;
    }
    const move = plan.mode === "move";
    const sentences = [say.t(move ? "fileTransfer.closed.move" : "fileTransfer.closed.copy", { done, total, rest })];
    if (report.run.unknown.length > 0) {
        sentences.push(say.tc("fileTransfer.closed.noAnswer", report.run.unknown.length));
    }
    return {
        title: say.t(move ? "fileTransfer.closed.titleMove" : "fileTransfer.closed.titleCopy"),
        message: sentences.join(" "),
    };
}
