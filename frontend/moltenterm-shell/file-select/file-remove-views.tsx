// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What the file panel shows of Move to trash and Delete permanently (FR-FILE-006 AC-6, AC-7, AC-11), as the validated
// mockup draws it: the question over the listing, the line that takes the selection bar's place while a long run goes
// on, and the report of what did not go through. The state is use-file-remove.ts; these only draw it and say what was
// pressed. Cancel has the focus when the question opens; Escape answers like Cancel.

import { cn } from "@/util/util";
import { Check, Copy, File, Folder, Trash2 } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { useT, useTCount } from "../i18n/i18n";
import { MoltenButton } from "../suite/button";
import { Callout } from "../suite/labels";
import { PaneOverlay } from "../suite/pane-overlay";
import { PopoverSurface } from "../suite/popover";
import { BlockRows, DominoLoader } from "../suite/suite";
import { useCopiedFlash } from "../suite/use-copied-flash";
import { removalQuestion, reportText, type RemovePlan, type RemoveReportText, type Say } from "./file-remove";
import type { RemovalState } from "./use-file-remove";

// The question and the report stand over the listing and its bar (which float at level 20).
export const OverlayLevel = 30;

// BlockRows is made for a block, whose padding it runs flush against; in a dialog card the rows stay inside the card's own
// padding, so the block's padding is none here.
export const FlatRowsStyle = { "--df-block-pad": "0px" } as React.CSSProperties;

// Enter and Space on a focused button press the button, and the listing's own Enter (open) and Space (Quick Look) must
// not take them from it. Tab goes round the dialog's buttons: the bar and the listing under the scrim are not reached.
// A held Enter or Space is one press: its auto-repeat presses nothing.
export function keepDialogKeys(
    e: Pick<React.KeyboardEvent, "key" | "shiftKey" | "stopPropagation" | "preventDefault"> & { repeat?: boolean },
    buttons: HTMLElement[],
    active: Element | null
) {
    if (e.key === "Enter" || e.key === " ") {
        e.stopPropagation();
        if (e.repeat) {
            e.preventDefault();
        }
        return;
    }
    if (e.key !== "Tab" || buttons.length === 0) {
        return;
    }
    const first = buttons[0];
    const last = buttons[buttons.length - 1];
    if (e.shiftKey && active === first) {
        e.preventDefault();
        last.focus();
    } else if (!e.shiftKey && active === last) {
        e.preventDefault();
        first.focus();
    }
}

// A key pressed while the focus is inside a dialog of the panel: Escape answers like the dialog's own first button (Cancel,
// OK) and goes no further, so the window never reads it as its own Escape.
export function dialogKeyDown(
    e: Pick<React.KeyboardEvent, "key" | "shiftKey" | "stopPropagation" | "preventDefault"> & { repeat?: boolean },
    buttons: HTMLElement[],
    active: Element | null,
    onEscape: () => void
) {
    if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        if (!e.repeat) {
            onEscape();
        }
        return;
    }
    keepDialogKeys(e, buttons, active);
}

// The overlays stand inside the listing's container, whose context menu is the listing's: a right click on the question
// is not a click on a row.
export function keepFromListing(e: React.SyntheticEvent) {
    e.preventDefault();
    e.stopPropagation();
}

// The element that had the focus gets it back when the dialog closes, so the panel's keys go on reaching the listing. It is
// given back after the commit that removes the dialog: while the dialog's own cleanup runs, React has not yet taken the
// `inert` off the listing the dialog covered (it removes the dialog first), and an inert element does not take the focus.
export function returnFocus(
    previous: Pick<HTMLElement, "isConnected" | "focus"> & { closest?: (selector: string) => unknown },
    defer: (run: () => void) => void = queueMicrotask
) {
    defer(() => {
        if (previous?.isConnected && previous.closest?.("[inert]") == null) {
            previous.focus?.();
        }
    });
}

// The dialog's safe button has the focus while it is open.
export function useFocusOnOpen(target: React.RefObject<HTMLElement>, subject: unknown) {
    useLayoutEffect(() => {
        const previous = document.activeElement as HTMLElement;
        target.current?.focus();
        return () => returnFocus(previous);
    }, [subject]);
}

export function useSay(): Say {
    const t = useT();
    const tc = useTCount();
    return { t, tc };
}

// The ids of the parts a dialog is described by, in reading order; none of them absent.
export function describedByIds(...ids: (string | null)[]): string {
    return ids.filter((id) => id != null).join(" ");
}

export function dialogButtons(root: HTMLElement | null): HTMLElement[] {
    return root == null ? [] : Array.from(root.querySelectorAll<HTMLElement>("button:not(:disabled)"));
}

export type FileRemoveQuestionProps = {
    plan: RemovePlan;
    onCancel: () => void;
    onConfirm: () => void;
};

