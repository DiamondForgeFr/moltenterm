// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// FR-REV-038: the Validate window as three steps, drawn on invented data. Each describe names the acceptance criteria it
// covers. The window is the product's own (ValidateSheet) over a model whose reads are answered here; nothing merges, no
// wavesrv is asked.

import { describe, expect, it, vi } from "vitest";

vi.mock("react-dom", async (importOriginal) => ({
    ...(await importOriginal<typeof import("react-dom")>()),
    createPortal: (node: React.ReactNode) => node,
}));

const Reads = vi.hoisted(() => ({ merge: vi.fn(), plan: vi.fn(), facts: vi.fn() }));
vi.mock("./review-client", async (importOriginal) => ({
    ...(await importOriginal<typeof import("./review-client")>()),
    reviewMerge: Reads.merge,
    reviewMergePlan: Reads.plan,
    reviewExplainFacts: Reads.facts,
}));

const Tech = vi.hoisted(() => ({ open: false }));
vi.mock("./review-validate-prefs", () => ({
    ValidateTechKey: "moltenterm:validatetech",
    useValidateTech: () => ({ open: Tech.open, setOpen: () => {} }),
}));

import { globalStore } from "@/app/store/jotaiStore";
import { atom, PrimitiveAtom, Provider } from "jotai";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { I18nModel } from "../i18n/i18n";
import { BatchRuns, queueKey } from "../reviews/reviews-batch-client";
import type { BatchItem, BatchRun } from "../reviews/reviews-batch-model";
import type { ReviewCleanupResult, ReviewCleanupStepResult } from "./review-cleanup";
import type { ReviewMergeCheck, ReviewMergePlan, ReviewMergeRecord, ReviewPrInfo, ReviewState } from "./review-client";
import type { ExplainFacts, ExplainParent, ExplainTicket } from "./review-explain-facts";
import { ValidateSheet } from "./review-validate";
import { ReviewValidateHost, ReviewValidateModel, ReviewValidateState } from "./review-validate-model";

const Head = "a".repeat(40);

const Pr: ReviewPrInfo = {
    dir: "/projects/atelier",
    repo: "exemple/atelier",
    number: 415,
    title: "Put the logo on the PDF",
    headref: "feature/414-pdf-logo",
    baseref: "develop",
};

const okChecks: ReviewMergeCheck[] = [
    { id: "open", state: "ok" },
    { id: "ci", state: "ok", code: "passed", count: 3 },
    { id: "conflict", state: "ok", base: "develop" },
];

function plan(over: Partial<ReviewMergePlan> = {}): ReviewMergePlan {
    return {
        id: "p1",
        repo: Pr.repo,
        number: 415,
        dir: Pr.dir,
        ticket: 414,
        headref: Pr.headref,
        baseref: "develop",
        headoid: Head,
        prstate: "OPEN",
        methods: ["merge", "squash", "rebase"],
        method: "rebase",
        checks: okChecks,
        steps: [{ id: "merge" }],
        cleanup: [
            { id: "pr", state: "planned" },
            { id: "ticket-close", state: "planned", ticket: 414 },
            { id: "ticket-done", state: "planned", ticket: 414 },
            { id: "review-worktree", state: "planned", code: "noreviewtree" },
            { id: "agent-worktree", state: "planned", code: "willremove", path: "/w/414", branch: Pr.headref },
            { id: "local-branch", state: "planned", branch: Pr.headref, base: "develop" },
            { id: "remote-branch", state: "planned", branch: Pr.headref, base: "develop" },
            { id: "other-prs", state: "planned", base: "develop" },
        ],
        canmerge: true,
        warnings: [],
        createdat: 1,
        ...over,
    };
}

function record(state: ReviewMergeRecord["state"], over: Partial<ReviewMergeRecord> = {}): ReviewMergeRecord {
    return { planid: "p1", method: "rebase", planhead: Head, state, startedat: 1, ...over };
}

