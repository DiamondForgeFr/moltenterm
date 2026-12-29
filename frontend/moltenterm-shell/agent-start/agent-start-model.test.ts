// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { globalStore } from "@/app/store/jotaiStore";
import { describe, expect, it, vi } from "vitest";
import { translate, translateCount } from "../i18n/i18n-core";
import {
    mayStart,
    questionBeforeStart,
    StartAdvice,
    StartPrompt,
    startQuestion,
    StartQuestion,
    startQuestionText,
} from "./agent-start-model";

// #2770: past what this computer takes, an agent never starts without one question, and never fails to start after it.
// Nothing here waits on a clock: a pending question is awaited by the store's own change.

const fine: StartAdvice = { past: false, working: 2, max: 6, available: 4 };
const atTheLimit: StartAdvice = { past: true, reason: "agentlimit", working: 6, max: 6, available: 0 };
const overTheLimit: StartAdvice = { past: true, reason: "agentlimit", working: 7, max: 6, available: 0 };
const strained: StartAdvice = { past: true, reason: "machinebusy", working: 2, max: 6, available: 0 };
const shortOfMemory: StartAdvice = { ...strained, cause: "memory" };
const overloaded: StartAdvice = { ...strained, cause: "load" };

const en = (key: string, vars?: Record<string, any>) => translate("en", key, vars);
const fr = (key: string, vars?: Record<string, any>) => translate("fr", key, vars);
const enCount = (key: string, count: number, vars?: Record<string, any>) => translateCount("en", key, count, vars);
const frCount = (key: string, count: number, vars?: Record<string, any>) => translateCount("fr", key, count, vars);

// Resolves with the question once the prompt shows one.
function questionShown(prompt: StartPrompt): Promise<StartQuestion> {
    return new Promise((resolve) => {
        const shown = globalStore.get(prompt.questionAtom);
        if (shown != null) {
            resolve(shown);
            return;
        }
        const unsubscribe = globalStore.sub(prompt.questionAtom, () => {
            const question = globalStore.get(prompt.questionAtom);
            if (question != null) {
                unsubscribe();
                resolve(question);
            }
        });
    });
}

function promptFor(advice: StartAdvice | (() => Promise<StartAdvice>)): StartPrompt {
    return new StartPrompt(typeof advice === "function" ? advice : async () => advice);
}

describe("the question the advice asks", () => {
    it("asks nothing while one more agent may start", () => {
        expect(startQuestion(fine)).toBeNull();
        expect(startQuestion(null)).toBeNull();
    });

    it("asks why the agents fill the places, and how many work", () => {
        expect(startQuestion(atTheLimit)).toEqual({ kind: "limit", working: 6, max: 6 });
        expect(startQuestion(overTheLimit)).toEqual({ kind: "over", working: 7, max: 6 });
    });

    it("says the computer is under strain, and by what, whatever the count", () => {
        expect(startQuestion(strained)).toEqual({ kind: "busy", working: 2, max: 6, cause: undefined });
        expect(startQuestion(shortOfMemory)).toEqual({ kind: "busy", working: 2, max: 6, cause: "memory" });
        expect(startQuestion(overloaded)).toEqual({ kind: "busy", working: 2, max: 6, cause: "load" });
        expect(startQuestion({ ...strained, working: 9 })?.kind).toBe("busy");
    });

    it("takes a past advice without a reason for the agents' limit", () => {
        expect(startQuestion({ ...atTheLimit, reason: undefined })?.kind).toBe("limit");
    });
});

