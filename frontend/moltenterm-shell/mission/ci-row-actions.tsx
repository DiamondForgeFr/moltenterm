// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// A CI/CD row's actions (FR-SHELL-057, DS-SHELL-099): Logs, Rerun and GitHub as 24 px ghost buttons that appear inside
// the row on hover and when the keyboard focuses into it. Their slot keeps its width while hidden, so nothing moves and
// nothing written in the row is covered (NFR-SHELL-029); the fade uses the fast token, 0 under reduced motion. A rerun
// asks first, inside the row (the CI view's confirmation).

import { cn } from "@/util/util";
import { useEffect, useRef } from "react";
import { useT } from "../i18n/i18n";
import { MoltenButton } from "../suite/button";
import { InlineConfirm } from "../suite/inline-confirm";
import { DominoLoader } from "../suite/suite";

export const RowActionsClass =
    "pointer-events-none flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity duration-120 ease-mt group-focus-within:pointer-events-auto group-focus-within:opacity-100 group-hover:pointer-events-auto group-hover:opacity-100";

// The row itself: the group the actions answer to, filled on hover and while focus is inside.
export const ActionRowClass =
    "group relative border-b border-border last:border-b-0 transition-colors duration-120 ease-mt hover:bg-hover focus-within:bg-hover";

export function RowActions({ label, children }: { label: string; children: React.ReactNode }) {
    return (
        <div className={RowActionsClass} role="group" aria-label={label} data-testid="ci-row-actions">
            {children}
        </div>
    );
}

export function RowAction({
    icon,
    label,
    onClick,
    pressed,
    expanded,
    testId,
    buttonRef,
    disabled,
}: {
    icon: string;
    label: string;
    onClick: () => void;
    pressed?: boolean;
    expanded?: boolean;
    testId?: string;
    buttonRef?: React.Ref<HTMLButtonElement>;
    disabled?: boolean;
}) {
    return (
        <MoltenButton
            ref={buttonRef}
            variant="icon"
            type="button"
            disabled={disabled}
            onClick={(e) => {
                e.stopPropagation();
                onClick();
            }}
            aria-label={label}
            aria-pressed={pressed}
            aria-expanded={expanded}
            active={pressed || expanded}
            data-tip={label}
            className="text-icon-14"
            data-testid={testId}
        >
            <i className={cn("fa", icon)} aria-hidden />
        </MoltenButton>
    );
}

// The question a rerun asks, in the row: Escape or Cancel leaves it, and the focus goes back to the Rerun button.
export function RerunConfirm({
    question,
    confirmLabel,
    busy,
    error,
    onConfirm,
    onCancel,
}: {
    question: string;
    confirmLabel: string;
    busy: boolean;
    error: string;
    onConfirm: () => void;
    onCancel: () => void;
}) {
    const t = useT();
    const cancelRef = useRef<HTMLButtonElement>(null);
    useEffect(() => {
        cancelRef.current?.focus();
    }, []);
    return (
        <InlineConfirm
            tone="warning"
            layout="row"
            label={question}
            className="mx-3 mb-2"
            onEscape={busy ? undefined : onCancel}
            data-testid="ci-rerun-confirm"
            actions={
                <>
                    <MoltenButton
                        ref={cancelRef}
                        variant="secondary"
                        type="button"
                        className="h-6 px-2 py-0"
                        onClick={onCancel}
                        disabled={busy}
                    >
                        {t("common.cancel")}
                    </MoltenButton>
                    <MoltenButton
                        variant="secondary"
                        type="button"
                        className="inline-flex h-6 items-center px-2 py-0 font-medium"
                        onClick={onConfirm}
                        disabled={busy}
                        aria-busy={busy}
                        data-testid="ci-rerun-confirm-go"
                    >
                        {busy ? <DominoLoader className="mr-1.5" /> : null}
                        {busy ? t("mc.common.starting") : confirmLabel}
                    </MoltenButton>
                </>
            }
            footer={
                error ? (
                    <span className="basis-full text-12 text-danger" role="alert">
                        {error}
                    </span>
                ) : null
            }
        >
            <span className="text-primary">{question}</span>
        </InlineConfirm>
    );
}
