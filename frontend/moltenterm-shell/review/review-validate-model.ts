// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The Validate sheet's state and actions (FR-REV-012), apart from the Review tab (#707): a Review tab owns one, and a
// Reviews row's Validate opens one in place, with no Review tab. It follows one PR's review store (the merge record and
// the cleanup's outcome), reads the plan, merges on the developer's click and handles the worktrees the cleanup kept.

import { atoms } from "@/app/store/global";
import { globalStore } from "@/app/store/jotaiStore";
import { fireAndForget } from "@/util/util";
import { atom, Atom, PrimitiveAtom } from "jotai";
import { getLocale } from "../i18n/i18n";
import { errorPhrase, type Phrase } from "../i18n/phrase";
import { BatchRuns, queueValidated } from "../reviews/reviews-batch-client";
import { reviewsGet } from "../reviews/reviews-client";
import { ReviewsMerges } from "../reviews/reviews-merges";
import type { RebaseOutcome } from "../reviews/reviews-model";
import { removeKeptWorktree, removeLeftover, ReviewCleanupStepResult } from "./review-cleanup";
import {
    reviewExplainFacts,
    reviewMerge,
    reviewMergeCancel,
    ReviewMergeMethod,
    ReviewMergePlan,
    reviewMergePlan,
    ReviewMergeRecord,
    ReviewPrInfo,
    reviewState,
    ReviewState,
    subscribeReviewState,
} from "./review-client";
import { withLists, type ExplainFacts } from "./review-explain-facts";
import type { PrExplanation } from "./review-explanation";
import type { ExplainPanelTicket } from "./review-explanation-model";
import {
    ExplanationHint,
    explanationSource,
    ExplanationSource,
    knownTickets,
    sameLanguage,
} from "./review-explanation-source";
import { chosenMethod, mergeRunning, queuesOnClick } from "./review-merge";
import { closePanels } from "./review-panels";
import type { PlaceFamily } from "./review-place-model";
import type { WindowStepId } from "./review-validate-flow";

// Validate's window (FR-REV-012, FR-REV-038): the plan read on opening it, the developer's confirmation of its warnings,
// and the plan whose merge was clicked, so the window follows that merge in the review store.
export type ReviewValidateState = {
    open: boolean;
    loading: boolean;
    plan?: ReviewMergePlan;
    error?: string;
    override: boolean;
    // The step the developer went to; none until they do (review-validate-flow.ts decides which one shows).
    step?: WindowStepId;
    // What GitHub says of the PR for the Explanation step and the Cleanup's ticket row, read when the window opens and
    // once more when the cleanup ends. facts is absent until read; factsFailed: it could not be.
    facts?: ExplainFacts;
    factsFailed?: boolean;
    // The agent's explanation (FR-REV-039), from the registered source: absent when none was asked.
    explanation?: PrExplanation;
    explaining?: boolean;
    // The merge method chosen in the sheet (#673): the plan's default until the developer picks another.
    method?: ReviewMergeMethod;
    clicked?: string;
    // The agent worktree's removal the developer confirmed after the merge's cleanup is running.
    confirming?: boolean;
    // The sheet reopened from the header's Validated state (#686): the merge's result, read-only.
    result?: boolean;
    // The click put the PR in the merge queue (FR-REV-026).
    queued?: boolean;
    // What became of the developer's Rebase with the agent, asked from a conflict (FR-REV-038): none until asked.
    rebase?: ValidateRebase;
    // The head the plan stood on when the rebase was asked: a re-check that reads another head leaves the ask behind.
    rebasehead?: string;
};

// The Integration panel's own gesture, asked from the window: the agent on the branch gets it, else the developer
// chooses how one starts. asking is the wait for the agent or for that choice; the others are the gesture's outcome,
// kept as a phrase and worded where it shows, so a language switch changes it too.
export type ValidateRebase =
    | { phase: "asking" }
    | { phase: "asked"; name?: string; text: Phrase }
    | { phase: "info"; text: Phrase }
    | { phase: "failed"; text: Phrase };

