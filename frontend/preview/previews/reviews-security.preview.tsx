// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The Integration panel's security fix block and its cards (FR-REV-036 AC17, #2591) on invented data, the four steps of
// the validated mockup of #2511: ?step=1 the first-time ask, 2 the fix at work, 3 ready to merge, 4 after the merge.
// ?lang=fr shows them in French. The frame holds the real list (ReviewsList) over an answer made here, so every card,
// tag, fact and button is the product's own. #2712: ?step=5 is the afternoon of 2026-11-30 (a security fix at work, a pull
// request green only because its scan was skipped, one blocked by the advisory alone and the fix's own), ?step=6 the same
// once the fix is ready to merge. ?theme=light shows the light theme.
// #2748, the advisories by dependency: ?step=7 is a fix at work for 17 advisories on one package, ?step=8 the ask for two
// dependencies, ?step=9 the same two once the fix is ready. ?open=tar (or ?open=all) unfolds that dependency's row, ?w=340
// narrows the frame to the panel's narrowest width.

import { useEffect } from "react";
import { AgentStates } from "../../moltenterm-shell/agent-state-store";
import { I18nModel } from "../../moltenterm-shell/i18n/i18n";
import { ReviewsAnswers } from "../../moltenterm-shell/reviews/reviews-client";
import type { ReviewCheck, ReviewPr, ReviewsAnswer } from "../../moltenterm-shell/reviews/reviews-model";
import { OwnersFilter } from "../../moltenterm-shell/reviews/reviews-owners-filter";
import type { SecurityBlock } from "../../moltenterm-shell/reviews/reviews-security-model";
import { UpcomingAnswers } from "../../moltenterm-shell/reviews/reviews-upcoming-client";
import { ReviewsList } from "../../moltenterm-shell/reviews/reviews-view";
import type { SecurityFix } from "../../moltenterm-shell/reviews/security-fix-model";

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
const step = Math.min(9, Math.max(1, Number(params.get("step") ?? "1") || 1));
// ?h= is the frame's height, for a capture of the whole list, ?w= its width.
const height = Number(params.get("h")) || 860;
const width = Number(params.get("w")) || 600;
const openRow = params.get("open") ?? "";

const Dir = "/atelier";
const Minute = 60_000;
const Now = Date.now();
const Scan = "Scan dependencies";
const Workflow = "Dependency security";

function checks(failedScan: boolean, pending = 0): ReviewCheck[] {
    const rtn: ReviewCheck[] = Array.from({ length: 13 }, (_, i) => ({
        name: `job ${i + 1}`,
        state: "success" as const,
    }));
    if (pending > 0) {
        return [
            ...rtn.slice(0, 13 - pending).map((c) => ({ ...c })),
            ...rtn.slice(13 - pending).map((c) => ({ ...c, state: "pending" as const })),
            { name: Scan, state: "pending" as const, workflow: Workflow },
        ];
    }
    return [
        ...rtn,
        { name: Scan, state: failedScan ? ("failure" as const) : ("success" as const), workflow: Workflow, runid: 91 },
    ];
}

function ci(list: ReviewCheck[]): ReviewPr["ci"] {
    const count = (state: string) => list.filter((c) => c.state === state).length;
    const failure = count("failure");
    const pending = count("pending");
    return {
        state: failure > 0 ? "failure" : pending > 0 ? "pending" : "success",
        success: count("success"),
        failure,
        pending,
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
        createdat: new Date(Now - 5 * 60 * Minute).toISOString(),
        updatedat: new Date(Now - 2 * Minute).toISOString(),
        ticket,
        tickettitle: title,
        merge: "clean",
        ci: ci(checks(false)),
        report: { state: "present" },
        unpublished: 0,
        ...over,
    };
}

const BlockedBy = (over: Partial<ReviewPr> = {}) => ({
    merge: "failing" as const,
    ci: ci(checks(true)),
    securityblock: "aaaaaaaaaaaaaaaa",
    ...over,
});

const Advisories: SecurityBlock["advisories"] = [
    { id: "GO-2026-9101", ecosystem: "Go", package: "go.exemple.io/telemetrie", version: "1.4.0", fixed: "1.7.0" },
    { id: "GO-2026-9102", ecosystem: "Go", package: "github.com/exemple/websocket", version: "1.5.3", fixed: "1.5.4" },
    { id: "GHSA-xxxx-0000-yyyy", ecosystem: "npm", package: "exemple-parser", version: "2.1.0", fixed: "2.1.3" },
];