function cleanup(over: Record<string, ReviewCleanupStepResult> = {}): ReviewCleanupResult {
    const steps = [
        { id: "pr", state: "done", code: "merged", base: "develop" },
        { id: "ticket-close", state: "done", code: "closed", ticket: 414 },
        { id: "ticket-done", state: "done", code: "moveddone", ticket: 414 },
        { id: "review-worktree", state: "skipped", code: "noreviewtree" },
        { id: "agent-worktree", state: "done", code: "removed", path: "/w/414" },
        { id: "local-branch", state: "done", code: "deleted", branch: Pr.headref },
        { id: "remote-branch", state: "done", code: "deletedbymerge", branch: Pr.headref },
        { id: "local-trunk", state: "done", code: "updated", base: "develop", count: 2 },
        { id: "other-prs", state: "done", code: "otherprs", base: "develop", unaffected: 9, conflicting: 0, prs: [] },
    ].map((s) => over[s.id] ?? (s as ReviewCleanupStepResult));
    return { repo: Pr.repo, number: 415, branch: Pr.headref, base: "develop", startedat: 3, endedat: 4, steps };
}

const parent: ExplainParent = {
    number: 410,
    title: "Export invoices to PDF",
    url: "https://example.invalid/o/r/issues/410",
    state: "open",
    type: "sf-story",
    parts: [
        { number: 413, state: "closed", type: "sf-task" },
        { number: 414, state: "open", type: "sf-task" },
        { number: 416, state: "open", type: "sf-task" },
    ],
};

function ticket(over: Partial<ExplainTicket> = {}): ExplainTicket {
    return { number: 414, title: "PDF logo", state: "open", type: "sf-task", closes: true, ...over };
}

function facts(over: Partial<ExplainFacts> = {}): ExplainFacts {
    return {
        number: 415,
        title: "Put the logo on the PDF",
        state: "open",
        headoid: Head,
        headref: Pr.headref,
        baseref: "develop",
        files: 3,
        additions: 71,
        deletions: 6,
        top: [
            { path: "server/invoices/invoice-pdf.ts", additions: 24, deletions: 5 },
            { path: "server/invoices/template.html", additions: 11, deletions: 1 },
        ],
        closing: [414],
        ticket: 414,
        tickets: [ticket({ parent })],
        ticketsread: true,
        ...over,
    };
}

type Setup = {
    v?: Partial<ReviewValidateState>;
    merge?: ReviewMergeRecord;
    cleanup?: ReviewCleanupResult;
    host?: Partial<ReviewValidateHost>;
    plan?: ReviewMergePlan | null;
    lang?: "en" | "fr";
};

function makeModel(s: Setup = {}) {
    I18nModel.getInstance().setLanguageSetting(s.lang ?? "en");
    const state = atom({
        repo: Pr.repo,
        number: 415,
        viewed: {},
        rounds: [],
        merge: s.merge,
        cleanup: s.cleanup,
    } as ReviewState) as PrimitiveAtom<ReviewState>;
    const host: ReviewValidateHost = {
        inTab: false,
        reviewNewCommits: async () => {},
        assistedReview: async () => true,
        showFile: async () => {},
        ...s.host,
    };
    const model = new ReviewValidateModel(atom(Pr), state, host);
    globalStore.set(model.validateAtom, {
        open: true,
        loading: false,
        override: false,
        plan: s.plan === null ? undefined : (s.plan ?? plan()),
        facts: facts(),
        clicked: s.merge?.planid,
        ...s.v,
    });
    return model;
}

function render(s: Setup = {}): string {
    const model = makeModel(s);
    vi.stubGlobal("document", { body: {} });
    try {
        return renderToStaticMarkup(
            <Provider store={globalStore}>
                <ValidateSheet model={model} />
            </Provider>
        );
    } finally {
        vi.unstubAllGlobals();
    }
}

// The opening tag of the button with this test id, whatever the order of its attributes.
function button(html: string, id: string): string {
    return html.match(new RegExp(`<button[^>]*data-testid="${id}"[^>]*>`))?.[0] ?? "";
}

function node(html: string, id: string): string {
    return html.match(new RegExp(`<li[^>]*data-testid="validate-node-${id}"[^>]*>`))?.[0] ?? "";
}

