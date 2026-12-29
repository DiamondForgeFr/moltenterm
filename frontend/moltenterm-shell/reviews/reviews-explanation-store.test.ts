// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The Integration panel's store opens and closes the window a click on a row opens (FR-REV-040 AC-1, AC-4, AC-5, AC-8): one
// at a time, never beside the Validate window, followed live without a timer, closed when the review or a file took over.

import { beforeEach, describe, expect, it, vi } from "vitest";

// A condition is polled until it holds: the deadline only bounds a run that fails, so it is generous.
vi.setConfig({ testTimeout: 60_000 });
const until = (check: () => unknown) => vi.waitFor(check, { timeout: 30_000 });

const Reads = vi.hoisted(() => ({
    facts: vi.fn(),
    plan: vi.fn(),
    stop: vi.fn(),
    subscribe: vi.fn(),
}));
vi.mock("../review/review-client", async (importOriginal) => ({
    ...(await importOriginal<typeof import("../review/review-client")>()),
    reviewExplainFacts: Reads.facts,
    reviewMergePlan: Reads.plan,
    reviewState: async () => null,
    subscribeReviewState: Reads.subscribe,
}));
vi.mock("../review/review-explanation-wire", () => ({ wireExplanationSource: () => {} }));

import { globalStore } from "@/app/store/jotaiStore";
import { facts } from "../review/review-validate-kit";
import { ReviewsMerges } from "./reviews-merges";
import type { ReviewPr } from "./reviews-model";
import { ReviewsModel } from "./reviews-store";

const Dir = "/projects/atelier";

function pr(number: number, over: Partial<ReviewPr> = {}): ReviewPr {
    return {
        number,
        title: `Pull request ${number}`,
        url: `https://github.com/exemple/atelier/pull/${number}`,
        branch: `feature/${number}-work`,
        base: "develop",
        headoid: "a".repeat(40),
        createdat: "",
        updatedat: "",
        merge: "clean",
        ci: { state: "success", success: 1, failure: 0, pending: 0, checks: [] },
        report: { state: "present" },
        unpublished: 0,
        ticket: 414,
        tickettitle: "PDF logo",
        ...over,
    };
}

const model = ReviewsModel.getInstance();
const sheet = () => globalStore.get(model.explainSheetAtom);
const validate = () => globalStore.get(model.validateSheetAtom);

beforeEach(() => {
    model.closeExplanation();
    model.closeValidateSheet();
    Reads.facts.mockReset();
    Reads.facts.mockResolvedValue(facts());
    Reads.plan.mockReset();
    Reads.plan.mockResolvedValue(null);
    Reads.subscribe.mockReset();
    Reads.subscribe.mockReturnValue(() => {});
});

describe("a click on a row opens its window (AC-1)", () => {
    it("opens it in the panel the click was in, for that pull request, and reads GitHub's facts as it opens", async () => {
        model.openExplanation(Dir, pr(12), "exemple/atelier", "block-1");
        expect(sheet()).toMatchObject({ dir: Dir, repo: "exemple/atelier", number: 12, blockId: "block-1" });
        expect(globalStore.get(sheet().model.validateAtom)).toMatchObject({ open: true, loading: false });
        await until(() => expect(Reads.facts).toHaveBeenCalledTimes(1));
        expect(Reads.facts.mock.calls[0][0]).toMatchObject({
            dir: Dir,
            repo: "exemple/atelier",
            number: 12,
            ticket: 414,
        });
        model.closeExplanation();
    });

    it("takes the repository from the pull request's address when the list has none", () => {
        model.openExplanation(Dir, pr(12), undefined, "block-1");
        expect(sheet()?.repo).toBe("exemple/atelier");
        model.closeExplanation();
    });

    it("opens nothing without a folder, a pull request or a repository", () => {
        model.openExplanation("", pr(12), "exemple/atelier");
        model.openExplanation(Dir, null, "exemple/atelier");
        model.openExplanation(Dir, { ...pr(12), url: "" }, undefined);
        expect(sheet()).toBeNull();
    });

    it("knows the ticket and the agent of the row, for the place and the line under the title", () => {
        model.openExplanation(
            Dir,
            pr(12, { agents: [{ firstname: "Augustin" }] as ReviewPr["agents"] }),
            "exemple/atelier"
        );
        expect(sheet().model.host.panel).toMatchObject({
            agent: "Augustin",
            ticket: { number: 414, title: "PDF logo" },
        });
        model.closeExplanation();
    });

    it("keeps one window: a click on another row replaces it, and the first stops listening", () => {
        model.openExplanation(Dir, pr(12), "exemple/atelier");
        const first = sheet().model;
        model.openExplanation(Dir, pr(13), "exemple/atelier");
        expect(sheet().number).toBe(13);
        expect(globalStore.get(first.validateAtom).open).toBe(false);
        model.closeExplanation();
        expect(sheet()).toBeNull();
    });
});

