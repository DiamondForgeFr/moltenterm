// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The batch merge and the merge queue in the Reviews list (FR-REV-025, FR-REV-026, DS-REV-017): the confirmation
// modal, opened from the merge queue's Merge in this order (#1062), (the order, the method, what the agent does, the main checkout untouched; Enter adds them
// to the queue, Escape cancels), the banner over the list while the queue runs and once it ended, and each PR's mark on
// its row. Nothing opens by itself: the agent's terminal is reached from the banner's Go to the agent.

import { cn, fireAndForget } from "@/util/util";
import { useEffect, useRef, useState } from "react";
import { useSharedAgent } from "../agent-state-reads";
import { DialogFrame } from "../dialog-frame";
import { useLocale, useT, useTCount } from "../i18n/i18n";
import { errorPhrase, Phrase, useWordPhrase } from "../i18n/phrase";
import { topModal } from "../modal-focus";
import { MergeMethodPicker } from "../review/merge-method-picker";
import { ReviewMergeMethod, ReviewMergeMethods, reviewMergeMethods } from "../review/review-client";
import { showPanel } from "../review/review-panels";
import { MoltenButton } from "../suite/button";
import { Callout, Tag, type TagTone } from "../suite/labels";
import { DominoLoader } from "../suite/suite";
import { BatchRuns } from "./reviews-batch-client";
import {
    batchActive,
    batchCancelKeys,
    batchConfirmKey,
    batchCurrent,
    batchHeadline,
    batchItemId,
    batchMethodShown,
    BatchPlan,
    batchPlanCostText,
    batchOutsideText,
    batchReleaseNote,
    BatchRowMark,
    batchRowMark,
    BatchRun,
    batchShownSteps,
    batchStepText,
    BatchStopAction,
    batchSummary,
    batchTitle,
    canWithdraw,
    methodText,
    ShownIds,
    stackedBaseOf,
} from "./reviews-batch-model";
import type { CardTone } from "./reviews-card-model";
import { RowRail } from "./reviews-rail";

const MarkTones: Record<string, TagTone> = {
    success: "success",
    failure: "danger",
    pending: "warning",
    neutral: "neutral",
};

function stop(e: React.SyntheticEvent) {
    e.stopPropagation();
}

export function BatchRowChip({ mark }: { mark: BatchRowMark }) {
    if (mark == null) {
        return null;
    }
    return (
        <Tag tone={MarkTones[mark.tone] ?? "neutral"} data-tip={mark.title} data-testid="reviews-batch-mark">
            {mark.current ? <DominoLoader /> : <i className="fa fa-solid fa-layer-group text-10" aria-hidden />}
            {mark.label}
        </Tag>
    );
}

const GithubStatusUrl = "https://www.githubstatus.com";