// rebaseState: what the window shows of an outcome. No outcome is a developer who gave up the choice: nothing to show.
export function rebaseState(outcome: RebaseOutcome): ValidateRebase | undefined {
    switch (outcome?.kind) {
        case "asked":
            return { phase: "asked", name: outcome.name, text: outcome.text };
        case "failed":
            return { phase: "failed", text: outcome.text };
        case "info":
        case "leadgone":
        case "offer":
            return { phase: "info", text: outcome.text };
    }
    return undefined;
}

// A rebase asked or failed belongs to the head the plan stood on when it was asked. The agent pushes its rebased head
// and the developer checks again: a plan read on another head leaves the ask behind, whatever it finds, so "Rebase
// asked" never stays over a head that still conflicts and hides the button for good. A wait that has not answered yet
// stays.
export function rebaseAfterRead(
    v: Pick<ReviewValidateState, "rebase" | "rebasehead">,
    plan: ReviewMergePlan
): Pick<ReviewValidateState, "rebase" | "rebasehead"> {
    const stale =
        v.rebase != null && v.rebase.phase !== "asking" && v.rebasehead != null && v.rebasehead !== plan?.headoid;
    return stale ? { rebase: undefined, rebasehead: undefined } : { rebase: v.rebase, rebasehead: v.rebasehead };
}

// Where the sheet shows. In a Review tab, the merged footer offers to close the tab (#686) and new commits are
// reviewed there; with no tab (#707), the sheet only closes and new commits open the PR's Review tab.
export type ReviewValidateHost = {
    inTab: boolean;
    reviewNewCommits(): Promise<void>;
    closeTab?(): void;
    // Whether the host knows the PR merged elsewhere (a Review tab: the list or GitHub said so).
    isMerged?(): boolean;
    // What the Integration panel's row said of the PR's ticket and of its agent: the Explanation's words until the
    // window's own read answers. A Review tab has none. family: the parts of the ticket as the panel's ticket card lists
    // them, so the place the window draws and the card never disagree.
    panel?: { ticket?: ExplainPanelTicket; agent?: string; family?: PlaceFamily; title?: string };
    // The Integration panel's own Assisted review (FR-REV-033): its confirmation, then the review opened. true when the
    // developer went on to the review, so the window gives way to it.
    assistedReview?(): Promise<boolean>;
    // Opens the PR's review on a file (FR-REV-038 AC3).
    showFile?(path: string): Promise<void>;
    // Opens the PR's review as a click on its row did before the explanation (FR-REV-040 AC-5).
    openReview?(): Promise<void>;
    // The Integration panel's own Rebase with the agent (ReviewsModel.askRebase), for a PR in conflict: the agent on the
    // branch, else the developer's choice of how one starts. asked: the ask the panel holds for this head, or one that
    // waits for a busy agent, null when none. available: false where the PR is not one of the panel's list. refused: the
    // plan says GitHub cannot rebase the PR (#3188), which the list may not know, and the agent is told why.
    rebase?: {
        ask(refused?: boolean): Promise<RebaseOutcome>;
        asked(): { name?: string; queued?: boolean } | null;
        available?(): boolean;
    };
};

const ClosedSheet: ReviewValidateState = { open: false, loading: false, override: false };

export class ReviewValidateModel {
    prAtom: Atom<ReviewPrInfo>;
    stateAtom: PrimitiveAtom<ReviewState>;
    validateAtom = atom(ClosedSheet) as PrimitiveAtom<ReviewValidateState>;
    host: ReviewValidateHost;
    // The head a panel row showed (FR-REV-037 AC7): the plan reads the head again and stops on another one, so the
    // developer never merges code the row did not stand for. A Review tab sends none: it keeps the head it reviewed.
    rowHead?: string;
    // Counts the openings of the window, so the facts GitHub answers to a former one never land in the next.
    opening = 0;
    // The explanation's reads: which one is the latest (an answer to an earlier one, or to a window closed since, never
    // shows), the language the last one was made in, and what stops listening to the source's events.
    explanationLang?: string;
    // The head the last read or ask was made for: GitHub's head can arrive after it (the facts), and then it is read again.
    explanationHead?: string;
    explanationRead = 0;
    explanationStop?: () => void;

