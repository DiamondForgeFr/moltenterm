// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The agent queue as the windows read it (FR-MC-056, #2995): the launches that wait for this computer to have room are
// drawn next to the real agents (the Project view's Now card, Brokk's Agents panel) and turn into them when they start.
// The queue itself is wavesrv's (pkg/molten/agentqueue, FR-MC-054): this file only types its Snapshot and answers the
// questions a surface asks of it: which launches are in line, in which order, why each waits, what a failed start says.
// Pure, so the rules are tested without a window.

import { t } from "../i18n/i18n";
import { duration } from "../time-format";

// The route, the commands and the event of pkg/molten/agentqueue (plain command names, no generated client).
export const AgentQueueRoute = "molten:agentqueue";
export const AgentQueueEvent = "molten:agentqueue";
export const AgentQueueListCommand = "moltenagentqueuelist";
export const AgentQueueMoveCommand = "moltenagentqueuemove";
export const AgentQueueRemoveCommand = "moltenagentqueueremove";
export const AgentQueueStartNowCommand = "moltenagentqueuestartnow";

export type QueueState = "waiting" | "starting" | "started" | "held";

// The reasons a launch waits, as pkg/molten/agentqueue words them for the window.
export type QueueWhy =
    | "queue"
    | "loaded"
    | "memory"
    | "agentlimit"
    | "after"
    | "ticket"
    | "retry"
    | "failed"
    | "starting"
    | "";

// What failed to start, as a code the window words (agentqueue.Error*).
export type QueueErrorCode = "branchleft" | "noworkspace" | "noagent" | "worktree" | "ticket" | "other" | "";

export type QueueLaunch = {
    id: string;
    dir: string;
    ticket: number;
    title?: string;
    provider: string;
    branch: string;
    priority: "high" | "normal" | "low" | string;
    after?: number;
    state: QueueState;
    tries?: number;
    // The launcher's raw English line: never shown, only copied by the developer who asks for the detail.
    error?: string;
    errorcode?: QueueErrorCode;
    ticketurl?: string;
    retryat?: number;
    startedat?: number;
    over?: boolean;
    workspaceid?: string;
    tabid?: string;
    blockid?: string;
    worktree?: string;
    agentname?: string;
    // The place in the start order of every project, and of the launch's own; 0 for a launch that is not waiting.
    position?: number;
    projectposition?: number;
    why?: QueueWhy;
    waitingfor?: number;
};

export type QueueSnapshot = {
    at: number;
    available: number;
    reason?: string;
    launches: QueueLaunch[];
};

export const EmptyQueue: QueueSnapshot = { at: 0, available: 0, launches: [] };

export type StartNowAnswer = {
    status: "started" | "confirm" | "failed";
    reason?: "loaded" | "memory" | "agentlimit" | string;
    message?: string;
    errorcode?: QueueErrorCode;
    launch?: QueueLaunch;
};

// The newest look wins: the snapshot a window asks for and the events race at start.
export function applyQueue(current: QueueSnapshot, next: QueueSnapshot): QueueSnapshot {
    if (next == null) {
        return current;
    }
    if (current != null && next.at < current.at) {
        return current;
    }
    return { ...next, launches: next.launches ?? [] };
}

// A started launch keeps its row for a few minutes so a window can turn it into its agent (the engine's startedKeep).
export function isInLine(launch: QueueLaunch): boolean {
    return launch.state === "waiting" || launch.state === "starting" || launch.state === "held";
}

function cleanDir(dir: string): string {
    const trimmed = (dir ?? "").trim();
    return trimmed.length > 1 ? trimmed.replace(/[\\/]+$/, "") : trimmed;
}

export function sameProject(a: string, b: string): boolean {
    return a !== "" && cleanDir(a) === cleanDir(b);
}

// A launch that failed in a way that waits for the developer: held after its tries, or waiting with no agent to run it
// (nothing brings an agent that is not installed, so the engine's retry is no news).
export function needsHand(launch: QueueLaunch): boolean {
    if (launch.state === "held") {
        return true;
    }
    return launch.state === "waiting" && launch.errorcode === "noagent";
}

// The rows of the line, in the order the surfaces list them: the one being started first (it is the head that is turning
// into an agent), the waiting ones in their start order, then the ones that wait for the developer.
export function lineOf(launches: readonly QueueLaunch[]): QueueLaunch[] {
    const line = (launches ?? []).filter(isInLine);
    const rank = (l: QueueLaunch) => (l.state === "starting" ? 0 : needsHand(l) ? 2 : 1);
    return line
        .map((launch, index) => ({ launch, index }))
        .sort(
            (a, b) =>
                rank(a.launch) - rank(b.launch) ||
                (a.launch.position || Number.MAX_SAFE_INTEGER) - (b.launch.position || Number.MAX_SAFE_INTEGER) ||
                a.index - b.index
        )
        .map((e) => e.launch);
}

export function lineOfProject(launches: readonly QueueLaunch[], dir: string): QueueLaunch[] {
    return lineOf((launches ?? []).filter((l) => sameProject(l.dir, dir)));
}

// "Waiting" as the counts say it: every launch that is not an agent yet, the ones that wait for the developer included.
export function waitingCount(launches: readonly QueueLaunch[]): number {
    return (launches ?? []).filter(isInLine).length;
}

export type PlaceScope = "project" | "computer";

// The number of a launch in its line: its project's order in the Project view, this computer's in Brokk's panel.
export function placeOf(launch: QueueLaunch, scope: PlaceScope): number {
    return (scope === "project" ? launch.projectposition : launch.position) ?? 0;
}