describe("the stepper (AC1)", () => {
    it("shows three nodes and opens on the Explanation, which is the current step", () => {
        const html = render();
        for (const id of ["explain", "merge", "cleanup"]) {
            expect(html).toContain(`data-testid="validate-node-${id}"`);
        }
        expect(html).toContain('data-step="explain"');
        expect(html).toContain('data-testid="validate-step-explain"');
        expect(html).not.toContain('data-testid="validate-step-merge"');
        expect(node(html, "explain")).toContain('aria-current="step"');
        expect(node(html, "merge")).not.toContain("aria-current");
        expect(html.match(/aria-current="step"/g)).toHaveLength(1);
    });

    it("says each step's state in words for assistive technology, not by colour alone", () => {
        const html = render();
        expect(html).toContain("1. Explanation");
        expect(html).toContain("2. Merge");
        expect(html).toContain("3. Cleanup");
        expect(html).toMatch(/class="sr-only">[^<]*current step/i);
    });

    it("leads to a reached or reachable node, never to the cleanup before the merge", () => {
        const html = render();
        expect(html).toContain('data-testid="validate-go-merge"');
        expect(html).not.toContain('data-testid="validate-go-explain"');
        expect(html).not.toContain('data-testid="validate-go-cleanup"');
    });

    it("fills the line up to the step the window is at", () => {
        const explain = render();
        expect(node(explain, "merge")).toContain('data-reached="false"');
        expect(node(explain, "cleanup")).toContain('data-reached="false"');
        const merge = render({ v: { step: "merge" } });
        expect(node(merge, "merge")).toContain('data-reached="true"');
        expect(node(merge, "cleanup")).toContain('data-reached="false"');
        const done = render({ merge: record("merged", { endedat: 2 }), cleanup: cleanup() });
        expect(node(done, "cleanup")).toContain('data-reached="true"');
    });

    it("lets the developer come back to the Explanation from the Merge", () => {
        const html = render({ v: { step: "merge" } });
        expect(html).toContain('data-testid="validate-go-explain"');
        expect(html).toContain('data-testid="validate-back"');
        expect(node(html, "merge")).toContain('aria-current="step"');
    });

    it("marks the Merge node from the Explanation when the checks fail or a conflict stands", () => {
        const bad = render({
            plan: plan({
                checks: [
                    { id: "open", state: "ok" },
                    { id: "conflict", state: "fail", code: "conflict", base: "develop" },
                ],
                canmerge: false,
                blocking: "conflict",
            }),
        });
        expect(bad).toContain('data-step="explain"');
        expect(node(bad, "merge")).toContain('data-tone="bad"');
        expect(node(render(), "merge")).toContain('data-tone="todo"');
    });

    it("pins the window on the Merge while it runs, waits in the queue or is clicked, and keeps the nodes still", () => {
        const html = render({ merge: record("waitingci", { code: "waitingci" }), v: { step: "explain" } });
        expect(html).toContain('data-step="merge"');
        expect(html).not.toContain('data-testid="validate-go-');
        expect(html).toContain('data-testid="validate-keep-going"');
        expect(html).toContain('data-testid="validate-cancel"');
    });

    it("reopens on the Merge when a merge ended without merging, so the reason shows", () => {
        const html = render({ merge: record("refused", { refused: "check", code: "blocked" }), v: { plan: undefined } });
        expect(html).toContain('data-step="merge"');
        expect(html).toContain('data-testid="validate-again"');
    });

    it("takes the window to the Cleanup by itself once merged, and reopens there from the Validated state", () => {
        const merged = record("merged", { code: "merged", head: Head, endedat: 2 });
        const live = render({ merge: merged, cleanup: cleanup() });
        expect(live).toContain('data-step="cleanup"');
        const again = render({ merge: merged, cleanup: cleanup(), v: { result: true, plan: undefined } });
        expect(again).toContain('data-testid="validate-step-cleanup"');
        expect(again).not.toContain('data-testid="validate-go-merge"');
    });
});