    constructor(prAtom: Atom<ReviewPrInfo>, stateAtom: PrimitiveAtom<ReviewState>, host: ReviewValidateHost) {
        this.prAtom = prAtom;
        this.stateAtom = stateAtom;
        this.host = host;
    }

    pr(): ReviewPrInfo {
        return globalStore.get(this.prAtom);
    }

    // applyState takes the store's state; a merge that just ended refreshes the Reviews list once (DS-REV-001: right
    // after a MoltenTerm action).
    applyState(state: ReviewState) {
        const before = globalStore.get(this.stateAtom)?.merge;
        globalStore.set(this.stateAtom, state);
        const after = state?.merge;
        this.noteMerge(after);
        if (after == null || !mergeRunning(before) || mergeRunning(after) || before.planid !== after.planid) {
            return;
        }
        const pr = this.pr();
        fireAndForget(async () => {
            await reviewsGet(pr.dir, true);
        });
    }

    // noteMerge tells the Reviews list a merge it must not wait GitHub for (#898): merged here, or refused because the PR
    // was merged away.
    noteMerge(record: ReviewMergeRecord) {
        const merged = record?.state === "merged";
        if (!merged && record?.refused !== "mergedaway") {
            return;
        }
        const pr = this.pr();
        if (pr == null) {
            return;
        }
        ReviewsMerges.getInstance().note(pr.dir, {
            number: pr.number,
            mergedat: merged ? record.endedat || undefined : undefined,
            base: pr.baseref,
            oid: merged ? record.mergedoid || undefined : undefined,
            title: pr.title,
            url: pr.url,
            branch: pr.headref,
            ticket: pr.ticket,
            byyou: merged,
        });
    }

    // Whether the PR is known merged (#898), so no validation starts on it.
    isMerged(): boolean {
        const pr = this.pr();
        if (pr == null) {
            return false;
        }
        return (
            globalStore.get(this.stateAtom)?.merge?.state === "merged" ||
            ReviewsMerges.getInstance().isMerged(pr.dir, pr.number) ||
            (this.host.isMerged?.() ?? false)
        );
    }

    // Validate (FR-REV-012, AC1): the plan sheet opens on a fresh read of the PR. Nothing merges until Merge is
    // clicked on it. On a merged PR (#898) no validation starts: the merge's result shows when MoltenTerm made it.
    async openValidate(step?: WindowStepId) {
        if (this.isMerged()) {
            if (globalStore.get(this.stateAtom)?.merge?.state === "merged") {
                this.openValidateResult();
            }
            return;
        }
        globalStore.set(this.validateAtom, { open: true, loading: true, override: false, step });
        this.beginOpening();
        await this.loadPlan();
    }

    // What the window reads when it opens on a plan. Each opening has its number: what GitHub answers to a former opening
    // never lands in the next one (loadFacts). The source's events are checked against the number of the opening that
    // subscribed, so a window opened again while it is open (Validate again, a sheet request) listens anew: the former
    // subscription would ignore every event.
    beginOpening() {
        this.stopExplanation();
        this.opening++;
        fireAndForget(() => this.loadFacts());
        fireAndForget(() => this.loadExplanation());
    }

    // The Validated state's click (#686): the window shows the merge's result, read-only.
    openValidateResult() {
        globalStore.set(this.validateAtom, { open: true, loading: false, override: false, result: true });
        this.opening++;
        fireAndForget(() => this.loadFacts());
    }

    // Goes to a step the developer chose. The window ignores it while a merge is under way or done: going back would
    // show a plan that no longer stands (review-validate-flow.ts, navLocked).
    setStep(step: WindowStepId) {
        globalStore.set(this.validateAtom, (v) => ({ ...v, step }));
    }

    // Whether the window still shows the opening an answer was asked for: closed, or opened again since, it lands nowhere.
    inOpening(opening: number) {
        return (v: ReviewValidateState) => v.open && opening === this.opening;
    }

