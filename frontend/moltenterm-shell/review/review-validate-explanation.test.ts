// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// FR-REV-038: what GitHub says of the pull request (the facts) belongs to one opening of the window, and a merged window
// reopened reads it once (#3128, review of the first delivery, points 10 and 11). The explanation source's push is
// #3129's, not tested here.

import { describe, expect, it, vi } from "vitest";

const Reads = vi.hoisted(() => ({ plan: vi.fn(), facts: vi.fn() }));
vi.mock("./review-client", async (importOriginal) => ({
    ...(await importOriginal<typeof import("./review-client")>()),
    reviewMergePlan: Reads.plan,
    reviewExplainFacts: Reads.facts,
}));

import { globalStore } from "@/app/store/jotaiStore";
import { atom, PrimitiveAtom } from "jotai";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { I18nModel } from "../i18n/i18n";
import type { ReviewPrInfo, ReviewState } from "./review-client";
import { factsReadAfterCleanup } from "./review-validate-flow";
import { ReviewValidateModel } from "./review-validate-model";
import { facts, plan, Pr, record } from "./review-validate-kit";

const readSource = (file: string) => readFileSync(join(__dirname, file), "utf8");

function model(pr: ReviewPrInfo = Pr, merged = false) {
    I18nModel.getInstance().setLanguageSetting("en");
    const state = atom({
        repo: pr.repo,
        number: pr.number,
        viewed: {},
        rounds: [],
        merge: merged ? record("merged", { endedat: 2 }) : undefined,
    } as ReviewState) as PrimitiveAtom<ReviewState>;
    return new ReviewValidateModel(atom(pr), state, { inTab: false, reviewNewCommits: async () => {} });
}

describe("the facts of one opening never land in the next (point 11)", () => {
    it("drops the facts a former opening was answered, whenever they come", async () => {
        Reads.plan.mockResolvedValue(plan());
        const answers: ((f: ReturnType<typeof facts>) => void)[] = [];
        Reads.facts.mockReset();
        Reads.facts.mockImplementation(
            () =>
                new Promise((resolve) => {
                    answers.push(resolve);
                })
        );
        const m = model();
        await m.openValidate();
        m.closeValidate();
        await m.openValidate();
        expect(answers).toHaveLength(2);
        answers[0](facts({ title: "answer of the first opening" }));
        await vi.waitFor(() => expect(Reads.facts).toHaveBeenCalledTimes(2));
        await Promise.resolve();
        await Promise.resolve();
        expect(globalStore.get(m.validateAtom).facts).toBeUndefined();
        answers[1](facts({ title: "answer of the second opening" }));
        await vi.waitFor(() => expect(globalStore.get(m.validateAtom).facts?.title).toBe("answer of the second opening"));
        m.closeValidate();
    });

    it("drops a failure a former opening was answered too", async () => {
        Reads.plan.mockResolvedValue(plan());
        const fail: ((e: Error) => void)[] = [];
        Reads.facts.mockReset();
        Reads.facts.mockImplementation(
            () =>
                new Promise((_, reject) => {
                    fail.push(reject);
                })
        );
        const m = model();
        await m.openValidate();
        m.closeValidate();
        await m.openValidate();
        fail[0](new Error("gh: down"));
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
        expect(globalStore.get(m.validateAtom).factsFailed).toBeUndefined();
        m.closeValidate();
    });

    it("keeps the facts of the opening that read them", async () => {
        Reads.plan.mockResolvedValue(plan());
        Reads.facts.mockReset();
        Reads.facts.mockResolvedValue(facts());
        const m = model();
        await m.openValidate();
        await vi.waitFor(() => expect(globalStore.get(m.validateAtom).facts).toEqual(facts()));
        m.closeValidate();
    });
});

describe("the facts of a merged window are read once (point 10)", () => {
    it("reads them once when a merged window is reopened", async () => {
        Reads.facts.mockReset();
        Reads.facts.mockResolvedValue(facts());
        const m = model(Pr, true);
        await m.openValidate();
        await vi.waitFor(() => expect(globalStore.get(m.validateAtom).facts).toBeDefined());
        expect(Reads.facts).toHaveBeenCalledTimes(1);
        expect(globalStore.get(m.validateAtom).result).toBe(true);
    });

    it("reads them again only when the cleanup ends while the window watched it run", () => {
        expect(factsReadAfterCleanup(false, 4)).toBe(false);
        expect(factsReadAfterCleanup(true, undefined)).toBe(false);
        expect(factsReadAfterCleanup(true, 0)).toBe(false);
        expect(factsReadAfterCleanup(true, 4)).toBe(true);
    });

    it("has the window read them again through that rule alone, never on every render of an ended cleanup", () => {
        const source = readSource("review-validate.tsx");
        expect(source).toMatch(/factsReadAfterCleanup\(sawRunning\.current, cleanupEnded\)/);
        expect(source).not.toMatch(/if \(cleanupEnded\) \{\s*fireAndForget\(\(\) => model\.loadFacts\(\)\)/);
    });
});
