// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The Integration panel's sections as the suite's folding blocks (#2641) on invented data: Needs you, In progress, Ready
// to merge, With the agents, then Upcoming, Leftovers to clean up and Recently merged, and in All projects the Notes block.
// The frame holds the real list (ReviewsList) over an answer made here, so every card, band, row and button is the
// product's own. ?lang=fr shows French, ?theme=light the light theme, ?w= the panel's width (600 by default), ?h= its height,
// ?fold=yours,ready folds those sections, ?batch=running|ended|stopped|cancelled|interrupted|queue|failed|pointer adds a
// merge queue run (#2753), ?report=merged|rebase|needalone|needstop|drafts the message that follows a merge (#2760,
// #3122; needstop next to ?batch=stopped is a rebase to hand over and a queue that stopped). The message
// leaves by itself once it has been in front of the reader for a while: hold the pointer over it to keep it.

import { globalStore } from "@/app/store/jotaiStore";
import { AgentStates } from "../../moltenterm-shell/agent-state-store";
import { I18nModel } from "../../moltenterm-shell/i18n/i18n";
import { sourceOf } from "../../moltenterm-shell/reviews/reviews-all-model";
import { AllNotesSection } from "../../moltenterm-shell/reviews/reviews-all-sections";
import { BatchRuns } from "../../moltenterm-shell/reviews/reviews-batch-client";
import type { BatchItem, BatchRun } from "../../moltenterm-shell/reviews/reviews-batch-model";
import { ReviewsAnswers } from "../../moltenterm-shell/reviews/reviews-client";
import type { ReviewCheck, ReviewPr, ReviewsAnswer } from "../../moltenterm-shell/reviews/reviews-model";
import type { MergeReport } from "../../moltenterm-shell/reviews/reviews-merge-report";
import { ReviewsFolds } from "../../moltenterm-shell/reviews/reviews-order-store";
import { OwnersFilter } from "../../moltenterm-shell/reviews/reviews-owners-filter";
import { MergeReports } from "../../moltenterm-shell/reviews/reviews-report-store";
import { UpcomingAnswers } from "../../moltenterm-shell/reviews/reviews-upcoming-client";
import { ReviewsList } from "../../moltenterm-shell/reviews/reviews-view";

import "../../moltenterm-shell/molten-button.css";
import "../../moltenterm-shell/moltenterm-shell.css";
import "../../moltenterm-shell/suite/button.css";

const params = new URLSearchParams(globalThis.location?.search);
const language = params.get("lang");
if (language) {
    I18nModel.getInstance().setLanguageSetting(language);
}
if (params.get("theme") === "light") {
    globalThis.document?.documentElement.classList.add("mt-light", "df-light");
}
const french = language === "fr";
const text = (en: string, fr: string) => (french ? fr : en);
const width = Number(params.get("w")) || 600;
const height = Number(params.get("h")) || 1500;

const Dir = "/atelier";
const Minute = 60_000;
const Hour = 60 * Minute;
const Now = Date.now();

function checks(pending = 0): ReviewCheck[] {
    const rtn: ReviewCheck[] = Array.from({ length: 9 }, (_, i) => ({
        name: `job ${i + 1}`,
        state: "success" as const,
    }));
    return rtn.map((c, i) => (i >= 9 - pending ? { ...c, state: "pending" as const } : c));
}

function ci(list: ReviewCheck[]): ReviewPr["ci"] {
    const count = (state: string) => list.filter((c) => c.state === state).length;
    return {
        state: count("pending") > 0 ? "pending" : "success",
        success: count("success"),
        failure: count("failure"),
        pending: count("pending"),
        checks: list,
    };
}

function pr(number: number, ticket: number, title: string, over: Partial<ReviewPr> = {}): ReviewPr {
    return {
        number,
        title: `[#${ticket}] ${title}`,
        url: `https://github.com/exemple/atelier/pull/${number}`,
        branch: `feature/${ticket}-work`,
        base: "develop",
        headoid: `h${number}`.padEnd(40, "0"),
        baseoid: "b".repeat(40),
        createdat: new Date(Now - 6 * Hour).toISOString(),
        updatedat: new Date(Now - 2 * Hour).toISOString(),
        ticket,
        tickettitle: title,
        merge: "clean",
        ci: ci(checks()),
        report: { state: "present" },
        unpublished: 0,
        ...over,
    };
}

