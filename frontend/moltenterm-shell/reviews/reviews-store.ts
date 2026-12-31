// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The Reviews view's entry points (FR-REV-001-AC3, DS-REV-012): the widget opens the view, Mission Control's Pull
// requests waiting block opens it on one PR, and a row opens that PR's Review tab (FR-REV-002).

import { atoms } from "@/app/store/global";
import { globalStore } from "@/app/store/jotaiStore";
import { makeORef, reloadWaveObject } from "@/app/store/wos";
import { RpcApi } from "@/app/store/wshclientapi";
import { TabRpcClient } from "@/app/store/wshrpcutil";
import { fireAndForget } from "@/util/util";
import { atom, PrimitiveAtom } from "jotai";
import { AgentStates } from "../agent-state-store";
import type { PanelOrigin } from "../app-panel-model";
import { t } from "../i18n/i18n";
import { errorPhrase, phrase, type Phrase } from "../i18n/phrase";
import { serverText } from "../i18n/server-text";
import { openMoltentermView } from "../open-view";
import { showTabFromHere } from "../opener-tab";
import { requestAssist } from "../review/review-assist";
import type { ReviewCleanupPr, ReviewCleanupResult } from "../review/review-cleanup";
import {
    askReviewFinish,
    askReviewInvestigate,
    askReviewRebase,
    markReviewReady,
    openReviewTab,
    ReviewPrInfo,
    ReviewPrMetaKey,
    ReviewStackedPr,
} from "../review/review-client";
import { panelOf } from "../review/review-explanation-panel";
import { wireExplanationSource } from "../review/review-explanation-wire";
import { requestFile } from "../review/review-file-request";
import { MoltentermReviewView } from "../review/review-model";
import { showPanel } from "../review/review-panels";
import type { PlaceFamily } from "../review/review-place-model";
import {
    openSheetExplanation,
    openSheetValidate,
    ReviewValidateHost,
    ReviewValidateModel,
} from "../review/review-validate-model";
import { DurableSessions } from "../sessions/sessions-store";
import { AgentChoiceAnswer, agentChoiceOf, agentStartOf, askAgentChoice, showStartedAgent } from "./agent-choice";
import { askAssistedReview } from "./assisted-review-ask";
import { askLeadResume } from "./lead-resume";
import { BusyAgent, QueuedAsk, ReviewsAskQueue } from "./reviews-ask-queue";
import { reviewsGet, reviewsRerunFailed } from "./reviews-client";
import { leadRef, showLead } from "./reviews-lead";
import { ReviewsMerges } from "./reviews-merges";
import {
    blockersText,
    cleanupRebaseAsks,
    investigateBlockers,
    LeadFacts,
    markReadyError,
    MoltentermReviewsView,
    RebaseAsk,
    rebaseAskKey,
    rebaseAskShown,
    rebaseOutcome,
    RebaseOutcome,
    refusedRebasePr,
    repoOfPrUrl,
    ReviewPr,
    reviewPrOfCleanup,
} from "./reviews-model";
import { keptOut } from "./reviews-queue-model";
import { SharedReadiedAtom, SharedReviewsAnswersAtom } from "./reviews-state-atoms";
import { checkAgentsPlan, CheckReport, prLeft, PrTaskKind } from "./reviews-task-model";

// The PR a Reviews view brings into sight and marks, asked by another surface; or, by its branch, a future PR's
// Upcoming entry (number 0, #962).
export type ReviewsFocus = { dir: string; number: number; branch?: string; at: number };

export type ReviewsValidateSheet = { model: ReviewValidateModel; blockId?: string };

// The window a row's click opens (FR-REV-040): the explanation's model, the pull request it is for, and how it follows the
// row's newer state.
export type ReviewsExplainSheet = {
    model: ReviewValidateModel;
    blockId?: string;
    dir: string;
    repo: string;
    number: number;
    follow: (next: ReviewPrInfo) => void;
};

export type ReviewsGroupAsk = { dir: string; numbers: number[]; at: number };

// What a pull request's row and the window its click opens run and last said, one state for both (FR-REV-040 AC-6): the
// action that runs (a second button of the same action is busy too), what an ask answered and the task it answered, and the
// error a plain action left. head, errorHead: the pull request's head when the outcome, or the error, landed; each is forgotten
// once the head moves.
export type RowRun = {
    busy: string;
    head: string;
    outcome: RebaseOutcome;
    task: PrTaskKind;
    error: Phrase;
    errorHead: string;
};

export const NoRowRun: RowRun = { busy: null, head: "", outcome: null, task: null, error: null, errorHead: "" };

// The error a plain action left, while the pull request has the head it had then.
export function shownError(run: RowRun, head: string | undefined): Phrase {
    return run.error != null && run.errorHead === (head ?? "") ? run.error : null;
}

function phraseOf(done: Phrase | boolean | void): Phrase {
    return typeof done === "object" ? done : null;
}

// What a run still says for the pull request as the list reads it now: an outcome goes once the head moved, except the line
// that says the state changed (#2145), which is the card's answer to a click and the moved head is why it was said.
export function shownOutcome(run: RowRun, head: string | undefined): RebaseOutcome {
    const outcome = run.outcome;
    return outcome != null && (outcome.stale || run.head === (head ?? "")) ? outcome : null;
}

export class ReviewsModel {
    private static instance: ReviewsModel = null;