describe("the Explanation (AC2, AC3, AC4)", () => {
    it("shows the kind, the ticket, the agent, the title, and the goal and what was done as two columns", () => {
        const html = render({
            host: { panel: { agent: "Augustin", ticket: { number: 414, title: "PDF logo" } } },
            v: {
                explanation: {
                    state: "ready",
                    lang: "en",
                    title: "Your logo shows on the PDFs",
                    goal: "Give the invoices your company's image.",
                    done: "The logo is placed at the top of every page.",
                },
            },
        });
        expect(html).toContain('data-testid="validate-kind"');
        expect(html).toContain('data-testid="validate-place"');
        expect(html).toContain("Sub-ticket #414");
        expect(html).toContain("Augustin");
        expect(html).toContain('data-testid="validate-title"');
        expect(html).toContain("Your logo shows on the PDFs");
        expect(html).toContain('data-testid="validate-goal"');
        expect(html).toContain('data-testid="validate-done"');
        expect(html).toContain('data-testid="validate-ba"');
    });

    it("tells the place of the pull request in the bigger ticket it is a part of, in one tree", () => {
        const html = render();
        expect(html).toContain('data-testid="validate-place"');
        expect(html).toContain('data-kind="subtask"');
        expect(html).toContain("#410");
        expect(html).toContain("Export invoices to PDF");
        expect(html).toContain("Part 2 of 3");
    });

    it("lists several tickets one line each", () => {
        const html = render({
            v: {
                facts: facts({
                    tickets: [ticket({ number: 414, title: "PDF logo" }), ticket({ number: 420, title: "Invoice footer" })],
                    closing: [414, 420],
                }),
            },
        });
        expect(html).toContain('data-testid="validate-place"');
        expect(html.match(/data-testid="place-level"/g)).toHaveLength(3);
        expect(html).toContain("#420");
        expect(html).toContain("The merge finishes tickets #414 and #420.");
    });

    it("works with no ticket, and with a ticket of a type nobody knows", () => {
        const none = render({ v: { facts: facts({ tickets: [], closing: [], ticket: undefined }) } });
        expect(none).toContain('data-testid="validate-step-explain"');
        expect(none).toContain('data-testid="validate-title"');
        expect(none).toContain('data-kind="none"');
        expect(none).toContain("No ticket");
        const odd = render({ v: { facts: facts({ tickets: [ticket({ type: "Initiative", parent: undefined })] }) } });
        expect(odd).toContain("Ticket #414");
        expect(odd).not.toContain('data-kind="subtask"');
    });

    it("says the explanation is not written yet and offers to ask for it only when somebody can write it", () => {
        const html = render();
        expect(html).toContain('data-testid="validate-note"');
        expect(html).not.toContain('data-testid="validate-explain-ask"');
    });

    it("folds the technical summary at first and keeps the size and the lines of GitHub in view", () => {
        const html = render();
        expect(html).toContain('data-testid="validate-tech-toggle"');
        expect(html).toContain('aria-expanded="false"');
        expect(html).not.toContain('id="validate-tech-body"');
        expect(html).toContain('data-testid="validate-size"');
        expect(html).toContain("+71");
        expect(html).toContain("−6");
    });

    it("opens the technical summary with the files, and a click on a file opens the review on it", () => {
        Tech.open = true;
        try {
            const html = render();
            expect(html).toContain('aria-expanded="true"');
            expect(html).toContain('id="validate-tech-body"');
            expect(html).toContain('data-testid="validate-file-0"');
            expect(html).toContain("server/invoices/invoice-pdf.ts");
            const without = render({ host: { showFile: undefined } });
            expect(without).not.toContain('data-testid="validate-file-0"');
            expect(without).toContain("server/invoices/invoice-pdf.ts");
        } finally {
            Tech.open = false;
        }
    });

    it("says GitHub did not answer when the facts could not be read, and still lets the developer go on", () => {
        const html = render({ v: { facts: undefined, factsFailed: true } });
        expect(html).toContain('data-testid="validate-step-explain"');
        expect(html).toContain('data-testid="validate-continue"');
    });

    it("holds the Assisted review of the Integration panel on the left of the footer, only where there is one", () => {
        const html = render();
        expect(html).toContain('data-testid="validate-assist"');
        expect(html).toContain("Assisted review");
        expect(render({ host: { assistedReview: undefined } })).not.toContain('data-testid="validate-assist"');
    });

    it("goes on with Continue and merges nothing", () => {
        const html = render();
        expect(html).toContain('data-testid="validate-continue"');
        expect(html).not.toContain('data-testid="validate-merge"');
    });

    it("is written in French too", () => {
        const html = render({ lang: "fr" });
        expect(html).toContain("Valider PR #415");
        expect(html).toContain("1. Explication");
        expect(html).toContain("Revue assistée");
        expect(html).toContain("Continuer");
    });
});

