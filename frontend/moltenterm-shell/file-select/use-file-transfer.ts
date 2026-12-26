// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The file panel's copy, cut, paste and drag, as the panel holds them (FR-FILE-006 AC-8, AC-9, AC-11, AC-12). The rules and the
// words are file-transfer.ts, the record of what was copied is transfer-clipboard.ts and the runner is bulk.ts; this
// controller keeps where a gesture stands:
//
//   idle      nothing going on
//   checking  the clipboard is read and the engine looks at each entry (it writes nothing)
//   asking    one question over the listing, nothing written yet: outside the project first, then the name clash
//   running   the entries go one after the other; Stop takes effect between two of them
//   report    the run is over and something did not go through, or was told: the list, until OK
//
// Like the removal (use-file-remove.ts) it lives on the panel's model, not on the view of a folder: a run goes on when the
// developer shows another folder, and a question that was asked for the folder left is Cancel. While a question, a run or
// a report holds the panel its keys are the dialog's. The give dialog and the removal hold the panel too, and each of these
// refuses to start while another holds it, in both directions.
//
// A gesture is one `Op` (the same value on each of its calls, a new one for the next gesture) and each call has its own
// token. Nothing is written before the check, the outside answer and the clash answer; Stay, Cancel and Escape write nothing.
// After any answer, a timeout included, the listings are read again: an answer says nothing certain about the disk.

import { globalStore } from "@/app/store/jotaiStore";
import { fireAndForget, isLocalConnName } from "@/util/util";
import { atom, useAtomValue, type Getter, type PrimitiveAtom } from "jotai";
import { I18nModel } from "../i18n/i18n";
import { translate, translateCount } from "../i18n/i18n-core";
import { makeBulkCancel, type BulkCancel, type BulkProgress } from "./bulk";
import {
    blockedBy,
    checkData,
    dropBlockedBy,
    dropSpot,
    hasNothingToReport,
    isRefusedReplace,
    needsClashQuestion,
    needsOutsideQuestion,
    notWritten,
    planTransfer,
    readCheck,
    reportOfProblem,
    reportOfRefusal,
    runTransfer,
    TransferStopGraceMs,
    type CheckedTransfer,
    type ClashChoice,
    type DropSpot,
    type RowHit,
    type TransferDest,
    type TransferMode,
    type TransferPlan,
    type TransferReport,
    type TransferServices,
    type TransferSource,
} from "./file-transfer";
import type { SelectionEntry } from "./selection";
import {
    makeRecordId,
    TransferClipboard,
    type ClipboardFiles,
    type ListingSeen,
    type TransferRecord,
} from "./transfer-clipboard";
import type { ListingFacts } from "./use-file-remove";

export type TransferState =
    | { phase: "idle" }
    | { phase: "checking" }
    | { phase: "asking"; step: "outside" | "clash"; checked: CheckedTransfer; outsideApproved: boolean }
    | { phase: "running"; plan: TransferPlan; index: number; total: number; stopping: boolean }
    | { phase: "report"; plan: TransferPlan; report: TransferReport };

export const IdleTransfer: TransferState = { phase: "idle" };

// The question and the report stand over the listing: while one is open the listing under it, its bar and its line are out
// of reach (inert), and the focus goes back to it once the dialog is gone.
export function coversListing(state: TransferState): boolean {
    return state.phase === "asking" || state.phase === "report";
}

// How long a notice (a paste with nothing to paste, entries that are in the folder already) stays in the panel's header.
export const NoticeMs = 4000;

export type ClipboardIo = {
    copyFiles: (
        paths: string[]
    ) => Promise<{ result: "copied" | "unsupported" | "invalid" | "failed"; marker: string }>;
    readFiles: () => Promise<ClipboardFiles>;
};

export type TransferControllerServices = TransferServices & { clip: ClipboardIo };

// What the panel's model gives its controller: who the panel is, the bound that confines it and how to read its listing again.
export type TransferPanelInfo = {
    panel: string;
    scope: () => { root: string; name: string; level: string } | null;
    refresh: () => void;
};

// What a drag carries: the entries the grabbed row stands for (the selection, or the row alone), where they are and which
// panel to read again once a move has taken them away.
export type TransferDrag = {
    conn: string;
    dir: string;
    entries: readonly SelectionEntry[];
    panel: string;
    refresh: () => void;
};

