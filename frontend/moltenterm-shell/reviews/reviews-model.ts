// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The Reviews view's data (FR-REV-001, DS-REV-001): wavesrv derives the list from Mission Control's collector
// (pkg/molten/mission/reviews.go); this side only words it. The pure helpers live here so they can be tested.

import { t } from "../i18n/i18n";
import { joinPhrases, phrase, serverPhrase, type Phrase } from "../i18n/phrase";
import { type ServerText } from "../i18n/server-text";
import { CheckState } from "../mission/github";
import type { NotRepoText } from "../mission/mission-frame";
import type { ReviewCleanupPr, ReviewCleanupResult } from "../review/review-cleanup";
import type { InvestigateBlockers } from "../review/review-client";
import type { ReviewMergedPr } from "./reviews-merged-model";
import type { SecurityBlock, SecurityOffer, SecurityUnread } from "./reviews-security-model";
import type { PrTaskKind } from "./reviews-task-model";
import type { SecurityFix } from "./security-fix-model";

export const MoltentermReviewsView = "molten-reviews";

// must match the constants in pkg/molten/mission/reviews.go and reviews_rebase.go. cannotrebase (#3188): the pull request
// would merge by rebase and GitHub cannot replay its commits, although the merge itself is clean.
export type ReviewMerge =
    | "clean"
    | "behind"
    | "conflicts"
    | "cannotrebase"
    | "blocked"
    | "failing"
    | "running"
    | "unknown";
// "optional": no report, in a project that does not use SaaSFoundry, whose workflow alone asks for one (#2701).
export type ReviewReportState = "present" | "missing" | "unknown" | "optional";
// A local CI check nothing here runs (#1713, pkg/molten/mission/ci_stalled.go): interrupted (a run of this computer
// stopped), waiting for the approval of the project's commands, or with no run on this computer (it may run on
// another one).
export type CheckRunState = CheckState | "interrupted" | "untrusted" | "notlocal";
export type ReviewCheckState = CheckRunState | "none";

export type ReviewCheck = {
    name: string;
    state: CheckRunState;
    local?: boolean;
    workflow?: string;
    url?: string;
    runid?: number;
    jobid?: number;
    startedat?: string;
    // ms; an interrupted local CI check's last sign of life
    stoppedat?: number;
    // When a finished check ended (RFC 3339), for the card's "CI finished 3 h ago" (#1876); absent while it runs.
    completedat?: string;
};

export type ReviewCi = {
    state: ReviewCheckState;
    success: number;
    failure: number;
    pending: number;
    interrupted?: number;
    untrusted?: number;
    notlocal?: number;
    checks: ReviewCheck[];
};

export type ReviewReport = { state: ReviewReportState; url?: string; where?: "pr" | "ticket" };

// must match ReviewPr in pkg/molten/mission/reviews.go
export type ReviewPr = {
    number: number;
    title: string;
    url: string;
    branch: string;
    base: string;
    headoid?: string;
    baseoid?: string;
    author?: string;
    draft?: boolean;
    createdat: string;
    updatedat: string;
    ticket?: number;
    ticketfrom?: "closing" | "branch";
    // Whether the PR closes its ticket, by GitHub's link or a closing keyword of its body ("Part of #N" keeps it open);
    // absent: not known, which keeps the doubt (FR-REV-037).
    ticketcloses?: "yes" | "no";
    tickettitle?: string;
    ticketurl?: string;
    mergeable?: string;
    mergestate?: string;
    merge: ReviewMerge;
    reviewdecision?: string;
    ci: ReviewCi;
    report: ReviewReport;
    unpublished: number;
    // who worked on the PR, the last agent first (#847); absent: unknown agent
    agents?: AgentSignature[];
    // What the PR waits on, still open (#1841): declared in its body, its author's comments or its ticket, or GitHub's
    // "blocked by" relationship.
    waitson?: ReviewDependency[];
    // The fingerprint of the security block its failed scan belongs to (FR-REV-036), in the answer's securityblocks.
    securityblock?: string;
    // Its review threads, as the reports query read them (FR-REV-037); absent only in an answer from before that field.
    threads?: ReviewThreads;
    // The local CI that waits or works on its head now (#3169); absent when none does.
    localrun?: ReviewLocalRun;
};

// must match ReviewLocalRun in pkg/molten/mission/ci_stalled.go
export type ReviewLocalRun = { id: string; queued?: boolean; startedat: number };

// must match ReviewThreads in pkg/molten/mission/reviews_parts.go
export type ReviewThreads = { read: boolean; unresolved?: number };

// What the review threads of a PR hold back (FR-REV-037): "open" an unresolved thread, "unread" threads nobody could read
// (unknown is never ready), "clear" none left open. An answer with no threads field holds nothing back.
export type ThreadsState = "clear" | "open" | "unread";

export function threadsOf(pr: ReviewPr): ThreadsState {
    if (pr?.threads == null) {
        return "clear";
    }
    if ((pr.threads.unresolved ?? 0) > 0) {
        return "open";
    }
    return pr.threads.read ? "clear" : "unread";
}

