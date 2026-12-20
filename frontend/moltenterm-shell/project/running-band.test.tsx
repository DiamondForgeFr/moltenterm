// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { CiJobRecord, CiState } from "../mission/ci-model";
import { PipelineDef, RunRecord } from "../mission/mission-model";
import { ReleaseFacts, releaseRun } from "../mission/release-run";
import { ReleaseFollow } from "../mission/release-run-panel";
import { NowCard, StepsHint } from "./overview-cards";
import { ProjectCardProps } from "./project-context";
import { RunningBand } from "./running-band";
import { RunningBandView } from "./running-band-view";

const Started = Date.now() - 3 * 60_000;

function build(extra: Partial<RunRecord> = {}): RunRecord {
    return {
        id: "b1",
        dir: "/p",
        kind: "build",
        stepid: "gold",
        title: "Gold",
        command: "task gold",
        startedat: Started,
        state: "running",
        phases: ["prepare", "frontend", "wavesrv"],
        phaseat: [Started, Started + 20_000, Started + 120_000],
        commit: "9b79731abcdef",
        logsize: 0,
        ...extra,
    };
}

const earlier = build({
    id: "b0",
    state: "success",
    startedat: Started - 3_600_000,
    finishedat: Started - 3_600_000 + 300_000,
    phases: ["prepare", "frontend", "wavesrv", "package", "install"],
    phaseat: [0, 20_000, 120_000, 220_000, 280_000].map((ms) => Started - 3_600_000 + ms),
});

const pipeline = {
    builds: [
        {
            id: "gold",
            title: "Gold",
            run: "task gold",
            phases: [
                { id: "prepare", title: "Prepare" },
                { id: "frontend", title: "Frontend" },
                { id: "wavesrv", title: "Wavesrv" },
                { id: "package", title: "Package" },
                { id: "install", title: "Install" },
            ],
        },
    ],
    steps: [],
} as unknown as PipelineDef;

const facts: ReleaseFacts = {
    tag: "v1.0.0-12",
    version: "1.0.0-12",
    channel: "rc",
    tagexists: true,
    steps: {},
    runs: [
        {
            databaseId: 1,
            workflowName: "release",
            headBranch: "v1.0.0-12",
            status: "in_progress",
            conclusion: "",
            url: "https://example.test/actions/runs/1",
            createdAt: "2026-11-10T10:00:00Z",
        },
    ],
    jobs: [
        { name: "a", status: "completed", conclusion: "success", startedAt: "", completedAt: "", url: "" },
        { name: "b", status: "in_progress", conclusion: "", startedAt: "", completedAt: "", url: "" },
    ],
    ontrunk: false,
};

function follow(over: Partial<ReleaseFollow> = {}): ReleaseFollow {
    const run = releaseRun(facts, []);
    return {
        run,
        jobs: facts.jobs,
        actions: { run: async () => true, loadNotes: async () => "", saveNotes: async () => {} },
        lock: { pending: "", run: async () => false },
        awaits: undefined,
        startedat: Started - 60_000,
        abandon: async () => {},
        error: null,
        prompt: null,
        ...over,
    };
}

function props(over: Partial<ProjectCardProps> = {}): ProjectCardProps {
    return {
        project: { workspace: { oid: "w1" } as Workspace, dir: "/p", facts: null },
        projectName: "Synthetic",
        snapshot: { git: { trunk: "develop" } } as any,
        refresh: () => {},
        pipeline,
        runs: [],
        ci: { runs: [], branches: [] } as CiState,
        reloadCi: () => {},
        release: null,
        reloadRelease: () => {},
        releaseFollow: follow({ run: null }),
        startBuild: async () => "",
        startStep: () => {},
        runCi: () => {},
        showRuns: () => {},
        group: null,
        ...over,
    };
}

// The band's rows are the lazy view: the card around it only decides whether the band is there.
function render(p: ProjectCardProps): string {
    return renderToStaticMarkup(<RunningBandView {...p} />);
}

// The opening tag of the element with this test id.
function tagOf(html: string, testId: string): string {
    const at = html.indexOf(`data-testid="${testId}"`);
    expect(at, testId).toBeGreaterThan(-1);
    return html.slice(html.lastIndexOf("<", at), html.indexOf(">", at) + 1);
}

