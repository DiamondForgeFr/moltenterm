// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The merge report's message as the developer sees it (#3122): its tone, its words with the PR's own number, its buttons,
// the region that reads it aloud once, and the focus it hands over when it goes. Read as markup: a window is not needed,
// and the timer behind it has its own tests (reviews-report-clock.test.ts).

import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it } from "vitest";
import { I18nModel } from "../i18n/i18n";
import { errorPhrase } from "../i18n/phrase";
import type { BatchItem } from "./reviews-batch-model";
import { withoutTold, type MergeReport } from "./reviews-merge-report";
import {
    announced,
    handFocusOver,
    keepFocusIn,
    MergeReportLive,
    MergeReportMessage,
    MergeReportSlot,
} from "./reviews-report";

const none = () => {};

function report(extra: Partial<MergeReport> = {}): MergeReport {
    return {
        merged: [4412],
        needs: [],
        drafts: [],
        read: 1,
        titles: { 4412: "Export CSV of the invoices" },
        base: "develop",
        seq: 1,
        ...extra,
    };
}

function item(number: number, extra: Partial<BatchItem> = {}): BatchItem {
    return {
        number,
        headref: `feature/${number}-x`,
        headoid: "h".repeat(40),
        title: `Title of ${number}`,
        ticket: number - 1000,
        state: "stopped",
        reason: "failing",
        names: ["e2e"],
        ...extra,
    };
}

function message(extra: Partial<MergeReport> = {}, props: Partial<Parameters<typeof MergeReportMessage>[0]> = {}) {
    return renderToStaticMarkup(
        <MergeReportMessage
            report={report(extra)}
            onHandOver={none}
            onLater={none}
            onClose={none}
            onGoTo={none}
            {...props}
        />
    );
}

const stoppedRun = (state: "done" | "cancelled" | "interrupted", left: BatchItem[]): MergeReport["run"] => ({
    id: "run-1",
    base: "develop",
    group: true,
    state,
    merged: [4412],
    left,
    endedat: 1,
});