// must match ReviewTicketPart and ReviewTicketParts in pkg/molten/mission/reviews_parts.go
export type ReviewTicketPart = {
    number: number;
    title: string;
    url?: string;
    state: "open" | "closed";
    type?: string;
};

export type ReviewTicketParts = {
    number: number;
    title: string;
    url?: string;
    state: "open" | "closed";
    type?: string;
    parts: ReviewTicketPart[];
    // GitHub's count of sub-tickets when it is more than the parts read.
    total?: number;
};

// must match ReviewDependency in pkg/molten/mission/reviews_waits.go
export type ReviewDependency = {
    number: number;
    title?: string;
    url?: string;
    kind?: "pr" | "issue";
    state: string;
    from: "body" | "comment" | "ticket" | "relation";
};

// must match Signature in pkg/molten/agentsign/agentsign.go
export type AgentSignature = { firstname?: string; agent?: string; model?: string; effort?: string };

// must match ReviewsAnswer in pkg/molten/mission/reviews.go
export type ReviewsAnswer = {
    dir: string;
    missing?: boolean;
    state?: "" | "ok" | "nogh" | "loggedout" | "norepo" | "error";
    message?: string;
    repo?: string;
    url?: string;
    target?: string;
    targetfrom?: string;
    ready: ReviewPr[];
    drafts: ReviewPr[];
    merged?: ReviewMergedPr[];
    mergederror?: string;
    prserror?: string;
    githubat?: number;
    refreshing?: boolean;
    reportsat?: number;
    reportserror?: string;
    // The failed dependency or security scans (FR-REV-036): the sets of advisories that block pull requests, the checks
    // that look like the scan until the developer answers, and the scans whose advisories could not be read.
    securityblocks?: SecurityBlock[];
    securityoffers?: SecurityOffer[];
    securityunread?: SecurityUnread[];
    // The fixes of those blocks (FR-REV-036 AC9 to AC13, security-fix-model.ts): the ones in flight and the ones that ended
    // lately.
    securityfixes?: SecurityFix[];
    // The tickets of the listed pull requests that hold parts (FR-REV-037): their direct sub-tickets. partsread: GitHub
    // answered, even with no ticket holding parts; without it the pull requests show as they always did.
    ticketparts?: ReviewTicketParts[];
    partsread?: boolean;
};

export type Tone = "success" | "failure" | "pending" | "neutral";

// rebaseReason (#3188): why the pull request cannot merge before its branch is rebased, "" when nothing asks for it: it
// conflicts with its base, or GitHub refuses the rebase it would merge with. The one test of it, for the card, the queue,
// the counts and the tasks: every one of them treats both the same way, each with its own words.
export type RebaseReason = "conflicts" | "cannotrebase";

export function rebaseReason(pr: ReviewPr): RebaseReason | "" {
    return pr?.merge === "conflicts" || pr?.merge === "cannotrebase" ? pr.merge : "";
}

export function needsRebase(pr: ReviewPr): boolean {
    return rebaseReason(pr) !== "";
}

// refusedRebasePr: the row as the Validate window's plan read it since, when GitHub refuses the rebase and the list does
// not say so yet: what the agent is asked carries that reason.
export function refusedRebasePr(pr: ReviewPr, refused: boolean): ReviewPr {
    return refused && pr != null && !needsRebase(pr) ? { ...pr, merge: "cannotrebase" } : pr;
}

// FR-REV-001-AC2, #683: ready to merge, behind (GitHub updates it at the merge), conflicts (a warning: an agent can
// rebase it), blocked, checking while GitHub computes the mergeability.
export function mergeLabel(merge: ReviewMerge, base: string): { label: string; tone: Tone; title: string } {
    switch (merge) {
        case "clean":
            return { label: t("reviews.merge.clean"), tone: "success", title: t("reviews.merge.cleanTitle") };
        case "behind":
            return {
                label: t("reviews.merge.behind", { base }),
                tone: "neutral",
                title: t("reviews.merge.behindTitle", { base }),
            };
        case "conflicts":
            return {
                label: t("reviews.merge.conflicts", { base }),
                tone: "pending",
                title: t("reviews.merge.conflictsTitle", { base }),
            };
        case "cannotrebase":
            return {
                label: t("reviews.merge.cannotrebase"),
                tone: "pending",
                title: t("reviews.merge.cannotrebaseTitle", { base }),
            };
        case "blocked":
            return {
                label: t("reviews.merge.blocked"),
                tone: "failure",
                title: t("reviews.merge.blockedTitle"),
            };
        case "failing":
            return { label: t("reviews.merge.failing"), tone: "failure", title: t("reviews.merge.failingTitle") };
        case "running":
            return { label: t("reviews.merge.running"), tone: "neutral", title: t("reviews.merge.runningTitle") };
    }
    return { label: t("reviews.merge.pending"), tone: "neutral", title: t("reviews.merge.pendingTitle") };
}