    focusAtom = atom(null) as PrimitiveAtom<ReviewsFocus>;
    // The rebases asked from the rows (#683), by rebaseAskKey.
    rebaseAsksAtom = atom({}) as PrimitiveAtom<Record<string, RebaseAsk>>;
    // The drafts marked ready from MoltenTerm (#687), by rebaseAskKey: splitReviews moves them at once.
    readiedAtom = SharedReadiedAtom;
    // A row's Validate sheet, open with no Review tab (#707), in the Reviews panel blockId.
    validateSheetAtom = atom(null) as PrimitiveAtom<ReviewsValidateSheet>;
    stopSheet: () => void = null;
    // The window a row's click opens (FR-REV-040), in the Reviews panel blockId.
    explainSheetAtom = atom(null) as PrimitiveAtom<ReviewsExplainSheet>;
    stopExplain: () => void = null;
    // The check-and-finish asks still open, by rebaseAskKey (#1779).
    finishAsks = new Map<string, Promise<RebaseOutcome>>();
    // What a hand-off found out of date (#2145, FR-REV-022 AC22), by rebaseAskKey: the line the card keeps until its
    // next ask, as the refreshed PR may move it to another section.
    staleAtom = atom({}) as PrimitiveAtom<Record<string, Phrase>>;
    // What each row's actions run and said, by rebaseAskKey: read by the row and by the window its click opens.
    rowRunsAtom = atom({}) as PrimitiveAtom<Record<string, RowRun>>;
    // The actions that only open something and have not ended, by rebaseAskKey and action: the same one runs once at a time.
    openings = new Set<string>();
    // The PRs the developer took out of the group merge (#1108, FR-REV-024), by project folder: kept while the app
    // runs, forgotten once a PR leaves the list. Every queueable PR is in by default.
    groupOutAtom = atom({}) as PrimitiveAtom<Record<string, number[]>>;
    // A Validate sheet's Merge both in order (#2953): the Reviews list of dir opens the group merge's confirmation on
    // these PRs, once.
    groupAskAtom = atom(null) as PrimitiveAtom<ReviewsGroupAsk>;

    private constructor() {}

    static getInstance(): ReviewsModel {
        if (ReviewsModel.instance == null) {
            ReviewsModel.instance = new ReviewsModel();
        }
        return ReviewsModel.instance;
    }

    // Opens the Reviews view of the active tab (or focuses it), on a PR when one is named, else on the Upcoming entry
    // of a branch when one is named. From a call to action inside a panel, origin opens it beside that panel in the same
    // view (#1844).
    async openReviews(dir?: string, number?: number, branch?: string, origin?: PanelOrigin): Promise<void> {
        if (dir && number) {
            globalStore.set(this.focusAtom, { dir, number, at: Date.now() });
        } else if (dir && branch) {
            globalStore.set(this.focusAtom, { dir, number: 0, branch, at: Date.now() });
        }
        await openMoltentermView(MoltentermReviewsView, origin);
    }

    // Merge both in order from a Validate sheet (#2953): the PR and the open PRs it is built on go to the group merge,
    // whose confirmation shows the order and starts nothing until the developer does.
    async askGroupMerge(dir: string, numbers: number[], origin?: PanelOrigin): Promise<void> {
        if (!dir || (numbers?.length ?? 0) === 0) {
            return;
        }
        globalStore.set(this.groupAskAtom, { dir, numbers, at: Date.now() });
        await this.openReviews(dir, numbers[numbers.length - 1], undefined, origin);
    }

    // takeGroupAsk: the list of dir takes the ask once; null when there is none for it.
    takeGroupAsk(dir: string): ReviewsGroupAsk {
        const ask = globalStore.get(this.groupAskAtom);
        if (ask == null || ask.dir !== dir) {
            return null;
        }
        globalStore.set(this.groupAskAtom, null);
        return ask;
    }

    // The Review tab of an open PR another one is built on (#2953), from what the Validate plan read of it on GitHub.
    async openStackedBase(dir: string, repo: string, base: ReviewStackedPr): Promise<void> {
        const workspaceId = globalStore.get(atoms.workspace)?.oid;
        if (!dir || !repo || base == null || !workspaceId) {
            return;
        }
        const { tabid } = await openReviewTab(workspaceId, {
            dir,
            repo,
            number: base.number,
            title: base.title,
            url: base.url,
            headref: base.headref,
            baseref: base.baseref,
            headoid: base.headoid,
        });
        showTabFromHere(tabid);
    }

    // A row's action: the PR's Review tab in this workspace, created the first time, shown after. file: the Review tab
    // shows that file's diff (the Validate window's Explanation, FR-REV-038 AC3).
    async openPullRequestReview(dir: string, pr: ReviewPr, repo?: string, file?: string): Promise<void> {
        const workspaceId = globalStore.get(atoms.workspace)?.oid;
        const repoName = repo || repoOfPrUrl(pr?.url);
        if (!dir || pr == null || !workspaceId || !repoName) {
            return;
        }
        const tabId = await openPullRequestTab(workspaceId, dir, pr, repoName);
        if (file) {
            await requestFile(tabId, file);
        }
        showTabFromHere(tabId);
    }

    // A card's Assisted review (FR-REV-033): the confirmation first; on Start the agent the Review tab opens with the
    // agent on the left of the diff, on Diff only it opens as a row's click does, on Cancel nothing opens. It tells
    // whether the review opened, so the Validate window that asked closes only then.
    async openAssistedReview(dir: string, pr: ReviewPr, repo?: string): Promise<boolean> {
        const repoName = repo || repoOfPrUrl(pr?.url);
        if (!dir || pr == null || !repoName) {
            return false;
        }
        const choice = await askAssistedReview(dir, { number: pr.number, branch: pr.branch, base: pr.base });
        const workspaceId = globalStore.get(atoms.workspace)?.oid;
        if (choice == null || !workspaceId) {
            return false;
        }
        const tabId = await openPullRequestTab(workspaceId, dir, pr, repoName);
        if (choice === "agent") {
            await requestAssist(tabId);
        }
        showTabFromHere(tabId);
        return true;
    }