// The line under a PR the queue stopped (#1871): why, in one plain sentence, the action that answers it, GitHub's
// status page when GitHub did not answer, and the raw error behind Details.
export function BatchStopLine({
    mark,
    number,
    base,
    busy,
    onAction,
    onOpenLink,
}: {
    mark: BatchRowMark;
    number: number;
    base: string;
    busy: boolean;
    onAction: (action: BatchStopAction) => void;
    onOpenLink: (url: string) => void;
}) {
    const t = useT();
    const [open, setOpen] = useState(false);
    const help = mark?.stop;
    if (help == null) {
        return null;
    }
    const stackedOn = stackedBaseOf(mark.item);
    const vars = { number, base, pr: stackedOn > 0 ? `#${stackedOn}` : "" };
    return (
        <div className="flex min-w-0 flex-col gap-1 text-11 leading-4" data-testid="reviews-batch-stop">
            <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                <i
                    className={cn(
                        "fa fa-solid text-10",
                        help.cleared === "passed"
                            ? "fa-circle-check text-success"
                            : help.cleared === "running"
                              ? "fa-circle-half-stroke text-muted"
                              : "fa-circle-exclamation text-danger"
                    )}
                    aria-hidden
                />
                <span className="min-w-0 text-secondary" data-testid="reviews-batch-stop-why">
                    {help.sentence}
                </span>
                {help.action != null ? (
                    <MoltenButton
                        variant="secondary"
                        size="sm"
                        type="button"
                        className="flex shrink-0 items-center gap-1.5 leading-5"
                        aria-busy={busy || undefined}
                        onClick={(e) => {
                            e.stopPropagation();
                            if (!busy) {
                                onAction(help.action);
                            }
                        }}
                        onKeyDown={stop}
                        data-tip={t(`reviews.batch.stop.${help.action}Title`, vars)}
                        data-testid="reviews-batch-stop-action"
                        data-action={help.action}
                    >
                        {busy ? <DominoLoader /> : null}
                        {t(`reviews.batch.stop.${help.action}`, vars)}
                    </MoltenButton>
                ) : null}
                {help.also != null ? (
                    <MoltenButton
                        variant="secondary"
                        size="sm"
                        type="button"
                        className="flex shrink-0 items-center gap-1.5 leading-5"
                        onClick={(e) => {
                            e.stopPropagation();
                            if (!busy) {
                                onAction(help.also);
                            }
                        }}
                        onKeyDown={stop}
                        data-tip={t(`reviews.batch.stop.${help.also}Title`, vars)}
                        data-testid="reviews-batch-stop-also"
                        data-action={help.also}
                    >
                        {t(`reviews.batch.stop.${help.also}`, vars)}
                    </MoltenButton>
                ) : null}
                {help.outage ? (
                    <MoltenButton
                        variant="ghost"
                        size="sm"
                        type="button"
                        className="flex shrink-0 items-center gap-1.5 border border-transparent leading-5"
                        onClick={(e) => {
                            e.stopPropagation();
                            onOpenLink(GithubStatusUrl);
                        }}
                        onKeyDown={stop}
                        data-tip={t("reviews.batch.stop.statusTitle")}
                        data-testid="reviews-batch-stop-status"
                    >
                        {t("reviews.batch.stop.status")}
                        <i className="fa fa-solid fa-arrow-up-right-from-square text-10" aria-hidden />
                    </MoltenButton>
                ) : null}
                {help.detail ? (
                    <MoltenButton
                        variant="ghost"
                        size="sm"
                        type="button"
                        className="flex shrink-0 items-center gap-1.5 border border-transparent leading-5"
                        aria-expanded={open}
                        onClick={(e) => {
                            e.stopPropagation();
                            setOpen(!open);
                        }}
                        onKeyDown={stop}
                        data-testid="reviews-batch-stop-details"
                    >
                        {open ? t("reviews.batch.stop.hideDetails") : t("reviews.batch.stop.details")}
                    </MoltenButton>
                ) : null}
            </div>
            {open && help.detail ? (
                <pre
                    className="max-h-24 overflow-auto rounded-4 border border-border bg-hover/40 px-2 py-1 font-mono text-10 whitespace-pre-wrap text-muted select-text"
                    onClick={stop}
                    data-testid="reviews-batch-stop-detail"
                >
                    {help.detail}
                </pre>
            ) : null}
        </div>
    );
}