// blockedReasons says why GitHub blocks a PR's merge (#797), from what the row knows: its failed and running checks, a
// conflict, the review decision; else a branch rule the list cannot read.
export function blockedReasons(pr: ReviewPr): string[] {
    const reasons: string[] = [];
    const failed = checksOf(pr.ci, "failure");
    if (failed.length > 0) {
        reasons.push(t("reviews.merge.why.failed", { names: checkNames(failed) }));
    }
    const running = checksOf(pr.ci, "pending");
    if (running.length > 0) {
        reasons.push(t("reviews.merge.why.pending", { names: checkNames(running) }));
    }
    const rebase = rebaseReason(pr);
    if (rebase) {
        reasons.push(t(`reviews.merge.why.${rebase}`, { base: pr.base }));
    }
    switch ((pr.reviewdecision ?? "").toUpperCase()) {
        case "REVIEW_REQUIRED":
            reasons.push(t("reviews.merge.why.review"));
            break;
        case "CHANGES_REQUESTED":
            reasons.push(t("reviews.merge.why.changes"));
            break;
    }
    if (reasons.length === 0) {
        reasons.push(t("reviews.merge.why.rule"));
    }
    return reasons;
}

// mergeLabelOf is a row's merge chip; blocked says why on hover (#797).
export function mergeLabelOf(pr: ReviewPr): { label: string; tone: Tone; title: string } {
    const label = mergeLabel(pr.merge, pr.base);
    if (pr.merge !== "blocked") {
        return label;
    }
    return { ...label, title: t("reviews.merge.blockedWhy", { reasons: blockedReasons(pr).join("; ") }) };
}

// validateBlocked is why a row's Validate cannot open the sheet, "" when it can (#683). It names only what GitHub
// refuses and the row already knows (pkg/molten/review/merge.go's evaluate): a draft, conflicts, a blocked state. Red
// checks GitHub does not require (merge "failing", GitHub's UNSTABLE) never block: the sheet asks to confirm them
// (#943). Running checks and a merge state still computing do not block either: the sheet waits for them. A refused rebase
// (#3188) opens it too: the sheet offers the other methods the repository allows (#2946).
export function validateBlocked(pr: ReviewPr): string {
    if (pr.draft) {
        return t("reviews.validate.draft");
    }
    if (pr.merge === "conflicts") {
        return t("reviews.validate.conflicts", { base: pr.base });
    }
    if (pr.merge === "blocked") {
        return t("reviews.merge.blockedWhy", { reasons: blockedReasons(pr).join("; ") });
    }
    return "";
}

// A rebase asked from a row: to whom, and on which head. It shows until the PR's head changes (the agent pushed).
// The work asked of a PR's agent (#683), by rebaseAskKey; kind (#954): a rebase when absent.
// markReady (#1779): Resume on a draft, whose last step is the agent's.
export type RebaseAsk = {
    name: string;
    head: string;
    at: number;
    kind?: PrTaskKind;
    blockId?: string;
    markReady?: boolean;
};

export function rebaseAskKey(dir: string, number: number): string {
    return `${dir}#${number}`;
}

export function rebaseAskShown(ask: RebaseAsk, pr: ReviewPr): boolean {
    if (ask == null || (ask.kind != null && ask.kind !== "rebase")) {
        return false;
    }
    return !ask.head || !pr.headoid || ask.head === pr.headoid;
}

// cleanupRebaseAsks: the rebases the cleanup after a merge asked (#691), so the Reviews rows show "Rebase asked to
// <name>" as for a row's click. An ask already recorded since is kept.
export function cleanupRebaseAsks(
    asks: Record<string, RebaseAsk>,
    dir: string,
    cleanup: ReviewCleanupResult
): Record<string, RebaseAsk> {
    const others = cleanup?.steps?.find((s) => s.id === "other-prs");
    let rtn = asks;
    for (const pr of others?.prs ?? []) {
        if ((pr.flag !== "rebase-asked" && pr.flag !== "rebase-typed") || !pr.agent) {
            continue;
        }
        const key = rebaseAskKey(dir, pr.number);
        const at = cleanup.endedat ?? 0;
        if ((asks[key]?.at ?? -1) >= at) {
            continue;
        }
        rtn = { ...rtn, [key]: { name: pr.agent, head: pr.headoid ?? "", at } };
    }
    return rtn;
}

// reviewPrOfCleanup is the Reviews row of another PR the cleanup reported, for its Start an agent (#691).
export function reviewPrOfCleanup(pr: ReviewCleanupPr, base: string): ReviewPr {
    return {
        number: pr.number,
        title: pr.title ?? "",
        url: pr.url ?? "",
        branch: pr.branch,
        base,
        headoid: pr.headoid,
        createdat: "",
        updatedat: "",
        merge: "conflicts",
        ci: null,
        report: null,
        unpublished: 0,
    };
}

