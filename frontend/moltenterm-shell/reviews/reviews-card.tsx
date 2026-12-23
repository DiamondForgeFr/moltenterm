// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// A Reviews card (#1060, FR-REV-001 AC11): one computed state (reviews-card-model.ts) draws the left rail, one state
// sentence with its reason, one primary action and a "…" menu for the rest; the facts line carries what is true but
// is no state; every agent of the branch has its own line below. In the merge queue (#1062) the card carries its rank
// and its place in the order's direction, and its conflicts with the other cards; its "…" menu takes it out of the group
// merge or puts it back (#1108). Its number is its ticket's, its PR's a chip (#1108); both are links to their page
// (#1921). A click on the card, or Enter on it, opens the PR's assisted review; the card's own buttons and links keep
// their clicks and keys.

import { ContextMenuModel } from "@/app/store/contextmenu";
import { cn, fireAndForget } from "@/util/util";
import { useAtomValue } from "jotai";
import { Hourglass, LockOpen, ShieldAlert } from "lucide-react";
import { useMemo, useState } from "react";
import { useEscape } from "../dialog-frame";
import { useLocale, useT } from "../i18n/i18n";
import { Phrase, phrase, useWordPhrase } from "../i18n/phrase";
import { openWebLink } from "../open-web-link";
import { usePanelOrigin } from "../panel-cta";
import { showPanel } from "../review/review-panels";
import { StateMark, type StateMarkKind } from "../state-mark";
import { MoltenButton } from "../suite/button";
import { Tag } from "../suite/labels";
import { DominoLoader } from "../suite/suite";
import { RowAgentLine, useCardContext, useHeadStillFails } from "./reviews-agent-bar";
import type { QueuedAsk } from "./reviews-ask-queue";
import { BatchRowChip, BatchStopLine } from "./reviews-batch";
import { prUrlOf, stackedBaseOf, type BatchRowMark, type BatchStopAction } from "./reviews-batch-model";
import {
    CardAction,
    CardFact,
    CardFactTone,
    cardState,
    CardState,
    CardTag,
    CardTone,
    confirmKeysOf,
    settledPhrase,
} from "./reviews-card-model";
import { RerunConfirm, useRerunFailed } from "./reviews-ci-actions";
import { relationClass } from "./reviews-forecast";
import { LaunchCardActions } from "./reviews-launch";
import { LaunchModel } from "./reviews-launch-client";
import { launchTargetOfPr } from "./reviews-launch-model";
import { ticketLinkUrl } from "./reviews-links-model";
import { approveCommands, runLocalCiAgain } from "./reviews-local-ci";
import { MarkReadyConfirm, useMarkReady } from "./reviews-mark-ready";
import { blockersText, RebaseAsk, rebaseAskKey, RebaseOutcome, reviewHeadline, ReviewPr } from "./reviews-model";
import { NumberLink } from "./reviews-number-link";
import { MergeOrderRank } from "./reviews-order";
import { OwnerChip } from "./reviews-owners";
import type { OwnerFacts } from "./reviews-owners-model";
import { QueuedAskLine } from "./reviews-queue";
import { CardRelation, groupMergeAction } from "./reviews-queue-model";
import { RailColours } from "./reviews-rail";
import { cardInputOf } from "./reviews-sections-model";
import { settleAll, settleFromCard } from "./reviews-settle-client";
import { ReviewsModel } from "./reviews-store";
import type { PrTaskKind } from "./reviews-task-model";
import { stopSecurityFixOf } from "./security-fix-block-actions";

// The card's edge by heat (FR-SHELL-116, the theme's Integration mockup) lives in reviews-rail.tsx, which the batch merge's
// and the queue's rows share (#2753).
export { RailColours };

export const SentenceClasses: Record<CardTone, string> = {
    ready: "text-[var(--mt-state-ready)]",
    you: "text-[var(--mt-state-waiting)]",
    agent: "text-[var(--mt-state-running)]",
    broken: "text-danger",
    running: "text-secondary",
    draft: "text-secondary",
    wait: "text-secondary",
};

