// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The Reviews card's one state (#1060, FR-REV-001 AC11, FR-REV-022 AC10, FR-REV-028 AC12): computed from the PR, every
// agent on its branch and the task asked, it decides the card's rail colour, its state sentence, its one primary action
// and the "…" menu. Everything else is a muted fact. Pure, so the sections (#1061), the merge queue (#1062) and the
// motion (#1063) read the same state. Sentences are phrases (key + vars), worded where they show.
// #1876: the sections are by what the developer must do (FR-REV-001 AC16) and the card carries one true status line
// (reviews-status-model.ts): what runs now, or "Nothing runs" and why.

import { phrase, type Phrase } from "../i18n/phrase";
import { when } from "../time-format";
import { batchStatePhrase } from "./reviews-batch-agent";
import type { BatchItem, BatchRun, GroupHold } from "./reviews-batch-model";
import {
    blockedReasons,
    checkNames,
    checksOf,
    LeadFacts,
    needsRebase,
    rebaseReason,
    ReviewDependency,
    ReviewPr,
    threadsOf,
} from "./reviews-model";
import { cardStatus, type CardStatus } from "./reviews-status-model";
import type { PrTask, PrTaskState } from "./reviews-task-model";
import type { AgentBarFacts, DraftTurn } from "./reviews-upcoming-model";
import {
    holdingFix,
    securityCoversFailing,
    securityFixName,
    securityFixRef,
    securityFixTarget,
    securityScanChecks,
    type SecurityCardFacts,
} from "./security-card-model";
import { isSecurityFixStoppable, type SecurityFix } from "./security-fix-model";

// In precedence order: the first that applies is the card's state. #2712: the mandatory fix's own pull request, green, comes
// first of all (it is the one merge to make), and a pull request its fix holds says so before what it would ask otherwise.
export const CardStateKinds = [
    "fix-merge",
    "agent-waiting",
    "agent-working",
    "waiting-on",
    "security-blocked",
    "agent-finish",
    "interrupted",
    "conflicts",
    "security-alert",
    "failing",
    "fix-held",
    "queue-stopped",
    "ci-trust",
    "ci-stopped",
    "review-required",
    "threads-open",
    "ci-elsewhere",
    "threads-unread",
    "draft-ready",
    "ci-running",
    "ready",
] as const;

export type CardStateKind = (typeof CardStateKinds)[number];

// The rail, by heat (FR-SHELL-116): patina you can move it forward, violet your turn, incandescent an agent works or
// the CI runs, ember broken and nobody on it, a line a draft left to its agent, grey waiting on a reviewer or nothing.
export type CardTone = "ready" | "you" | "agent" | "broken" | "running" | "draft" | "wait";

// What the developer must do about the card, for the sections (#1061, #1876, FR-REV-001 AC16): "yours" is what is
// stuck until they act (Needs you), "ready" what they can merge, "waiting" what runs now (In progress: CI, an agent,
// the merge queue) and "agents" what nothing runs and is nobody's to do for now. The sidebar's status dots count
// exactly the PRs a section lists (#1327).
export type CardTurn = "yours" | "ready" | "agents" | "waiting";

// The one vocabulary of the turns (#1327, FR-SHELL-098): a section's title, a status dot's tooltip and its accessible
// name all read these keys, so a PR counted under a dot is listed in the section of the same name.
export const TurnTitleKeys: Record<CardTurn, string> = {
    yours: "reviews.sections.yours",
    ready: "reviews.sections.ready",
    agents: "reviews.sections.agents",
    waiting: "reviews.sections.waiting",
};

export type CardActionId =
    | "answer"
    | "follow"
    | "relaunch"
    | "start-agent"
    | "resume"
    | "new-agent"
    | "rebase"
    | "investigate"
    | "assisted-review"
    | "mark-ready"
    | "validate"
    | "open-work"
    | "stop"
    | "settle"
    | "rerun"
    | "approve-commands"
    | "run-ci"
    | "launch"
    | "github"
    | "go-to-pr"
    | "see-alert"
    | "stop-security-fix";

// An action of the card. disabled: why GitHub refuses it (shown, never hidden); confirm: what the developer confirms
// before it runs (#943: a soft signal asks, it never blocks); blockId: the agent's terminal it acts on; target: the PR
// or issue it goes to (#1841). confirmKeys: the keys of the confirmation's two buttons when they are not "Validate
// anyway" and "Cancel" (#2318). fingerprint: the security block it brings into view (FR-REV-036).
export type CardAction = {
    id: CardActionId;
    label: Phrase;
    disabled?: Phrase;
    confirm?: Phrase;
    confirmKeys?: { yes: string; no: string };
    blockId?: string;
    target?: ReviewDependency;
    fingerprint?: string;
};

// running: checks still run, with a still mark (the card's one animation is its state line or its agent line, #1085).
export type CardFactTone = "ok" | "soft" | "bad" | "muted" | "running";

// title: what the fact means, on hover, when its few words alone do not say it.
export type CardFact = { id: string; text: Phrase; tone: CardFactTone; title?: Phrase };

// A small tag after the card's title (FR-REV-036 AC15): the security alert or fix that holds the pull request, or what its
// merge unblocks. bad: the heat of a blocked card; good: the patina of what can move forward.
export type CardTag = {
    id: "security-alert" | "security-fix" | "unblocks";
    tone: "bad" | "good";
    text: Phrase;
    title?: Phrase;
};

export type CardState = {
    kind: CardStateKind;
    tone: CardTone;
    turn: CardTurn;
    sentence: Phrase;
    why?: Phrase;
    // The agent the state is about (states 1 to 3), when one is known.
    agent?: AgentBarFacts;
    // The lead agent that owns the work (#1779), when Resume (agent-finish) can hand it back to one.
    lead?: LeadFacts;
    // Null when the card asks nothing (#1085: an agent works and no terminal of it is here to follow).
    primary: CardAction;
    // molten: the primary is the developer's move now (one orange button per card at most); else a calm button.
    molten: boolean;
    menu: CardAction[];
    facts: CardFact[];
    // What a stopped task left, one muted line ("Salomé stopped without fixing Backend").
    history?: Phrase;
    // What a shared security block says of the card (FR-REV-036): the tags after its title.
    tags: CardTag[];
    // Something runs on the PR now (#1085, FR-REV-022 AC13; #1876: the status line's truth, whatever the card's state):
    // the dominoes' meaning.
    works: boolean;
    // The one true line of what runs now, or "Nothing runs" and why (#1876, FR-REV-001 AC17).
    status: CardStatus;
    // Where the card's one domino animation is: "state" beside the status line; "agent" when an agent line of the card
    // already shows it; null when nothing runs.
    motion: "state" | "agent" | null;
    // The stop this card's agent made for a decision was settled by its lead or the developer (#1876): who and why,
    // for the muted "settled by …" line. by is "" for the developer.
    settled?: { by: string; note: string };
    // The merge queue's failed launch on this PR was taken over by an agent at work on it (#3002): its row is not shown.
    batchTakenOver?: boolean;
};

