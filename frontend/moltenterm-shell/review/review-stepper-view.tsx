// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The pieces the Validate window's steps share (#672, FR-REV-038): a row with its state, the Start an agent button of a PR
// the merge put in conflict, and the buttons of a worktree the cleanup kept. A kept worktree shows what removing it would
// lose and the panels still working in it, one destructive button that names what it does, Show the panel and Show in
// folder.

import { getApi, openLink } from "@/store/global";
import { cn, fireAndForget } from "@/util/util";
import { Check, FolderOpen, Minus, TriangleAlert, X } from "lucide-react";
import { useState } from "react";
import { useT } from "../i18n/i18n";
import { useWordPhrase } from "../i18n/phrase";
import type { RebaseOutcome } from "../reviews/reviews-model";
import { MoltenButton } from "../suite/button";
import { Callout } from "../suite/labels";
import { DominoLoader } from "../suite/suite";
import { ReviewCleanupPr, ReviewCleanupStepResult } from "./review-cleanup";
import { showPanel } from "./review-panels";
import { pressProps } from "./review-press";
import { keptButtonLabel, panelName, StepRow, StepState } from "./review-stepper";

export const RowTones: Record<StepState, string> = {
    todo: "text-muted",
    running: "text-accent",
    done: "text-success",
    skipped: "text-muted",
    needs: "text-warning",
    failed: "text-danger",
};

export function StateIcon({ state, small }: { state: StepState; small?: boolean }) {
    const size = small ? "h-3 w-3" : "h-3.5 w-3.5";
    switch (state) {
        case "done":
            return <Check className={size} aria-hidden />;
        case "failed":
            return <X className={size} aria-hidden />;
        case "running":
            return <DominoLoader className={small ? "mt-dominos-icon" : "mt-dominos-node"} />;
        case "needs":
            return <TriangleAlert className={size} aria-hidden />;
        case "skipped":
            return <Minus className={size} aria-hidden />;
    }
    return <span className="h-1.5 w-1.5 rounded-full bg-current" />;
}

export function ErrorText({ error }: { error: string }) {
    if (!error) {
        return null;
    }
    return (
        <Callout tone="danger" compact flat className="mt-1">
            <pre className="max-h-24 overflow-auto font-mono whitespace-pre-wrap break-words">{error}</pre>
        </Callout>
    );
}

// StartAgentFn starts an agent on a PR the merge put in conflict, through Ask for a rebase's flow (#683, #691).
export type StartAgentFn = (pr: ReviewCleanupPr) => Promise<RebaseOutcome>;

function StartAgentButton({ pr, onStart }: { pr: ReviewCleanupPr; onStart: StartAgentFn }) {
    const t = useT();
    const word = useWordPhrase();
    const [starting, setStarting] = useState(false);
    const [outcome, setOutcome] = useState<RebaseOutcome>(null);
    const start = () => {
        setStarting(true);
        fireAndForget(async () => {
            try {
                setOutcome(await onStart(pr));
            } finally {
                setStarting(false);
            }
        });
    };
    return (
        <div className="mt-1 flex flex-col gap-1">
            {outcome?.kind !== "asked" ? (
                <div>
                    <MoltenButton
                        variant="primary"
                        type="button"
                        className="rounded-4 px-2 py-1"
                        disabled={starting}
                        onClick={start}
                        data-testid="validate-others-start"
                    >
                        {starting ? <DominoLoader className="mr-1.5" /> : null}
                        {starting ? t("review.validate.others.starting") : t("review.validate.others.start")}
                    </MoltenButton>
                </div>
            ) : null}
            {outcome ? (
                <div
                    className={cn("break-words", outcome.kind === "failed" ? "text-danger" : "text-secondary")}
                    data-testid="validate-others-start-outcome"
                >
                    {word(outcome.text)}
                </div>
            ) : null}
        </div>
    );
}

export function Row({ row, onStartAgent }: { row: StepRow; onStartAgent?: StartAgentFn }) {
    const t = useT();
    return (
        <div className="flex items-start gap-2" data-row={row.id} data-state={row.state}>
            <span
                className={cn("mt-0.5 flex w-3.5 justify-center", RowTones[row.state])}
                data-tip={t(`review.validate.state.${row.state}`)}
            >
                <StateIcon state={row.state} small />
            </span>
            <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                    <span className={cn(row.state === "skipped" ? "text-secondary" : "text-primary")}>{row.label}</span>
                    {row.url ? (
                        <MoltenButton
                            variant="link"
                            tone="accent"
                            size="sm"
                            type="button"
                            onClick={() => fireAndForget(() => openLink(row.url))}
                            data-testid="validate-others-open"
                        >
                            {t("review.validate.others.open")}
                        </MoltenButton>
                    ) : null}
                </div>
                {row.lines.map((line, i) => (
                    <div
                        key={i}
                        className={cn("break-words", row.state === "failed" ? "text-danger" : "text-secondary")}
                    >
                        {line}
                    </div>
                ))}
                <ErrorText error={row.error} />
                {row.startAgent != null && onStartAgent != null ? (
                    <StartAgentButton pr={row.startAgent} onStart={onStartAgent} />
                ) : null}
            </div>
        </div>
    );
}