describe("the Merge (AC5)", () => {
    it("draws the branch joining its base, with one sentence that names both", () => {
        const html = render({ v: { step: "merge" } });
        expect(html).toContain('data-testid="validate-route"');
        expect(html).toContain("mt-vroute");
        expect(html).toContain('data-testid="validate-say"');
        expect(html).toContain("<b");
        expect(html).toContain("feature/414-pdf-logo");
        expect(html).toContain("develop");
    });

    it("offers the method with its sentence, and one checks line that unfolds to the list", () => {
        const html = render({ v: { step: "merge" } });
        expect(html).toContain('data-testid="validate-method"');
        expect(html).toContain('data-testid="validate-checks"');
        expect(html).toContain('data-testid="validate-checks-toggle"');
        expect(html).toContain('aria-expanded="false"');
    });

    it("shows the checks list at once when a check needs the developer", () => {
        const html = render({
            v: { step: "merge" },
            plan: plan({
                checks: [
                    { id: "open", state: "ok" },
                    { id: "ci", state: "fail", code: "failed", count: 1, names: ["build"] },
                ],
                canmerge: false,
                blocking: "ci",
            }),
        });
        expect(html).toContain('data-testid="validate-checks"');
        expect(html).toContain('aria-expanded="true"');
        expect(html).toContain('data-state="failed"');
    });

    it("asks for the developer's tick when the plan has warnings, and Merge waits for it", () => {
        const html = render({ v: { step: "merge" }, plan: plan({ warnings: ["unreviewed"] }) });
        expect(html).toContain('data-testid="validate-override"');
        expect(button(html, "validate-merge")).toContain('disabled=""');
        expect(html).not.toContain('checked=""');
        const ticked = render({ v: { step: "merge", override: true }, plan: plan({ warnings: ["unreviewed"] }) });
        expect(ticked).toContain('checked=""');
        expect(button(ticked, "validate-merge")).not.toContain('disabled=""');
    });

    it("says it merges when the CI is green and puts the PR in the queue", () => {
        const html = render({ v: { step: "merge" }, plan: plan({ canmerge: false, canqueue: true, queue: true }) });
        expect(html).toContain('data-testid="validate-whengreen"');
    });

    it("tells a pull request built on an open one, with its two ways out and no Merge", () => {
        const html = render({
            v: { step: "merge" },
            plan: plan({
                checks: [
                    { id: "open", state: "ok" },
                    { id: "stacked", state: "fail", code: "stacked", names: ["2939"], base: "develop" },
                ],
                stacked: [
                    {
                        number: 2939,
                        title: "The base",
                        url: "https://example.invalid/o/n/pull/2939",
                        headref: "fix/2939-base",
                        baseref: "develop",
                        headoid: "b".repeat(40),
                    },
                ],
                canmerge: false,
                blocking: "stacked",
            }),
        });
        expect(html).toContain('data-testid="validate-stacked"');
        expect(html).toContain('data-testid="validate-stacked-open"');
        expect(html).toContain('data-testid="validate-stacked-merge"');
        expect(html).not.toContain('data-testid="validate-merge"');
    });

    it("keeps Re-check and Back in the footer, and Merge as the only button that merges", () => {
        const html = render({ v: { step: "merge" } });
        expect(html).toContain('data-testid="validate-recheck"');
        expect(html).toContain('data-testid="validate-back"');
        expect(html).toContain('data-testid="validate-merge"');
        expect(html).not.toContain('data-testid="validate-continue"');
    });

    it("follows the merge once clicked: its state, Stop waiting, and the note that the window can close", () => {
        const html = render({
            v: { step: "merge" },
            merge: record("waitingci", { code: "waitingci", minutes: 2 }),
        });
        expect(html).toContain('data-testid="validate-merge-status"');
        expect(html).toContain('data-testid="validate-keep-going"');
        expect(html).toContain('data-testid="validate-cancel"');
        expect(html).not.toContain('data-testid="validate-method"');
        expect(html).not.toContain('data-testid="validate-merge"');
    });

    it("says a refused merge on new commits, with the way to review them", () => {
        const html = render({
            merge: record("refused", { refused: "headmoved", movedfrom: Head, movedto: "c".repeat(40) }),
            v: { step: "merge", plan: undefined },
        });
        expect(html).toContain('data-testid="validate-review-new"');
        expect(html).not.toContain('data-testid="validate-merge"');
    });

    it("shows what the plan could not read as an error, with the window still usable", () => {
        const html = render({ v: { step: "merge", plan: undefined, error: "gh: no answer" } });
        expect(html).toContain('data-testid="validate-error"');
    });

    it("leaves the route and its sentence to the Merge step: once merged, the Cleanup takes the window", () => {
        const html = render({ merge: record("merged", { endedat: 2 }), cleanup: cleanup() });
        expect(html).not.toContain('data-testid="validate-route"');
        expect(html).not.toContain('data-testid="validate-say"');
        expect(html).toContain('data-testid="validate-step-cleanup"');
    });
});

