// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Validate (FR-REV-012, FR-REV-038, DS-REV-010): the Review tab's header button and its window, in three steps. Explanation
// says what the pull request is for, Merge is the plan bound to the head it read and the only place a merge starts
// (NFR-REV-003), and Cleanup tells what the merge left to put away. The merge's progress and the cleanup's outcome fill the
// same steps from the review store. The state of the steps, the nodes and the footers is review-validate-flow.ts's.

import { cn, fireAndForget } from "@/util/util";
import { useAtomValue } from "jotai";
import { ArrowLeft, ArrowRight, Code, GitMerge, RefreshCw } from "lucide-react";
import { useEffect, useLayoutEffect, useRef } from "react";
import { DialogFrame } from "../dialog-frame";
import { useLocale, useT } from "../i18n/i18n";
import { languageNameInSentence } from "../i18n/i18n-core";
import { useWordPhrase } from "../i18n/phrase";
import { usePanelOrigin } from "../panel-cta";
import { useBatchRun } from "../reviews/reviews-batch-client";
import type { BatchRun } from "../reviews/reviews-batch-model";
import {
    BatchItem,
    batchRowMark,
    batchStepText,
    canWithdraw,
    groupHoldOf,
    queueItem,
} from "../reviews/reviews-batch-model";
import { ReviewsAskQueue } from "../reviews/reviews-ask-queue";
import { ReviewsModel } from "../reviews/reviews-store";
import { MoltenButton } from "../suite/button";
import { Callout } from "../suite/labels";
import { DominoLoader } from "../suite/suite";
import { cleanupLeftovers, cleanupNeedsConfirmation, ReviewCleanupResult } from "./review-cleanup";
import { ReviewMergeMethod, ReviewMergePlan, ReviewMergeRecord, ReviewState } from "./review-client";
import { mergedFooter, mergedFooterOfHeading } from "./review-done";
import { MergedFooterButtons } from "./review-done-view";
import { buildExplanation } from "./review-explanation-model";
import {
    canCancelMerge,
    canClickMerge,
    chosenMethod,
    mergeButtonLabel,
    mergeCleanup,
    mergeDisabledReason,
    mergeRunning,
    mergeWaitingText,
    needsConfirmation,
    overrideText,
    queuesOnClick,
    releaseRepairText,
    sheetRecord,
    stackedBases,
    stackedGroup,
    stackedMergeLabel,
    stackedText,
    validateErrorText,
} from "./review-merge";
import { shortOid } from "./review-model";
import { pressProps } from "./review-press";
import { buildValidateSteps, prRef } from "./review-stepper";
import { DraftActions } from "./review-tab-draft";
import { ReviewTabModel } from "./review-tab-model";
import { CleanupStep } from "./review-validate-cleanup";
import { ExplainStep } from "./review-validate-explain";
import {
    activeStep,
    afterMerge,
    cleanupHeading,
    CleanupHeading,
    cleanupOutcome,
    cleanupRows,
    FlowState,
    FocusMoment,
    FooterKind,
    footerKind,
    rebaseLineOf,
    factsReadAfterCleanup,
    headingTakesFocus,
    mergeProblem,
    nodeViews,
    planNotes,
    rebaseOffered,
} from "./review-validate-flow";
import { MergeStep } from "./review-validate-merge";
import { ReviewValidateModel, ReviewValidateState } from "./review-validate-model";
import { useValidateTech } from "./review-validate-prefs";
import { WindowStepper } from "./review-validate-stepper";
import { useExplanationsOn } from "./use-explanations-on";

// A footer button never wraps inside itself, nor shrinks: when the window is narrow the footer wraps by whole buttons
// (DialogFrame's footer is a wrapping row), never an icon above its word.
export const FooterFit = "shrink-0 rounded-4 px-2 py-1 whitespace-nowrap";
export const FooterFitPrimary = "shrink-0 rounded-4 py-1 whitespace-nowrap";

// The window follows the asks the Integration panel holds, so a PR an agent is rebasing says so at once. The values are
// read where they are used (host.rebase.asked); the subscriptions only draw the window again when they change.
function useRebaseAskWatch() {
    useAtomValue(ReviewsModel.getInstance().rebaseAsksAtom);
    useAtomValue(ReviewsAskQueue.getInstance().asksAtom);
}

