// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The Reviews merge queue (#1062, FR-REV-024, FR-REV-025): the numbered queue at the top of "Yours", readable without
// hovering (rank, ⟲ rebased by your agent, ◔ waits for its CI), its cost in rebases, a legend for the marks shown and
// the PRs left out, and "Merge in this order…" at the bottom right, after the steps (developer decision 2026-10-24);
// each step's checkbox, which takes it out of the group merge or puts it back (#1108), the steps taken out after the
// others; the status line after a merge; and a card's task queued for a busy agent (FR-REV-022 AC12). The data is
// reviews-queue-model.ts's and reviews-ask-queue.ts's.

import { cn } from "@/util/util";
import { useLayoutEffect, useRef } from "react";
import { useT, useTCount } from "../i18n/i18n";
import { useWordPhrase } from "../i18n/phrase";
import { MoltenButton } from "../suite/button";
import { DominoLoader } from "../suite/suite";
import { QueuedAsk, ReviewsAskQueue } from "./reviews-ask-queue";
import { ForecastStatusLine } from "./reviews-forecast";
import type { ForecastStatus } from "./reviews-forecast-model";
import type { ReviewPr } from "./reviews-model";
import type { ScopeLabel } from "./reviews-owners-model";
import {
    AfterMerge,
    afterMergeText,
    MergeQueue,
    queueChosen,
    queueCost,
    queueLegend,
    QueueMinSteps,
    shownNumber,
} from "./reviews-queue-model";
import { RowRail } from "./reviews-rail";

function stop(e: React.SyntheticEvent) {
    e.stopPropagation();
}