    // A row's Validate (#683, #707): the Validate sheet opens in place, over this tab, with no Review tab; it shows the
    // plan, and merging stays the developer's click there. blockId is the Reviews panel that shows it.
    openValidate(dir: string, pr: ReviewPr, repo?: string, blockId?: string, family?: PlaceFamily) {
        const repoName = repo || repoOfPrUrl(pr?.url);
        // A PR MoltenTerm merged (#898) offers no validation, even from a row drawn before the merge.
        if (!dir || pr == null || !repoName || ReviewsMerges.getInstance().isMerged(dir, pr.number)) {
            return;
        }
        this.closeValidateSheet();
        this.closeExplanation();
        wireExplanationSource();
        const opened = openSheetValidate(
            reviewPrInfo(dir, pr, repoName),
            () => this.openPullRequestReview(dir, pr, repoName),
            {
                panel: { ...panelOf(pr), family },
                assistedReview: () => this.openAssistedReview(dir, pr, repoName),
                showFile: (path) => this.openPullRequestReview(dir, pr, repoName, path),
                rebase: this.rebaseGestureOf(dir, pr, repoName),
            }
        );
        const unsub = globalStore.sub(opened.model.validateAtom, () => {
            if (!globalStore.get(opened.model.validateAtom).open) {
                this.closeValidateSheet();
            }
        });
        this.stopSheet = () => {
            unsub();
            opened.stop();
        };
        globalStore.set(this.validateSheetAtom, { model: opened.model, blockId });
    }

    // The Validate window's Rebase with the agent (FR-REV-038): the row's own gesture, and what the row already knows of
    // it, the ask it shows until the PR's head changes or one waiting for a busy agent.
    rebaseGestureOf(dir: string, pr: ReviewPr, repo: string): NonNullable<ReviewValidateHost["rebase"]> {
        return {
            ask: (refused) => this.askRebase(dir, refusedRebasePr(pr, refused), repo),
            asked: () => {
                const ask = globalStore.get(this.rebaseAsksAtom)[rebaseAskKey(dir, pr.number)];
                if (rebaseAskShown(ask, pr)) {
                    return { name: ask.name };
                }
                const queued = ReviewsAskQueue.getInstance().get(dir, pr.number);
                return queued?.kind === "rebase" ? { name: queued.agent?.name, queued: true } : null;
            },
        };
    }

    closeValidateSheet() {
        const stop = this.stopSheet;
        this.stopSheet = null;
        stop?.();
        globalStore.set(this.validateSheetAtom, null);
    }

    // A click on a pull request's row (FR-REV-040): the window with its explanation opens in place, over this tab, in the
    // Reviews panel blockId. It asks nothing of the pull request and merges nothing; its own buttons are the review's.
    openExplanation(dir: string, pr: ReviewPr, repo?: string, blockId?: string) {
        const repoName = repo || repoOfPrUrl(pr?.url);
        if (!dir || pr == null || !repoName) {
            return;
        }
        this.closeExplanation();
        wireExplanationSource();
        const opened = openSheetExplanation(reviewPrInfo(dir, pr, repoName), {
            panel: panelOf(pr),
            assistedReview: () => this.openAssistedReview(dir, pr, repoName),
            showFile: (path) => this.openPullRequestReview(dir, pr, repoName, path),
            openReview: () => this.openPullRequestReview(dir, pr, repoName),
        });
        // A file opened or the review chosen closes the window through the model: the sheet follows it.
        const unsub = globalStore.sub(opened.model.validateAtom, () => {
            if (!globalStore.get(opened.model.validateAtom).open) {
                this.closeExplanation();
            }
        });
        this.stopExplain = () => {
            unsub();
            opened.stop();
        };
        globalStore.set(this.explainSheetAtom, {
            model: opened.model,
            blockId,
            dir,
            repo: repoName,
            number: pr.number,
            follow: opened.follow,
        });
    }

    closeExplanation() {
        const stop = this.stopExplain;
        this.stopExplain = null;
        stop?.();
        globalStore.set(this.explainSheetAtom, null);
    }

    // A row's Ask for a rebase (#683): the agent on the PR's branch gets it. With none there, the developer chooses how
    // one starts (#758): out of sight, or in its own tab shown by this window; never the PR's Review tab. An agent
    // reached marks the row until the PR's head changes. mergedPr: the merge that put the PR in conflict (#691).
    // unstack: the closed PR the branch was built on (#2953), whose commits the agent leaves out.
    async askRebase(
        dir: string,
        pr: ReviewPr,
        repo: string,
        mergedPr?: number,
        unstack?: number
    ): Promise<RebaseOutcome> {
        const outcome = await this.askRebaseOnce(dir, pr, repo, null, mergedPr, unstack);
        if (outcome?.kind !== "offer") {
            return outcome;
        }
        const choice = await askAgentChoice({
            kind: "rebase",
            number: pr.number,
            branch: pr.branch,
            base: pr.base,
            agent: outcome.agent,
            ...agentChoiceOf(outcome.result),
        });
        if (choice == null) {
            return null;
        }
        return this.askRebaseOnce(dir, pr, repo, choice, mergedPr, unstack);
    }