export type CardInput = {
    pr: ReviewPr;
    // Every agent of the branch, most urgent first (branchAgents).
    agents: AgentBarFacts[];
    task?: PrTask;
    taskState?: PrTaskState;
    // The task's own agent (taskAgent), live or not.
    taskOwner?: AgentBarFacts;
    taskLive?: boolean;
    // A draft's turn from its board column or a recent commit, when no agent shows (draftTurn).
    boardTurn?: DraftTurn;
    // Board column, worded by the caller.
    boardStatus?: string;
    // The project's workflow has no Human Testing (#1212): a draft is its agent's until the agent marks it ready.
    agentReadies?: boolean;
    // A ready PR in such a workflow (#1796): nobody tested it yet, so a ready one is the developer's to review and merge.
    reviewsOnly?: boolean;
    // The draft's branch got a commit lately (DraftActiveMs): someone, probably an agent, works on it.
    recentCommit?: boolean;
    // Checks the list confirmed failing on the PR's head after a stopped task (headStillFails).
    headFails?: string[];
    // The PR can be rerun on GitHub Actions (rerunnable).
    rerunnable?: boolean;
    // Its rank in the suggested merge order.
    rank?: number;
    // The other branches of its ticket (#1172), local copies or agent worktrees: listed here, never as upcoming.
    others?: { branch: string; worktree?: string }[];
    // The merge queue's step while the queue works on the PR (#1128); its agent is in agents (withBatchAgent).
    batch?: { run: BatchRun; item: BatchItem };
    // The open PRs or issues the PR waits on (#1841, openWaits): a draft held until they merge.
    waitsOn?: ReviewDependency[];
    // The minute clock, for the status line's durations (#1876).
    now?: number;
    // The merge queue stopped on the PR and says what to do about it (#1871, batchStopHelp): the developer's move.
    batchStopped?: boolean;
    // The queue's stop was a failed launch of its agent and an agent works on the branch since (#3002, launchTakenOver):
    // the stop, its "Needs you" and its Try again are not shown.
    batchTakenOver?: boolean;
    // What a running group merge holds of the PR (#2318, groupHoldOf): its Validate waits for the run.
    groupHold?: GroupHold;
    // What the answer's shared security blocks and fixes say of the PR (FR-REV-036, securityCardFacts).
    security?: SecurityCardFacts;
};

// openWaits (#1841): what a PR waits on that is still open, as wavesrv last read it.
export function openWaits(pr: ReviewPr): ReviewDependency[] {
    return (pr?.waitson ?? []).filter((w) => w.number > 0 && w.number !== pr.number && w.state === "open");
}

// Exported for the legend of the colours (#2332), which a test checks against every tone a state can take.
export const CardStateTones: Record<CardStateKind, CardTone> = {
    "fix-merge": "ready",
    "fix-held": "wait",
    "agent-waiting": "you",
    "agent-working": "agent",
    "waiting-on": "wait",
    "agent-finish": "draft",
    interrupted: "you",
    conflicts: "broken",
    "security-blocked": "wait",
    "security-alert": "broken",
    failing: "broken",
    "queue-stopped": "you",
    "ci-trust": "you",
    "ci-stopped": "you",
    "review-required": "you",
    "threads-open": "you",
    "ci-elsewhere": "wait",
    "threads-unread": "wait",
    "draft-ready": "you",
    "ci-running": "running",
    ready: "ready",
};

const Turns: Record<CardStateKind, CardTurn> = {
    "fix-merge": "yours",
    "fix-held": "waiting",
    "agent-waiting": "yours",
    "agent-working": "waiting",
    "waiting-on": "agents",
    "agent-finish": "agents",
    interrupted: "yours",
    conflicts: "yours",
    "security-blocked": "waiting",
    "security-alert": "yours",
    failing: "yours",
    "queue-stopped": "yours",
    "ci-trust": "yours",
    "ci-stopped": "yours",
    "review-required": "yours",
    "threads-open": "yours",
    "ci-elsewhere": "yours",
    "threads-unread": "waiting",
    "draft-ready": "yours",
    "ci-running": "waiting",
    ready: "ready",
};

// Calm primaries: nothing is the developer's to do right now. The same states are the ones where something works
// (#1085): their card shows the dominoes.
const CalmKinds = new Set<CardStateKind>(["agent-working", "ci-running"]);
// A draft left to its agent (#1212), or held until another PR merges (#1841), asks nothing of the developer either, but
// nothing works on it: calm, no dominoes. A card held by a shared security block asks nothing either: the panel's block
// at the top holds the one action (FR-REV-036 AC15).
const QuietKinds = new Set<CardStateKind>([
    ...CalmKinds,
    "waiting-on",
    "agent-finish",
    "ci-elsewhere",
    "threads-unread",
    "security-blocked",
    "security-alert",
    "fix-held",
]);

// agentLineMoves: an agent line shows the dominoes (reviews-agent-bar.tsx) while its agent works or runs in the
// background, unless it tells a stopped task or a sub-agent's wait on its own background commands (#3095). The card
// reads the same so it never shows a second animation.
export function agentLineMoves(agent: AgentBarFacts, stoppedTask: boolean): boolean {
    if (agent == null || stoppedTask || (agent.kind === "subagent" && agent.leftover)) {
        return false;
    }
    return agent.state === "working" || agent.state === "background";
}

function cardMotion(input: CardInput, works: boolean): "state" | "agent" | null {
    if (!works) {
        return null;
    }
    const stopped = input.taskState === "stuck";
    // The task's own agent has a line of the card even when the branch's agents do not list it (agentLines).
    const agents = input.agents ?? [];
    const lines = input.taskOwner != null && !agents.includes(input.taskOwner) ? [...agents, input.taskOwner] : agents;
    const moves = lines.some((a) => agentLineMoves(a, stopped && a === input.taskOwner));
    return moves ? "agent" : "state";
}

// busyAgentOf (#1211): the first name of the agent on the card's branch while it works or waits for the developer
// ("" when unnamed), null when none is: such a PR is not the developer's to merge now. The merge queue's own agent
// (#1128) does not count: the PR is already in the group merge.
export function busyAgentOf(card: CardState): string {
    if (card == null || (card.kind !== "agent-working" && card.kind !== "agent-waiting") || card.agent?.batch) {
        return null;
    }
    return card.agent?.name || card.agent?.parentName || "";
}

// heldByFix (#2712): the card waits for a mandatory fix in flight. It takes no place in the merge order: the fix merges
// first, and the card comes back with its own state once it did.
export function heldByFix(card: CardState): boolean {
    return card?.kind === "fix-held" || card?.kind === "security-blocked";
}

// agentCardName: how the card names an agent: its first name, a sub-agent by its parent, a background agent by its
// parent session when known.
export function agentCardName(agent: AgentBarFacts): Phrase {
    if (agent == null) {
        return phrase("reviews.card.anAgent");
    }
    if (agent.kind === "panel" && agent.name) {
        return phrase("reviews.card.name", { name: agent.name });
    }
    if (agent.parentName) {
        return phrase("reviews.card.name", { name: agent.parentName });
    }
    return phrase("reviews.card.anAgent");
}