const Block: SecurityBlock = {
    fingerprint: "aaaaaaaaaaaaaaaa",
    check: "Dependency security / Scan dependencies",
    origin: "declared",
    source: "report",
    advisories: Advisories,
    trunkfailing: true,
    shared: true,
    prs: [4102, 4105, 4107].map((number) => ({ number, checks: [Scan], shared: true, reasons: ["trunk" as const] })),
};

// #2748: 17 advisories on tar 7.5.22, one update. Ids, summaries and dates are invented.
const TarRows: [string, string, string, string, string][] = [
    [
        "GHSA-7q4m-x2vr-9hcf",
        "high",
        "2026-11-24",
        "7.5.24",
        "Crafted hardlink entries can write files outside the extraction folder",
    ],
    [
        "GHSA-c3wp-5m8j-q6rx",
        "high",
        "2026-11-18",
        "7.5.23",
        "Symbolic link chains escape the target folder on case-insensitive file systems",
    ],
    [
        "GHSA-h9xf-2qvm-4wc7",
        "high",
        "2026-10-30",
        "7.5.23",
        "Two entries whose names fold to the same Unicode path race onto one file",
    ],
    [
        "GHSA-m2rc-8vjq-x5hp",
        "moderate",
        "2026-11-21",
        "7.5.24",
        "A long PAX header holds the parser in a loop for minutes",
    ],
    [
        "GHSA-q8wv-4cxm-r7jf",
        "moderate",
        "2026-11-12",
        "7.5.23",
        "File modes from the archive are kept when the umask option is set",
    ],
    [
        "GHSA-r5jh-9p2x-mw3c",
        "moderate",
        "2026-11-05",
        "7.5.23",
        "A truncated gzip stream is reported as a complete archive",
    ],
    [
        "GHSA-v3qp-6hfx-2m9w",
        "moderate",
        "2026-10-28",
        "7.5.23",
        "Absolute paths are not stripped from entries with a drive letter",
    ],
    [
        "GHSA-w6xc-3rjm-p8qv",
        "moderate",
        "2026-10-21",
        "7.5.23",
        "The strip option counts empty path segments, so files land one level up",
    ],
    [
        "GHSA-x2fq-7wvh-c4rm",
        "moderate",
        "2026-10-14",
        "7.5.23",
        "Ownership of extracted files follows the archive when run as a service",
    ],
    [
        "GHSA-f4mv-q9cw-6xrh",
        "moderate",
        "2026-10-09",
        "7.5.23",
        "Sparse file entries can claim more disk space than the archive holds",
    ],
    [
        "GHSA-g7rx-2hqp-m5wc",
        "moderate",
        "2026-10-02",
        "7.5.23",
        "A directory entry replaces a symbolic link already on disk",
    ],
    [
        "GHSA-j9cw-5vmq-r2xf",
        "moderate",
        "2026-09-26",
        "7.5.23",
        "Extended attributes from the archive are written without a filter",
    ],
    [
        "GHSA-p3hv-8xfr-q6mw",
        "low",
        "2026-11-02",
        "7.5.23",
        "Warnings print raw entry names, control characters included",
    ],
    ["GHSA-r8mq-4wcx-h2vp", "low", "2026-10-19", "7.5.23", "Modification times far in the future are kept as they are"],
    [
        "GHSA-c6xw-9qrf-m3hj",
        "low",
        "2026-10-07",
        "7.5.23",
        "The list command follows a hardlink to a file outside the archive",
    ],
    [
        "GHSA-h2vf-7mpx-q9wr",
        "low",
        "2026-09-30",
        "7.5.23",
        "A zero-length entry name is accepted and maps to the current folder",
    ],
    ["GHSA-m5qr-3cxw-v8hf", "low", "2026-09-17", "7.5.23", "Very deep paths exhaust the stack on old Node releases"],
];

const TarAdvisories: SecurityBlock["advisories"] = TarRows.map(([id, severity, published, fixed, summary]) => ({
    id,
    ecosystem: "npm",
    package: "tar",
    version: "7.5.22",
    fixed,
    severity,
    summary,
    published,
    surface: "shipped-runtime" as const,
}));