export type CopyOutcome = "copied" | "platform" | "connection" | "failed";

export type TransferNotice = {
    key: string;
    count?: number;
    tone: "neutral" | "warning" | "danger";
};

const ModifierKeys = ["Shift", "Control", "Alt", "Meta"];

// The class of a pill that keeps its mark alone where its slot has no room for its words (file-select.css).
const FoldingPill = "mt-pill-folds";

export class FileTransfer {
    stateAtom = atom<TransferState>(IdleTransfer) as PrimitiveAtom<TransferState>;
    noticeAtom = atom<TransferNotice>(null) as PrimitiveAtom<TransferNotice>;
    services: TransferControllerServices;
    clipboard: TransferClipboard;
    info: TransferPanelInfo;
    graceMs: number;
    // The view of the folder shown sets them on each render.
    listing: () => ListingFacts = () => ({ conn: "", current: false });
    folder: () => string = () => "";
    // Another action of the panel holds it (a question or a run of Move to trash, the give dialog).
    held: () => boolean = () => false;
    // Counts the gestures: an answer that comes back for another gesture than the current one is dropped.
    session = 0;
    running: BulkCancel = null;
    token: string = null;
    graceTimer: ReturnType<typeof setTimeout> = null;
    noticeTimer: ReturnType<typeof setTimeout> = null;
    // The cut this panel's paste has taken (transfer-clipboard.ts): given back unless its run writes, which keeps what was not moved.
    cutRecord: TransferRecord = null;
    // The run that began last, which a test waits for. It never rejects: a run reports what went wrong by its report.
    settled: Promise<void> = Promise.resolve();
    // The panel was closed: no view will show a report, so a run that ends tells the developer by the app's own notice.
    closed = false;
    shown: string = null;

    constructor(
        services: TransferControllerServices,
        info: TransferPanelInfo,
        clipboard: TransferClipboard = TransferClipboard.getInstance(),
        graceMs: number = TransferStopGraceMs
    ) {
        this.services = services;
        this.info = info;
        this.clipboard = clipboard;
        this.graceMs = graceMs;
    }

    get state(): TransferState {
        return globalStore.get(this.stateAtom);
    }

    get phase(): TransferState["phase"] {
        return this.state.phase;
    }

    // A question, a check or a run holds the panel: its keys are not the listing's.
    get busy(): boolean {
        return this.phase !== "idle";
    }

    commit(next: TransferState) {
        globalStore.set(this.stateAtom, next);
    }

    // Nothing starts while this panel holds a gesture or another action of it does.
    holds(): boolean {
        return this.busy || this.held();
    }

    // ---- what a gesture says when nothing opens

    say(key: string, tone: TransferNotice["tone"] = "neutral", count?: number) {
        clearTimeout(this.noticeTimer);
        globalStore.set(this.noticeAtom, { key, tone, count });
        this.noticeTimer = setTimeout(() => {
            this.noticeTimer = null;
            globalStore.set(this.noticeAtom, null);
        }, NoticeMs);
    }

    // ---- copy and cut

    recordOf(mode: TransferRecord["mode"], entries: readonly SelectionEntry[], conn: string): TransferRecord {
        return {
            id: makeRecordId(),
            mode,
            entries: Object.freeze(entries.map((entry) => Object.freeze({ ...entry }))),
            conn,
            dir: this.folder(),
            panel: this.info.panel,
            refresh: () => this.info.refresh(),
            marker: "",
            onSystem: false,
        };
    }

    async readClipboard(): Promise<ClipboardFiles> {
        try {
            const clip = await this.services.clip.readFiles();
            return { marker: clip?.marker ?? "", files: Array.isArray(clip?.files) ? clip.files : [] };
        } catch (e) {
            console.error("The clipboard's files could not be read:", e instanceof Error ? e.message : String(e));
            return { marker: "", files: [] };
        }
    }