// The state dot's shape: the tone's state; a grey waiting card (a reviewer, nothing to do) is a hollow dot like a
// draft.
export const ToneMarks: Record<CardTone, StateMarkKind> = {
    ready: "ready",
    you: "waiting",
    agent: "running",
    broken: "blocked",
    running: "running",
    draft: "draft",
    wait: "draft",
};

const FactClasses: Record<CardFactTone, string> = {
    ok: "text-muted",
    soft: "text-[var(--mt-state-warning)]",
    bad: "text-danger",
    muted: "text-muted",
    running: "text-muted",
};

// The card's own controls keep their click and keys: the card's click opens the review.
function stopRow(e: React.SyntheticEvent) {
    e.stopPropagation();
}

// What a primary button names on hover, when its label alone does not say it.
function actionTitle(action: CardAction, pr: ReviewPr, name: Phrase): Phrase {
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

// A confirmation asked in the card before an action runs (#943: it asks, it never blocks).
type CardConfirm = { action: CardAction; text: Phrase };

// A part of a ticket card (FR-REV-037): the row is the part's own, flat, under its ticket's card, with the part's number
// (Task for a sub-ticket, PR for a pull request) and title in place of the ticket's.
export type ReviewRowPart = { kind: "task" | "pr"; number: number; url: string; title: string };

export function ReviewRow({
    part,
    pr,
    selected,
    marked,
    onSelect,
    onOpen,
    onValidate,
    onAskRebase,
    onInvestigate,
    rebaseAsk,
    dir,
    repo,
    relation,
    rank,
    queueWhy,
    waitWhy,
    groupMerge,
    onGroupMerge,
    queued,
    batchMark,
    onBatchRetry,
    onBatchLinear,
    card: cardProp,
    filled,
    owner,
    ownerByHand,
    afterFix,
    onSeeAlert,
}: {
    // The row is a part of a ticket's card, not a card of its own.
    part?: ReviewRowPart;
    // The agent that owns the work and the lead that handed it over (FR-REV-034); ownerByHand: nobody signed this one,
    // in a list where agents sign.
    owner?: OwnerFacts;
    ownerByHand?: boolean;
    // It comes after a security fix in the merge order and needs no rebase for it (FR-REV-036, queueAfterFix).
    afterFix?: Phrase;
    // "See the alert": brings the security fix block of the fingerprint into view.
    onSeeAlert?: (fingerprint: string) => void;
    // The state the list computed for the card's section (#1061).
    card?: CardState;
    // Whether the panel gives this card its one filled button (#1351, filledAction); alone, the card's state says.
    filled?: boolean;
    pr: ReviewPr;
    selected: boolean;
    marked: boolean;
    onSelect: () => void;
    onOpen: () => void;
    onValidate: () => void;
    onAskRebase: () => Promise<RebaseOutcome>;
    onInvestigate?: () => Promise<RebaseOutcome>;
    rebaseAsk: RebaseAsk;
    dir: string;
    repo: string;
    // The card's conflicts with the other cards (#1062, FR-REV-023): its facts line, and its part while a card is
    // hovered or focused.
    relation?: CardRelation;
    // Its place in the merge queue (#1062, FR-REV-024): rank, and the words in the order's direction.
    rank?: number;
    queueWhy?: Phrase;
    // Why it waits instead of being ranked (#1211): one line under its state.
    waitWhy?: Phrase;
    // Its place in the group merge (#1108): in it, taken out, or no step; the "…" menu changes it.
    groupMerge?: "in" | "out" | null;
    onGroupMerge?: (inGroup: boolean) => void;
    // A task waiting for its busy agent (FR-REV-022 AC12).
    queued?: QueuedAsk;
    // batchMark: its place in the merge queue's run.
    batchMark?: BatchRowMark;
    // onBatchRetry: Try again on the PR the queue stopped (#1871), alone; the problem, if any.
    onBatchRetry?: () => Promise<Phrase>;
    // onBatchLinear: Rebase with the agent (#2946), the PR back in the queue, made a straight line first.
    onBatchLinear?: () => Promise<Phrase>;
}) {
    const t = useT();
    useLocale();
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
    const staleLines = useAtomValue(ReviewsModel.getInstance().staleAtom);
    const [busy, setBusy] = useState<string>(null);
    const [outcome, setOutcome] = useState<RebaseOutcome>(null);
    // The task the outcome answers, for the offer to queue it for a busy agent (#1062).
    const [outcomeTask, setOutcomeTask] = useState<PrTaskKind>(null);
    const [error, setError] = useState<Phrase>(null);
    const [confirm, setConfirm] = useState<CardConfirm>(null);
    const [lastHead, setLastHead] = useState(pr.headoid);
    if (lastHead !== pr.headoid) {
        setLastHead(pr.headoid);
        // The line that says the state changed (#2145) is the card's answer to a click, and the head that moved is why.
        if (!outcome?.stale) {
            setOutcome(null);
        }
    }
    useEscape(confirm != null, () => setConfirm(null));
    // The list passes the state it sorted the card by; alone (tests), the card computes the same.
    const card: CardState = cardProp ?? cardState(input);
    const head = reviewHeadline(pr);
    const outcomeShown = outcome != null && (outcome.kind !== "asked" || outcome.note);
    const staleLine = staleLines[rebaseAskKey(dir, pr.number)];
    const ask = (id: string, kind: PrTaskKind, fn: () => Promise<RebaseOutcome>) => {
        if (busy != null) {
            return;
        }
        setBusy(id);
        setOutcome(null);
        ReviewsModel.getInstance().noteStale(rebaseAskKey(dir, pr.number), null);
        setOutcomeTask(kind);
        fireAndForget(async () => {
            try {
                setOutcome(await fn());
            } finally {
                setBusy(null);
            }
        });
    };
    const runPhrase = (id: string, fn: () => Promise<Phrase>) => {
        if (busy != null) {
            return;
        }
        setBusy(id);
        setError(null);
        fireAndForget(async () => {
            try {
                setError(await fn());
            } finally {
                setBusy(null);
            }
        });
    };
    const model = ReviewsModel.getInstance();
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
                fireAndForget(() => showPanel(action.blockId));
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
                fireAndForget(() => model.openAssistedReview(dir, pr, repo));
                return;
            case "mark-ready":
                markReady.ask();
                return;
            case "validate":
                onValidate();
                return;
            case "open-work":
                runPhrase(action.id, () => model.openAgentWork(dir, pr, repo, action.blockId));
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
                LaunchModel.getInstance().ask(dir, launchTargetOfPr(pr));
                return;
            case "github":
                fireAndForget(() => openWebLink(pr.url));
                return;
            case "go-to-pr": {
                // #1841: the PR it waits on is a card of this panel; an issue opens on GitHub.
                const target = action.target;
                if (target?.kind === "pr") {
                    fireAndForget(() => model.openReviews(dir, target.number, undefined, origin()));
                } else if (target?.url) {
                    fireAndForget(() => openWebLink(target.url));
                }
                return;
            }
            case "see-alert":
                onSeeAlert?.(action.fingerprint);
                return;
            case "stop-security-fix":
                runPhrase(action.id, () => stopSecurityFixOf(dir, action.fingerprint));
                return;
        }
    };
    const onStopAction = (action: BatchStopAction) => {
        switch (action) {
            case "retry":
                if (onBatchRetry != null) {
                    runPhrase("batch-retry", onBatchRetry);
                }
                return;
            case "rebase":
                ask("rebase", "rebase", onAskRebase);
                return;
            case "linear":
                if (onBatchLinear != null) {
                    runPhrase("batch-retry", onBatchLinear);
                }
                return;
            case "unstack": {
                // #2953: the base was closed without a merge; the agent keeps only this PR's own commits.
                const closed = stackedBaseOf(batchMark?.item);
                ask("rebase", "rebase", () => model.askRebase(dir, pr, repo, undefined, closed || undefined));
                return;
            }
            case "openbase":
                fireAndForget(() => openWebLink(prUrlOf(pr.url, stackedBaseOf(batchMark?.item))));
                return;
            case "revalidate":
            case "method":
                onValidate();
                return;
            case "ci":
                fireAndForget(() => openWebLink(`${pr.url}/checks`));
                return;
            case "github":
                fireAndForget(() => openWebLink(pr.url));
                return;
        }
    };
    const group = onGroupMerge != null ? groupMergeAction(groupMerge) : null;
    const groupItem: ContextMenuItem =
        group == null ? null : { label: t(group.labelKey), click: () => onGroupMerge(group.inGroup) };
    const openMenu = (e: React.MouseEvent) => {
        e.stopPropagation();
        const items: ContextMenuItem[] = [];
        for (const action of card.menu) {
            if (action.id === "github" && items.length > 0) {
                if (groupItem != null) {
                    items.push(groupItem);
                }
                items.push({ type: "separator" });
            }
            items.push({
                label: word(action.label),
                sublabel:
                    action.disabled != null
                        ? word(action.disabled)
                        : action.confirm != null
                          ? word(action.confirm)
                          : undefined,
                enabled: action.disabled == null,
                click: () => run(action),
            });
        }
        if (groupItem != null && !items.includes(groupItem)) {
            items.push(groupItem);
        }
        // Under the button, whether it was clicked or pressed from the keyboard (a key's click has no pointer place).
        const rect = e.currentTarget.getBoundingClientRect();
        const anchored = {
            clientX: rect.left,
            clientY: rect.bottom,
            target: e.currentTarget,
            altKey: e.altKey,
            type: e.type,
            detail: e.detail,
            stopPropagation: () => e.stopPropagation(),
            preventDefault: () => e.preventDefault(),
        } as unknown as React.MouseEvent;
        ContextMenuModel.getInstance().showContextMenu(items, anchored);
    };
    const markReadyNotes =
        card.primary?.id === "mark-ready"
            ? word(card.primary.confirm)
            : word(card.menu.find((a) => a.id === "mark-ready")?.confirm);
    const sentence = word(card.sentence);
    const status = word(card.status.line);
    const settledText = word(settledPhrase(card.settled));
    // A queued card says its place in the order where its own state gives no reason, or only the CI's.
    const queueSays = queueWhy != null && (card.why == null || card.kind === "ready" || card.kind === "ci-running");
    const why = word(queueSays ? queueWhy : card.why);
    const wait = word(waitWhy);
    const primary = card.primary;
    // Every Validate looks the same (developer decision 2026-10-25, #1108): the suggested order is a proposal for the
    // group merge, never a constraint on which PR to validate first.
    const molten = card.molten && filled !== false;
    const relationFact = word(relation?.fact);
    const relationTag = word(relation?.tag);
    const afterFixFact = word(afterFix);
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
    // A card that asks nothing says where taking it over lives (#1085): the menu, Mark ready first.
    const moreTitle =
        primary == null && card.menu.some((a) => a.id === "mark-ready")
            ? t("reviews.card.moreTakeOver")
            : t("reviews.card.more");
    const facts: CardFact[] = card.facts;
    return (
        <div
            role="listitem"
            tabIndex={0}
            data-pr={pr.number}
            data-state={card.kind}
            data-tone={card.tone}
            data-turn={card.turn}
            data-works={card.motion || undefined}
            aria-label={[
                rank != null ? t("reviews.order.rankTitle", { rank }) : "",
                part != null
                    ? `${t(part.kind === "task" ? "reviews.words.task" : "reviews.words.pr", { number: part.number })}: ${part.title}`
                    : head.ticket
                      ? t("reviews.aria.ticket", { ticket: head.ticket, title: head.title })
                      : head.title,
                t("reviews.aria.pr", { number: pr.number }),
                pr.draft ? t("reviews.card.draftTag") : "",
                why ? `${sentence} · ${why}` : sentence,
                status,
                ...facts.map((f) => word(f.text)),
                relationFact,
                relationTag,
                afterFixFact,
                ...card.tags.map((tag) => word(tag.text)),
            ]
                .filter(Boolean)
                .join(", ")}
            aria-current={selected || undefined}
            onClick={() => {
                onSelect();
                onOpen();
            }}
            onFocus={onSelect}
            className={cn(
                "group relative flex cursor-pointer flex-col gap-1 outline-none hover:bg-hover focus-visible:bg-hover",
                part == null ? "px-4 py-2.5" : "py-[7px]",
                selected && "bg-hover/60",
                marked && "ring-2 ring-accent/70 ring-inset",
                relationClass(relation?.role)
            )}
            data-relation={relation?.role || undefined}
            data-part={part != null ? `${part.kind}:${part.number}` : undefined}
        >
            {part == null ? (
                <span
                    className="absolute inset-y-0 left-0 w-[3px]"
                    style={{ background: RailColours[card.tone] }}
                    aria-hidden
                    data-testid="reviews-card-rail"
                />
            ) : null}
            <div className={cn("flex items-start justify-between", part == null ? "gap-3" : "gap-2.5")}>
                {part != null ? (
                    <StateMark kind={ToneMarks[card.tone]} className="mt-[5px] shrink-0" testId="reviews-card-dot" />
                ) : null}
                <div className="flex min-w-0 flex-1 flex-col gap-1">
                    <div
                        className={cn(
                            "flex min-w-0 items-center gap-1.5 font-medium",
                            part == null ? "text-13 leading-5" : "text-12 leading-[17px]"
                        )}
                    >
                        <MergeOrderRank rank={rank} />
                        {/* One number per card (#1108): the ticket, else the PR's; beside a ticket the PR's number is a
                            muted fact (#1351). Each opens its page (#1921). A word stands before it (FR-REV-037 AC8). */}
                        {part != null ? (
                            <NumberLink
                                kind={part.kind === "task" ? "ticket" : "pr"}
                                number={part.number}
                                url={part.url}
                                className="shrink-0 font-normal text-muted"
                                testId="reviews-card-number"
                            >
                                {t(part.kind === "task" ? "reviews.words.task" : "reviews.words.pr", {
                                    number: part.number,
                                })}
                            </NumberLink>
                        ) : head.ticket ? (
                            <NumberLink
                                kind="ticket"
                                number={pr.ticket}
                                url={ticketLinkUrl(pr.ticket, pr.ticketurl, pr.url)}
                                className="shrink-0 font-normal text-muted"
                                testId="reviews-card-number"
                            >
                                {t("reviews.words.ticket", { number: pr.ticket })}
                            </NumberLink>
                        ) : (
                            <NumberLink
                                kind="pr"
                                number={pr.number}
                                url={pr.url}
                                className="shrink-0 font-normal text-muted"
                                testId="reviews-card-number"
                            >
                                {t("reviews.words.pr", { number: pr.number })}
                            </NumberLink>
                        )}
                        <span
                            className="min-w-0 truncate"
                            data-tip={t("reviews.card.prChipTitle", { number: pr.number, branch: pr.branch })}
                        >
                            {part != null ? part.title : head.title}
                        </span>
                        {pr.draft && part == null ? (
                            <Tag data-tip={t("reviews.card.draftTagTitle")} data-testid="reviews-draft-tag">
                                {t("reviews.card.draftTag")}
                            </Tag>
                        ) : null}
                        {relationTag ? (
                            <Tag tone="warning" data-testid="reviews-conflict-tag">
                                {relationTag}
                            </Tag>
                        ) : null}
                        {card.tags.map((tag) => (
                            <SecurityTag key={tag.id} tag={tag} />
                        ))}
                        <span className="ml-auto" />
                        <OwnerChip owner={owner} byHand={ownerByHand} />
                    </div>
                    <CardStateLine
                        tone={card.tone}
                        sentence={sentence}
                        why={why}
                        working={false}
                        bare={part != null}
                        wrap={
                            card.kind === "security-blocked" ||
                            card.kind === "security-alert" ||
                            card.kind === "fix-held"
                        }
                    />
                    {part == null || card.status.running ? (
                        <CardStatusLine
                            running={card.status.running}
                            moving={card.motion === "state"}
                            waiting={
                                (card.kind === "security-blocked" || card.kind === "fix-held") && !card.status.running
                            }
                            text={status}
                        />
                    ) : null}
                    {wait ? (
                        <div
                            className="flex min-w-0 items-center gap-1.5 text-11 leading-4 text-secondary"
                            data-testid="reviews-card-wait"
                        >
                            <i className="fa fa-solid fa-hourglass-half text-10 text-muted" aria-hidden />
                            <span className="min-w-0 truncate" data-tip={wait}>
                                {wait}
                            </span>
                        </div>
                    ) : null}
                    <div
                        className="relative flex min-h-4 flex-wrap items-center gap-x-3 gap-y-1 text-11 leading-4"
                        data-testid="reviews-card-facts"
                    >
                        {head.ticket || part != null ? (
                            <NumberLink
                                kind="pr"
                                number={pr.number}
                                url={pr.url}
                                className="shrink-0 whitespace-nowrap text-muted tabular-nums"
                                title={t("reviews.card.prChipTitle", { number: pr.number, branch: pr.branch })}
                                testId="reviews-card-pr"
                            >
                                {t(pr.draft && part != null ? "reviews.part.prDraft" : "reviews.card.prChip", {
                                    number: pr.number,
                                })}
                            </NumberLink>
                        ) : null}
                        {facts.map((f) => (
                            <CardFactView key={f.id} fact={f} pr={pr} />
                        ))}
                        {relationFact ? (
                            <span
                                className="inline-flex min-w-0 items-center gap-1 text-[var(--mt-state-warning)]"
                                data-testid="reviews-fact-conflicts-with"
                            >
                                <i className="fa fa-solid fa-code-merge text-10" aria-hidden />
                                <span className="min-w-0 truncate" data-tip={relationFact}>
                                    {relationFact}
                                </span>
                            </span>
                        ) : null}
                        {afterFixFact ? (
                            <span className="whitespace-nowrap text-muted" data-testid="reviews-fact-after-fix">
                                {afterFixFact}
                            </span>
                        ) : null}
                        <BatchRowChip mark={batchMark} />
                        <LaunchCardActions dir={dir} target={launchTargetOfPr(pr)} runningOnly />
                    </div>
                    <BatchStopLine
                        mark={batchMark}
                        number={pr.ticket || pr.number}
                        base={pr.base}
                        busy={
                            busy === "batch-retry" ||
                            (["rebase", "unstack"].includes(batchMark?.stop?.action) && busy === "rebase")
                        }
                        onAction={onStopAction}
                        onOpenLink={(url) => fireAndForget(() => openWebLink(url))}
                    />
                    {card.history ? (
                        <div className="text-11 leading-4 text-muted" data-testid="reviews-card-history">
                            {word(card.history)}
                        </div>
                    ) : null}
                    {settledText ? (
                        <div
                            className="min-w-0 truncate text-11 leading-4 text-muted"
                            data-tip={settledText}
                            data-testid="reviews-card-settled"
                        >
                            {settledText}
                        </div>
                    ) : null}
                </div>
                <div className="flex shrink-0 items-center gap-1">
                    {primary != null ? (
                        <CardPrimaryButton
                            primary={primary}
                            molten={molten}
                            title={primaryTitle}
                            busy={primaryBusy}
                            onRun={() => run(primary)}
                        />
                    ) : null}
                    <MoltenButton
                        variant="icon"
                        type="button"
                        onClick={openMenu}
                        onKeyDown={stopRow}
                        aria-haspopup="menu"
                        aria-label={t("reviews.card.moreTitle", { number: pr.number })}
                        data-tip={moreTitle}
                        className="h-[26px] w-[26px]"
                        data-testid="reviews-card-more"
                    >
                        <i className="fa fa-solid fa-ellipsis text-12" aria-hidden />
                    </MoltenButton>
                </div>
            </div>
            <MarkReadyConfirm state={markReady} notes={markReadyNotes} />
            <RerunConfirm pr={pr} state={rerun} />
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
                                    outcomeTask === "finish" && input.agentReadies
                                );
                                setOutcome(null);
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
            {/* Last: the agent lines dock at the card's bottom edge (-mb-2.5), anything after them lands below. */}
            <RowAgentLine
                dir={dir}
                pr={pr}
                task={rebaseAsk}
                hideGone
                onOpenWork={(blockId) => model.openAgentWork(dir, pr, repo, blockId)}
                onStop={(blockId) => model.stopAgent(blockId)}
            />
        </div>
    );
}