const Titles = {
    export: text("Export the notes as Markdown", "Exporter les notes en Markdown"),
    sync: text("Sync the tags across devices", "Synchroniser les étiquettes entre appareils"),
    index: text("A faster search index", "Un index de recherche plus rapide"),
    drafts: text("Offline drafts", "Brouillons hors ligne"),
    reader: text("A dark mode for the reader", "Un mode sombre pour le lecteur"),
    sheet: text("The keyboard shortcut sheet", "La feuille des raccourcis clavier"),
    crash: text("Fix a crash on an empty notebook", "Corriger un plantage sur un carnet vide"),
};

const answer: ReviewsAnswer = {
    dir: Dir,
    state: "ok",
    repo: "exemple/atelier",
    url: "https://github.com/exemple/atelier",
    target: "develop",
    githubat: Now,
    ready: [
        pr(412, 412, Titles.export, {
            branch: "feature/412-export",
            reviewdecision: "CHANGES_REQUESTED",
            merge: "blocked",
            updatedat: new Date(Now - 2 * Hour).toISOString(),
            agents: [{ firstname: "Ada", agent: "claude", model: "claude-opus-5-5", effort: "high" }],
        }),
        pr(415, 415, Titles.index, {
            branch: "feature/415-index",
            ci: ci(checks(3)),
            agents: [{ firstname: "Grace", agent: "codex", model: "gpt-5", effort: "medium" }],
        }),
        pr(403, 403, Titles.drafts, {
            branch: "feature/403-offline",
            agents: [{ firstname: "Grace", agent: "codex", model: "gpt-5", effort: "medium" }],
        }),
    ],
    drafts: [
        pr(407, 407, Titles.sync, {
            branch: "feature/407-sync-tags",
            draft: true,
            reviewdecision: "CHANGES_REQUESTED",
            updatedat: new Date(Now - 26 * Hour).toISOString(),
            agents: [{ firstname: "Linus", agent: "claude", model: "claude-opus-5-5", effort: "high" }],
        }),
    ],
    merged: [
        {
            number: 401,
            title: Titles.reader,
            url: "https://github.com/exemple/atelier/pull/401",
            branch: "feature/398-dark",
            base: "develop",
            mergedat: new Date(Now - 3 * Hour).toISOString(),
            ships: "next",
        },
        {
            number: 398,
            title: Titles.crash,
            url: "https://github.com/exemple/atelier/pull/398",
            branch: "fix/397-crash",
            base: "develop",
            mergedat: new Date(Now - 26 * Hour).toISOString(),
            ships: "next",
        },
        {
            number: 396,
            title: Titles.sheet,
            url: "https://github.com/exemple/atelier/pull/396",
            branch: "feature/395-shortcuts",
            base: "develop",
            mergedat: new Date(Now - 80 * Hour).toISOString(),
            ships: "next",
        },
    ],
} as ReviewsAnswer;

function seed() {
    AgentStates.getInstance().apply(
        ["Ada", "Grace", "Linus"].map((firstname, i) => ({
            blockid: firstname.toLowerCase(),
            agent: i === 1 ? "codex" : "claude",
            agentname: i === 1 ? "Codex" : "Claude Code",
            firstname,
            state: i === 1 ? ("working" as const) : ("waiting" as const),
            since: Now - (10 + i) * Minute,
            started: Now - (40 + i) * Minute,
            model: i === 1 ? "gpt-5" : "claude-opus-5-5",
            modelname: i === 1 ? "gpt" : "opus",
            effort: "high",
            version: 1,
        }))
    );
    UpcomingAnswers.getInstance().store({
        dir: Dir,
        target: "develop",
        branches: [
            {
                branch: "feature/420-reader-fonts",
                ticket: 420,
                ahead: 3,
                commitat: Now - 40 * Minute,
                title: text("Fonts for the reader", "Polices pour le lecteur"),
            },
            {
                branch: "feature/421-export-pdf",
                ticket: 421,
                ahead: 1,
                commitat: Now - 5 * Hour,
                title: text("Export to PDF", "Exporter en PDF"),
            },
        ],
        agents: [
            {
                branch: "feature/420-reader-fonts",
                worktree: "/w/grace",
                kind: "panel" as const,
                blockid: "grace",
                agent: "codex",
                firstname: "Grace",
                started: Now - 40 * Minute,
            },
        ],
        leftovers: [
            {
                branch: "feature/390-old",
                pr: 390,
                title: text("An old search fix", "Un ancien correctif de recherche"),
                state: "merged" as const,
                local: true,
                remote: true,
            },
            {
                branch: "feature/391-old",
                pr: 391,
                title: text("The tag colours", "Les couleurs des étiquettes"),
                state: "merged" as const,
                local: true,
            },
        ],
        at: Now,
    });
}

