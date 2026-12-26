// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What the file panel shows of copy, cut, paste and drag (FR-FILE-006 AC-8, AC-9, AC-11, AC-12), as the validated mockup
// draws it: the question about the project's bound and the question about the names that clash, both over the listing; the
// line that takes the selection bar's place while a long run goes on; the report; and the hint of a drag over a folder.
// The state is use-file-transfer.ts; these only draw it and say what was pressed. The safe choice has the focus when a
// question opens (Stay, Keep both) and Escape answers Stay or Cancel.

import { cn } from "@/util/util";
import { ArrowRightLeft, Copy as CopyIcon } from "lucide-react";
import { createContext, useId, useMemo, useRef } from "react";
import { useT } from "../i18n/i18n";
import { MoltenButton } from "../suite/button";
import { PaneOverlay } from "../suite/pane-overlay";
import { PopoverSurface } from "../suite/popover";
import { DominoLoader } from "../suite/suite";
import {
    describedByIds,
    dialogButtons,
    dialogKeyDown,
    FileRemoveReport,
    keepFromListing,
    OverlayLevel,
    useFocusOnOpen,
    useSay,
    writeListToClipboard,
} from "./file-remove-views";
import {
    clashQuestion,
    outsideQuestion,
    progressText,
    reportText,
    type CheckedTransfer,
    type ClashChoice,
    type TransferPlan,
    type TransferReport,
} from "./file-transfer";
import type { TransferState } from "./use-file-transfer";

// What the rows of the listing take from the panel without it being passed through every level: the paths a cut dims, and
// the folder row a drag is over, which is drawn as the one that will take it.
export type TransferRows = {
    cut: ReadonlySet<string>;
    dropPath: string | null;
};

export const NoTransferRows: TransferRows = { cut: new Set<string>(), dropPath: null };

export const TransferRowsContext = createContext<TransferRows>(NoTransferRows);

export type FileTransferOutsideProps = {
    checked: CheckedTransfer;
    onStay: () => void;
    onGo: () => void;
};

export function FileTransferOutside({ checked, onStay, onGo }: FileTransferOutsideProps) {
    const say = useSay();
    const stayRef = useRef<HTMLButtonElement>(null);
    const dialogRef = useRef<HTMLDivElement>(null);
    const titleId = useId();
    const bodyId = useId();
    const noteId = useId();
    useFocusOnOpen(stayRef, checked);
    const question = outsideQuestion(checked, say);
    const onKeyDown = (event: React.KeyboardEvent) =>
        dialogKeyDown(event, dialogButtons(dialogRef.current), document.activeElement, onStay);
    return (
        <PaneOverlay
            tone="dim"
            level={OverlayLevel}
            data-testid="file-transfer-outside"
            onContextMenu={keepFromListing}
        >
            <PopoverSurface
                ref={dialogRef}
                portal={false}
                elevation="dialog"
                role="alertdialog"
                aria-modal="false"
                aria-labelledby={titleId}
                aria-describedby={describedByIds(bodyId, noteId)}
                data-mode={checked.plan.mode}
                className="flex max-w-[420px] flex-col gap-2 p-4 text-12 text-primary"
                onKeyDown={onKeyDown}
            >
                <div id={titleId} className="text-13 font-semibold">
                    {question.title}
                </div>
                <p id={bodyId} className="break-words text-secondary" data-testid="file-transfer-body">
                    {question.body}
                </p>
                <p id={noteId} className="text-secondary" data-testid="file-transfer-note">
                    {question.note}
                </p>
                <div className="mt-2 flex flex-wrap justify-end gap-2">
                    <MoltenButton
                        ref={stayRef}
                        type="button"
                        variant="secondary"
                        data-testid="file-transfer-stay"
                        onClick={onStay}
                    >
                        {question.stay}
                    </MoltenButton>
                    <MoltenButton type="button" variant="primary" data-testid="file-transfer-go" onClick={onGo}>
                        {question.go}
                    </MoltenButton>
                </div>
            </PopoverSurface>
        </PaneOverlay>
    );
}

