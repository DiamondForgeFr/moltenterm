// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Which sub-agents of a terminal's agent are at work, which of them wait for the developer and which failed (#3211): the one
// rule behind the companion's Agents block (companion-recap-model.ts) and the agents element of the message field
// (conversation/composer/composer-at-work.tsx), so that both say the same number. Pure.

import type { AgentStateInfo } from "../agent-state-model";

// What the rule reads of a sub-agent: the companion and the conversation each have their own record of it.
export type SubagentFacts = {
    id: string;
    // Its own id in its CLI, the one AgentStateInfo.asking names it by.
    agentid?: string;
    state: string;
    background?: boolean;
    waiting?: boolean;
    started?: number;
    ended?: number;
};

const EndedStates = new Set(["done", "failed", "stopped"]);

export function isEndedSubagent(sub: SubagentFacts): boolean {
    return EndedStates.has(sub.state);
}

// It asked for a permission and waits for the developer's answer. Its files may call it quiet meanwhile: it writes nothing.
export function asksDeveloper(sub: SubagentFacts, ended: boolean, agent: AgentStateInfo): boolean {
    return !ended && !isEndedSubagent(sub) && !!sub.agentid && agent?.asking?.includes(sub.agentid) === true;
}

// A foreground sub-agent lives within its parent's turn: once the main agent stops working, or exits, one still
// marked running lost its end (an interrupted run) and is not shown as at work. Nothing outlives an exited agent.
export function isAtWork(sub: SubagentFacts, ended: boolean, agent: AgentStateInfo): boolean {
    if (asksDeveloper(sub, ended, agent)) {
        return true;
    }
    if (sub.state !== "running" || ended) {
        return false;
    }
    // One that waits on its own tests or build lives on its own work, whatever its lead's turn does (#2498).
    if (sub.background || sub.waiting) {
        return true;
    }
    return agent?.state === "working" || agent?.state === "waiting";
}

// The failures the developer saw, by sub-agent: when the one they saw happened (Unix ms). One that runs again and fails again is
// a new one.
export type FailuresSeen = Record<string, number>;

export function failureAt(sub: SubagentFacts): number {
    return sub.ended ?? sub.started ?? 0;
}

export function unseenFailures<T extends SubagentFacts>(subs: T[], seen: FailuresSeen): T[] {
    return (subs ?? []).filter((sub) => {
        const at = seen?.[sub.id];
        return sub.state === "failed" && (at == null || failureAt(sub) > at);
    });
}

// What is kept once the developer saw every failure there is: theirs alone, so that the record never grows past them.
export function allFailuresSeen(subs: SubagentFacts[]): FailuresSeen {
    return Object.fromEntries(
        (subs ?? []).filter((sub) => sub.state === "failed").map((sub) => [sub.id, failureAt(sub)])
    );
}

// The record as it was kept, which is anything until it is read.
export function readFailuresSeen(kept: unknown): FailuresSeen {
    if (kept == null || typeof kept !== "object" || Array.isArray(kept)) {
        return {};
    }
    return Object.fromEntries(Object.entries(kept).filter(([, at]) => typeof at === "number")) as FailuresSeen;
}

// The figures of the field's element.
export type AtWorkCounts = { working: number; asking: number; failed: number };

export function atWorkCounts(
    subs: SubagentFacts[],
    ended: boolean,
    agent: AgentStateInfo,
    seen: FailuresSeen
): AtWorkCounts {
    const list = subs ?? [];
    return {
        working: list.filter((sub) => isAtWork(sub, ended, agent)).length,
        asking: list.filter((sub) => asksDeveloper(sub, ended, agent)).length,
        failed: unseenFailures(list, seen).length,
    };
}