    // The entries go on the system clipboard as files, in one item, and are kept here for a paste inside MoltenTerm. Where the
    // platform cannot carry files, or the entries are on a connection, only the second is done, and the outcome says so.
    // Nothing is replaced when the clipboard refuses a list of this computer's files: the previous copy stays what it was.
    async copy(entries: readonly SelectionEntry[], announce: boolean): Promise<CopyOutcome | null> {
        const facts = this.listing();
        if (!facts.current || entries.length === 0 || this.holds()) {
            return null;
        }
        const record = this.recordOf("copy", entries, facts.conn);
        let outcome: CopyOutcome = "connection";
        if (isLocalConnName(facts.conn)) {
            let answer: { result: string; marker: string } = { result: "failed", marker: "" };
            try {
                answer = await this.services.clip.copyFiles(entries.map((entry) => entry.path));
            } catch (e) {
                console.error(
                    "The files could not be put on the clipboard:",
                    e instanceof Error ? e.message : String(e)
                );
            }
            if (answer.result === "copied") {
                this.clipboard.put({ ...record, marker: answer.marker ?? "", onSystem: true });
                outcome = "copied";
            } else if (answer.result === "unsupported") {
                this.clipboard.put({ ...record, marker: (await this.readClipboard()).marker });
                outcome = "platform";
            } else {
                outcome = "failed";
            }
        } else {
            this.clipboard.put({ ...record, marker: (await this.readClipboard()).marker });
        }
        if (announce) {
            this.announceCopy(outcome, entries.length);
        }
        return outcome;
    }

    announceCopy(outcome: CopyOutcome, count: number) {
        switch (outcome) {
            case "copied":
                this.say("copied", "neutral", count);
                return;
            case "platform":
                this.say("copiedPlatform", "warning");
                return;
            case "connection":
                this.say("copiedConnection", "warning");
                return;
            default:
                this.say("copyFailed", "danger");
        }
    }

    // A cut puts the entries on the system clipboard as a copy does, and the entries are dimmed and wait for a paste in this
    // window, which moves them: another window or application, which does not know this record, pastes a copy of what the
    // clipboard holds, never an older copy. Where the clipboard cannot carry them (a connection, a platform without a file
    // list, a refusal) the cut is the window's only, as it always was. What is pasted is this list, not the selection of that
    // moment.
    async cut(entries: readonly SelectionEntry[]): Promise<boolean> {
        const facts = this.listing();
        if (!facts.current || entries.length === 0 || this.holds()) {
            return false;
        }
        const record = this.recordOf("cut", entries, facts.conn);
        let written: { result: string; marker: string } = { result: "failed", marker: "" };
        if (isLocalConnName(facts.conn)) {
            try {
                written = await this.services.clip.copyFiles(entries.map((entry) => entry.path));
            } catch (e) {
                console.error(
                    "The files could not be put on the clipboard:",
                    e instanceof Error ? e.message : String(e)
                );
            }
        }
        if (written.result === "copied") {
            this.clipboard.put({ ...record, marker: written.marker ?? "", onSystem: true });
            return true;
        }
        this.clipboard.put({ ...record, marker: (await this.readClipboard()).marker });
        return true;
    }

    // Escape's first use: a cut that waits is cancelled when this panel holds it or shows what it holds (the dimmed rows),
    // and left alone from a panel that has nothing to do with it. True when there was one.
    cancelCut(shownPaths: readonly string[] = []): boolean {
        const record = this.clipboard.record;
        if (record?.mode !== "cut") {
            return false;
        }
        const held = new Set(record.entries.map((entry) => entry.path));
        if (record.panel !== this.info.panel && !shownPaths.some((path) => held.has(path))) {
            return false;
        }
        return this.clipboard.cancelCut();
    }

    // ---- the gestures that start a transfer

    private beginSession(): number {
        this.session++;
        this.commit({ phase: "checking" });
        return this.session;
    }

    private stale(session: number): boolean {
        return session !== this.session || this.closed;
    }

    private endSession(session: number) {
        if (session === this.session && this.phase === "checking") {
            this.releaseCut();
            this.commit(IdleTransfer);
        }
    }

    // The paste ended without writing: a cut it had taken waits again, for any panel of the window.
    private releaseCut() {
        const record = this.cutRecord;
        this.cutRecord = null;
        if (record != null) {
            this.clipboard.release(record);
        }
    }