describe("the Cleanup (AC7, AC8, AC9)", () => {
    const merged = record("merged", { code: "merged", head: Head, endedat: 2 });

    it("shows four rows from waiting to done, and says the cleanup is over", () => {
        const html = render({ merge: merged, cleanup: cleanup() });
        for (const id of ["ticket", "folders", "trunk", "others"]) {
            expect(html).toContain(`data-testid="validate-row-${id}"`);
        }
        expect(html).toContain('data-heading="done"');
        expect(html).toContain('aria-live="polite"');
    });

    it("keeps the rows waiting while the cleanup runs", () => {
        const html = render({ merge: { ...merged, cleanuprunning: true }, cleanup: undefined });
        expect(html).toContain('data-testid="validate-step-cleanup"');
        expect(html).toContain('data-heading="running"');
    });

    it("keeps the buttons of a worktree the cleanup kept, and marks the step that needs the developer", () => {
        const html = render({
            merge: merged,
            cleanup: cleanup({
                "agent-worktree": {
                    id: "agent-worktree",
                    state: "skipped",
                    code: "kept",
                    path: "/w/414",
                    confirm: { sha: Head, changecount: 2, unpushed: 0, ignoredfilecount: 0 },
                } as ReviewCleanupStepResult,
            }),
        });
        expect(html).toContain('data-heading="needs"');
        expect(html).toContain('data-testid="validate-kept-actions"');
        expect(html).toContain('data-testid="validate-remove-agent-worktree"');
        expect(html).toContain('data-testid="validate-show-agent-worktree"');
    });

    it("keeps the paths, branches and commits under Show details, folded at first", () => {
        const html = render({ merge: merged, cleanup: cleanup() });
        expect(html).toContain('data-testid="validate-details-toggle"');
        expect(html).not.toContain('data-testid="validate-details"');
    });

    it("lets the window close while the cleanup goes on, and finishes with the merged footer", () => {
        const html = render({ merge: merged, cleanup: cleanup() });
        expect(html).toContain('data-testid="review-merged-done"');
    });
});

function queueRun(items: BatchItem[]): BatchRun {
    return {
        id: "r1",
        dir: Pr.dir,
        repo: Pr.repo,
        base: "develop",
        state: "running",
        current: 0,
        items,
        ciruns: 0,
        startedat: 1,
    };
}

function queueItem(over: Partial<BatchItem> = {}): BatchItem {
    return {
        number: 415,
        headref: Pr.headref,
        headoid: Head,
        valid: Head,
        title: "Put the logo on the PDF",
        method: "rebase",
        source: "validate",
        state: "queued",
        ...over,
    };
}

function withQueue(run: BatchRun | null, then: () => void) {
    const runs = BatchRuns.getInstance().runsAtom;
    const before = globalStore.get(runs);
    globalStore.set(runs, run == null ? {} : { [queueKey(Pr.dir, "develop")]: run });
    try {
        then();
    } finally {
        globalStore.set(runs, before);
    }
}

