// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// MoltenTerm's confirmation dialogs (the worktree close, the Sessions view): a frame over the window, a title and its
// subtitle, the content, then the buttons; Escape answers like the dialog's cancel.

import { cn } from "@/util/util";
import { X } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { captureModalInvoker, containModalFocus, modalOwnsKeys, topModal } from "./modal-focus";
import { ScrimClass } from "./modal-open";
import { MoltenButton } from "./suite/button";
import { GlowRing } from "./suite/suite";

// The overlay rule and its scrim live in modal-open.ts, which the global keys read without loading React.
export { modalIsOpen, ScrimClass } from "./modal-open";

// The suite's dialog frame (#658, #890, #905): 4 px corners, the thin border, the raised surface. Wave's Modal draws the
// same frame through modal.scss and carries the same marker, which the frame test looks for on every dialog.
export const DialogFrameClass = "molten-dialog-frame rounded-4 border border-border bg-surface-3 shadow-e3";
// A dialog that hosts section blocks stands on the blocks' host ground (--df-ground, the body's df-tile-room) from its
// header to its buttons: on the raised surface the blocks would sink into it, or match it in light (#2675).
export const SuiteDialogFrameClass = "molten-dialog-frame rounded-4 border border-border bg-(--df-ground) shadow-e3";

// enabled may be a function, read at the key press, for a state the component does not render from.
export function useEscape(enabled: boolean | (() => boolean), onEscape: () => void, role?: string | string[]) {
    useEffect(() => {
        const onKey = (e: KeyboardEvent) => {
            if (e.key === "Escape" && modalOwnsKeys(role)) {
                const allowed = typeof enabled === "function" ? enabled() : enabled;
                if (!allowed && role == null) {
                    return;
                }
                e.stopPropagation();
                e.preventDefault();
                if (role != null) {
                    e.stopImmediatePropagation();
                }
                if (allowed) {
                    onEscape();
                }
            }
        };
        document.addEventListener("keydown", onKey, true);
        return () => document.removeEventListener("keydown", onKey, true);
    });
}

