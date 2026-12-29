// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What a pull request's row does with its main action and the rest of its menu (#1060), shared with the window a click on
// the row opens (FR-REV-040 AC-6): one hook holds the action's state (busy, confirmation, outcome, error) and runs it, one
// block draws what an action says back. The row and the window use these, so "Resume with an agent", "Fix with an agent" and
// the others have the same rule, the same confirmation and the same result wherever they are pressed.

import { cn, fireAndForget } from "@/util/util";
import { useAtomValue } from "jotai";
import { useEffect, useMemo, useState } from "react";
import { useEscape } from "../dialog-frame";
import { useT } from "../i18n/i18n";
import { Phrase, phrase, useWordPhrase } from "../i18n/phrase";
import { openWebLink } from "../open-web-link";
import { usePanelOrigin } from "../panel-cta";
import { showPanel } from "../review/review-panels";
import { MoltenButton } from "../suite/button";
import { useCardContext, useHeadStillFails } from "./reviews-agent-bar";
import type { QueuedAsk } from "./reviews-ask-queue";
import { CardAction, cardState, CardState, confirmKeysOf } from "./reviews-card-model";
import { RerunConfirm, useRerunFailed } from "./reviews-ci-actions";
import { LaunchModel } from "./reviews-launch-client";
import { launchTargetOfPr } from "./reviews-launch-model";
import { approveCommands, runLocalCiAgain } from "./reviews-local-ci";
import { MarkReadyConfirm, useMarkReady } from "./reviews-mark-ready";
import { blockersText, RebaseAsk, rebaseAskKey, RebaseOutcome, ReviewPr } from "./reviews-model";
import { QueuedAskLine } from "./reviews-queue";
import { cardInputOf } from "./reviews-sections-model";
import { settleAll, settleFromCard } from "./reviews-settle-client";
import { NoRowRun, ReviewsModel, shownError, shownOutcome } from "./reviews-store";
import type { PrTaskKind } from "./reviews-task-model";
import { stopSecurityFixOf } from "./security-fix-block-actions";

// A confirmation asked in the card before an action runs (#943: it asks, it never blocks).
export type CardConfirm = { action: CardAction; text: Phrase };

// What a primary button names on hover, when its label alone does not say it.
export function actionTitle(action: CardAction, pr: ReviewPr, name: Phrase): Phrase {
    switch (action.id) {
        case "answer":
        case "follow":
            return agentActionTitle(action, name);
        case "relaunch":
            return phrase("reviews.card.actionTitle.relaunch", { name });
        case "start-agent":
            return phrase("reviews.card.actionTitle.startAgent");
        case "resume":
            return phrase("reviews.card.actionTitle.resume", { name });
        case "rebase":
            return phrase("reviews.card.actionTitle.rebase", { base: pr.base });
        case "investigate":
            return phrase("reviews.card.actionTitle.investigate", { blockers: blockersText(pr) });
        case "approve-commands":
            return phrase("reviews.card.actionTitle.approveCommands");
        case "run-ci":
            return phrase("reviews.card.actionTitle.runCi", { branch: pr.branch });
        case "go-to-pr":
            return action.target?.title
                ? phrase("reviews.card.actionTitle.goTo", { number: action.target.number, title: action.target.title })
                : null;
        case "see-alert":
            return phrase("reviews.card.actionTitle.seeAlert");
    }
    return null;
}

// What an agent action's button names on hover (Answer, Follow), as the PR card says it.
export function agentActionTitle(action: CardAction, name: Phrase): Phrase {
    if (action.id !== "answer" && action.id !== "follow") {
        return null;
    }
    return phrase(`reviews.card.actionTitle.${action.id}`, { name });
}

export type RowActionsInput = {
    pr: ReviewPr;
    dir: string;
    repo: string;
    rebaseAsk: RebaseAsk;
    // The state the list computed for the card's section (#1061); alone (tests), the hook computes the same.
    card?: CardState;
    onAskRebase: () => Promise<RebaseOutcome>;
    onInvestigate?: () => Promise<RebaseOutcome>;
    onValidate: () => void;
    onSeeAlert?: (fingerprint: string) => void;
    // Told right before an action that takes the developer elsewhere runs (leavesWindow): the window that runs it closes.
    onLeave?: () => void;
};