export function FileRemoveQuestion({ plan, onCancel, onConfirm }: FileRemoveQuestionProps) {
    const say = useSay();
    const cancelRef = useRef<HTMLButtonElement>(null);
    const dialogRef = useRef<HTMLDivElement>(null);
    const titleId = useId();
    const bodyId = useId();
    const warningId = useId();
    const noteId = useId();
    useFocusOnOpen(cancelRef, plan);
    const question = removalQuestion(plan, say);
    // What the dialog is described by is all of what it tells: the entries, the warning that a deletion cannot be undone
    // and the note that the trash can restore them.
    const describedBy = describedByIds(bodyId, question.callout ? warningId : null, question.note ? noteId : null);
    const onKeyDown = (event: React.KeyboardEvent) =>
        dialogKeyDown(event, dialogButtons(dialogRef.current), document.activeElement, onCancel);
    return (
        <PaneOverlay
            tone="dim"
            level={OverlayLevel}
            data-testid="file-remove-question"
            onContextMenu={keepFromListing}
        >
            <PopoverSurface
                ref={dialogRef}
                portal={false}
                elevation="dialog"
                role="alertdialog"
                aria-modal="false"
                aria-labelledby={titleId}
                aria-describedby={describedBy}
                data-mode={plan.mode}
                className="flex max-w-[420px] flex-col gap-2 p-4 text-12 text-primary"
                onKeyDown={onKeyDown}
            >
                <div id={titleId} className="text-13 font-semibold">
                    {question.title}
                </div>
                <p id={bodyId} className="break-words text-secondary" data-testid="file-remove-body">
                    {question.body}
                </p>
                {question.callout ? (
                    <Callout id={warningId} tone="danger" compact data-testid="file-remove-callout">
                        {question.callout}
                    </Callout>
                ) : null}
                {question.note ? (
                    <p id={noteId} className="text-secondary" data-testid="file-remove-note">
                        {question.note}
                    </p>
                ) : null}
                <div className="mt-2 flex flex-wrap justify-end gap-2">
                    <MoltenButton
                        ref={cancelRef}
                        type="button"
                        variant="secondary"
                        data-testid="file-remove-cancel"
                        onClick={onCancel}
                    >
                        {say.t("common.cancel")}
                    </MoltenButton>
                    <MoltenButton
                        type="button"
                        variant="destructive"
                        className="inline-flex items-center gap-1.5"
                        data-testid="file-remove-confirm"
                        onClick={onConfirm}
                    >
                        {plan.mode === "trash" ? <Trash2 size={13} aria-hidden="true" /> : null}
                        {question.confirm}
                    </MoltenButton>
                </div>
            </PopoverSurface>
        </PaneOverlay>
    );
}

// How long a run goes on before its line shows: a single file is trashed before the line would have been read.
export const LineDelayMs = 300;

export function useAfter(active: boolean, ms: number): boolean {
    const [late, setLate] = useState(false);
    useEffect(() => {
        if (!active) {
            setLate(false);
            return;
        }
        const timer = setTimeout(() => setLate(true), ms);
        return () => clearTimeout(timer);
    }, [active, ms]);
    return active && late;
}

export type FileRemoveLineProps = {
    mode: RemovePlan["mode"];
    // The entry in progress, from 0, and how many there are.
    index: number;
    total: number;
    stopping: boolean;
    onStop: () => void;
};

// The line that takes the selection bar's place while a run goes on. Its text changes with every entry: assistive
// technology gets one steady name for the line and none of the counting.
export function FileRemoveLine({ mode, index, total, stopping, onStop }: FileRemoveLineProps) {
    const t = useT();
    const progress = stopping
        ? t("fileRemove.progress.stopping")
        : t(mode === "trash" ? "fileRemove.progress.trash" : "fileRemove.progress.delete", {
              index: Math.min(index + 1, total),
              total,
          });
    return (
        <div
            role="status"
            aria-label={t(mode === "trash" ? "fileRemove.progress.nameTrash" : "fileRemove.progress.nameDelete")}
            data-testid="file-remove-line"
            className={cn(
                "mt-selbar absolute inset-x-1.5 bottom-1.5 z-20 flex h-[34px] items-center gap-2.5 rounded-4 border border-border",
                "bg-surface-3 pl-2.5 pr-1 text-12 shadow-e2"
            )}
        >
            <DominoLoader />
            <span className="min-w-0 truncate font-medium" aria-hidden="true" data-testid="file-remove-progress">
                {progress}
            </span>
            <span className="min-w-1 grow" />
            <MoltenButton
                type="button"
                variant="secondary"
                size="sm"
                disabled={stopping}
                data-tip={t(mode === "trash" ? "fileRemove.stopTipTrash" : "fileRemove.stopTipDelete")}
                data-testid="file-remove-stop"
                onClick={onStop}
            >
                {t("fileRemove.stop")}
            </MoltenButton>
        </div>
    );
}