// The card's state line: its dot (or the dominoes while something works, #1085), its sentence and its reason. A
// Leftovers card whose owner was asked draws the same (#1143).
export function CardStateLine({
    tone,
    sentence,
    why,
    working,
    bare,
    wrap,
}: {
    tone: CardTone;
    sentence: string;
    why: string;
    working: boolean;
    // A part of a ticket's card carries its mark at the left of the row: the line has none of its own.
    bare?: boolean;
    // The line runs over as many lines as it needs, instead of one cut short: a security block's reason (FR-REV-036) is
    // long, and is what the card is about.
    wrap?: boolean;
}) {
    return (
        <div
            className={cn("flex min-w-0 items-baseline gap-1.5 text-12 leading-4 font-medium", SentenceClasses[tone])}
            data-testid="reviews-card-state"
        >
            {/* Something works and nothing is the developer's (#1085): the dominoes, unless an agent line of the card
                already shows them. */}
            {working ? (
                <span className="-mx-1 inline-flex shrink-0 scale-75 self-center" data-testid="reviews-card-working">
                    <DominoLoader />
                </span>
            ) : bare ? null : (
                <StateMark kind={ToneMarks[tone]} className="self-center" testId="reviews-card-dot" />
            )}
            <span className={cn("min-w-0", !wrap && "truncate")} data-tip={why ? `${sentence} · ${why}` : sentence}>
                {sentence}
                {why ? <span className="font-normal text-secondary"> · {why}</span> : null}
            </span>
        </div>
    );
}