export function ValidateButton({ model }: { model: ReviewTabModel }) {
    const t = useT();
    const state = useAtomValue(model.stateAtom);
    const draft = useAtomValue(model.draftAtom);
    const running = mergeRunning(state?.merge);
    if (draft && !running) {
        return <DraftActions model={model} />;
    }
    return (
        <MoltenButton
            variant="primary"
            type="button"
            className="flex h-6 items-center gap-1.5 px-2 py-0"
            onClick={() => fireAndForget(() => model.openValidate())}
            data-tip={t("review.validate.buttonTitle")}
            data-testid="review-validate"
        >
            {running ? <DominoLoader /> : <i className="fa fa-solid fa-code-merge text-11" />}
            {running ? t("review.merge.state.merging") : t("review.validate.button")}
        </MoltenButton>
    );
}

export function ValidateSheet({ model }: { model: ReviewValidateModel }) {
    const v = useAtomValue(model.validateAtom);
    const pr = useAtomValue(model.prAtom);
    const state = useAtomValue(model.stateAtom);
    const storedCleanup = state?.cleanup;
    useEffect(() => {
        ReviewsModel.getInstance().noteCleanupRebases(pr?.dir, storedCleanup);
    }, [pr?.dir, storedCleanup]);
    // The merge queue of the PR's base (FR-REV-026): the PR's place once validated while its CI runs.
    const queueRun = useBatchRun(v.open ? pr?.dir : null, v.plan?.baseref || pr?.baseref);
    if (!v.open || pr == null) {
        return null;
    }
    return <ValidateWindow model={model} v={v} pr={pr} state={state} queueRun={queueRun} />;
}

type WindowProps = {
    model: ReviewValidateModel;
    v: ReviewValidateState;
    pr: NonNullable<ReturnType<ReviewValidateModel["pr"]>>;
    state: ReviewState;
    queueRun: BatchRun;
};