export type FileRemoveReportProps = {
    text: RemoveReportText;
    onClose: () => void;
    // Puts the list on the clipboard; true when it did.
    onCopy: (text: string) => Promise<boolean> | boolean;
};

export function FileRemoveReport({ text, onClose, onCopy }: FileRemoveReportProps) {
    const t = useT();
    const closeRef = useRef<HTMLButtonElement>(null);
    const dialogRef = useRef<HTMLDivElement>(null);
    const titleId = useId();
    const bodyId = useId();
    const [copied, flashCopied] = useCopiedFlash();
    useFocusOnOpen(closeRef, text);
    const copy = () => {
        Promise.resolve(onCopy(text.copy)).then((ok) => {
            if (ok) {
                flashCopied();
            }
        });
    };
    const onKeyDown = (event: React.KeyboardEvent) =>
        dialogKeyDown(event, dialogButtons(dialogRef.current), document.activeElement, onClose);
    return (
        <PaneOverlay
            tone="dim"
            level={OverlayLevel}
            data-testid="file-remove-report"
            onContextMenu={keepFromListing}
        >
            <PopoverSurface
                ref={dialogRef}
                portal={false}
                elevation="dialog"
                role="alertdialog"
                aria-modal="false"
                aria-labelledby={titleId}
                aria-describedby={text.body ? bodyId : undefined}
                className="flex max-h-full w-full max-w-[460px] flex-col gap-2 p-4 text-12 text-primary"
                onKeyDown={onKeyDown}
            >
                <div id={titleId} className="text-13 font-semibold">
                    {text.title}
                </div>
                {text.body ? (
                    <p id={bodyId} className="text-secondary">
                        {text.body}
                    </p>
                ) : null}
                {text.rows.length > 0 ? (
                    <BlockRows
                        className="min-h-0 overflow-auto"
                        style={FlatRowsStyle}
                        data-testid="file-remove-rows"
                    >
                        {text.rows.map((row, i) => (
                            <div key={i} className="flex min-w-0 items-center gap-2 py-1.5">
                                {row.isDir ? (
                                    <Folder size={13} className="shrink-0 text-muted" aria-hidden="true" />
                                ) : (
                                    <File size={13} className="shrink-0 text-muted" aria-hidden="true" />
                                )}
                                <span className="min-w-0 truncate text-primary">{row.name}</span>
                                <span
                                    className="ml-auto flex min-w-0 max-w-[55%] shrink-0 flex-col items-end pl-2 text-right text-muted"
                                    data-testid="file-remove-why"
                                >
                                    <span>{row.why}</span>
                                    {row.detail ? (
                                        <span className="break-words text-11" data-testid="file-remove-detail">
                                            {row.detail}
                                        </span>
                                    ) : null}
                                </span>
                            </div>
                        ))}
                    </BlockRows>
                ) : null}
                <div className="mt-2 flex flex-wrap justify-end gap-2">
                    {text.rows.length > 0 ? (
                        <MoltenButton
                            type="button"
                            variant="secondary"
                            className="inline-flex items-center gap-1.5"
                            data-testid="file-remove-copy"
                            onClick={copy}
                        >
                            {copied ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
                            {t(copied ? "fileRemove.report.copied" : "fileRemove.report.copyList")}
                        </MoltenButton>
                    ) : null}
                    <MoltenButton
                        ref={closeRef}
                        type="button"
                        variant="primary"
                        data-testid="file-remove-ok"
                        onClick={onClose}
                    >
                        {t("common.ok")}
                    </MoltenButton>
                </div>
            </PopoverSurface>
        </PaneOverlay>
    );
}

export async function writeListToClipboard(text: string): Promise<boolean> {
    try {
        await navigator.clipboard.writeText(text);
        return true;
    } catch (e) {
        console.error("The list could not be copied:", e instanceof Error ? e.message : String(e));
        return false;
    }
}

export type FileRemoveViewProps = {
    state: RemovalState;
    onCancel: () => void;
    onConfirm: () => void;
    onClose: () => void;
    onCopy?: (text: string) => Promise<boolean> | boolean;
};

// The question or the report, whichever the state holds: they stand over the listing. The run's line is drawn apart
// (FileRemoveLine), because it takes the selection bar's place under the listing.
export function FileRemoveOverlay({
    state,
    onCancel,
    onConfirm,
    onClose,
    onCopy = writeListToClipboard,
}: FileRemoveViewProps) {
    const say = useSay();
    if (state.phase === "asking") {
        return <FileRemoveQuestion plan={state.plan} onCancel={onCancel} onConfirm={onConfirm} />;
    }
    if (state.phase === "report") {
        return <FileRemoveReport text={reportText(state.plan, state.report, say)} onClose={onClose} onCopy={onCopy} />;
    }
    return null;
}