// The card's status line (#1876, FR-REV-001 AC17): what runs on the PR now, with the dominoes beside it while nothing
// else of the card moves, or "Nothing runs" and why, still. It is always there, so a card never reads idle while a check
// runs, nor busy when nothing does.
export function CardStatusLine({
    running,
    moving,
    waiting,
    text,
}: {
    running: boolean;
    moving: boolean;
    // Nothing runs and nothing is the developer's: the card waits for something else (a security fix, FR-REV-036 AC15).
    waiting?: boolean;
    text: string;
}) {
    return (
        <div
            className={cn(
                "flex min-w-0 items-center gap-1.5 text-11 leading-4",
                running ? "text-secondary" : "text-muted"
            )}
            data-testid="reviews-card-status"
            data-running={running || undefined}
        >
            {moving ? (
                <span className="-mx-1 inline-flex shrink-0 scale-75" data-testid="reviews-card-working">
                    <DominoLoader />
                </span>
            ) : null}
            {waiting ? <Hourglass size={12} className="shrink-0" strokeWidth={2} aria-hidden /> : null}
            <span className="min-w-0 truncate" data-tip={text}>
                {text}
            </span>
        </div>
    );
}

// A security tag after the card's title (FR-REV-036 AC15): the alert or the fix its failed scan belongs to in the heat of a
// blocked card, what a fix's merge unblocks in the patina of what can move forward. The words say it, the colour only
// repeats it.
function SecurityTag({ tag }: { tag: CardTag }) {
    const word = useWordPhrase();
    const Icon = tag.id === "unblocks" ? LockOpen : ShieldAlert;
    return (
        <Tag
            tone={tag.tone === "good" ? "success" : "danger"}
            icon={Icon}
            data-tip={word(tag.title) || undefined}
            data-testid={`reviews-tag-${tag.id}`}
        >
            {word(tag.text)}
        </Tag>
    );
}