describe("a pull request that is ready opens Validate (AC-4)", () => {
    it("opens the Validate window, which closes the explanation window, and hands it the place of the pull request", () => {
        model.openExplanation(Dir, pr(12), "exemple/atelier", "block-1");
        const explained = sheet().model;
        const family = {
            ticket: 414,
            title: "PDF logo",
            by: "prs" as const,
            total: 2,
            parts: [
                { key: "pr:11", kind: "pr" as const, number: 11, title: "First", state: "merged" as const },
                { key: "pr:12", kind: "pr" as const, number: 12, title: "Second", state: "ready" as const, mine: true },
            ],
        };
        model.openValidate(Dir, pr(12), "exemple/atelier", "block-1", family);
        expect(sheet()).toBeNull();
        expect(globalStore.get(explained.validateAtom).open).toBe(false);
        expect(validate()).toMatchObject({ blockId: "block-1" });
        expect(validate().model.host.panel.family).toEqual(family);
        model.closeValidateSheet();
    });

    it("offers no validation of a pull request MoltenTerm merged", () => {
        const merges = vi.spyOn(ReviewsMerges.getInstance(), "isMerged").mockReturnValue(true);
        model.openValidate(Dir, pr(12), "exemple/atelier", "block-1");
        expect(validate()).toBeNull();
        merges.mockRestore();
    });
});

describe("the review or a file takes over (AC-5)", () => {
    it("closes when its model is closed: a click on See the changes, on a file, or on Assisted review", () => {
        model.openExplanation(Dir, pr(12), "exemple/atelier");
        sheet().model.closeValidate();
        expect(sheet()).toBeNull();
    });

    it("wires See the changes, a file and Assisted review to the review of this pull request", () => {
        const review = vi.spyOn(model, "openPullRequestReview").mockResolvedValue(true as never);
        const assisted = vi.spyOn(model, "openAssistedReview").mockResolvedValue(true as never);
        model.openExplanation(Dir, pr(12), "exemple/atelier");
        const { host } = sheet().model;
        void host.openReview();
        expect(review).toHaveBeenCalledWith(Dir, expect.objectContaining({ number: 12 }), "exemple/atelier");
        void host.showFile("server/a.ts");
        expect(review).toHaveBeenLastCalledWith(
            Dir,
            expect.objectContaining({ number: 12 }),
            "exemple/atelier",
            "server/a.ts"
        );
        void host.assistedReview();
        expect(assisted).toHaveBeenCalledWith(Dir, expect.objectContaining({ number: 12 }), "exemple/atelier");
        model.closeExplanation();
        review.mockRestore();
        assisted.mockRestore();
    });
});

describe("it follows the pull request live (AC-8)", () => {
    it("closing it ends every listening it started", () => {
        model.openExplanation(Dir, pr(12), "exemple/atelier");
        const opened = sheet().model;
        model.closeExplanation();
        expect(globalStore.get(opened.validateAtom).open).toBe(false);
        expect(model.stopExplain).toBeNull();
    });

    it("asks GitHub again when the row's head moved, and not when it did not", async () => {
        model.openExplanation(Dir, pr(12), "exemple/atelier");
        await until(() => expect(Reads.facts).toHaveBeenCalledTimes(1));
        const { follow, model: opened } = sheet();
        follow({ ...opened.pr(), headoid: "a".repeat(40) });
        follow({ ...opened.pr(), headoid: "b".repeat(40) });
        await until(() => expect(Reads.facts).toHaveBeenCalledTimes(2));
        model.closeExplanation();
    });
});
