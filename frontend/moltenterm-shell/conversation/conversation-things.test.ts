// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What a conversation knows of its project (FR-CONV-009, #3172), from what the Integration panel read. Invented data.

import { describe, expect, it } from "vitest";
import type { ReviewPr, ReviewsAnswer } from "../reviews/reviews-model";
import type { UpcomingAnswer } from "../reviews/reviews-upcoming-model";
import { projectThings, sameProject, speaksOfProject, worktreesOf } from "./conversation-things";

const Dir = "/work/shop";
const Shop = "https://github.com/acme/shop";

const pr = (number: number, extra: Partial<ReviewPr> = {}): ReviewPr => ({
    number,
    title: `PR ${number}`,
    url: `${Shop}/pull/${number}`,
    branch: `feature/${number}`,
    base: "main",
    createdat: "",
    updatedat: "",
    merge: "clean",
    ci: { state: "success", success: 4, failure: 0, pending: 0, checks: [] },
    report: { state: "" } as unknown as ReviewPr["report"],
    unpublished: 0,
    ...extra,
});

const answer = (extra: Partial<ReviewsAnswer> = {}): ReviewsAnswer => ({
    dir: Dir,
    state: "ok",
    url: Shop,
    ready: [],
    drafts: [],
    ...extra,
});

const upcoming = (extra: Partial<UpcomingAnswer>): UpcomingAnswer => ({
    dir: Dir,
    branches: [],
    agents: [],
    at: 0,
    ...extra,
});

describe("the things of the project", () => {
    it("are the pull requests with the state the panel gives them", () => {
        const { things } = projectThings({
            reviews: answer({
                ready: [pr(1), pr(2, { merge: "blocked" })],
                drafts: [pr(3, { draft: true })],
                merged: [
                    {
                        number: 4,
                        title: "Four",
                        url: `${Shop}/pull/4`,
                        branch: "",
                        base: "main",
                        mergedat: "2026-01-02T00:00:00Z",
                    },
                ],
            }),
            upcoming: upcoming({ leftovers: [{ branch: "x", pr: 5, state: "closed" }] }),
        });
        expect([...things.values()].map((t) => [t.number, t.state, !!t.listed])).toEqual([
            [5, "closed", false],
            [4, "merged", false],
            [3, "draft", true],
            [1, "ready", true],
            [2, "open", true],
        ]);
        expect(things.get(1).checks).toBe(4);
    });

    it("follow a merge made here before GitHub is read again", () => {
        const { things } = projectThings({
            reviews: answer({ ready: [pr(1)] }),
            merges: { [`${Dir}#1`]: { number: 1, at: Date.now(), title: "One" } },
        });
        expect(things.get(1)).toMatchObject({ state: "merged" });
        expect(things.get(1).listed).toBeUndefined();
    });

    it("are the tickets the panel names, with a state only when it was read", () => {
        const { things } = projectThings({
            reviews: answer({
                ready: [
                    pr(1, { ticket: 10, tickettitle: "Ten", ticketurl: `${Shop}/issues/10` }),
                    pr(2, { ticket: 11 }),
                    pr(3, { ticket: 12, ticketurl: "https://github.com/acme/other/issues/12" }),
                ],
                ticketparts: [
                    {
                        number: 20,
                        title: "Twenty",
                        url: `${Shop}/issues/20`,
                        state: "open",
                        parts: [{ number: 21, title: "Part", url: `${Shop}/issues/21`, state: "closed" }],
                    },
                ],
            }),
        });
        expect(things.get(10)).toEqual({ kind: "ticket", number: 10, title: "Ten", url: `${Shop}/issues/10` });
        expect(things.has(11)).toBe(false);
        expect(things.has(12)).toBe(false);
        expect(things.get(20).state).toBe("open");
        expect(things.get(21).state).toBe("closed");
    });

    it("are none without a repository address", () => {
        expect(projectThings({ reviews: undefined })).toBeNull();
        expect(projectThings({ reviews: answer({ url: "" }) })).toBeNull();
        expect(projectThings({ reviews: answer({ url: "javascript:x" }) })).toBeNull();
    });

    it("are the same when no fact changed", () => {
        const read = () => projectThings({ reviews: answer({ ready: [pr(1)] }) });
        expect(sameProject(read(), read())).toBe(true);
        expect(sameProject(read(), projectThings({ reviews: answer({ ready: [pr(1, { merge: "blocked" })] }) }))).toBe(
            false
        );
        expect(sameProject(null, null)).toBe(true);
        expect(sameProject(null, read())).toBe(false);
    });
});

describe("whose numbers a terminal speaks of", () => {
    const project = { dir: "/work", repo: Dir };
    const speaks = (cwd: string, connection = "", worktrees: string[] = []) =>
        speaksOfProject({ cwd, connection }, project, worktrees);

    it("is the project's in its folder and its worktrees, and when the folder is not known", () => {
        for (const cwd of [Dir, `${Dir}/src`, "/work", ""]) {
            expect(speaks(cwd), cwd).toBe(true);
        }
        const trees = worktreesOf(
            upcoming({ branches: [{ branch: "x", ticket: 1, ahead: 1, worktree: "/tmp/tree" }] })
        );
        expect(speaks("/tmp/tree/src", "", trees)).toBe(true);
    });

    it("is not in another folder, on another computer, or without a project", () => {
        expect(speaks("/work/other")).toBe(false);
        expect(speaks("/tmp/tree")).toBe(false);
        expect(speaks(Dir, "me@server")).toBe(false);
        expect(speaksOfProject({ cwd: "", connection: "" }, { dir: "", repo: "" }, [])).toBe(false);
    });
});