// must match RestartResult in pkg/molten/review/restart.go, as Ask for a rebase answers it (rebase.go)
export type RebaseResult = {
    status: string;
    reason?: string;
    agentstate?: string;
    branch?: string;
    message?: string;
    messagetext?: ServerText;
    worktree?: string;
    blockid?: string;
    agent?: string;
    agentname?: string;
    firstname?: string;
    briefpath?: string;
    tabid?: string;
    hidden?: boolean;
    // The developer's coding agent (#845).
    chosenagent?: string;
    chosenname?: string;
    agentmissing?: boolean;
    agentsource?: string;
    agents?: { id: string; name: string; installed: boolean }[];
    // The lead agent that owns the work (#1779): the result is about it; leadfolder and leadguessed say where its
    // session would resume and whether that is only the CLI's most recent session of the folder.
    lead?: boolean;
    leadfolder?: string;
    leadguessed?: boolean;
    // What resuming its session loses of the options it was started with (#3177).
    leadlosses?: string;
    leadlossestext?: ServerText;
    // #1955: the result is about a sub-agent of the agent firstname and blockid name: it works on the PR (reason
    // subagentbusy), or its lead was asked to continue it (lead is then set too).
    subagent?: boolean;
    // #2145: the PR's head on GitHub when the hand-off was checked against it (status stale: the one the card did not
    // know); handedat (ms) is when the hand-off the same task already got was sent (reason alreadyhanded).
    head?: string;
    handedat?: number;
};

// The lead agent that owns a PR (#1779, FR-REV-022 AC19): named by the PR's signature, else by the sub-agent registry's
// parent session. agent is its CLI's id when known (a sub-agent's), agentName the CLI as signed; blockId is the
// registry's parent terminal, which wavesrv looks up again.
export type LeadFacts = {
    name: string;
    agent?: string;
    agentName?: string;
    blockId?: string;
    source: "signature" | "subagent";
};

// asked: the agent has it (name), note when the developer still has a step or should know where it went; offer: no
// agent on the branch, the developer chooses how one starts (agent: the one that would, result: wavesrv's offer with
// the agents to switch to); leadgone (#1779): the lead that owns the work no longer runs and its session can be
// resumed (result says where); info and failed: a line. text is worded where it shows (wordPhrase, #1058).
export type RebaseOutcome = {
    kind: "asked" | "offer" | "leadgone" | "info" | "failed";
    name?: string;
    blockId?: string;
    agent?: string;
    result?: RebaseResult;
    text: Phrase;
    note?: boolean;
    // The agent busy on the branch (#1062): the card offers to hand it the task after its own.
    busy?: { blockId: string; name: string };
    // The PR is not what the card said (#2145): nothing was sent. The card keeps the line until its next ask, whatever
    // section the refreshed PR moves it to.
    stale?: boolean;
};

const StaleKeys: Record<string, string> = {
    headmoved: "reviews.rebase.stale.headMoved",
    prclosed: "reviews.rebase.stale.closed",
    problemgone: "reviews.rebase.stale.problemGone",
};

const HeadChars = 7;

// notChosen: the agent already on the branch took the work, not the one the developer chose (#845).
function notChosen(result: RebaseResult, name: string): Phrase {
    if (!result.chosenname || !result.agent || result.chosenagent === result.agent) {
        return null;
    }
    return phrase("reviews.rebase.notChosen", { name, chosen: result.chosenname });
}

function folderOf(path: string): string {
    const parts = (path ?? "").split(/[/\\]/).filter((p) => p !== "");
    return parts[parts.length - 1] ?? "";
}

// The sentences that name what was asked (a rebase, or an investigation of the CI, #797); the others are shared.
const OutcomeKeys = {
    rebase: {
        asked: "reviews.rebase.asked",
        startedHidden: "reviews.rebase.startedHidden",
        offer: "reviews.rebase.offer",
        failed: "reviews.rebase.failed",
    },
    investigate: {
        asked: "reviews.ci.investigate.asked",
        startedHidden: "reviews.ci.investigate.startedHidden",
        offer: "reviews.ci.investigate.offer",
        failed: "reviews.ci.investigate.failed",
    },
    finish: {
        asked: "reviews.check.asked",
        startedHidden: "reviews.check.startedHidden",
        offer: "reviews.check.offer",
        failed: "reviews.check.askFailed",
    },
};

// rebaseOutcome: the line for what wavesrv answered; an agent that took the work carries its terminal (#954).
export function rebaseOutcome(
    result: RebaseResult,
    error?: Phrase,
    what: keyof typeof OutcomeKeys = "rebase"
): RebaseOutcome {
    const outcome = outcomeOf(result, error, what);
    if (outcome?.kind === "asked" && result?.blockid) {
        outcome.blockId = result.blockid;
    }
    return outcome;
}

