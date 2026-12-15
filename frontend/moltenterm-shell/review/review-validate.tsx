// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Validate (FR-REV-012, DS-REV-010): the Review tab's header button and its sheet. The sheet is a stepper in the order
// things happen (#672): before the merge it is the plan, each step saying what it will do, bound to the head it read;
// Merge is the only way to start it (NFR-REV-003), and the merge's progress and the cleanup's outcome then fill the same
// steps from the review store.

import { cn, fireAndForget } from "@/util/util";
import { useAtomValue } from "jotai";
import { useEffect } from "react";
import { DialogFrame } from "../dialog-frame";
import { useT } from "../i18n/i18n";
import { usePanelOrigin } from "../panel-cta";
import { useBatchRun } from "../reviews/reviews-batch-client";
import {
    BatchItem,
    batchRowMark,
    batchStepText,
    canWithdraw,
    groupHoldOf,
    queueItem,
} from "../reviews/reviews-batch-model";
import { ReviewsModel } from "../reviews/reviews-store";
import { MoltenButton } from "../suite/button";
import { Callout } from "../suite/labels";
import { DominoLoader } from "../suite/suite";
import { MergeMethodPicker } from "./merge-method-picker";
import { cleanupLeftovers, cleanupNeedsConfirmation, ReviewCleanupResult } from "./review-cleanup";
import { ReviewMergeMethod, ReviewMergePlan, ReviewMergeRecord } from "./review-client";
import { mergedFooter } from "./review-done";
import { MergedFooterButtons } from "./review-done-view";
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
    releaseMethodNote,
    releaseRepairText,
    sheetRecord,
    stackedBases,
    stackedGroup,
    stackedMergeLabel,
    stackedText,
    validateErrorText,
} from "./review-merge";
import { shortOid } from "./review-model";
import { buildValidateSteps } from "./review-stepper";
import { ValidateStepper } from "./review-stepper-view";
import { DraftActions } from "./review-tab-draft";
import { ReviewTabModel } from "./review-tab-model";
import { ReviewValidateModel } from "./review-validate-model";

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
    const t = useT();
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
    const plan = v.plan;
    // Reopened from the Validated state (#686), the sheet shows the merge as the store has it.
    const record = v.result ? (state?.merge ?? null) : sheetRecord(state?.merge, v.clicked ?? null);
    const baseref = plan?.baseref ?? pr.baseref;
    const method = chosenMethod(plan, v.method);
    const queued = record == null ? queueItem(queueRun, pr.number) : null;
    // A group merge that runs into this base: the PRs of the run have no merge here, any other PR asks first (#2318,
    // FR-REV-026 AC15, #943). From a Reviews row the card has asked already; in a Review tab the sheet asks.
    const held = record == null && queued == null ? groupHoldOf(queueRun, pr.number) : null;
    const asks = held === "held" && model.host.inTab;
    const enabled =
        canClickMerge(plan, v.override, state?.merge, method) &&
        record == null &&
        v.clicked == null &&
        queued == null &&
        held !== "in";
    const disabledReason = mergeDisabledReason(plan, v.override, state?.merge, method);
    const repair = releaseRepairText(record, baseref);
    const waitingText = mergeWaitingText(plan, state?.merge);
    const cleanup: ReviewCleanupResult = record != null ? mergeCleanup(record, state?.cleanup) : null;
    const steps = buildValidateSteps(t, { plan, record, cleanup, headref: pr.headref, baseref, method });
    const locked = record != null || v.clicked != null || queued != null;
    const keptAgent = cleanupNeedsConfirmation(cleanup?.steps);
    const keptReview = cleanup?.steps?.find(
        (s) => s.id === "review-worktree" && (s.code === "kept" || s.code === "inuse")
    );
    const confirms = needsConfirmation(plan, method);
    // Built on an open PR (#2953): never merged alone; the sentence and the two ways out replace Merge.
    const stacked = record == null && queued == null ? stackedText(plan) : "";
    // Merged from a Reviews row (#707): closing the sheet loses nothing, so a press outside is Done.
    const backdropDone = !model.host.inTab && mergedFooter(record, cleanup) != null;
    return (
        <DialogFrame
            role="review-validate"
            onEscape={v.open ? () => model.closeValidate() : undefined}
            title={t("review.validate.title", { number: pr.number })}
            subtitle={t("review.validate.subtitle", { head: pr.headref, base: baseref })}
            widthClass="w-[640px]"
            trapFocus
            suite
            onBackdrop={backdropDone ? () => model.closeValidate() : undefined}
            buttons={
                <SheetButtons
                    model={model}
                    plan={plan}
                    record={record}
                    cleanup={cleanup}
                    method={method}
                    enabled={enabled}
                    disabledReason={disabledReason}
                    loading={v.loading}
                    queued={queued}
                    asks={asks}
                    stacked={stacked !== ""}
                />
            }
        >
            <div className="flex flex-col gap-3 pt-4" data-testid="validate-plan">
                {v.error ? (
                    <Callout tone="danger" compact className="break-words" data-testid="validate-error">
                        {validateErrorText(v.error)}
                    </Callout>
                ) : null}
                <ValidateStepper
                    steps={steps}
                    mergeTop={
                        !locked && (plan?.methods?.length ?? 0) > 0 ? (
                            <MergeMethodPicker
                                methods={plan.methods}
                                defaultMethod={plan.method}
                                method={method}
                                refused={plan.methodrefused}
                                queue={plan.queue}
                                release={plan.release != null}
                                note={releaseMethodNote(plan)}
                                onSelect={(m) => model.setValidateMethod(m)}
                                testId="validate-method"
                            />
                        ) : null
                    }
                    checksExtra={
                        confirms && record == null ? (
                            <label
                                className={cn(
                                    "mt-2 flex items-start gap-2 border-l-[3px] border-warning py-1.5 pl-2.5",
                                    locked ? "opacity-60" : "cursor-pointer"
                                )}
                            >
                                <input
                                    type="checkbox"
                                    className="mt-0.5 cursor-pointer"
                                    checked={v.override}
                                    disabled={locked}
                                    onChange={(e) => model.setValidateOverride(e.target.checked)}
                                    data-testid="validate-override"
                                />
                                <span>{overrideText(plan, method)}</span>
                            </label>
                        ) : null
                    }
                    kept={{
                        steps: [keptReview, keptAgent, ...cleanupLeftovers(cleanup?.steps)],
                        busy: v.confirming,
                        onRemove: (step) => fireAndForget(() => model.removeKeptWorktree(step)),
                        onRemoveLeftover: (step) => fireAndForget(() => model.removeLeftover(step)),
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
                />
                {repair ? (
                    <Callout tone="warning" compact plain role="status" data-testid="validate-release-repair">
                        {repair}
                    </Callout>
                ) : null}
                {stacked ? (
                    <Callout tone="warning" compact plain role="status" data-testid="validate-stacked">
                        {stacked}
                    </Callout>
                ) : null}
                {held != null ? (
                    <Callout tone="warning" compact plain data-testid="validate-group-held" data-hold={held}>
                        {t(held === "in" ? "reviews.validate.inGroup" : "reviews.validate.groupRunning", {
                            base: baseref,
                        })}
                    </Callout>
                ) : null}
                {queued != null ? (
                    <Callout tone="info" compact plain data-testid="validate-queued" data-state={queued.state}>
                        <span className="font-medium text-primary">
                            {t("review.validate.queued", {
                                base: baseref,
                                place: batchRowMark(queueRun, pr.number)?.label ?? "",
                            })}
                        </span>{" "}
                        {batchStepText(queueRun, queued)}
                    </Callout>
                ) : record == null && queuesOnClick(plan) ? (
                    <div className="text-secondary" data-testid="validate-whengreen">
                        {t("review.validate.whenGreenNote", { number: pr.number, base: baseref })}
                    </div>
                ) : record == null && plan != null && !plan.canmerge && !stacked ? (
                    <div className={waitingText ? "text-secondary" : "text-danger"} data-testid="validate-reason">
                        {waitingText || t("review.validate.mergeDisabled", { reason: disabledReason })}
                    </div>
                ) : null}
            </div>
        </DialogFrame>
    );
}

function SheetButtons({
    model,
    plan,
    method,
    record,
    cleanup,
    enabled,
    disabledReason,
    loading,
    queued,
    asks,
    stacked,
}: {
    asks: boolean;
    stacked: boolean;
    model: ReviewValidateModel;
    plan: ReviewMergePlan;
    record: ReviewMergeRecord;
    cleanup: ReviewCleanupResult;
    method: ReviewMergeMethod;
    enabled: boolean;
    disabledReason: string;
    loading: boolean;
    queued: BatchItem;
}) {
    const t = useT();
    if (queued != null) {
        return (
            <>
                {canWithdraw(queued) ? (
                    <MoltenButton
                        variant="secondary"
                        type="button"
                        className="rounded-4 px-2 py-1"
                        onClick={() => fireAndForget(() => model.withdraw())}
                        data-tip={t("reviews.batch.withdrawTitle", { number: queued.number })}
                        data-testid="validate-withdraw"
                    >
                        {t("reviews.batch.withdraw")}
                    </MoltenButton>
                ) : null}
                <MoltenButton
                    variant="secondary"
                    type="button"
                    className="rounded-4 px-2 py-1"
                    onClick={() => model.closeValidate()}
                >
                    {t("common.close")}
                </MoltenButton>
            </>
        );
    }
    if (record != null && record.state === "refused" && record.refused === "headmoved") {
        return (
            <>
                <MoltenButton
                    variant="secondary"
                    type="button"
                    className="rounded-4 px-2 py-1"
                    onClick={() => model.closeValidate()}
                >
                    {t("common.close")}
                </MoltenButton>
                <MoltenButton
                    variant="primary"
                    type="button"
                    className="rounded-4 py-1"
                    onClick={() => fireAndForget(() => model.reviewNewCommits())}
                    data-testid="validate-review-new"
                >
                    {t("review.validate.reviewNewCommits")}
                </MoltenButton>
            </>
        );
    }
    const footer = mergedFooter(record, cleanup);
    if (footer != null) {
        return <MergedFooterButtons model={model} footer={footer} />;
    }
    if (record != null) {
        const ended = !mergeRunning(record);
        return (
            <>
                {canCancelMerge(record) ? (
                    <MoltenButton
                        variant="secondary"
                        type="button"
                        className="rounded-4 px-2 py-1"
                        onClick={() => fireAndForget(() => model.cancelMerge())}
                        data-testid="validate-cancel"
                    >
                        {t("review.validate.stopWaiting")}
                    </MoltenButton>
                ) : null}
                {ended && record.state !== "merged" ? (
                    <MoltenButton
                        variant="secondary"
                        type="button"
                        className="rounded-4 px-2 py-1"
                        onClick={() => fireAndForget(() => model.openValidate())}
                        data-testid="validate-again"
                    >
                        {t("review.validate.again")}
                    </MoltenButton>
                ) : null}
                <MoltenButton
                    variant="secondary"
                    type="button"
                    className="rounded-4 px-2 py-1"
                    onClick={() => model.closeValidate()}
                >
                    {t("common.close")}
                </MoltenButton>
            </>
        );
    }
    return (
        <>
            <MoltenButton
                variant="secondary"
                type="button"
                className="mr-auto rounded-4 px-2 py-1"
                disabled={loading}
                onClick={() => fireAndForget(() => model.loadPlan())}
                data-tip={t("review.validate.recheckTitle")}
                data-testid="validate-recheck"
            >
                <i className="fa fa-solid fa-rotate mr-1 text-11" />
                {t("review.validate.recheck")}
            </MoltenButton>
            <MoltenButton
                variant="secondary"
                type="button"
                className="rounded-4 px-2 py-1"
                onClick={() => model.closeValidate()}
            >
                {asks ? t("reviews.card.confirm.waitForRun") : t("common.cancel")}
            </MoltenButton>
            {stacked ? (
                <StackedWaysOut model={model} plan={plan} />
            ) : (
                <MoltenButton
                    variant="primary"
                    type="button"
                    className="flex items-center gap-1.5 rounded-4 py-1"
                    disabled={!enabled}
                    data-tip={
                        !enabled
                            ? disabledReason
                            : queuesOnClick(plan)
                              ? t("review.validate.whenGreenTitle", { oid: shortOid(plan?.headoid) })
                              : t("review.validate.mergeTitle", { oid: shortOid(plan?.headoid) })
                    }
                    onClick={() => fireAndForget(() => model.merge())}
                    data-testid="validate-merge"
                >
                    <i className="fa fa-solid fa-code-merge text-11" />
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
                className="rounded-4 px-2 py-1"
                onClick={() => {
                    model.closeValidate();
                    fireAndForget(() => ReviewsModel.getInstance().openStackedBase(pr.dir, pr.repo, base));
                }}
                data-tip={t("review.validate.stacked.openTitle", { pr: `#${base.number}` })}
                data-testid="validate-stacked-open"
            >
                {t("review.validate.stacked.open", { pr: `#${base.number}` })}
            </MoltenButton>
            <MoltenButton
                variant="primary"
                type="button"
                className="flex items-center gap-1.5 rounded-4 py-1"
                onClick={(e) => {
                    const from = origin(e);
                    model.closeValidate();
                    fireAndForget(() => ReviewsModel.getInstance().askGroupMerge(pr.dir, stackedGroup(plan), from));
                }}
                data-tip={t("review.validate.stacked.mergeTitle", { base: plan.baseref })}
                data-testid="validate-stacked-merge"
            >
                <i className="fa fa-solid fa-code-merge text-11" />
                {stackedMergeLabel(plan)}
            </MoltenButton>
        </>
    );
}
