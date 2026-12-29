// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The explanations written ahead, wired to what MoltenTerm holds (FR-REV-039, #3140): the pull requests of the followed
// projects that the panel lists as ready to merge are told to wavesrv with no window open on them, in the language the
// interface shows, and nothing here reads GitHub or starts a timer.

import { globalStore } from "@/app/store/jotaiStore";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
    listener: null as (sources: any[]) => void,
    unsubscribed: 0,
    asked: [] as any[],
    answers: [] as any[],
}));

vi.mock("@/app/store/global", async (importOriginal) => {
    const actual = await importOriginal<typeof import("@/app/store/global")>();
    return { ...actual, atoms: {} };
});
vi.mock("@/app/store/wps", () => ({ waveEventSubscribeSingle: () => () => {}, onEventsResubscribed: () => {} }));
vi.mock("@/app/store/wshrpcutil", () => ({ TabRpcClient: { wshRpcCall: async () => [] } }));
vi.mock("../workspace-sources", () => ({
    subscribeWorkspaceSources: (listener: (sources: any[]) => void) => {
        h.listener = listener;
        return () => {
            h.unsubscribed++;
        };
    },
}));
vi.mock("./explanation-client", () => ({
    askExplanationAhead: async (request: unknown) => {
        h.asked.push(request);
        return h.answers.length > 0 ? h.answers.shift() : { started: 0, waiting: 0 };
    },
}));

import { AgentStates } from "../agent-state-store";
import { I18nModel } from "../i18n/i18n";
import { ReviewsAnswers } from "../reviews/reviews-client";
import type { ReviewPr, ReviewsAnswer } from "../reviews/reviews-model";
import { ReviewsModel } from "../reviews/reviews-store";
import { startExplanationAhead } from "./explanation-ahead";

const Dir = "/src/forge";
const Elsewhere = "/src/novel";
const Head = (n: number) => `${n}`.padStart(40, "a");

function pr(number: number, over: Partial<ReviewPr> = {}): ReviewPr {
    return {
        number,
        title: `Pull request ${number}`,
        url: `https://github.com/example/forge/pull/${number}`,
        branch: `feature/${number}-thing`,
        base: "develop",
        headoid: Head(number),
        createdat: "2026-12-27T10:00:00Z",
        updatedat: "2026-12-28T10:00:00Z",
        merge: "clean",
        ci: { state: "success", success: 1, failure: 0, pending: 0, checks: [{ name: "Build", state: "success" }] },
        report: { state: "present" },
        unpublished: 0,
        ...over,
    };
}

function answer(dir: string, ready: ReviewPr[], over: Partial<ReviewsAnswer> = {}): ReviewsAnswer {
    return { dir, state: "ok", repo: `example/${dir.split("/").pop()}`, target: "develop", ready, drafts: [], ...over };
}

const workspace = (oid: string, dir: string) => ({ oid, meta: { "molten:project": dir } });
const follow = (...dirs: string[]) =>
    h.listener(dirs.map((dir, i) => ({ workspace: workspace(`w${i}`, dir), windowId: "win" })));
const store = (a: ReviewsAnswer) => ReviewsAnswers.getInstance().store(a);

// The checks run in microtasks and nothing waits on a timer, so a few turns of the queue settle them.
async function settle() {
    for (let i = 0; i < 6; i++) {
        await Promise.resolve();
    }
}

let stop: () => void = null;

beforeEach(() => {
    h.asked.length = 0;
    h.answers.length = 0;
    h.unsubscribed = 0;
    h.listener = null;
    I18nModel.getInstance().setLanguageSetting("en");
    globalStore.set(ReviewsAnswers.getInstance().answersAtom, {});
    globalStore.set(ReviewsModel.getInstance().readiedAtom, {});
    globalStore.set(ReviewsModel.getInstance().rebaseAsksAtom, {});
    AgentStates.getInstance();
});

afterEach(() => {
    stop?.();
    stop = null;
    I18nModel.getInstance().setLanguageSetting("en");
});