function ValidateWindow({ model, v, pr, state, queueRun }: WindowProps) {
    const t = useT();
    const locale = useLocale();
    const tech = useValidateTech();
    useRebaseAskWatch();
    const word = useWordPhrase();
    const headingRef = useRef<HTMLHeadingElement>(null);
    const plan = v.plan;
    // Reopened from the Validated state (#686), the window shows the merge as the store has it.
    const record = v.result ? (state?.merge ?? null) : sheetRecord(state?.merge, v.clicked ?? null);
    const baseref = plan?.baseref ?? pr.baseref;
    const method = chosenMethod(plan, v.method);
    const queued = record == null ? queueItem(queueRun, pr.number) : null;
    // A group merge that runs into this base: the PRs of the run have no merge here, any other PR asks first (#2318,
    // FR-REV-026 AC15, #943). From a Reviews row the card has asked already; in a Review tab the window asks.
    const held = record == null && queued == null ? groupHoldOf(queueRun, pr.number) : null;
    const asks = held === "held" && model.host.inTab;
    const enabled =
        canClickMerge(plan, v.override, state?.merge, method) &&
        record == null &&
        v.clicked == null &&
        queued == null &&
        held !== "in";
    const disabledReason = mergeDisabledReason(plan, v.override, state?.merge, method);
    const rebaseAsked = model.host.rebase?.asked() ?? null;
    const rebase = rebaseOffered({
        plan,
        method,
        override: v.override,
        record,
        locked: v.clicked != null,
        queued: queued != null,
        held: held != null,
        asked: rebaseAsked != null || v.rebase?.phase === "asked" || v.rebase?.phase === "asking",
        available: model.canRebase(),
    });
    const cleanup: ReviewCleanupResult = record != null ? mergeCleanup(record, state?.cleanup) : null;
    const steps = buildValidateSteps(t, { plan, record, cleanup, headref: pr.headref, baseref, method });
    const locked = record != null || v.clicked != null || queued != null;
    const repair = releaseRepairText(record, baseref);
    // Built on an open PR (#2953): never merged alone; the sentence and the two ways out replace Merge.
    const stacked = record == null && queued == null ? stackedText(plan) : "";
    const flow: FlowState = { plan, record, queued: queued != null, clicked: v.clicked != null, chosen: v.step };
    const step = activeStep(flow);
    const cleanupInput = {
        steps,
        source: cleanup?.steps ?? plan?.cleanup ?? [],
        record,
        cleanup,
        facts: v.facts ?? null,
        baseref,
    };
    const rows = cleanupRows(t, cleanupInput);
    const outcome = cleanupOutcome(t, cleanupInput);
    const after = record == null ? afterMerge(t, plan, steps, v.facts ?? null, v.factsFailed ?? false) : null;
    const nodes = nodeViews(t, flow, mergeProblem(steps, plan, stacked !== "", v.override), rows, outcome);
    const current = nodes.find((n) => n.current);
    const heading = rows != null ? cleanupHeading(rows, outcome?.notRun) : "running";
    const rebaseSaid = rebaseLineOf(t, word, v.rebase, rebaseAsked);
    const footer = footerKind(step, flow, cleanup);
    const cleanupEnded = cleanup?.endedat;
    // Merged from a Reviews row (#707): closing the window loses nothing, so a press outside is Done.
    const backdropDone = !model.host.inTab && mergedFooter(record, cleanup) != null;

    // The step is what the developer is looking at, so the keyboard is on its heading: when the window opens, when they
    // move to another step, and when the button that held it goes away or waits. Left alone, the dialog hands the focus
    // to the first button of the footer, which draws a ring on Assisted review or Back, or lands on Stop waiting, a
    // button that stops something. A layout effect, so it runs before the dialog looks for a button.
    const seen = useRef<FocusMoment>(null);
    const busy = v.loading || v.rebase?.phase === "asking";
    useLayoutEffect(() => {
        const before = seen.current;
        const now: FocusMoment = { step, footer, busy };
        seen.current = now;
        const active = document.activeElement;
        const adrift = active == null || active === document.body || active.closest("[data-dialog-buttons]") != null;
        if (headingTakesFocus(before, now, adrift)) {
            headingRef.current?.focus({ preventScroll: true });
        }
    }, [step, footer, busy]);
    // What the cleanup says of the ticket is read again once it ends while the window is open: never on a timer, and
    // never on a window that opened on a cleanup that ended already, which read the facts in opening.
    const sawRunning = useRef(false);
    const running = record != null && !cleanupEnded;
    useEffect(() => {
        if (running) {
            sawRunning.current = true;
            return;
        }
        if (factsReadAfterCleanup(sawRunning.current, cleanupEnded)) {
            sawRunning.current = false;
            fireAndForget(() => model.loadFacts());
        }
    }, [running, cleanupEnded, model]);
    // The explanation is written in the interface's language: when it changes while the window is open, it is read again.
    useEffect(() => {
        model.languageChanged(locale);
    }, [model, locale]);

    const explainOn = useExplanationsOn();
    const explanation = buildExplanation(t, {
        prNumber: pr.number,
        prTitle: pr.title ?? "",
        prOwnTitle: model.host.panel?.title,
        prUrl: pr.url,
        headref: pr.headref,
        facts: v.facts ?? null,
        explanation: v.explanation ?? null,
        headoid: model.explanationHint().headoid,
        agent: model.host.panel?.agent,
        panel: model.host.panel?.ticket,
        family: model.host.panel?.family,
        canAsk: model.canExplain(),
        explainOn,
        language: languageNameInSentence(locale),
    });

    // The window's one live region: the step, and what changes in it (the explanation being written, the merge's state,
    // the cleanup's heading, the rebase asked), so a screen reader hears one voice instead of three.
    const spoken =
        step === "explain"
            ? (explanation.note?.text ?? "")
            : step === "cleanup" && rows != null
              ? t(`review.validate.cleanupHeading.${heading}`)
              : record != null
                ? (steps.find((s) => s.id === "merge")?.lines[0] ?? "")
                : (rebaseSaid?.text ?? "");

    return (
        <DialogFrame
            role="review-validate"
            onEscape={v.open ? () => model.closeValidate() : undefined}
            title={t("review.validate.title", { number: pr.number })}
            widthClass="w-[640px]"
            trapFocus
            onBackdrop={backdropDone ? () => model.closeValidate() : undefined}
            belowSubtitle={<WindowStepper nodes={nodes} active={step} onGo={(id) => model.setStep(id)} />}
            buttons={
                <SheetButtons
                    model={model}
                    footer={footer}
                    plan={plan}
                    record={record}
                    cleanup={cleanup}
                    heading={heading}
                    method={method}
                    enabled={enabled}
                    disabledReason={disabledReason}
                    loading={v.loading}
                    queued={queued}
                    asks={asks}
                    rebase={rebase}
                    stacked={stacked !== ""}
                />
            }
        >
            <div
                className="@container flex min-h-[318px] flex-col gap-3 px-3 py-2.5"
                data-testid="validate-plan"
                data-step={step}
            >
                {v.error ? (
                    <Callout tone="danger" compact flat className="break-words" data-testid="validate-error">
                        {validateErrorText(v.error)}
                    </Callout>
                ) : null}
                {step === "explain" ? (
                    <ExplainStep
                        view={explanation}
                        factsFailed={v.factsFailed ?? false}
                        techOpen={tech.open}
                        onTech={tech.setOpen}
                        onFile={model.host.showFile != null ? (path) => fireAndForget(() => model.showFile(path)) : undefined}
                        onExplain={
                            model.canExplain()
                                ? () => fireAndForget(() => model.askExplanation(locale))
                                : undefined
                        }
                        explaining={v.explaining ?? false}
                        headingRef={headingRef}
                    />
                ) : null}
                {step === "merge" ? (
                    <MergeStep
                        model={model}
                        headref={plan?.headref ?? pr.headref}
                        baseref={baseref}
                        plan={plan}
                        record={record}
                        method={method}
                        override={v.override}
                        locked={locked}
                        confirms={needsConfirmation(plan, method)}
                        overrideText={overrideText(plan, method)}
                        checks={steps.find((s) => s.id === "checks")}
                        merge={steps.find((s) => s.id === "merge")}
                        notes={planNotes(t, plan, baseref, method)}
                        stacked={stacked}
                        held={held}
                        queued={queued}
                        queueText={
                            queued != null
                                ? t("review.validate.queued", {
                                      base: baseref,
                                      place: batchRowMark(queueRun, pr.number)?.label ?? "",
                                  })
                                : ""
                        }
                        queueStep={queued != null ? batchStepText(queueRun, queued) : ""}
                        whenGreen={queuesOnClick(plan)}
                        reason={
                            plan != null && !plan.canmerge && !stacked
                                ? (() => {
                                      const waiting = mergeWaitingText(plan, state?.merge);
                                      return {
                                          text: waiting || t("review.validate.mergeDisabled", { reason: disabledReason }),
                                          waiting: !!waiting,
                                      };
                                  })()
                                : null
                        }
                        rebaseSaid={rebaseSaid}
                        after={after}
                        headingRef={headingRef}
                    />
                ) : null}
                {step === "cleanup" && rows != null ? (
                    <CleanupStep
                        rows={rows}
                        heading={heading}
                        outcome={outcome}
                        kept={{
                            steps: [
                                cleanup?.steps?.find(
                                    (s) => s.id === "review-worktree" && (s.code === "kept" || s.code === "inuse")
                                ),
                                cleanupNeedsConfirmation(cleanup?.steps),
                                ...cleanupLeftovers(cleanup?.steps),
                            ],
                            busy: v.confirming,
                            onRemove: (s) => fireAndForget(() => model.removeKeptWorktree(s)),
                            onRemoveLeftover: (s) => fireAndForget(() => model.removeLeftover(s)),
                        }}
                        onStartAgent={(other) =>
                            ReviewsModel.getInstance().startCleanupAgent(
                                pr.dir,
                                pr.repo,
                                cleanup?.base || baseref,
                                other,
                                pr.number
                            )
                        }
                        headingRef={headingRef}
                    />
                ) : null}
                {repair ? (
                    <Callout tone="warning" compact flat plain data-testid="validate-release-repair">
                        {repair}
                    </Callout>
                ) : null}
                <div className="sr-only" role="status" aria-live="polite" data-testid="validate-announce">
                    {[current ? `${current.label}. ${current.stateText}` : "", spoken].filter((s) => s !== "").join(". ")}
                </div>
            </div>
        </DialogFrame>
    );
}