function outcomeOf(result: RebaseResult, error: Phrase, what: keyof typeof OutcomeKeys): RebaseOutcome {
    const keys = OutcomeKeys[what];
    if (error) {
        return { kind: "failed", text: phrase(keys.failed, { message: error }) };
    }
    if (result == null) {
        return null;
    }
    const name = result.firstname || result.agentname || result.agent || "";
    const vars = {
        name,
        branch: result.branch ?? "",
        folder: folderOf(result.worktree),
        brief: result.briefpath ?? "",
        message: serverPhrase(result.messagetext, result.message ?? ""),
        head: (result.head ?? "").slice(0, HeadChars),
    };
    switch (result.status) {
        case "stale":
            return { kind: "info", stale: true, text: phrase(StaleKeys[result.reason] ?? StaleKeys.problemgone, vars) };
        case "started":
            if (result.lead) {
                return { kind: "asked", name, text: phrase("reviews.lead.started", vars), note: true };
            }
            if (result.hidden) {
                return { kind: "asked", name, text: phrase(keys.startedHidden, vars), note: true };
            }
            return { kind: "asked", name, text: phrase(keys.asked, vars), note: what === "investigate" };
        case "queued":
            return {
                kind: "asked",
                name,
                text: phrase(result.subagent ? "reviews.lead.subagentQueued" : "reviews.lead.queued", vars),
                note: true,
            };
        case "leadgone":
            return { kind: "leadgone", name, text: phrase("reviews.lead.gone", vars), result };
        case "sent": {
            if (result.lead) {
                return {
                    kind: "asked",
                    name,
                    text: phrase(result.subagent ? "reviews.lead.subagentSent" : "reviews.lead.sent", vars),
                    note: true,
                };
            }
            const other = notChosen(result, name);
            return {
                kind: "asked",
                name,
                text: joinPhrases([phrase(keys.asked, vars), other]),
                note: what === "investigate" || other != null,
            };
        }
        case "typed":
            return {
                kind: "asked",
                name,
                text: joinPhrases([phrase("reviews.rebase.typed", vars), notChosen(result, name)]),
                note: true,
            };
        case "offer":
            return { kind: "offer", text: phrase(keys.offer, vars), agent: result.agentname ?? "", result };
        case "noagent":
            if (result.reason === "agentmissing") {
                return {
                    kind: "failed",
                    text: phrase("reviews.rebase.agentmissing", { chosen: result.chosenname ?? "" }),
                };
            }
            return { kind: "failed", text: phrase("reviews.rebase.noagent", vars) };
        case "busy":
            switch (result.reason) {
                case "agentbusy":
                    return {
                        kind: "info",
                        text:
                            result.agentstate === "waiting"
                                ? phrase("reviews.rebase.waiting", vars)
                                : phrase("reviews.rebase.working", vars),
                        busy: result.blockid ? { blockId: result.blockid, name } : undefined,
                    };
                case "subagentbusy":
                case "backgroundbusy":
                    return {
                        kind: "info",
                        text: phrase(
                            result.reason === "subagentbusy"
                                ? "reviews.rebase.subagentWorking"
                                : "reviews.rebase.backgroundWorking",
                            vars
                        ),
                        busy: result.blockid ? { blockId: result.blockid, name } : undefined,
                    };
                case "treeinuse":
                    // Not queued: the agent in the worktree is not working, so waiting for it to stop would never end.
                    return { kind: "info", text: phrase("reviews.rebase.treeInUse", vars) };
                case "inflight":
                    return { kind: "info", text: phrase("reviews.rebase.inflight") };
                case "alreadyhanded":
                    // Not queued behind anybody: the work is already handed over, whoever has it.
                    return {
                        kind: "info",
                        text: phrase(name ? "reviews.rebase.alreadyHanded" : "reviews.rebase.alreadyHandedAnon", vars),
                    };
            }
            return { kind: "info", text: phrase("reviews.rebase.notready", vars) };
    }
    switch (result.reason) {
        case "securitycovered":
            // Every check that fails is the shared dependency scan, which a security fix covers (FR-REV-036 AC14).
            return { kind: "info", text: phrase("reviews.rebase.securityCovered") };
        case "maincheckout":
            return { kind: "failed", text: phrase("reviews.rebase.maincheckout", vars) };
        case "terminal":
            return { kind: "failed", text: phrase("reviews.rebase.terminal") };
    }
    return { kind: "failed", text: phrase(keys.failed, vars) };
}

const CheckStateKeys: Record<CheckRunState, string> = {
    success: "reviews.ci.state.success",
    failure: "reviews.ci.state.failure",
    pending: "reviews.ci.state.pending",
    neutral: "reviews.ci.state.neutral",
    interrupted: "reviews.ci.state.interrupted",
    untrusted: "reviews.ci.state.untrusted",
    notlocal: "reviews.ci.state.notlocal",
};

// The checks shown by name before "+N" (#797).
const NamedChecks = 2;

export function checksOf(ci: ReviewCi, state: CheckRunState): ReviewCheck[] {
    return (ci?.checks ?? []).filter((c) => c.state === state);
}

// checkNames names the first checks, then how many more.
export function checkNames(checks: readonly ReviewCheck[]): string {
    const names = checks.slice(0, NamedChecks).map((c) => c.name);
    if (checks.length <= NamedChecks) {
        return names.join(", ");
    }
    return t("reviews.ci.more", { names: names.join(", "), count: checks.length - NamedChecks });
}