// leadOf (#1779, FR-REV-022 AC19): the lead agent that owns the PR's work. First the PR's signature, the newest signer
// with a first name (FR-REV-029); failing that, the lead whose sub-agent works or worked on the branch (the registry's
// parent session). A sub-agent of the same lead the signature names adds its terminal and CLI to the signer. null when
// neither names anybody: Resume then goes the usual way.
export function leadOf(input: CardInput): LeadFacts {
    const named = (input.agents ?? []).filter(
        (a) => (a.kind === "subagent" || (a.kind === "background" && !a.signed)) && (a.parentBlockId || a.parentName)
    );
    const signer = (input.pr.agents ?? []).find((a) => (a.firstname ?? "").trim() !== "");
    if (signer != null) {
        const name = signer.firstname.trim();
        const same = named.find((a) => (a.parentName ?? "").trim().toLowerCase() === name.toLowerCase());
        return {
            name,
            agent: same?.agent,
            agentName: (signer.agent ?? "").trim() || undefined,
            blockId: same?.parentBlockId || undefined,
            source: "signature",
        };
    }
    const parent = named[0];
    if (parent == null) {
        return null;
    }
    const name = (parent.parentName ?? "").trim();
    if (!name && !parent.parentBlockId) {
        return null;
    }
    return { name, agent: parent.agent, blockId: parent.parentBlockId || undefined, source: "subagent" };
}

// The terminal to show for an agent: its own panel, a sub-agent's or background agent's parent.
export function agentBlockId(agent: AgentBarFacts): string {
    if (agent == null) {
        return "";
    }
    return agent.kind === "panel" ? (agent.blockId ?? "") : (agent.parentBlockId ?? "");
}

function isWorking(agent: AgentBarFacts): boolean {
    return agent.state === "working" || agent.kind === "background";
}

// taskRunner (#2890): the terminal a task was handed to (Hand the rebase over, Analyze and resolve, Resume) while that task
// runs: at work, waiting for the developer, or just started and given StuckGraceMs to begin. It is on evidence (the task
// named it, its terminal is open), so the card is its work even when the branch's agents do not list it at work: a
// rebase detaches its worktree's HEAD, and wavesrv then places the agent on no branch. Its task stops running, and the
// card says it was interrupted, once it went idle since the ask or, on another branch, once its grace is over
// (prTaskState). A background guess is no runner.
function taskRunner(input: CardInput): AgentBarFacts {
    const owner = input.taskOwner;
    if (owner == null || owner.kind !== "panel" || owner.batch) {
        return null;
    }
    if (input.task == null || input.taskState !== "running" || !input.taskLive) {
        return null;
    }
    return owner;
}

// launchTakenOver (#3002): an agent runs the PR's work now, on evidence: a panel or a sub-agent of the branch at work or
// waiting for the developer, or the terminal a task was handed to while that task runs. A background agent is a guess
// from the worktree's activity, and a panel that only passes through, works elsewhere or whose turn ended is no
// evidence. The merge queue's own agent does not count: its stop is the one being answered. Mirrors workingOnPr in
// pkg/molten/review/batch_takeover.go, so the row hidden here is the one wavesrv clears in the stored queue.
export function launchTakenOver(input: CardInput): boolean {
    if (taskRunner(input) != null) {
        return true;
    }
    return (input.agents ?? []).some(
        (a) =>
            !a.batch &&
            (a.kind === "panel" || a.kind === "subagent") &&
            (a.state === "working" || a.state === "waiting") &&
            !a.leftover &&
            !a.visiting &&
            a.elsewhere == null &&
            !a.superseded &&
            !a.offBranch
    );
}

// leftoverWorkOnly: no agent said to work on the branch works on the pull request itself, on evidence. Each is a
// background agent, which wavesrv guesses from its worktree's recent changes (BackgroundActivityWindow, #2879), or a
// panel whose own turn ended and whose work is only what that turn left running, none of it tied to the branch (#2902,
// leftoverWork): a count of background tasks proves no work on this pull request. #3095: so is a sub-agent whose turn
// ended and that waits only on its own background commands; one in its turn, or waiting on its own sub-agents, works.
function leftoverWorkOnly(agents: AgentBarFacts[]): boolean {
    const working = agents.filter(isWorking);
    return working.length > 0 && working.every(isLeftover);
}

function isLeftover(agent: AgentBarFacts): boolean {
    return (
        agent?.kind === "background" || ((agent?.kind === "panel" || agent?.kind === "subagent") && !!agent.leftover)
    );
}

// The states where the pull request is the developer's to merge now.
const MergeKinds = new Set<CardStateKind>(["ready", "fix-merge"]);

// validateRefusal: why GitHub refuses the merge, as the menu says it (validateBlocked's reasons).
export function validateRefusal(pr: ReviewPr): Phrase {
    if (pr.draft) {
        return phrase("reviews.validate.draft");
    }
    if (pr.merge === "conflicts") {
        return phrase("reviews.validate.conflicts", { base: pr.base });
    }
    if (pr.merge === "blocked") {
        return phrase("reviews.merge.blockedWhy", { reasons: blockedReasons(pr).join("; ") });
    }
    return mergeHeldBy(pr);
}

// mergeHeldBy (FR-REV-037): what the pull request's review holds back, as the merge action says it: a change a reviewer
// asked for, a thread still open, threads nobody could read (unknown is never ready).
export function mergeHeldBy(pr: ReviewPr): Phrase {
    if (changesRequested(pr)) {
        return phrase("reviews.validate.changes");
    }
    const threads = threadsOf(pr);
    if (threads === "open") {
        return phrase("reviews.validate.threadsOpen", { count: pr.threads?.unresolved ?? 0 });
    }
    if (threads === "unread") {
        return phrase("reviews.validate.threadsUnread");
    }
    return null;
}

// groupHoldRefusal (#2318): a PR of the running group merge has no merge action of its own, the run owns it. GitHub's
// own refusal comes first.
export function groupHoldRefusal(pr: ReviewPr, hold: GroupHold): Phrase {
    return hold === "in" ? phrase("reviews.validate.inGroup", { base: pr.base }) : null;
}

// groupRunNote (#2318, #943): another PR into the run's base is not refused, it asks: merging it now may put the run's
// next PRs in conflict.
export function groupRunNote(pr: ReviewPr): Phrase {
    return phrase("reviews.validate.groupRunning", { base: pr.base });
}

// The words of the confirmation the card shows for such an action, as keys: "Merge anyway" and "Wait for the run".
export const GroupRunConfirmKeys = { yes: "reviews.card.confirm.mergeAnyway", no: "reviews.card.confirm.waitForRun" };

// confirmKeysOf: the keys of the two buttons of the card's confirmation: the action's own, else "Validate anyway" and
// "Cancel".
export function confirmKeysOf(action: CardAction): { yes: string; no: string } {
    return action.confirmKeys ?? { yes: "reviews.card.confirm.validateAnyway", no: "common.cancel" };
}

function ciPending(pr: ReviewPr): boolean {
    return (pr.ci?.pending ?? 0) > 0 || pr.ci?.state === "pending" || pr.merge === "running";
}

function changesRequested(pr: ReviewPr): boolean {
    return (pr.reviewdecision ?? "").toUpperCase() === "CHANGES_REQUESTED";
}