type ButtonsProps = {
    asks: boolean;
    rebase: boolean;
    stacked: boolean;
    model: ReviewValidateModel;
    footer: FooterKind;
    plan: ReviewMergePlan;
    record: ReviewMergeRecord;
    cleanup: ReviewCleanupResult;
    heading: CleanupHeading;
    method: ReviewMergeMethod;
    enabled: boolean;
    disabledReason: string;
    loading: boolean;
    queued: BatchItem;
};

function CloseButton({ model }: { model: ReviewValidateModel }) {
    const t = useT();
    return (
        <MoltenButton variant="secondary" type="button" className={FooterFit} onClick={() => model.closeValidate()}>
            {t("common.close")}
        </MoltenButton>
    );
}

// The merge goes on in the background: closing the window loses nothing, and the footer says so (AC9).
function KeepGoing() {
    const t = useT();
    return (
        <span className="mr-auto self-center text-12 text-muted" data-testid="validate-keep-going">
            {t("review.validate.keepGoing")}
        </span>
    );
}

function ExplainButtons({ model }: { model: ReviewValidateModel }) {
    const t = useT();
    return (
        <>
            {model.host.assistedReview != null ? (
                <MoltenButton
                    variant="secondary"
                    type="button"
                    className={cn(FooterFit, "mr-auto flex items-center gap-1.5")}
                    data-tip={t("review.validate.assistTitle")}
                    onClick={() => fireAndForget(() => model.assistedReview())}
                    data-testid="validate-assist"
                >
                    <Code className="h-3.5 w-3.5" aria-hidden />
                    {t("review.validate.assist")}
                </MoltenButton>
            ) : null}
            <MoltenButton variant="secondary" type="button" className={FooterFit} onClick={() => model.closeValidate()}>
                {t("common.cancel")}
            </MoltenButton>
            <MoltenButton
                variant="primary"
                type="button"
                className={cn(FooterFitPrimary, "flex items-center gap-1.5")}
                onClick={() => model.setStep("merge")}
                data-testid="validate-continue"
            >
                {t("review.validate.continue")}
                <ArrowRight className="h-3.5 w-3.5" aria-hidden />
            </MoltenButton>
        </>
    );
}