    // What GitHub says of the PR, read on opening the window and once more when the cleanup ends: never on a timer.
    async loadFacts() {
        const pr = this.pr();
        if (pr == null) {
            return;
        }
        const current = this.inOpening(this.opening);
        try {
            const answer = await reviewExplainFacts({
                dir: pr.dir,
                repo: pr.repo,
                number: pr.number,
                ticket: pr.ticket,
            });
            const facts = withLists(answer);
            globalStore.set(this.validateAtom, (v) => (current(v) ? { ...v, facts, factsFailed: false } : v));
            if (current(globalStore.get(this.validateAtom))) {
                this.readExplanationAgainOnANewHead();
            }
        } catch (e) {
            console.log("[review] the facts of the pull request could not be read", e);
            globalStore.set(this.validateAtom, (v) => (current(v) ? { ...v, factsFailed: true } : v));
        }
    }

    // The agent's explanation, when a source is registered (review-explanation-source.ts). A source that cannot answer
    // leaves the ticket's own text on the Explanation step.
    async loadExplanation() {
        const pr = this.pr();
        const source = explanationSource();
        if (pr == null || source == null) {
            return;
        }
        const current = this.inOpening(this.opening);
        this.followExplanation(pr, source, current);
        const language = getLocale();
        const hint = this.explanationHint();
        this.explanationLang = language;
        this.explanationHead = hint.headoid;
        const read = ++this.explanationRead;
        try {
            this.takeExplanation(await source.read(pr, hint), pr, language, hint, read, current);
        } catch (e) {
            console.log("[review] the explanation could not be read", e);
        }
    }

    // Explain in the interface's language: an agent is asked once, on the developer's click.
    async askExplanation(language: string) {
        const pr = this.pr();
        const source = explanationSource();
        if (pr == null || source == null) {
            return;
        }
        const current = this.inOpening(this.opening);
        const hint = this.explanationHint();
        this.explanationLang = language;
        this.explanationHead = hint.headoid;
        const read = ++this.explanationRead;
        globalStore.set(this.validateAtom, (v) => ({ ...v, explaining: true }));
        try {
            this.takeExplanation(await source.ask(pr, language, hint), pr, language, hint, read, current);
        } catch (e) {
            console.log("[review] the explanation could not be asked", e);
            const failed: PrExplanation = { state: "failed", lang: language, reason: "unavailable", retry: true };
            this.takeExplanation(failed, pr, language, hint, read, current);
        } finally {
            globalStore.set(this.validateAtom, (v) => (current(v) ? { ...v, explaining: false } : v));
        }
    }

    // What the window knows of the PR for the source: the head it shows, and the tickets it knows the PR is for. GitHub's
    // head (read on opening) wins over the row's, which can be older.
    explanationHint(): ExplanationHint {
        const pr = this.pr();
        const facts = globalStore.get(this.validateAtom).facts;
        return {
            headoid: facts?.headoid || pr?.headoid || undefined,
            tickets: knownTickets(pr?.ticket, this.host.panel?.ticket?.number, facts?.ticket, facts?.closing),
        };
    }

    // An answer shows only while the window is open and when it is the latest read, for the PR, the language and the head
    // the window shows now: a slower answer of an earlier read, of a window closed since, or for another PR, head or
    // language is dropped.
    takeExplanation(
        explanation: PrExplanation,
        pr: ReviewPrInfo,
        language: string,
        hint: ExplanationHint,
        read: number,
        current: (v: ReviewValidateState) => boolean
    ) {
        if (read !== this.explanationRead || !current(globalStore.get(this.validateAtom))) {
            return;
        }
        const now = this.pr();
        if (now?.repo !== pr.repo || now?.number !== pr.number) {
            return;
        }
        if (!sameLanguage(language, getLocale())) {
            return;
        }
        if (explanation?.lang && !sameLanguage(explanation.lang, language)) {
            return;
        }
        if (hint.headoid && hint.headoid !== this.explanationHint().headoid) {
            return;
        }
        globalStore.set(this.validateAtom, (v) => (current(v) ? { ...v, explanation } : v));
    }

    // The facts hold GitHub's head, which the row's can be older than: an explanation read for the row's head is read again
    // for GitHub's, so the window never shows the text of a head GitHub has left as the current one.
    readExplanationAgainOnANewHead() {
        const head = this.explanationHint().headoid;
        if (this.explanationLang == null || !head || !this.explanationHead || head === this.explanationHead) {
            return;
        }
        fireAndForget(() => this.loadExplanation());
    }