function reviewRequired(pr: ReviewPr): boolean {
    return (pr.reviewdecision ?? "").toUpperCase() === "REVIEW_REQUIRED";
}

// pickKind: the card's state, the first of CardStateKinds that applies.
function pickKind(input: CardInput, waiting: AgentBarFacts, working: AgentBarFacts): CardStateKind {
    const { pr } = input;
    if (waiting != null) {
        return "agent-waiting";
    }
    // #1212: in a workflow without Human Testing every draft is the agents' column (AI Testing until it is marked
    // ready), so the column says nothing of an agent at work: only a live agent or a recent commit does.
    // #1790: the branch's own agents, when known, say it better than a guess: none working means the recent commit is
    // theirs and they stopped, so the card says whose turn it is next, never "an agent is on it" with the dominoes.
    const known = (input.agents ?? []).length > 0;
    const inferred = !known && (input.agentReadies ? input.recentCommit : input.boardTurn?.owner === "agent");
    // #2879: a guess never outranks the pull request's own state. A ready pull request GitHub can merge, its checks
    // green, is the developer's to merge even while its worktree changed lately: the agent's line still shows under the
    // card, but the card is no longer "In progress". #2902: so is one whose lead's turn ended, whatever its background
    // tasks claim, and one whose sub-agent's turn ended on its own background commands (#3095). A panel in its turn, a
    // sub-agent at work on it or a task's runner, on evidence, keeps it (#2712, #1796, #2890).
    if (isLeftover(working) && !pr.draft && working !== taskRunner(input) && leftoverWorkOnly(input.agents ?? [])) {
        const own = pickKind(input, null, null);
        if (MergeKinds.has(own)) {
            return own;
        }
    }
    if (working != null) {
        return "agent-working";
    }
    // #1841: a draft held until another PR or issue is done is neither finished nor the developer's; a commit pushed
    // before it was held does not make it worked on.
    if (pr.draft && (input.waitsOn?.length ?? 0) > 0) {
        return "waiting-on";
    }
    if (inferred && pr.draft) {
        return "agent-working";
    }
    // FR-REV-036: the one thing that fails is the shared dependency scan, which is not the PR's own: a fix is on it, or the
    // block at the top of the panel asks. Nothing else of the PR is wrong, so nothing on the card is the developer's.
    // #2712: a fix in flight holds the card before a resume, a relaunch or a rebase could compete with it.
    const scanOnly = securityCoversFailing(input.security, checksOf(pr.ci, "failure")) && !changesRequested(pr);
    if (scanOnly && input.security.blocked.fix != null) {
        return "security-blocked";
    }
    // #1212: a draft no agent works on is still its agent's (it stopped before marking it ready), whatever its CI or
    // its conflicts: never the developer's. #3169: its local CI at work on the head is that agent's work going on, so
    // there is nothing to resume.
    if (input.agentReadies && pr.draft) {
        return pr.localrun != null ? "ci-running" : "agent-finish";
    }
    // A stopped task whose session is still open; one whose session is gone falls to the PR's own state, with its
    // history, and reads as interrupted only when nothing else is left.
    // #3169: nor does a draft read as interrupted while its local CI is at work on the head.
    const localRunHolds = pr.draft && pr.localrun != null;
    if (input.taskState === "stuck" && input.taskLive && !localRunHolds) {
        return "interrupted";
    }
    // #3188: a rebase GitHub refuses asks for the same gesture as a conflict, and has its state.
    if (needsRebase(pr)) {
        return "conflicts";
    }
    if (scanOnly) {
        return "security-alert";
    }
    if (checksOf(pr.ci, "failure").length > 0 || changesRequested(pr)) {
        return "failing";
    }
    // #2712: a mandatory fix is in flight on its base. Whatever the PR would ask now (a review, its CI, its merge) waits
    // for the fix to merge first; what is broken on the PR itself stays the developer's (above).
    if (holdingFix(input.security) != null) {
        return "fix-held";
    }
    if (input.taskState === "stuck" && !localRunHolds) {
        return "interrupted";
    }
    // #1876: the merge queue stopped on it and says what to do: nothing moves until the developer does it.
    if (input.batchStopped) {
        return "queue-stopped";
    }
    // #1713: a local CI nothing runs is the developer's to unblock, never "CI running".
    if (checksOf(pr.ci, "untrusted").length > 0) {
        return "ci-trust";
    }
    if (checksOf(pr.ci, "interrupted").length > 0) {
        return "ci-stopped";
    }
    if (pr.merge === "blocked" && (reviewRequired(pr) || !ciPending(pr))) {
        return "review-required";
    }
    // FR-REV-037: a thread still open on a pull request is the developer's to settle, whatever its checks do meanwhile.
    if (!pr.draft && threadsOf(pr) === "open") {
        return "threads-open";
    }
    if (ciPending(pr) || pr.merge === "unknown") {
        return "ci-running";
    }
    // No run of it on this computer: it may run on another one, so neither running nor interrupted (#1713).
    if (checksOf(pr.ci, "notlocal").length > 0) {
        return "ci-elsewhere";
    }
    // Threads nobody could read are unknown, and unknown is never ready: the card waits for the next read.
    if (!pr.draft && threadsOf(pr) === "unread") {
        return "threads-unread";
    }
    if (pr.draft) {
        return pr.localrun != null ? "ci-running" : "draft-ready";
    }
    // #2712: the fix's own PR, green: merging it is the one move that unblocks the others.
    if (input.security?.own != null) {
        return "fix-merge";
    }
    return "ready";
}

function taskWhat(task: PrTask): Phrase {
    return phrase(`reviewsAgents.task.what.${task?.kind ?? "rebase"}`);
}

