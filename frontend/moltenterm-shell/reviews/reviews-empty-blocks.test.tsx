// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// #2831: no section of the Integration view changes form when it is empty. Each keeps its block (the tile, the chip and
// its count at 0) with the empty text inside, drawn by BlockEmpty so that one suite rule centres it. A section that falls
// back to a plain box or a quiet line outside its block fails here. Synthetic project names only.

import { atoms } from "@/app/store/global";
import { globalStore } from "@/app/store/jotaiStore";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setTestMatrix } from "../agent-info/agent-features-fixture";
import { sourceOf, type AllSource } from "./reviews-all-model";
import { AllMergedSection, AllNoneOpenSection, AllNotesSection, AllUpcomingSection } from "./reviews-all-sections";
import { MergedSection } from "./reviews-merged";
import type { ReviewsAnswer } from "./reviews-model";
import { NoneOpenFold } from "./reviews-none-open";
import { NotesView } from "./reviews-notes-view";
import { ReviewsFolds, ReviewsFoldsKey } from "./reviews-order-store";
import { NoneOpenSection } from "./reviews-project-tail";
import { UpcomingView } from "./reviews-upcoming";

// The settings, as the app's global atoms give them once initialised.
vi.mock("@/app/store/global", async (importOriginal) => {
    const { atom } = await import("jotai");
    const fullConfigAtom = atom(null);
    const settingsAtom = atom((get) => (get(fullConfigAtom) as any)?.settings ?? {});
    return {
        ...(await importOriginal<object>()),
        atoms: { fullConfigAtom, settingsAtom },
        getSettingsKeyAtom: (key: string) => atom((get) => (get(settingsAtom) as any)[key]),
    };
});

// A project with no note: the project view's Recently merged reads them to count each pull request's.
vi.mock("../review/review-notes", async (importOriginal) => ({
    ...(await importOriginal<object>()),
    useReviewNotes: () => ({ notes: { repo: "example/p1", notes: [] }, error: null, set: () => {} }),
}));

setTestMatrix();

const Project = { id: "p1", type: "Desktop", dir: "/synthetic/desk", branch: "" };

const Answer = {
    dir: Project.dir,
    state: "ok",
    repo: "example/p1",
    url: "https://example.test/p1",
    target: "develop",
    ready: [],
    drafts: [],
    merged: [],
} as ReviewsAnswer;

// Every project read, none with anything open, coming, noted or merged.
const Quiet: AllSource[] = [
    sourceOf(Project, {
        answer: Answer,
        upcoming: { dir: Project.dir, branches: [], agents: [], leftovers: [], at: 1 },
        notes: { repo: "example/p1", notes: [] },
    }),
];

const Marks = { place: false, onChoose: () => {} };

// The test id of the empty text, and what the section renders when it has nothing: the single-project view's section,
// then All projects'.
const Sections: [string, string, () => string][] = [
    [
        "Open pull requests (project)",
        "reviews-none-open-empty",
        () => renderToStaticMarkup(<NoneOpenSection dir={Project.dir} target="develop" hidden={false} />),
    ],
    [
        "Open pull requests, hidden by the filter (project)",
        "reviews-none-open-empty",
        () => renderToStaticMarkup(<NoneOpenSection dir={Project.dir} target="develop" hidden />),
    ],
    [
        "Open pull requests (all projects)",
        "reviews-none-open-empty",
        () => renderToStaticMarkup(<AllNoneOpenSection hidden={false} />),
    ],
    [
        "Open pull requests, hidden by the filter (all projects)",
        "reviews-none-open-empty",
        () => renderToStaticMarkup(<AllNoneOpenSection hidden />),
    ],
    [
        "Upcoming (project)",
        "reviews-upcoming-empty",
        () => renderToStaticMarkup(<UpcomingView cards={[]} count={0} ready waiting={0} open onToggle={() => {}} />),
    ],
    [
        "Upcoming (all projects)",
        "reviews-upcoming-empty",
        () => renderToStaticMarkup(<AllUpcomingSection sources={Quiet} names={null} marks={Marks} />),
    ],
    [
        "Notes (project)",
        "reviews-notes-empty",
        () =>
            renderToStaticMarkup(
                <NotesView
                    items={[]}
                    total={0}
                    loaded
                    error={null}
                    blockId="b1"
                    filter=""
                    onFilter={() => {}}
                    open
                    onToggle={() => {}}
                />
            ),
    ],
    [
        "Notes (all projects)",
        "reviews-notes-empty",
        () => renderToStaticMarkup(<AllNotesSection sources={Quiet} blockId="b1" ask={null} marks={Marks} />),
    ],
    [
        "Recently merged (project)",
        "reviews-merged-empty",
        () => renderToStaticMarkup(<MergedSection answer={Answer} onShowNotes={() => {}} />),
    ],
    [
        "Recently merged (all projects)",
        "reviews-merged-empty",
        () => renderToStaticMarkup(<AllMergedSection sources={Quiet} marks={Marks} onShowNotes={() => {}} />),
    ],
];

