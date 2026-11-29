// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The suite's inline confirm (#2646): a question asked in place, where the action was, instead of a dialog. The card
// holds the question and its answers; the answers are the caller's buttons (the suite has none of its own), the
// question's words come from the caller. Escape answers "no" when the caller gives onEscape, and stays inside the card:
// the surface the card sits in never sees it.

import type { HTMLAttributes, KeyboardEvent, ReactNode } from "react";
import { joinClasses } from "./suite";
import "./suite-surfaces.css";

// neutral: a plain question. warning: what is asked changes something. danger: what is asked destroys something.
export type InlineConfirmTone = "neutral" | "warning" | "danger";

// row: the answers follow the question on its line. stack: they sit under it.
export type InlineConfirmLayout = "row" | "stack";

export type InlineConfirmProps = Omit<HTMLAttributes<HTMLDivElement>, "title"> & {
    // The question, for assistive tech: the card is an alert dialog named by it.
    label: string;
    tone?: InlineConfirmTone;
    layout?: InlineConfirmLayout;
    // A mark at the left of the question and its answers.
    lead?: ReactNode;
    // The answers.
    actions?: ReactNode;
    // Which side the answers of a stack sit on.
    actionsAlign?: "end" | "start";
    // What follows the answers on a line of its own (an error).
    footer?: ReactNode;
    // Escape answers no. Absent, the card leaves the key alone (a card that is busy cannot be left).
    onEscape?: () => void;
    children?: ReactNode;
};

export function InlineConfirm({
    label,
    tone = "neutral",
    layout = "stack",
    lead,
    actions,
    actionsAlign = "end",
    footer,
    onEscape,
    className,
    onKeyDown,
    children,
    ...rest
}: InlineConfirmProps) {
    const keyDown = (e: KeyboardEvent<HTMLDivElement>) => {
        onKeyDown?.(e);
        if (e.key !== "Escape" || onEscape == null) {
            return;
        }
        e.preventDefault();
        e.stopPropagation();
        onEscape();
    };
    const answers =
        actions == null ? null : (
            <div className="df-confirm-actions" data-align={actionsAlign}>
                {actions}
            </div>
        );
    return (
        <div
            role="alertdialog"
            aria-label={label}
            {...rest}
            className={joinClasses("df-confirm", className)}
            data-tone={tone}
            data-layout={layout}
            data-lead={lead == null ? undefined : ""}
            onKeyDown={keyDown}
        >
            {lead != null ? (
                <>
                    {lead}
                    <div className="df-confirm-main">
                        {children}
                        {answers}
                    </div>
                </>
            ) : layout === "row" ? (
                <>
                    <span className="df-confirm-body">{children}</span>
                    {answers}
                </>
            ) : (
                <>
                    {children}
                    {answers}
                </>
            )}
            {footer}
        </div>
    );
}
