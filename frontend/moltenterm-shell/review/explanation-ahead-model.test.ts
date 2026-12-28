// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The explanations written ahead, from the window's side (FR-REV-039, #3140): which pull requests are told to wavesrv as
// ready to merge (the Integration panel's own rule, not a second one), in which language, and when they are told again.
// Wavesrv's half (the setting, the one text, the caps, the forks) is tested in pkg/molten/prexplain/ahead_test.go.

import { afterEach, describe, expect, it, vi } from "vitest";
import { EmptyAgentStates } from "../agent-state-model";
import type { ReviewCheck, ReviewPr, ReviewsAnswer } from "../reviews/reviews-model";
import { rebaseAskKey } from "../reviews/reviews-model";
import { CardContext, cardStates } from "../reviews/reviews-sections-model";
import {
    AheadInput,
    aheadItems,
    aheadKey,
    AheadProject,
    makeExplanationAhead,
    readyToMerge,
} from "./explanation-ahead-model";
import type { AheadAnswer, AheadRequest } from "./explanation-client";

const Dir = "/work/shop";
const Repo = "example/shop";
const Start = Date.parse("2026-12-28T10:00:00Z");

const Green: ReviewCheck[] = ["Build", "Frontend", "Lint"].map((name) => ({ name, state: "success" as const }));

function pr(number: number, over: Partial<ReviewPr> = {}): ReviewPr {
    return {
        number,
        title: `Pull request ${number}`,
        url: `https://github.com/${Repo}/pull/${number}`,
        branch: `feature/${number}-thing`,
        base: "develop",
        headoid: `${number}`.padStart(40, "a"),
        createdat: "2026-12-27T10:00:00Z",
        updatedat: `2026-12-28T10:0${number % 10}:00Z`,
        merge: "clean",
        ci: { state: "success", success: Green.length, failure: 0, pending: 0, checks: Green },
        report: { state: "present" },
        unpublished: 0,
        ...over,
    };
}

function answer(ready: ReviewPr[], drafts: ReviewPr[] = [], over: Partial<ReviewsAnswer> = {}): ReviewsAnswer {
    return { dir: Dir, state: "ok", repo: Repo, target: "develop", ready, drafts, githubat: Start, ...over };
}

const ctx = (): CardContext => ({ upcoming: null, states: EmptyAgentStates, now: Start, boardText: (s) => s });

function project(a: ReviewsAnswer, dir = Dir): AheadProject {
    return { dir, answer: a, ctx: ctx() };
}

const NothingReadied = {};
const NoAsks = {};

describe("the pull requests told as ready to merge", () => {
    it("are the ones the panel lists in its section Ready to merge: the same cards, the same turn", () => {
        const failing: ReviewCheck[] = [{ name: "Build", state: "failure" }];
        const running: ReviewCheck[] = [{ name: "Build", state: "pending" }];
        const prs = [
            pr(1),
            pr(2, { merge: "conflicts" }),
            pr(3, { ci: { state: "failure", success: 0, failure: 1, pending: 0, checks: failing } }),
            pr(4, { ci: { state: "pending", success: 0, failure: 0, pending: 1, checks: running } }),
            pr(5, { reviewdecision: "CHANGES_REQUESTED" }),
            pr(6, { threads: { read: false } }),
            pr(7, { threads: { read: true, unresolved: 2 } }),
            pr(8, { threads: { read: true, unresolved: 0 } }),
        ];
        const a = answer(prs);
        const cards = cardStates(prs, NoAsks, (n) => rebaseAskKey(Dir, n), ctx());
        const panel = prs.filter((p) => cards[p.number].turn === "ready").map((p) => p.number);
        expect(panel).toEqual([1, 8]);
        expect(readyToMerge(project(a), NothingReadied, NoAsks).map((p) => p.number)).toEqual(panel);
        expect(aheadItems([project(a)], NothingReadied, NoAsks).map((i) => i.number)).toEqual(panel);
    });

    it("leave out a draft, and take in one the developer just marked ready, as the panel's list does", () => {
        const draft = pr(9, { draft: true });
        const a = answer([pr(1)], [draft]);
        expect(aheadItems([project(a)], NothingReadied, NoAsks).map((i) => i.number)).toEqual([1]);
        const readied = { [rebaseAskKey(Dir, 9)]: Start + 1000 };
        expect(
            aheadItems([project(a)], readied, NoAsks)
                .map((i) => i.number)
                .sort()
        ).toEqual([1, 9]);
    });

    it("are none while GitHub could not be read, whatever the answer still lists", () => {
        for (const state of ["nogh", "loggedout", "norepo", "error", ""] as const) {
            expect(aheadItems([project(answer([pr(1)], [], { state }))], NothingReadied, NoAsks)).toEqual([]);
        }
        expect(aheadItems([project(null)], NothingReadied, NoAsks)).toEqual([]);
    });

    it("carry what Mission Control read of each, with lists and not null", () => {
        const a = answer([pr(1, { ticket: 41 }), pr(2)]);
        const items = aheadItems([project(a)], NothingReadied, NoAsks);
        expect(items).toEqual([
            {
                dir: Dir,
                repo: Repo,
                number: 1,
                headoid: pr(1).headoid,
                updatedat: pr(1).updatedat,
                tickets: [41],
            },
            {
                dir: Dir,
                repo: Repo,
                number: 2,
                headoid: pr(2).headoid,
                updatedat: pr(2).updatedat,
                tickets: [],
            },
        ]);
        expect(JSON.stringify(items)).not.toContain("null");
    });

    it("leave out one with no head, no number or no repository to name it", () => {
        expect(aheadItems([project(answer([pr(1, { headoid: "" })]))], NothingReadied, NoAsks)).toEqual([]);
        expect(aheadItems([project(answer([pr(0)]))], NothingReadied, NoAsks)).toEqual([]);
        expect(aheadItems([project(answer([pr(1)], [], { repo: "" }))], NothingReadied, NoAsks)).toEqual([]);
    });

    it("come from every followed project, each with its own folder", () => {
        const other = answer([pr(3)], [], { dir: "/work/blog", repo: "example/blog" });
        const items = aheadItems([project(answer([pr(1)])), project(other, "/work/blog")], NothingReadied, NoAsks);
        expect(items.map((i) => [i.dir, i.repo, i.number])).toEqual([
            [Dir, Repo, 1],
            ["/work/blog", "example/blog", 3],
        ]);
    });
});