describe("the In progress band (AC-1, #2188)", () => {
    it("is not drawn when nothing runs", () => {
        expect(render(props())).toBe("");
        expect(render(props({ runs: [build({ state: "success", finishedat: Started + 1000 })] }))).toBe("");
        expect(render(props({ runs: [build({ state: "cancelled", finishedat: Started + 1000 })] }))).toBe("");
        expect(render(props({ runs: [build({ state: "failure", closed: true })] }))).toBe("");
    });

    it("loads its rows only when something runs: the card around them draws nothing and loads nothing otherwise", () => {
        const card = (p: ProjectCardProps) => renderToStaticMarkup(<RunningBand {...p} />);
        expect(card(props())).toBe("");
        expect(card(props({ runs: [build({ state: "success", finishedat: Started + 1000 })] }))).toBe("");
        expect(card(props({ runs: [build({ state: "failure", closed: true })] }))).toBe("");
        const source = readFileSync(new URL("./running-band.tsx", import.meta.url), "utf8");
        expect(source).toMatch(/lazy\(\(\) => import\("\.\/running-band-view"\)/);
        expect(source).not.toMatch(/from "\.\/running-band-view"/);
        for (const eager of ["build-run-row", "release-run-row", "run-row"]) {
            expect(source, eager).not.toContain(`mission/${eager}"`);
        }
    });

    it("holds one row per run under one border, and no frame inside a row", () => {
        const html = render(props({ runs: [build(), earlier], releaseFollow: follow() }));
        expect(html).toContain("In progress");
        expect(tagOf(html, "project-band-count")).toBeTruthy();
        expect(html.match(/data-testid="project-band-count"[^>]*>(\d+)</)?.[1]).toBe("2");
        const band = tagOf(html, "project-band");
        expect(band).toContain("df-block");
        for (const row of ["build-run", "release-run"]) {
            const tag = tagOf(html, row);
            expect(tag).not.toMatch(/\bborder\b|bg-gradient|rounded-6/);
            expect(tag).toContain('data-kind="');
        }
        expect(html).not.toContain("bg-gradient");
        expect(html.match(/rounded-6 border/g)).toBeNull();
        expect(html.match(/class="df-block /g)).toHaveLength(1);
    });

    it("is a section block: the hammer tile, the label chip, the rows flush, the count and the hint in the pill (#2613)", () => {
        const html = render(props({ runs: [build(), earlier], releaseFollow: follow() }));
        expect(html).toMatch(/<section aria-labelledby="[^"]+"[^>]*data-testid="project-band"/);
        expect(html).toContain('class="df-icon-tile"');
        expect(html).toContain("lucide-hammer");
        expect(html.match(/<span class="df-chip"><h3[^>]*>In progress<\/h3>/)).not.toBeNull();
        expect(html).toContain('class="df-block-rows"');
        const pill = html.slice(html.indexOf('data-testid="project-band-pill"'));
        expect(pill.slice(0, pill.indexOf("</span></span>"))).toMatch(/>2<\/span><span[^>]*>· what is running now$/);
        expect(tagOf(html, "project-band-pill")).not.toContain("absolute");
        expect(html.indexOf('data-testid="project-band-pill"')).toBeLessThan(html.indexOf('class="df-block-rows"'));
    });

    it("leaves room above itself for the tile and the chip that hang over its border", () => {
        const html = render(props({ runs: [build()] }));
        expect(tagOf(html, "project-band")).toMatch(/class="df-block mt-4 min-w-0 /);
    });
});

// The band takes the heat of its hottest row (DS-MC-012, #2613): its tile (tokens.css paints it from data-tile-heat), its
// line and its label. The class strings are what a stylesheet cannot be asked in a markup test, so the test reads that the
// band names the state of the heat scale and hands it to both.
describe("the band's heat follows its hottest row (#2613)", () => {
    const waitingRelease = releaseRun({ ...facts, tagexists: false, runs: [], jobs: [] }, [
        { id: "cut", title: "Cut", run: "molten release cut", phase: "cut" } as any,
    ]);
    const heatOf = (p: ProjectCardProps) => {
        const band = tagOf(render(p), "project-band");
        return {
            tone: band.match(/data-band-tone="(\w+)"/)?.[1],
            heat: band.match(/data-tile-heat="(\w+)"/)?.[1],
            band,
        };
    };

    it("is the running colour while something runs", () => {
        const { tone, heat, band } = heatOf(props({ runs: [build()] }));
        expect([tone, heat]).toEqual(["working", "running"]);
        expect(band).toContain("--df-line:color-mix(in_srgb,var(--df-tile-heat)");
        expect(band).toContain("[&amp;_.df-chip]:text-[color:color-mix(in_srgb,var(--df-tile-heat)");
    });

    it("is the waiting colour when a run waits for the developer", () => {
        const { tone, heat } = heatOf(props({ releaseFollow: follow({ run: waitingRelease, jobs: [] }) }));
        expect([tone, heat]).toEqual(["waiting", "waiting"]);
    });

    it("is the failure colour when a build failed", () => {
        const { tone, heat } = heatOf(props({ runs: [build({ state: "failure", finishedat: Started + 5000 })] }));
        expect([tone, heat]).toEqual(["failed", "blocked"]);
    });

    it("puts a failure before what waits, and what waits before what runs", () => {
        const failedBuild = build({ state: "failure", finishedat: Started + 5000 });
        const both = heatOf(props({ runs: [failedBuild], releaseFollow: follow({ run: waitingRelease, jobs: [] }) }));
        expect([both.tone, both.heat]).toEqual(["failed", "blocked"]);
        const waitAndRun = heatOf(props({ runs: [build()], releaseFollow: follow({ run: waitingRelease, jobs: [] }) }));
        expect([waitAndRun.tone, waitAndRun.heat]).toEqual(["waiting", "waiting"]);
    });

    it("keeps the running colour for a CI run that has a failed job and goes on", () => {
        const ci = ciWith([job("lint", "failure"), job("vitest", "running", { startedat: Started })]);
        expect(heatOf(props({ ci })).heat).toBe("running");
    });
});

function job(name: string, status: CiJobRecord["status"], extra: Partial<CiJobRecord> = {}): CiJobRecord {
    return { name, status, ...extra };
}

function ciWith(jobs: CiJobRecord[], branch = "feature/2"): CiState {
    return {
        runs: [
            {
                id: "c1",
                dir: "/p",
                sha: "s",
                tree: "t",
                branch,
                startedat: Started,
                status: "running",
                jobs,
            },
        ],
        running: "c1",
        branches: [],
    };
}

describe("a CI run's row, one segment per job (#2613)", () => {
    // The jobs of a fake run, as the local CI lists them: the ones done, the one that runs, the ones left. The running
    // job started 103 s before the fixture is made, so a slow machine only moves its seconds: the tests read its minutes.
    const mixedCi = () =>
        ciWith([
            job("ledger", "success"),
            job("lockfile", "success"),
            job("typecheck", "success"),
            job("vitest", "running", { startedat: Date.now() - 103_000 }),
            job("gotest", "queued"),
            job("build", "queued"),
        ]);
    // A job is a segment of the suite's step bar (#2694): its status is the step's (completed, in_progress, pending...).
    const segments = (html: string) =>
        [
            ...html.matchAll(
                /<li data-status="(\w+)" data-current="(\w+)"><span class="df-step-item" data-tip="([^"]*)">/g
            ),
        ].map((m) => [m[1], m[2], m[3]]);

    it("lists the CI of a branch and a running step as rows too", () => {
        const html = render(props({ ci: ciWith([job("lint", "success")]) }));
        expect(html).toContain("CI on feature/2");
        expect(html).toContain('data-testid="project-work"');
    });

    it("shows every job with its name and its state: done, the one running, those left", () => {
        const html = render(props({ ci: mixedCi() }));
        expect(tagOf(html, "run-row-phases")).toContain('aria-label="Jobs of CI on feature/2"');
        expect(segments(html)).toEqual([
            ["completed", "false", "ledger: done"],
            ["completed", "false", "lockfile: done"],
            ["completed", "false", "typecheck: done"],
            ["in_progress", "true", "vitest: running"],
            ["pending", "false", "gotest: to come"],
            ["pending", "false", "build: to come"],
        ]);
    });

    it("names no job but the one that runs: the bar carries no label per job, the steps unfolded do (#2694)", () => {
        const html = render(props({ ci: mixedCi() }));
        for (const name of ["ledger", "lockfile", "typecheck", "gotest", "build"]) {
            expect(html, name).not.toMatch(new RegExp(`>${name}<`));
        }
        expect(tagOf(html, "run-row-current")).toBeTruthy();
    });

    it("keeps the count of jobs done in the row's context and gives the run's time on the right", () => {
        const html = render(props({ ci: mixedCi() }));
        expect(html).toContain("3/6 jobs");
        expect(tagOf(html, "run-row-time")).toBeTruthy();
    });

    it("names the running job with the time it has run, and no other", () => {
        const html = render(props({ ci: mixedCi() }));
        expect(html).toMatch(/>vitest · \d+ min \d\d</);
        expect(html.match(/>[^<>]* · \d+ (?:s|min)/g)).toHaveLength(1);
    });

    it("draws one thin segment per job, whose state is the step's: done, the one running, those left", () => {
        const html = render(props({ ci: mixedCi() }));
        const states = [...html.matchAll(/class="df-step-seg" data-state="(\w+)"/g)].map((m) => m[1]);
        expect(states).toEqual(["completed", "completed", "completed", "in_progress", "pending", "pending"]);
    });

    it("shows a failed job in the failure colour, its name too, while the run goes on", () => {
        const html = render(
            props({
                ci: ciWith([
                    job("lint", "success"),
                    job("vitest", "failure"),
                    job("gotest", "running", { startedat: Date.now() - 5_000 }),
                ]),
            })
        );
        expect(segments(html).map((s) => s.slice(0, 2))).toEqual([
            ["completed", "false"],
            ["failed", "true"],
            ["in_progress", "true"],
        ]);
        expect(html).toMatch(/class="df-step-seg" data-state="failed"/);
        expect(segments(html)[1][2]).toBe("vitest: failed");
        // The line names the failed job first, with the blocked mark (a shape, in words, besides the bar's colour), then the
        // job that runs in the running colour (#2613, #2694).
        const failed = html.slice(html.indexOf('data-testid="run-row-failed-jobs"'));
        expect(tagOf(html, "run-row-failed-jobs")).toContain('data-tip="vitest"');
        expect(failed.slice(0, failed.indexOf("</span></span>"))).toMatch(
            /aria-label="Failed" data-state="blocked"><\/span><span class="truncate">vitest$/
        );
        expect(tagOf(html, "run-row-failed-jobs")).toContain("text-danger");
        expect(html.indexOf("run-row-failed-jobs")).toBeLessThan(html.indexOf("run-row-current"));
        expect(html).toMatch(/font-semibold text-\[var\(--mt-state-running\)\]"[^>]*>gotest · \d+ (?:s|min)</);
        expect(tagOf(html, "project-work")).toContain('data-tone="working"');
    });

    it("draws the jobs as one bar, never one line of labels that wraps onto several (#2694)", () => {
        const html = render(props({ ci: mixedCi() }));
        expect(tagOf(html, "run-row-phases")).toContain("df-step-bar");
        expect(html).not.toContain("repeat(auto-fit");
    });

    describe("the CI on the trunk, followed like any other (#2613)", () => {
        const onTrunk = () => ciWith(mixedCi().runs[0].jobs, "develop");
        const renderNow = (p: ProjectCardProps) => renderToStaticMarkup(<NowCard {...p} />);

        it("is a row of the band with its jobs while it runs", () => {
            const html = render(props({ ci: onTrunk() }));
            expect(html).toContain("CI on develop");
            expect(tagOf(html, "project-work")).toContain('data-kind="work"');
            expect(segments(html).map((s) => s[0])).toEqual([
                "completed",
                "completed",
                "completed",
                "in_progress",
                "pending",
                "pending",
            ]);
            expect(html.match(/data-testid="project-band-count"[^>]*>(\d+)</)?.[1]).toBe("1");
        });

        it("makes its line in Now say running, see above, with no bar of its own", () => {
            const html = renderNow(props({ ci: onTrunk() }));
            const line = html.slice(html.indexOf('data-testid="project-now-ci"'));
            expect(line.slice(0, line.indexOf("</div>"))).toContain("running, see above");
            expect(html).not.toContain('data-testid="run-row-phases"');
        });

        it("leaves the band when it ends, and its line in Now is back to its state", () => {
            const ended: CiState = {
                runs: [{ ...onTrunk().runs[0], status: "success", finishedat: Date.now() }],
                branches: [],
            };
            expect(render(props({ ci: ended }))).toBe("");
            const html = renderNow(props({ ci: ended }));
            const line = html.slice(html.indexOf('data-testid="project-now-ci"'));
            expect(line.slice(0, line.indexOf("</div>"))).toContain("passed");
            expect(html).not.toContain("running, see above");
        });
    });

    it("draws the phases of a build as one bar too: a segment each, however many, and the phase it is at under it", () => {
        const html = render(props({ runs: [build(), earlier] }));
        expect(tagOf(html, "run-row-phases")).toContain("df-step-bar");
        expect([...html.matchAll(/class="df-step-seg" data-state="(\w+)"/g)].map((m) => m[1])).toEqual([
            "completed",
            "completed",
            "in_progress",
            "pending",
            "pending",
        ]);
        expect(html).toMatch(/>Wavesrv · \d+%</);
    });

    it("draws no bar for a run that has no job, a running step for instance", () => {
        const html = render(
            props({ runs: [{ ...build({ id: "s1", kind: "step", stepid: "deploy", title: "Deploy" }) }] })
        );
        expect(html).toContain('data-testid="project-work"');
        expect(html).not.toContain('data-testid="run-row-phases"');
    });
});

// The entry bundle is budgeted (scripts/perf): what only the band uses stays out of it. The row modules are imported by
// the band's own files, which running-band.tsx imports lazily, and by the CI/CD panel's live tab (#2696) with its actions
// (#2697) and its History and Builds and releases tabs (#2699), which cicd-view.tsx imports lazily (build/cicd-live-surface.test.ts
// and build/cicd-tabs-surface.test.ts guard that).
describe("the band's code stays out of the entry bundle (#2188)", () => {
    const shell = fileURLToPath(new URL("..", import.meta.url));
    const sources = (readdirSync(shell, { recursive: true }) as string[])
        .map((f) => f.split("\\").join("/"))
        .filter((f) => /\.tsx?$/.test(f) && !/\.test\./.test(f));
    // Every source is read here, while the file is collected, not in the test: collection has no timeout, and a loaded
    // machine stretches the scan past a test's 5 s (#2496).
    const sourceText = new Map(sources.map((f) => [f, readFileSync(join(shell, f), "utf8")]));
    const importers = (module: RegExp) => sources.filter((f) => module.test(sourceText.get(f))).sort();
    const runRowImporters = importers(/from "(?:\.\.\/mission|\.)\/run-row"/);
    const runRowModelImporters = importers(/from "(?:\.\.\/mission|\.)\/run-row-model"/);
    const rowModuleImporters = importers(/from "(?:\.\.\/mission|\.)\/(?:build|release)-run-row"/);

    it("is imported by the lazy view and its rows only", () => {
        expect(runRowImporters).toEqual([
            "mission/build-run-row.tsx",
            "mission/cicd-actions.tsx",
            "mission/cicd-builds.tsx",
            "mission/cicd-history.tsx",
            "mission/cicd-live-pipeline.tsx",
            "mission/cicd-run-mark.tsx",
            "mission/release-run-row.tsx",
            "project/running-band-view.tsx",
        ]);
        expect(runRowModelImporters).toEqual([
            "mission/build-run-row.tsx",
            "mission/cicd-history-model.ts",
            "mission/cicd-history.tsx",
            "mission/cicd-live-model.ts",
            "mission/cicd-where-model.ts",
            "mission/cicd-where.tsx",
            "mission/release-run-row.tsx",
            "mission/run-row.tsx",
            "project/running-band-view.tsx",
        ]);
        expect(rowModuleImporters).toEqual(["project/running-band-view.tsx"]);
    });
});

describe("the build's row (AC-2, AC-3)", () => {
    it("shows its name and place, its phases with the current one's progress, the time and its actions", () => {
        const now = Started + 120_000 + 62_000;
        const html = render(props({ runs: [build(), earlier] }));
        expect(html).toContain("Gold");
        expect(html).toContain("local build · develop @ 9b79731");
        for (const phase of ["Prepare", "Frontend", "Wavesrv", "Package", "Install"]) {
            expect(html).toContain(phase);
        }
        expect(html).toMatch(/Wavesrv · \d+%/);
        expect(html).toContain("/ ~5 min");
        expect(now).toBeGreaterThan(Started);
        expect(tagOf(html, "build-run")).toContain('data-tone="working"');
        expect(tagOf(html, "build-run-cancel")).toBeTruthy();
        expect(tagOf(html, "run-row-log-toggle")).toContain('aria-expanded="false"');
        expect(html).not.toContain('data-testid="build-run-retry"');
        expect(html).not.toContain('data-testid="build-run-close"');
    });

    it("keeps the log closed while it runs and unfolds it under the row without a frame", () => {
        const html = render(props({ runs: [build()] }));
        expect(html).not.toContain('data-testid="build-run-log"');
    });

    it("keeps a failed build's row in the failure colour, with Retry, Close and its log open", () => {
        const html = render(props({ runs: [build({ state: "failure", finishedat: Started + 5000 })] }));
        const row = tagOf(html, "build-run");
        expect(row).toContain('data-tone="failed"');
        expect(tagOf(html, "run-row-log-toggle")).toContain('aria-expanded="true"');
        const log = tagOf(html, "build-run-log");
        expect(log).not.toMatch(/\bborder\b|rounded/);
        expect(html).toContain("Retry");
        expect(tagOf(html, "build-run-retry")).toContain("molten-btn");
        expect(tagOf(html, "build-run-close")).toBeTruthy();
        expect(html).not.toContain('data-testid="build-run-cancel"');
        expect(html).toContain("Failed during");
        expect(tagOf(html, "run-row-time")).toBeTruthy();
        expect(html.match(/data-testid="run-row-time"[^>]*>([^<]*)</)?.[1]).toBe("5 s");
        expect(html).toContain("Whole log");
        expect(html).toContain("Copy");
    });
});

describe("the release's row (AC-2, AC-6)", () => {
    it("shows the release, its five phases with the build's jobs, and its buttons", () => {
        const html = render(props({ releaseFollow: follow() }));
        expect(html).toContain("Release v1.0.0-12");
        expect(html).toContain("release candidate · tag pushed");
        expect(html).toMatch(/Build · 1\/2/);
        for (const phase of ["Prepare", "Cut", "Publish", "Back"]) {
            expect(html).toContain(phase);
        }
        expect(tagOf(html, "release-run")).toContain('data-tone="working"');
        expect(tagOf(html, "release-run-phase-build")).toContain('aria-current="step"');
        expect(html).toContain("See on GitHub");
        expect(tagOf(html, "release-run-details")).toContain('aria-expanded="false"');
        expect(tagOf(html, "release-run-abandon")).toBeTruthy();
    });

    it("unfolds by itself what waits for the developer, with the action of the phase", () => {
        const waiting = releaseRun({ ...facts, tagexists: false, runs: [], jobs: [] }, [
            { id: "cut", title: "Cut", run: "molten release cut", phase: "cut" } as any,
        ]);
        const html = render(props({ releaseFollow: follow({ run: waiting, jobs: [] }) }));
        expect(tagOf(html, "release-run")).toContain('data-tone="waiting"');
        expect(tagOf(html, "release-run-details")).toContain('aria-expanded="true"');
        expect(html).toContain('data-testid="release-run-detail-');
        expect(html).toContain('data-testid="release-run-action"');
    });
});

describe("the Now card, flat (AC-1, AC-4)", () => {
    const now = (p: ProjectCardProps) => renderToStaticMarkup(<NowCard {...p} />);

    it("says a run in the band is running, see above, and holds no block of its own", () => {
        const html = now(props({ runs: [build(), earlier], releaseFollow: follow() }));
        // Counted as shown: a line's tip repeats its text in full (#2756).
        expect(html.match(/>running, see above</g)).toHaveLength(1);
        // The release builds on GitHub: its line says so (#2368).
        expect(html).toContain("building, see above");
        for (const gone of ["build-run", "release-run", "bg-gradient", "rounded-6 border", "border-yellow"]) {
            expect(html, gone).not.toContain(gone);
        }
        expect(html).toContain("Gold");
        expect(html).toContain("Release v1.0.0-12");
    });

    it("lists the finished build and the last release on one line each, with Rebuild", () => {
        const done = build({ state: "success", startedat: Started - 700_000, finishedat: Started - 660_000 });
        const html = now(props({ runs: [done], releaseFollow: follow({ run: null }) }));
        expect(html).toContain("succeeded");
        expect(html).toContain('data-testid="project-now-build-rebuild"');
        expect(html).not.toContain("see above");
        expect(html).not.toContain("build-run");
    });
});

describe("the Project steps card, collapsed (AC-5)", () => {
    it("gives one discreet line with Add steps when the pipeline declares no overview step", () => {
        const html = renderToStaticMarkup(<StepsHint {...props()} />);
        expect(html).toContain('data-testid="project-steps-hint"');
        expect(html).toContain("Add steps");
        expect(html).toContain("once there are some");
    });

    it("leaves the line out once the pipeline declares a step for the overview", () => {
        const withSteps = {
            ...pipeline,
            steps: [{ id: "lint", section: "timeline", run: "x" }],
        } as unknown as PipelineDef;
        expect(renderToStaticMarkup(<StepsHint {...props({ pipeline: withSteps })} />)).toBe("");
    });

    it("says the steps come with the pipeline when none is connected, without a button", () => {
        const html = renderToStaticMarkup(<StepsHint {...props({ pipeline: null })} />);
        expect(html).toContain("once the pipeline is connected");
        expect(html).not.toContain("Add steps");
    });
});