// The facts line: what is true and worth knowing, never a state; said says what the sentence already names.
function cardFacts(input: CardInput, kind: CardStateKind, said: Set<string>): CardFact[] {
    const { pr } = input;
    const facts: CardFact[] = [];
    const checks = pr.ci?.checks ?? [];
    const failed = checksOf(pr.ci, "failure");
    const success = pr.ci?.success ?? 0;
    const pending = pr.ci?.pending ?? 0;
    const scan = securityScanChecks(input.security, failed);
    const securityKind = kind === "security-blocked" || kind === "security-alert";
    if (securityKind) {
        // The sentence says the block; the facts say what ran and which scan failed, and where its fix is (FR-REV-036).
        if (checks.length > 0) {
            facts.push({
                id: "ci",
                text: phrase("reviews.card.fact.ciCount", { success, total: checks.length }),
                tone: "muted",
            });
        }
    } else if (failed.length > 0 && !said.has("ci")) {
        facts.push({
            id: "ci",
            text: phrase("reviews.card.fact.ciFailing", { names: checkNames(failed) }),
            tone: "bad",
        });
    } else if (failed.length > 0 && success > 0) {
        facts.push({ id: "ci", text: phrase("reviews.card.fact.othersGreen", { count: success }), tone: "muted" });
    } else if (checks.length > 0 && failed.length === 0 && pending === 0 && success === checks.length) {
        // #2712: green checks under a mandatory fix are no green light: the fix may change what they read.
        facts.push({
            id: "ci",
            text: phrase("reviews.card.fact.ciGreen", { success, total: checks.length }),
            tone: kind === "fix-held" ? "muted" : "ok",
        });
    } else if (checks.length > 0 && failed.length === 0 && pending === 0) {
        // Skipped or neutral checks are done but not green (#1085): no check mark, and they are named.
        // FR-REV-037 AC9: a skipped check is not a missing one, so the count is of the checks that ran: "CI 9/9, 1 skipped".
        facts.push({
            id: "ci",
            text: phrase("reviews.card.fact.ciSkipped", {
                success,
                total: success,
                skipped: checks.length - success,
            }),
            tone: "muted",
        });
    }
    const scanRef =
        scan.length > 0 ? securityFixRef(input.security.blocked.fix ?? input.security.blocked.merged) : null;
    if (scan.length > 0 && (securityKind || scanRef != null)) {
        const ref = scanRef;
        facts.push({
            id: "scan",
            text: phrase(ref != null ? "reviews.card.fact.scanFix" : "reviews.card.fact.scan", {
                names: checkNames(scan),
                number: ref?.number ?? 0,
            }),
            tone: "bad",
        });
    }
    if (pr.report?.state === "present") {
        facts.push({ id: "report", text: phrase("reviews.card.fact.report"), tone: "ok" });
    } else if (pr.report?.state === "missing") {
        // A missing report is a fact, not an alarm (#1351, FR-REV-032): grey, and its hover says what it means.
        facts.push({
            id: "report",
            text: phrase("reviews.card.fact.noReport"),
            tone: "muted",
            title: phrase("reviews.card.fact.noReportTitle"),
        });
    }
    const rebase = rebaseReason(pr);
    if (rebase && !said.has("conflicts")) {
        facts.push({ id: "conflicts", text: phrase(`reviews.card.fact.${rebase}`, { base: pr.base }), tone: "bad" });
    }
    if (pr.merge === "behind") {
        facts.push({ id: "behind", text: phrase("reviews.card.fact.behind", { base: pr.base }), tone: "muted" });
    }
    if (changesRequested(pr) && !said.has("changes")) {
        facts.push({ id: "changes", text: phrase("reviews.card.fact.changes"), tone: "soft" });
    }
    if (pr.unpublished > 0) {
        facts.push({
            id: "unpublished",
            text: phrase(pr.unpublished === 1 ? "reviews.card.fact.unpublishedOne" : "reviews.card.fact.unpublished", {
                count: pr.unpublished,
            }),
            tone: "soft",
        });
    }
    if (input.rank != null) {
        facts.push({ id: "rank", text: phrase("reviews.card.fact.rank", { rank: input.rank }), tone: "muted" });
    }
    if ((input.others?.length ?? 0) > 0) {
        facts.push({
            id: "others",
            text: phrase(
                input.others.length === 1 ? "reviews.card.fact.otherBranch" : "reviews.card.fact.otherBranches",
                {
                    branches: input.others.map((o) => o.branch).join(", "),
                }
            ),
            tone: "muted",
        });
    }
    if (input.boardStatus && !said.has("board")) {
        facts.push({
            id: "board",
            text: phrase("reviews.card.fact.board", { status: input.boardStatus }),
            tone: "muted",
        });
    }
    return facts;
}

// fixHoldRefusal (#2712): a mandatory fix in flight on the PR's base merges first; the PR's merge waits for it.
export function fixHoldRefusal(input: CardInput): Phrase {
    const fix = holdingFix(input.security);
    if (fix == null) {
        return null;
    }
    const name = securityFixName(fix);
    return name != null
        ? phrase("reviews.validate.fixFirst", { fix: name, base: input.pr.base })
        : phrase("reviews.validate.fixFirstNoRef", { base: input.pr.base });
}

// The merge action of the menu: Validate on a ready PR, Mark ready on a draft; refused or confirmed as it must be.
// #2712: nothing is merged or taken out of draft from a card while work runs on it (busy says what runs), and nothing
// merges before a mandatory fix in flight on its base.
function mergeAction(input: CardInput, working: AgentBarFacts, busy?: Phrase): CardAction {
    const { pr } = input;
    const notes: Phrase[] = [];
    const running =
        busy ?? (working != null ? phrase("reviews.validate.agentWorking", { name: agentCardName(working) }) : null);
    if (pr.draft) {
        if (running != null) {
            return { id: "mark-ready", label: phrase("reviews.card.action.markReady"), disabled: running };
        }
        if (pr.report?.state === "missing") {
            notes.push(phrase("reviews.card.confirm.noReport"));
        }
        return {
            id: "mark-ready",
            label: phrase("reviews.card.action.markReady"),
            confirm: notes.length > 0 ? { join: notes, sep: " " } : undefined,
        };
    }
    const refused = fixHoldRefusal(input) ?? validateRefusal(pr) ?? groupHoldRefusal(pr, input.groupHold) ?? running;
    if (refused != null) {
        return { id: "validate", label: phrase("reviews.validate.button"), disabled: refused };
    }
    const held = input.groupHold === "held";
    if (held) {
        notes.unshift(groupRunNote(pr));
    }
    return {
        id: "validate",
        label: phrase("reviews.validate.button"),
        confirm: notes.length > 0 ? { join: notes, sep: " " } : undefined,
        confirmKeys: held ? GroupRunConfirmKeys : undefined,
    };
}

function action(id: CardActionId, key: string, vars?: Record<string, string | number | Phrase>): CardAction {
    return { id, label: phrase(key, vars) };
}

const AssistedReview = (): CardAction => action("assisted-review", "reviews.card.action.assistedReview");
const Launch = (): CardAction => action("launch", "reviews.card.action.launch");
const Github = (): CardAction => action("github", "reviews.card.action.github");

// settledPhrase (#1876): the muted line a settled stop leaves on the card: "settled by Arthur: <note>", "settled by you"
// when the developer did it.
export function settledPhrase(settled: { by: string; note: string }): Phrase {
    if (settled == null) {
        return null;
    }
    const note = (settled.note ?? "").trim();
    if (!settled.by) {
        return note ? phrase("reviews.card.settled.you", { note }) : phrase("reviews.card.settled.youNoNote");
    }
    const name = phrase("reviews.card.name", { name: settled.by });
    return note ? phrase("reviews.card.settled.by", { name, note }) : phrase("reviews.card.settled.byNoNote", { name });
}

// The agent's own actions in the menu: its work beside the diff, and Stop (panels only: a terminal to act on). The
// merge queue's agent has neither: its work is the queue's, which the banner stops (#1128).
function agentActions(agent: AgentBarFacts): CardAction[] {
    if (agent?.kind !== "panel" || !agent.blockId || agent.batch) {
        return [];
    }
    return [
        { ...action("open-work", "reviews.card.action.openWork"), blockId: agent.blockId },
        { ...action("stop", "reviews.card.action.stop", { name: agentCardName(agent) }), blockId: agent.blockId },
    ];
}