export function DialogFrame({
    role,
    title,
    subtitle,
    subtitleClass,
    subtitleTooltip,
    belowSubtitle,
    subtitleWraps,
    wide,
    widthClass,
    fill,
    onBackdrop,
    onEscape,
    closeButton,
    suite,
    noGlow,
    children,
    buttons,
}: {
    role: string;
    title: string;
    subtitle?: string;
    // Replaces the subtitle's text style (a path is mono 11).
    subtitleClass?: string;
    // The subtitle's hover text when it says more than the subtitle (a folder's full path under its name).
    subtitleTooltip?: string;
    // A quiet line under the subtitle (the suite signature in the version history).
    belowSubtitle?: React.ReactNode;
    // A sentence rather than a path or a name: it wraps instead of being cut.
    subtitleWraps?: boolean;
    wide?: boolean;
    // Replaces the width that `wide` picks.
    widthClass?: string;
    // The whole window minus the frame's margin (#1047), for a dialog whose content is long to review: the body
    // scrolls and the buttons stay in view whatever the window's size.
    fill?: boolean;
    // Compatibility for existing callers; modal containment is always enabled.
    trapFocus?: boolean;
    // A press outside the dialog, for a dialog whose close loses nothing.
    onBackdrop?: () => void;
    // Undefined keeps Escape blocked while a confirmation is busy.
    onEscape?: () => void;
    // A cross at the header's right, for a dialog the developer may want to leave in one click (Manage contexts, #2534).
    // It answers like the dialog's cancel; the label names it for assistive tech. `disabled` while the dialog cannot be
    // left (a message is being typed), as Escape is.
    closeButton?: { label: string; onClick: () => void; testId?: string; disabled?: boolean };
    // The DiamondForge suite frame (#658): room for its section blocks' chips and corner icons.
    suite?: boolean;
    // Every open dialog carries the suite's turning light (#890). Opt out only for a reason worth writing at the call
    // site, such as a dialog stacked over another lit one.
    noGlow?: boolean;
    children: React.ReactNode;
    buttons: React.ReactNode;
}) {
    const backdropPressed = useRef(false);
    const dialogRef = useRef<HTMLDivElement>(null);
    const [invoker] = useState(captureModalInvoker);
    const escape = useRef(onEscape);
    escape.current = onEscape;
    const heading = (
        <>
            <div className="text-13 leading-5 font-semibold">{title}</div>
            {subtitle ? (
                <div
                    className={cn("mt-0.5 text-muted", !subtitleWraps && "truncate", subtitleClass ?? "text-12")}
                    data-tip={subtitleTooltip ?? (subtitleWraps ? undefined : subtitle)}
                >
                    {subtitle}
                </div>
            ) : null}
        </>
    );
    // A layout effect: a dialog opened from a pane (branch cleaning, #746) sees the pane take its focus back in the
    // same click, before a passive effect would be listening.
    useLayoutEffect(() => {
        const dialog = dialogRef.current;
        const release = containModalFocus(dialog, invoker);
        const onKey = (e: KeyboardEvent) => {
            if (e.key === "Escape" && topModal() === dialog) {
                e.preventDefault();
                e.stopImmediatePropagation();
                escape.current?.();
            }
        };
        document.addEventListener("keydown", onKey, true);
        return () => {
            document.removeEventListener("keydown", onKey, true);
            release();
        };
    }, [invoker]);
    return createPortal(
        <div
            className={cn("fixed inset-0 z-[9600] flex items-center justify-center", ScrimClass)}
            data-role={role}
            onMouseDown={(e) => {
                backdropPressed.current = e.target === e.currentTarget;
            }}
            onMouseUp={(e) => {
                // Both ends on the backdrop: a text selection that starts in the dialog and ends outside closes nothing.
                const outside = backdropPressed.current && e.target === e.currentTarget;
                backdropPressed.current = false;
                if (outside && onBackdrop != null && topModal() === dialogRef.current) {
                    onBackdrop();
                }
            }}
        >
            <div
                ref={dialogRef}
                role="dialog"
                aria-modal="true"
                aria-label={title}
                tabIndex={-1}
                className={cn(
                    "relative flex max-h-[calc(100vh-64px)] max-w-[calc(100vw-32px)] flex-col",
                    suite ? SuiteDialogFrameClass : DialogFrameClass,
                    fill
                        ? "h-[calc(100vh-64px)] w-[calc(100vw-32px)]"
                        : (widthClass ?? (wide ? "w-[600px]" : "w-[500px]"))
                )}
            >
                <div className="shrink-0 border-b border-border px-4 py-3">
                    {closeButton != null ? (
                        <div className="flex items-start justify-between gap-3">
                            <div className="min-w-0">{heading}</div>
                            <MoltenButton
                                variant="icon"
                                type="button"
                                aria-label={closeButton.label}
                                data-tip={closeButton.label}
                                data-testid={closeButton.testId}
                                className="-mt-0.5 -mr-1 rounded-4"
                                disabled={closeButton.disabled}
                                onClick={closeButton.onClick}
                            >
                                <X className="h-4 w-4" aria-hidden />
                            </MoltenButton>
                        </div>
                    ) : (
                        heading
                    )}
                    {belowSubtitle}
                </div>
                {noGlow ? null : <GlowRing on />}
                <div
                    className={cn(
                        "flex min-h-0 flex-col overflow-auto text-12",
                        fill && "flex-1",
                        suite ? "df-tile-room [--df-tile-room:9px] pt-1 pb-6" : "gap-3 px-4 py-3"
                    )}
                >
                    {children}
                </div>
                <div
                    data-dialog-buttons
                    className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-border px-4 py-3"
                >
                    {buttons}
                </div>
            </div>
        </div>,
        document.body
    );
}