    private async askRebaseOnce(
        dir: string,
        pr: ReviewPr,
        repo: string,
        choice: AgentChoiceAnswer,
        mergedPr?: number,
        unstack?: number
    ): Promise<RebaseOutcome> {
        const mode = choice?.mode;
        const repoName = repo || repoOfPrUrl(pr?.url);
        if (!dir || pr == null || !repoName) {
            return null;
        }
        let outcome: RebaseOutcome;
        try {
            const result = await askReviewRebase({
                repo: repoName,
                number: pr.number,
                dir,
                headref: pr.branch,
                baseref: pr.base,
                headoid: pr.headoid,
                title: pr.tickettitle || pr.title,
                url: pr.url,
                ticket: pr.ticket,
                mergedpr: mergedPr || undefined,
                unstack: unstack || undefined,
                cannotrebase: pr.merge === "cannotrebase" || undefined,
                ...(mode != null ? agentStartOf("rebase", pr.number, mode, choice.agent) : {}),
            });
            this.showStarted(showStartedAgent(mode, result));
            outcome = rebaseOutcome(result);
        } catch (e) {
            outcome = rebaseOutcome(null, errorPhrase(e));
        }
        this.noteTask(dir, pr, "rebase", outcome);
        return outcome;
    }

    // An ask that took the developer to the agent's tab closes the window of the row, which would stay over that tab (it is
    // drawn over the whole window); what the ask answered stays on the row (rowRunsAtom).
    private showStarted(shown: boolean) {
        if (shown) {
            this.closeExplanation();
        }
    }

    // noteTask records the work an agent took on a PR (#954): its row's agent line then follows it to done or stuck.
    // markReady: the ask was Resume on a draft (#1212), whose last step is the agent's: the task is not done while the
    // PR is a draft.
    noteTask(dir: string, pr: ReviewPr, kind: PrTaskKind, outcome: RebaseOutcome, markReady?: boolean) {
        if (!dir || pr == null) {
            return;
        }
        const key = rebaseAskKey(dir, pr.number);
        this.noteStale(key, outcome?.stale ? outcome.text : null);
        if (outcome?.kind !== "asked") {
            return;
        }
        const asks = globalStore.get(this.rebaseAsksAtom);
        globalStore.set(this.rebaseAsksAtom, {
            ...asks,
            [key]: {
                kind,
                name: outcome.name,
                blockId: outcome.blockId,
                head: pr.headoid ?? "",
                at: Date.now(),
                ...(markReady && pr.draft ? { markReady: true } : {}),
            },
        });
    }

    // noteStale keeps the line a hand-off left on its card, or forgets it (text null) once the card is asked again.
    noteStale(key: string, text: Phrase) {
        const shown = globalStore.get(this.staleAtom);
        if ((shown[key] ?? null) === text) {
            return;
        }
        const next = { ...shown };
        if (text == null) {
            delete next[key];
        } else {
            next[key] = text;
        }
        globalStore.set(this.staleAtom, next);
    }

    rowRun(key: string): RowRun {
        return globalStore.get(this.rowRunsAtom)[key] ?? NoRowRun;
    }

    // A run with nothing left to show leaves no entry.
    private setRowRun(key: string, patch: Partial<RowRun>) {
        const shown = globalStore.get(this.rowRunsAtom);
        const next = { ...(shown[key] ?? NoRowRun), ...patch };
        const all = { ...shown };
        if (next.busy == null && next.outcome == null && next.error == null) {
            delete all[key];
        } else {
            all[key] = next;
        }
        globalStore.set(this.rowRunsAtom, all);
    }

    // A row's ask of an agent, or the window's: one runs at a time for a pull request, and the one that runs is busy on both.
    // false when another runs already.
    runRowAsk(dir: string, pr: ReviewPr, id: string, kind: PrTaskKind, fn: () => Promise<RebaseOutcome>): boolean {
        const key = rebaseAskKey(dir, pr.number);
        if (this.rowRun(key).busy != null) {
            return false;
        }
        this.setRowRun(key, { busy: id, outcome: null, task: kind });
        this.noteStale(key, null);
        fireAndForget(async () => {
            try {
                this.setRowRun(key, { outcome: await fn(), head: this.headNow(dir, pr) });
            } finally {
                this.setRowRun(key, { busy: null });
            }
        });
        return true;
    }

    // The head the list shows for the pull request now: an answer lands on it, not on the head the click was made on, which a push
    // may have moved while the action ran.
    private headNow(dir: string, pr: ReviewPr): string {
        const answer = globalStore.get(SharedReviewsAnswersAtom)[dir];
        const listed = [...(answer?.ready ?? []), ...(answer?.drafts ?? [])].find((p) => p.number === pr.number);
        return (listed ?? pr).headoid ?? "";
    }

    // What an action could not do, kept on the row; an action that went well takes a former error off.
    private setRowError(dir: string, pr: ReviewPr, error: Phrase) {
        const key = rebaseAskKey(dir, pr.number);
        if (error != null || this.rowRun(key).error != null) {
            this.setRowRun(key, { error, errorHead: this.headNow(dir, pr) });
        }
    }

    // A plain action of a row or of its window: what it could not do stays on the row, even when the window that ran it closed.
    runRowPhrase(dir: string, pr: ReviewPr, id: string, fn: () => Promise<Phrase>): boolean {
        const key = rebaseAskKey(dir, pr.number);
        if (this.rowRun(key).busy != null) {
            return false;
        }
        this.setRowRun(key, { busy: id, error: null });
        fireAndForget(async () => {
            try {
                this.setRowError(dir, pr, await fn());
            } catch (e) {
                this.setRowError(dir, pr, errorPhrase(e));
            } finally {
                this.setRowRun(key, { busy: null });
            }
        });
        return true;
    }