const MarkdownItAdvisory: SecurityBlock["advisories"][number] = {
    id: "GHSA-9wqm-c2xr-f5hv",
    ecosystem: "npm",
    package: "markdown-it",
    version: "14.1.0",
    fixed: "14.1.1",
    severity: "moderate",
    summary: "A crafted link reference makes rendering quadratic in the input length",
    published: "2026-11-10",
    surface: "docs-only",
};

const TarBlock: SecurityBlock = { ...Block, advisories: TarAdvisories };
const TwoBlock: SecurityBlock = {
    ...Block,
    advisories: [TarAdvisories[0], TarAdvisories[1], TarAdvisories[3], MarkdownItAdvisory],
};

const Titles = {
    export: text("Shortcuts: export the list", "Raccourcis : exporter la liste"),
    folders: text("Files: folders sorted first", "Fichiers : tri des dossiers en premier"),
    favicon: text("Browser: favicon of single pages", "Navigateur : favicon des pages uniques"),
    sessions: text("Sessions: resume the last one opened", "Sessions : reprendre la dernière ouverte"),
    tabs: text("Tabs: drag to another window", "Onglets : glisser vers une autre fenêtre"),
    fix: text("Security advisories on 3 dependencies", "Avis de sécurité sur 3 dépendances"),
};

const FixBranch = "fix/4109-avis-dependances";
const FixIds = Advisories.map((a) => a.id);

function fixAt(state: SecurityFix["state"], over: Partial<SecurityFix> = {}): SecurityFix {
    return {
        fingerprint: Block.fingerprint,
        ids: FixIds,
        dir: Dir,
        state,
        auto: true,
        ticket: 4109,
        pr: 4110,
        prurl: "https://github.com/exemple/atelier/pull/4110",
        branch: FixBranch,
        trunk: "develop",
        agent: "claude",
        agentname: "Lucie",
        blockid: "lucie",
        resolution: "bump",
        startedat: Now - 6 * Minute,
        updatedat: Now - Minute,
        ...over,
    };
}

// #2712: the scenario of 2026-11-30, one run of the project's CI per pull request. The scan fails first and the required
// gate, which fails as soon as a job it requires fails, right after it; on #2704 the scan was skipped.
const AdvisoryId = "GHSA-g84c-rxfj-3j2c";
const AfternoonBlock: SecurityBlock = {
    fingerprint: "g84c",
    check: `${Workflow} / ${Scan}`,
    origin: "declared",
    source: "report",
    advisories: [
        { id: AdvisoryId, ecosystem: "npm", package: "webpack-dev-middleware", version: "7.4.5", fixed: "7.4.6" },
    ],
    trunkfailing: true,
    shared: true,
    prs: [{ number: 2706, checks: [`${Workflow} / ${Scan}`], shared: true, reasons: ["trunk"] }],
};
const AfternoonJobs = ["Affected tests", "Backend", "CLA", "Frontend", "Perf budgets", "Quick checks", "sync-review"];

function afternoonChecks(scan: "failure" | "neutral" | "success", pending = 0): ReviewCheck[] {
    const end = (minutes: number) => new Date(Now - minutes * Minute).toISOString();
    const jobs: ReviewCheck[] = AfternoonJobs.map((name, i) => ({
        name,
        state: i >= AfternoonJobs.length - pending ? ("pending" as const) : ("success" as const),
        runid: 7001,
        completedat: i >= AfternoonJobs.length - pending ? undefined : end(20),
        startedat: end(32),
    }));
    const gate = scan === "failure" ? "failure" : pending > 0 ? "pending" : "success";
    return [
        { name: `${Workflow} / ${Scan}`, state: scan, runid: 7001, completedat: end(30), startedat: end(32) },
        { name: "Required gate", state: gate, runid: 7001, completedat: gate === "pending" ? undefined : end(29) },
        ...jobs,
    ];
}

