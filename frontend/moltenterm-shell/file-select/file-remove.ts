// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Move to trash and Delete permanently, the destructive actions of the file panel (FR-FILE-006 AC-6, AC-7, AC-11,
// DS-FILE-013). This file is the rules and the words; the runner is bulk.ts and the panel's state is use-file-remove.ts.
//
//   this computer    the system trash, and only the system trash: an entry the trash refuses is reported as failed and stays
//                    where it is, never deleted by another way. No question for one file; a question at two entries or
//                    more, or as soon as one is a folder.
//   a connection     has no trash. The action is Delete permanently and always asks, for one entry as for many, and says
//                    it cannot be undone.
//
// A link is trashed or removed as a link, never through its target: the trash is handed the link's own path, and the
// backend's delete unlinks a link before it looks at what it points to.
//
// The question is about a plan: the entries as they were when the question opened, frozen. What is trashed after the
// answer is that list, not the selection of that moment. An entry that lies under another folder of the same plan goes
// with that folder: it is not sent a second time (the flat list of a recursive filter shows both), so the question counts
// and names what will really be sent.

import type { TrashResult } from "@/util/moltenterm-file-trash";
import { isLocalConnName } from "@/util/util";
import { formatRemoteUri } from "@/util/waveutil";
import { t as translate, type TFunction } from "../i18n/i18n";
import {
    makeBulkCancel,
    runBulk,
    type BulkCancel,
    type BulkOutcome,
    type BulkProgress,
    type BulkReport,
    type BulkWhy,
} from "./bulk";
import { localHome, pathText } from "./copy-paths";
import type { SelectionEntry } from "./selection";

export type RemoveMode = "trash" | "delete";

export type RemovePlan = {
    readonly mode: RemoveMode;
    // The connection the entries are on, empty or "local" for this computer.
    readonly conn: string;
    readonly entries: readonly SelectionEntry[];
};

export const FirstNames = 3;

// A connection's delete may take a long time (a big folder over a slow link): both hops of the call wait as long as the
// drop copy does, and an answer that still does not come is reported as such, never as "not deleted". The hop from the
// window to the backend waits a little longer than the one from the backend to the connection, so the backend's own
// answer reaches the report first.
export const DeleteTimeoutMs = 60 * 60 * 1000;
export const DeleteWindowTimeoutMs = DeleteTimeoutMs + 60 * 1000;

export function removeModeFor(conn: string): RemoveMode {
    return isLocalConnName(conn) ? "trash" : "delete";
}

// A path as it is compared: one separator, none at the end.
function pathKey(path: string): string {
    return String(path ?? "")
        .replace(/\\/g, "/")
        .replace(/\/+$/, "");
}

function isInsideFolder(path: string, folder: string): boolean {
    return folder !== "" && path.length > folder.length && path.startsWith(folder + "/");
}

// The entries a plan sends: each path once, and none that lies under a folder that is in the plan too (a folder takes
// what it holds with it). Order is kept.
function entriesToSend(entries: readonly SelectionEntry[]): SelectionEntry[] {
    const keyed = entries.map((entry) => ({ entry, key: pathKey(entry.path) }));
    const folders = keyed.filter(({ entry }) => entry.isDir === true).map(({ key }) => key);
    const seen = new Set<string>();
    const sent: SelectionEntry[] = [];
    for (const { entry, key } of keyed) {
        if (seen.has(key) || folders.some((folder) => isInsideFolder(key, folder))) {
            continue;
        }
        seen.add(key);
        sent.push(entry);
    }
    return sent;
}

export function planRemoval(conn: string, entries: readonly SelectionEntry[]): RemovePlan {
    const frozen = entriesToSend(entries).map((entry) => Object.freeze({ ...entry }));
    return Object.freeze({ mode: removeModeFor(conn), conn: conn ?? "", entries: Object.freeze(frozen) });
}

// The trash of this computer can be undone: it asks at two entries or more, or as soon as one is a folder. A connection
// has no trash: it always asks.
export function needsQuestion(plan: Pick<RemovePlan, "mode" | "entries">): boolean {
    return plan.mode === "delete" || plan.entries.length >= 2 || plan.entries.some((entry) => entry.isDir);
}

