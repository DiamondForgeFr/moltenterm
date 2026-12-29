// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Mark ready for review (#687), on a draft's row in the Reviews list and in its Review tab's header: the button asks
// for a confirmation that says what GitHub does next, then runs gh pr ready through ReviewsModel.markReady.

import { cn, fireAndForget } from "@/util/util";
import { useState } from "react";
import { useEscape } from "../dialog-frame";
import { useT } from "../i18n/i18n";
import { Phrase, useWordPhrase } from "../i18n/phrase";
import { MoltenButton } from "../suite/button";
import { DominoLoader } from "../suite/suite";
import { ReviewsModel } from "./reviews-store";

export type MarkReadyPhase = "idle" | "confirm" | "sending" | "failed";

// The card action's id, which is also what the row's busy says while it sends.
const RowRunId = "mark-ready";

export type MarkReadyState = {
    phase: MarkReadyPhase;
    error: string;
    ask: () => void;
    confirm: () => void;
    cancel: () => void;
};

// onReady: told once the PR left draft, for what the click decides besides (the card settles its agents' stops, #1876).
export function useMarkReady(dir: string, number: number, repo: string, onReady?: () => void): MarkReadyState {
    const word = useWordPhrase();
    const [phase, setPhase] = useState<MarkReadyPhase>("idle");
    const [error, setError] = useState<Phrase>(null);
    const cancel = () => {
        setPhase("idle");
        setError(null);
    };
    useEscape(phase === "confirm" || phase === "failed", cancel);
    return {
        phase,
        error: word(error),
        ask: () => {
            setError(null);
            setPhase("confirm");
        },
        confirm: () => {
            const model = ReviewsModel.getInstance();
            // The row and the window of the pull request share it: sent once, and busy on both while it goes.
            if (phase === "sending" || model.rowBusy(dir, number) === RowRunId) {
                return;
            }
            const held = model.holdRowRun(dir, number, RowRunId);
            setPhase("sending");
            fireAndForget(async () => {
                try {
                    const failed = await model.markReady(dir, number, repo);
                    setError(failed);
                    setPhase(failed != null ? "failed" : "idle");
                    if (failed == null) {
                        onReady?.();
                    }
                } finally {
                    if (held) {
                        model.releaseRowRun(dir, number, RowRunId);
                    }
                }
            });
        },
        cancel,
    };
}

// The row's and the header's own clicks and keys stay theirs (a row's click opens the review).
function stop(e: React.SyntheticEvent) {
    e.stopPropagation();
}

export function MarkReadyButton({ state, className }: { state: MarkReadyState; className?: string }) {
    const t = useT();
    const sending = state.phase === "sending";
    return (
        <MoltenButton
            variant="primary"
            type="button"
            onClick={(e) => {
                e.stopPropagation();
                if (state.phase === "idle" || state.phase === "failed") {
                    state.ask();
                }
            }}
            onKeyDown={stop}
            aria-busy={sending || undefined}
            aria-expanded={state.phase !== "idle"}
            className={cn("flex shrink-0 items-center gap-1.5 px-0 py-0", className)}
            data-tip={t("reviews.ready.buttonTitle")}
            data-testid="reviews-mark-ready"
        >
            {sending ? <DominoLoader /> : <i className="fa fa-solid fa-eye text-11" />}
            {sending ? t("reviews.ready.sending") : t("reviews.ready.button")}
        </MoltenButton>
    );
}

// The confirmation, then the error in plain words; nothing once the PR is ready (the list moves it). notes: what the
// developer should know first, never a block (#1060, #943): "Nathan is still working", "no test report yet".
export function MarkReadyConfirm({
    state,
    className,
    notes,
}: {
    state: MarkReadyState;
    className?: string;
    notes?: string;
}) {
    const t = useT();
    if (state.phase === "idle") {
        return null;
    }
    const failed = state.phase === "failed";
    return (
        <div
            className={cn(
                "flex flex-wrap items-center gap-2 text-12 leading-4",
                failed ? "text-danger" : "text-secondary",
                className
            )}
            role={failed ? "alert" : "status"}
            onClick={stop}
            onKeyDown={stop}
            data-testid="reviews-mark-ready-confirm"
        >
            <span className="min-w-0 flex-1">
                {failed ? state.error : [notes, t("reviews.ready.confirm")].filter((s) => !!s).join(" ")}
            </span>
            {failed ? null : (
                <MoltenButton
                    variant="primary"
                    type="button"
                    onClick={state.confirm}
                    aria-busy={state.phase === "sending" || undefined}
                    className="flex shrink-0 items-center gap-1.5 px-2.5 py-1"
                    data-testid="reviews-mark-ready-yes"
                >
                    {state.phase === "sending" ? <DominoLoader /> : null}
                    {state.phase === "sending" ? t("reviews.ready.sending") : t("reviews.ready.confirmButton")}
                </MoltenButton>
            )}
            <MoltenButton
                variant="secondary"
                type="button"
                onClick={state.cancel}
                className="flex shrink-0 items-center px-2 py-1"
            >
                {failed ? t("reviews.ready.dismiss") : t("common.cancel")}
            </MoltenButton>
        </div>
    );
}
