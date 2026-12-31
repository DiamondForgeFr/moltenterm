// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// #3188: a pull request that would merge by rebase and that GitHub cannot rebase showed as ready, although its merge is
// clean. wavesrv gives it the merge state "cannotrebase": every surface that has an idea of "ready" treats it as a
// conflict, and says its own reason.

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { AgentStatesData } from "../agent-state-model";
import { buildToHandle } from "../boss/boss-to-handle-model";
import { I18nModel } from "../i18n/i18n";
import { wordPhrase } from "../i18n/phrase";
import { askReviewFinish, askReviewRebase } from "../review/review-client";
import { batchWorkItem } from "./reviews-batch-agent";
import { BatchItem, batchReasonText, BatchRun } from "./reviews-batch-model";
import { cardState } from "./reviews-card-model";
import type { Forecast } from "./reviews-forecast-model";
import {
    investigateBlockers,
    mergeableNow,
    mergeLabel,
    rebaseReason,
    refusedRebasePr,
    ReviewPr,
    ReviewsAnswer,
    validateBlocked,
} from "./reviews-model";
import { mergeOrderReason, orderTier, suggestedMergeOrder } from "./reviews-order-model";
import { mergeQueue, queueLegend } from "./reviews-queue-model";
import { ReviewsModel } from "./reviews-store";
import { prLeft, prTaskState } from "./reviews-task-model";

vi.mock("../review/review-client", async (importOriginal) => ({
    ...(await importOriginal<typeof import("../review/review-client")>()),
    askReviewRebase: vi.fn(),
    askReviewFinish: vi.fn(),
}));

const Reason = "Rebase needed: GitHub cannot replay its commits on develop";
const Base = "b".repeat(40);
const head = (n: number) => `h${n}`.padEnd(40, "0");

function pr(number: number, extra: Partial<ReviewPr> = {}): ReviewPr {
    return {
        number,
        title: `PR ${number}`,
        url: `https://github.com/acme/shop/pull/${number}`,
        branch: `feature/${number}-x`,
        base: "develop",
        headoid: head(number),
        baseoid: Base,
        createdat: "2026-12-20T10:00:00Z",
        updatedat: "2026-12-24T10:00:00Z",
        merge: "clean",
        ci: { state: "success", success: 1, failure: 0, pending: 0, checks: [{ name: "ci", state: "success" }] },
        report: { state: "present" },
        unpublished: 0,
        ...extra,
    };
}

const refused = (number: number, extra: Partial<ReviewPr> = {}) => pr(number, { merge: "cannotrebase", ...extra });

