// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { globalStore } from "@/app/store/jotaiStore";
import { Provider } from "jotai";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/app/store/wshrpcutil", () => ({ TabRpcClient: { wshRpcCall: vi.fn() } }));
vi.mock("../review/review-notes", () => ({
    useReviewNotes: () => ({ notes: { repo: "a/b", notes: [{ id: "n1", pr: { number: 12 } }] }, error: null }),
}));
// The real frame portals into document.body; the history's content is what is checked here.
vi.mock("../dialog-frame", () => ({
    DialogFrame: ({ title, subtitle, children, buttons }: any) => (
        <div role="dialog" aria-label={title}>
            <div>{subtitle}</div>
            {children}
            {buttons}
        </div>
    ),
}));

import {
    byDay,
    filterChoices,
    filterHistory,
    historyEntries,
    keyOf,
    MergedHistoryPr,
    MergedHistoryStore,
    NoFilters,
} from "./merged-history-model";
import { MergedHistoryWindow } from "./merged-history-window";

function renderWindow(): string {
    return renderToStaticMarkup(
        <Provider store={globalStore}>
            <MergedHistoryWindow dir="/p" repo="a/b" target="develop" onClose={() => {}} onShowNotes={() => {}} />
        </Provider>
    );
}

// The opening tags that carry a test id, and the classes of one.
function tagsOf(html: string, testId: string): string[] {
    return html.match(new RegExp(`<[a-z0-9]+\\b[^>]*data-testid="${testId}"[^>]*>`, "g")) ?? [];
}

function classesOf(tag: string): string[] {
    return (/\bclass="([^"]*)"/.exec(tag)?.[1] ?? "").split(/\s+/).filter(Boolean);
}

function pr(number: number, extra: Partial<MergedHistoryPr> = {}): MergedHistoryPr {
    return {
        number,
        title: `PR ${number}`,
        url: `https://github.com/a/b/pull/${number}`,
        branch: `feature/${number + 100}-x`,
        base: "develop",
        author: "ag",
        mergedby: "boss",
        mergedat: new Date(Date.UTC(2026, 9, 20 - (number % 10), 12)).toISOString(),
        ticket: number + 100,
        ...extra,
    };
}

const Tags = ["v1.0.0-5", "v1.0.0-6", "v1.0.0", "v1.1.0-1"];

const History: MergedHistoryPr[] = [
    pr(20, { ships: "next", milestone: "1.1.0", tickettitle: "Merged history", tickettype: "Story" }),
    pr(19, { ships: "branch", shipsin: "main" }),
    pr(18, { ships: "tag", shipsin: "v1.1.0-1", agents: [{ firstname: "Valentin", agent: "Claude Code" }] }),
    pr(17, { ships: "tag", shipsin: "v1.0.0", milestone: "1.0.0" }),
    pr(16, { ships: "tag", shipsin: "v1.0.0-6", milestone: "1.0.0", reviewers: ["rev"] }),
    pr(15, { ships: "tag", shipsin: "v1.0.0-5" }),
    pr(14),
];