function afternoonAnswer(base: Omit<ReviewsAnswer, "ready" | "drafts">, fixReady: boolean): ReviewsAnswer {
    const fixPr = pr(
        2711,
        2710,
        text("Security: advisory in webpack-dev-middleware", "Sécurité : avis dans webpack-dev-middleware"),
        {
            branch: "fix/2710-webpack-dev-middleware",
            ci: ci(afternoonChecks("success", fixReady ? 0 : 3)),
        }
    );
    return {
        ...base,
        ready: [
            pr(2704, 2701, text("Terminal: keep long pasted lines", "Terminal : garder les longues lignes collées"), {
                branch: "fix/2701-long-lines",
                ci: ci(afternoonChecks("neutral")),
            }),
            pr(2706, 2700, text("Files: folder sizes in the list", "Fichiers : taille des dossiers dans la liste"), {
                branch: "fix/2700-folder-sizes",
                merge: "blocked",
                mergestate: "BLOCKED",
                ci: ci(afternoonChecks("failure")),
                securityblock: "g84c",
            }),
            fixPr,
        ],
        drafts: [],
        securityblocks: [AfternoonBlock],
        securityfixes: [
            fixAt(fixReady ? "ready" : "working", {
                fingerprint: "g84c",
                ids: [AdvisoryId],
                ticket: 2710,
                pr: 2711,
                prurl: "https://github.com/exemple/atelier/pull/2711",
                branch: "fix/2710-webpack-dev-middleware",
                startedat: Now - 22 * Minute,
                ...(fixReady ? { unblocks: [2706] } : {}),
            }),
        ],
    };
}

function answerOf(which: number): ReviewsAnswer {
    const exportPr = pr(4100, 4096, Titles.export, {
        reviewdecision: "CHANGES_REQUESTED",
        merge: "blocked",
        branch: "feature/4096-export",
    });
    const tabs = pr(4099, 4095, Titles.tabs, { branch: "feature/4095-tabs" });
    const folders = pr(4102, 4098, Titles.folders, { ...BlockedBy(), branch: "feature/4098-folders" });
    const favicon = pr(4105, 4103, Titles.favicon, {
        ...BlockedBy(),
        branch: "feature/4103-favicon",
        report: { state: "missing" },
    });
    const sessions = pr(4107, 4106, Titles.sessions, { ...BlockedBy(), branch: "feature/4106-sessions" });
    const base = {
        dir: Dir,
        state: "ok" as const,
        repo: "exemple/atelier",
        url: "https://github.com/exemple/atelier",
        target: "develop",
        githubat: Now,
    };
    if (which === 5 || which === 6) {
        return afternoonAnswer(base, which === 6);
    }
    if (which === 7) {
        const draft = pr(4110, 4109, Titles.fix, {
            draft: true,
            branch: FixBranch,
            report: { state: "missing" },
            ci: ci(checks(false, 2)),
        });
        return {
            ...base,
            ready: [exportPr, folders, favicon, sessions, tabs],
            drafts: [draft],
            securityblocks: [TarBlock],
            securityfixes: [fixAt("working", { ids: TarAdvisories.map((a) => a.id) })],
        };
    }
    if (which === 8) {
        return {
            ...base,
            ready: [exportPr, folders, favicon, sessions, tabs],
            drafts: [],
            securityblocks: [TwoBlock],
            securityfixes: [],
        };
    }
    if (which === 9) {
        const ready = pr(4110, 4109, Titles.fix, { branch: FixBranch });
        return {
            ...base,
            ready: [exportPr, ready, folders, favicon, sessions, tabs],
            drafts: [],
            securityblocks: [TwoBlock],
            securityfixes: [fixAt("ready", { ids: TwoBlock.advisories.map((a) => a.id) })],
        };
    }
    if (which === 1) {
        return {
            ...base,
            ready: [exportPr, folders, favicon, sessions, tabs],
            drafts: [],
            securityblocks: [Block],
            securityfixes: [],
        };
    }
    if (which === 2) {
        const draft = pr(4110, 4109, Titles.fix, {
            draft: true,
            branch: FixBranch,
            report: { state: "missing" },
            ci: ci(checks(false, 2)),
        });
        return {
            ...base,
            ready: [exportPr, folders, favicon, sessions, tabs],
            drafts: [draft],
            securityblocks: [Block],
            securityfixes: [fixAt("working")],
        };
    }
    if (which === 3) {
        const ready = pr(4110, 4109, Titles.fix, { branch: FixBranch });
        return {
            ...base,
            ready: [exportPr, ready, folders, favicon, sessions, tabs],
            drafts: [],
            securityblocks: [Block],
            securityfixes: [fixAt("ready")],
        };
    }
    const running = pr(4102, 4098, Titles.folders, { branch: "feature/4098-folders", ci: ci(checks(false, 5)) });
    const green = pr(4107, 4106, Titles.sessions, { branch: "feature/4106-sessions" });
    const handed = pr(4105, 4103, Titles.favicon, {
        branch: "feature/4103-favicon",
        report: { state: "missing" },
        ci: ci(checks(false)),
    });
    return {
        ...base,
        ready: [exportPr, running, handed, green, tabs],
        drafts: [],
        securityblocks: [],
        securityfixes: [
            fixAt("merged", {
                mergedat: Now - Minute,
                unblocks: [4102, 4105, 4107],
                unblockedat: Now - Minute / 2,
                unblocked: [
                    { pr: 4102, outcome: "updated" },
                    { pr: 4105, outcome: "handed", agent: "Bastien" },
                    { pr: 4107, outcome: "updated" },
                ],
            }),
        ],
    };
}