    // An action that takes the developer elsewhere (leavesWindow), run from a window: the window closes first, so that nothing
    // acts behind its scrim, and what the action could not do is told on the row, which is still there. false, with the
    // window left open, when another action of the pull request runs.
    leaveRow(
        dir: string,
        pr: ReviewPr,
        id: string,
        close: () => void,
        fn: () => Promise<Phrase | boolean | void>
    ): boolean {
        if (this.rowBusy(dir, pr.number) != null) {
            return false;
        }
        close();
        return this.runRowPhrase(dir, pr, id, async () => phraseOf(await fn()));
    }

    // An action that only opens something (a panel, a page, another card, a dialog) asks nothing of the pull request: it runs
    // whatever the pull request runs, waits for no busy state and holds none, and what it could not do is told on the row. The
    // window that runs it closes first, as for leaveRow. false when the same action is opening still.
    openRow(
        dir: string,
        pr: ReviewPr,
        id: string,
        close: () => void,
        fn: () => Promise<Phrase | boolean | void>
    ): boolean {
        const opening = `${rebaseAskKey(dir, pr.number)}:${id}`;
        if (this.openings.has(opening)) {
            return false;
        }
        this.openings.add(opening);
        close();
        fireAndForget(async () => {
            let said: Phrase = null;
            try {
                said = phraseOf(await fn());
            } catch (e) {
                said = errorPhrase(e);
            } finally {
                this.openings.delete(opening);
            }
            this.setRowError(dir, pr, said);
        });
        return true;
    }

    rowBusy(dir: string, number: number): string {
        return this.rowRun(rebaseAskKey(dir, number)).busy;
    }

    // Marking ready and re-running the checks keep their own confirmation, but they hold the row's busy while they send, so the
    // other button of the pull request is busy too, and the same action is not sent twice. false when something runs already:
    // the action goes on all the same (it asks, it never blocks, #943), and releases nothing.
    holdRowRun(dir: string, number: number, id: string): boolean {
        const key = rebaseAskKey(dir, number);
        if (this.rowRun(key).busy != null) {
            return false;
        }
        this.setRowRun(key, { busy: id });
        return true;
    }

    releaseRowRun(dir: string, number: number, id: string) {
        const key = rebaseAskKey(dir, number);
        if (this.rowRun(key).busy === id) {
            this.setRowRun(key, { busy: null });
        }
    }

    clearRowOutcome(dir: string, number: number) {
        const key = rebaseAskKey(dir, number);
        if (this.rowRun(key).outcome != null) {
            this.setRowRun(key, { outcome: null, task: null });
        }
    }

    // What a pull request said at a head it no longer has is forgotten: the head moved (shownOutcome, shownError).
    forgetMovedRowRun(dir: string, number: number, head: string | undefined) {
        const key = rebaseAskKey(dir, number);
        const run = this.rowRun(key);
        const outcomeGone = run.outcome != null && shownOutcome(run, head) == null;
        const errorGone = run.error != null && shownError(run, head) == null;
        if (outcomeGone || errorGone) {
            this.setRowRun(key, {
                ...(outcomeGone ? { outcome: null, task: null } : {}),
                ...(errorGone ? { error: null } : {}),
            });
        }
    }

    // A project's errors are forgotten when its panel opens again: they said what an action could not do then.
    clearRowErrors(dir: string) {
        const prefix = `${dir}#`;
        for (const [key, run] of Object.entries(globalStore.get(this.rowRunsAtom))) {
            if (key.startsWith(prefix) && run.error != null) {
                this.setRowRun(key, { error: null });
            }
        }
    }

    // forgetLeftRowRuns: what a pull request that left the list said is forgotten, unless it still runs.
    forgetLeftRowRuns(dir: string, listed: readonly ReviewPr[]) {
        const shown = globalStore.get(this.rowRunsAtom);
        const here = new Set(listed.map((pr) => rebaseAskKey(dir, pr.number)));
        const prefix = `${dir}#`;
        const kept = Object.fromEntries(
            Object.entries(shown).filter(([key, run]) => !key.startsWith(prefix) || here.has(key) || run.busy != null)
        );
        if (Object.keys(kept).length !== Object.keys(shown).length) {
            globalStore.set(this.rowRunsAtom, kept);
        }
    }

    // setInGroupMerge (#1108): a queue step's checkbox, or its card's menu, puts a PR into the group merge or takes it
    // out.
    setInGroupMerge(dir: string, number: number, inGroup: boolean) {
        const shown = globalStore.get(this.groupOutAtom);
        const out = (shown[dir] ?? []).filter((n) => n !== number);
        if (!inGroup) {
            out.push(number);
        }
        globalStore.set(this.groupOutAtom, { ...shown, [dir]: out });
    }

    // forgetLeftGroupOut: the PRs taken out that left the list are forgotten; one that comes back is in again.
    forgetLeftGroupOut(dir: string, listed: readonly ReviewPr[]) {
        const shown = globalStore.get(this.groupOutAtom);
        const out = shown[dir];
        if (out == null) {
            return;
        }
        const kept = keptOut(out, listed);
        if (kept.length === out.length) {
            return;
        }
        globalStore.set(this.groupOutAtom, { ...shown, [dir]: kept });
    }