    // The source tells when the agent finished or failed, while the window is open and no longer: what it tells is the
    // latest state, and goes through the same checks as an answer.
    followExplanation(pr: ReviewPrInfo, source: ExplanationSource, current: (v: ReviewValidateState) => boolean) {
        if (this.explanationStop != null || source.subscribe == null || !current(globalStore.get(this.validateAtom))) {
            return;
        }
        this.explanationStop = source.subscribe(
            pr,
            (explanation) => {
                const read = ++this.explanationRead;
                this.takeExplanation(explanation, pr, getLocale(), this.explanationHint(), read, current);
            },
            () => this.explanationHint()
        );
    }

    stopExplanation() {
        this.explanationStop?.();
        this.explanationStop = null;
        this.explanationLang = null;
        this.explanationRead++;
    }

    // The interface language changed while the window is open: the text shown is in the other one and goes, then the
    // source is read again in the new language.
    languageChanged(language: string) {
        if (this.explanationLang == null || sameLanguage(language, this.explanationLang)) {
            return;
        }
        globalStore.set(this.validateAtom, (v) => (v.open ? { ...v, explanation: undefined, explaining: false } : v));
        fireAndForget(() => this.loadExplanation());
    }

    // The Explanation's Assisted review: the Integration panel's own confirmation, then the review. The window closes
    // only when the review opened; Cancel leaves it where it is.
    async assistedReview() {
        if (this.host.assistedReview == null) {
            return;
        }
        if (await this.host.assistedReview()) {
            this.closeValidate();
        }
    }

    // A click on a file of the Explanation (FR-REV-038 AC3): the review opens on that file and the window gives way.
    async showFile(path: string) {
        if (this.host.showFile == null) {
            return;
        }
        this.closeValidate();
        await this.host.showFile(path);
    }

    // See the changes (FR-REV-040 AC-5): the review opens as a click on the row did, and the window gives way.
    async showChanges() {
        if (this.host.openReview == null) {
            return;
        }
        this.closeValidate();
        await this.host.openReview();
    }

    // Whether the explanation can be asked of an agent: a source is registered.
    canExplain(): boolean {
        return explanationSource() != null;
    }

    // Whether the host has the panel's rebase gesture for this PR.
    canRebase(): boolean {
        const rebase = this.host.rebase;
        return rebase != null && (rebase.available?.() ?? true);
    }

    // Rebase with the agent (FR-REV-038): the panel's own gesture, whose outcome the window keeps. Nothing is asked twice
    // while it waits; a developer who gives up the choice leaves the window as it was.
    async askRebase() {
        if (!this.canRebase() || globalStore.get(this.validateAtom).rebase?.phase === "asking") {
            return;
        }
        const current = this.inOpening(this.opening);
        const plan = globalStore.get(this.validateAtom).plan;
        const head = plan?.headoid;
        globalStore.set(this.validateAtom, (v) => ({ ...v, rebase: { phase: "asking" }, rebasehead: head }));
        let outcome: RebaseOutcome;
        try {
            outcome = await this.host.rebase.ask(!!plan?.cannotrebase);
        } catch (e) {
            outcome = { kind: "failed", text: errorPhrase(e) };
        }
        globalStore.set(this.validateAtom, (v) => (current(v) ? { ...v, rebase: rebaseState(outcome) } : v));
    }

    async loadPlan() {
        const pr = this.pr();
        globalStore.set(this.validateAtom, (v) => ({ ...v, loading: true, error: null }));
        try {
            const plan = await reviewMergePlan({
                dir: pr.dir,
                repo: pr.repo,
                number: pr.number,
                ticket: pr.ticket,
                head: this.rowHead || undefined,
            });
            globalStore.set(this.validateAtom, (v) =>
                v.open
                    ? {
                          ...v,
                          loading: false,
                          plan,
                          override: false,
                          method: chosenMethod(plan, v.method),
                          ...rebaseAfterRead(v, plan),
                      }
                    : v
            );
        } catch (e) {
            globalStore.set(this.validateAtom, (v) => ({ ...v, loading: false, error: String(e?.message ?? e) }));
        }
    }

    closeValidate() {
        this.opening++;
        this.stopExplanation();
        globalStore.set(this.validateAtom, ClosedSheet);
    }