function batchItem(number: number, state: BatchItem["state"], extra: Partial<BatchItem> = {}): BatchItem {
    return {
        number,
        headref: `feature/${number}-work`,
        headoid: `h${number}`.padEnd(40, "0"),
        title: text("A change of the group", "Un changement du groupe"),
        method: "merge",
        source: "batch",
        state,
        ...extra,
    };
}

// ?batch=running shows the banner of a group merge that runs; ?batch=ended, stopped, cancelled or interrupted the message
// that one leaves when it ended that way (#3122: the run is wavesrv's, the message is the merge report's); ?batch=queue a
// finished queue of validated PRs; ?batch=failed a queue of one PR that GitHub would not merge; ?batch=pointer the
// one-line pointer a finished, hidden group merge leaves while its agent's session is open.
function seedBatch(kind: string | null) {
    const base = {
        id: "preview-batch",
        dir: Dir,
        repo: "exemple/atelier",
        base: "develop",
        method: "merge",
        ciruns: 1,
        agent: "claude",
        agentname: "Claude Code",
        blockid: "ada",
        startedat: Now - 20 * Minute,
    };
    const ended = { ...base, state: "done" as const, current: -1, endedat: Now - 2 * Minute };
    const stopped = (number: number, reason: BatchItem["reason"], extra: Partial<BatchItem> = {}) =>
        batchItem(number, "stopped", { reason, ...extra });
    const runs: Record<string, BatchRun> = {
        running: {
            ...base,
            state: "running",
            current: 1,
            items: [
                batchItem(403, "merged", { endedat: Now - 8 * Minute }),
                batchItem(415, "rebasing", { rebases: 1, startedat: Now - 5 * Minute }),
                batchItem(412, "queued"),
            ],
        },
        ended: { ...ended, items: [batchItem(415, "merged"), batchItem(412, "merged")] },
        stopped: {
            ...ended,
            items: [
                batchItem(415, "merged"),
                stopped(412, "failing", { names: ["e2e"] }),
                batchItem(403, "skipped", { reason: "notreached" }),
            ],
        },
        cancelled: {
            ...ended,
            state: "cancelled",
            items: [
                batchItem(415, "merged"),
                batchItem(412, "skipped", { reason: "cancelled" }),
                batchItem(403, "skipped", { reason: "cancelled" }),
            ],
        },
        interrupted: {
            ...ended,
            state: "interrupted",
            items: [
                batchItem(415, "merged"),
                batchItem(412, "skipped", { reason: "interrupted" }),
                batchItem(403, "skipped", { reason: "interrupted" }),
            ],
        },
        queue: {
            ...ended,
            items: [
                batchItem(415, "merged", { source: "validate" }),
                batchItem(412, "merged", { source: "validate" }),
                batchItem(403, "merged", { source: "validate" }),
            ],
        },
        failed: { ...ended, items: [stopped(412, "blocked", { source: "validate" })] },
        pointer: {
            ...ended,
            dismissed: true,
            items: [batchItem(415, "merged"), batchItem(412, "merged")],
        },
    };
    const run = runs[kind ?? ""];
    if (run != null) {
        BatchRuns.getInstance().store(Dir, "develop", run);
    }
}