// The confirmation modal: nothing starts before Start; Enter starts, Escape cancels.
export function BatchConfirmDialog({
    plan,
    dir,
    repo,
    base,
    onStart,
    onCancel,
}: {
    plan: BatchPlan;
    dir: string;
    repo: string;
    base: string;
    onStart: (method: ReviewMergeMethod) => Promise<Phrase>;
    onCancel: () => void;
}) {
    const t = useT();
    const word = useWordPhrase();
    const tCount = useTCount();
    const startRef = useRef<HTMLButtonElement>(null);
    const [starting, setStarting] = useState(false);
    const [error, setError] = useState<Phrase>(null);
    // The method (#957): Validate's, read fresh for the repository's base, the developer's pick over it; nothing starts
    // before it is known, so the queue never decides it at merge time.
    const [methods, setMethods] = useState<ReviewMergeMethods>(null);
    const [methodsError, setMethodsError] = useState<Phrase>(null);
    const [picked, setPicked] = useState<ReviewMergeMethod>(null);
    // The modal's PRs, so the answer names the release pull requests among them (#2562).
    const prsKey = plan.steps.map((s) => `${s.pr.number}:${s.pr.branch}`).join(",");
    useEffect(() => {
        let live = true;
        const prs = plan.steps.map((s) => ({ number: s.pr.number, headref: s.pr.branch }));
        reviewMergeMethods(dir, repo, base, prs).then(
            (answer) => live && setMethods(answer),
            (e) => live && setMethodsError(errorPhrase(e))
        );
        return () => {
            live = false;
        };
    }, [dir, repo, base, prsKey]);
    const method = batchMethodShown(methods, picked);
    const count = plan.steps.length;
    const outside = batchOutsideText(plan);
    const start = () => {
        if (starting || count === 0 || method == null || outside !== "") {
            return;
        }
        setStarting(true);
        setError(null);
        fireAndForget(async () => {
            const problem = await onStart(method);
            setStarting(false);
            setError(problem);
        });
    };
    const startRefFn = useRef(start);
    startRefFn.current = start;
    useEffect(() => {
        startRef.current?.focus();
        const onKey = (e: KeyboardEvent) => {
            const dialog = startRef.current?.closest('[role="dialog"]');
            if (dialog == null || topModal() !== dialog) {
                return;
            }
            const answer = batchConfirmKey(e.key);
            if (answer == null || answer === "cancel") {
                return;
            }
            // Another button with the focus (Cancel) answers Enter itself.
            const target = e.target as HTMLElement;
            if (answer === "start" && target?.tagName === "BUTTON" && target !== startRef.current) {
                return;
            }
            e.stopPropagation();
            e.stopImmediatePropagation();
            e.preventDefault();
            startRefFn.current();
        };
        window.addEventListener("keydown", onKey, true);
        return () => window.removeEventListener("keydown", onKey, true);
    }, [onCancel]);
    const methodLabel = methodText(method ?? "");
    return (
        <DialogFrame
            role="reviews-batch-confirm"
            onEscape={onCancel}
            title={tCount("reviews.batch.confirm.title", count)}
            subtitle={t("reviews.batch.confirm.subtitle", { base, method: methodLabel })}
            widthClass="w-[560px]"
            trapFocus
            buttons={
                <>
                    <MoltenButton
                        variant="secondary"
                        type="button"
                        className="rounded-4 py-1"
                        onClick={onCancel}
                        data-testid="reviews-batch-confirm-cancel"
                    >
                        {t("common.cancel")}
                    </MoltenButton>
                    <MoltenButton
                        variant="primary"
                        ref={startRef}
                        type="button"
                        className="rounded-4 py-1"
                        aria-busy={starting || undefined}
                        aria-disabled={method == null || outside !== "" || undefined}
                        onClick={start}
                        data-testid="reviews-batch-confirm-start"
                    >
                        {starting ? <DominoLoader /> : null}
                        {t("reviews.batch.confirm.start")}
                    </MoltenButton>
                </>
            }
        >
            <div className="flex flex-col gap-3 text-12 leading-5" data-testid="reviews-batch-confirm">
                <ol className="flex max-h-56 flex-col overflow-auto border-y border-border">
                    {plan.steps.map((step) => (
                        <li
                            key={step.pr.number}
                            className="flex items-baseline gap-2 border-b border-border py-1.5 last:border-b-0"
                            data-testid="reviews-batch-confirm-pr"
                            data-pr={step.pr.number}
                        >
                            <span className="inline-flex h-4 min-w-4 shrink-0 items-center justify-center rounded-4 border border-accent/50 bg-accent/10 px-1 text-10 leading-none font-semibold text-accent tabular-nums">
                                {step.rank}
                            </span>
                            <span className="min-w-0">
                                <span className="font-medium text-primary">
                                    #{step.pr.ticket || step.pr.number} {step.pr.tickettitle || step.pr.title}
                                </span>
                                {step.pr.ticket ? (
                                    <span className="ml-1.5 text-11 text-muted">
                                        {t("reviews.card.prChip", { number: step.pr.number })}
                                    </span>
                                ) : null}
                                {step.reason ? (
                                    <span className="block truncate text-11 text-secondary">{step.reason}</span>
                                ) : null}
                            </span>
                        </li>
                    ))}
                </ol>
                <p className="text-secondary" data-testid="reviews-batch-confirm-cost">
                    {batchPlanCostText(plan)}
                </p>
                {outside !== "" ? (
                    <Callout tone="warning" role="alert" data-testid="reviews-batch-confirm-outside">
                        {outside}
                    </Callout>
                ) : null}
                {methods != null && method != null ? (
                    <MergeMethodPicker
                        methods={methods.methods}
                        defaultMethod={methods.method}
                        method={method}
                        refused={methods.methodrefused}
                        queue={methods.queue}
                        note={batchReleaseNote(methods)}
                        onSelect={setPicked}
                        testId="reviews-batch-confirm-method"
                    />
                ) : methodsError != null ? (
                    <p className="text-danger" role="alert" data-testid="reviews-batch-confirm-method-error">
                        {t("reviews.batch.confirm.methodError", { detail: word(methodsError) })}
                    </p>
                ) : (
                    <p
                        className="flex items-center gap-2 text-muted"
                        data-testid="reviews-batch-confirm-method-loading"
                    >
                        <DominoLoader />
                        {t("reviews.batch.confirm.methodLoading")}
                    </p>
                )}
                <p className="text-secondary">{t("reviews.batch.confirm.what", { base })}</p>
                <p className="text-secondary">{t("reviews.batch.confirm.stops")}</p>
                <p className="text-muted">{t("reviews.batch.confirm.checkout")}</p>
                {error != null ? (
                    <p className="text-danger" role="alert" data-testid="reviews-batch-confirm-error">
                        {word(error)}
                    </p>
                ) : null}
            </div>
        </DialogFrame>
    );
}

