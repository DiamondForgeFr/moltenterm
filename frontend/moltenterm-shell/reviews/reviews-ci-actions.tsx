// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// A failed CI on a Reviews row (#797): Rerun failed jobs, from the card's "…" menu (#1060), asks for a confirmation in
// the card, then wavesrv reruns them and a notification tells the outcome. Analyze and resolve is the card's own
// primary action (reviews-card-model.ts). Nothing runs before the developer's click.

import { cn, fireAndForget } from "@/util/util";
import { useState } from "react";
import { useEscape } from "../dialog-frame";
import { useT } from "../i18n/i18n";
import { phrase, Phrase, useWordPhrase } from "../i18n/phrase";
import { MoltenButton } from "../suite/button";
import { DominoLoader } from "../suite/suite";
import { checkNames, checksOf, ReviewPr } from "./reviews-model";
import { ReviewsModel } from "./reviews-store";

export type RerunPhase = "idle" | "confirm" | "sending" | "started" | "failed";

// The card action's id, which is also what the row's busy says while it sends.
const RowRunId = "rerun";

export type RerunState = {
    phase: RerunPhase;
    text: string;
    ask: () => void;
    confirm: () => void;
    cancel: () => void;
};

// rerunnable: a failed check GitHub Actions ran, whose run can be started again.
export function rerunnable(pr: ReviewPr): boolean {
    return checksOf(pr.ci, "failure").some((c) => (c.runid ?? 0) > 0);
}

export function useRerunFailed(dir: string, number: number): RerunState {
    const word = useWordPhrase();
    const [phase, setPhase] = useState<RerunPhase>("idle");
    const [text, setText] = useState<Phrase>(null);
    const cancel = () => {
        setPhase("idle");
        setText(null);
    };
    useEscape(phase === "confirm" || phase === "failed" || phase === "started", cancel);
    return {
        phase,
        text: word(text),
        ask: () => {
            setText(null);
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
                    const { error, checks } = await model.rerunFailed(dir, number);
                    if (error) {
                        setText(error);
                        setPhase("failed");
                        return;
                    }
                    setText(phrase("reviews.ci.rerun.started", { names: checks.join(", ") }));
                    setPhase("started");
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

function stop(e: React.SyntheticEvent) {
    e.stopPropagation();
}

// The confirmation in the row, then what happened: the rerun started (the notification follows) or why it did not.
export function RerunConfirm({ pr, state }: { pr: ReviewPr; state: RerunState }) {
    const t = useT();
    if (state.phase === "idle") {
        return null;
    }
    const failed = state.phase === "failed";
    const asking = state.phase === "confirm" || state.phase === "sending";
    return (
        <div
            className={cn(
                "flex flex-wrap items-center gap-2 text-12 leading-4",
                failed ? "text-danger" : "text-secondary"
            )}
            role={failed ? "alert" : "status"}
            onClick={stop}
            onKeyDown={stop}
            data-testid="reviews-rerun-confirm"
        >
            <span className="min-w-0 flex-1">
                {asking ? t("reviews.ci.rerun.confirm", { names: checkNames(checksOf(pr.ci, "failure")) }) : state.text}
            </span>
            {asking ? (
                <MoltenButton
                    variant="primary"
                    type="button"
                    onClick={state.confirm}
                    aria-busy={state.phase === "sending" || undefined}
                    className="flex shrink-0 items-center gap-1.5 px-2.5 py-1"
                    data-testid="reviews-rerun-yes"
                >
                    {state.phase === "sending" ? <DominoLoader /> : null}
                    {state.phase === "sending" ? t("reviews.ci.rerun.sending") : t("reviews.ci.rerun.confirmButton")}
                </MoltenButton>
            ) : null}
            <MoltenButton
                variant="secondary"
                type="button"
                onClick={state.cancel}
                className="flex shrink-0 items-center px-2 py-1"
                data-testid="reviews-rerun-dismiss"
            >
                {asking ? t("common.cancel") : t("reviews.ready.dismiss")}
            </MoltenButton>
        </div>
    );
}