export function useRowActions({
    pr,
    dir,
    repo,
    rebaseAsk,
    card: cardProp,
    onAskRebase,
    onInvestigate,
    onValidate,
    onSeeAlert,
    onLeave,
}: RowActionsInput) {
    const t = useT();
    const word = useWordPhrase();
    const ctx = useCardContext(dir);
    const input = useMemo(() => cardInputOf(pr, rebaseAsk, ctx), [pr, rebaseAsk, ctx]);
    const prTask = input.task;
    useHeadStillFails(dir, pr, input.agents, input.taskState);
    // Marking it ready from this panel is the developer's decision about the question its agent stopped on (#1876).
    const markReady = useMarkReady(dir, pr.number, repo, () =>
        fireAndForget(() => settleAll(input.agents, t("reviews.card.settled.markedReady")))
    );
    const rerun = useRerunFailed(dir, pr.number);
    const origin = usePanelOrigin();
    const model = ReviewsModel.getInstance();
    const staleLines = useAtomValue(model.staleAtom);
    // What the row and its window run and said is one state of the pull request, in the store (FR-REV-040 AC-6): the second
    // button of an action that runs is busy too, and what an action said outlives the window that ran it.
    const key = rebaseAskKey(dir, pr.number);
    const shownRun = useAtomValue(model.rowRunsAtom)[key] ?? NoRowRun;
    const { busy, task: outcomeTask } = shownRun;
    const outcome = shownOutcome(shownRun, pr.headoid);
    const error = shownError(shownRun, pr.headoid);
    useEffect(() => {
        if ((shownRun.outcome != null && outcome == null) || (shownRun.error != null && error == null)) {
            model.forgetMovedRowRun(dir, pr.number, pr.headoid);
        }
    }, [shownRun.outcome, outcome, shownRun.error, error, model, dir, pr.number, pr.headoid]);
    const [confirm, setConfirm] = useState<CardConfirm>(null);
    useEscape(confirm != null, () => setConfirm(null));
    const card: CardState = cardProp ?? cardState(input);
    const outcomeShown = outcome != null && (outcome.kind !== "asked" || outcome.note);
    const staleLine = staleLines[key];
    const ask = (id: string, kind: PrTaskKind, fn: () => Promise<RebaseOutcome>) => {
        model.runRowAsk(dir, pr, id, kind, fn);
    };
    const runPhrase = (id: string, fn: () => Promise<Phrase>) => {
        model.runRowPhrase(dir, pr, id, fn);
    };
    const clearOutcome = () => model.clearRowOutcome(dir, pr.number);
    // An action that takes the developer elsewhere runs from a row that is still there to say how it went: the window that ran
    // it closes first (leavesWindow), and a failure lands on the row. open: one that only opens something (OpeningActions) is no
    // ask of the pull request, and runs whatever the pull request runs. leave: the one that is an action of the pull request's
    // agent (open-work) waits for it, as a plain action does.
    const leave = (id: string, fn: () => Promise<Phrase | boolean | void>) => {
        model.leaveRow(dir, pr, id, () => onLeave?.(), fn);
    };
    const open = (id: string, fn: () => Promise<Phrase | boolean | void>) => {
        model.openRow(dir, pr, id, () => onLeave?.(), fn);
    };
    const run = (action: CardAction, confirmed = false) => {
        if (action.disabled != null) {
            return;
        }
        if (action.confirm != null && !confirmed && action.id !== "mark-ready") {
            setConfirm({ action, text: action.confirm });
            return;
        }
        setConfirm(null);
        switch (action.id) {
            case "answer":
            case "follow":
                open(action.id, () => showPanel(action.blockId));
                return;
            case "relaunch":
            case "start-agent":
                ask(action.id, rebaseAsk != null ? (rebaseAsk.kind ?? "rebase") : "finish", () =>
                    rebaseAsk != null
                        ? model.retryTask(dir, pr, repo, rebaseAsk.kind ?? "rebase")
                        : model.askFinish(dir, pr, repo)
                );
                return;
            case "resume":
                ask(action.id, "finish", () => model.askFinish(dir, pr, repo, true, card.lead));
                return;
            case "new-agent":
                ask(action.id, "finish", () => model.askFinish(dir, pr, repo, true));
                return;
            case "rebase":
                ask(action.id, "rebase", onAskRebase);
                return;
            case "investigate":
                if (onInvestigate != null) {
                    ask(action.id, "investigate", onInvestigate);
                }
                return;
            case "assisted-review":
                open(action.id, async () => {
                    await model.openAssistedReview(dir, pr, repo);
                });
                return;
            case "mark-ready":
                markReady.ask();
                return;
            case "validate":
                onValidate();
                return;
            case "open-work":
                leave(action.id, () => model.openAgentWork(dir, pr, repo, action.blockId));
                return;
            case "stop":
                if (!confirmed) {
                    setConfirm({
                        action,
                        text: phrase("reviewsAgents.stop.confirm", { name: card.agent?.name || prTask?.name || "" }),
                    });
                    return;
                }
                runPhrase(action.id, () => model.stopAgent(action.blockId));
                return;
            case "settle":
                runPhrase(action.id, () => settleFromCard(action.blockId, ""));
                return;
            case "rerun":
                rerun.ask();
                return;
            case "approve-commands":
                runPhrase(action.id, () => approveCommands(dir));
                return;
            case "run-ci":
                runPhrase(action.id, () => runLocalCiAgain(dir, pr.branch));
                return;
            case "launch":
                open(action.id, async () => LaunchModel.getInstance().ask(dir, launchTargetOfPr(pr)));
                return;
            case "github":
                open(action.id, () => openWebLink(pr.url));
                return;
            case "go-to-pr": {
                // #1841: the PR it waits on is a card of this panel; an issue opens on GitHub.
                const target = action.target;
                if (target?.kind === "pr") {
                    open(action.id, () => model.openReviews(dir, target.number, undefined, origin()));
                } else if (target?.url) {
                    open(action.id, () => openWebLink(target.url));
                }
                return;
            }
            case "see-alert":
                open(action.id, async () => onSeeAlert?.(action.fingerprint));
                return;
            case "stop-security-fix":
                runPhrase(action.id, () => stopSecurityFixOf(dir, action.fingerprint));
                return;
        }
    };
    const primary = card.primary;
    const primaryName =
        card.agent != null
            ? phrase("reviews.card.name", { name: card.agent.name || card.agent.parentName || "" })
            : phrase("reviews.card.name", { name: prTask?.name || "" });
    const primaryTitle =
        primary == null
            ? ""
            : primary.disabled != null
              ? word(primary.disabled)
              : word(actionTitle(primary, pr, primaryName));
    const primaryBusy =
        primary != null && (busy === primary.id || (primary.id === "mark-ready" && markReady.phase === "sending"));
    const markReadyNotes =
        primary?.id === "mark-ready"
            ? word(primary.confirm)
            : word(card.menu.find((a) => a.id === "mark-ready")?.confirm);
    return {
        input,
        card,
        model,
        busy,
        ask,
        runPhrase,
        run,
        markReady,
        markReadyNotes,
        rerun,
        confirm,
        setConfirm,
        outcome,
        outcomeShown,
        outcomeTask,
        clearOutcome,
        error,
        staleLine,
        primary,
        primaryTitle,
        primaryBusy,
    };
}