    // Close the Review tab from the merged sheet (#686): through the tab's own close path.
    closeValidateAndTab() {
        this.closeValidate();
        this.host.closeTab?.();
    }

    setValidateOverride(override: boolean) {
        globalStore.set(this.validateAtom, (v) => ({ ...v, override }));
    }

    // On a release pull request (#2562) the confirmation depends on the method: a new pick asks again, so a box ticked
    // for the warnings never confirms a squash or a rebase unread.
    setValidateMethod(method: ReviewMergeMethod) {
        globalStore.set(this.validateAtom, (v) => {
            if (!v.plan?.methods?.includes(method)) {
                return v;
            }
            const override = v.plan.release != null && method !== v.method ? false : v.override;
            return { ...v, method, override };
        });
    }

    // merge is the developer's click (AC5): wavesrv checks the plan and the head again, then reports in the store. A
    // plan that waits only for the CI goes to the merge queue instead, which merges it once green (FR-REV-026).
    async merge() {
        const pr = this.pr();
        const v = globalStore.get(this.validateAtom);
        if (v.plan == null || v.clicked != null) {
            return;
        }
        if (queuesOnClick(v.plan)) {
            await this.queue();
            return;
        }
        globalStore.set(this.validateAtom, (s) => ({ ...s, clicked: v.plan.id, error: null }));
        try {
            const record = await reviewMerge(pr.repo, pr.number, v.plan.id, v.override, chosenMethod(v.plan, v.method));
            this.noteMerge(record);
            // The store's event may have come first with a newer step of this merge.
            globalStore.set(this.stateAtom, (state) =>
                state && state.merge?.planid !== record.planid ? { ...state, merge: record } : state
            );
        } catch (e) {
            globalStore.set(this.validateAtom, (s) => ({ ...s, clicked: null, error: String(e?.message ?? e) }));
        }
    }

    // queue: Validate while CI runs, bound to the plan's head, method and confirmed warnings (FR-REV-026 AC1).
    async queue() {
        const pr = this.pr();
        const v = globalStore.get(this.validateAtom);
        globalStore.set(this.validateAtom, (s) => ({ ...s, clicked: v.plan.id, error: null }));
        try {
            const workspaceid = globalStore.get(atoms.workspace)?.oid;
            await queueValidated(pr, v.plan, v.override, chosenMethod(v.plan, v.method), workspaceid);
            globalStore.set(this.validateAtom, (s) => ({ ...s, clicked: null, queued: true }));
        } catch (e) {
            globalStore.set(this.validateAtom, (s) => ({ ...s, clicked: null, error: String(e?.message ?? e) }));
        }
    }

    // withdraw: Cancel validation, until the merge starts (FR-REV-026 AC7).
    async withdraw() {
        const pr = this.pr();
        const base = globalStore.get(this.validateAtom).plan?.baseref || pr.baseref;
        const model = BatchRuns.getInstance();
        const run = model.runOf(pr.dir, base);
        if (run == null) {
            return;
        }
        globalStore.set(this.validateAtom, (s) => ({ ...s, error: null }));
        try {
            await model.withdraw(run, pr.number);
            globalStore.set(this.validateAtom, (s) => ({ ...s, queued: false }));
        } catch (e) {
            globalStore.set(this.validateAtom, (s) => ({ ...s, error: String(e?.message ?? e) }));
        }
    }

    async cancelMerge() {
        const pr = this.pr();
        try {
            await reviewMergeCancel(pr.repo, pr.number);
        } catch (e) {
            globalStore.set(this.validateAtom, (s) => ({ ...s, error: String(e?.message ?? e) }));
        }
    }

    // A worktree the merge's cleanup kept (FR-REV-013, #672), because removing it loses work or a panel still works in
    // it: the panels are closed first, then wavesrv reads the folder again and removes it (the agent worktree with its
    // branch, losing what the sheet named). The outcome comes back in the review store.
    async removeKeptWorktree(step: ReviewCleanupStepResult) {
        const pr = this.pr();
        const ticket = globalStore.get(this.validateAtom).plan?.ticket;
        globalStore.set(this.validateAtom, (s) => ({ ...s, confirming: true, error: null }));
        try {
            await closePanels((step.panels ?? []).map((p) => p.blockid));
            await removeKeptWorktree({ dir: pr.dir, repo: pr.repo, number: pr.number, ticket }, step);
        } catch (e) {
            globalStore.set(this.validateAtom, (s) => ({ ...s, error: String(e?.message ?? e) }));
        } finally {
            globalStore.set(this.validateAtom, (s) => ({ ...s, confirming: false }));
        }
    }