describe("the explanations written ahead, wired", () => {
    it("tells the pull requests ready to merge of a followed project, with no panel open", async () => {
        stop = startExplanationAhead();
        store(answer(Dir, [pr(1), pr(2, { merge: "conflicts" })]));
        follow(Dir);
        await settle();
        expect(h.asked).toEqual([
            {
                lang: "en",
                items: [
                    {
                        dir: Dir,
                        repo: "example/forge",
                        number: 1,
                        headoid: Head(1),
                        updatedat: "2026-12-28T10:00:00Z",
                        tickets: [],
                    },
                ],
            },
        ]);
    });

    it("tells nothing for a project nobody follows, and nothing while no pull request is ready", async () => {
        stop = startExplanationAhead();
        follow(Dir);
        store(answer(Elsewhere, [pr(1)]));
        store(answer(Dir, [pr(2, { merge: "conflicts" })]));
        await settle();
        expect(h.asked).toEqual([]);
    });

    it("follows the projects the rail follows: a project followed later is told when it is", async () => {
        stop = startExplanationAhead();
        store(answer(Dir, [pr(1)]));
        store(answer(Elsewhere, [pr(5)]));
        follow(Dir);
        await settle();
        expect(h.asked).toHaveLength(1);
        follow(Dir, Elsewhere);
        await settle();
        expect(h.asked).toHaveLength(2);
        expect(h.asked[1].items.map((i: any) => [i.dir, i.number])).toEqual([
            [Dir, 1],
            [Elsewhere, 5],
        ]);
    });

    it("tells again in the language the interface shows when it changes, the system's included", async () => {
        stop = startExplanationAhead();
        store(answer(Dir, [pr(1)]));
        follow(Dir);
        await settle();
        I18nModel.getInstance().setLanguageSetting("fr");
        await settle();
        expect(h.asked.map((a) => a.lang)).toEqual(["en", "fr"]);
        I18nModel.getInstance().setLanguageSetting("");
        await settle();
        expect(h.asked.at(-1).lang).toBe(I18nModel.getInstance().getLocale());
    });

    it("tells again for a new commit, and not for a new answer that says the same", async () => {
        stop = startExplanationAhead();
        store(answer(Dir, [pr(1)]));
        follow(Dir);
        await settle();
        store(answer(Dir, [pr(1)]));
        await settle();
        expect(h.asked).toHaveLength(1);
        store(answer(Dir, [pr(1, { headoid: Head(9) })]));
        await settle();
        expect(h.asked).toHaveLength(2);
        expect(h.asked[1].items[0].headoid).toBe(Head(9));
    });

    it("tells again what wavesrv left waiting on each new answer of the rail, and on no other change", async () => {
        h.answers.push({ started: 0, waiting: 1 }, { started: 0, waiting: 0 });
        stop = startExplanationAhead();
        store(answer(Dir, [pr(1)]));
        follow(Dir);
        await settle();
        expect(h.asked).toHaveLength(1);
        I18nModel.getInstance().setLanguageSetting("en");
        globalStore.set(ReviewsModel.getInstance().readiedAtom, {});
        follow(Dir);
        await settle();
        expect(h.asked).toHaveLength(1);
        store(answer(Dir, [pr(1)]));
        await settle();
        expect(h.asked).toHaveLength(2);
        store(answer(Dir, [pr(1)]));
        await settle();
        expect(h.asked).toHaveLength(2);
    });

    it("makes one ask of several changes in one turn", async () => {
        stop = startExplanationAhead();
        follow(Dir);
        store(answer(Dir, [pr(1)]));
        store(answer(Dir, [pr(1), pr(2)]));
        store(answer(Dir, [pr(1), pr(2), pr(3)]));
        await settle();
        expect(h.asked).toHaveLength(1);
        expect(h.asked[0].items.map((i: any) => i.number)).toEqual([1, 2, 3]);
    });

    it("stops with what it follows: nothing is told after, and the workspaces are no longer followed", async () => {
        stop = startExplanationAhead();
        follow(Dir);
        stop();
        stop = null;
        store(answer(Dir, [pr(1)]));
        await settle();
        expect(h.asked).toEqual([]);
        expect(h.unsubscribed).toBe(1);
    });
});