describe("merged history (#960)", () => {
    afterEach(() => MergedHistoryStore.resetInstance());

    it("groups by the version that ships each PR, candidates under their release", () => {
        const entries = historyEntries(History, History, Tags, "v");
        expect(entries.map((e) => e.key)).toEqual([
            "all",
            "next",
            "upcoming:1.1.0",
            "tag:v1.1.0-1",
            "tag:v1.0.0",
            "tag:v1.0.0-6",
            "tag:v1.0.0-5",
            "unknown",
        ]);
        expect(entries.find((e) => e.key === "next")).toMatchObject({ count: 2 });
        expect(entries.find((e) => e.key === "tag:v1.0.0-6")).toMatchObject({ nested: true, count: 1 });
        expect(entries.find((e) => e.key === "tag:v1.0.0")).toMatchObject({ nested: false });
    });

    it("groups a project without release tags by month (AC4)", () => {
        const prs = [pr(1, { mergedat: "2026-10-03T10:00:00Z" }), pr(2, { mergedat: "2026-08-03T10:00:00Z" })];
        expect(keyOf(prs[0], false)).toBe("month:2026-10");
        expect(historyEntries(prs, prs, [], "").map((e) => e.key)).toEqual(["all", "month:2026-10", "month:2026-08"]);
    });

    it("searches by text, ticket and PR number, and filters by milestone, person and dates (AC3)", () => {
        const numbers = (f: Partial<typeof NoFilters>) =>
            filterHistory(History, { ...NoFilters, ...f }).map((p) => p.number);
        expect(numbers({ text: "#116" })).toEqual([16]);
        expect(numbers({ text: "18" })).toEqual([18]);
        expect(numbers({ text: "merged HISTORY" })).toEqual([20]);
        expect(numbers({ text: "valentin" })).toEqual([18]);
        expect(numbers({ milestone: "1.0.0" })).toEqual([17, 16]);
        expect(numbers({ person: "rev" })).toEqual([16]);
        expect(numbers({ from: "2026-10-14", to: "2026-10-16" })).toEqual([16, 15, 14]);
        expect(filterChoices(History).milestones).toEqual(["1.0.0", "1.1.0"]);
        expect(filterChoices(History).people).toContain("Valentin");
    });

    it("groups the PRs shown by day", () => {
        const days = byDay([
            pr(1, { mergedat: "2026-10-03T10:00:00Z" }),
            pr(2, { mergedat: "2026-10-03T11:00:00Z" }),
            pr(3, { mergedat: "2026-10-01T11:00:00Z" }),
        ]);
        expect(days.map((d) => d.prs.length)).toEqual([2, 1]);
    });

    it("shows each PR with its ticket, version, people and links, 50 at a time (AC2)", () => {
        const prs = [...History];
        for (let i = 0; i < 60; i++) {
            prs.push(pr(1000 + i, { ships: "next", mergedat: "2026-09-01T10:00:00Z" }));
        }
        MergedHistoryStore.getInstance().store({
            dir: "/p",
            prs,
            total: prs.length,
            complete: true,
            tags: Tags,
            tagprefix: "v",
        });
        const html = renderWindow();
        expect(html).toContain("Merged pull requests");
        expect(html).toContain("a/b · merged into develop");
        expect(html.match(/data-testid="merged-history-row"/g)).toHaveLength(50);
        expect(html).toContain("Show 17 more (17 left)");
        expect(html).toContain("Ticket #120: Merged history");
        expect(html).toContain("Story");
        expect(html).toContain("in v1.1.0-1");
        expect(html).toContain("next release");
        expect(html).toContain("reviewed by rev");
        expect(html).toContain("Valentin");
        expect(html).toContain("Next version");
        expect(html).toContain("merged-history-ticket-link");
        expect(globalStore.get(MergedHistoryStore.getInstance().answersAtom)["/p"].prs).toHaveLength(67);
    });

    it("says it is reading, and what is left of a long history", () => {
        MergedHistoryStore.getInstance().store({ dir: "/p", prs: History, total: 300, loading: true, tags: Tags });
        const html = renderWindow();
        expect(html).toContain("Reading the merged pull requests: 7 of 300…");
    });

    // #1070: the suite's loading state until a read has ended, never a history half drawn.
    it("shows the loading state, not the pages read so far, during the first read", () => {
        const first = renderWindow();
        expect(first).toContain('data-testid="merged-history-loading"');
        expect(first).toContain("df-dominos");
        expect(first).toContain("Reading the merged pull requests…");
        expect(first).not.toContain("merged-history-status");

        MergedHistoryStore.getInstance().store({ dir: "/p", prs: History, total: 300, loading: true, tags: Tags });
        const partial = renderWindow();
        expect(partial).toContain('data-testid="merged-history-loading"');
        expect(partial).not.toContain('data-testid="merged-history-row"');
    });

    it("keeps the list on screen during a refresh, with a quiet line in the button row", () => {
        MergedHistoryStore.getInstance().store({
            dir: "/p",
            prs: History,
            total: 9,
            loading: true,
            at: Date.UTC(2026, 9, 24),
            tags: Tags,
            tagprefix: "v",
        });
        const html = renderWindow();
        expect(html).not.toContain('data-testid="merged-history-loading"');
        expect(html.match(/data-testid="merged-history-row"/g)).toHaveLength(History.length);
        const status = html.indexOf('data-testid="merged-history-status"');
        expect(status).toBeGreaterThan(html.indexOf('data-testid="merged-history-refresh"'));
        expect(html.slice(status)).toContain("Reading the merged pull requests…");
        expect(html.slice(status)).toContain("df-domino-loader");
    });

    // #2752: the sticky day heading covered the top of the row under it. The list keeps the heading's height free under
    // its top edge (scroll padding), stops with a row's top there (snap) and brings a focused row there too.
    it("never leaves a row under the day's heading", () => {
        MergedHistoryStore.getInstance().store({ dir: "/p", prs: History, total: 7, complete: true, tags: Tags });
        const html = renderWindow();
        const [pane] = tagsOf(html, "merged-history-pane");
        const heads = tagsOf(html, "merged-history-day");
        const rows = tagsOf(html, "merged-history-row");
        expect(heads.length).toBeGreaterThan(0);
        expect(rows).toHaveLength(History.length);
        const unit = (tag: string, prefix: string) =>
            classesOf(tag)
                .find((c) => c.startsWith(prefix))
                ?.slice(prefix.length);
        for (const head of heads) {
            expect(classesOf(head)).toContain("sticky");
            // A fixed height, the same as the room the list keeps under its top edge.
            expect(unit(head, "h-")).toBeDefined();
            expect(unit(pane, "scroll-pt-")).toBe(unit(head, "h-"));
        }
        expect(classesOf(pane)).toEqual(expect.arrayContaining(["snap-y", "snap-proximity"]));
        for (const row of rows) {
            expect(classesOf(row)).toContain("snap-start");
        }
    });

    // #2752: the filters are the suite's select frame over the app menu, not native selects.
    it("filters with the suite's select frame, never a native select", () => {
        MergedHistoryStore.getInstance().store({ dir: "/p", prs: History, total: 7, complete: true, tags: Tags });
        const html = renderWindow();
        expect(html).not.toContain("<select");
        for (const id of ["merged-history-milestone", "merged-history-person"]) {
            const [field] = tagsOf(html, id);
            expect(field).toMatch(/^<button\b/);
            expect(classesOf(field)).toContain("df-select-menu");
            expect(field).toContain('aria-haspopup="menu"');
        }
        expect(html).toMatch(/data-testid="merged-history-milestone"[^>]*>(?:<[^>]+>)*All milestones</);
    });

    it("says a failed read in place of an empty history", () => {
        MergedHistoryStore.getInstance().store({ dir: "/p", prs: [], total: 0, error: "gh: 502", tags: [] });
        const html = renderWindow();
        expect(html).not.toContain('data-testid="merged-history-loading"');
        expect(html).toContain("The merged pull requests could not all be read. Refresh to try again.");
        expect(html).not.toContain("No pull request");
    });
});