    // queueAsk (#1062, FR-REV-022 AC12): "Hand the rebase to {name} after its task": the task waits for the busy agent
    // and goes to it, with no dialog, once it is neither working nor waiting.
    queueAsk(
        dir: string,
        pr: ReviewPr,
        repo: string,
        kind: PrTaskKind,
        agent: BusyAgent,
        mergedPr?: number,
        markReady?: boolean
    ) {
        const queue = this.askQueue();
        queue.queue({ dir, repo, pr, kind, agent, mergedPr, markReady });
    }

    // askQueue: the queue of asks, sending through this model and watching the agents' states once it is first used.
    askQueue(): ReviewsAskQueue {
        const queue = ReviewsAskQueue.getInstance();
        if (queue.sender != null) {
            return queue;
        }
        const states = AgentStates.getInstance();
        queue.sender = (ask) => this.sendQueued(ask);
        queue.statesOf = () => globalStore.get(states.dataAtom);
        queue.unsubscribe = globalStore.sub(states.dataAtom, () => queue.check(globalStore.get(states.dataAtom)));
        return queue;
    }

    sendQueued(ask: QueuedAsk): Promise<RebaseOutcome> {
        switch (ask.kind) {
            case "investigate":
                return this.investigateOnce(ask.dir, ask.pr, ask.repo, null);
            case "finish":
                return this.finishOnce(ask.dir, ask.pr, ask.repo, null, ask.markReady);
        }
        return this.askRebaseOnce(ask.dir, ask.pr, ask.repo, null, ask.mergedPr);
    }

    // Retry (#954): the same task again, with the PR as the list reads it now. The agent that took it gets it in its
    // session; when that session is gone, the developer chooses how a new one starts, as for the first ask.
    retryTask(dir: string, pr: ReviewPr, repo: string, kind: PrTaskKind): Promise<RebaseOutcome> {
        if (kind === "investigate") {
            return this.investigate(dir, pr, repo);
        }
        if (kind === "finish") {
            return this.askFinish(dir, pr, repo);
        }
        return this.askRebase(dir, pr, repo);
    }

    // Check and finish one PR (#954), from its row's Retry: the agent on the branch, else the developer's choice.
    // markReady (#1212): Resume on a draft its agent stopped before marking ready, in a workflow without Human Testing.
    // lead (#1779): Resume hands the work to the lead agent that owns it, running or resumed on the developer's choice,
    // before the agent on the branch; New agent and the other tasks pass none. A second call for a PR whose ask is still
    // open (a double click, another listener) joins that ask: one click reaches an agent once.
    askFinish(dir: string, pr: ReviewPr, repo: string, markReady?: boolean, lead?: LeadFacts): Promise<RebaseOutcome> {
        const key = rebaseAskKey(dir, pr?.number);
        const open = this.finishAsks.get(key);
        if (open != null) {
            return open;
        }
        const asked = this.askFinishOnce(dir, pr, repo, markReady, lead).finally(() => this.finishAsks.delete(key));
        this.finishAsks.set(key, asked);
        return asked;
    }

    private async askFinishOnce(
        dir: string,
        pr: ReviewPr,
        repo: string,
        markReady?: boolean,
        lead?: LeadFacts
    ): Promise<RebaseOutcome> {
        const outcome = await this.finishOnce(dir, pr, repo, null, markReady, lead);
        if (outcome?.kind === "leadgone") {
            return this.resumeGoneLead(dir, pr, repo, markReady, lead, outcome);
        }
        if (outcome?.kind !== "offer") {
            return outcome;
        }
        const choice = await askAgentChoice({
            kind: "finish",
            number: pr.number,
            branch: pr.branch,
            base: pr.base,
            prAgent: pr.agents?.find((a) => (a.agent ?? "") !== "")?.agent ?? "",
            agent: outcome.agent,
            ...agentChoiceOf(outcome.result),
        });
        if (choice == null) {
            return null;
        }
        return this.finishOnce(dir, pr, repo, choice, markReady);
    }

    // The lead that owns the work no longer runs (#1779): the developer chooses to resume its session, to start a new
    // agent the usual way, or to do nothing. Nothing starts before the answer.
    private async resumeGoneLead(
        dir: string,
        pr: ReviewPr,
        repo: string,
        markReady: boolean,
        lead: LeadFacts,
        gone: RebaseOutcome
    ): Promise<RebaseOutcome> {
        const answer = await askLeadResume({
            number: pr.number,
            name: gone.result?.firstname || lead?.name || "",
            agent: gone.result?.agentname || lead?.agentName || "",
            folder: gone.result?.leadfolder ?? "",
            guessed: gone.result?.leadguessed ?? true,
            losses: serverText(gone.result?.leadlossestext, gone.result?.leadlosses),
        });
        if (answer === "resume") {
            return this.finishOnce(dir, pr, repo, null, markReady, lead, true);
        }
        if (answer === "new") {
            return this.askFinishOnce(dir, pr, repo, markReady);
        }
        return null;
    }