export type FileTransferClashProps = {
    checked: CheckedTransfer;
    onCancel: () => void;
    onChoose: (choice: ClashChoice) => void;
};

// One question for the whole operation. Keep both destroys nothing, so it has the focus; Replace is the one that can, and
// is not offered when no clashing entry can be replaced.
export function FileTransferClash({ checked, onCancel, onChoose }: FileTransferClashProps) {
    const say = useSay();
    const t = useT();
    const keepRef = useRef<HTMLButtonElement>(null);
    const dialogRef = useRef<HTMLDivElement>(null);
    const titleId = useId();
    const bodyId = useId();
    const notesId = useId();
    useFocusOnOpen(keepRef, checked);
    const question = clashQuestion(checked, say);
    const onKeyDown = (event: React.KeyboardEvent) =>
        dialogKeyDown(event, dialogButtons(dialogRef.current), document.activeElement, onCancel);
    return (
        <PaneOverlay tone="dim" level={OverlayLevel} data-testid="file-transfer-clash" onContextMenu={keepFromListing}>
            <PopoverSurface
                ref={dialogRef}
                portal={false}
                elevation="dialog"
                role="alertdialog"
                aria-modal="false"
                aria-labelledby={titleId}
                aria-describedby={describedByIds(bodyId, question.notes.length > 0 ? notesId : null)}
                data-mode={checked.plan.mode}
                className="flex max-w-[420px] flex-col gap-2 p-4 text-12 text-primary"
                onKeyDown={onKeyDown}
            >
                <div id={titleId} className="text-13 font-semibold">
                    {question.title}
                </div>
                <p id={bodyId} className="break-words text-secondary" data-testid="file-transfer-body">
                    {question.body}
                </p>
                {question.notes.length > 0 ? (
                    <div id={notesId} className="flex flex-col gap-1.5" data-testid="file-transfer-notes">
                        {question.notes.map((note, i) => (
                            <p key={i} className="break-words text-secondary">
                                {note}
                            </p>
                        ))}
                    </div>
                ) : null}
                <div className="mt-2 flex flex-wrap justify-end gap-2">
                    <MoltenButton
                        type="button"
                        variant="secondary"
                        className="mr-auto"
                        data-testid="file-transfer-cancel"
                        onClick={onCancel}
                    >
                        {t("common.cancel")}
                    </MoltenButton>
                    <MoltenButton
                        type="button"
                        variant="secondary"
                        data-testid="file-transfer-skip"
                        onClick={() => onChoose("skip")}
                    >
                        {t("fileTransfer.clash.skip")}
                    </MoltenButton>
                    <MoltenButton
                        ref={keepRef}
                        type="button"
                        variant="secondary"
                        data-testid="file-transfer-keepboth"
                        onClick={() => onChoose("keepboth")}
                    >
                        {t("fileTransfer.clash.keepBoth")}
                    </MoltenButton>
                    {question.canReplace ? (
                        <MoltenButton
                            type="button"
                            variant="destructive"
                            data-testid="file-transfer-replace"
                            onClick={() => onChoose("replace")}
                        >
                            {t("fileTransfer.clash.replace")}
                        </MoltenButton>
                    ) : null}
                </div>
            </PopoverSurface>
        </PaneOverlay>
    );
}

export type FileTransferLineProps = {
    plan: TransferPlan;
    // The entry in progress, from 0, and how many there are.
    index: number;
    total: number;
    stopping: boolean;
    onStop: () => void;
};