// ?report=merged a PR merged on its own, ?report=rebase a merge that leaves a PR to rebase, ?report=needalone the same
// rebase found after the message of the merge was read (the need alone, without the merge), ?report=needstop a rebase
// to hand over for a PR the queue of ?batch=stopped did not reach, ?report=drafts a merge that leaves a draft in
// conflict: the reports that GitHub's list gives (the others come from ?batch=).
function seedReport(kind: string | null) {
    const rebase = { number: 412, after: 415, paths: ["src/export.ts"], pathcount: 1 };
    const draft = { number: 407, after: 415, paths: ["src/tags.ts"], pathcount: 1 };
    const report = (extra: Partial<MergeReport>): MergeReport => ({
        merged: [415],
        needs: [],
        drafts: [],
        read: answer.githubat ?? 0,
        ids: { 415: 415, 412: 412, 407: 407 },
        titles: { 415: Titles.index },
        base: "develop",
        seq: 1,
        ...extra,
    });
    const reports: Record<string, MergeReport> = {
        merged: report({}),
        rebase: report({ needs: [rebase] }),
        needalone: report({ merged: [], needs: [rebase], titles: {} }),
        needstop: report({ needs: [{ ...rebase, number: 403 }] }),
        drafts: report({ merged: [415, 403], drafts: [draft], titles: {} }),
    };
    const seeded = reports[kind ?? ""];
    const inConflict = new Set(
        kind === "rebase" || kind === "needalone" ? [412] : kind === "needstop" ? [403] : kind === "drafts" ? [407] : []
    );
    for (const listed of [...answer.ready, ...answer.drafts]) {
        if (inConflict.has(listed.number)) {
            listed.merge = "conflicts";
        }
    }
    if (seeded != null) {
        globalStore.set(MergeReports.getInstance().reportsAtom, { [Dir]: seeded });
    }
}

for (const turn of (params.get("fold") ?? "").split(",").filter(Boolean)) {
    ReviewsFolds.getInstance().set(turn as never, false);
}
seed();
seedBatch(params.get("batch"));
seedReport(params.get("report"));
ReviewsAnswers.getInstance().store(answer);

const filter = new OwnersFilter("preview-reviews-sections");

const NotesSources = [
    sourceOf(
        { id: "p1", type: "Desktop", dir: Dir, branch: "" },
        {
            answer,
            notes: {
                repo: "exemple/atelier",
                notes: [
                    {
                        id: "a",
                        title: text(
                            "Why the index is rebuilt in the background",
                            "Pourquoi l'index est reconstruit en arrière-plan"
                        ),
                        explanationid: "a",
                        markdown: "text",
                        pr: { number: 415, title: Titles.index },
                        keptat: Now - 5 * Hour,
                    },
                    {
                        id: "b",
                        title: text("How the tags merge", "Comment les étiquettes fusionnent"),
                        explanationid: "b",
                        markdown: "text",
                        pr: { number: 407, title: Titles.sync },
                        keptat: Now - 30 * Hour,
                    },
                ],
            },
        }
    ),
];

export function ReviewsSectionsPreview() {
    return (
        <div className="flex flex-col gap-6 p-4" data-testid="reviews-sections-preview">
            <div
                className="flex flex-col overflow-hidden rounded-6 border border-border bg-[var(--mt-surface-1)]"
                style={{ width, height }}
                data-testid="reviews-sections-frame"
            >
                <div className="flex h-8 items-center gap-2 border-b border-border px-2.5 text-12 text-secondary">
                    <b className="font-medium text-primary">{text("Integration", "Intégration")}</b>
                    <span className="text-muted">· atelier</span>
                </div>
                <ReviewsList dir={Dir} answer={answer} blockId="preview-reviews-sections" filter={filter} />
            </div>
            <div
                className="df-tile-room flex flex-col overflow-hidden rounded-6 border border-border pb-4"
                style={{ width }}
                data-testid="reviews-sections-notes"
            >
                <AllNotesSection
                    sources={NotesSources}
                    blockId="preview-reviews-sections"
                    ask={null}
                    marks={{ place: false, onChoose: () => {} }}
                />
            </div>
        </div>
    );
}
