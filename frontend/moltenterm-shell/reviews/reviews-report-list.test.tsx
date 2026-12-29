// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The Integration list and the merge report's message (#3122): one message where the line after a merge was, in the
// block of the merge order; a merge queue that ended has no banner and no "In progress" section of its own any more,
// only the message; and the merged steps stay struck through while the read that showed them is the list's. The list is
// drawn from the stores its events fill, as every panel of the project gets it.

import { globalStore } from "@/app/store/jotaiStore";
import { Provider } from "jotai";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// The window's global atoms are made when the app starts: here each one is an empty atom of its own, the settings an
// empty object, so the list reads its defaults.
vi.mock("@/app/store/global", async (importOriginal) => {
    const actual = await importOriginal<typeof import("@/app/store/global")>();
    const { atom } = await import("jotai");
    const made = new Map<string, unknown>([["settingsAtom", atom({})]]);
    const atoms = new Proxy(
        {},
        {
            get: (_target, key: string) => {
                if (!made.has(key)) {
                    made.set(key, atom(null));
                }
                return made.get(key);
            },
        }
    );
    const keyed = new Map<string, unknown>();
    const emptyAtomOf = (key: string) => {
        if (!keyed.has(key)) {
            keyed.set(key, atom(undefined));
        }
        return keyed.get(key);
    };
    return {
        ...actual,
        atoms,
        getSettingsKeyAtom: emptyAtomOf,
        getBlockMetaKeyAtom: (blockId: string, key: string) => emptyAtomOf(`${blockId}:${key}`),
    };
});

import { I18nModel } from "../i18n/i18n";
import { BatchRuns } from "./reviews-batch-client";
import type { BatchItem, BatchRun } from "./reviews-batch-model";
import { ForecastAnswers } from "./reviews-forecast-client";
import type { Forecast } from "./reviews-forecast-model";
import type { MergeReport } from "./reviews-merge-report";
import type { ReviewPr, ReviewsAnswer } from "./reviews-model";
import { OwnersFilter } from "./reviews-owners-filter";
import { MergeReports } from "./reviews-report-store";
import { ReviewsList } from "./reviews-view";

const Dir = "/shop";
const Base = "b".repeat(40);
const head = (n: number) => `h${n}`.padEnd(40, "0");

function pr(number: number): ReviewPr {
    return {
        number,
        title: `Synthetic change ${number}`,
        url: `https://github.com/acme/shop/pull/${number}`,
        branch: `feature/${number}-x`,
        base: "develop",
        headoid: head(number),
        baseoid: Base,
        createdat: "2026-10-20T10:00:00Z",
        updatedat: "2026-10-24T10:00:00Z",
        merge: "clean",
        ci: { state: "success", success: 4, failure: 0, pending: 0, checks: [] },
        report: { state: "present" },
        unpublished: 0,
    };
}

const Numbers = [34, 35, 36];

function answerOf(listed: number[], githubat = 1): ReviewsAnswer {
    return {
        dir: Dir,
        state: "ok",
        repo: "acme/shop",
        url: "https://github.com/acme/shop",
        target: "develop",
        ready: listed.map(pr),
        drafts: [],
        merged: [],
        githubat,
    };
}

const forecast: Forecast = {
    dir: Dir,
    key: "k",
    state: "ready",
    baseoid: Base,
    method: "merge",
    uptodate: "notrequired",
    rows: Numbers.map((number) => ({ number, headoid: head(number), state: "simulated" as const, impacts: [] })),
};

function item(number: number, extra: Partial<BatchItem> = {}): BatchItem {
    return {
        number,
        headref: `feature/${number}-x`,
        headoid: head(number),
        valid: head(number),
        title: `Synthetic change ${number}`,
        method: "merge",
        source: "batch",
        state: "merged",
        ...extra,
    };
}

function run(extra: Partial<BatchRun> = {}): BatchRun {
    return {
        id: "r1",
        dir: Dir,
        repo: "acme/shop",
        base: "develop",
        state: "done",
        current: -1,
        items: [item(31), item(32), item(33)],
        ciruns: 0,
        startedat: 1,
        endedat: 2,
        ...extra,
    };
}

function report(extra: Partial<MergeReport> = {}): MergeReport {
    return {
        merged: [31],
        needs: [],
        drafts: [],
        read: 1,
        ids: { 31: 31 },
        titles: {},
        base: "develop",
        seq: 1,
        ...extra,
    };
}

function list(listed = Numbers, githubat = 1): string {
    return renderToStaticMarkup(
        <Provider store={globalStore}>
            <ReviewsList
                dir={Dir}
                answer={answerOf(listed, githubat)}
                blockId="block-1"
                filter={new OwnersFilter("block-1")}
            />
        </Provider>
    );
}