// The banner in the Reviews list's "In progress" section (FR-REV-026 AC7, #1123, #1876): who works on the queue and its PRs
// in order, the dominoes while it runs, its progress and the PR in progress, each validated PR with its place and
// Cancel validation until its merge starts, Stop and the way to the agent's terminal; the summary once it ended, until
// Hide.
// ids: the number each PR's card shows (#1108), by PR number.
// inBlock: the banner of an ended queue sits in "In progress" as a flat row of the block, its state told by the rail on its
// left (#2753); the banner of a running queue heads the page and stays a card on the panel's ground.
export function BatchBanner({ run, ids, inBlock }: { run: BatchRun; ids?: ShownIds; inBlock?: boolean }) {
    const t = useT();
    useLocale();
    const word = useWordPhrase();
    // The agent's terminal still open: an ended queue whose agent stays (its copy kept) is reached from here too.
    const agent = useSharedAgent(run.blockid);
    const [busy, setBusy] = useState("");
    const [error, setError] = useState<Phrase>(null);
    const active = batchActive(run);
    const current = batchCurrent(run);
    const act = (what: string, fn: () => Promise<unknown>) => {
        if (busy) {
            return;
        }
        setBusy(what);
        setError(null);
        fireAndForget(async () => {
            try {
                await fn();
            } catch (e) {
                setError(errorPhrase(e));
            } finally {
                setBusy("");
            }
        });
    };
    const model = BatchRuns.getInstance();
    const needsYou = run.items.some((it) => it.state === "failed" || it.waiting);
    const allMerged = run.state === "done" && run.items.every((it) => it.state === "merged");
    const tone = needsYou
        ? "border-warning/50 bg-warning/10"
        : active
          ? "border-accent/40 bg-accent/5"
          : allMerged
            ? "border-success/40 bg-success/10"
            : "border-border bg-hover/40";
    const rail: CardTone = needsYou ? "you" : active ? "running" : allMerged ? "ready" : "draft";
    const steps = batchShownSteps(run);
    const cancel = batchCancelKeys(run);
    return (
        <div
            className={cn(
                "flex flex-col gap-1.5 text-12 leading-5",
                inBlock ? "relative px-4 py-2.5" : cn("rounded-4 border px-3 py-2", tone)
            )}
            role="status"
            aria-live="polite"
            data-testid="reviews-batch-banner"
            data-state={run.state}
        >
            {inBlock ? <RowRail tone={rail} /> : null}
            <div className="flex min-w-0 items-center gap-2">
                {active && current != null ? (
                    <DominoLoader className="text-accent" />
                ) : (
                    <i
                        className={cn(
                            "fa fa-solid fa-layer-group text-11",
                            run.state === "done" ? "text-success" : active ? "text-accent" : "text-muted"
                        )}
                        aria-hidden
                    />
                )}
                <span className="min-w-0 grow truncate font-medium text-primary" data-testid="reviews-batch-headline">
                    {batchHeadline(run, agent?.firstname, ids)}
                </span>
                {run.blockid && (active || run.kept || agent != null) ? (
                    <MoltenButton
                        variant="secondary"
                        size="sm"
                        type="button"
                        className="flex shrink-0 items-center gap-1.5 leading-5"
                        onClick={() => fireAndForget(() => showPanel(run.blockid))}
                        onKeyDown={stop}
                        data-tip={t("reviews.batch.goToTitle", {
                            name: agent?.firstname || run.agentname || t("reviews.batch.yourAgent"),
                        })}
                        data-testid="reviews-batch-goto"
                    >
                        {t("reviews.batch.goTo")}
                        <i className="fa fa-solid fa-arrow-right text-10" aria-hidden />
                    </MoltenButton>
                ) : null}
                {active ? (
                    <MoltenButton
                        variant="secondary"
                        size="sm"
                        type="button"
                        className="flex shrink-0 items-center gap-1.5 leading-5"
                        aria-disabled={run.cancelasked || undefined}
                        onClick={() => !run.cancelasked && act("cancel", () => model.cancel(run))}
                        data-tip={t(cancel.title)}
                        data-testid="reviews-batch-cancel"
                    >
                        {busy === "cancel" ? <DominoLoader /> : null}
                        {run.cancelasked ? t("reviews.batch.cancelling") : t(cancel.label)}
                    </MoltenButton>
                ) : (
                    <MoltenButton
                        variant="ghost"
                        size="sm"
                        type="button"
                        className="flex shrink-0 items-center gap-1.5 border border-transparent px-1 leading-5"
                        onClick={() => act("dismiss", () => model.dismiss(run))}
                        aria-label={t("reviews.batch.dismiss")}
                        data-tip={t("reviews.batch.dismiss")}
                        data-testid="reviews-batch-dismiss"
                    >
                        <i className="fa fa-solid fa-xmark text-11" aria-hidden />
                    </MoltenButton>
                )}
            </div>
            <div className="text-11 text-secondary" data-testid="reviews-batch-title">
                {batchTitle(run, ids)}
            </div>
            {active && run.resumedat ? (
                <div className="text-11 text-secondary" data-testid="reviews-batch-resumed">
                    {t("reviews.batch.resumed")}
                </div>
            ) : null}
            {steps.length > 0 ? (
                <ol className="flex flex-col" data-testid="reviews-batch-list">
                    {steps.map((it) => {
                        const mark = batchRowMark(run, it.number);
                        return (
                            <li
                                key={it.number}
                                className="flex min-w-0 items-center gap-2 py-0.5 text-11"
                                data-testid="reviews-batch-item"
                                data-pr={it.number}
                                data-state={it.state}
                            >
                                {it.state === "merged" ? (
                                    <i className="fa fa-solid fa-check shrink-0 text-10 text-success" aria-hidden />
                                ) : null}
                                <span className="shrink-0 font-medium text-primary">#{batchItemId(it, ids)}</span>
                                <span className="min-w-0 grow truncate text-secondary" data-tip={mark?.title}>
                                    {it.title ? `${it.title} · ` : ""}
                                    {it === current ? batchStepText(run, it, agent?.firstname) : mark?.label}
                                </span>
                                {canWithdraw(it) ? (
                                    <MoltenButton
                                        variant="secondary"
                                        size="sm"
                                        type="button"
                                        className="flex shrink-0 items-center gap-1.5 leading-5"
                                        onClick={() =>
                                            act(`withdraw:${it.number}`, () => model.withdraw(run, it.number))
                                        }
                                        onKeyDown={stop}
                                        data-tip={t("reviews.batch.withdrawTitle", { number: batchItemId(it, ids) })}
                                        data-testid="reviews-batch-withdraw"
                                    >
                                        {busy === `withdraw:${it.number}` ? <DominoLoader /> : null}
                                        {t("reviews.batch.withdraw")}
                                    </MoltenButton>
                                ) : null}
                            </li>
                        );
                    })}
                </ol>
            ) : null}
            {!active ? (
                <div className="text-11 text-secondary" data-testid="reviews-batch-summary">
                    {batchSummary(run, ids)}
                </div>
            ) : null}
            {error != null ? (
                <div className="text-11 text-danger" role="alert">
                    {word(error)}
                </div>
            ) : null}
        </div>
    );
}