    private async finishOnce(
        dir: string,
        pr: ReviewPr,
        repo: string,
        choice: AgentChoiceAnswer,
        markReady?: boolean,
        lead?: LeadFacts,
        resumeLead?: boolean
    ): Promise<RebaseOutcome> {
        const mode = choice?.mode;
        const repoName = repo || repoOfPrUrl(pr?.url);
        if (!dir || pr == null || !repoName) {
            return null;
        }
        const left = prLeft(pr);
        let outcome: RebaseOutcome;
        try {
            const result = await askReviewFinish({
                repo: repoName,
                number: pr.number,
                dir,
                headref: pr.branch,
                baseref: pr.base,
                headoid: pr.headoid,
                title: pr.tickettitle || pr.title,
                url: pr.url,
                ticket: pr.ticket,
                conflicts: left.conflicts || undefined,
                cannotrebase: left.cannotRebase || undefined,
                failedchecks: left.failedChecks.length > 0 ? left.failedChecks : undefined,
                changesrequested: left.changesRequested || undefined,
                noreport: left.noReport || undefined,
                markready: (markReady && pr.draft) || undefined,
                ...(lead != null ? { lead: leadRef(lead) } : {}),
                ...(lead != null && resumeLead
                    ? {
                          resumelead: true,
                          workspaceid: globalStore.get(atoms.workspace)?.oid,
                          tabname: t("reviews.lead.tab", { number: pr.number }),
                      }
                    : {}),
                ...(mode != null ? agentStartOf("finish", pr.number, mode, choice.agent) : {}),
            });
            this.showStarted(showStartedAgent(mode, result));
            // Only the developer's own Resume shows the lead: Check the agents may reach a lead per PR (#1955), and
            // nothing opens unasked.
            if (lead != null) {
                this.showStarted(showLead(result));
            }
            outcome = rebaseOutcome(result, null, "finish");
        } catch (e) {
            outcome = rebaseOutcome(null, errorPhrase(e), "finish");
        }
        this.noteTask(dir, pr, "finish", outcome, markReady);
        return outcome;
    }

    // Check the agents (#954, FR-REV-022 AC8), on the developer's click: each listed PR with something left goes to the
    // agent on its branch; a busy agent is left alone; the PRs whose agent is gone wait for startOffers.
    async checkAgents(dir: string, repo: string, prs: ReviewPr[]): Promise<CheckReport> {
        const plan = checkAgentsPlan(prs);
        const report: CheckReport = {
            checked: plan.checked,
            needs: plan.needs.length,
            sent: 0,
            busy: 0,
            offers: [],
            started: 0,
            failed: 0,
        };
        for (const pr of plan.needs) {
            const outcome = await this.finishOnce(dir, pr, repo, null);
            switch (outcome?.kind) {
                case "asked":
                    report.sent++;
                    break;
                case "offer":
                    report.offers.push(pr);
                    break;
                case "info":
                    // Out of date (#2145): what the list said was left is gone, so it needs no work after all.
                    if (outcome.stale) {
                        report.needs--;
                    } else {
                        report.busy++;
                    }
                    break;
                default:
                    report.failed++;
            }
        }
        return report;
    }

    // The developer's confirmation after Check the agents: a new agent, out of sight, on each PR whose agent is gone.
    async startOffers(dir: string, repo: string, report: CheckReport): Promise<CheckReport> {
        const next: CheckReport = { ...report, offers: [] };
        for (const pr of report.offers) {
            const outcome = await this.finishOnce(dir, pr, repo, { mode: "background" });
            if (outcome?.kind === "asked") {
                next.started++;
            } else {
                next.failed++;
            }
        }
        return next;
    }

    // Open its work (#954): the PR's diff (the Review tab's review block) beside the agent's terminal, in the agent's
    // tab, then that tab shown with the terminal focused. A diff of the PR already there is shown again, not doubled.
    async openAgentWork(dir: string, pr: ReviewPr, repo: string, blockId: string): Promise<Phrase> {
        const repoName = repo || repoOfPrUrl(pr?.url);
        if (!dir || pr == null || !repoName || !blockId) {
            return phrase("reviewsAgents.work.failed", { message: "" });
        }
        try {
            const info = await RpcApi.BlockInfoCommand(TabRpcClient, blockId);
            const tabId = info?.tabid;
            if (!tabId) {
                return phrase("reviewsAgents.work.gone");
            }
            const prInfo = reviewPrInfo(dir, pr, repoName);
            if (!(await tabHasReviewOf(tabId, prInfo))) {
                await RpcApi.CreateBlockCommand(TabRpcClient, {
                    tabid: tabId,
                    blockdef: { meta: { view: MoltentermReviewView, [ReviewPrMetaKey]: prInfo } as MetaType },
                    targetblockid: blockId,
                    targetaction: "splitright",
                });
            }
            await showPanel(blockId);
        } catch (e) {
            return phrase("reviewsAgents.work.failed", { message: errorPhrase(e) });
        }
        return null;
    }

    // Stop (#954, #933's Stop): the agent's session ends; what it pushed stays. Answers the error in plain words.
    async stopAgent(blockId: string): Promise<Phrase> {
        const sessions = DurableSessions.getInstance();
        const session = globalStore.get(sessions.dataAtom)?.sessions?.find((s) => s.blockid === blockId);
        if (session == null || !session.canend) {
            return phrase("reviewsAgents.stop.noSession");
        }
        try {
            await sessions.end(session.id);
        } catch (e) {
            return phrase("reviewsAgents.stop.failed", { message: errorPhrase(e) });
        }
        return null;
    }

    // The rebases the cleanup after a merge asked (#691) mark their Reviews rows like a row's click.
    noteCleanupRebases(dir: string, cleanup: ReviewCleanupResult) {
        if (!dir || cleanup == null) {
            return;
        }
        const asks = globalStore.get(this.rebaseAsksAtom);
        const next = cleanupRebaseAsks(asks, dir, cleanup);
        if (next !== asks) {
            globalStore.set(this.rebaseAsksAtom, next);
        }
    }

