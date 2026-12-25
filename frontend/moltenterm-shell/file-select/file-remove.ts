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
// answer is that list, not the selection of that moment.

import type { TrashResult } from "@/util/moltenterm-file-trash";
import { isLocalConnName } from "@/util/util";
import { formatRemoteUri } from "@/util/waveutil";
import { t as translate, type TFunction } from "../i18n/i18n";
import { makeBulkCancel, runBulk, type BulkCancel, type BulkProgress, type BulkReport } from "./bulk";
import { pathText } from "./copy-paths";
import type { SelectionEntry } from "./selection";

export type RemoveMode = "trash" | "delete";

export type RemovePlan = {
    readonly mode: RemoveMode;
    // The connection the entries are on, empty or "local" for this computer.
    readonly conn: string;
    readonly entries: readonly SelectionEntry[];
};

export const FirstNames = 3;

export function removeModeFor(conn: string): RemoveMode {
    return isLocalConnName(conn) ? "trash" : "delete";
}

export function planRemoval(conn: string, entries: readonly SelectionEntry[]): RemovePlan {
    const frozen = entries.map((entry) => Object.freeze({ ...entry }));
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

// Why a connection's delete failed: the backend's error, in the words of the panel when it is a known one, else its last
// clause as it is ("cannot delete file "/srv/a": remove /srv/a: permission denied" is "Permission denied").
export function deleteReason(e: unknown): string {
    const message = (e instanceof Error ? e.message : String((e as { message?: string })?.message ?? e ?? "")).trim();
    const clause = message.split(": ").pop().trim();
    if (/permission denied|operation not permitted|access is denied/i.test(clause)) {
        return translate("fileRemove.why.denied");
    }
    if (/no such file|not exist|not found/i.test(clause)) {
        return translate("fileRemove.why.missing");
    }
    if (/busy|in use|used by another/i.test(clause)) {
        return translate("fileRemove.why.busy");
    }
    if (clause === "") {
        return translate("fileRemove.why.other");
    }
    return clause.charAt(0).toUpperCase() + clause.slice(1);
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
};

export type RemoveRun = {
    cancel?: BulkCancel;
    onProgress?: (progress: BulkProgress<SelectionEntry>) => void;
};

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
        describeError: plan.mode === "trash" ? () => translate("fileRemove.why.refused") : deleteReason,
        run: async (entry) => {
            if (plan.mode === "delete") {
                await services.deleteOnConnection(entry, plan.conn);
                return { ok: true };
            }
            const result = await services.trash(entry.path);
            return result === "trashed" ? { ok: true } : { ok: false, reason: trashReason(result) };
        },
    });
}

export type RemoveReportText = {
    title: string;
    body: string;
    rows: { name: string; isDir: boolean; why: string }[];
    // The list a developer can copy: the path of each entry that failed and why.
    copy: string;
};

export function reportText(plan: RemovePlan, report: BulkReport<SelectionEntry>, say: Say): RemoveReportText {
    const trash = plan.mode === "trash";
    const done = report.done.length;
    const failed = report.failed.length;
    const doneText = say.tc(trash ? "fileRemove.report.trashed" : "fileRemove.report.deleted", done);
    const failedText = say.tc(trash ? "fileRemove.report.notTrashed" : "fileRemove.report.notDeleted", failed);
    let title = failedText;
    if (report.cancelled) {
        title = say.t("fileRemove.report.stopped", { done, total: report.total });
    } else if (done > 0 && failed > 0) {
        title = `${doneText}, ${failedText}`;
    }
    const sentences: string[] = [];
    if (done > 0 && failed > 0 && !report.cancelled) {
        sentences.push(say.t("fileRemove.report.othersWent"));
    }
    if (report.left.length > 0) {
        sentences.push(say.tc("fileRemove.report.left", report.left.length));
    }
    return {
        title,
        body: sentences.join(" "),
        rows: report.failed.map(({ item, reason }) => ({ name: displayName(item.name), isDir: item.isDir, why: reason })),
        copy: report.failed.map(({ item, reason }) => `${pathText(item.path, plan.conn)}: ${reason}`).join("\n"),
    };
}

// The report is shown when something did not go through, or when the run was stopped: a run that went through in full
// says nothing more than the listing, which has refreshed.
export function hasNothingToReport(report: BulkReport<SelectionEntry>): boolean {
    return report.failed.length === 0 && report.left.length === 0;
}