const count = (html: string, pattern: RegExp) => [...html.matchAll(pattern)].length;

describe("the Integration list and the merge report's message (#3122)", () => {
    beforeAll(() => {
        I18nModel.getInstance().setLanguageSetting("en");
    });

    beforeEach(() => {
        globalStore.set(BatchRuns.getInstance().runsAtom, {});
        globalStore.set(MergeReports.getInstance().reportsAtom, {});
        globalStore.set(ForecastAnswers.getInstance().answersAtom, { [Dir]: forecast });
    });

    it("shows nothing of a merge before there is one, and no region that says anything", () => {
        const html = list();
        expect(html).not.toContain('data-testid="reviews-report"');
        expect(html).not.toContain('data-testid="reviews-after-merge"');
        expect(html).toContain('data-testid="reviews-report-live"></div>');
    });

    it("shows one message, in the block of the merge order, ahead of the order itself", () => {
        globalStore.set(MergeReports.getInstance().reportsAtom, { [Dir]: report() });
        const html = list();
        expect(count(html, /data-testid="reviews-report"/g)).toBe(1);
        expect(count(html, /data-testid="reviews-report-slot"/g)).toBe(1);
        expect(html).toContain("PR #31</b> merged into develop.");
        expect(html.indexOf('data-testid="reviews-report"')).toBeLessThan(html.indexOf('data-testid="reviews-queue"'));
        expect(html).toContain("PR #31 merged into develop.");
    });

    it("strikes the merged step through while the read that showed it is the list's, and not once the list moved on", () => {
        globalStore.set(MergeReports.getInstance().reportsAtom, { [Dir]: report({ read: 1 }) });
        expect(list(Numbers, 1)).toContain('data-step="31" data-merged="true"');
        expect(list(Numbers, 2)).not.toContain('data-step="31"');
    });

    it("strikes through only the steps the order showed, not a PR only a queue run merged", () => {
        globalStore.set(MergeReports.getInstance().reportsAtom, {
            [Dir]: report({ merged: [31, 77], ids: { 31: 31 } }),
        });
        const html = list();
        expect(html).toContain('data-step="31" data-merged="true"');
        expect(html).not.toContain('data-step="77"');
    });

    it("offers to go to a PR the queue left only when its card is in the list", () => {
        const stopped = (number: number) =>
            report({
                merged: [],
                run: {
                    id: "r1",
                    base: "develop",
                    group: true,
                    state: "done",
                    merged: [],
                    left: [item(number, { state: "stopped", reason: "failing", names: ["e2e"] })],
                    endedat: 2,
                },
            });
        globalStore.set(MergeReports.getInstance().reportsAtom, { [Dir]: stopped(34) });
        const shown = list();
        expect(shown).toContain('data-testid="reviews-report-goto"');
        expect(shown).toContain("Go to PR #34");
        globalStore.set(MergeReports.getInstance().reportsAtom, { [Dir]: stopped(77) });
        const gone = list();
        expect(gone).not.toContain('data-testid="reviews-report-goto"');
        expect(gone).toContain('data-testid="reviews-report-close"');
    });

    it("gives a queue that ended no banner and no In progress section, only the message the store tells of it", () => {
        const done = run({ endedat: Date.now() });
        BatchRuns.getInstance().store(Dir, "develop", done);
        MergeReports.getInstance().noteRun(Dir, done);
        const ended = list();
        expect(ended).not.toContain('data-testid="reviews-batch-banner"');
        expect(ended).not.toContain('data-testid="reviews-section-waiting"');
        expect(count(ended, /data-testid="reviews-report"/g)).toBe(1);
        expect(ended).toContain("Group merge finished: ");
        globalStore.set(MergeReports.getInstance().reportsAtom, {});
        BatchRuns.getInstance().store(
            Dir,
            "develop",
            run({ state: "running", current: 1, items: [item(31, { state: "rebasing" })] })
        );
        const running = list();
        expect(running).toContain('data-testid="reviews-batch-banner"');
        expect(running).not.toContain('data-testid="reviews-batch-dismiss"');
    });

    it("draws no banner for a queue the developer read either", () => {
        const read = run({ dismissed: true, endedat: Date.now() });
        BatchRuns.getInstance().store(Dir, "develop", read);
        MergeReports.getInstance().noteRun(Dir, read);
        const html = list();
        expect(html).not.toContain('data-testid="reviews-batch-banner"');
        expect(html).not.toContain('data-testid="reviews-report"');
    });
});