// A name as the question shows it: a control character or a character that turns the text around would let a crafted
// name read as something else, so each one is shown as the replacement character instead of being acted on by the text.
export function displayName(name: string): string {
    // eslint-disable-next-line no-control-regex
    return String(name ?? "").replace(/[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, "\ufffd");
}

export function entryCounts(entries: readonly SelectionEntry[]): { files: number; folders: number } {
    const folders = entries.filter((entry) => entry.isDir).length;
    return { files: entries.length - folders, folders };
}

export type Say = {
    t: TFunction;
    tc: (key: string, count: number, vars?: Record<string, any>) => string;
};

export type RemoveQuestion = {
    title: string;
    body: string;
    // What the trash allows afterwards (restoring), or what a connection forbids (undoing).
    note?: string;
    callout?: string;
    confirm: string;
};

function whatText(entries: readonly SelectionEntry[], say: Say): string {
    const { files, folders } = entryCounts(entries);
    if (files > 0 && folders > 0) {
        return say.t("fileRemove.question.filesAndFolders", {
            files: say.tc("fileRemove.files", files),
            folders: say.tc("fileRemove.folders", folders),
        });
    }
    return folders > 0 ? say.tc("fileRemove.folders", folders) : say.tc("fileRemove.files", files);
}

function namesText(entries: readonly SelectionEntry[], say: Say): string {
    const shown = entries.slice(0, FirstNames).map((entry) => displayName(entry.name));
    const names = shown.join(", ");
    const more = entries.length - shown.length;
    return more > 0 ? say.tc("fileRemove.question.andMore", more, { names }) : names;
}

export function removalQuestion(plan: Pick<RemovePlan, "mode" | "conn" | "entries">, say: Say): RemoveQuestion {
    const { folders } = entryCounts(plan.entries);
    const count = plan.entries.length;
    const items = folders === 0 ? say.tc("fileRemove.files", count) : say.tc("fileRemove.items", count);
    const body = say.t("fileRemove.question.body", { what: whatText(plan.entries, say), names: namesText(plan.entries, say) });
    if (plan.mode === "trash") {
        return {
            title: say.t("fileRemove.question.titleTrash", { items }),
            body,
            note: say.tc("fileRemove.question.restore", count),
            confirm: say.t("fileRemove.trash"),
        };
    }
    return {
        title: say.t("fileRemove.question.titleDelete", { items }),
        body,
        callout: say.t("fileRemove.question.noTrash", { conn: plan.conn }),
        confirm: say.t("fileRemove.deletePermanently"),
    };
}

// Why the system trash did not take an entry. Every one of these leaves the entry where it was.
export function trashReason(result: TrashResult): string {
    switch (result) {
        case "denied":
            return translate("fileRemove.why.denied");
        case "missing":
            return translate("fileRemove.why.missing");
        case "invalid":
            return translate("fileRemove.why.invalid");
        default:
            return translate("fileRemove.why.refused");
    }
}

function messageOfError(e: unknown): string {
    return (e instanceof Error ? e.message : String((e as { message?: string })?.message ?? e ?? "")).trim();
}

// How a request that got no answer in time ends: the window's own wait ("EC-TIME: timeout waiting for response", also what
// the backend's call to the connection says), a Go deadline, and a socket's. Only the end of the message counts, as a
// clause of its own: the backend wraps every cause after the path ("cannot delete file "/srv/a": <cause>"), and the words
// are also in a path ("timeout-cases"), so a refusal that names such a folder is a refusal, not a silence.
const NoAnswerEnding =
    /(?:^|: )(?:EC-TIME: timeout waiting for response|context deadline exceeded|i\/o timeout|(?:operation|connection) timed out)$/i;

// A request that got no answer in time (the window's or the backend's wait ran out): the entry may still be going.
export function isNoAnswer(e: unknown): boolean {
    return NoAnswerEnding.test(messageOfError(e));
}

// Why a connection's delete failed: the backend's error, in the words of the panel when it is a known one. Any other is
// our own sentence with the backend's last clause under it, as it came, never alone ("cannot delete file "/srv/a": remove
// /srv/a: device or resource busy" is "In use by another app").
export function deleteWhy(e: unknown): BulkWhy {
    const clause = messageOfError(e).split(": ").pop().trim();
    if (/permission denied|operation not permitted|access is denied/i.test(clause)) {
        return { reason: translate("fileRemove.why.denied") };
    }
    if (/no such file|not exist|not found/i.test(clause)) {
        return { reason: translate("fileRemove.why.missing") };
    }
    if (/busy|in use|used by another/i.test(clause)) {
        return { reason: translate("fileRemove.why.busy") };
    }
    if (clause === "") {
        return { reason: translate("fileRemove.why.other") };
    }
    return { reason: translate("fileRemove.why.other"), detail: clause.charAt(0).toUpperCase() + clause.slice(1) };
}

// The backend's delete of one entry of a connection: the entry's own path (so a link is unlinked as itself, never through
// its target), recursive for a folder, which the backend removes with its content and refuses otherwise.
export function connectionDeleteData(entry: SelectionEntry, conn: string): { path: string; recursive: boolean } {
    return { path: formatRemoteUri(entry.path, conn), recursive: entry.isDir === true };
}

export type RemoveServices = {
    // The system trash of this computer, through the application window's own call.
    trash: (path: string) => Promise<TrashResult>;
    // The backend's delete of a connection, for the entry's own path (a link is unlinked, a folder goes with its content).
    deleteOnConnection: (entry: SelectionEntry, conn: string) => Promise<void>;
    refresh: () => void;
    // A run that was going on when the panel was closed ended: the app tells the developer, since no report is shown.
    closedRun?: (plan: RemovePlan, report: BulkReport<SelectionEntry>) => void;
};

// What the services are made of where the panel lives: the window's trash call, the backend's delete call (with the wait
// each hop is given), the listing's refresh and the notice of a run that ended after the panel was closed.
export type RemoveIo = {
    trashItem: (path: string) => Promise<TrashResult>;
    deleteFile: (data: { path: string; recursive: boolean }, opts: { timeout: number }) => Promise<void>;
    refresh: () => void;
    closedRun?: (plan: RemovePlan, report: BulkReport<SelectionEntry>) => void;
};

export function makeRemoveServices(io: RemoveIo): RemoveServices {
    return {
        trash: (path) => io.trashItem(path),
        deleteOnConnection: (entry, conn) =>
            io.deleteFile(connectionDeleteData(entry, conn), { timeout: DeleteWindowTimeoutMs }),
        refresh: () => io.refresh(),
        closedRun: io.closedRun,
    };
}

export type RemoveRun = {
    cancel?: BulkCancel;
    onProgress?: (progress: BulkProgress<SelectionEntry>) => void;
};

async function deleteOne(plan: RemovePlan, services: RemoveServices, entry: SelectionEntry): Promise<BulkOutcome> {
    try {
        await services.deleteOnConnection(entry, plan.conn);
        return { ok: true };
    } catch (e) {
        if (isNoAnswer(e)) {
            return { ok: false, unknown: true, reason: translate("fileRemove.why.noAnswer") };
        }
        throw e;
    }
}

export function runRemoval(
    plan: RemovePlan,
    services: RemoveServices,
    run: RemoveRun = {}
): Promise<BulkReport<SelectionEntry>> {
    return runBulk<SelectionEntry>({
        items: plan.entries,
        cancel: run.cancel ?? makeBulkCancel(),
        onProgress: run.onProgress,
        refresh: services.refresh,
        describeError: plan.mode === "trash" ? () => translate("fileRemove.why.refused") : deleteWhy,
        unknownReason: () => translate("fileRemove.why.noAnswer"),
        run: async (entry) => {
            if (plan.mode === "delete") {
                return deleteOne(plan, services, entry);
            }
            const result = await services.trash(entry.path);
            return result === "trashed" ? { ok: true } : { ok: false, reason: trashReason(result) };
        },
    });
}

export type RemoveReportRow = {
    name: string;
    isDir: boolean;
    // Our own sentence, and under it the system's or the backend's words when we have none that says it better.
    why: string;
    detail?: string;
    // The entry gave no answer in time: it may still go through.
    unknown?: boolean;
};

export type RemoveReportText = {
    title: string;
    body: string;
    rows: RemoveReportRow[];
    // The list a developer can copy: the path of each entry that failed or did not answer, and why.
    copy: string;
};

function rowText(plan: RemovePlan, item: SelectionEntry, why: string, detail: string | undefined, home: string): string {
    return `${pathText(item.path, plan.conn, home)}: ${why}${detail ? ` (${detail})` : ""}`;
}

export function reportText(
    plan: RemovePlan,
    report: BulkReport<SelectionEntry>,
    say: Say,
    home: string = localHome()
): RemoveReportText {
    const trash = plan.mode === "trash";
    const done = report.done.length;
    const failed = report.failed.length;
    const unknown = report.unknown.length;
    const failedText = say.tc(trash ? "fileRemove.report.notTrashed" : "fileRemove.report.notDeleted", failed);
    const parts: string[] = [];
    if (done > 0) {
        parts.push(say.tc(trash ? "fileRemove.report.trashed" : "fileRemove.report.deleted", done));
    }
    if (failed > 0) {
        parts.push(failedText);
    }
    if (unknown > 0) {
        parts.push(say.tc("fileRemove.report.unknown", unknown));
    }
    const title = report.cancelled
        ? say.t("fileRemove.report.stopped", { done, total: report.total })
        : parts.length > 0
          ? parts.join(", ")
          : failedText;
    const sentences: string[] = [];
    if (done > 0 && failed + unknown > 0 && !report.cancelled) {
        sentences.push(say.t("fileRemove.report.othersWent"));
    }
    if (report.left.length > 0) {
        sentences.push(say.tc("fileRemove.report.left", report.left.length));
    }
    const rows: RemoveReportRow[] = [
        ...report.failed.map(({ item, reason, detail }) => ({
            name: displayName(item.name),
            isDir: item.isDir,
            why: reason,
            detail,
        })),
        ...report.unknown.map(({ item, reason, detail }) => ({
            name: displayName(item.name),
            isDir: item.isDir,
            why: reason,
            detail,
            unknown: true,
        })),
    ];
    return {
        title,
        body: sentences.join(" "),
        rows,
        copy: [...report.failed, ...report.unknown]
            .map(({ item, reason, detail }) => rowText(plan, item, reason, detail, home))
            .join("\n"),
    };
}

// The report is shown when something did not go through, did not answer, or when the run was stopped: a run that went
// through in full says nothing more than the listing, which has refreshed.
export function hasNothingToReport(report: BulkReport<SelectionEntry>): boolean {
    return report.failed.length === 0 && report.unknown.length === 0 && report.left.length === 0;
}

export type ClosedNotice = { title: string; message: string };

// The panel was closed while a run went on, so nobody is there to read its report: the app's own notice says how many
// went through and how many did not (the entries left alone, the ones that failed and the ones that did not answer, which
// may still be going). Nothing when everything went through.
export function closedNotice(plan: RemovePlan, report: BulkReport<SelectionEntry>, say: Say): ClosedNotice | null {
    const total = plan.entries.length;
    const done = report.done.length;
    const rest = total - done;
    if (rest <= 0) {
        return null;
    }
    const trash = plan.mode === "trash";
    const sentences = [say.t(trash ? "fileRemove.closed.trash" : "fileRemove.closed.delete", { done, total, rest })];
    if (report.unknown.length > 0) {
        sentences.push(say.tc("fileRemove.closed.noAnswer", report.unknown.length));
    }
    return {
        title: say.t(trash ? "fileRemove.closed.titleTrash" : "fileRemove.closed.titleDelete"),
        message: sentences.join(" "),
    };
}
