// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Starting an agent past what this computer takes (#2770, FR-SHELL-161). Before MoltenTerm starts an agent for the
// developer (the companion's Start, the review session, the agents of Restart work and of the Integration panel, the
// release's agent) a window asks wavesrv whether one more may start (pkg/molten/resources/startadvice.go). Past the
// budget it never refuses ("never block, confirm instead"): one question in place says why, and Start anyway starts the
// agent at once, exactly as it would have started. An answer that cannot be read asks nothing.

import { globalStore } from "@/app/store/jotaiStore";
import { TabRpcClient } from "@/app/store/wshrpcutil";
import { atom, PrimitiveAtom } from "jotai";
import { AgentStartAdviceCommand, AgentStatesRoute } from "../agent-state-model";
import type { I18nVars } from "../i18n/i18n-core";

const AdviceTimeoutMs = 4000;

// must match StartAdvice in pkg/molten/resources/startadvice.go
export type StartAdvice = {
    past: boolean;
    // "agentlimit": the agents at work fill the places; "machinebusy": the computer's state is a real risk (a critical memory
    // pressure, the memory under its floor, an extreme load), and cause says which one (#3066).
    reason?: string;
    cause?: string;
    working: number;
    max: number;
    available: number;
};

// limit: the agents at work are the most the computer takes. over: more work than it takes. busy: the computer's state is a
// real risk, and cause says which: its memory or its load.
export type StartQuestionKind = "limit" | "over" | "busy";

export type StartQuestion = { kind: StartQuestionKind; working: number; max: number; cause?: "memory" | "load" };

// The question the advice asks, null when one more agent may start without one.
export function startQuestion(advice: StartAdvice): StartQuestion {
    if (advice == null || advice.past !== true) {
        return null;
    }
    const working = advice.working ?? 0;
    const max = advice.max ?? 0;
    if (advice.reason === "machinebusy") {
        const cause = advice.cause === "memory" || advice.cause === "load" ? advice.cause : undefined;
        return { kind: "busy", working, max, cause };
    }
    return { kind: working > max ? "over" : "limit", working, max };
}

type Words = (key: string, vars?: I18nVars) => string;
type CountWords = (key: string, count: number, vars?: I18nVars) => string;

// The question in the interface language: why it asks, then what it asks.
export function startQuestionText(question: StartQuestion, t: Words, tCount: CountWords): string {
    switch (question.kind) {
        case "busy":
            if (question.cause === "memory") {
                return t("agentStart.busyMemory");
            }
            if (question.cause === "load") {
                return t("agentStart.busyLoad");
            }
            return t("agentStart.busy");
        case "over":
            return t("agentStart.over", { count: question.working, max: question.max });
        default:
            return tCount("agentStart.limit", question.working, { max: question.max });
    }
}

export type ReadAdvice = () => Promise<StartAdvice>;

export async function readStartAdvice(): Promise<StartAdvice> {
    return await TabRpcClient.wshRpcCall(AgentStartAdviceCommand, null, {
        route: AgentStatesRoute,
        timeout: AdviceTimeoutMs,
    });
}

// The question to ask before an agent starts: null when it may start as it is, and also when the budget could not be read,
// since an unreadable budget is no reason to hold an agent back.
export async function questionBeforeStart(read: ReadAdvice = readStartAdvice): Promise<StartQuestion> {
    try {
        return startQuestion(await read());
    } catch (e) {
        console.log("agent start: the computer's budget could not be read", e);
        return null;
    }
}

// One place's question: its pending answer and the question it shows. A surface keeps one, asks it before it starts an
// agent, and draws it with AgentStartConfirm.
export class StartPrompt {
    questionAtom = atom(null) as PrimitiveAtom<StartQuestion>;
    read: ReadAdvice;
    waiting: (go: boolean) => void = null;

    constructor(read: ReadAdvice = readStartAdvice) {
        this.read = read;
    }

    // Resolves true when the agent may start: nothing to ask, or the developer answered Start anyway. False: Not now, or
    // another ask replaced this one.
    async ask(): Promise<boolean> {
        const question = await questionBeforeStart(this.read);
        if (question == null) {
            return true;
        }
        this.settle(false);
        return new Promise<boolean>((resolve) => {
            this.waiting = resolve;
            globalStore.set(this.questionAtom, question);
        });
    }

    answer(go: boolean) {
        this.settle(go);
    }

    settle(go: boolean) {
        const resolve = this.waiting;
        this.waiting = null;
        globalStore.set(this.questionAtom, null);
        resolve?.(go);
    }
}

// Whether the start goes on: asks the question when the budget calls for one. On Not now `declined` runs (the surface
// puts back what it changed to show it was starting), unless another ask replaced this question: that one is still
// asking and the surface stays on it.
export async function mayStart(prompt: StartPrompt, declined?: () => void): Promise<boolean> {
    if (await prompt.ask()) {
        return true;
    }
    if (globalStore.get(prompt.questionAtom) == null) {
        declined?.();
    }
    return false;
}