    // Start an agent on a PR the merge of mergedPr put in conflict (#691), from the Validate sheet: Ask for a rebase,
    // with the same choice (#758).
    startCleanupAgent(
        dir: string,
        repo: string,
        base: string,
        pr: ReviewCleanupPr,
        mergedPr?: number
    ): Promise<RebaseOutcome> {
        return this.askRebase(dir, reviewPrOfCleanup(pr, base), repo, mergedPr);
    }

    // Investigate (#797), on a row whose check failed: the agent on the PR's branch reads the failed checks; with none
    // there, the developer chooses how one starts, as for a rebase. Nothing starts before that click.
    async investigate(dir: string, pr: ReviewPr, repo: string): Promise<RebaseOutcome> {
        const outcome = await this.investigateOnce(dir, pr, repo, null);
        if (outcome?.kind !== "offer") {
            return outcome;
        }
        const choice = await askAgentChoice({
            kind: "investigate",
            number: pr.number,
            branch: pr.branch,
            base: pr.base,
            agent: outcome.agent,
            checks: blockersText(pr),
            ...agentChoiceOf(outcome.result),
        });
        if (choice == null) {
            return null;
        }
        return this.investigateOnce(dir, pr, repo, choice);
    }

    private async investigateOnce(
        dir: string,
        pr: ReviewPr,
        repo: string,
        choice: AgentChoiceAnswer
    ): Promise<RebaseOutcome> {
        const mode = choice?.mode;
        const repoName = repo || repoOfPrUrl(pr?.url);
        if (!dir || pr == null || !repoName) {
            return null;
        }
        try {
            const result = await askReviewInvestigate({
                repo: repoName,
                number: pr.number,
                dir,
                headref: pr.branch,
                baseref: pr.base,
                headoid: pr.headoid,
                title: pr.tickettitle || pr.title,
                url: pr.url,
                ticket: pr.ticket,
                ...investigateBlockers(pr),
                ...(mode != null ? agentStartOf("investigate", pr.number, mode, choice.agent) : {}),
            });
            this.showStarted(showStartedAgent(mode, result));
            const outcome = rebaseOutcome(result, null, "investigate");
            this.noteTask(dir, pr, "investigate", outcome);
            return outcome;
        } catch (e) {
            return rebaseOutcome(null, errorPhrase(e), "investigate");
        }
    }

    // Rerun failed jobs (#797), after the row's confirmation: wavesrv reruns the runs of the failed checks and tells
    // their outcome by a notification; the list reads GitHub again. Answers the error in plain words, null on success.
    async rerunFailed(dir: string, number: number): Promise<{ error: Phrase; checks: string[] }> {
        if (!dir || !number) {
            return { error: phrase("reviews.ci.rerun.failed", { message: "" }), checks: [] };
        }
        try {
            const result = await reviewsRerunFailed(dir, number);
            fireAndForget(async () => {
                await reviewsGet(dir, true);
            });
            return { error: null, checks: result?.checks ?? [] };
        } catch (e) {
            return { error: phrase("reviews.ci.rerun.failed", { message: errorPhrase(e) }), checks: [] };
        }
    }

    // Mark ready for review (#687), from a draft's row or its Review tab: gh pr ready, then the list moves the PR to
    // Waiting for review and asks GitHub again. Answers the error in plain words, null on success.
    async markReady(dir: string, number: number, repo: string): Promise<Phrase> {
        if (!dir || !number || !repo) {
            return markReadyError(null);
        }
        let error: Phrase;
        try {
            error = markReadyError(await markReviewReady({ repo, number, dir }));
        } catch (e) {
            error = markReadyError(null, errorPhrase(e));
        }
        if (error) {
            return error;
        }
        const key = rebaseAskKey(dir, number);
        globalStore.set(this.readiedAtom, { ...globalStore.get(this.readiedAtom), [key]: Date.now() });
        fireAndForget(async () => {
            await reviewsGet(dir, true);
        });
        return null;
    }
}

// openPullRequestTab returns the PR's Review tab in the workspace, created the first time (a row's click, `molten review`).
export async function openPullRequestTab(
    workspaceId: string,
    dir: string,
    pr: ReviewPr,
    repo: string
): Promise<string> {
    const { tabid } = await openReviewTab(workspaceId, reviewPrInfo(dir, pr, repo));
    return tabid;
}

// tabHasReviewOf: the tab already holds a review block of the PR (Open its work twice does not double the diff).
async function tabHasReviewOf(tabId: string, pr: ReviewPrInfo): Promise<boolean> {
    const tab = await reloadWaveObject<Tab>(makeORef("tab", tabId));
    for (const blockId of tab?.blockids ?? []) {
        const block = await reloadWaveObject<Block>(makeORef("block", blockId));
        const shown = block?.meta?.[ReviewPrMetaKey] as ReviewPrInfo;
        if (block?.meta?.view === MoltentermReviewView && shown?.number === pr.number && shown?.repo === pr.repo) {
            return true;
        }
    }
    return false;
}

// reviewPrInfo is the PR as a Review tab and the Validate sheet know it, from a Reviews row.
export function reviewPrInfo(dir: string, pr: ReviewPr, repo: string): ReviewPrInfo {
    return {
        dir,
        repo,
        number: pr.number,
        title: pr.tickettitle || pr.title,
        url: pr.url,
        headref: pr.branch,
        baseref: pr.base,
        headoid: pr.headoid,
        baseoid: pr.baseoid,
        ticket: pr.ticket,
    };
}