describe("what today's window did and the new one keeps (priority 1)", () => {
    it("waits in the merge queue: the PR's place, Withdraw and Close, the window can be closed", () => {
        withQueue(queueRun([queueItem()]), () => {
            const html = render({ v: { step: "explain" } });
            expect(html).toContain('data-step="merge"');
            expect(html).toContain('data-testid="validate-queued"');
            expect(html).toContain('data-testid="validate-withdraw"');
            expect(html).toContain('data-testid="validate-keep-going"');
            expect(html).not.toContain('data-testid="validate-merge"');
            expect(html).not.toContain('data-testid="validate-go-');
        });
    });

    it("holds a PR whose base a group merge runs into, and asks first from a Review tab", () => {
        const group = queueRun([queueItem({ number: 500, source: "batch", state: "merging", headref: "fix/500-x" })]);
        withQueue(group, () => {
            const row = render({ v: { step: "merge" } });
            expect(row).toContain('data-testid="validate-group-held"');
            expect(row).toContain('data-hold="held"');
            expect(row).toContain("Cancel");
            const inTab = render({ v: { step: "merge" }, host: { inTab: true } });
            expect(inTab).toContain("Wait for the run");
            expect(inTab).toContain("Merge anyway");
        });
    });

    it("says why Merge is disabled", () => {
        const html = render({
            v: { step: "merge" },
            plan: plan({ canmerge: false, blocking: "conflict", checks: [{ id: "conflict", state: "fail", code: "conflict", base: "develop" }] }),
        });
        expect(html).toContain('data-testid="validate-reason"');
        expect(html).toContain("Merge is disabled");
        expect(html).toContain("This branch and develop changed the same lines: it must be rebased first");
        expect(html).not.toContain("No conflict with the base");
    });

    it("says what to repair after a release merged without a merge commit", () => {
        const html = render({
            merge: record("merged", { release: "syncback", method: "squash", endedat: 2 }),
            cleanup: cleanup(),
            v: { result: true, plan: undefined },
        });
        expect(html).toContain('data-testid="validate-release-repair"');
    });

    it("names each other PR the merge put in conflict, with Open and Start an agent", () => {
        const html = render({
            merge: record("merged", { endedat: 2 }),
            cleanup: cleanup({
                "other-prs": {
                    id: "other-prs",
                    state: "done",
                    code: "otherprs",
                    base: "develop",
                    unaffected: 4,
                    conflicting: 1,
                    prs: [
                        {
                            number: 417,
                            branch: "feature/417-footer",
                            url: "https://example.invalid/exemple/atelier/pull/417",
                            title: "Add the page number",
                            state: "skipped",
                            flag: "needs-agent",
                        },
                        {
                            number: 418,
                            branch: "feature/418-header",
                            url: "https://example.invalid/exemple/atelier/pull/418",
                            title: "Add the header",
                            state: "skipped",
                            flag: "rebase-asked",
                            agent: "Camille",
                        },
                    ],
                } as ReviewCleanupStepResult,
            }),
        });
        expect(html).toContain('data-testid="validate-others-prs"');
        expect(html).toContain("#417");
        expect(html).toContain("#418");
        expect(html).toContain('data-testid="validate-others-start"');
        expect(html).toContain('data-testid="validate-others-open"');
        expect(html).toContain("Camille");
        expect(html).toContain('data-heading="needs"');
    });

    it("keeps Show the panel and Show in folder for a review folder the panels still hold, and Remove again for a leftover", () => {
        const html = render({
            merge: record("merged", { endedat: 2 }),
            cleanup: cleanup({
                "review-worktree": {
                    id: "review-worktree",
                    state: "skipped",
                    code: "inuse",
                    path: "/w/review-415",
                    panels: [{ blockid: "b1", tab: "Review" }],
                } as ReviewCleanupStepResult,
                "agent-worktree": {
                    id: "agent-worktree",
                    state: "skipped",
                    code: "leftover",
                    path: "/w/414",
                } as ReviewCleanupStepResult,
            }),
        });
        expect(html).toContain('data-testid="validate-kept-review-worktree"');
        expect(html).toContain('data-testid="validate-show-panel"');
        expect(html).toContain('data-testid="validate-show-review-worktree"');
        expect(html).toContain('data-testid="validate-remove-review-worktree"');
        expect(html).toContain('data-testid="validate-leftover-agent-worktree"');
        expect(html).toContain('data-testid="validate-remove-leftover-agent-worktree"');
    });

    it("tells the ticket row truthfully for a PR that delivers a part, several tickets, and no ticket", () => {
        const part = render({ merge: record("merged", { endedat: 2 }), cleanup: cleanup() });
        expect(part).toContain("Ticket #410 stays open");
        const none = render({
            merge: record("merged", { endedat: 2 }),
            cleanup: cleanup({ "ticket-close": { id: "ticket-close", state: "skipped", code: "noticket" } as ReviewCleanupStepResult }),
            v: { facts: facts({ tickets: [], closing: [], ticket: undefined }) },
        });
        expect(none).toContain('data-testid="validate-row-ticket"');
        expect(none).toContain("No ticket to close");
        expect(none).toContain("not linked to any ticket");
    });
});