    // Paste into the folder the panel shows. What is pasted is what was copied or cut, not today's selection; files that
    // another application put on the clipboard are copied, never moved, whatever that application meant by them.
    async paste(): Promise<void> {
        const facts = this.listing();
        if (!facts.current || this.holds()) {
            return;
        }
        const session = this.beginSession();
        const clip = await this.readClipboard();
        if (this.stale(session)) {
            return;
        }
        const pasted = this.clipboard.resolve(clip);
        if (pasted.kind === "none") {
            this.endSession(session);
            this.say("nothingToPaste");
            return;
        }
        if (pasted.kind === "taken") {
            this.endSession(session);
            this.say("moving");
            return;
        }
        if (pasted.kind === "record") {
            const { record } = pasted;
            if (!this.clipboard.take(record)) {
                this.endSession(session);
                this.say("moving");
                return;
            }
            this.cutRecord = record.mode === "cut" ? record : null;
            const source: TransferSource = {
                conn: record.conn,
                dir: record.dir,
                entries: record.entries,
                panel: record.panel,
                refresh: record.refresh,
            };
            await this.start(session, record.mode === "cut" ? "move" : "copy", source, this.folder());
            return;
        }
        const entries: SelectionEntry[] = pasted.files.map((path) => ({
            path,
            name: path.split("/").pop(),
            isDir: false,
        }));
        const source: TransferSource = {
            conn: "",
            dir: "",
            entries,
            panel: "",
            refresh: () => {},
            kindsUnknown: true,
        };
        await this.start(session, "copy", source, this.folder());
    }

    // The entries a drag carried were dropped on a folder (the one the panel shows, or one of its rows): a move, a copy when
    // the platform's copy key was held at the drop.
    async drop(drag: TransferDrag, folder: string, copy: boolean): Promise<void> {
        const facts = this.listing();
        if (!facts.current || this.holds() || drag.entries.length === 0) {
            return;
        }
        if (dropBlockedBy(drag.entries, drag.conn, facts.conn, folder) != null) {
            return;
        }
        const session = this.beginSession();
        const source: TransferSource = {
            conn: drag.conn,
            dir: drag.dir,
            entries: drag.entries,
            panel: drag.panel,
            refresh: drag.refresh,
        };
        await this.start(session, copy ? "copy" : "move", source, folder);
    }

    // Whether this panel takes a drop of these entries on this folder (the one it shows, or one of its rows): not while it is
    // held, not on the folder they all sit in, not a folder into itself.
    canDrop(drag: TransferDrag, folder: string): boolean {
        const facts = this.listing();
        return (
            facts.current &&
            !this.holds() &&
            drag.entries.length > 0 &&
            dropBlockedBy(drag.entries, drag.conn, facts.conn, folder) == null
        );
    }

    // Where a drop lands for the row under the pointer (`dropSpot`), against the connection the panel shows.
    dropSpot(drag: TransferDrag, hit: RowHit | null, dirPath: string, flatList: boolean): DropSpot {
        return dropSpot(drag.entries, drag.conn, this.listing().conn, hit, dirPath, flatList);
    }

    // Whether this panel takes the drop at that spot: nothing over a row that is no folder to drop on, then `canDrop`.
    canDropAt(drag: TransferDrag, spot: DropSpot): boolean {
        return spot.over == null && this.canDrop(drag, spot.folder);
    }

    destFor(folder: string): TransferDest {
        const scope = this.info.scope();
        return {
            conn: this.listing().conn,
            folder,
            panel: this.info.panel,
            refresh: () => this.info.refresh(),
            bound: scope?.root ?? "",
            scope: scope == null ? null : { name: scope.name, level: scope.level },
        };
    }

    private async start(session: number, mode: TransferMode, source: TransferSource, folder: string): Promise<void> {
        const dest = this.destFor(folder);
        const blocked = blockedBy(mode, source.entries, source.conn, dest.conn, dest.folder);
        if (blocked != null) {
            this.endSession(session);
            this.say(blocked === "here" ? "here" : "itself");
            return;
        }
        const plan = planTransfer({ mode, source, dest, op: this.services.id?.("op") });
        if (plan.entries.length === 0) {
            this.endSession(session);
            return;
        }
        let rtn: FileTransferCheckRtnData;
        try {
            rtn = await this.services.check(checkData(plan));
        } catch (e) {
            if (!this.stale(session)) {
                this.releaseCut();
                this.commit({ phase: "report", plan, report: reportOfProblem(plan, e) });
            }
            return;
        }
        if (this.stale(session)) {
            return;
        }
        const checked = readCheck(plan, rtn);
        if (checked.goers.length === 0) {
            this.releaseCut();
            this.commit({ phase: "report", plan, report: reportOfRefusal(checked) });
            return;
        }
        if (needsOutsideQuestion(checked)) {
            this.commit({ phase: "asking", step: "outside", checked, outsideApproved: false });
            return;
        }
        if (needsClashQuestion(checked)) {
            this.commit({ phase: "asking", step: "clash", checked, outsideApproved: false });
            return;
        }
        this.settled = this.run(checked, { choice: null, outsideApproved: false });
    }