function SheetButtons(props: ButtonsProps) {
    const {
        model,
        footer,
        plan,
        method,
        record,
        cleanup,
        heading,
        enabled,
        disabledReason,
        loading,
        queued,
        asks,
        stacked,
        rebase,
    } = props;
    const t = useT();
    if (footer === "explain") {
        return <ExplainButtons model={model} />;
    }
    if (footer === "queued" && queued != null) {
        return (
            <>
                <KeepGoing />
                {canWithdraw(queued) ? (
                    <MoltenButton
                        variant="secondary"
                        type="button"
                        className={FooterFit}
                        onClick={() => fireAndForget(() => model.withdraw())}
                        data-tip={t("reviews.batch.withdrawTitle", { number: queued.number })}
                        data-testid="validate-withdraw"
                    >
                        {t("reviews.batch.withdraw")}
                    </MoltenButton>
                ) : null}
                <CloseButton model={model} />
            </>
        );
    }
    if (footer === "headmoved") {
        return (
            <>
                <CloseButton model={model} />
                <MoltenButton
                    variant="primary"
                    type="button"
                    className={FooterFitPrimary}
                    onClick={() => fireAndForget(() => model.reviewNewCommits())}
                    data-testid="validate-review-new"
                >
                    {t("review.validate.reviewNewCommits")}
                </MoltenButton>
            </>
        );
    }
    if (footer === "merged") {
        return <MergedFooterButtons model={model} footer={mergedFooterOfHeading(heading)} />;
    }
    if (footer === "record") {
        const running = mergeRunning(record);
        return (
            <>
                {running ? <KeepGoing /> : null}
                {canCancelMerge(record) ? (
                    <MoltenButton
                        variant="secondary"
                        type="button"
                        className={FooterFit}
                        onClick={() => fireAndForget(() => model.cancelMerge())}
                        data-testid="validate-cancel"
                    >
                        {t("review.validate.stopWaiting")}
                    </MoltenButton>
                ) : null}
                {!running && record.state !== "merged" ? (
                    <MoltenButton
                        variant="secondary"
                        type="button"
                        className={FooterFit}
                        onClick={() => fireAndForget(() => model.openValidate("merge"))}
                        data-testid="validate-again"
                    >
                        {t("review.validate.again")}
                    </MoltenButton>
                ) : null}
                <CloseButton model={model} />
            </>
        );
    }
    return (
        <>
            <MoltenButton
                variant="secondary"
                type="button"
                className={cn(FooterFit, "mr-auto flex items-center gap-1.5")}
                onClick={() => model.setStep("explain")}
                data-testid="validate-back"
            >
                <ArrowLeft className="h-3.5 w-3.5" aria-hidden />
                {t("review.validate.back")}
            </MoltenButton>
            <MoltenButton
                variant="secondary"
                type="button"
                className={cn(FooterFit, "flex items-center gap-1.5")}
                disabled={loading}
                onClick={() => fireAndForget(() => model.loadPlan())}
                data-tip={t("review.validate.recheckTitle")}
                data-testid="validate-recheck"
            >
                <RefreshCw className="h-3 w-3 shrink-0" aria-hidden />
                {t("review.validate.recheck")}
            </MoltenButton>
            <MoltenButton variant="secondary" type="button" className={FooterFit} onClick={() => model.closeValidate()}>
                {asks ? t("reviews.card.confirm.waitForRun") : t("common.cancel")}
            </MoltenButton>
            {rebase ? (
                <MoltenButton
                    variant="secondary"
                    type="button"
                    className={FooterFit}
                    {...pressProps("rebase", () => fireAndForget(() => model.askRebase()))}
                    data-tip={t("reviews.rebase.buttonTitle", { base: plan?.baseref, branch: plan?.headref })}
                    data-testid="validate-rebase"
                >
                    {t("review.validate.rebaseWithAgent")}
                </MoltenButton>
            ) : null}
            {stacked ? (
                <StackedWaysOut model={model} plan={plan} />
            ) : (
                <MoltenButton
                    variant="primary"
                    type="button"
                    className={cn(FooterFitPrimary, "flex items-center gap-1.5")}
                    disabled={!enabled}
                    data-tip={
                        !enabled
                            ? disabledReason
                            : queuesOnClick(plan)
                              ? t("review.validate.whenGreenTitle", { oid: shortOid(plan?.headoid) })
                              : t("review.validate.mergeTitle", { oid: shortOid(plan?.headoid) })
                    }
                    {...pressProps("merge", () => fireAndForget(() => model.merge()))}
                    data-testid="validate-merge"
                >
                    <GitMerge className="h-3.5 w-3.5" aria-hidden />
                    {asks ? t("reviews.card.confirm.mergeAnyway") : mergeButtonLabel(plan, method)}
                </MoltenButton>
            )}
        </>
    );
}