// Lucie works on the fix's branch while it is a draft; Bastien works on the favicon branch from the second step on.
function seedAgents() {
    const agents = AgentStates.getInstance();
    agents.apply([
        {
            blockid: "lucie",
            agent: "claude",
            agentname: "Claude Code",
            firstname: "Lucie",
            state: "working",
            since: Now - 6 * Minute,
            started: Now - 6 * Minute,
            model: "claude-opus-5-5",
            modelname: "opus",
            effort: "high",
            version: 1,
        },
        {
            blockid: "bastien",
            agent: "codex",
            agentname: "Codex",
            firstname: "Bastien",
            state: "working",
            since: Now - 14 * Minute,
            started: Now - 14 * Minute,
            model: "gpt-5",
            modelname: "gpt",
            effort: "medium",
            version: 1,
        },
    ]);
    UpcomingAnswers.getInstance().store({
        dir: Dir,
        branches: [],
        agents: [
            ...(step === 2 || step === 7
                ? [
                      {
                          branch: FixBranch,
                          worktree: "/w/lucie",
                          kind: "panel" as const,
                          blockid: "lucie",
                          agent: "claude",
                          firstname: "Lucie",
                          started: Now - 6 * Minute,
                      },
                  ]
                : []),
            ...(step >= 2 && step <= 4
                ? [
                      {
                          branch: "feature/4103-favicon",
                          worktree: "/w/bastien",
                          kind: "panel" as const,
                          blockid: "bastien",
                          agent: "codex",
                          firstname: "Bastien",
                          started: Now - 14 * Minute,
                      },
                  ]
                : []),
        ],
        at: Now,
    });
}

const answer = answerOf(step);
seedAgents();
ReviewsAnswers.getInstance().store(answer);

const filter = new OwnersFilter("preview-reviews");

// ?open= opens the named dependency's row (or every row) as a click would. The list is drawn a moment after the page and may
// be drawn again, so a row that is still folded is clicked until it is open, and nothing is clicked once it is.
function openWantedRows() {
    for (const row of document.querySelectorAll<HTMLElement>('[data-testid="reviews-security-fix-dep"]')) {
        if (openRow !== "all" && row.dataset.package !== openRow) {
            continue;
        }
        const toggle = row.querySelector("button");
        if (toggle?.getAttribute("aria-expanded") === "false") {
            toggle.click();
        }
    }
}

export function ReviewsSecurityPreview() {
    useEffect(() => {
        if (openRow === "") {
            return;
        }
        let ticks = 0;
        const timer = setInterval(() => {
            openWantedRows();
            if (++ticks >= 12) {
                clearInterval(timer);
            }
        }, 400);
        return () => clearInterval(timer);
    }, []);
    return (
        <div className="p-4" data-testid="reviews-security-preview">
            <div
                className="flex flex-col overflow-hidden rounded-6 border border-border bg-[var(--mt-surface-1)]"
                style={{ width, height }}
            >
                <div className="flex h-8 items-center gap-2 border-b border-border px-2.5 text-12 text-secondary">
                    <b className="font-medium text-primary">{text("Integration", "Intégration")}</b>
                    <span className="text-muted">· atelier</span>
                    <span className="ml-auto text-11 text-muted">
                        {text("into", "vers")} <code>develop</code>
                    </span>
                </div>
                <ReviewsList dir={Dir} answer={answer} blockId="preview-reviews" filter={filter} />
            </div>
        </div>
    );
}