export function MergeQueueBlock({
    queue,
    prs,
    base,
    status,
    hot,
    canMerge,
    free,
    onStep,
    onChoose,
    onMerge,
    scope,
    calm,
    inBlock,
}: {
    // The queue sits in a section's block: a flat row of it with its rail (#2753), no card of its own. Out of a block (on the
    // panel's ground) it is a card.
    inBlock?: boolean;
    // The view's filter (FR-REV-034 AC8): the merge acts on the shown list, and its label says whose.
    scope?: ScopeLabel;
    // The security fix block holds the panel's one filled button (FR-REV-036 AC17): this one is calm then.
    calm?: boolean;
    queue: MergeQueue;
    prs: readonly ReviewPr[];
    base: string;
    status: ForecastStatus;
    // The steps related to the hovered or focused card, lit.
    hot: readonly number[];
    // Merge in this order is offered: at least two steps chosen, and no merge queue runs already over them.
    canMerge: boolean;
    // No merge queue runs over the chosen steps: with too few chosen, a line says why the button is gone.
    free: boolean;
    onStep: (number: number) => void;
    // A step's checkbox puts it into the group merge or takes it out (#1108).
    onChoose: (number: number, inGroup: boolean) => void;
    onMerge: () => void;
}) {
    const t = useT();
    const tc = useTCount();
    const word = useWordPhrase();
    const cost = word(queueCost(queue));
    const legend = word(queueLegend(queue, base));
    const titleOf = (n: number) =>
        prs.find((pr) => pr.number === n)?.tickettitle ?? prs.find((pr) => pr.number === n)?.title ?? "";
    const id = (n: number) => shownNumber(queue.ids, n);
    const chosen = queueChosen(queue).length;
    const out = queue.out ?? [];
    const blockRef = useRef<HTMLDivElement>(null);
    const refocus = useRef<number>(null);
    // The step moves when it changes side: its checkbox keeps the keyboard focus at its new place, once drawn there.
    const choose = (number: number, inGroup: boolean) => {
        refocus.current = number;
        onChoose(number, inGroup);
    };
    useLayoutEffect(() => {
        const number = refocus.current;
        if (number == null) {
            return;
        }
        refocus.current = null;
        blockRef.current?.querySelector<HTMLElement>(`[data-step="${number}"] [role=checkbox]`)?.focus();
    });
    return (
        <div
            ref={blockRef}
            role="group"
            aria-label={t("reviews.queue.aria")}
            className={cn(
                "grid gap-1.5",
                inBlock
                    ? "relative px-4 py-2.5"
                    : "rounded-4 border border-[var(--mt-line-2)] bg-[var(--mt-surface-2)] px-2.5 py-2"
            )}
            onKeyDown={stop}
            data-testid="reviews-queue"
        >
            {inBlock ? <RowRail tone="ready" /> : null}
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-12">
                <b className="font-semibold">{t("reviews.queue.title")}</b>
                {cost ? (
                    <span
                        className="text-11 text-muted"
                        data-tip={t("reviews.queue.cost.title")}
                        data-testid="reviews-queue-cost"
                    >
                        {cost}
                    </span>
                ) : null}
                {status != null && status.kind !== "ready" ? <ForecastStatusLine status={status} /> : null}
            </div>
            <ol className="flex flex-wrap items-center gap-1 text-11" data-testid="reviews-queue-steps">
                {queue.steps.map((s, i) => {
                    const marks = [
                        s.rebase ? t("reviews.queue.stepRebase") : "",
                        s.wait ? t("reviews.queue.stepWait") : "",
                    ]
                        .filter(Boolean)
                        .join(", ");
                    const title = s.merged
                        ? t("reviews.queue.stepMerged", { number: id(s.number) })
                        : [
                              t("reviews.queue.stepTitle", {
                                  rank: s.rank,
                                  number: id(s.number),
                                  title: titleOf(s.number),
                              }),
                              marks,
                          ]
                              .filter(Boolean)
                              .join(" · ");
                    const next = queue.steps[i + 1];
                    return (
                        <li key={s.number} className="flex items-center gap-1">
                            <span
                                className={cn(
                                    "inline-flex items-center rounded-4 border border-[var(--mt-line-2)] leading-4 whitespace-nowrap text-secondary",
                                    s.rebase && "border-dashed",
                                    s.wait && "text-muted",
                                    s.merged && "line-through opacity-55",
                                    hot.includes(s.number) &&
                                        !s.merged &&
                                        "border-[var(--mt-state-warning)] bg-[color-mix(in_srgb,var(--mt-state-warning)_10%,transparent)] text-primary"
                                )}
                                data-testid="reviews-queue-step"
                                data-step={s.number}
                                data-merged={s.merged || undefined}
                                data-hot={hot.includes(s.number) || undefined}
                                data-chosen={!s.merged || undefined}
                            >
                                {!s.merged ? (
                                    <StepCheck
                                        checked
                                        label={t("reviews.queue.stepTakeOut", { number: id(s.number) })}
                                        onToggle={() => choose(s.number, false)}
                                    />
                                ) : null}
                                <button
                                    type="button"
                                    onClick={() => !s.merged && onStep(s.number)}
                                    data-tip={title}
                                    aria-label={title}
                                    className={cn(
                                        "inline-flex cursor-pointer items-center gap-1 pr-1.5 hover:text-primary",
                                        s.merged && "pl-1.5"
                                    )}
                                    data-testid="reviews-queue-step-go"
                                >
                                    <span className="font-semibold text-accent tabular-nums">
                                        {s.merged ? "✓" : s.rank}
                                    </span>
                                    #{id(s.number)}
                                    {s.rebase ? <span aria-hidden>⟲</span> : null}
                                    {s.wait ? <span aria-hidden>◔</span> : null}
                                </button>
                            </span>
                            {next != null ? (
                                <span className="text-10 text-muted" aria-hidden>
                                    {s.merged && !next.merged ? "·" : "→"}
                                </span>
                            ) : null}
                        </li>
                    );
                })}
                {out.map((n, i) => {
                    const title = t("reviews.queue.stepOutTitle", { number: id(n), title: titleOf(n) });
                    return (
                        <li
                            key={n}
                            className={cn("flex items-center gap-1", i === 0 && queue.steps.length > 0 && "ml-2")}
                        >
                            <span
                                className="inline-flex items-center rounded-4 border border-dashed border-[var(--mt-line-2)] leading-4 whitespace-nowrap text-muted"
                                data-testid="reviews-queue-step"
                                data-step={n}
                                data-out
                            >
                                <StepCheck
                                    checked={false}
                                    label={t("reviews.queue.stepAdd", { number: id(n) })}
                                    onToggle={() => choose(n, true)}
                                />
                                <button
                                    type="button"
                                    onClick={() => onStep(n)}
                                    data-tip={title}
                                    aria-label={title}
                                    className="inline-flex cursor-pointer items-center pr-1.5 hover:text-primary"
                                    data-testid="reviews-queue-step-go"
                                >
                                    #{id(n)}
                                </button>
                            </span>
                        </li>
                    );
                })}
            </ol>
            {legend ? (
                <div className="text-11 text-muted" data-testid="reviews-queue-legend">
                    {legend}
                </div>
            ) : null}
            {canMerge ? (
                <div className="flex items-center justify-end gap-3 pt-0.5">
                    {scope != null && scope.others > 0 ? (
                        <span className="min-w-0 text-11 text-muted" data-testid="reviews-queue-scope">
                            {tc("reviews.queue.scopeNote", scope.others, { count: scope.others })}
                        </span>
                    ) : null}
                    <MoltenButton
                        variant={calm ? "secondary" : "primary"}
                        type="button"
                        onClick={onMerge}
                        data-tip={t("reviews.queue.mergeTitle")}
                        className={cn(
                            "flex h-[26px] shrink-0 items-center gap-1.5 px-2.5 py-0",
                            calm && "whitespace-nowrap"
                        )}
                        data-testid="reviews-queue-merge"
                        data-scoped={scope != null ? "true" : undefined}
                    >
                        {scope != null
                            ? tc(
                                  scope.names.length === 1
                                      ? "reviews.queue.mergeScoped"
                                      : "reviews.queue.mergeScopedMany",
                                  chosen,
                                  { count: chosen, name: scope.names[0], names: scope.names.join(", ") }
                              )
                            : chosen === 1
                              ? t("reviews.queue.mergeOne")
                              : t("reviews.queue.mergeCount", { count: chosen })}
                    </MoltenButton>
                </div>
            ) : free && chosen < QueueMinSteps ? (
                <div className="text-right text-11 text-muted" data-testid="reviews-queue-choose">
                    {t("reviews.queue.chooseNone")}
                </div>
            ) : null}
        </div>
    );
}