    // ---- the answers

    // Stay: nothing was written, and nothing will be. A cut is still waiting.
    cancelQuestion() {
        if (this.phase !== "asking") {
            return;
        }
        this.releaseCut();
        this.commit(IdleTransfer);
    }

    // The check or the clipboard is not waited for any more: whatever they answer later is dropped.
    cancelCheck() {
        if (this.phase !== "checking") {
            return;
        }
        this.session++;
        this.releaseCut();
        this.commit(IdleTransfer);
    }

    answerOutside(go: boolean) {
        const state = this.state;
        if (state.phase !== "asking" || state.step !== "outside") {
            return;
        }
        if (!go) {
            this.cancelQuestion();
            return;
        }
        if (needsClashQuestion(state.checked)) {
            this.commit({ ...state, step: "clash", outsideApproved: true });
            return;
        }
        this.settled = this.run(state.checked, { choice: null, outsideApproved: true });
    }

    answerClash(choice: ClashChoice | null) {
        const state = this.state;
        if (state.phase !== "asking" || state.step !== "clash") {
            return;
        }
        if (choice == null) {
            this.cancelQuestion();
            return;
        }
        this.settled = this.run(state.checked, { choice, outsideApproved: state.outsideApproved });
    }

    // ---- the run

    async run(checked: CheckedTransfer, answers: { choice: ClashChoice | null; outsideApproved: boolean }) {
        const plan = checked.plan;
        const record = this.cutRecord;
        this.cutRecord = null;
        const cancel = makeBulkCancel();
        this.running = cancel;
        const total = checked.goers.filter((goer) => !isRefusedReplace(answers.choice, goer)).length;
        this.commit({ phase: "running", plan, index: 0, total, stopping: false });
        const onProgress = ({ index, total }: BulkProgress<SelectionEntry>) => {
            const current = this.state;
            if (current.phase === "running") {
                this.commit({ ...current, index, total });
            }
        };
        let report: TransferReport = null;
        try {
            report = await runTransfer(checked, answers, this.services, {
                cancel,
                onProgress,
                onCall: (token) => {
                    this.token = token;
                },
                refresh: (panels) => {
                    for (const { refresh } of panels) {
                        try {
                            refresh();
                        } catch (e) {
                            console.error(
                                "A listing did not refresh after a transfer:",
                                e instanceof Error ? e.message : String(e)
                            );
                        }
                    }
                },
            });
        } catch (e) {
            console.error("A transfer ended unexpectedly:", e instanceof Error ? e.message : String(e));
        } finally {
            this.running = null;
            this.token = null;
            this.clearGrace();
        }
        if (record != null) {
            this.clipboard.settle(record, report == null ? plan.entries : notWritten(plan, report));
        }
        if (this.closed) {
            this.commit(IdleTransfer);
            if (report != null) {
                this.services.closedRun?.(plan, report);
            }
            return;
        }
        if (report == null || hasNothingToReport(report)) {
            this.commit(IdleTransfer);
            return;
        }
        this.commit({ phase: "report", plan, report });
    }

    clearGrace() {
        clearTimeout(this.graceTimer);
        this.graceTimer = null;
    }

    // After this long without an answer the entry in progress is given up on, which ends the run. One timer at most.
    armGrace(cancel: BulkCancel) {
        if (this.graceTimer != null || cancel == null) {
            return;
        }
        this.graceTimer = setTimeout(() => {
            this.graceTimer = null;
            cancel.abandon();
        }, this.graceMs);
    }