export type KeptActions = {
    // The worktrees the cleanup kept: for work removing would lose, or for panels still open in them.
    steps: ReviewCleanupStepResult[];
    busy?: boolean;
    onRemove?: (step: ReviewCleanupStepResult) => void;
    // A folder a worktree left once git unregistered it (#716): Remove again.
    onRemoveLeftover?: (step: ReviewCleanupStepResult) => void;
};

function LeftoverStepButtons({ step, actions }: { step: ReviewCleanupStepResult; actions: KeptActions }) {
    const t = useT();
    return (
        <div className="mt-2 flex flex-wrap items-center gap-2" data-testid={`validate-leftover-${step.id}`}>
            {actions.onRemoveLeftover != null ? (
                <MoltenButton
                    variant="secondary"
                    type="button"
                    className="rounded-4 px-2 py-1"
                    disabled={actions.busy}
                    {...pressProps(`remove-leftover-${step.id}`, () => actions.onRemoveLeftover(step))}
                    data-testid={`validate-remove-leftover-${step.id}`}
                >
                    {t("review.validate.removeAgain")}
                </MoltenButton>
            ) : null}
            <MoltenButton
                variant="secondary"
                type="button"
                className="rounded-4 px-2 py-1"
                data-tip={step.path}
                onClick={() => getApi().openNativePath(step.path)}
                data-testid={`validate-show-leftover-${step.id}`}
            >
                <FolderOpen className="mr-1 inline h-3 w-3" aria-hidden />
                {t("review.validate.showLeftover")}
            </MoltenButton>
        </div>
    );
}

// canRemoveKept: the agent worktree can always be removed on the developer's choice; the review worktree only once its
// panels are closed, never with changes in it (the window names them).
function canRemoveKept(step: ReviewCleanupStepResult): boolean {
    if (step.id === "agent-worktree") {
        return step.confirm != null;
    }
    return step.code === "inuse" && (step.panels?.length ?? 0) > 0;
}

function KeptStepButtons({ step, actions }: { step: ReviewCleanupStepResult; actions: KeptActions }) {
    const t = useT();
    const panels = step.panels ?? [];
    return (
        <div className="mt-2 flex flex-wrap items-center gap-2" data-testid={`validate-kept-${step.id}`}>
            {canRemoveKept(step) && actions.onRemove != null ? (
                <MoltenButton
                    variant="destructive"
                    type="button"
                    className="rounded-4"
                    disabled={actions.busy}
                    {...pressProps(`remove-${step.id}`, () => actions.onRemove(step))}
                    data-testid={`validate-remove-${step.id}`}
                >
                    {keptButtonLabel(t, step)}
                </MoltenButton>
            ) : null}
            {panels.map((p) => (
                <MoltenButton
                    key={p.blockid}
                    variant="secondary"
                    type="button"
                    className="rounded-4 px-2 py-1"
                    onClick={() => fireAndForget(() => showPanel(p.blockid))}
                    data-testid="validate-show-panel"
                >
                    {panels.length === 1
                        ? t("review.validate.panels.show")
                        : t("review.validate.panels.showNamed", { panel: panelName(t, p) })}
                </MoltenButton>
            ))}
            {step.path ? (
                <MoltenButton
                    variant="secondary"
                    type="button"
                    className="rounded-4 px-2 py-1"
                    data-tip={step.path}
                    onClick={() => getApi().openNativePath(step.path)}
                    data-testid={`validate-show-${step.id}`}
                >
                    <FolderOpen className="mr-1 inline h-3 w-3" aria-hidden />
                    {step.id === "review-worktree"
                        ? t("review.validate.showReviewFolder")
                        : t("review.validate.showFolder")}
                </MoltenButton>
            ) : null}
        </div>
    );
}

export function KeptButtons({ actions }: { actions: KeptActions }) {
    const steps = (actions.steps ?? []).filter((s) => s != null);
    if (steps.length === 0) {
        return null;
    }
    return (
        <div data-testid="validate-kept-actions">
            {steps.map((s) =>
                s.code === "leftover" ? (
                    <LeftoverStepButtons key={s.id} step={s} actions={actions} />
                ) : (
                    <KeptStepButtons key={s.id} step={s} actions={actions} />
                )
            )}
        </div>
    );
}
