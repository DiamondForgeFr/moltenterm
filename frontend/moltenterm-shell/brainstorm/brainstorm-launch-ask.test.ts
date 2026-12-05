// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { globalStore } from "@/app/store/jotaiStore";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { StartAdvice, StartPrompt, StartQuestion } from "../agent-start/agent-start-model";
import { HandoffStartCommand } from "./brainstorm-boot";
import type { HandoffPreview, Launch } from "./brainstorm-launch-model";
import { BrainstormLaunchModel } from "./brainstorm-launch-store";

// #2770: Brokk's hand-off starts an agent in a terminal of the project: past what this computer takes, the click asks
// first. The model is the real one, its calls to wavesrv are the test's.

const past: StartAdvice = { past: true, reason: "agentlimit", working: 6, max: 6, available: 0 };
const preview: HandoffPreview = {
    dir: "/synthetic/Projects/atelier",
    workspace: "Atelier",
    agent: "claude",
    agentname: "Claude Code",
    agents: [],
    brief: "Carry on with the idea of the forge.",
};
const launch: Launch = {
    step: "handoff",
    at: 1,
    dir: preview.dir,
    workspace: "ws-1",
    tab: "tab-1",
    block: "block-1",
    typed: true,
};

function questionShown(prompt: StartPrompt): Promise<StartQuestion> {
    return new Promise((resolve) => {
        const unsubscribe = globalStore.sub(prompt.questionAtom, () => {
            const question = globalStore.get(prompt.questionAtom);
            if (question != null) {
                unsubscribe();
                resolve(question);
            }
        });
    });
}

function fresh(advice: StartAdvice) {
    BrainstormLaunchModel.resetInstance();
    const model = BrainstormLaunchModel.getInstance();
    const call = vi.fn(
        async (_command: string, _data: Record<string, unknown>, _timeout: number) => ({ preview, launch }) as any
    );
    const goTo = vi.fn(async () => {});
    model.useDeps({ call, goTo });
    model.handoffPrompt = new StartPrompt(async () => advice);
    globalStore.set(model.handoffPreviewAtom, preview);
    return { model, call, goTo };
}

describe("the hand-off's start past what this computer takes (#2770)", () => {
    beforeEach(() => {
        BrainstormLaunchModel.resetInstance();
    });

    it("asks first, and starts the agent exactly as before after Start anyway", async () => {
        const { model, call, goTo } = fresh(past);
        const started = model.startHandoff("Hand-off");
        expect(await questionShown(model.handoffPrompt)).toEqual({ kind: "limit", working: 6, max: 6 });
        expect(call).not.toHaveBeenCalled();
        model.handoffPrompt.answer(true);
        expect(await started).toBe(true);
        expect(call).toHaveBeenCalledTimes(1);
        expect(call.mock.calls[0][0]).toBe(HandoffStartCommand);
        expect(call.mock.calls[0][1]).toMatchObject({ brief: preview.brief, tabname: "Hand-off" });
        expect(goTo).toHaveBeenCalledWith(launch);
    });

    it("starts nothing after Not now, and the card stays as it was", async () => {
        const { model, call, goTo } = fresh(past);
        const started = model.startHandoff("Hand-off");
        await questionShown(model.handoffPrompt);
        model.handoffPrompt.answer(false);
        expect(await started).toBe(false);
        expect(call).not.toHaveBeenCalled();
        expect(goTo).not.toHaveBeenCalled();
        expect(globalStore.get(model.handoffBusyAtom)).toBe(false);
        expect(globalStore.get(model.handoffPreviewAtom)).toEqual(preview);
    });

    it("asks nothing while one more agent may start", async () => {
        const { model, call } = fresh({ past: false, working: 2, max: 6, available: 4 });
        expect(await model.startHandoff("Hand-off")).toBe(true);
        expect(call).toHaveBeenCalledTimes(1);
        expect(globalStore.get(model.handoffPrompt.questionAtom)).toBeNull();
    });
});