describe("the merge report's message (#3122)", () => {
    beforeEach(() => {
        I18nModel.getInstance().setLanguageSetting("en");
    });

    it("tells a merge in green with the PR's number, its title, and a cross, and asks nothing", () => {
        const html = message();
        expect(html).toContain('data-tone="success"');
        expect(html).toContain("<b>PR #4412</b> merged into develop.");
        expect(html).toContain("Export CSV of the invoices");
        expect(html).toContain('data-testid="reviews-report-dismiss"');
        expect(html).toContain('aria-label="Close this message"');
        expect(html).toContain('data-tip="Close this message"');
        expect(html).toContain("data-leaves");
        expect(html).not.toContain("reviews-report-handover");
        expect(html).not.toContain("reviews-report-close");
        expect(html).not.toContain('role="status"');
    });

    it("says a rebase to hand over in yellow, keeps it, and offers the hand-over and Later, never a cross", () => {
        const html = message({ needs: [{ number: 4416, after: 4412, paths: ["src/theme.ts"], pathcount: 1 }] });
        expect(html).toContain('data-tone="warning"');
        expect(html).toContain("<b>PR #4416</b>");
        expect(html).toContain('data-testid="reviews-report-handover"');
        expect(html).toContain("Hand the rebase over");
        expect(html).toContain('data-testid="reviews-report-later"');
        expect(html).not.toContain("reviews-report-dismiss");
        expect(html).not.toContain("data-leaves");
    });

    it("says drafts in conflict apart, and still leaves by itself", () => {
        const html = message({ drafts: [{ number: 4410, after: 4412, paths: [], pathcount: 0 }] });
        expect(html).toContain('data-tone="success"');
        expect(html).toContain("<b>PR #4410</b>");
        expect(html).toContain("data-leaves");
        expect(html).not.toContain("reviews-report-handover");
    });

    it("keeps a queue that stopped, says which PR and why, and offers to go to that PR and to close", () => {
        const html = message({ run: stoppedRun("done", [item(4415)]) });
        expect(html).toContain('data-tone="warning"');
        expect(html).toContain("<b>PR #4415</b> is not merged: checks failing (e2e).");
        expect(html).toContain('data-testid="reviews-report-goto"');
        expect(html).toContain("Go to PR #4415");
        expect(html).toContain('data-testid="reviews-report-close"');
        expect(html).not.toContain("reviews-report-dismiss");
        expect(html).not.toContain("#3415");
    });

    it("says a rebase need found alone as that need only: which PR, because of which merged one, hand over or later", () => {
        const html = message({
            merged: [],
            titles: {},
            needs: [{ number: 4416, after: 4412, paths: ["src/theme.ts"], pathcount: 1 }],
        });
        expect(html).toContain("<b>PR #4416</b> touches the same lines as <b>PR #4412</b>: it now needs a rebase.");
        expect(html).not.toContain("merged into");
        expect(html).not.toContain('data-testid="reviews-report-sub"');
        expect(html).toContain('data-testid="reviews-report-handover"');
        expect(html).toContain('data-testid="reviews-report-later"');
        expect(html).not.toContain("reviews-report-dismiss");
    });

    it("offers to go to a PR only when it has a card to go to, and only Close otherwise", () => {
        const run = stoppedRun("done", [item(4415), item(4417)]);
        expect(message({ run }, { hasCard: () => true })).toContain("Go to PR #4415");
        const second = message({ run }, { hasCard: (n) => n === 4417 });
        expect(second).toContain("Go to PR #4417");
        expect(second).not.toContain("Go to PR #4415");
        const none = message({ run }, { hasCard: () => false });
        expect(none).not.toContain('data-testid="reviews-report-goto"');
        expect(none).toContain('data-testid="reviews-report-close"');
        expect(message({ run })).toContain("Go to PR #4415");
    });

    it("keeps a queue that was cancelled or interrupted, with Close, and leaves none by itself", () => {
        for (const state of ["cancelled", "interrupted"] as const) {
            const html = message({
                run: stoppedRun(state, [
                    item(4415, { state: "skipped", reason: state }),
                    item(4417, { reason: state }),
                ]),
            });
            expect(html, state).toContain('data-testid="reviews-report-close"');
            expect(html, state).not.toContain("data-leaves");
            expect(html, state).not.toContain("reviews-report-dismiss");
        }
    });

    it("tells a hand-over that failed in red, with what failed, and a way to close it", () => {
        const html = message({ failures: [errorPhrase(new Error("The agent could not take it"))] });
        expect(html).toContain('data-tone="danger"');
        expect(html).toContain("The agent could not take it");
        expect(html).toContain('data-testid="reviews-report-close"');
    });

    it("shows the rebase's button busy while it is handed over", () => {
        const html = message({ needs: [{ number: 4416, after: 4412, paths: [], pathcount: 0 }] }, { busy: true });
        expect(html).toContain('aria-busy="true"');
    });

    it("reads in French, with a no-break space before the colon", () => {
        I18nModel.getInstance().setLanguageSetting("fr");
        try {
            const html = message({ run: { ...stoppedRun("done", []), merged: [4412, 4415] }, merged: [4412, 4415] });
            expect(html).toContain("Fusion groupée terminée\u00a0:");
            expect(html).toContain("<b>PR #4412</b>");
        } finally {
            I18nModel.getInstance().setLanguageSetting("en");
        }
    });
});

describe("the slot of the message (#3122)", () => {
    beforeEach(() => {
        I18nModel.getInstance().setLanguageSetting("en");
    });

    const slot = (r: MergeReport, props: { inBlock?: boolean; children?: React.ReactNode } = {}) =>
        renderToStaticMarkup(
            <MergeReportSlot
                dir="/atelier"
                report={r}
                busy={false}
                onHandOver={none}
                onLater={none}
                onClose={none}
                onGoTo={none}
                {...props}
            />
        );

    it("draws nothing when there is no message and nothing after it", () => {
        expect(slot(null)).toBe("");
        expect(slot(null, { inBlock: true })).toBe("");
    });

    it("is a row of the block's rows with what follows it, and plain rows out of a block", () => {
        const inBlock = slot(report(), { inBlock: true, children: <i data-testid="after" /> });
        expect(inBlock).toContain('class="df-block-rows"');
        expect(inBlock.indexOf("reviews-report-slot")).toBeLessThan(inBlock.indexOf('data-testid="after"'));
        const onGround = slot(report());
        expect(onGround).not.toContain("df-block-rows");
        expect(onGround).toContain('data-testid="reviews-report"');
    });

    it("keeps the block for what follows when there is no message", () => {
        const html = slot(null, { inBlock: true, children: <i data-testid="after" /> });
        expect(html).toContain('class="df-block-rows"');
        expect(html).not.toContain("reviews-report-slot");
    });
});