// A step's checkbox (#1108): in the group merge or taken out, from the pointer or the keyboard (Space or Enter).
function StepCheck({ checked, label, onToggle }: { checked: boolean; label: string; onToggle: () => void }) {
    return (
        <button
            type="button"
            role="checkbox"
            aria-checked={checked}
            aria-label={label}
            data-tip={label}
            onClick={onToggle}
            className="inline-flex cursor-pointer items-center self-stretch rounded-l-4 px-1 text-10 hover:bg-hover hover:text-primary"
            data-testid="reviews-queue-step-check"
        >
            <i
                className={cn("fa", checked ? "fa-solid fa-square-check text-accent" : "fa-regular fa-square")}
                aria-hidden
            />
        </button>
    );
}

// The status line after a merge (FR-REV-024): what changed and the next step; nothing starts without the click.
// inBlock: the line sits in a section's block as a flat row of it, its state told by the rail on its left (#2760), as the
// queue under it; out of a block (on the panel's ground) it is a banner with its tint.
export function AfterMergeLine({
    after,
    busy,
    onHandOver,
    onClose,
    inBlock,
}: {
    after: AfterMerge;
    busy: boolean;
    onHandOver: () => void;
    onClose: () => void;
    inBlock?: boolean;
}) {
    const t = useT();
    const word = useWordPhrase();
    if (after == null) {
        return null;
    }
    return (
        <div
            role="status"
            aria-label={t("reviews.queue.after.aria")}
            className={cn(
                "flex flex-wrap items-center gap-2 text-12 text-secondary",
                inBlock
                    ? "relative px-4 py-2.5"
                    : "rounded-r-4 border-l-[3px] border-[var(--mt-state-done)] bg-[color-mix(in_srgb,var(--mt-state-done)_8%,transparent)] px-2.5 py-1.5"
            )}
            onKeyDown={stop}
            data-testid="reviews-after-merge"
        >
            {inBlock ? <RowRail tone="ready" /> : null}
            <span className="min-w-0 flex-1">{word(afterMergeText(after))}</span>
            {after.needs.length > 0 ? (
                <>
                    <MoltenButton
                        variant="secondary"
                        size="sm"
                        type="button"
                        onClick={onHandOver}
                        aria-busy={busy || undefined}
                        data-tip={t("reviews.queue.after.handOverTitle")}
                        className="flex shrink-0 items-center leading-4"
                        data-testid="reviews-after-merge-handover"
                    >
                        {busy ? <DominoLoader /> : null}
                        {t("reviews.queue.after.handOver")}
                    </MoltenButton>
                    <MoltenButton
                        variant="secondary"
                        size="sm"
                        type="button"
                        onClick={onClose}
                        className="flex shrink-0 items-center leading-4"
                        data-testid="reviews-after-merge-later"
                    >
                        {t("reviews.queue.after.later")}
                    </MoltenButton>
                </>
            ) : (
                <MoltenButton
                    variant="secondary"
                    size="sm"
                    type="button"
                    onClick={onClose}
                    className="flex shrink-0 items-center leading-4"
                    data-testid="reviews-after-merge-later"
                >
                    {t("reviews.queue.after.close")}
                </MoltenButton>
            )}
        </div>
    );
}

// A card's task waiting for its busy agent (FR-REV-022 AC12): queued with Cancel, being handed, or why it stopped.
export function QueuedAskLine({ ask }: { ask: QueuedAsk }) {
    const t = useT();
    const word = useWordPhrase();
    if (ask == null) {
        return null;
    }
    const queue = ReviewsAskQueue.getInstance();
    const name = ask.agent.name;
    let text: string;
    if (ask.failed != null) {
        text = word(ask.failed);
    } else if (ask.sending) {
        text = t("reviews.queue.ask.sending", { name });
    } else {
        text = t(`reviews.queue.ask.queued.${ask.kind}`, { name });
    }
    return (
        <div
            className={cn(
                "flex flex-wrap items-center gap-2 text-12 leading-4",
                ask.failed != null ? "text-danger" : "text-secondary"
            )}
            role="status"
            onClick={stop}
            onKeyDown={stop}
            data-testid="reviews-queued-ask"
            data-state={ask.failed != null ? "failed" : ask.sending ? "sending" : "queued"}
        >
            {ask.sending ? <DominoLoader /> : <i className="fa fa-regular fa-clock text-11" aria-hidden />}
            <span className="min-w-0">{text}</span>
            {!ask.sending ? (
                <MoltenButton
                    variant="secondary"
                    size="sm"
                    type="button"
                    onClick={() => queue.cancel(ask.dir, ask.pr.number)}
                    className="flex shrink-0 items-center leading-4"
                    data-testid="reviews-queued-ask-cancel"
                >
                    {ask.failed != null ? t("reviews.queue.ask.dismiss") : t("reviews.queue.ask.cancel")}
                </MoltenButton>
            ) : null}
        </div>
    );
}