// Relaunch {name} (the agent's task again), distinct from Rerun failed jobs (GitHub's jobs): only for a stopped task.
function relaunchAction(input: CardInput): CardAction {
    if (input.task == null || input.taskState !== "stuck") {
        return null;
    }
    if (input.taskLive) {
        return action("relaunch", "reviews.card.action.relaunch", { name: input.task.name || "" });
    }
    return action("start-agent", "reviews.card.action.startAgent");
}

// An agent's own first name, its parent's for a sub-agent or a background agent; "" when it has none.
function ownName(agent: AgentBarFacts): string {
    if (agent == null) {
        return "";
    }
    return ((agent.kind === "panel" ? agent.name : "") || agent.parentName || "").trim();
}

// finishSentence (#1790): whose turn a draft left to its agents is. "Done · Arthur has to mark it ready" once one of
// the branch's agents told it finished (a red CI or conflicts: "pick it up again"), "Arthur still has to mark it
// ready" otherwise; the generic sentence when nobody is named.
function finishSentence(agents: AgentBarFacts[], name: string, blocked: boolean): Phrase {
    const done = agents.some((a) => a.state === "done");
    if (done) {
        const who = name ? phrase("reviews.card.name", { name }) : phrase("reviews.card.theAgent");
        return phrase(blocked ? "reviews.card.state.agentDoneBlocked" : "reviews.card.state.agentDone", { name: who });
    }
    if (name) {
        return phrase("reviews.card.state.agentFinishBy", { name });
    }
    return phrase("reviews.card.state.agentFinish");
}

// In a menu, Mark ready comes first and says what it does (#1085): it is how the developer takes a draft over.
function menuOrder(menu: CardAction[]): CardAction[] {
    const ready = menu.find((a) => a.id === "mark-ready");
    if (ready == null) {
        return menu;
    }
    return [{ ...ready, label: phrase("reviews.card.action.markReadyMenu") }, ...menu.filter((a) => a !== ready)];
}

// Why a failed dependency scan is not the pull request's own, as the block found it: the trunk fails the same way, other
// pull requests do, or it changes no dependency file.
function securityWhy(security: SecurityCardFacts, base: string): Phrase {
    const reasons = security?.blocked?.reasons ?? [];
    if (reasons.includes("trunk")) {
        return phrase("reviews.card.why.securityTrunk", { base });
    }
    if (reasons.includes("prs")) {
        return phrase("reviews.card.why.securityPrs");
    }
    return phrase("reviews.card.why.securityNoDeps");
}

// The sentence of a card a fix holds (#2712): "Waits for the fix #2710 · PR #2711".
function fixWaitSentence(fix: SecurityFix): Phrase {
    const name = securityFixName(fix);
    return name != null
        ? phrase("reviews.card.state.fixWaits", { fix: name })
        : phrase("reviews.card.state.fixWaitsNoRef");
}

// Following the fix a card waits for (#2712): its pull request's card, else its ticket; nothing when it has neither yet.
function followFix(fix: SecurityFix): CardAction {
    const ref = securityFixRef(fix);
    if (ref == null) {
        return null;
    }
    return {
        ...action("go-to-pr", "reviews.card.action.followFix", { number: ref.number }),
        target: securityFixTarget(ref),
    };
}

// Stop works from the card of the fix's pull request as from the block and the notification (FR-REV-036 AC13): it ends the
// fix, and the fix is never started again on its own. It takes the place of the agent's own Stop, which would end its
// session without telling the fix.
function withSecurityStop(menu: CardAction[], fingerprint: string): CardAction[] {
    const stop: CardAction = { ...action("stop-security-fix", "reviews.card.action.stopSecurityFix"), fingerprint };
    const rest = menu.filter((a) => a.id !== "stop");
    const github = rest.findIndex((a) => a.id === "github");
    return github < 0 ? [...rest, stop] : [...rest.slice(0, github), stop, ...rest.slice(github)];
}

// The tags after the card's title (FR-REV-036 AC15): the alert or the fix its failed scan belongs to, and what its own
// merge unblocks when it is a fix's pull request.
function cardTags(input: CardInput): CardTag[] {
    const tags: CardTag[] = [];
    const blocked = input.security?.blocked;
    if (blocked != null && securityScanChecks(input.security, checksOf(input.pr.ci, "failure")).length > 0) {
        const fix = blocked.fix ?? blocked.merged;
        const ref = securityFixRef(fix);
        if (fix == null) {
            tags.push({
                id: "security-alert",
                tone: "bad",
                text: phrase("reviews.card.tag.securityAlert"),
                title: phrase("reviews.card.tag.securityAlertTitle"),
            });
        } else {
            tags.push({
                id: "security-fix",
                tone: "bad",
                text: ref
                    ? phrase("reviews.card.tag.securityFix", { number: ref.number })
                    : phrase("reviews.card.tag.securityFixNoRef"),
                title: phrase("reviews.card.tag.securityFixTitle"),
            });
        }
    }
    const own = input.security?.own;
    if (own != null && own.unblocks.length > 0) {
        const numbers = own.unblocks.map((n) => `#${n}`).join(", ");
        tags.push({
            id: "unblocks",
            tone: "good",
            text: phrase(own.fix.state === "ready" ? "reviews.card.tag.unblocks" : "reviews.card.tag.willUnblock", {
                count: own.unblocks.length,
            }),
            title: phrase("reviews.card.tag.unblocksTitle", { numbers }),
        });
    }
    return tags;
}