describe("the region that reads the message aloud (#3122)", () => {
    beforeEach(() => {
        I18nModel.getInstance().setLanguageSetting("en");
    });

    it("is there before any message, empty, and says the text once the message is there", () => {
        const empty = renderToStaticMarkup(<MergeReportLive report={null} />);
        expect(empty).toContain('role="status"');
        expect(empty).toContain('aria-live="polite"');
        expect(empty).toContain('data-testid="reviews-report-live"></div>');
        const said = renderToStaticMarkup(<MergeReportLive report={report()} />);
        expect(said).toContain("PR #4412 merged into develop.");
    });

    it("says each state of the message once: not again for the same seq, whatever the text became", () => {
        const first = announced({ seq: 0, text: "" }, 1, "PR #4412 merged.");
        expect(first).toEqual({ seq: 1, text: "PR #4412 merged." });
        expect(announced(first, 1, "PR #4412 fusionnée.")).toBe(first);
        expect(announced(first, 2, "PR #4412 and PR #4415 merged.")).toEqual({
            seq: 2,
            text: "PR #4412 and PR #4415 merged.",
        });
    });

    it("does not say a stop again when the rebase is answered and the stop stays, and says what joined meanwhile", () => {
        const need = { number: 4416, after: 4412, paths: ["src/a.ts"], pathcount: 1 };
        const told = report({ needs: [need], run: stoppedRun("done", [item(4415)]) });
        const said = announced({ seq: 0, text: "" }, told.seq, "PR #4415 is not merged, PR #4416 needs a rebase.");
        const stays = withoutTold(told, told);
        expect(announced(said, stays.seq, "PR #4415 is not merged.")).toBe(said);
        const joined: MergeReport = { ...told, merged: [4412, 4417], seq: told.seq + 1 };
        const rest = withoutTold(joined, told);
        expect(announced(said, rest.seq, "PR #4417 merged.")).toEqual({ seq: rest.seq, text: "PR #4417 merged." });
    });

    it("empties with the message, so a next one is said again", () => {
        const first = announced({ seq: 0, text: "" }, 1, "PR #4412 merged.");
        const gone = announced(first, 0, "");
        expect(gone).toEqual({ seq: 0, text: "" });
        expect(announced(gone, 1, "PR #4415 merged.")).toEqual({ seq: 1, text: "PR #4415 merged." });
    });
});

describe("the focus of a message that goes (#3122)", () => {
    it("moves to the list when the message held it, and stays where it is otherwise", () => {
        const focused: unknown[] = [];
        const inside = {};
        const message = { contains: (node: unknown) => node === inside };
        const target = { focus: (options?: FocusOptions) => focused.push(options) };
        expect(handFocusOver(message, inside, target)).toBe(true);
        expect(focused).toEqual([{ preventScroll: true }]);
        expect(handFocusOver(message, {}, target)).toBe(false);
        expect(handFocusOver(message, null, target)).toBe(false);
        expect(handFocusOver(null, inside, target)).toBe(false);
        expect(handFocusOver(message, inside, null)).toBe(false);
        expect(focused).toHaveLength(1);
    });
});

describe("the focus of a message whose pressed button goes while a stop stays (#3122)", () => {
    const page = { tag: "body" };
    const actionsWith = (first: { focus: (options?: FocusOptions) => void }) => ({
        querySelector: (selector: string) => (selector === "button" ? first : null),
    });

    it("moves to the first button that stays when the focus fell to the page, and says so", () => {
        const focused: unknown[] = [];
        const actions = actionsWith({ focus: (options) => focused.push(options) });
        expect(keepFocusIn(actions, page, page)).toBe(true);
        expect(keepFocusIn(actions, null, page)).toBe(true);
        expect(focused).toEqual([{ preventScroll: true }, { preventScroll: true }]);
    });

    it("leaves the focus where it went on purpose, and where there is nothing to hand it to", () => {
        const focused: unknown[] = [];
        const actions = actionsWith({ focus: (options) => focused.push(options) });
        expect(keepFocusIn(actions, { tag: "a card" }, page)).toBe(false);
        expect(keepFocusIn(null, page, page)).toBe(false);
        expect(keepFocusIn({ querySelector: () => null }, page, page)).toBe(false);
        expect(focused).toEqual([]);
    });
});