describe("what makes an ask worth sending again", () => {
    const item = (number: number, over = {}) => ({
        dir: Dir,
        repo: Repo,
        number,
        headoid: `${number}`.padStart(40, "a"),
        updatedat: "2026-12-28T10:00:00Z",
        tickets: [] as number[],
        ...over,
    });

    it("is the language and the pull requests at their heads, in no order", () => {
        expect(aheadKey("en", [item(1), item(2)])).toBe(aheadKey("en", [item(2), item(1)]));
        expect(aheadKey("en", [item(1)])).not.toBe(aheadKey("fr", [item(1)]));
        expect(aheadKey("en", [item(1)])).not.toBe(aheadKey("en", [item(1, { headoid: "b".repeat(40) })]));
        expect(aheadKey("en", [item(1)])).not.toBe(aheadKey("en", [item(1), item(2)]));
    });

    it("is not moved by a comment on a pull request or an edit of its tickets", () => {
        expect(aheadKey("en", [item(1)])).toBe(
            aheadKey("en", [item(1, { updatedat: "2026-12-29T09:00:00Z", tickets: [41] })])
        );
    });
});

describe("telling wavesrv", () => {
    afterEach(() => vi.restoreAllMocks());

    function setup(first: AheadInput) {
        const state = { input: first, answers: [] as AheadAnswer[], sent: [] as AheadRequest[], open: 0, most: 0 };
        const release: (() => void)[] = [];
        let hold = false;
        const writer = makeExplanationAhead({
            read: () => state.input,
            send: async (request) => {
                state.sent.push(request);
                state.open++;
                state.most = Math.max(state.most, state.open);
                if (hold) {
                    await new Promise<void>((resolve) => release.push(resolve));
                }
                state.open--;
                return state.answers.length > 0 ? state.answers.shift() : { started: 0, waiting: 0 };
            },
        });
        return {
            state,
            writer,
            hold: () => {
                hold = true;
            },
            free: () => {
                hold = false;
                release.splice(0).forEach((resolve) => resolve());
            },
        };
    }

    const input = (prs: ReviewPr[], lang = "en"): AheadInput => ({
        lang,
        projects: [project(answer(prs))],
        readied: NothingReadied,
        asks: NoAsks,
    });

    it("tells the pull requests that are ready, in the language of the interface, as soon as they are", async () => {
        const { state, writer } = setup(input([pr(1), pr(2, { merge: "conflicts" })], "fr"));
        await writer.check(false);
        expect(state.sent).toHaveLength(1);
        expect(state.sent[0].lang).toBe("fr");
        expect(state.sent[0].items.map((i) => i.number)).toEqual([1]);
    });

    it("tells nothing while nothing is ready", async () => {
        const { state, writer } = setup(input([pr(1, { merge: "conflicts" })]));
        await writer.check(false);
        await writer.check(true);
        expect(state.sent).toEqual([]);
    });

    it("tells the same pull requests at the same heads once, whatever changes around them", async () => {
        const { state, writer } = setup(input([pr(1)]));
        await writer.check(false);
        state.input = input([pr(1, { updatedat: "2027-01-01T00:00:00Z", ticket: 41 })]);
        await writer.check(false);
        await writer.check(true);
        expect(state.sent).toHaveLength(1);
    });

    it("tells again for a new commit, a new pull request and a new language", async () => {
        const { state, writer } = setup(input([pr(1)]));
        await writer.check(false);
        state.input = input([pr(1, { headoid: "c".repeat(40) })]);
        await writer.check(false);
        state.input = input([pr(1, { headoid: "c".repeat(40) }), pr(2)]);
        await writer.check(false);
        state.input = input([pr(1, { headoid: "c".repeat(40) }), pr(2)], "fr");
        await writer.check(false);
        expect(state.sent.map((r) => [r.lang, r.items.map((i) => i.number)])).toEqual([
            ["en", [1]],
            ["en", [1]],
            ["en", [1, 2]],
            ["fr", [1, 2]],
        ]);
    });

    it("tells a pull request again when it was not ready for a while and is again", async () => {
        const { state, writer } = setup(input([pr(1)]));
        await writer.check(false);
        state.input = input([pr(1, { merge: "conflicts" })]);
        await writer.check(false);
        state.input = input([pr(1)]);
        await writer.check(false);
        expect(state.sent).toHaveLength(2);
    });

    it("tells again the pull requests left waiting on the next answer of the rail, and never otherwise", async () => {
        const { state, writer } = setup(input([pr(1), pr(2)]));
        state.answers.push({ started: 1, waiting: 1 }, { started: 0, waiting: 1 }, { started: 0, waiting: 0 });
        await writer.check(false);
        await writer.check(false);
        await writer.check(false);
        expect(state.sent).toHaveLength(1);
        await writer.check(true);
        expect(state.sent).toHaveLength(2);
        await writer.check(true);
        expect(state.sent).toHaveLength(3);
        await writer.check(true);
        await writer.check(true);
        expect(state.sent).toHaveLength(3);
    });

    // #3140 review finding 3: turned on again, nothing was written until something else changed, because wavesrv's answer
    // for a setting that is off, a project with no agent or a failure still within its wait said nothing was started and
    // the same ask was never repeated. They are waiting, and a run that was started may fail.
    it("tells again what wavesrv left for later, and what it started, until nothing is waiting", async () => {
        const { state, writer } = setup(input([pr(1)]));
        state.answers.push(
            { started: 0, waiting: 1 },
            { started: 0, waiting: 1 },
            { started: 1, waiting: 0 },
            { started: 0, waiting: 1 },
            { started: 0, waiting: 0 }
        );
        await writer.check(false);
        expect(state.sent).toHaveLength(1);
        await writer.check(true);
        await writer.check(true);
        await writer.check(true);
        await writer.check(true);
        expect(state.sent).toHaveLength(5);
        await writer.check(true);
        await writer.check(true);
        expect(state.sent).toHaveLength(5);
    });

    it("tells what it started again once, to learn whether the run failed, and then stops", async () => {
        const { state, writer } = setup(input([pr(1)]));
        state.answers.push({ started: 1, waiting: 0 }, { started: 0, waiting: 0 });
        await writer.check(false);
        await writer.check(false);
        expect(state.sent).toHaveLength(1);
        await writer.check(true);
        expect(state.sent).toHaveLength(2);
        await writer.check(true);
        await writer.check(true);
        expect(state.sent).toHaveLength(2);
    });

    it("tells again an ask wavesrv did not take on the next answer of the rail, and never in a loop of its own", async () => {
        const { state, writer } = setup(input([pr(1)]));
        state.answers.push(null, { started: 0, waiting: 0 });
        await writer.check(false);
        await writer.check(false);
        await writer.check(false);
        expect(state.sent).toHaveLength(1);
        await writer.check(true);
        expect(state.sent).toHaveLength(2);
        await writer.check(true);
        expect(state.sent).toHaveLength(2);
    });

    it("survives a send that threw, and tells again on the next answer of the rail only", async () => {
        vi.spyOn(console, "log").mockImplementation(() => {});
        const read = input([pr(1)]);
        let calls = 0;
        const writer = makeExplanationAhead({
            read: () => read,
            send: async () => {
                calls++;
                throw new Error("the route is gone");
            },
        });
        await writer.check(false);
        await writer.check(false);
        expect(calls).toBe(1);
        await writer.check(true);
        expect(calls).toBe(2);
    });

    it("never has two asks in flight: what changes meanwhile is told once the first is answered, as one ask", async () => {
        const { state, writer, hold, free } = setup(input([pr(1)]));
        hold();
        const first = writer.check(false);
        state.input = input([pr(1), pr(2)]);
        const second = writer.check(false);
        state.input = input([pr(1), pr(2), pr(3)]);
        const third = writer.check(false);
        free();
        await Promise.all([first, second, third]);
        expect(state.most).toBe(1);
        expect(state.sent.map((r) => r.items.map((i) => i.number))).toEqual([[1], [1, 2, 3]]);
    });
});