// cardState: the card's one state, its sentence, its primary action (none when nothing is the developer's to do and
// there is no agent to follow), its menu and its facts.
export function cardState(input: CardInput): CardState {
    const { pr } = input;
    const agents = input.agents ?? [];
    // #2890: the task's running agent counts as the branch's own ones do, before a background guess.
    const runner = taskRunner(input);
    const waiting =
        agents.find((a) => a.kind === "panel" && a.state === "waiting") ??
        (runner?.state === "waiting" ? runner : undefined);
    const working =
        agents.find((a) => a.state === "working") ??
        (runner != null && runner.state !== "waiting" ? runner : undefined) ??
        agents.find(isWorking);
    const kind = pickKind(input, waiting, working);
    const failed = checksOf(pr.ci, "failure");
    const said = new Set<string>();
    let sentence: Phrase;
    let why: Phrase;
    let agent: AgentBarFacts;
    let lead: LeadFacts;
    let primary: CardAction;
    let menu: CardAction[] = [];
    let history: Phrase;
    const extra: CardFact[] = [];
    const relaunch = relaunchAction(input);
    if (input.task != null && input.taskState === "stuck" && !input.taskLive && kind !== "interrupted") {
        history = phrase("reviews.card.history.gone", { name: input.task.name || "", what: taskWhat(input.task) });
    }
    switch (kind) {
        case "agent-waiting":
            agent = waiting;
            sentence = phrase("reviews.card.state.agentWaiting", { name: agentCardName(waiting) });
            primary = {
                ...action("answer", "reviews.card.action.answer", { name: agentCardName(waiting) }),
                blockId: waiting.blockId,
            };
            // A stop MoltenTerm holds for a decision is the developer's to settle too (#1876); an agent's own prompt is
            // answered in its terminal.
            menu = [
                ...agentActions(waiting),
                ...(waiting.held != null && waiting.blockId
                    ? [{ ...action("settle", "reviews.card.action.settle"), blockId: waiting.blockId }]
                    : []),
                Github(),
            ];
            break;
        case "agent-working": {
            agent = working;
            const name = agentCardName(working);
            const task = input.task;
            const onTask =
                working != null && task != null && input.taskState === "running" && input.taskOwner === working;
            const onBatch = working?.batch && input.batch != null;
            sentence =
                working == null
                    ? phrase("reviews.card.state.agentAway")
                    : onBatch
                      ? batchStatePhrase(input.batch.run, input.batch.item, working.name)
                      : onTask
                        ? phrase(`reviews.card.state.agentOn.${task.kind}`, { name, base: pr.base })
                        : phrase("reviews.card.state.agentWorking", { name });
            // The queue rebases a conflicting PR itself: the list may still show the conflict its agent already
            // resolved, until GitHub is read again.
            if ((onTask && task.kind === "rebase") || onBatch) {
                said.add("conflicts");
            } else if (needsRebase(pr)) {
                why = phrase(`reviews.card.why.${rebaseReason(pr)}`, { base: pr.base });
                said.add("conflicts");
            } else if (failed.length > 0) {
                why = phrase("reviews.card.why.ciFailing", { names: checkNames(failed) });
                said.add("ci");
            } else if (input.security?.own != null) {
                why = phrase(
                    input.security.own.fix.auto ? "reviews.card.why.securityFixAuto" : "reviews.card.why.securityFix"
                );
            } else if (input.boardStatus) {
                why = phrase("reviews.card.why.board", { status: input.boardStatus });
                said.add("board");
            } else if (working == null && input.boardTurn?.workflow) {
                why = phrase("reviews.card.why.workflowDraft");
            } else if (working == null) {
                why = phrase("reviews.card.why.recentCommit");
            }
            const blockId = agentBlockId(working);
            // Without a terminal to follow, the card asks nothing (#1085): a primary would read as the developer's
            // task. Everything stays in the menu.
            primary = blockId ? { ...action("follow", "reviews.card.action.follow", { name }), blockId } : null;
            // #2712: while a known agent works on it, the card offers what follows or stops the work and what reads, never
            // an action that would run beside it; its merge says why it waits.
            menu =
                working != null
                    ? [...agentActions(working), mergeAction(input, working), Github()]
                    : [...agentActions(working), AssistedReview(), mergeAction(input, null), Launch(), Github()];
            break;
        }
        case "waiting-on": {
            const waits = input.waitsOn;
            const first = waits[0];
            agent = agents.find((a) => a.kind === "panel") ?? agents[0] ?? null;
            sentence = phrase(first.title ? "reviews.card.state.waitingOn" : "reviews.card.state.waitingOnNumber", {
                number: first.number,
                title: first.title ?? "",
            });
            why = phrase(`reviews.card.why.waitsOn.${first.from ?? "body"}`, { number: first.number });
            if (waits.length > 1) {
                extra.push({
                    id: "waits",
                    text: phrase("reviews.card.fact.alsoWaitsOn", {
                        numbers: waits
                            .slice(1)
                            .map((w) => `#${w.number}`)
                            .join(", "),
                    }),
                    tone: "muted",
                });
            }
            primary = {
                ...action("go-to-pr", "reviews.card.action.goTo", { number: first.number }),
                target: first,
            };
            menu = [...agentActions(agent), AssistedReview(), mergeAction(input, null), Launch(), Github()];
            break;
        }
        case "agent-finish": {
            // The branch's agent that stopped (a panel first: the one Resume reaches), else the task's.
            agent = agents.find((a) => a.kind === "panel") ?? agents[0] ?? (input.taskLive ? input.taskOwner : null);
            // The lead that owns the work takes it back (#1779), named on the button; the menu keeps the explicit
            // choice of a fresh agent.
            lead = leadOf(input);
            const blocked = needsRebase(pr) || failed.length > 0;
            sentence = finishSentence(agents, lead?.name || ownName(agent), blocked);
            if (needsRebase(pr)) {
                why = phrase(`reviews.card.why.${rebaseReason(pr)}`, { base: pr.base });
                said.add("conflicts");
            } else if (failed.length > 0) {
                why = phrase("reviews.card.why.ciFailing", { names: checkNames(failed) });
                said.add("ci");
            } else {
                why = phrase("reviews.card.why.agentFinish");
            }
            primary = action("resume", "reviews.card.action.resume", {
                name: lead?.name ? phrase("reviews.card.name", { name: lead.name }) : agentCardName(agent),
            });
            menu = [
                ...agentActions(agent),
                ...(lead != null ? [action("new-agent", "reviews.card.action.newAgent")] : []),
                AssistedReview(),
                mergeAction(input, null),
                Launch(),
                Github(),
            ];
            break;
        }
        case "interrupted": {
            agent = input.taskLive ? input.taskOwner : null;
            const name = input.task?.name || "";
            sentence = phrase("reviews.card.state.interrupted");
            // The agent's own line says what the stopped rebase left.
            if (input.task?.kind === "rebase") {
                said.add("conflicts");
            }
            why = phrase(input.taskLive ? "reviews.card.why.interrupted" : "reviews.card.why.interruptedGone", {
                name,
                what: taskWhat(input.task),
            });
            primary = relaunch ?? action("start-agent", "reviews.card.action.startAgent");
            menu = [...agentActions(agent), Github()];
            break;
        }
        case "conflicts":
            sentence = phrase(`reviews.card.state.${rebaseReason(pr) || "conflicts"}`, { base: pr.base });
            why = phrase("reviews.card.why.nobody");
            said.add("conflicts");
            primary = action("rebase", "reviews.card.action.rebase");
            menu = [AssistedReview(), mergeAction(input, null), Github()];
            break;
        case "security-blocked": {
            // A fix is in flight for the advisories the dependency scan fails on: nothing is the developer's to do here, and
            // the card resumes on its own once the fix is merged (FR-REV-036 AC15). #2712: it says which fix it waits for,
            // and offers only what reads: following the fix and the PR on GitHub. Its merge says why it waits.
            sentence = fixWaitSentence(input.security.blocked.fix);
            why = securityWhy(input.security, pr.base);
            primary = followFix(input.security.blocked.fix);
            menu = [mergeAction(input, null), Github()];
            break;
        }
        case "fix-held":
            // #2712: a mandatory fix in flight on its base merges first; the card follows it and waits.
            sentence = fixWaitSentence(holdingFix(input.security));
            why = phrase("reviews.card.why.fixHeld", { base: pr.base });
            primary = followFix(holdingFix(input.security));
            menu = [mergeAction(input, null), Github()];
            break;
        case "fix-merge":
            // #2712: the mandatory fix's own PR, green: the one merge to make, before any other.
            sentence = phrase("reviews.card.state.fixMerge");
            why = phrase(
                input.security.own.unblocks.length > 0 ? "reviews.card.why.fixMerge" : "reviews.card.why.fixMergeAlone",
                { count: input.security.own.unblocks.length, base: pr.base }
            );
            primary = { ...mergeAction(input, null), label: phrase("reviews.card.action.mergeFixFirst") };
            menu = [AssistedReview(), Github()];
            break;
        case "security-alert":
            // The scan fails on advisories the PR did not bring and no fix is on them: the block at the top asks.
            sentence = phrase("reviews.card.state.securityAlert");
            why = securityWhy(input.security, pr.base);
            primary = {
                ...action("see-alert", "reviews.card.action.seeAlert"),
                fingerprint: input.security.blocked.fingerprint,
            };
            menu = [AssistedReview(), mergeAction(input, null), Github()];
            break;
        case "failing": {
            said.add("ci");
            if (failed.length > 0) {
                sentence = phrase("reviews.card.state.failing", { names: checkNames(failed) });
                if ((input.headFails?.length ?? 0) > 0) {
                    why = phrase("reviews.card.why.onHead");
                }
            } else {
                sentence = phrase("reviews.card.state.changes");
                said.add("changes");
            }
            primary = action("investigate", "reviews.card.action.investigate");
            menu = [
                ...(input.rerunnable && failed.length > 0
                    ? [action("rerun", "reviews.card.action.rerun", { names: checkNames(failed) })]
                    : []),
                ...(relaunch != null ? [relaunch] : []),
                mergeAction(input, null),
                AssistedReview(),
                Github(),
            ];
            break;
        }
        case "queue-stopped":
            // The row under the card says why it stopped and offers the action that answers (BatchStopLine, #1871).
            sentence = phrase("reviews.card.state.queueStopped");
            primary = null;
            menu = [mergeAction(input, null), AssistedReview(), Github()];
            break;
        case "ci-trust": {
            const waiting = checksOf(pr.ci, "untrusted");
            said.add("ci");
            sentence = phrase("reviews.card.state.ciTrust");
            why = phrase("reviews.card.why.ciTrust", { names: checkNames(waiting) });
            primary = action("approve-commands", "reviews.card.action.approveCommands");
            menu = [AssistedReview(), mergeAction(input, null), Github()];
            break;
        }
        case "ci-stopped": {
            const stopped = checksOf(pr.ci, "interrupted");
            const at = Math.max(0, ...stopped.map((c) => c.stoppedat ?? 0));
            said.add("ci");
            sentence = phrase("reviews.card.state.ciStopped");
            why =
                at > 0
                    ? phrase("reviews.card.why.ciStopped", { when: when(at), names: checkNames(stopped) })
                    : phrase("reviews.card.why.ciStoppedUnknown", { names: checkNames(stopped) });
            primary = action("run-ci", "reviews.card.action.runCi");
            menu = [AssistedReview(), mergeAction(input, null), Github()];
            break;
        }
        case "ci-elsewhere": {
            const elsewhere = checksOf(pr.ci, "notlocal");
            const posted = Math.max(0, ...elsewhere.map((c) => Date.parse(c.startedat ?? "") || 0));
            said.add("ci");
            sentence = phrase("reviews.card.state.ciElsewhere");
            why =
                posted > 0
                    ? phrase("reviews.card.why.ciElsewhere", {
                          when: when(posted),
                          names: checkNames(elsewhere),
                      })
                    : phrase("reviews.card.why.ciElsewhereUnknown", { names: checkNames(elsewhere) });
            primary = action("run-ci", "reviews.card.action.runCiHere");
            menu = [AssistedReview(), mergeAction(input, null), Launch(), Github()];
            break;
        }
        case "review-required":
            if (reviewRequired(pr)) {
                sentence = phrase("reviews.card.state.reviewRequired");
                why = phrase("reviews.card.why.approval");
            } else {
                sentence = phrase("reviews.card.state.blockedRule");
                why = phrase("reviews.card.why.reasons", { reasons: blockedReasons(pr).join("; ") });
            }
            primary = AssistedReview();
            menu = [mergeAction(input, null), Launch(), Github()];
            break;
        case "threads-open": {
            const count = pr.threads?.unresolved ?? 0;
            sentence = phrase(count === 1 ? "reviews.card.state.threadsOpenOne" : "reviews.card.state.threadsOpen", {
                count,
            });
            why = phrase("reviews.card.why.threads");
            primary = Github();
            menu = [AssistedReview(), mergeAction(input, null), Launch()];
            break;
        }
        case "threads-unread":
            sentence = phrase("reviews.card.state.threadsUnread");
            why = phrase("reviews.card.why.threadsUnread");
            primary = null;
            menu = [mergeAction(input, null), Github()];
            break;
        case "draft-ready":
            sentence = phrase("reviews.card.state.draftReady");
            why = phrase("reviews.card.why.yours");
            primary = mergeAction(input, null);
            menu = [AssistedReview(), Launch(), Github()];
            break;
        case "ci-running": {
            const running = checksOf(pr.ci, "pending");
            const checksRun = running.length > 0 || (pr.ci?.pending ?? 0) > 0 || pr.localrun != null;
            // What runs, and for how long, is the status line's (#1876).
            sentence = phrase(checksRun ? "reviews.card.state.ciRunning" : "reviews.card.state.mergeChecking");
            said.add("ci");
            // #2712: nothing is offered beside what runs, and the merge waits for it.
            primary = null;
            menu = [
                mergeAction(
                    input,
                    null,
                    phrase(checksRun ? "reviews.validate.ciRunning" : "reviews.validate.mergeChecking")
                ),
                Github(),
            ];
            break;
        }
        case "ready":
            sentence = phrase(input.reviewsOnly ? "reviews.card.state.readyReview" : "reviews.card.state.ready");
            primary = mergeAction(input, null);
            menu = [AssistedReview(), Launch(), Github()];
            break;
    }
    if (input.security?.own != null && isSecurityFixStoppable(input.security.own.fix)) {
        menu = withSecurityStop(menu, input.security.own.fix.fingerprint);
    }
    // #2879: a ready card the guessed agent no longer holds says what truly runs on it, not that agent's guess.
    const statusWorking = MergeKinds.has(kind) ? null : working;
    const status = cardStatus(
        input,
        kind,
        {
            working: statusWorking,
            workingName: agentCardName(statusWorking),
            waitingName: agentCardName(waiting),
            stoppedName: lead?.name ? phrase("reviews.card.name", { name: lead.name }) : agentCardName(agent),
            taskName: phrase("reviews.card.name", { name: input.task?.name || "" }),
        },
        input.now ?? Date.now()
    );
    const works = status.running;
    const settled = agents.find((a) => a.settled != null)?.settled;
    return {
        works,
        status,
        settled: settled != null ? { by: settled.by, note: settled.note } : undefined,
        motion: cardMotion(input, works),
        kind,
        tone: CardStateTones[kind],
        turn: Turns[kind],
        sentence,
        why,
        agent,
        lead,
        primary,
        // #2712: while a mandatory fix holds the card, merging the fix is the one move: no other card's primary is filled.
        molten:
            primary != null && !QuietKinds.has(kind) && primary.disabled == null && holdingFix(input.security) == null,
        menu: menuOrder(menu.filter((a) => a != null && a.id !== primary?.id)),
        facts: [...extra, ...cardFacts(input, kind, said)],
        history,
        tags: cardTags(input),
        ...(input.batchTakenOver ? { batchTakenOver: true } : {}),
    };
}
