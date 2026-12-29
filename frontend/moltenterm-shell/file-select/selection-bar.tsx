// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The selection bar of the file panel (FR-FILE-006 AC-5, DS-FILE-013): the count, the actions of SelectionActions and
// Clear, over the bottom of the listing. It floats, so no row under the pointer moves when it appears (the listing
// reserves the room under its last row, file-select.css). It shows from two entries on: one entry is today's panel.
// Narrow, the actions fold to icons that keep their tip and their accessible name.

import { cn } from "@/util/util";
import { Check, TriangleAlert, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { t as translate, useT, useTCount } from "../i18n/i18n";
import { MoltenButton } from "../suite/button";
import { CountBadge } from "../suite/labels";
import type { ActionDone, SelectionActionContext, SelectionActionDecl } from "./selection-actions";

export const FeedbackMs = 1200;

// The bar's own width below which the labels no longer fit: the count and Clear, then room for each action's icon and
// word in the longest language, and a note's room when one is shown. With the four actions of the validated mockup these
// are its 560 px, and 760 px with a note.
const CompactBase = 140;
const CompactPerAction = 105;
const CompactNote = 200;

export function selectionBarCompact(width: number, actionCount: number, hasNote: boolean): boolean {
    if (!(width > 0)) {
        return false;
    }
    return width < CompactBase + CompactPerAction * actionCount + (hasNote ? CompactNote : 0);
}

export type SelectionBarProps = {
    count: number;
    actions: SelectionActionDecl[];
    // Read when an action is run, so it sees the selection as it is then.
    context: () => SelectionActionContext;
    // A word on what happened to the selection (the entries a filter hid), shown beside the count.
    note?: string;
    onClear: () => void;
    // Forces the folded or the full form; measured from the bar's own width when absent (the preview and the tests set it).
    compact?: boolean;
    // A question or a report of the panel stands over the bar: it is out of reach for the keyboard, the pointer and
    // assistive technology until the dialog is gone.
    inert?: boolean;
};

type Feedback = { id: string; ok: boolean; label?: string };

// What the bar shows once an action answered: nothing for an action with no word to say, else its word.
export function feedbackOf(
    action: Pick<SelectionActionDecl, "id" | "doneKey">,
    result: boolean | void | ActionDone
): Feedback {
    const label = typeof result === "object" && result != null ? result.done : undefined;
    const ok = result !== false;
    if (ok && label == null && action.doneKey == null) {
        return null;
    }
    return { id: action.id, ok, label };
}

// The word that takes the action's place: the one the action gave, else its doneKey's, else the failure's.
export function feedbackLabel(action: Pick<SelectionActionDecl, "doneKey">, done: Feedback): string {
    return done.ok ? (done.label ?? translate(action.doneKey)) : translate("fileSelect.failed");
}

function useBarWidth(ref: React.RefObject<HTMLDivElement>): number {
    const [width, setWidth] = useState(0);
    useEffect(() => {
        const el = ref.current;
        if (el == null || typeof ResizeObserver === "undefined") {
            return;
        }
        const observer = new ResizeObserver((entries) => setWidth(entries[0]?.contentRect.width ?? 0));
        observer.observe(el);
        return () => observer.disconnect();
    }, []);
    return width;
}

// Enter and Space on a focused button press the button: the listing's own Enter (open) and Space (Quick Look) must not
// take them from it.
export function keepButtonKeys(e: Pick<React.KeyboardEvent, "key" | "stopPropagation">) {
    if (e.key === "Enter" || e.key === " ") {
        e.stopPropagation();
    }
}

export function SelectionBar({ count, actions, context, note, onClear, compact: forced, inert }: SelectionBarProps) {
    const t = useT();
    const tc = useTCount();
    const barRef = useRef<HTMLDivElement>(null);
    const width = useBarWidth(barRef);
    const [feedback, setFeedback] = useState<Feedback>(null);
    const timer = useRef<ReturnType<typeof setTimeout>>(null);
    const compact = forced ?? selectionBarCompact(width, actions.length, !!note);

    useEffect(() => () => clearTimeout(timer.current), []);

    const show = (next: Feedback) => {
        clearTimeout(timer.current);
        setFeedback(next);
        timer.current = setTimeout(() => setFeedback(null), FeedbackMs);
    };

    const run = (action: SelectionActionDecl) => {
        const settle = (result: boolean | void | ActionDone) => {
            const next = feedbackOf(action, result);
            if (next != null) {
                show(next);
            }
        };
        try {
            Promise.resolve(action.run(context())).then(settle, () => settle(false));
        } catch {
            settle(false);
        }
    };
    const spoken = actions
        .map((action) => (feedback?.id === action.id ? feedbackLabel(action, feedback) : null))
        .find((text) => text != null);

    return (
        <div
            ref={barRef}
            role="toolbar"
            aria-label={t("fileSelect.bar")}
            data-testid="file-select-bar"
            data-compact={compact ? "" : undefined}
            inert={inert}
            className={cn(
                "mt-selbar absolute inset-x-1.5 bottom-1.5 z-20 flex h-[34px] items-center gap-0.5 rounded-4 border border-border",
                "bg-surface-3 pl-2.5 pr-1 text-12 shadow-e2"
            )}
            onKeyDown={keepButtonKeys}
        >
            <span
                className="flex shrink-0 items-center gap-1.5 whitespace-nowrap font-medium"
                data-testid="file-select-count"
            >
                <CountBadge state="draft" inline>
                    {count}
                </CountBadge>
                {tc("fileSelect.selected", count)}
            </span>
            {note ? (
                <span className="ml-2 min-w-0 truncate text-11 text-muted" data-testid="file-select-note">
                    {note}
                </span>
            ) : null}
            <span className="min-w-1 grow" />
            {actions.map((action) => {
                const Icon = action.icon;
                const label = t(action.labelKey);
                const tip = action.tipKey ? t(action.tipKey, action.tipVars?.()) : null;
                const done = feedback?.id === action.id ? feedback : null;
                const doneLabel = done == null ? null : feedbackLabel(action, done);
                const shownLabel = doneLabel ?? label;
                const shownIcon =
                    done == null ? (
                        <Icon size={13} aria-hidden="true" />
                    ) : done.ok ? (
                        <Check size={13} aria-hidden="true" />
                    ) : (
                        <TriangleAlert size={13} aria-hidden="true" />
                    );
                if (compact) {
                    return (
                        <MoltenButton
                            key={action.id}
                            type="button"
                            variant="icon"
                            size="md"
                            aria-label={label}
                            data-tip={shownLabel}
                            data-testid={`file-select-action-${action.id}`}
                            onClick={() => run(action)}
                        >
                            {shownIcon}
                        </MoltenButton>
                    );
                }
                return (
                    <MoltenButton
                        key={action.id}
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="inline-flex items-center gap-1.5 whitespace-nowrap"
                        aria-label={label}
                        data-tip={tip ?? undefined}
                        data-testid={`file-select-action-${action.id}`}
                        onClick={() => run(action)}
                    >
                        {shownIcon}
                        {shownLabel}
                    </MoltenButton>
                );
            })}
            <span className="sr-only" role="status">
                {spoken}
            </span>
            <span className="mx-1 h-4 w-px shrink-0 bg-border" aria-hidden="true" />
            <MoltenButton
                type="button"
                variant="icon"
                size="md"
                aria-label={t("fileSelect.clear")}
                data-tip={t("fileSelect.clearTip")}
                data-testid="file-select-clear"
                onClick={onClear}
            >
                <X size={15} aria-hidden="true" />
            </MoltenButton>
        </div>
    );
}