    // Stop: the entry in progress is cancelled and waited for a little, the ones after it are not touched. An entry that does
    // not answer by then is given up on: it is reported as unknown, and whatever it answers later changes nothing.
    stop() {
        const current = this.state;
        if (current.phase !== "running" || current.stopping) {
            return;
        }
        const cancel = this.running;
        cancel?.cancel();
        this.commit({ ...current, stopping: true });
        const token = this.token;
        if (token != null) {
            fireAndForget(() =>
                this.services.cancel(token).catch((e) => {
                    console.error("A transfer could not be stopped:", e instanceof Error ? e.message : String(e));
                })
            );
        }
        this.armGrace(cancel);
    }

    dismissReport() {
        if (this.phase === "report") {
            this.commit(IdleTransfer);
        }
    }

    // The view of the folder that was shown is gone: a question that was asked, or a check that was waited for, named that
    // folder. A run and a report stay.
    viewGone() {
        this.cancelQuestion();
        this.cancelCheck();
    }

    // The view says which connection and folder the panel shows: what was asked for the one before is Cancel, the connection
    // included (the same path on another connection keeps the same view, so nothing else would end it).
    shownFolder(key: string) {
        if (key === this.shown) {
            return;
        }
        this.shown = key;
        this.viewGone();
    }

    // The folder the panel shows holds what it holds: the entries of a cut that are not there any more do not wait.
    seen(listing: ListingSeen) {
        this.clipboard.prune(listing);
    }

    // The panel is gone: nobody can answer or watch. A question is Cancel, a run stops between two entries and its end is told
    // by the app's own notice since no report will be read.
    endAll() {
        this.closed = true;
        this.running?.cancel();
        this.armGrace(this.running);
        this.cancelQuestion();
        this.cancelCheck();
        clearTimeout(this.noticeTimer);
    }

    // True when the key was the dialog's: the listing must not see it. A null answer leaves the key to the listing. Escape
    // answers Cancel, Stay, Stop or OK; Tab and the modifiers move on as they do; every other key is held, and so is every
    // auto-repeat, Escape's included: one press answers once.
    keyWhileBusy(e: { key: string; repeat?: boolean }): boolean | null {
        const phase = this.phase;
        if (phase === "idle") {
            return null;
        }
        if (e.key === "Tab" || ModifierKeys.includes(e.key)) {
            return false;
        }
        if (e.repeat || e.key !== "Escape") {
            return true;
        }
        if (phase === "checking") {
            this.cancelCheck();
        } else if (phase === "asking") {
            this.cancelQuestion();
        } else if (phase === "running") {
            this.stop();
        } else {
            this.dismissReport();
        }
        return true;
    }

    // ---- the header's pills: what waits to be moved, and what a gesture said

    pills(get: Getter): HeaderElem[] {
        const locale = get(I18nModel.getInstance().localeAtom);
        const pills: HeaderElem[] = [];
        const record = get(this.clipboard.recordAtom);
        if (record?.mode === "cut" && record.panel === this.info.panel) {
            const text = translateCount(locale, "fileTransfer.pill.toMove", record.entries.length);
            pills.push({
                elemtype: "pill",
                text,
                title: `${text}. ${translate(locale, "fileTransfer.pill.toMoveTip")}`,
                className: FoldingPill,
                tone: "neutral",
                icon: "scissors",
            });
        }
        const notice = get(this.noticeAtom);
        if (notice != null) {
            const key = `fileTransfer.notice.${notice.key}`;
            const text = notice.count != null ? translateCount(locale, key, notice.count) : translate(locale, key);
            pills.push({
                elemtype: "pill",
                text,
                title: text,
                className: FoldingPill,
                tone: notice.tone,
                icon:
                    notice.tone === "danger"
                        ? "triangle-exclamation"
                        : notice.tone === "warning"
                          ? "circle-info"
                          : "check",
            });
        }
        return pills;
    }
}

// The controller of a panel's model: it ends a run when the model is disposed (the panel is closed), which no view's unmounting
// can say, since the view is also made again for each folder. The model's own file holds one line for it.
export function attachFileTransfer(
    model: { dispose: () => void },
    services: TransferControllerServices,
    info: TransferPanelInfo,
    clipboard?: TransferClipboard
): FileTransfer {
    const transfer = new FileTransfer(services, info, clipboard);
    const dispose = model.dispose.bind(model);
    model.dispose = () => {
        transfer.endAll();
        dispose();
    };
    return transfer;
}

export function useTransferState(transfer: FileTransfer): TransferState {
    return useAtomValue(transfer.stateAtom);
}