// The line that takes the selection bar's place while a run goes on. Its text changes with every entry: assistive
// technology gets one steady name for the line and none of the counting.
export function FileTransferLine({ plan, index, total, stopping, onStop }: FileTransferLineProps) {
    const say = useSay();
    const t = useT();
    const move = plan.mode === "move";
    return (
        <div
            role="status"
            aria-label={t(move ? "fileTransfer.progress.nameMove" : "fileTransfer.progress.nameCopy")}
            data-testid="file-transfer-line"
            className={cn(
                "mt-selbar absolute inset-x-1.5 bottom-1.5 z-20 flex h-[34px] items-center gap-2.5 rounded-4 border border-border",
                "bg-surface-3 pl-2.5 pr-1 text-12 shadow-e2"
            )}
        >
            <DominoLoader />
            <span className="min-w-0 truncate font-medium" aria-hidden="true" data-testid="file-transfer-progress">
                {progressText(plan, index, total, stopping, say)}
            </span>
            <span className="min-w-1 grow" />
            <MoltenButton
                type="button"
                variant="secondary"
                size="sm"
                disabled={stopping}
                data-tip={t(move ? "fileTransfer.stopTip.move" : "fileTransfer.stopTip.copy")}
                data-testid="file-transfer-stop"
                onClick={onStop}
            >
                {t("fileRemove.stop")}
            </MoltenButton>
        </div>
    );
}

export type FileTransferReportProps = {
    plan: TransferPlan;
    report: TransferReport;
    onClose: () => void;
    onCopy?: (text: string) => Promise<boolean> | boolean;
};

// The report is the removal's: a title, a sentence, the entries that did not go with their reasons, Copy the list and OK.
export function FileTransferReportView({
    plan,
    report,
    onClose,
    onCopy = writeListToClipboard,
}: FileTransferReportProps) {
    const say = useSay();
    const text = useMemo(() => reportText(report, plan, say), [report, plan, say.t, say.tc]);
    return <FileRemoveReport text={text} onClose={onClose} onCopy={onCopy} />;
}

export type FileTransferOverlayProps = {
    state: TransferState;
    onStay: () => void;
    onGo: () => void;
    onCancelClash: () => void;
    onChoose: (choice: ClashChoice) => void;
    onClose: () => void;
    onCopy?: (text: string) => Promise<boolean> | boolean;
};

// The question or the report, whichever the state holds: they stand over the listing. The run's line is drawn apart
// (FileTransferLine), because it takes the selection bar's place under the listing.
export function FileTransferOverlay({
    state,
    onStay,
    onGo,
    onCancelClash,
    onChoose,
    onClose,
    onCopy,
}: FileTransferOverlayProps) {
    if (state.phase === "asking" && state.step === "outside") {
        return <FileTransferOutside checked={state.checked} onStay={onStay} onGo={onGo} />;
    }
    if (state.phase === "asking") {
        return <FileTransferClash checked={state.checked} onCancel={onCancelClash} onChoose={onChoose} />;
    }
    if (state.phase === "report") {
        return <FileTransferReportView plan={state.plan} report={state.report} onClose={onClose} onCopy={onCopy} />;
    }
    return null;
}

export type FileTransferHintProps = {
    // The words: what the drop will do, and how to do the other.
    action: string;
    other?: string;
    copy: boolean;
    // The drop cannot happen here: the words say why, and the hint is drawn as a plain remark.
    blocked?: boolean;
};

// The hint of a drag over a folder of the panel, where the selection bar would be: Move n files to archive, hold ⌥ to copy.
export function FileTransferHint({ action, other, copy, blocked }: FileTransferHintProps) {
    const Icon = copy ? CopyIcon : ArrowRightLeft;
    return (
        <div
            role="status"
            data-testid="file-transfer-hint"
            data-blocked={blocked ? "" : undefined}
            className={cn(
                "mt-selbar pointer-events-none absolute inset-x-1.5 bottom-1.5 z-20 flex h-[34px] items-center gap-2 rounded-4 border border-border",
                "bg-surface-3 px-2.5 text-12 shadow-e2"
            )}
        >
            <Icon size={13} className="shrink-0 text-secondary" aria-hidden="true" />
            <span className="min-w-0 truncate font-medium text-primary">{action}</span>
            {other ? (
                <span className="min-w-0 shrink-0 truncate text-secondary" data-testid="file-transfer-hint-other">
                    {"· " + other}
                </span>
            ) : null}
        </div>
    );
}