// How many launches are numbered in that scope: "2 of 5".
export function placeTotal(line: readonly QueueLaunch[], scope: PlaceScope): number {
    return line.filter((l) => placeOf(l, scope) > 0).length;
}

// The launch is the first or the last of its own project's waiting launches: a move goes nowhere.
export function isHeadOfProject(launch: QueueLaunch): boolean {
    return (launch.projectposition ?? 0) <= 1;
}

export function isTailOfProject(launch: QueueLaunch, all: readonly QueueLaunch[]): boolean {
    const last = (all ?? [])
        .filter((l) => l.state === "waiting" && sameProject(l.dir, launch.dir))
        .reduce((most, l) => Math.max(most, l.projectposition ?? 0), 0);
    return (launch.projectposition ?? 0) >= last;
}

export function launchAgentName(launch: QueueLaunch): string {
    return (launch.agentname ?? "").trim() || launch.provider;
}

export function projectName(dir: string): string {
    const parts = cleanDir(dir).split(/[\\/]+/);
    return parts[parts.length - 1] ?? "";
}

export function ticketText(launch: QueueLaunch): string {
    return `#${launch.ticket}`;
}

// What the line under a waiting launch says: why it waits, in the interface language.
export function whyText(launch: QueueLaunch, now: number): string {
    if (launch.state === "starting" || launch.why === "starting") {
        return t("agentQueue.startingDetail");
    }
    if (launch.why === "retry" && launch.errorcode === "noworkspace") {
        return failureText(launch);
    }
    if (launch.why === "retry") {
        const left = Math.max(0, (launch.retryat ?? 0) - now);
        return t("agentQueue.why.retry", { duration: duration(left, "coarse") });
    }
    if (launch.why === "after") {
        return t("agentQueue.why.after", { ticket: launch.waitingfor ?? launch.after ?? 0 });
    }
    const known = ["loaded", "memory", "agentlimit", "ticket"];
    const why = known.includes(launch.why ?? "") ? launch.why : "queue";
    return t(`agentQueue.why.${why}`);
}

// What a failed start says: what failed and what to do, in one sentence of the interface language, never the launcher's
// raw line (AC5).
export function failureText(launch: Pick<QueueLaunch, "errorcode" | "branch" | "provider" | "agentname">): string {
    const code = launch.errorcode || "other";
    const known = ["branchleft", "noworkspace", "noagent", "worktree", "ticket"];
    const key = known.includes(code) ? code : "other";
    return t(`agentQueue.failed.${key}`, {
        branch: launch.branch,
        agent: (launch.agentname ?? "").trim() || launch.provider,
    });
}

// The codes whose sentence sends the developer to the log: they come with "Copy the detail".
export function hasDetail(launch: Pick<QueueLaunch, "errorcode" | "error">): boolean {
    const code = launch.errorcode || "other";
    return (code === "worktree" || code === "other") && (launch.error ?? "") !== "";
}

export function canTryAgain(launch: QueueLaunch): boolean {
    return needsHand(launch) && launch.errorcode !== "noagent";
}

// What the confirmation of a start above the budget says, by the reason the engine gave.
export function confirmText(reason: string): string {
    const known = ["loaded", "memory", "agentlimit"];
    return t(`agentQueue.confirm.${known.includes(reason) ? reason : "loaded"}`);
}

export function priorityLabel(launch: QueueLaunch): string {
    if (launch.priority === "high") {
        return t("agentQueue.priority.high");
    }
    if (launch.priority === "low") {
        return t("agentQueue.priority.low");
    }
    return "";
}

// The launches kept after their start, which a window turns into agents: the agent's block is how they meet.
export function startedByBlock(launches: readonly QueueLaunch[]): Map<string, QueueLaunch> {
    const rtn = new Map<string, QueueLaunch>();
    for (const l of launches ?? []) {
        if (l.state === "started" && l.blockid) {
            rtn.set(l.blockid, l);
        }
    }
    return rtn;
}

// The terminal of a started launch has not shown as an agent after this long: its row says so.
export const TerminalGraceMs = 30_000;

// A launch whose agent started and whose terminal is not an agent of the window yet: it keeps its row, drawn as being
// started, until the agent shows (or, past the grace, says it has not).
export function pendingStarts(launches: readonly QueueLaunch[], isAgent: (blockId: string) => boolean): QueueLaunch[] {
    return (launches ?? []).filter((l) => l.state === "started" && !!l.blockid && !isAgent(l.blockid));
}

export function terminalLate(launch: QueueLaunch, now: number): boolean {
    return launch.state === "started" && now - (launch.startedat ?? now) >= TerminalGraceMs;
}

// A launch whose terminal never shows as an agent stops claiming a row after this long: the agent either shows or is gone.
export const PendingKeepMs = 2 * 60_000;

export type ProjectLine = {
    // In line: starting first, the waiting ones in their start order, the ones that wait for the developer last.
    line: QueueLaunch[];
    // Started, and the agent has not shown as such in this window yet: drawn as being started.
    pending: QueueLaunch[];
    // The launches whose agent runs, by the agent's block: a row of the agents is the launch's, in its place.
    byBlock: Map<string, QueueLaunch>;
    // Every launch that is not an agent yet.
    waiting: number;
};

// What one project's surface shows of the queue.
export function projectLine(
    launches: readonly QueueLaunch[],
    dir: string,
    isAgent: (blockId: string) => boolean,
    now: number
): ProjectLine {
    const mine = (launches ?? []).filter((l) => sameProject(l.dir, dir));
    const pending = pendingStarts(mine, isAgent).filter((l) => now - (l.startedat ?? now) < PendingKeepMs);
    const line = lineOf(mine);
    return { line, pending, byBlock: startedByBlock(mine), waiting: line.length + pending.length };
}
