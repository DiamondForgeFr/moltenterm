// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The batch merge's banner and pointer, the merge queue and the line after a merge, inside a section's block (#2753, #2760): a
// flat row of the block, its state told by the rail on its left, with no outline and no tint of its own. On the panel's
// ground the banner, the queue and the line stay cards. The rows are read as markup, so a framed form coming back fails here,
// next to the guard that reads the sources (build/no-frame-in-frame.test.ts).

import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it } from "vitest";
import { I18nModel } from "../i18n/i18n";
import { BatchBanner, BatchPointer } from "./reviews-batch";
import type { BatchItem, BatchRun } from "./reviews-batch-model";
import type { ReviewPr } from "./reviews-model";
import { AfterMergeLine, MergeQueueBlock } from "./reviews-queue";
import type { MergeQueue } from "./reviews-queue-model";
import { RailColours } from "./reviews-rail";

function item(number: number, extra: Partial<BatchItem> = {}): BatchItem {
    return {
        number,
        headref: `feature/${number}-x`,
        headoid: "a".repeat(40),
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
        dir: "/shop",
        repo: "acme/shop",
        base: "develop",
        state: "done",
        current: -1,
        items: [item(11), item(12)],
        ciruns: 0,
        startedat: 1,
        ...extra,
    };
}

function pr(number: number): ReviewPr {
    return {
        number,
        title: `Synthetic change ${number}`,
        url: `https://github.com/acme/shop/pull/${number}`,
        branch: `feature/${number}-x`,
        base: "develop",
        headoid: "a".repeat(40),
        createdat: "",
        updatedat: "",
        merge: "clean",
        ci: { state: "success", success: 3, failure: 0, pending: 0, checks: [] },
        report: { state: "present" },
        unpublished: 0,
    } as ReviewPr;
}

const Queue: MergeQueue = {
    usable: true,
    steps: [
        { number: 11, rank: 1, rebase: false, wait: false, rebaseAfter: [], before: [] },
        { number: 12, rank: 2, rebase: true, wait: false, rebaseAfter: [], before: [] },
    ],
    outside: [],
    cost: 1,
    listCost: 2,
    uptodate: "notrequired",
};

function queue(inBlock: boolean) {
    return renderToStaticMarkup(
        <MergeQueueBlock
            queue={Queue}
            prs={[pr(11), pr(12)]}
            base="develop"
            status={{ kind: "ready", text: "", title: "" }}
            hot={[]}
            canMerge
            free
            onStep={() => {}}
            onChoose={() => {}}
            onMerge={() => {}}
            inBlock={inBlock}
        />
    );
}

// The classes of the first element of a markup, and the rail it carries.
const rootClass = (html: string) => html.match(/class="([^"]*)"/)?.[1] ?? "";
const hasRail = (html: string) => html.includes('data-testid="reviews-row-rail"');
const isFramed = (classes: string) => /(?:^|\s)border(?:\s|$)/.test(classes) && /(?:^|\s)rounded-/.test(classes);

describe("the batch merge and the queue are rows inside a block (#2753)", () => {
    beforeEach(() => {
        I18nModel.getInstance().setLanguageSetting("en");
    });

    it("draws the ended banner of a block as a row with its rail, and on the ground as a card", () => {
        const row = renderToStaticMarkup(<BatchBanner run={run()} inBlock />);
        expect(isFramed(rootClass(row))).toBe(false);
        expect(rootClass(row)).toContain("px-4");
        expect(hasRail(row)).toBe(true);
        const card = renderToStaticMarkup(<BatchBanner run={run()} />);
        expect(isFramed(rootClass(card))).toBe(true);
        expect(hasRail(card)).toBe(false);
    });

    it("tells the banner's state by the rail: done is ready, a stop needs you, running is running", () => {
        expect(renderToStaticMarkup(<BatchBanner run={run()} inBlock />)).toContain(RailColours.ready);
        const stopped = run({ items: [item(11), item(12, { state: "failed", reason: "conflict" })] });
        expect(renderToStaticMarkup(<BatchBanner run={stopped} inBlock />)).toContain(RailColours.you);
        const running = run({ state: "running", current: 1, items: [item(11), item(12, { state: "rebasing" })] });
        expect(renderToStaticMarkup(<BatchBanner run={running} inBlock />)).toContain(RailColours.running);
    });

    it("draws the pointer of a hidden queue as a row with a neutral rail, never a card", () => {
        const html = renderToStaticMarkup(<BatchPointer run={run({ dismissed: true, blockid: "ada" })} />);
        expect(isFramed(rootClass(html))).toBe(false);
        expect(hasRail(html)).toBe(true);
        expect(html).toContain(RailColours.draft);
        expect(html).toContain('data-testid="reviews-batch-pointer-goto"');
    });

    it("draws the line after a merge as a row of its block with the ready rail, and as a banner on the ground (#2760)", () => {
        const line = (inBlock: boolean) =>
            renderToStaticMarkup(
                <AfterMergeLine
                    after={{ merged: [2753, 2748], needs: [], read: 0 }}
                    busy={false}
                    onHandOver={() => {}}
                    onClose={() => {}}
                    inBlock={inBlock}
                />
            );
        const row = line(true);
        expect(rootClass(row)).toContain("px-4");
        expect(rootClass(row)).not.toMatch(/(?:^|\s)(?:border|rounded)[-\w]*/);
        expect(rootClass(row)).not.toContain("bg-");
        expect(hasRail(row)).toBe(true);
        expect(row).toContain(RailColours.ready);
        expect(row).toContain('data-testid="reviews-after-merge-later"');
        const banner = line(false);
        expect(rootClass(banner)).toContain("border-l-[3px]");
        expect(hasRail(banner)).toBe(false);
    });

    it("draws the merge queue as a row of its block with its rail, and as a card on the ground", () => {
        const row = queue(true);
        expect(isFramed(rootClass(row))).toBe(false);
        expect(hasRail(row)).toBe(true);
        expect(row).toContain(RailColours.ready);
        const card = queue(false);
        expect(isFramed(rootClass(card))).toBe(true);
        expect(hasRail(card)).toBe(false);
        for (const html of [row, card]) {
            expect(html).toContain('data-testid="reviews-queue-merge"');
        }
    });
});