// The card's one primary action: molten when it is the developer's move now, calm otherwise, the calm look with its
// reason when refused. A Leftovers card whose owner was asked uses the same button (#1143): Answer {name}, Follow {name}.
export function CardPrimaryButton({
    primary,
    molten,
    title,
    busy,
    onRun,
}: {
    primary: CardAction;
    molten: boolean;
    title: string;
    busy: boolean;
    onRun: () => void;
}) {
    const word = useWordPhrase();
    const disabled = primary.disabled != null;
    const filled = molten && !disabled;
    return (
        <MoltenButton
            variant={filled ? "primary" : "secondary"}
            type="button"
            onClick={(e) => {
                e.stopPropagation();
                onRun();
            }}
            onKeyDown={stopRow}
            aria-disabled={disabled ? true : undefined}
            aria-busy={busy || undefined}
            className={cn(
                "flex h-[26px] shrink-0 items-center gap-1.5 px-2.5 py-0",
                !filled && "whitespace-nowrap",
                disabled && "aria-disabled:opacity-50"
            )}
            data-tip={title || undefined}
            data-testid="reviews-card-primary"
            data-action={primary.id}
            data-molten={molten || undefined}
        >
            {busy ? <DominoLoader /> : null}
            {word(primary.label)}
        </MoltenButton>
    );
}