// isLocalCheck: a status the local CI posts (molten ci run's local-<job>, or a check named after the local CI); must
// match IsLocalCiCheck in pkg/molten/review/investigate.go.
export function isLocalCheck(check: ReviewCheck): boolean {
    const name = (check?.name ?? "").toLowerCase();
    return !!check?.local || name.startsWith("local-") || name.includes("local ci") || name.includes("local-ci");
}

// What blocks a PR, in the order Analyze and resolve hands it to the agent (#1020, FR-REV-028 AC6): the rebase first,
// then the remote checks, the local CI, the test report and the review round.
export type ReviewBlocker =
    | { kind: "rebase"; why: RebaseReason | "behind" }
    | { kind: "remote"; checks: ReviewCheck[] }
    | { kind: "local"; checks: ReviewCheck[] }
    | { kind: "report" }
    | { kind: "review" };

export function prBlockers(pr: ReviewPr): ReviewBlocker[] {
    if (pr == null) {
        return [];
    }
    const blockers: ReviewBlocker[] = [];
    const why = pr.merge === "behind" ? pr.merge : rebaseReason(pr);
    if (why) {
        blockers.push({ kind: "rebase", why });
    }
    const failed = checksOf(pr.ci, "failure");
    const remote = failed.filter((c) => !isLocalCheck(c));
    const local = failed.filter(isLocalCheck);
    if (remote.length > 0) {
        blockers.push({ kind: "remote", checks: remote });
    }
    if (local.length > 0) {
        blockers.push({ kind: "local", checks: local });
    }
    if (pr.report?.state === "missing") {
        blockers.push({ kind: "report" });
    }
    if ((pr.reviewdecision ?? "").toUpperCase() === "CHANGES_REQUESTED") {
        blockers.push({ kind: "review" });
    }
    return blockers;
}

export function blockerText(blocker: ReviewBlocker, base: string): string {
    switch (blocker.kind) {
        case "rebase":
            return t(`reviews.ci.investigate.blocker.${blocker.why}`, { base });
        case "remote":
            return t("reviews.ci.investigate.blocker.remote", { names: checkNames(blocker.checks) });
        case "local":
            return t("reviews.ci.investigate.blocker.local", { names: checkNames(blocker.checks) });
        case "report":
            return t("reviews.ci.investigate.blocker.report");
        case "review":
            return t("reviews.ci.investigate.blocker.review");
    }
    return "";
}

// investigateBlockers: what Analyze and resolve sends wavesrv of the row's blockers; wavesrv adds what only it knows (an
// unanswered review round, a local CI not run on the head).
export function investigateBlockers(pr: ReviewPr): InvestigateBlockers {
    const failed = checksOf(pr?.ci, "failure");
    return {
        checks: failed.map((c) => ({
            name: c.name,
            workflow: c.workflow,
            url: c.url,
            runid: c.runid,
            jobid: c.jobid,
            local: isLocalCheck(c) || undefined,
        })),
        merge: (pr?.merge === "behind" ? pr.merge : rebaseReason(pr)) || undefined,
        changesrequested: (pr?.reviewdecision ?? "").toUpperCase() === "CHANGES_REQUESTED" || undefined,
        noreport: pr?.report?.state === "missing" || undefined,
        localseen: (pr?.ci?.checks ?? []).some((c) => c.name.toLowerCase().startsWith("local-")) || undefined,
    };
}

// blockersText: "behind develop, CI failed: Backend, local CI failed: local-e2e", in the brief's order.
export function blockersText(pr: ReviewPr): string {
    return prBlockers(pr)
        .map((b) => blockerText(b, pr.base))
        .join(", ");
}

// #797: a failed check is named on the chip (CI: Backend failed); the title lists every check with its state.
export function ciLabel(ci: ReviewCi): { label: string; tone: Tone; title: string } {
    const checks = ci?.checks ?? [];
    const title =
        checks
            .map((c) =>
                t("reviews.ci.checkLine", { name: c.name, state: t(CheckStateKeys[c.state] ?? CheckStateKeys.neutral) })
            )
            .join("\n") || t("reviews.ci.noneTitle");
    if (checks.length === 0) {
        return { label: t("reviews.ci.none"), tone: "neutral", title };
    }
    const failed = checksOf(ci, "failure");
    if (failed.length > 0) {
        return { label: t("reviews.ci.failedLabel", { names: checkNames(failed) }), tone: "failure", title };
    }
    const parts: string[] = [];
    if (ci.pending > 0) {
        parts.push(t("reviews.ci.running", { count: ci.pending }));
    }
    if ((ci.untrusted ?? 0) > 0) {
        parts.push(t("reviews.ci.untrusted", { count: ci.untrusted }));
    }
    if ((ci.interrupted ?? 0) > 0) {
        parts.push(t("reviews.ci.interrupted", { count: ci.interrupted }));
    }
    if ((ci.notlocal ?? 0) > 0) {
        parts.push(t("reviews.ci.notlocal", { count: ci.notlocal }));
    }
    if (ci.success > 0) {
        parts.push(t("reviews.ci.passed", { count: ci.success }));
    }
    const tone: Tone =
        ci.state === "failure"
            ? "failure"
            : ci.state === "pending"
              ? "pending"
              : ci.state === "success"
                ? "success"
                : "neutral";
    return {
        label: t("reviews.ci.label", {
            parts: parts.join(", ") || t("reviews.ci.skipped", { count: checks.length }),
        }),
        tone,
        title,
    };
}