describe("the question in words", () => {
    it("says the number and the reason in English", () => {
        expect(startQuestionText(startQuestion(atTheLimit), en, enCount)).toBe(
            "6 agents already work: that is the most this computer takes. Start it anyway?"
        );
        expect(startQuestionText({ kind: "limit", working: 1, max: 1 }, en, enCount)).toBe(
            "1 agent already works: that is the most this computer takes. Start it anyway?"
        );
        expect(startQuestionText(startQuestion(overTheLimit), en, enCount)).toBe(
            "7 agents already work, more than the 6 this computer takes. Start it anyway?"
        );
        expect(startQuestionText(startQuestion(strained), en, enCount)).toBe(
            "This computer is under heavy strain right now. Start it anyway?"
        );
        expect(startQuestionText(startQuestion(shortOfMemory), en, enCount)).toBe(
            "This computer is short of memory right now. Start it anyway?"
        );
        expect(startQuestionText(startQuestion(overloaded), en, enCount)).toBe(
            "This computer is heavily loaded right now. Start it anyway?"
        );
    });

    it("says the number and the reason in French", () => {
        expect(startQuestionText(startQuestion(atTheLimit), fr, frCount)).toBe(
            "6 agents travaillent déjà : c'est le maximum que cet ordinateur supporte. Le démarrer quand même ?"
        );
        expect(startQuestionText({ kind: "limit", working: 1, max: 1 }, fr, frCount)).toBe(
            "1 agent travaille déjà : c'est le maximum que cet ordinateur supporte. Le démarrer quand même ?"
        );
        expect(startQuestionText(startQuestion(overTheLimit), fr, frCount)).toBe(
            "7 agents travaillent déjà, plus que les 6 que cet ordinateur supporte. Le démarrer quand même ?"
        );
        expect(startQuestionText(startQuestion(strained), fr, frCount)).toBe(
            "Cet ordinateur est très sollicité en ce moment. Le démarrer quand même ?"
        );
        expect(startQuestionText(startQuestion(shortOfMemory), fr, frCount)).toBe(
            "Cet ordinateur manque de mémoire en ce moment. Le démarrer quand même ?"
        );
        expect(startQuestionText(startQuestion(overloaded), fr, frCount)).toBe(
            "Cet ordinateur est très chargé en ce moment. Le démarrer quand même ?"
        );
    });

    it("names no operating system", () => {
        const words = [
            en("agentStart.busy"),
            fr("agentStart.busy"),
            en("agentStart.busyMemory"),
            fr("agentStart.busyMemory"),
            en("agentStart.busyLoad"),
            fr("agentStart.busyLoad"),
            en("agentStart.anyway"),
            en("agentStart.notNow"),
        ];
        for (const text of words) {
            expect(text).not.toMatch(/mac|windows|linux|finder/i);
        }
    });
});

describe("the question before a start", () => {
    it("is read from the advice", async () => {
        expect(await questionBeforeStart(async () => fine)).toBeNull();
        expect(await questionBeforeStart(async () => atTheLimit)).toEqual({ kind: "limit", working: 6, max: 6 });
    });

    it("asks nothing when the budget cannot be read: an unreadable budget holds no agent back", async () => {
        const log = vi.spyOn(console, "log").mockImplementation(() => {});
        expect(
            await questionBeforeStart(async () => {
                throw new Error("wavesrv did not answer");
            })
        ).toBeNull();
        expect(await questionBeforeStart(async () => null)).toBeNull();
        log.mockRestore();
    });
});

describe("a start past the budget", () => {
    it("goes on at once while one more agent may start", async () => {
        const prompt = promptFor(fine);
        expect(await prompt.ask()).toBe(true);
        expect(globalStore.get(prompt.questionAtom)).toBeNull();
    });

    it("waits for the answer, and goes on after Start anyway: the sixth agent and the seventh start", async () => {
        for (const advice of [atTheLimit, overTheLimit, strained]) {
            const prompt = promptFor(advice);
            const start = vi.fn();
            const run = (async () => {
                if (await mayStart(prompt)) {
                    start();
                }
            })();
            await questionShown(prompt);
            expect(start).not.toHaveBeenCalled();
            prompt.answer(true);
            await run;
            expect(start).toHaveBeenCalledTimes(1);
            expect(globalStore.get(prompt.questionAtom)).toBeNull();
        }
    });

    it("starts nothing after Not now, and runs what the surface put back", async () => {
        const prompt = promptFor(atTheLimit);
        const start = vi.fn();
        const declined = vi.fn();
        const run = (async () => {
            if (await mayStart(prompt, declined)) {
                start();
            }
        })();
        await questionShown(prompt);
        prompt.answer(false);
        await run;
        expect(start).not.toHaveBeenCalled();
        expect(declined).toHaveBeenCalledTimes(1);
    });

    it("leaves the question of a newer ask in place when it replaces an older one", async () => {
        const prompt = promptFor(atTheLimit);
        const declined = vi.fn();
        const first = mayStart(prompt, declined);
        await questionShown(prompt);
        const second = mayStart(prompt, declined);
        expect(await first).toBe(false);
        expect(declined).not.toHaveBeenCalled();
        expect(globalStore.get(prompt.questionAtom)).not.toBeNull();
        prompt.answer(true);
        expect(await second).toBe(true);
    });

    it("lets a surface that goes away end its question with Not now", async () => {
        const prompt = promptFor(atTheLimit);
        const asked = prompt.ask();
        await questionShown(prompt);
        prompt.answer(false);
        expect(await asked).toBe(false);
        expect(globalStore.get(prompt.questionAtom)).toBeNull();
        prompt.answer(false);
    });

    it("asks again at the next start, with what the computer takes then", async () => {
        let advice: StartAdvice = atTheLimit;
        const prompt = promptFor(async () => advice);
        const first = prompt.ask();
        await questionShown(prompt);
        prompt.answer(true);
        expect(await first).toBe(true);
        advice = fine;
        expect(await prompt.ask()).toBe(true);
        expect(globalStore.get(prompt.questionAtom)).toBeNull();
    });
});