// The two ways out of a PR built on an open one (#2953): open that PR, or merge both in order through the group merge,
// whose confirmation shows the order; never this one alone.
export function StackedWaysOut({
    model,
    plan,
}: {
    model: Pick<ReviewValidateModel, "prAtom" | "closeValidate">;
    plan: ReviewMergePlan;
}) {
    const t = useT();
    const origin = usePanelOrigin();
    const pr = useAtomValue(model.prAtom);
    const base = stackedBases(plan)[0];
    if (pr == null || base == null) {
        return null;
    }
    return (
        <>
            <MoltenButton
                variant="secondary"
                type="button"
                className={FooterFit}
                onClick={() => {
                    model.closeValidate();
                    fireAndForget(() => ReviewsModel.getInstance().openStackedBase(pr.dir, pr.repo, base));
                }}
                data-tip={t("review.validate.stacked.openTitle", { pr: prRef(t, base.number) })}
                data-testid="validate-stacked-open"
            >
                {t("review.validate.stacked.open", { pr: prRef(t, base.number) })}
            </MoltenButton>
            <MoltenButton
                variant="primary"
                type="button"
                className={cn(FooterFitPrimary, "flex items-center gap-1.5")}
                {...pressProps("merge-both", (e: React.MouseEvent) => {
                    const from = origin(e);
                    model.closeValidate();
                    fireAndForget(() => ReviewsModel.getInstance().askGroupMerge(pr.dir, stackedGroup(plan), from));
                })}
                data-tip={t("review.validate.stacked.mergeTitle", { base: plan.baseref })}
                data-testid="validate-stacked-merge"
            >
                <GitMerge className="h-3.5 w-3.5" aria-hidden />
                {stackedMergeLabel(plan)}
            </MoltenButton>
        </>
    );
}