// The text of an element with a test id, from its tag to its end.
function textOf(html: string, testId: string): string {
    const at = html.indexOf(`data-testid="${testId}"`);
    expect(at, `${testId} is drawn`).toBeGreaterThan(-1);
    const from = html.indexOf(">", at) + 1;
    return html.slice(from, html.indexOf("</p>", from)).replace(/<[^>]*>/g, "");
}

describe("an empty Integration section keeps its block (#2831)", () => {
    it.each(Sections)("%s is a block, its count 0 and its empty text inside", (_name, testId, render) => {
        const html = render();
        expect(html.match(/<section[^>]*class="df-block"/g), "one block, not a box or a line").toHaveLength(1);
        const body = html.indexOf('class="df-block-body"');
        expect(body, "the block has its body").toBeGreaterThan(-1);
        // The empty text is the block's own rows, centred by the suite's rule, and not a box outside the block.
        const text = html.indexOf(`data-testid="${testId}"`);
        expect(text).toBeGreaterThan(body);
        expect(html.lastIndexOf('<div data-empty="" class="df-block-rows">', text)).toBeGreaterThan(body);
        expect(html).toContain('<span class="df-count">0</span>');
    });

    it("draws no plain bordered box for an empty section", () => {
        for (const [name, , render] of Sections) {
            expect(render(), name).not.toContain("border-border");
        }
    });

    it.each([
        ["Open pull requests", "reviews-none-open-empty", "No pull request open into <code>develop</code>."],
        [
            "Notes",
            "reviews-notes-empty",
            "No note yet. Keep an AI explanation from a Review view: it stays here after the merge.",
        ],
    ])("says in a full sentence what %s holds when it is empty", (name, testId, sentence) => {
        const html = Sections.find(([title]) => title.startsWith(name))[2]();
        expect(textOf(html, testId)).toBe(sentence.replace(/<[^>]*>/g, ""));
    });

    it("keeps the text of the filter that hides every open pull request", () => {
        const html = renderToStaticMarkup(<NoneOpenSection dir={Project.dir} target="develop" hidden />);
        expect(textOf(html, "reviews-none-open-empty")).toBe("Nothing of the followed agents is open.");
        expect(renderToStaticMarkup(<AllNoneOpenSection hidden={false} />)).toContain(
            "No open pull request in your projects."
        );
    });

    it("names the pull request block and gives it the pull request's tile", () => {
        const html = renderToStaticMarkup(<NoneOpenSection dir={Project.dir} target="develop" hidden={false} />);
        expect(html).toContain("Open pull requests");
        expect(html).toMatch(
            /<button data-testid="reviews-none-open-toggle"[^>]*class="df-chip-fold" aria-expanded="true"/
        );
        expect(html).toContain("df-icon-tile");
    });

    // The sentence is the block's own text: it needs a read that came back, with no error and no note kept.
    it("says no note yet only once the notes were read, with no error, and the block is open", () => {
        const view = (props: Partial<Parameters<typeof NotesView>[0]> = {}) =>
            renderToStaticMarkup(
                <NotesView
                    items={[]}
                    total={0}
                    loaded
                    error={null}
                    blockId="b1"
                    filter=""
                    onFilter={() => {}}
                    open
                    onToggle={() => {}}
                    {...props}
                />
            );
        expect(view()).toContain("reviews-notes-empty");
        expect(view({ loaded: false })).not.toContain("reviews-notes-empty");
        expect(view({ error: "boom" })).not.toContain("reviews-notes-empty");
        expect(view({ open: false })).not.toContain("reviews-notes-empty");
        expect(view({ total: 1 })).not.toContain("reviews-notes-empty");
    });
});

describe("the open pull requests block folds like the other sections (#2831)", () => {
    afterEach(() => {
        ReviewsFolds.resetInstance();
        globalStore.set(atoms.fullConfigAtom, null);
    });

    it("follows the fold saved under one key, for every project and for All projects", () => {
        globalStore.set(atoms.fullConfigAtom, {
            settings: { [ReviewsFoldsKey]: { [NoneOpenFold]: false } },
        } as unknown as FullConfigType);
        ReviewsFolds.resetInstance();
        for (const html of [
            renderToStaticMarkup(<NoneOpenSection dir={Project.dir} target="develop" hidden={false} />),
            renderToStaticMarkup(<AllNoneOpenSection hidden={false} />),
        ]) {
            expect(html).toContain('aria-expanded="false"');
            expect(html).not.toContain("reviews-none-open-empty");
        }
    });
});