// What an agent action's button names on hover (Answer, Follow), as the PR card says it.
export function agentActionTitle(action: CardAction, name: Phrase): Phrase {
    if (action.id !== "answer" && action.id !== "follow") {
        return null;
    }
    return phrase(`reviews.card.actionTitle.${action.id}`, { name });
}

// One fact; the test report opens where it was posted.
function CardFactView({ fact, pr }: { fact: CardFact; pr: ReviewPr }) {
    const word = useWordPhrase();
    const text = word(fact.text);
    const mark =
        fact.tone === "ok" ? (
            <i className="text-success not-italic" aria-hidden>
                ✓
            </i>
        ) : fact.tone === "running" ? (
            <i className="fa fa-regular fa-clock text-10" aria-hidden data-testid="reviews-fact-running-mark" />
        ) : null;
    if (fact.id === "report" && pr.report?.state === "present" && pr.report.url) {
        return (
            <button
                type="button"
                onClick={(e) => {
                    e.stopPropagation();
                    fireAndForget(() => openWebLink(pr.report.url));
                }}
                onKeyDown={stopRow}
                className={cn(
                    "inline-flex cursor-pointer items-center gap-1 whitespace-nowrap hover:text-primary hover:underline",
                    FactClasses[fact.tone]
                )}
                data-testid="reviews-fact-report"
            >
                {mark}
                {text}
            </button>
        );
    }
    return (
        <span
            className={cn("inline-flex items-center gap-1 whitespace-nowrap", FactClasses[fact.tone])}
            data-tip={word(fact.title) || undefined}
            data-testid={`reviews-fact-${fact.id}`}
        >
            {mark}
            {text}
        </span>
    );
}
