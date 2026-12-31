// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// #2946: a PR GitHub cannot merge by rebase (a merge commit in its branch) stopped with "GitHub refused the merge" and
// only Try again, which failed the same way. Its row now says why and offers the two ways out.

import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it } from "vitest";
import { I18nModel } from "../i18n/i18n";
import { BatchStopLine } from "./reviews-batch";
import { BatchItem, batchRetryRequest, batchRowMark, BatchRun, batchStopHelp } from "./reviews-batch-model";

const Refused = "gh pr merge 2940 --rebase --match-head-commit abc: GraphQL: This branch can't be rebased (mergePullRequest)";

function item(extra: Partial<BatchItem> = {}): BatchItem {
    return {
        number: 2940,
        headref: "fix/2940-x",
        headoid: "a".repeat(40),
        valid: "a".repeat(40),
        title: "PR 2940",
        method: "rebase",
        source: "batch",
        state: "stopped",
        ...extra,
    };
}

function run(items: BatchItem[]): BatchRun {
    return { id: "r1", dir: "/p", repo: "a/b", base: "develop", state: "done", current: -1, items, ciruns: 0, startedat: 1 };
}

describe("a PR GitHub cannot merge by rebase (#2946)", () => {
    beforeEach(() => {
        I18nModel.getInstance().setLanguageSetting("en");
    });

    it("says why in plain words and offers Rebase with the agent and Merge with another method", () => {
        const help = batchStopHelp(item({ reason: "cannotrebase", mergecommit: true, detail: Refused }), "develop");
        expect(help.sentence).toBe(
            "This branch contains a merge commit, so GitHub cannot merge it by rebase: nothing was merged. Have the agent rebase it into a straight line, or merge it with another method."
        );
        expect(help.action).toBe("linear");
        expect(help.also).toBe("method");
        expect(help.detail).toBe(Refused);
        expect(help.action).not.toBe("retry");
    });

    // GitHub's message does not say why it cannot rebase: the sentence is true with a merge commit and without (#3188).
    it("maps an older bare refusal with the same message to the same actions, without guessing the cause", () => {
        const help = batchStopHelp(item({ reason: "mergefailed", detail: Refused, code: "mergeerror" }), "develop");
        expect(help.sentence).toBe(
            "GitHub cannot replay its commits on develop, so it cannot merge it by rebase: nothing was merged."
        );
        expect([help.action, help.also]).toEqual(["linear", "method"]);
        expect(help.detail).toBe(`${Refused} mergeerror`);
    });

    it("never shows a bare refusal when GitHub said why", () => {
        const cases: [string, string, string][] = [
            ["Base branch was modified. Review and try the merge again.", "retry", "develop moved while the merge was sent"],
            ["Pull request is not mergeable", "rebase", "no longer merges cleanly into develop"],
            ["At least 1 approving review is required by reviewers with write access.", "github", "approving review"],
            ["Required status check \"build\" is expected.", "ci", "checks that have not passed"],
        ];
        for (const [detail, action, words] of cases) {
            const help = batchStopHelp(item({ reason: "mergefailed", detail }), "develop");
            expect(help.action, detail).toBe(action);
            expect(help.sentence, detail).toContain(words);
            expect(help.sentence, detail).not.toBe("GitHub refused the merge: nothing was merged.");
        }
    });

    it("draws both ways out on the row, the raw message behind Details", () => {
        const mark = batchRowMark(run([item({ reason: "cannotrebase", detail: Refused })]), 2940);
        const html = renderToStaticMarkup(
            <BatchStopLine mark={mark} number={2940} base="develop" busy={false} onAction={() => {}} onOpenLink={() => {}} />
        );
        expect(html).toContain('data-action="linear"');
        expect(html).toContain(">Rebase with the agent<");
        expect(html).toContain('data-action="method"');
        expect(html).toContain(">Merge with another method<");
        expect(html).not.toContain(">Try again<");
        expect(html).toContain(">Details<");
        expect(html).not.toContain("mergePullRequest");
    });

    it("puts the PR back in the queue to be made a straight line first", () => {
        const stopped = item({ reason: "cannotrebase", on: [2939] });
        const req = batchRetryRequest(run([stopped]), stopped, "ws", [2940], true);
        expect(req.prs[0]).toMatchObject({ number: 2940, headoid: "a".repeat(40), method: "rebase", linear: true, on: [2939] });
        expect(batchRetryRequest(run([stopped]), stopped, "ws").prs[0].linear).toBeUndefined();
    });

    it("never offers the agent's rebase for a fork, where it cannot push (review L2)", () => {
        const help = batchStopHelp(item({ reason: "cannotrebase", fork: true, names: ["merge", "squash"] }), "develop");
        expect([help.action, help.also]).toEqual(["method", undefined]);
        expect(help.sentence).toContain("lives in a fork, where the agent cannot push");
    });

    it("offers no other method when the repository allows only rebase (review L3)", () => {
        const help = batchStopHelp(item({ reason: "cannotrebase", names: ["rebase"] }), "develop");
        expect([help.action, help.also]).toEqual(["linear", undefined]);
        expect(help.sentence).toContain("the only method this repository allows");
        const mark = batchRowMark(run([item({ reason: "cannotrebase", names: ["rebase"] })]), 2940);
        const html = renderToStaticMarkup(
            <BatchStopLine mark={mark} number={2940} base="develop" busy={false} onAction={() => {}} onOpenLink={() => {}} />
        );
        expect(html).not.toContain(">Merge with another method<");
        const both = batchStopHelp(item({ reason: "cannotrebase", fork: true, names: ["rebase"] }), "develop");
        expect([both.action, both.also]).toEqual(["github", undefined]);
    });

    it("asks for a review when the agent's straight line differs from the branch (review M1)", () => {
        const tree = batchStopHelp(item({ reason: "linearchanged", names: ["tree"] }), "develop");
        expect(tree.sentence).toContain("does not hold exactly what the branch held");
        expect(tree.action).toBe("revalidate");
        const merges = batchStopHelp(item({ reason: "linearchanged", names: ["merges"] }), "develop");
        expect(merges.sentence).toContain("still holds a merge commit");
        expect(batchStopHelp(item({ reason: "fork" }), "develop").action).toBe("github");
        expect(batchStopHelp(item({ reason: "unsafebranch" }), "develop").sentence).toContain("the agent was not asked");
    });

    it("puts the original head and the command that restores the branch behind Details (re-review 1)", () => {
        const old = "a".repeat(40);
        const pushed = "c".repeat(40);
        const help = batchStopHelp(item({ reason: "linearchanged", names: ["tree"], head: old, detail: pushed }), "develop");
        expect(help.detail).toBe(
            `The branch's head before the agent's push: ${old}. To put it back: git push --force-with-lease=refs/heads/fix/2940-x:${pushed} origin ${old}:refs/heads/fix/2940-x`
        );
        I18nModel.getInstance().setLanguageSetting("fr");
        expect(
            batchStopHelp(item({ reason: "linearchanged", names: ["tree"], head: old, detail: pushed }), "develop").detail
        ).toContain("Pour le remettre : git push --force-with-lease=");
        I18nModel.getInstance().setLanguageSetting("en");
        expect(batchStopHelp(item({ reason: "linearchanged", names: ["tree"] }), "develop").detail).toBe("");
    });

    it("asks for a new validation when GitHub names another branch (re-review 3)", () => {
        const help = batchStopHelp(item({ reason: "branchmismatch", names: ["fix/2940-renamed"] }), "develop");
        expect(help.action).toBe("revalidate");
        expect(help.sentence).toContain("(fix/2940-renamed)");
    });

    it("says a stacked PR waits for the PR it is built on", () => {
        const help = batchStopHelp(item({ reason: "stacked", names: ["2939"] }), "develop");
        expect(help.sentence).toBe("It is built on #2939, which was not merged: it cannot be merged before it.");
        expect(help.action).toBe("retry");
    });
});