    // A folder a worktree left once git unregistered it (#716): Remove again. The outcome comes back in the review store.
    async removeLeftover(step: ReviewCleanupStepResult) {
        const pr = this.pr();
        const ticket = globalStore.get(this.validateAtom).plan?.ticket;
        globalStore.set(this.validateAtom, (s) => ({ ...s, confirming: true, error: null }));
        try {
            await removeLeftover({ dir: pr.dir, repo: pr.repo, number: pr.number, ticket }, step);
        } catch (e) {
            globalStore.set(this.validateAtom, (s) => ({ ...s, error: String(e?.message ?? e) }));
        } finally {
            globalStore.set(this.validateAtom, (s) => ({ ...s, confirming: false }));
        }
    }

    // After a refusal on new commits (AC2): the sheet closes and the new head is shown where the PR is reviewed.
    async reviewNewCommits() {
        this.closeValidate();
        await this.host.reviewNewCommits();
    }
}

// openSheetExplanation opens the window a click on a pull request's row opens (FR-REV-040): the Explanation of Validate's
// first step with no plan, no merge and no review store to follow. It reads GitHub's facts and the agent's explanation as
// the window opens (never on a timer), and follow gives it the row's newer state: a head that moved reads both again, so a
// text written for the former head is told as former.
export function openSheetExplanation(
    pr: ReviewPrInfo,
    row?: Pick<ReviewValidateHost, "panel" | "assistedReview" | "showFile" | "openReview">
): { model: ReviewValidateModel; follow: (next: ReviewPrInfo) => void; stop: () => void } {
    const prAtom = atom(pr) as PrimitiveAtom<ReviewPrInfo>;
    const model = new ReviewValidateModel(prAtom, atom(null) as PrimitiveAtom<ReviewState>, {
        inTab: false,
        reviewNewCommits: async () => {},
        ...row,
    });
    globalStore.set(model.validateAtom, { open: true, loading: false, override: false });
    model.beginOpening();
    return {
        model,
        follow: (next) => {
            const before = globalStore.get(prAtom);
            globalStore.set(prAtom, next);
            if (next.headoid !== before.headoid || next.ticket !== before.ticket) {
                fireAndForget(() => model.loadFacts());
            }
        },
        stop: () => model.closeValidate(),
    };
}

// openSheetValidate opens a Validate sheet with no Review tab (#707): it reads the PR's review store and follows it
// until the returned stop is called. The sheet itself opens on a fresh plan.
export function openSheetValidate(
    pr: ReviewPrInfo,
    reviewNewCommits: () => Promise<void>,
    row?: Pick<ReviewValidateHost, "panel" | "assistedReview" | "showFile" | "rebase">
): { model: ReviewValidateModel; stop: () => void } {
    const model = new ReviewValidateModel(atom(pr), atom(null) as PrimitiveAtom<ReviewState>, {
        inTab: false,
        reviewNewCommits,
        ...row,
    });
    model.rowHead = pr.headoid;
    let stopped = false;
    const unsub = subscribeReviewState(pr.repo, pr.number, (state) => model.applyState(state));
    fireAndForget(async () => {
        try {
            const state = await reviewState(pr.repo, pr.number);
            // An event may have brought a newer state while the store was read.
            if (!stopped && globalStore.get(model.stateAtom) == null) {
                globalStore.set(model.stateAtom, state);
                model.noteMerge(state?.merge);
            }
        } catch (e) {
            console.log("[review] the review store could not be read", e);
        }
    });
    globalStore.set(model.validateAtom, { open: true, loading: true, override: false });
    model.beginOpening();
    fireAndForget(() => model.loadPlan());
    return {
        model,
        stop: () => {
            stopped = true;
            model.stopExplanation();
            unsub();
        },
    };
}
