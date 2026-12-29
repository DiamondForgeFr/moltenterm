// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The Reviews view (FR-REV-001, DS-REV-012): the pull requests of the workspace's project waiting for the developer's
// review, each with its ticket, CI, test report and merge state, read through the developer's gh by Mission Control's
// collector. Each card shows one computed state (#1060, reviews-card.tsx), and the cards are grouped by whose turn it
// is (#1061, #1876): Needs you, Ready to merge, In progress, With the agents, then Upcoming, Notes and Recently merged; the header's control
// sorts them by state or by merge order. The numbered merge queue sits at the top of Yours (#1062), once two PRs at
// least can merge now, with the one message after a merge or a merge queue (#3122, reviews-report.tsx); the others say on their card why they wait (#1211). A hovered or focused card lights up the cards it conflicts with. Cards move instead of jumping
// when they arrive, leave, reorder or change section (#1063, reviews-motion.tsx). A click on a card opens the PR's explanation, in a window over the panel (#3141,
// reviews-explanation-window.tsx), or the Validate window when it can be merged now; the keyboard walks the cards of the
// open sections (arrows, Home, End) and Enter opens one.

import { atoms, getBlockMetaKeyAtom } from "@/app/store/global";
import { globalStore } from "@/app/store/jotaiStore";
import { fireAndForget } from "@/util/util";
import { useAtomValue } from "jotai";
import { Fragment, lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { AgentChain } from "../agent-chain-store";
import { AgentStates } from "../agent-state-store";
import { EmptyState } from "../empty-state";
import { useLocale, useT, useTCount } from "../i18n/i18n";
import { errorPhrase, Phrase, phrase, useWordPhrase } from "../i18n/phrase";
import { ActiveProject, MissionFrame, MissionHeader } from "../mission/mission-frame";
import { MissionSnapshot } from "../mission/mission-model";
import { topModal } from "../modal-focus";
import type { ReviewMergeMethod } from "../review/review-client";
import { ValidateSheet } from "../review/review-validate";
import { projectRepoDir, readProjects } from "../sidebar/workspace-projects";
import { Callout } from "../suite/labels";
import { BlockRows, LoadingState, type SuiteIcon } from "../suite/suite";
import { suiteIcon } from "../suite/suite-icons";
import { useCardContext } from "./reviews-agent-bar";
import { ReviewsAskQueue } from "./reviews-ask-queue";
import { BatchBanner, BatchConfirmDialog, BatchPointer } from "./reviews-batch";
import { batchPointerShown } from "./reviews-batch-agent";
import { BatchRuns, useBatchRun } from "./reviews-batch-client";
import {
    batchActive,
    batchItemEnded,
    batchPlan,
    batchRetryRequest,
    batchRowMark,
    batchStartRequest,
    groupMergeRunning,
    queueItem,
    queueOrder,
} from "./reviews-batch-model";
import { ReviewRow } from "./reviews-card";
import { busyAgentOf, heldByFix, TurnTitleKeys, type CardTurn } from "./reviews-card-model";
import { CheckAgentsButton, CheckAgentsReport, useCheckAgents } from "./reviews-check";
import { useReviews } from "./reviews-client";
import { rowOpening, rowToFocus } from "./reviews-explanation-rules";
import { EdgeWhere, ForecastLinks } from "./reviews-forecast";
import { useForecastAnswer, useForecastWatch } from "./reviews-forecast-client";
import { forecastRequestOf, forecastStatus } from "./reviews-forecast-model";
import { LaunchBar, LaunchDialogs } from "./reviews-launch";
import { useLeftoverAsks } from "./reviews-leftover-asks";
import { LeftoverOwnerCard } from "./reviews-leftover-owner";
import { leftoverOwnerCard, leftoverTurnRows } from "./reviews-leftover-owner-model";
import { leftoverRows } from "./reviews-leftovers-model";
import { LegendButton } from "./reviews-legend";
import { ReviewsMerges } from "./reviews-merges";
import {
    nextRow,
    rebaseAskKey,
    ReviewPr,
    ReviewsAnswer,
    reviewsEmptyState,
    reviewsNotRepoText,
    reviewsRetryIsPrimary,
    splitReviews,
} from "./reviews-model";
import { CardMotion } from "./reviews-motion";
import { SortControl, useReviewsSort } from "./reviews-order";
import { ReviewsFolds, sectionOpen } from "./reviews-order-store";
import { LeadGroupHeader, OthersWaitLine, OwnersFilterHost } from "./reviews-owners";
import { OwnersFilter } from "./reviews-owners-filter";
import {
    branchOwner,
    groupByLead,
    inScope,
    LeadGroup,
    NoLead,
    ownerFacts,
    ownersOf,
    prOwner,
    scopeLabel,
    scopeSplit,
    waitsForYou,
} from "./reviews-owners-model";
import { useViewScope, ViewScope } from "./reviews-owners-store";
import { groupOfPr, placeFamilyOf } from "./reviews-place-family";
import { NoneOpenSection, ProjectTail } from "./reviews-project-tail";
import {
    AllProjects,
    followedAgentFolders,
    projectIdsOfFolders,
    projectOfDir,
    resolveProjectFilter,
    ReviewsProjectFilter,
    storedProjectFilter,
} from "./reviews-projects-model";
import { MergeQueueBlock } from "./reviews-queue";
import {
    cardRelations,
    edgeLine,
    mergeQueue,
    queueAfterFix,
    queueCanMerge,
    queueChoice,
    queueOrderShown,
    queueRanks,
    queueWait,
    queueWhy,
    shownNumbersOf,
    withMerged,
} from "./reviews-queue-model";
import { MergeReportLive, MergeReportSlot } from "./reviews-report";
import { MergeReports } from "./reviews-report-store";
import { ReviewsSection } from "./reviews-section";
import {
    cardStates,
    familiesOf,
    filledAction,
    queueSectionOf,
    sectionOf,
    sectionRows,
    sectionsByTurn,
    withTurnShown,
} from "./reviews-sections-model";
import { ReviewsModel } from "./reviews-store";
import {
    agentsSummary,
    leftoversSummary,
    progressSummary,
    readySummary,
    runningSummary,
    yoursSummary,
} from "./reviews-summary";
import { PartSummaryRow, TicketCard } from "./reviews-ticket-card";
import {
    entryPrs,
    entryWorks,
    partHome,
    readyParts,
    sectionCount,
    sectionEntries,
    ticketGroups,
    type SectionEntry,
} from "./reviews-ticket-model";
import { useUpcomingAnswer } from "./reviews-upcoming-client";
import type { ReviewsViewModel } from "./reviews-view-model";
import { useOutsideOtherProjects } from "./reviews-workspace";
import { securityUnblockFirst } from "./security-card-model";
import { useSecurityFixConsent } from "./security-fix-block-actions";
import { SecurityFixHiddenStore, useSecurityFixHidden } from "./security-fix-hidden-store";
import { mergedFixKey, securityFilledBlock, securityFixBlockViews } from "./security-fix-panel-model";

export { ReviewRow, ReviewsList };

// How long a PR another surface asked for stays marked.
const FocusMarkMs = 4000;
const RowKeys = new Set(["ArrowDown", "ArrowUp", "Home", "End"]);

// Loaded on demand: the project chips and lists only show in a workspace of several projects, so their code stays out
// of the JS every tab view loads up front (NFR-PERF-003, bundle.initialJsMB).
const ProjectChips = lazy(() => import("./reviews-projects").then((m) => ({ default: m.ProjectChips })));
// The security fix block shows only while a dependency scan fails on advisories no pull request caused (FR-REV-036), so its
// code loads then and stays out of the JS every tab view loads up front.
const SecurityFixBlock = lazy(() => import("./reviews-security-fix").then((m) => ({ default: m.SecurityFixBlock })));
const AllProjectsList = lazy(() => import("./reviews-projects").then((m) => ({ default: m.AllProjectsList })));
const ProjectWithoutFolder = lazy(() =>
    import("./reviews-projects").then((m) => ({ default: m.ProjectWithoutFolder }))
);
// The window a click on a row opens (FR-REV-040) loads with that first click, not with the start-up.
const ExplanationWindow = lazy(() =>
    import("./reviews-explanation-window").then((m) => ({ default: m.ExplanationWindow }))
);

export function ReviewsView({ model }: ViewComponentProps<ReviewsViewModel>) {
    const t = useT();
    const workspace = useAtomValue(atoms.workspace);
    const filters = useAtomValue(ReviewsProjectFilter.getInstance().filtersAtom);
    const focus = useAtomValue(ReviewsModel.getInstance().focusAtom);
    const projects = useMemo(() => readProjects(workspace), [workspace]);
    const filter = resolveProjectFilter(storedProjectFilter(filters, workspace), projects);
    const several = projects.length > 1;
    // A PR another surface asked for (a notification, the review tab) opens on its project's chip.
    useEffect(() => {
        const project = several ? projectOfDir(projects, focus?.dir) : null;
        if (project != null) {
            ReviewsProjectFilter.getInstance().set(workspace?.oid, project.id);
        }
    }, [focus, several, projects, workspace?.oid]);
    // Opened in a view where agents are already present, the panel follows them and selects their project's chip: the
    // agents of two projects show "All projects" (FR-REV-034). Only when the filter opens; the chip stays the
    // developer's afterwards.
    const view = useViewScope();
    useEffect(() => {
        if (!several || !ViewScope.getInstance().takeFresh(view.tabId)) {
            return;
        }
        const states = globalStore.get(AgentStates.getInstance().dataAtom);
        const folders = followedAgentFolders(states, view.tabId, view.scope.agents, (blockId) =>
            String(globalStore.get(getBlockMetaKeyAtom(blockId, "cmd:cwd")) ?? "")
        );
        const ids = projectIdsOfFolders(projects, folders);
        if (ids.length > 0) {
            ReviewsProjectFilter.getInstance().set(workspace?.oid, ids.length === 1 ? ids[0] : AllProjects);
        }
    }, [view.tabId, view.scope, several, projects, workspace?.oid]);
    const shown = several && filter !== AllProjects ? projects.find((p) => p.id === filter) : null;
    const frame = (
        <MissionFrame
            title={t("reviews.viewName")}
            projectDir={shown ? projectRepoDir(shown) : undefined}
            gitPanel="integration"
            notRepoText={reviewsNotRepoText()}
        >
            {({ project, snapshot }) => (
                <ReviewsContent project={project} snapshot={snapshot} blockId={model.blockId} filter={model.owners} />
            )}
        </MissionFrame>
    );
    return (
        <>
            {several ? (
                <div className="flex h-full w-full flex-col overflow-hidden" data-testid="reviews-projects">
                    <Suspense fallback={null}>
                        <ProjectChips workspaceId={workspace?.oid} projects={projects} filter={filter} />
                    </Suspense>
                    {shown == null ? (
                        <Suspense fallback={null}>
                            <AllProjectsList
                                workspace={workspace}
                                projects={projects}
                                filter={model.owners}
                                blockId={model.blockId}
                            />
                        </Suspense>
                    ) : shown.dir === "" ? (
                        <Suspense fallback={null}>
                            <ProjectWithoutFolder project={shown} />
                        </Suspense>
                    ) : (
                        <div className="flex min-h-0 flex-1 flex-col">{frame}</div>
                    )}
                </div>
            ) : (
                frame
            )}
            <RowValidateSheet blockId={model.blockId} />
        </>
    );
}

// A row's Validate sheet (#707), over this tab: no Review tab is opened for it.
function RowValidateSheet({ blockId }: { blockId: string }) {
    const sheet = useAtomValue(ReviewsModel.getInstance().validateSheetAtom);
    if (sheet == null || (sheet.blockId && sheet.blockId !== blockId)) {
        return null;
    }
    return <ValidateSheet model={sheet.model} />;
}

function ReviewsContent({
    project,
    snapshot,
    blockId,
    filter,
}: {
    project: ActiveProject;
    snapshot: MissionSnapshot;
    blockId: string;
    filter: OwnersFilter;
}) {
    const t = useT();
    const { answer, error, refresh } = useReviews(project.dir, snapshot);
    const sort = useReviewsSort();
    const headerSnapshot = useMemo(
        () => (snapshot == null ? null : { ...snapshot, refreshing: snapshot.refreshing || answer?.refreshing }),
        [snapshot, answer?.refreshing]
    );
    return (
        <>
            <MissionHeader
                project={project}
                snapshot={headerSnapshot}
                onRefresh={refresh}
                trailing={answer?.state === "ok" ? <LegendButton /> : null}
            >
                {answer?.target ? (
                    <span
                        className="text-11 text-muted"
                        data-tip={t("reviews.intoTitle", { target: answer.target, from: answer.targetfrom })}
                    >
                        {t("reviews.into")} <code>{answer.target}</code>
                    </span>
                ) : null}
                {answer?.state === "ok" ? <SortControl sort={sort} /> : null}
            </MissionHeader>
            <ReviewsBody
                dir={project.dir}
                answer={answer}
                error={error}
                refresh={refresh}
                blockId={blockId}
                filter={filter}
            />
        </>
    );
}

function ReviewsBody({
    dir,
    answer,
    error,
    refresh,
    blockId,
    filter,
}: {
    dir: string;
    answer: ReviewsAnswer;
    error: string;
    refresh: () => void;
    blockId: string;
    filter: OwnersFilter;
}) {
    const t = useT();
    if (answer == null && error) {
        return (
            <EmptyState
                icon="triangle-exclamation"
                title={t("reviews.failedTitle")}
                hint={t("reviews.failedHint")}
                primary={{ label: t("reviews.tryAgain"), onClick: refresh }}
                details={error}
            />
        );
    }
    if (answer == null || !answer.state) {
        return <Loading />;
    }
    const empty = reviewsEmptyState(answer);
    if (empty != null) {
        const retry = { label: t("reviews.tryAgain"), onClick: refresh };
        const retryPrimary = reviewsRetryIsPrimary(answer);
        return (
            <EmptyState
                icon={empty.icon}
                title={empty.title}
                hint={empty.hint}
                primary={retryPrimary ? retry : undefined}
                secondary={retryPrimary ? undefined : retry}
                details={empty.details}
                testId={`reviews-empty-${answer.state}`}
            />
        );
    }
    return <ReviewsList dir={dir} answer={answer} blockId={blockId} filter={filter} />;
}

function Loading() {
    return <LoadingState height={138} inset testId="reviews-loading" />;
}

// The sections by turn (#1061): the icon on each block's corner; its title is TurnTitleKeys', its words under it are its
// summary (reviews-summary.ts).
const TurnSectionGlyphs: Record<CardTurn, SuiteIcon> = {
    yours: suiteIcon("yourTurn"),
    ready: suiteIcon("release"),
    waiting: suiteIcon("ci"),
    agents: suiteIcon("agent"),
};

function ReviewsList({
    dir,
    answer,
    blockId,
    filter,
}: {
    dir: string;
    answer: ReviewsAnswer;
    blockId: string;
    filter: OwnersFilter;
}) {
    const t = useT();
    const tCount = useTCount();
    const word = useWordPhrase();
    const model = ReviewsModel.getInstance();
    const focus = useAtomValue(model.focusAtom);
    const explain = useAtomValue(model.explainSheetAtom);
    const asks = useAtomValue(model.rebaseAsksAtom);
    const readied = useAtomValue(model.readiedAtom);
    const reports = MergeReports.getInstance();
    const mergeReports = useAtomValue(reports.reportsAtom);
    const groupOuts = useAtomValue(model.groupOutAtom);
    const queuedAsks = useAtomValue(ReviewsAskQueue.getInstance().asksAtom);
    const folds = useAtomValue(ReviewsFolds.getInstance().foldsAtom);
    const [selected, setSelected] = useState<number>(null);
    const [marked, setMarked] = useState<number>(null);
    const [hovered, setHovered] = useState<number>(null);
    const [handing, setHanding] = useState(false);
    // Whether the panel's content is longer than the panel, read once on the first render: the bottom sections then
    // start folded (FR-REV-001 AC12).
    const [long, setLong] = useState<boolean>(null);
    const listRef = useRef<HTMLDivElement>(null);
    // Each card's one state (#1061), computed here once so its section and the card itself agree. Every PR of the
    // project has one, the ones the view's filter hides too: what of them waits for the developer is signalled.
    const ctx = useCardContext(dir);
    const view = useViewScope();
    const edges = useAtomValue(AgentChain.getInstance().edgesAtom);
    const [revealed, setRevealed] = useState(false);
    const workspaceId = useAtomValue(atoms.workspace)?.oid;
    // The filter hides pull requests of the workspace's other projects too, and some of them wait for the developer.
    const elsewhere = useOutsideOtherProjects(dir, view.names);
    const splitAll = useMemo(() => splitReviews(answer, readied), [answer, readied]);
    const listedAll = useMemo(() => [...splitAll.ready, ...splitAll.drafts], [splitAll]);
    const cards = useMemo(
        () => cardStates(listedAll, asks, (n) => rebaseAskKey(dir, n), ctx),
        [listedAll, asks, dir, ctx]
    );
    // The list follows the view's agents (FR-REV-034): everything below, the merge queue and the group actions
    // included, works on the pull requests the filter keeps.
    const ownerOf = useCallback((pr: ReviewPr) => prOwner(pr, ctx.upcoming), [ctx.upcoming]);
    const outside = useMemo(() => scopeSplit(splitAll, view.names, ownerOf), [splitAll, view.names, ownerOf]);
    const hiddenWaiting = useMemo(() => outside.hidden.filter((pr) => waitsForYou(cards[pr.number])), [outside, cards]);
    const scoped = useMemo(
        () => scopeSplit(splitAll, view.names, ownerOf, revealed ? (pr) => waitsForYou(cards[pr.number]) : undefined),
        [splitAll, view.names, ownerOf, revealed, cards]
    );
    const listSplit = scoped.shown;
    const listed = useMemo(() => [...listSplit.ready, ...listSplit.drafts], [listSplit]);
    const listedNumbers = useMemo(() => new Set(listed.map((pr) => pr.number)), [listed]);
    // The tickets that are one card with parts (FR-REV-037): the ones with a pull request the view lists.
    const families = useMemo(() => familiesOf(listedAll, ctx), [listedAll, ctx]);
    const tickets = useMemo(
        () =>
            ticketGroups(families, cards, ctx).filter((g) =>
                g.parts.some((p) => p.pr != null && listedNumbers.has(p.pr.number))
            ),
        [families, cards, ctx, listedNumbers]
    );
    // What the group actions say of the list they act on: whose it is, and how many others they leave alone.
    const groupScope = useMemo(() => scopeLabel(view.scope, scoped.hidden.length), [view.scope, scoped.hidden.length]);
    const mergedNumbers = useMemo(() => (answer.merged ?? []).map((pr) => pr.number), [answer.merged]);
    // The conflict forecast (FR-REV-023), asked for the PRs listed.
    const forecastReq = useMemo(() => forecastRequestOf(answer, listSplit), [answer, listSplit]);
    useForecastWatch(dir, forecastReq);
    const forecast = useForecastAnswer(dir);
    const locale = useLocale();
    const sort = useReviewsSort();
    // The merge queue (#1062, FR-REV-024): the suggested order of the PRs the developer can merge now (#1211), for
    // those kept in the group merge (#1108); the others wait, an agent on them, their CI or an earlier PR.
    const groupOut = groupOuts[dir];
    // A security fix that unblocks pull requests goes first in the order (FR-REV-036 AC17).
    const unblockFirst = useMemo(() => securityUnblockFirst(answer), [answer]);
    const baseQueue = useMemo(
        () =>
            mergeQueue(
                forecast,
                listSplit.ready.filter((pr) => !heldByFix(cards[pr.number])),
                listed,
                groupOut,
                (n) => busyAgentOf(cards[n]),
                unblockFirst
            ),
        [forecast, listSplit, listed, groupOut, cards, unblockFirst]
    );
    const report = mergeReports[dir];
    const queue = useMemo(
        () =>
            withMerged(
                baseQueue,
                report != null && report.read === (answer.githubat ?? 0)
                    ? report.merged.filter((n) => report.ids?.[n] != null)
                    : [],
                report?.ids
            ),
        [baseQueue, report, answer.githubat]
    );
    // The number each card shows (#1108), merged PRs included for the banner of the running merge queue.
    const shownIds = useMemo(() => shownNumbersOf(answer.merged ?? [], listed), [answer.merged, listed]);
    // The batch merge (FR-REV-025): the queue's steps in its order, the confirmation modal, and the merge queue they
    // join (FR-REV-026), which wavesrv publishes. Its banner sits in "In progress" (#1123, #1876), shown even with no card.
    const batchRun = useBatchRun(dir, answer.target);
    // Only a queue that runs has a banner; once it ended its account is the merge report's message (#3122), and the
    // queue leaves "In progress" and its count at once.
    const batchRunning = batchActive(batchRun);
    // While a group merge runs its progress is the banner's and the order is not shown (#2318), by any panel of the
    // project: the run is wavesrv's.
    const groupRunning = groupMergeRunning(batchRun);
    const shown = forecastReq != null && queueOrderShown(queue, batchRun);
    // A rank only with an order to follow (#1211): two PRs at least the developer can merge now.
    const ranks = useMemo(() => (shown ? queueRanks(queue) : {}), [queue, shown]);
    // Hidden once ended, the queue keeps a pointer there while its agent's session is open (#1128).
    const batchPointer = batchPointerShown(batchRun, ctx.states);
    // #3002: a failed launch an agent took over since is hidden here at once; reading the queue again lets wavesrv see
    // the same agent in its index and clear the stop in the kept queue, so it does not come back after a restart.
    const takenOver = listed
        .filter((pr) => cards[pr.number]?.batchTakenOver)
        .map((pr) => pr.number)
        .join(",");
    useEffect(() => {
        if (!takenOver || !dir || !answer.target) {
            return;
        }
        BatchRuns.getInstance()
            .get(dir, answer.target)
            .catch((e) => console.log("reviews: merge queue", e));
    }, [takenOver, dir, answer.target]);
    // Leftovers whose owner was asked (#1143) join the section of whose turn it is, after its PRs.
    const upcoming = useUpcomingAnswer(dir);
    const leftoverAsks = useLeftoverAsks(dir);
    const leftoverTurns = useMemo(
        () =>
            leftoverTurnRows(
                leftoverRows(upcoming, answer).filter((l) => inScope(branchOwner(upcoming, l.branch), view.names)),
                leftoverAsks
            ),
        [upcoming, answer, leftoverAsks, view.names]
    );
    // The security fix block at the top of the list (FR-REV-036 AC17): the fix of each shared block of failed dependency
    // scans. While it needs the developer it holds the panel's one filled button.
    const consent = useSecurityFixConsent();
    const hiddenBlocks = useSecurityFixHidden(dir);
    const securityBlocks = useMemo(
        () => securityFixBlockViews(answer, consent, ctx.now, hiddenBlocks),
        [answer, consent, ctx.now, hiddenBlocks]
    );
    const securityFilled = securityFilledBlock(securityBlocks);
    const sectionsByState = useMemo(() => {
        let rtn = withTurnShown(sectionsByTurn(listed, cards, sort, ranks), "waiting", batchPointer);
        rtn = withTurnShown(rtn, "waiting", (leftoverTurns.waiting?.length ?? 0) > 0);
        rtn = withTurnShown(rtn, "waiting", tickets.length > 0);
        return withTurnShown(rtn, "yours", (leftoverTurns.yours?.length ?? 0) > 0);
    }, [listed, cards, sort, ranks, batchPointer, leftoverTurns, tickets]);
    // What each section lists (FR-REV-037): a ticket with parts is one card, whole in In progress and by its parts in
    // Ready to merge and Needs you; each pull request not in a ticket is a card of its own.
    const baseEntries = useMemo(() => {
        const rtn: Partial<Record<CardTurn, SectionEntry[]>> = {};
        for (const s of sectionsByState) {
            rtn[s.turn] = sectionEntries(s.turn, s.prs, tickets, cards);
        }
        return rtn;
    }, [sectionsByState, tickets, cards]);
    const ownerOfEntry = useCallback(
        (entry: SectionEntry) => {
            if (entry.kind === "pr") {
                return ownerOf(entry.pr);
            }
            return entry.parts.map((p) => (p.pr != null ? ownerOf(p.pr) : "")).find((name) => name !== "") ?? "";
        },
        [ownerOf]
    );
    // Without a filter, work in progress groups under the lead at the top of its owner's chain (FR-REV-034 AC7); the
    // work nobody owns folds into a group of its own. A section keeps the order its groups give it.
    const owned = useMemo(() => listedAll.some((pr) => ownerOf(pr) !== ""), [listedAll, ownerOf]);
    const [noAgentOpen, setNoAgentOpen] = useState(false);
    const leadGroups = useMemo(() => {
        const rtn: Partial<Record<CardTurn, LeadGroup<SectionEntry>[]>> = {};
        if (view.names != null || !owned) {
            return rtn;
        }
        for (const s of sectionsByState) {
            if (s.turn === "waiting" || s.turn === "agents") {
                rtn[s.turn] = groupByLead(baseEntries[s.turn], ownerOfEntry, edges);
            }
        }
        return rtn;
    }, [view.names, owned, sectionsByState, baseEntries, ownerOfEntry, edges]);
    const entries = useMemo(() => {
        const rtn: Partial<Record<CardTurn, SectionEntry[]>> = {};
        for (const s of sectionsByState) {
            rtn[s.turn] = leadGroups[s.turn] ? leadGroups[s.turn].flatMap((g) => g.rows) : baseEntries[s.turn];
        }
        return rtn;
    }, [sectionsByState, leadGroups, baseEntries]);
    // The pull requests of a section, in the order its cards are drawn: a pull request is one row of the keyboard and
    // one count, whatever the sections its ticket shows in.
    const sections = useMemo(
        () =>
            sectionsByState.map((s) => ({
                ...s,
                prs: entries[s.turn].flatMap((e) => entryPrs(e, s.turn, cards, listedNumbers)),
            })),
        [sectionsByState, entries, cards, listedNumbers]
    );
    const groupFolded = (turn: CardTurn, group: LeadGroup<SectionEntry>) =>
        group.lead === NoLead && !noAgentOpen && (leadGroups[turn]?.length ?? 0) > 1;
    const filled = useMemo(
        () =>
            filledAction(
                sections,
                cards,
                (leftoverTurns.yours ?? []).map((row) => ({
                    key: `leftover:${row.leftover.branch}`,
                    molten: !!leftoverOwnerCard(row.ask, "")?.molten,
                })),
                securityFilled != null
            ),
        [sections, cards, leftoverTurns, securityFilled]
    );
    const turnOpen = (turn: CardTurn) => sectionOpen(folds, dir, turn, true);
    const foldedTurns: Partial<Record<CardTurn, boolean>> = {};
    for (const s of sections) {
        foldedTurns[s.turn] = !turnOpen(s.turn);
    }
    const rows = sectionRows(
        sections.map((s) =>
            leadGroups[s.turn]
                ? {
                      ...s,
                      prs: leadGroups[s.turn]
                          .filter((g) => !groupFolded(s.turn, g))
                          .flatMap((g) => g.rows.flatMap((e) => entryPrs(e, s.turn, cards, listedNumbers))),
                  }
                : s
        ),
        foldedTurns
    );
    // The cards' places for their motion (#1063), folded sections included: folding never animates.
    const motionLayout = useMemo(
        () => sections.flatMap((s) => s.prs.map((pr) => ({ number: pr.number, section: s.turn }))),
        [sections]
    );
    // The conflicts as relations (FR-REV-023): the hovered card, else the focused (selected) one.
    const active = hovered ?? selected;
    const relations = useMemo(() => cardRelations(forecast, listed, active), [forecast, listed, active, locale]);
    const hot =
        active == null || relations.partners.length === 0 ? [] : [active, ...relations.partners.map((p) => p.number)];
    const status = forecastStatus(forecast, forecastReq);
    const [confirming, setConfirming] = useState(false);
    // Merge both in order from a Validate sheet (#2953): the confirmation of the group merge on those PRs only.
    const groupAsk = useAtomValue(model.groupAskAtom);
    const [confirmOnly, setConfirmOnly] = useState<number[]>(null);
    useEffect(() => {
        const ask = groupAsk?.dir === dir ? model.takeGroupAsk(dir) : null;
        if (ask == null) {
            return;
        }
        setConfirmOnly(ask.numbers);
        setConfirming(true);
    }, [groupAsk, dir, model]);
    const closeConfirm = () => {
        setConfirming(false);
        setConfirmOnly(null);
    };
    const queuePrs = useMemo(() => {
        if (confirmOnly != null) {
            return listSplit.ready.filter((pr) => confirmOnly.includes(pr.number));
        }
        const numbers = new Set(queue.steps.filter((s) => !s.merged).map((s) => s.number));
        return listSplit.ready.filter((pr) => numbers.has(pr.number));
    }, [queue, listSplit, confirmOnly]);
    const plannedBatch = useMemo(
        () => (confirming ? batchPlan(forecast, queuePrs, listed, answer.target, unblockFirst) : null),
        [confirming, forecast, queuePrs, listed, answer.target, locale, unblockFirst]
    );
    const takenByQueue = (n: number) => {
        const item = queueItem(batchRun, n);
        return item != null && !batchItemEnded(item);
    };
    const queueFree = queuePrs.some((pr) => !takenByQueue(pr.number));
    const check = useCheckAgents(dir, answer.repo, listed);
    const startBatch = async (method: ReviewMergeMethod): Promise<Phrase> => {
        // Another panel of the project may have started one while this confirmation was open (#2318): said here, and
        // refused by wavesrv in any case.
        if (groupRunning) {
            return phrase("reviews.batch.groupRunning", { base: answer.target });
        }
        if (plannedBatch.outside != null) {
            return null;
        }
        const workspaceId = globalStore.get(atoms.workspace)?.oid;
        try {
            const order = queueOrder(
                forecast,
                listed,
                batchRun,
                plannedBatch.steps.map((s) => s.pr.number),
                unblockFirst
            );
            await BatchRuns.getInstance().add(
                batchStartRequest(dir, answer.repo, answer.target, plannedBatch, method, workspaceId, order)
            );
        } catch (e) {
            return errorPhrase(e);
        }
        closeConfirm();
        return null;
    };
    // Try again on a PR the queue stopped (#1871): it alone goes back in the queue, the others stay as they are.
    // linear: Rebase with the agent (#2946), the queue's agent makes the branch a straight line first.
    const retryBatchItem = async (number: number, linear?: boolean): Promise<Phrase> => {
        const item = batchRun?.items.find((it) => it.number === number);
        if (item == null) {
            return null;
        }
        const workspaceId = globalStore.get(atoms.workspace)?.oid;
        try {
            const order = queueOrder(forecast, listed, batchRun, [number], unblockFirst);
            await BatchRuns.getInstance().add(batchRetryRequest(batchRun, item, workspaceId, order, linear));
        } catch (e) {
            return errorPhrase(e);
        }
        return null;
    };
    const inRun = (n: number) => batchRunning && batchRun.items.some((it) => it.number === n);
    useEffect(() => {
        reports.noteRead(dir, answer, listed, baseQueue, forecast, takenByQueue, inRun);
    }, [dir, answer, listed, baseQueue, forecast]);
    useEffect(() => {
        reports.noteRun(dir, batchRun);
    }, [dir, batchRun]);
    useEffect(() => {
        ReviewsAskQueue.getInstance().refresh(dir, listed);
        model.forgetLeftGroupOut(dir, listed);
    }, [dir, listed]);
    useEffect(() => {
        model.forgetLeftRowRuns(dir, listedAll);
    }, [dir, listedAll]);
    useEffect(() => {
        model.clearRowErrors(dir);
    }, [model, dir]);
    useLayoutEffect(() => {
        const el = listRef.current;
        if (long != null || el == null) {
            return;
        }
        setLong(el.scrollHeight > el.clientHeight + 1);
    }, [long]);
    useEffect(() => {
        if (focus == null || focus.dir !== dir) {
            return;
        }
        const turn = sectionOf(sections, focus.number);
        if (turn == null) {
            return;
        }
        globalStore.set(model.focusAtom, null);
        if (!turnOpen(turn)) {
            ReviewsFolds.getInstance().openForNow(dir, turn);
        }
        setSelected(focus.number);
        setMarked(focus.number);
    }, [focus, dir, sections, model]);
    // Its own effect: clearing the focus above re-runs that one, whose cleanup would cancel the timer (#962).
    useEffect(() => {
        if (marked == null) {
            return;
        }
        const timer = setTimeout(() => setMarked(null), FocusMarkMs);
        return () => clearTimeout(timer);
    }, [marked]);
    useEffect(() => {
        if (selected == null) {
            return;
        }
        listRef.current?.querySelector<HTMLElement>(`[data-pr="${selected}"]`)?.scrollIntoView?.({ block: "nearest" });
    }, [selected, folds]);
    const familyOf = (pr: ReviewPr) => placeFamilyOf(groupOfPr(tickets, pr.number), pr.number);
    // A click on a row, or Enter on it (FR-REV-040): the window with the pull request's explanation opens over the panel; a
    // pull request that can be merged now opens the Validate window, on its Explanation.
    const openRow = (pr: ReviewPr) => {
        if (rowOpening(cards[pr.number]) === "validate") {
            model.openValidate(dir, pr, answer.repo, blockId, familyOf(pr));
            return;
        }
        model.openExplanation(dir, pr, answer.repo, blockId);
    };
    // A queue step brings its card into view, unfolding its section, and focuses it.
    const goToCard = (number: number) => {
        const turn = sectionOf(sections, number);
        if (turn != null && !turnOpen(turn)) {
            ReviewsFolds.getInstance().openForNow(dir, turn);
        }
        setSelected(number);
        requestAnimationFrame(() => listRef.current?.querySelector<HTMLElement>(`[data-pr="${number}"]`)?.focus());
    };
    // "See the alert" on a card: the block of its advisories is brought back if it was put off, and into view.
    const seeAlert = (fingerprint: string) => {
        SecurityFixHiddenStore.getInstance().show(dir, fingerprint);
        requestAnimationFrame(() => {
            const block = Array.from(listRef.current?.querySelectorAll<HTMLElement>("[data-security-fix]") ?? []).find(
                (el) => el.getAttribute("data-security-fix") === fingerprint
            );
            block?.scrollIntoView?.({ block: "start" });
            block?.focus();
        });
    };
    const handOver = () => {
        if (handing) {
            return;
        }
        setHanding(true);
        fireAndForget(async () => {
            try {
                await reports.handOver(dir, answer.repo, listed);
            } finally {
                setHanding(false);
                // The button that was pressed gives its place to Close when the hand-over failed: the focus stays on the
                // message, not on the page.
                requestAnimationFrame(() => {
                    if (document.activeElement != null && document.activeElement !== document.body) {
                        return;
                    }
                    listRef.current?.querySelector<HTMLElement>('[data-testid="reviews-report"] button')?.focus();
                });
            }
        });
    };
    const onKeyDown = (e: React.KeyboardEvent) => {
        // A dialog the list renders (the batch merge's modal) is portaled out of it: its keys are not the rows'.
        if (!listRef.current?.contains(e.target as Node)) {
            return;
        }
        // The focused row wins over the state: focus moves before React renders the selection it sets.
        const focused = Number((e.target as HTMLElement).closest?.("[data-pr]")?.getAttribute("data-pr"));
        const current = focused || selected;
        if (RowKeys.has(e.key)) {
            e.preventDefault();
            const next = nextRow(rows, current, e.key);
            setSelected(next);
            listRef.current?.querySelector<HTMLElement>(`[data-pr="${next}"]`)?.focus();
            return;
        }
        if (e.key === "Enter") {
            const pr = rows.find((r) => r.number === current);
            if (pr != null) {
                e.preventDefault();
                openRow(pr);
            }
        }
    };
    const rowProps = (pr: ReviewPr) => ({
        pr,
        card: cards[pr.number],
        filled: filled === `pr:${pr.number}`,
        selected: selected === pr.number,
        marked: marked === pr.number,
        onSelect: () => setSelected(pr.number),
        onOpen: () => openRow(pr),
        onValidate: () => model.openValidate(dir, pr, answer.repo, blockId, familyOf(pr)),
        onAskRebase: () => model.askRebase(dir, pr, answer.repo),
        onInvestigate: () => model.investigate(dir, pr, answer.repo),
        rebaseAsk: asks[rebaseAskKey(dir, pr.number)],
        dir,
        repo: answer.repo,
        relation: relations.cards[pr.number],
        rank: ranks[pr.number],
        queueWhy: shown ? queueWhy(queue, pr.number, relations.byCard[pr.number]) : null,
        waitWhy: shown ? queueWait(queue, pr.number) : null,
        groupMerge: shown ? queueChoice(queue, pr.number) : null,
        onGroupMerge: (inGroup: boolean) => model.setInGroupMerge(dir, pr.number, inGroup),
        queued: queuedAsks[rebaseAskKey(dir, pr.number)],
        batchMark: cards[pr.number]?.batchTakenOver ? null : batchRowMark(batchRun, pr.number, pr),
        onBatchRetry: () => retryBatchItem(pr.number),
        onBatchLinear: () => retryBatchItem(pr.number, true),
        owner: ownerFacts(ownerOf(pr), edges),
        ownerByHand: owned,
        afterFix: shown ? queueAfterFix(queue, pr.number) : null,
        onSeeAlert: seeAlert,
    });
    // A pull request's row, or a ticket's card with its parts (FR-REV-037). A part in Ready to merge or Needs you is the
    // panel's own row of its pull request, flat under the ticket; in In progress every part is read only, and the row of a
    // pull request that is listed there is the one that carries its number on the keyboard.
    const renderEntry = (entry: SectionEntry, turn: CardTurn) => {
        if (entry.kind === "pr") {
            return <ReviewRow key={entry.key} {...rowProps(entry.pr)} />;
        }
        const owner = ownerOfEntry(entry);
        return (
            <TicketCard key={entry.key} entry={entry} turn={turn} owner={ownerFacts(owner, edges)} ownerByHand={owned}>
                {entry.parts.map((part) => {
                    const pr = part.pr;
                    const home = pr != null && listedNumbers.has(pr.number) && partHome(part, cards) === turn;
                    if (turn === "waiting" || pr == null) {
                        return (
                            <PartSummaryRow
                                key={part.key}
                                part={part}
                                home={home}
                                selected={home && selected === pr.number}
                                marked={home && marked === pr.number}
                                onSelect={() => setSelected(pr.number)}
                                onOpen={() => openRow(pr)}
                            />
                        );
                    }
                    return (
                        <ReviewRow
                            key={part.key}
                            {...rowProps(pr)}
                            owner={null}
                            ownerByHand={false}
                            part={{ kind: part.kind, number: part.number, url: part.url, title: part.title }}
                        />
                    );
                })}
            </TicketCard>
        );
    };
    // Everyone who owns work in the project, for the Owners menu: the pull requests and the tickets without one yet.
    const ownerCounts = useMemo(
        () =>
            ownersOf(
                [...listedAll.map(ownerOf), ...(upcoming?.branches ?? []).map((b) => branchOwner(upcoming, b.branch))],
                edges
            ),
        [listedAll, ownerOf, upcoming, edges]
    );
    const edgeText = (number: number, where: EdgeWhere) =>
        word(
            edgeLine(
                relations.partners.find((p) => p.number === number),
                where
            )
        );
    // Read from the row under the pointer, not from each row's enter and leave: a scroll under a still pointer
    // changes the row without a leave.
    const onPointerOver = (e: React.MouseEvent) => {
        const row = (e.target as HTMLElement).closest?.("[data-pr]");
        setHovered(row == null ? null : Number(row.getAttribute("data-pr")));
    };
    // Check the agents sits on the heading of the section of what runs (agents work there), else of the first PR
    // section shown.
    const checkTurn = sections.some((s) => s.turn === "waiting") ? "waiting" : sections[0]?.turn;
    const queueTurn = queueSectionOf(sections);
    // The queue is a flat row of its section's block, or a card on the panel's ground when no section holds it (#2753).
    const queueBlock = (inBlock: boolean) => {
        const mergeQueue = shown ? (
            <MergeQueueBlock
                queue={queue}
                prs={listed}
                base={answer.target}
                status={status}
                hot={hot}
                canMerge={queueFree && queueCanMerge(queue)}
                free={queueFree || queuePrs.length === 0}
                onStep={goToCard}
                onChoose={(number, inGroup) => model.setInGroupMerge(dir, number, inGroup)}
                onMerge={() => setConfirming(true)}
                scope={groupScope}
                calm={securityFilled != null}
                inBlock={inBlock}
            />
        ) : null;
        return (
            <>
                <MergeReportSlot
                    dir={dir}
                    report={report}
                    busy={handing}
                    blockId={blockId}
                    inBlock={inBlock}
                    onHandOver={handOver}
                    onLater={() => reports.later(dir)}
                    onClose={() => reports.close(dir)}
                    onGoTo={goToCard}
                    hasCard={(n) => sectionOf(sections, n) != null}
                    focusTarget={() => listRef.current}
                >
                    {mergeQueue}
                </MergeReportSlot>
                {confirming && plannedBatch != null ? (
                    <BatchConfirmDialog
                        plan={plannedBatch}
                        dir={dir}
                        repo={answer.repo}
                        base={answer.target}
                        onStart={startBatch}
                        onCancel={closeConfirm}
                    />
                ) : null}
            </>
        );
    };
    const bottomOpen = long !== true;
    const words = { t, tc: tCount };
    const firstInOrder = shown ? listed.find((pr) => ranks[pr.number] === 1)?.number : undefined;
    const turnSummary = (turn: CardTurn, prs: ReviewPr[]): string | undefined => {
        switch (turn) {
            case "yours":
                return yoursSummary(words, prs, ctx.now);
            case "ready":
                return readySummary(words, prs.length, firstInOrder);
            case "waiting": {
                const cardsHere = entries.waiting ?? [];
                if (cardsHere.some((e) => e.kind === "ticket")) {
                    return progressSummary(words, cardsHere.length, readyParts(cardsHere));
                }
                const running = prs.filter((pr) => cards[pr.number]?.works);
                return runningSummary(
                    words,
                    running.length,
                    running.length > 0 ? word(cards[running[0].number].status.line) : undefined
                );
            }
            default:
                return agentsSummary(
                    words,
                    prs.length,
                    shown ? prs.filter((pr) => queueWait(queue, pr.number) != null).length : 0
                );
        }
    };
    const motionAround = [
        report != null ? `${report.merged.join(" ")}#${report.seq}` : "",
        batchRunning ? "batch" : "",
        shown ? queue.steps.map((s) => `${s.number}${s.merged ? "m" : ""}`).join(" ") : "",
    ].join("|");
    // The window a row's click opened follows what this list says of the pull request now: its state, its place, its
    // main action. One that left the list says what became of it.
    const explained =
        explain != null && explain.dir === dir && (!explain.blockId || explain.blockId === blockId) ? explain : null;
    const closeExplanation = () => {
        const number = explained?.number;
        model.closeExplanation();
        // The dialog gives the keyboard back to the element that opened it, which the list may have drawn again since, in
        // another section: the row is looked for by its number, whatever the keyboard holds.
        requestAnimationFrame(() => rowToFocus(listRef.current, number, topModal())?.focus());
    };
    const explainedPr = explained != null ? listedAll.find((pr) => pr.number === explained.number) : null;
    // Leaving the list leaves its window: nothing keeps listening to a pull request nobody looks at.
    useEffect(
        () => () => {
            const open = globalStore.get(model.explainSheetAtom);
            if (open != null && open.dir === dir && (!open.blockId || open.blockId === blockId)) {
                model.closeExplanation();
            }
        },
        [model, dir, blockId]
    );
    // A narrow panel keeps less room round its blocks (5 px, as the Settings page does on a narrow page): the tiles still
    // clear its edge, and a card keeps the width its tags need.
    return (
        <div className="@container/reviews flex min-h-0 flex-1 flex-col">
            {explained != null ? (
                <Suspense fallback={null}>
                    <ExplanationWindow
                        sheet={explained}
                        row={explainedPr != null ? { ...rowProps(explainedPr), family: familyOf(explainedPr) } : null}
                        gone={
                            mergedNumbers.includes(explained.number) ||
                            ReviewsMerges.getInstance().isMerged(dir, explained.number)
                                ? "merged"
                                : "closed"
                        }
                        onClose={closeExplanation}
                        onLeave={() => model.closeExplanation()}
                    />
                </Suspense>
            ) : null}
            <div
                ref={listRef}
                className="df-tile-room relative flex min-h-0 flex-1 flex-col gap-4 overflow-auto py-3 outline-none @max-[28rem]/reviews:[--df-tile-room:5px]"
                tabIndex={-1}
                onKeyDown={onKeyDown}
                onMouseOver={onPointerOver}
                onMouseLeave={() => setHovered(null)}
                data-role="molten-reviews"
            >
                <MergeReportLive report={report} />
                <OwnersFilterHost
                    filter={filter}
                    view={view}
                    owners={ownerCounts}
                    hidden={scoped.hidden.length + elsewhere.hidden}
                />
                <ForecastLinks
                    listRef={listRef}
                    source={hot.length > 0 ? active : null}
                    targets={relations.partners.map((p) => p.number)}
                    edgeText={edgeText}
                />
                {answer.prserror ? (
                    <Callout tone="danger">{t("reviews.prsError", { error: answer.prserror })}</Callout>
                ) : null}
                <LaunchBar dir={dir} mergedNumbers={mergedNumbers} trunk={answer.target} />
                <LaunchDialogs trunk={answer.target} />
                {answer.reportserror ? (
                    <div className="text-11 text-muted" data-tip={answer.reportserror}>
                        {t("reviews.reportsError")}
                    </div>
                ) : null}
                {securityBlocks.length > 0 ? (
                    <Suspense fallback={null}>
                        {securityBlocks.map((view) => (
                            <SecurityFixBlock
                                key={view.key}
                                view={view}
                                answer={answer}
                                dir={dir}
                                repo={answer.repo}
                                trunk={answer.target}
                                now={ctx.now}
                                onGoToCard={goToCard}
                                onValidate={(pr) => model.openValidate(dir, pr, answer.repo, blockId)}
                                onAssistedReview={(pr) =>
                                    fireAndForget(() => model.openAssistedReview(dir, pr, answer.repo))
                                }
                                onLater={() => SecurityFixHiddenStore.getInstance().later(dir, view.key)}
                                onDismiss={() =>
                                    SecurityFixHiddenStore.getInstance().dismiss(dir, mergedFixKey(view.fix))
                                }
                            />
                        ))}
                    </Suspense>
                ) : null}
                {batchRunning ? <BatchBanner run={batchRun} ids={shownIds} /> : null}
                {queueTurn == null ? queueBlock(false) : null}
                <div className="relative flex flex-col">
                    {sections.length === 0 ? (
                        <NoneOpenSection dir={dir} target={answer.target} hidden={scoped.hidden.length > 0} />
                    ) : null}
                    <CardMotion dir={dir} layout={motionLayout} merged={mergedNumbers} around={motionAround}>
                        {sections.map((section) => {
                            const isOpen = turnOpen(section.turn);
                            const turnLeftovers = leftoverTurns[section.turn] ?? [];
                            const turnEntries = entries[section.turn] ?? [];
                            const count = sectionCount(section.turn, turnEntries, section.prs) + turnLeftovers.length;
                            const groups = leadGroups[section.turn];
                            return (
                                <ReviewsSection
                                    key={section.turn}
                                    icon={TurnSectionGlyphs[section.turn]}
                                    title={t(TurnTitleKeys[section.turn])}
                                    count={count > 0 ? count : undefined}
                                    summary={
                                        turnSummary(section.turn, section.prs) ??
                                        (turnLeftovers.length > 0
                                            ? leftoversSummary(words, turnLeftovers.length)
                                            : undefined)
                                    }
                                    open={isOpen}
                                    onToggle={() => ReviewsFolds.getInstance().set(section.turn, !isOpen)}
                                    testId={`reviews-section-${section.turn}-toggle`}
                                    working={
                                        turnEntries.some((e) => entryWorks(e, cards))
                                            ? t("reviews.sections.working")
                                            : undefined
                                    }
                                    actions={
                                        section.turn === checkTurn ? (
                                            <CheckAgentsButton check={check} scope={groupScope} count={listed.length} />
                                        ) : undefined
                                    }
                                    data-testid={`reviews-section-${section.turn}`}
                                >
                                    {section.turn === checkTurn ? <CheckAgentsReport check={check} /> : null}
                                    {section.turn === queueTurn ? queueBlock(true) : null}
                                    {section.turn === "waiting" && batchPointer ? (
                                        <BlockRows>
                                            <BatchPointer run={batchRun} ids={shownIds} />
                                        </BlockRows>
                                    ) : null}
                                    {isOpen && count > 0 ? (
                                        <>
                                            {groups
                                                ? groups.map((group) => {
                                                      const folded = groupFolded(section.turn, group);
                                                      return (
                                                          <Fragment key={`group:${group.lead}`}>
                                                              <LeadGroupHeader
                                                                  lead={group.lead}
                                                                  subs={group.subs}
                                                                  count={group.rows.length}
                                                                  onFilter={
                                                                      group.lead === NoLead
                                                                          ? undefined
                                                                          : () => view.only(group.lead)
                                                                  }
                                                                  open={
                                                                      group.lead === NoLead && groups.length > 1
                                                                          ? !folded
                                                                          : undefined
                                                                  }
                                                                  onToggle={
                                                                      group.lead === NoLead && groups.length > 1
                                                                          ? () => setNoAgentOpen((v) => !v)
                                                                          : undefined
                                                                  }
                                                              />
                                                              {folded ? null : (
                                                                  <BlockRows
                                                                      role="list"
                                                                      data-testid={`reviews-section-${section.turn}-list`}
                                                                  >
                                                                      {group.rows.map((entry) =>
                                                                          renderEntry(entry, section.turn)
                                                                      )}
                                                                  </BlockRows>
                                                              )}
                                                          </Fragment>
                                                      );
                                                  })
                                                : null}
                                            {groups == null || turnLeftovers.length > 0 ? (
                                                <BlockRows
                                                    role="list"
                                                    data-testid={`reviews-section-${section.turn}-list`}
                                                >
                                                    {groups == null
                                                        ? turnEntries.map((entry) => renderEntry(entry, section.turn))
                                                        : null}
                                                    {turnLeftovers.map((row) => (
                                                        <LeftoverOwnerCard
                                                            key={`leftover:${row.leftover.branch}`}
                                                            dir={dir}
                                                            row={row}
                                                            repoUrl={answer.url}
                                                            filled={filled === `leftover:${row.leftover.branch}`}
                                                        />
                                                    ))}
                                                </BlockRows>
                                            ) : null}
                                        </>
                                    ) : null}
                                </ReviewsSection>
                            );
                        })}
                    </CardMotion>
                    <OthersWaitLine
                        local={hiddenWaiting.length}
                        elsewhere={elsewhere.waits}
                        revealed={revealed}
                        onToggle={() => setRevealed((v) => !v)}
                        onOpenProject={(id) => ReviewsProjectFilter.getInstance().choose(workspaceId, id)}
                        className="mt-8"
                    />
                    <ProjectTail
                        dir={dir}
                        answer={answer}
                        blockId={blockId}
                        names={view.names}
                        defaultOpen={bottomOpen}
                    />
                </div>
            </div>
        </div>
    );
}