describe("assistive technology and layout (AC10)", () => {
    it("announces the step and gives the window its name and its heading to focus", () => {
        const html = render();
        expect(html).toContain('role="dialog"');
        expect(html).toContain('aria-label="Validate PR #415"');
        expect(html).toContain('data-testid="validate-announce"');
        expect(html).toContain('role="status"');
        expect(html).toContain("tabindex=\"-1\"");
    });

    it("stacks the two columns of the Explanation on a narrow window and never scrolls sideways", () => {
        const html = render({
            v: {
                explanation: {
                    state: "ready",
                    lang: "en",
                    title: "Your logo shows on the PDFs",
                    goal: "Give the invoices your company's image.",
                    done: "The logo is placed at the top of every page.",
                },
            },
        });
        expect(html).toContain("@max-[520px]:grid-cols-1");
        expect(html).toContain("break-words");
        expect(html).toContain('data-testid="validate-done"');
    });

    it("moves with a duration that is a token, so reduced motion shows the state at once", () => {
        const css = readFileSync(join(__dirname, "review-validate.css"), "utf8");
        const durations = css.match(/transition[^;]*;/g) ?? [];
        expect(durations.length).toBeGreaterThan(0);
        for (const line of durations) {
            expect(line).not.toMatch(/\b\d+(\.\d+)?m?s\b/);
        }
        expect(css).toContain("var(--mt-duration-");
    });
});

describe("what the window does on the developer's clicks (AC3, AC6)", () => {
    it("merges only on the click on Merge: Continue and Back go to a step and read nothing", () => {
        Reads.merge.mockClear();
        Reads.plan.mockClear();
        Reads.facts.mockClear();
        const model = makeModel();
        model.setStep("merge");
        model.setStep("explain");
        model.setStep("merge");
        expect(globalStore.get(model.validateAtom).step).toBe("merge");
        expect(Reads.merge).not.toHaveBeenCalled();
        expect(Reads.plan).not.toHaveBeenCalled();
        expect(Reads.facts).not.toHaveBeenCalled();
    });

    it("has one place that starts a merge: the Merge button of the window", () => {
        const dir = __dirname;
        const calls: string[] = [];
        for (const name of readdirSync(dir)) {
            if (!/^review-(validate|stepper)[^.]*\.tsx?$/.test(name) || name.includes(".test.")) {
                continue;
            }
            const text = readFileSync(join(dir, name), "utf8");
            for (const line of text.split("\n")) {
                if (/\bmodel\.merge\(/.test(line) || /\bmodel\.mergeNow\(/.test(line)) {
                    calls.push(name);
                }
            }
        }
        expect(calls).toEqual(["review-validate.tsx"]);
        const text = readFileSync(join(dir, "review-validate.tsx"), "utf8");
        const at = text.indexOf("model.merge()");
        expect(text.slice(at, at + 400)).toContain('data-testid="validate-merge"');
    });

    it("reads the facts and the plan once when it opens, and never on a timer", async () => {
        Reads.plan.mockReset();
        Reads.facts.mockReset();
        Reads.plan.mockResolvedValue(plan());
        Reads.facts.mockResolvedValue(facts());
        const model = makeModel({ v: { open: false } });
        globalStore.set(model.validateAtom, { open: false, loading: false, override: false });
        await model.openValidate();
        await vi.waitFor(() => expect(globalStore.get(model.validateAtom).facts).toBeDefined());
        expect(Reads.plan).toHaveBeenCalledTimes(1);
        expect(Reads.facts).toHaveBeenCalledTimes(1);
        expect(Reads.merge).not.toHaveBeenCalled();
    });

    it("gives the window way to the review only when the Assisted review went on", async () => {
        const kept = makeModel({ host: { assistedReview: async () => false } });
        await kept.assistedReview();
        expect(globalStore.get(kept.validateAtom).open).toBe(true);
        const gone = makeModel({ host: { assistedReview: async () => true } });
        await gone.assistedReview();
        expect(globalStore.get(gone.validateAtom).open).toBe(false);
    });

    it("opens the review on a file and closes the window", async () => {
        const shown: string[] = [];
        const model = makeModel({
            host: {
                showFile: async (path) => {
                    shown.push(path);
                },
            },
        });
        await model.showFile("server/invoices/invoice-pdf.ts");
        expect(shown).toEqual(["server/invoices/invoice-pdf.ts"]);
        expect(globalStore.get(model.validateAtom).open).toBe(false);
    });

    it("comes back to a fresh plan on Validate again, on the Merge", async () => {
        Reads.plan.mockReset();
        Reads.facts.mockReset();
        Reads.plan.mockResolvedValue(plan());
        Reads.facts.mockResolvedValue(facts());
        const model = makeModel({ merge: record("refused", { refused: "check" }) });
        await model.openValidate("merge");
        expect(globalStore.get(model.validateAtom).step).toBe("merge");
    });
});
