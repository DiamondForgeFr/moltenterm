// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Invented data and a renderer for the Validate window's tests (FR-REV-038): a PR, its plan, a merge, a cleanup, and the
// window drawn on them as static markup. A test file that uses it mocks react-dom's createPortal and
// ./review-validate-prefs first (vi.mock is hoisted per file), as review-validate-window.test.tsx does.

import { globalStore } from "@/app/store/jotaiStore";
import { atom, PrimitiveAtom, Provider } from "jotai";
import { renderToStaticMarkup } from "react-dom/server";
import { vi } from "vitest";
import { I18nModel } from "../i18n/i18n";
import { BatchRuns, queueKey } from "../reviews/reviews-batch-client";
import type { BatchItem, BatchRun } from "../reviews/reviews-batch-model";
import type { ReviewCleanupResult, ReviewCleanupStepResult } from "./review-cleanup";
import type { ReviewMergeCheck, ReviewMergePlan, ReviewMergeRecord, ReviewPrInfo, ReviewState } from "./review-client";
import type { ExplainFacts, ExplainTicket } from "./review-explain-facts";
import { ValidateSheet } from "./review-validate";
import { ReviewValidateHost, ReviewValidateModel, ReviewValidateState } from "./review-validate-model";

export const Head = "a".repeat(40);

export const Pr: ReviewPrInfo = {
    dir: "/projects/atelier",
    repo: "exemple/atelier",
    number: 415,
    title: "Put the logo on the PDF",
    headref: "feature/414-pdf-logo",
    baseref: "develop",
};

export const OkChecks: ReviewMergeCheck[] = [
    { id: "open", state: "ok" },
    { id: "ci", state: "ok", code: "passed", count: 3 },
    { id: "conflict", state: "ok", base: "develop" },
];

export function plan(over: Partial<ReviewMergePlan> = {}): ReviewMergePlan {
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
        checks: OkChecks,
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

export function record(state: ReviewMergeRecord["state"], over: Partial<ReviewMergeRecord> = {}): ReviewMergeRecord {
    return { planid: "p1", method: "rebase", planhead: Head, state, startedat: 1, ...over };
}

export function cleanup(over: Record<string, ReviewCleanupStepResult> = {}): ReviewCleanupResult {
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

export function facts(over: Partial<ExplainFacts> = {}): ExplainFacts {
    const ticket: ExplainTicket = { number: 414, title: "PDF logo", state: "open", type: "sf-task", closes: true };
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
        top: [{ path: "server/invoices/invoice-pdf.ts", additions: 24, deletions: 5 }],
        closing: [414],
        ticket: 414,
        tickets: [ticket],
        ticketsread: true,
        ...over,
    };
}

export type Setup = {
    v?: Partial<ReviewValidateState>;
    merge?: ReviewMergeRecord;
    cleanup?: ReviewCleanupResult;
    host?: Partial<ReviewValidateHost>;
    plan?: ReviewMergePlan | null;
    lang?: "en" | "fr";
};

export function makeModel(s: Setup = {}) {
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

export function render(s: Setup = {}): string {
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
export function button(html: string, id: string): string {
    return html.match(new RegExp(`<button[^>]*data-testid="${id}"[^>]*>`))?.[0] ?? "";
}

export function queueRun(items: BatchItem[]): BatchRun {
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

export function queueItem(over: Partial<BatchItem> = {}): BatchItem {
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

export function withQueue(run: BatchRun | null, then: () => void) {
    const runs = BatchRuns.getInstance().runsAtom;
    const before = globalStore.get(runs);
    globalStore.set(runs, run == null ? {} : { [queueKey(Pr.dir, "develop")]: run });
    try {
        then();
    } finally {
        globalStore.set(runs, before);
    }
}

export const ConflictChecks: ReviewMergeCheck[] = [
    { id: "open", state: "ok" },
    { id: "conflict", state: "fail", code: "conflicting", base: "develop" },
];

export function conflictPlan(over: Partial<ReviewMergePlan> = {}): ReviewMergePlan {
    return plan({ canmerge: false, blocking: "conflict", checks: ConflictChecks, ...over });
}

export function stackedPlan(): ReviewMergePlan {
    return plan({
        canmerge: false,
        blocking: "stacked",
        checks: [{ id: "stacked", state: "fail", code: "stacked", names: ["2939"], base: "develop" }],
        stacked: [{ number: 2939, headref: "fix/2939-base", baseref: "develop", headoid: "b".repeat(40) }],
    });
}

export function rebaseHost(
    asked: { name?: string; queued?: boolean } | null = null,
    available = true
): Partial<ReviewValidateHost> {
    return { rebase: { ask: async () => null, asked: () => asked, available: () => available } };
}