export function reportLabel(report: ReviewReport): { label: string; tone: Tone; title: string } {
    switch (report?.state) {
        case "present":
            return {
                label: t("reviews.report.present"),
                tone: "success",
                title: report.where === "ticket" ? t("reviews.report.onTicket") : t("reviews.report.onPr"),
            };
        case "missing":
            return {
                label: t("reviews.report.missing"),
                tone: "pending",
                title: t("reviews.report.missingTitle"),
            };
        case "optional":
            return {
                label: t("reviews.report.optional"),
                tone: "neutral",
                title: t("reviews.report.optionalTitle"),
            };
    }
    return { label: t("reviews.report.looking"), tone: "neutral", title: t("reviews.report.lookingTitle") };
}

// The row's main line: the ticket and its title when the PR names one, else the PR's own title.
export function reviewHeadline(pr: ReviewPr): { ticket: string; title: string } {
    if (!pr.ticket) {
        return { ticket: "", title: pr.title };
    }
    return { ticket: `#${pr.ticket}`, title: pr.tickettitle || pr.title };
}

export function reviewAriaLabel(pr: ReviewPr): string {
    const head = reviewHeadline(pr);
    const parts = [
        head.ticket ? t("reviews.aria.ticket", { ticket: head.ticket, title: head.title }) : head.title,
        t("reviews.aria.pr", { number: pr.number }),
        ciLabel(pr.ci).label,
        reportLabel(pr.report).label,
        mergeLabel(pr.merge, pr.base).label,
    ];
    if (pr.unpublished > 0) {
        parts.push(
            pr.unpublished > 1
                ? t("reviews.aria.unpublished", { count: pr.unpublished })
                : t("reviews.aria.unpublishedOne")
        );
    }
    return parts.join(", ");
}

export type ReviewsEmpty = { icon: string; title: string; hint: string; details?: string };

// FR-REV-001-AC4: the GitHub states Mission Control knows (nogh, loggedout, norepo), with what to do.
export function reviewsEmptyState(answer: ReviewsAnswer): ReviewsEmpty {
    switch (answer?.state) {
        case "nogh":
            return { icon: "terminal", title: t("reviews.empty.noghTitle"), hint: t("reviews.empty.noghHint") };
        case "loggedout":
            return {
                icon: "right-to-bracket",
                title: t("reviews.empty.loggedoutTitle"),
                hint: t("reviews.empty.loggedoutHint"),
            };
        case "norepo":
            return { icon: "code-branch", title: t("reviews.empty.norepoTitle"), hint: t("reviews.empty.norepoHint") };
        case "error":
            return {
                icon: "triangle-exclamation",
                title: t("reviews.empty.errorTitle"),
                hint: t("reviews.empty.errorHint"),
                details: answer.message,
            };
    }
    return null;
}

// The panel in a project folder that does not use git yet (FR-REV-001 AC15): why it needs git, in its own words; the
// action and its confirmation are every git panel's (#1671).
export function reviewsNotRepoText(): NotRepoText {
    return { hint: t("reviews.notRepo.hint") };
}

// Only a failed read can come back on a retry alone; the other empty states wait on the user (install gh, log in, add
// a remote), so their retry is a calm secondary action rather than a call to action that cannot succeed (#744).
export function reviewsRetryIsPrimary(answer: ReviewsAnswer): boolean {
    return answer?.state === "error";
}

export type ReviewsSplit = { ready: ReviewPr[]; drafts: ReviewPr[] };

// The PRs marked ready from MoltenTerm (#687), by rebaseAskKey: when the click was made.
export type ReadiedPrs = Record<string, number>;

// splitReviews is the list's draft/ready split (#687), which the rail's counts read too (#688). The collector already
// splits by isDraft; a PR marked ready here moves to ready at once, until a GitHub read newer than the click (githubat)
// says otherwise: the forced refresh after the click may come back from the collector's cache.
export function splitReviews(answer: ReviewsAnswer, readied?: ReadiedPrs): ReviewsSplit {
    if (answer == null) {
        return { ready: [], drafts: [] };
    }
    const ready = answer.ready ?? [];
    const drafts = answer.drafts ?? [];
    const githubAt = answer.githubat ?? 0;
    const moved = (pr: ReviewPr) => {
        const at = readied?.[rebaseAskKey(answer.dir, pr.number)];
        return at != null && at > githubAt;
    };
    if (!drafts.some(moved)) {
        return { ready, drafts };
    }
    const newest = (a: ReviewPr, b: ReviewPr) => (a.updatedat < b.updatedat ? 1 : a.updatedat > b.updatedat ? -1 : 0);
    return {
        ready: [...ready, ...drafts.filter(moved).map((pr) => ({ ...pr, draft: false }))].sort(newest),
        drafts: drafts.filter((pr) => !moved(pr)),
    };
}