export type RowActions = ReturnType<typeof useRowActions>;

function stopRow(e: React.SyntheticEvent) {
    e.stopPropagation();
}

// What an action says back, under the row or in the window: its confirmation, the outcome of what it asked an agent, the
// head that moved, the ask a busy agent holds, and its error.
export function RowActionLines({
    actions,
    pr,
    dir,
    repo,
    queued,
}: {
    actions: RowActions;
    pr: ReviewPr;
    dir: string;
    repo: string;
    queued?: QueuedAsk;
}) {
    const t = useT();
    const word = useWordPhrase();
    const { confirm, setConfirm, run, outcome, outcomeShown, outcomeTask, clearOutcome, staleLine, error, model } =
        actions;
    return (
        <>
            <MarkReadyConfirm state={actions.markReady} notes={actions.markReadyNotes} />
            <RerunConfirm pr={pr} state={actions.rerun} />
            {confirm != null ? (
                <div
                    className="flex flex-wrap items-center gap-2 text-12 leading-4 text-secondary"
                    role="status"
                    onClick={stopRow}
                    onKeyDown={stopRow}
                    data-testid="reviews-card-confirm"
                >
                    <span className="min-w-0 flex-1">{word(confirm.text)}</span>
                    <MoltenButton
                        variant={confirm.action.id === "stop" ? "destructive" : "primary"}
                        type="button"
                        onClick={() => run(confirm.action, true)}
                        className="flex shrink-0 items-center gap-1.5 px-2.5 py-1"
                        data-testid="reviews-card-confirm-yes"
                    >
                        {confirm.action.id === "stop"
                            ? t("reviewsAgents.stop.button")
                            : t(confirmKeysOf(confirm.action).yes)}
                    </MoltenButton>
                    <MoltenButton
                        variant="secondary"
                        type="button"
                        onClick={() => setConfirm(null)}
                        className="flex shrink-0 items-center px-2 py-1"
                    >
                        {t(confirmKeysOf(confirm.action).no)}
                    </MoltenButton>
                </div>
            ) : null}
            {outcomeShown ? (
                <div
                    className={cn(
                        "flex flex-wrap items-center gap-2 text-12 leading-4",
                        outcome.kind === "failed" ? "text-danger" : "text-secondary"
                    )}
                    role="status"
                    data-testid="reviews-rebase-outcome"
                >
                    <span className="min-w-0">{word(outcome.text)}</span>
                    {outcome.busy != null && outcomeTask != null && queued == null ? (
                        <MoltenButton
                            variant="secondary"
                            type="button"
                            onClick={(e) => {
                                e.stopPropagation();
                                model.queueAsk(
                                    dir,
                                    pr,
                                    repo,
                                    outcomeTask,
                                    outcome.busy,
                                    undefined,
                                    outcomeTask === "finish" && actions.input.agentReadies
                                );
                                clearOutcome();
                            }}
                            onKeyDown={stopRow}
                            className="flex shrink-0 items-center px-2 py-1"
                            data-testid="reviews-queue-ask"
                        >
                            {t(outcomeTask === "rebase" ? "reviews.queue.ask.rebase" : "reviews.queue.ask.other", {
                                name: outcome.busy.name,
                            })}
                        </MoltenButton>
                    ) : null}
                </div>
            ) : null}
            {staleLine != null && !(outcomeShown && outcome.stale) ? (
                <div className="text-12 leading-4 text-secondary" role="status" data-testid="reviews-stale-line">
                    {word(staleLine)}
                </div>
            ) : null}
            <QueuedAskLine ask={queued} />
            {error != null ? (
                <div className="text-12 leading-4 text-danger" role="status" data-testid="reviews-card-error">
                    {word(error)}
                </div>
            ) : null}
        </>
    );
}