describe("a pull request GitHub cannot rebase (#3188)", () => {
    let locale: string;
    beforeAll(() => {
        locale = I18nModel.getInstance().getLocale();
        I18nModel.getInstance().setLanguageSetting("en");
    });
    afterAll(() => I18nModel.getInstance().setLanguageSetting(locale));

    it("asks for an action on its card, with its reason, and hands the rebase over", () => {
        const state = cardState({ pr: refused(1), agents: [] });
        expect(state.kind).toBe("conflicts");
        expect([state.turn, state.tone, state.molten]).toEqual(["yours", "broken", true]);
        expect(wordPhrase(state.sentence)).toBe(Reason);
        expect(state.primary.id).toBe("rebase");
        const conflict = cardState({ pr: pr(1, { merge: "conflicts" }), agents: [] });
        expect(wordPhrase(conflict.sentence)).toBe("Conflicts with develop");
        expect([state.kind, state.tone, state.primary.id]).toEqual([conflict.kind, conflict.tone, conflict.primary.id]);
    });

    it("still leads to the Validate sheet, which offers the other methods (#2946)", () => {
        expect(validateBlocked(refused(1))).toBe("");
        const validate = cardState({ pr: refused(1), agents: [] }).menu.find((a) => a.id === "validate");
        expect(validate).toBeTruthy();
        expect(validate.disabled).toBeFalsy();
    });

    it("is being checked while GitHub computes, and ready once it accepts the rebase", () => {
        const checking = cardState({ pr: pr(1, { merge: "unknown" }), agents: [] });
        expect(["ready", "conflicts"]).not.toContain(checking.kind);
        expect(cardState({ pr: pr(1), agents: [] }).kind).toBe("ready");
    });

    it("is never counted as mergeable", () => {
        expect(mergeableNow(refused(1))).toBe(false);
        expect(mergeableNow(pr(1))).toBe(true);
        expect(mergeLabel("cannotrebase", "develop").label).toBe("rebase needed");
        expect(mergeLabel("cannotrebase", "develop").title).toBe(`${Reason}.`);
        expect(rebaseReason(pr(1, { merge: "behind" }))).toBe("");
    });

    it("stays out of the merge queue, which says why without calling it a conflict", () => {
        const ready = [pr(1), pr(2), refused(3), pr(4, { merge: "conflicts" })];
        const forecast: Forecast = {
            dir: "/p",
            key: "k",
            state: "ready",
            baseoid: Base,
            method: "rebase",
            uptodate: "notrequired",
            rows: ready.map((p) => ({ number: p.number, headoid: p.headoid, state: "simulated", impacts: [] })),
        };
        for (const read of [forecast, null]) {
            const queue = mergeQueue(read, ready, ready);
            expect(queue.outside).toEqual([3, 4]);
            expect(queue.steps.map((s) => s.number)).toEqual([1, 2]);
            const legend = wordPhrase(queueLegend(queue, "develop"));
            expect(legend).toContain("#3 out of the queue: GitHub cannot replay its commits on develop");
            expect(legend).toContain("#4 out of the queue: already conflicts with develop");
        }
        expect(orderTier(refused(3))).toBe(orderTier(pr(3, { merge: "conflicts" })));
        const order = suggestedMergeOrder(forecast, ready, ready);
        const step = [...order.steps, ...order.outside].find((s) => s.number === 3);
        expect(step.group).toBe("conflictsbase");
        expect(mergeOrderReason(step, "develop", refused(3))).toContain("GitHub cannot replay its commits on develop");
    });

    it("keeps a rebase asked of an agent open until GitHub accepts it", () => {
        const task = { kind: "rebase" as const, name: "Nathan", blockId: "b1", head: head(1), at: 1 };
        const idle = {
            kind: "panel" as const,
            blockId: "b1",
            name: "Nathan",
            state: "idle" as const,
            since: 1,
            stateSince: 60_000_000,
        };
        expect(prLeft(refused(1))).toMatchObject({ conflicts: false, cannotRebase: true });
        expect(prTaskState(task, refused(1), idle, 60_000_000)).toBe("stuck");
        expect(prTaskState(task, pr(1), idle, 60_000_000)).toBe("done");
    });

    it("waits for the developer in the list to handle, with its reason", () => {
        const list = buildToHandle({
            states: { states: {} } as AgentStatesData,
            notifications: [],
            answers: { "/p": { dir: "/p", state: "ok", ready: [refused(1), refused(2)], drafts: [] } as ReviewsAnswer },
            readied: {},
            sessions: [],
            parked: {},
        });
        const item = list.items[0].card.members[0];
        expect(item.pr.state).toBe("waiting");
        expect(item.pr.reason).toEqual({ key: "reviews.merge.why.cannotrebase", vars: { base: "develop" } });
    });

    it("is the queue agent's next work while the queue checks it", () => {
        const run = {
            id: "r1",
            dir: "/p",
            repo: "acme/shop",
            base: "develop",
            state: "running",
            current: 0,
            items: [{ number: 1, state: "checking" }],
            ciruns: 0,
            startedat: 1,
        } as unknown as BatchRun;
        expect(batchWorkItem(run, refused(1))?.number).toBe(1);
        expect(batchWorkItem(run, pr(1))).toBeNull();
    });

    it("says in the queue's stop which of the two causes it is", () => {
        const stop = (extra: Partial<BatchItem>) =>
            batchReasonText({ number: 1, state: "stopped", reason: "cannotrebase", ...extra } as BatchItem, "develop");
        expect(stop({ mergecommit: true })).toMatch(/^This branch contains a merge commit/);
        for (const extra of [{}, { fork: true }, { names: ["rebase"] }]) {
            expect(stop(extra)).toMatch(/^GitHub cannot replay its commits on develop/);
            expect(stop(extra)).not.toContain("merge commit");
        }
        expect(stop({ names: ["rebase"] })).not.toContain("another method");
        expect(stop({ fork: true })).toContain("ask its author");
    });

    describe("what the agent is asked", () => {
        beforeEach(() => {
            vi.mocked(askReviewRebase).mockReset().mockResolvedValue({ status: "sent", firstname: "Nathan" });
            vi.mocked(askReviewFinish).mockReset().mockResolvedValue({ status: "sent", firstname: "Nathan" });
        });

        it("carries the reason of the card with the rebase, and nothing for a conflict", async () => {
            const model = ReviewsModel.getInstance();
            await model.askRebase("/p", refused(1), "acme/shop");
            await model.askRebase("/p", pr(2, { merge: "conflicts" }), "acme/shop");
            const asked = vi.mocked(askReviewRebase).mock.calls.map(([req]) => req.cannotrebase);
            expect(asked).toEqual([true, undefined]);
        });

        it("carries the reason the Validate sheet read, when the list does not say it yet", async () => {
            const gesture = ReviewsModel.getInstance().rebaseGestureOf("/p", pr(3), "acme/shop");
            await gesture.ask(true);
            await gesture.ask(false);
            const asked = vi.mocked(askReviewRebase).mock.calls.map(([req]) => req.cannotrebase);
            expect(asked).toEqual([true, undefined]);
            const conflict = pr(4, { merge: "conflicts" });
            expect(refusedRebasePr(conflict, true)).toBe(conflict);
        });

        it("goes with Check and finish and with Analyze and resolve too", async () => {
            await ReviewsModel.getInstance().askFinish("/p", refused(5), "acme/shop");
            expect(vi.mocked(askReviewFinish).mock.calls[0][0]).toMatchObject({ cannotrebase: true });
            expect(investigateBlockers(refused(1)).merge).toBe("cannotrebase");
            expect(investigateBlockers(pr(1)).merge).toBeUndefined();
        });
    });
});