export type ReviewCounts = { toreview: number; mergeable: number; drafts: number };

// reviewHolds (FR-REV-037): the PR's review holds its merge back: a change a reviewer asked for, a thread still open, or
// threads nobody could read.
export function reviewHolds(pr: ReviewPr): boolean {
    return (pr?.reviewdecision ?? "").toUpperCase() === "CHANGES_REQUESTED" || threadsOf(pr) !== "clear";
}

// mergeableNow: GitHub says the PR merges cleanly (#683), no check fails or still runs and its review holds nothing back.
export function mergeableNow(pr: ReviewPr): boolean {
    if (pr.draft || pr.merge !== "clean" || reviewHolds(pr)) {
        return false;
    }
    const ci = pr.ci?.state ?? "none";
    return ci === "success" || ci === "none";
}

// The rail's counts (#688, #775): the PRs waiting for review (the list's ready group) split in two disjoint sets that
// add up to them, those that cannot merge yet and those that can merge now; and the open drafts, the list's drafts
// group (#934). Nothing while GitHub could not be read: no badge then.
export function reviewCounts(answer: ReviewsAnswer, readied?: ReadiedPrs): ReviewCounts {
    if (answer?.state !== "ok") {
        return { toreview: 0, mergeable: 0, drafts: 0 };
    }
    const split = splitReviews(answer, readied);
    const mergeable = split.ready.filter(mergeableNow).length;
    return { toreview: split.ready.length - mergeable, mergeable, drafts: split.drafts.length };
}

export function railCountText(count: number): string {
    return count > 99 ? "99+" : String(count);
}

function plural(n: number, key: string): string {
    return t(n === 1 ? `${key}.one` : `${key}.other`, { count: n });
}

// The Reviews icon's tooltip and accessible name: "Reviews — 5 to review, 4 ready to merge, 3 drafts".
export function reviewsRailLabel(counts: ReviewCounts): string {
    const drafts = counts?.drafts ?? 0;
    if (counts == null || (counts.toreview === 0 && counts.mergeable === 0 && drafts === 0)) {
        return t("rail.tools.reviews");
    }
    const parts: string[] = [];
    if (counts.toreview > 0) {
        parts.push(plural(counts.toreview, "rail.tools.reviewsCount.toReview"));
    }
    if (counts.mergeable > 0) {
        parts.push(plural(counts.mergeable, "rail.tools.reviewsCount.mergeable"));
    }
    if (drafts > 0) {
        parts.push(plural(drafts, "rail.tools.reviewsCount.drafts"));
    }
    return t("rail.tools.reviewsCounts", { counts: parts.join(", ") });
}

// The rows a keyboard walks: the ready ones, then the drafts when their group is open.
export function navigableRows(split: ReviewsSplit, draftsOpen: boolean): ReviewPr[] {
    if (split == null) {
        return [];
    }
    return draftsOpen ? [...split.ready, ...split.drafts] : split.ready;
}

// must match MarkReadyResult in pkg/molten/review/markready.go
export type MarkReadyResult = {
    status: "ready" | "failed";
    reason?: "closed" | "permission" | "auth" | "notfound" | "nogh" | "error";
    message?: string;
};

// markReadyError words a failed Mark ready for review in plain words, null when it succeeded (#687).
export function markReadyError(result: MarkReadyResult, error?: Phrase): Phrase {
    if (error) {
        return phrase("reviews.ready.failed.error", { message: error });
    }
    if (result?.status === "ready") {
        return null;
    }
    switch (result?.reason) {
        case "closed":
            return phrase("reviews.ready.failed.closed");
        case "permission":
            return phrase("reviews.ready.failed.permission");
        case "auth":
            return phrase("reviews.ready.failed.auth");
        case "notfound":
            return phrase("reviews.ready.failed.notfound");
        case "nogh":
            return phrase("reviews.ready.failed.nogh");
    }
    return phrase("reviews.ready.failed.error", { message: result?.message ?? "" });
}

export function nextRow(rows: readonly ReviewPr[], current: number, key: string): number {
    if (rows.length === 0) {
        return null;
    }
    const index = rows.findIndex((r) => r.number === current);
    switch (key) {
        case "ArrowDown":
            return rows[Math.min(rows.length - 1, index + 1)].number;
        case "ArrowUp":
            return rows[Math.max(0, index - 1)].number;
        case "Home":
            return rows[0].number;
        case "End":
            return rows[rows.length - 1].number;
    }
    return current;
}

// The owner/name of a PR's GitHub URL (https://github.com/owner/name/pull/12), "" when it is not one.
export function repoOfPrUrl(url: string): string {
    const m = /^https:\/\/[^/]+\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)\/pull\/\d+/.exec(url ?? "");
    return m ? m[1] : "";
}

// Whether Mission Control's Pull requests waiting block offers Review on a PR: the ones the Reviews view lists.
export function isReviewable(pr: { baseRefName: string; isCrossRepository?: boolean }, target: string): boolean {
    return !!target && pr.baseRefName === target && !pr.isCrossRepository;
}