// The pointer a hidden, finished queue leaves in "In progress" while its agent's session is open (#1128,
// FR-REV-026 AC13): one line with Go there; it goes with the session.
export function BatchPointer({ run, ids }: { run: BatchRun; ids?: ShownIds }) {
    const t = useT();
    useLocale();
    const agent = useSharedAgent(run.blockid);
    const name = agent?.firstname || run.agentname || t("reviews.batch.yourAgent");
    return (
        <div
            className="relative flex min-w-0 items-center gap-2 px-4 py-2.5 text-11 leading-5 text-secondary"
            data-testid="reviews-batch-pointer"
        >
            <RowRail tone="draft" />
            <i className="fa fa-solid fa-layer-group text-11 text-muted" aria-hidden />
            <span className="min-w-0 grow truncate">
                <span className="font-medium text-primary">{batchHeadline(run, agent?.firstname, ids)}</span>
                {" · "}
                {t("reviews.batch.pointer.ended")}
            </span>
            <MoltenButton
                variant="secondary"
                size="sm"
                type="button"
                className="flex shrink-0 items-center gap-1.5 leading-5"
                onClick={() => fireAndForget(() => showPanel(run.blockid))}
                onKeyDown={stop}
                data-tip={t("reviews.batch.goToTitle", { name })}
                data-testid="reviews-batch-pointer-goto"
            >
                {t("reviews.batch.goTo")}
                <i className="fa fa-solid fa-arrow-right text-10" aria-hidden />
            </MoltenButton>
        </div>
    );
}
