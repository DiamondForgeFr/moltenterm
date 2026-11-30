// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The Project view's cards and its "In progress" band (#2613, FR-MC-024) on an invented project, under the view's own
// content wrapper (ProjectBody), so the blocks, the tiles' room and the band's heat are the real ones. The line map and
// the header are left out: they are not blocks.
// ?state=idle|ci|running|waiting|failed what runs (default running: a gold build under way and a branch's CI whose jobs
// are part done; ci: the CI run alone), ?ci=0 without the CI run, ?ci=failed a CI run with a failed job, ?ci=trunk the CI run is on develop, ?w=N the view's width in px,
// ?theme=light, ?lang=fr, ?steps=1 a pipeline that declares steps for the overview (the fourth card).

import { useEffect, useMemo, useState } from "react";
import { I18nModel } from "../../moltenterm-shell/i18n/i18n";
import { CiJobRecord, CiState } from "../../moltenterm-shell/mission/ci-model";
import { MissionSnapshot, PipelineDef, RunRecord } from "../../moltenterm-shell/mission/mission-model";
import { ReleaseFacts, releaseRun } from "../../moltenterm-shell/mission/release-run";
import type { ReleaseFollow } from "../../moltenterm-shell/mission/release-run-panel";
import { BuiltinProjectCards } from "../../moltenterm-shell/project/project-builtin-cards";
import { layoutProjectCards, shownProjectCards } from "../../moltenterm-shell/project/project-cards";
import { ProjectCardProps } from "../../moltenterm-shell/project/project-context";
import { ProjectBody } from "../../moltenterm-shell/project/project-view";

import "../../moltenterm-shell/molten-button.css";
import "../../moltenterm-shell/moltenterm-shell.css";
import "../../moltenterm-shell/suite/button.css";

const Min = 60 * 1000;
const Day = 24 * 60 * Min;

const query = new URLSearchParams(globalThis.location?.search);
if (query.get("lang")) {
    I18nModel.getInstance().setLanguageSetting(query.get("lang"));
}
if (query.get("theme") === "light") {
    globalThis.document?.documentElement.classList.add("mt-light", "df-light");
}
const State = query.get("state") ?? "running";
const Width = Number(query.get("w")) || 1100;
const WithCi = query.get("ci") !== "0";
const CiFailed = query.get("ci") === "failed";
const CiOnTrunk = query.get("ci") === "trunk";
const WithSteps = query.get("steps") === "1";

const Dir = "/projects/orbit-notes";

function commits(...subjects: string[]) {
    return subjects.map((subject, i) => ({
        sha: `c${i}`,
        date: new Date(Date.now() - (i + 1) * Day).toISOString(),
        subject,
    }));
}

const snapshot: MissionSnapshot = {
    dir: Dir,
    git: {
        trunk: "develop",
        release: "main",
        branches: [],
        tags: [
            {
                name: "v1.0.0-12",
                sha: "t12",
                date: new Date(Date.now() - 10 * Day).toISOString(),
                notes: "Example release notes: what the pre-release brings, in two sentences.",
            },
        ],
        ahead: commits(
            ...Array.from({ length: 6 }, (_, i) => `feat(#${100 + i}): a feature of the notes app`),
            ...Array.from({ length: 9 }, (_, i) => `fix(#${200 + i}): a fix in the notes app`),
            "chore(#300): bump dependencies",
            "docs(#301): reword a guide",
            "chore(#302): tidy the build"
        ),
        sincepublic: [],
        tagprefix: "v",
        lastpublic: "",
    },
    github: {
        state: "ok",
        workflows: [],
        milestones: [
            {
                number: 1,
                title: "1.0.0",
                open_issues: 6,
                closed_issues: 540,
                html_url: "https://example.test/milestone/1",
            },
        ],
    },
    pipeline: { path: ".molten/project.json", present: true, valid: true, errors: [], warnings: [] },
};

const pipeline = {
    schema: 1,
    name: "orbit-notes",
    builds: [
        {
            id: "gold",
            title: "Gold",
            run: "task gold",
            phases: [
                { id: "prepare", title: "Prepare" },
                { id: "frontend", title: "Frontend" },
                { id: "verify", title: "Verify" },
                { id: "package", title: "Package" },
                { id: "install", title: "Install" },
            ],
        },
    ],
    steps: WithSteps ? [{ id: "lint", title: "Lint", section: "timeline", run: "task lint" }] : [],
} as unknown as PipelineDef;

function build(over: Partial<RunRecord> = {}): RunRecord {
    const startedat = Date.now() - 6 * Min;
    return {
        id: "b1",
        dir: Dir,
        kind: "build",
        stepid: "gold",
        title: "Gold",
        command: "task gold",
        startedat,
        state: "running",
        phases: ["prepare", "frontend", "verify"],
        phaseat: [startedat, startedat + 40_000, startedat + 190_000],
        commit: "9b79731abcdef",
        logsize: 0,
        ...over,
    };
}

const earlier = build({
    id: "b0",
    state: "success",
    startedat: Date.now() - 3 * Day,
    finishedat: Date.now() - 3 * Day + 9 * Min,
    phases: ["prepare", "frontend", "verify", "package", "install"],
    phaseat: [0, 40_000, 190_000, 330_000, 480_000].map((ms) => Date.now() - 3 * Day + ms),
});

function ciJobs(): CiJobRecord[] {
    const running = Date.now() - 103_000;
    return [
        { name: "ledger", status: "success" },
        { name: "lockfile", status: "success" },
        { name: "typecheck", status: "success" },
        { name: "lint", status: "success" },
        { name: "vitest", status: CiFailed ? "failure" : "success" },
        { name: "gotest", status: "running", startedat: running },
        { name: "build", status: "queued" },
    ];
}

function ciState(): CiState {
    if (!WithCi) {
        return { runs: [], branches: [] };
    }
    return {
        runs: [
            {
                id: "c1",
                dir: Dir,
                sha: "a1b2c3d4",
                tree: "t",
                branch: CiOnTrunk ? "develop" : "fix/2612-example",
                startedat: Date.now() - 4 * Min,
                status: "running",
                jobs: ciJobs(),
            },
        ],
        running: "c1",
        branches: [],
    };
}

const facts: ReleaseFacts = {
    tag: "v1.0.0-13",
    version: "1.0.0-13",
    channel: "rc",
    tagexists: false,
    steps: {},
    runs: [],
    jobs: [],
    ontrunk: false,
};

function waitingFollow(): ReleaseFollow {
    return {
        run: releaseRun(facts, [{ id: "cut", title: "Cut", run: "molten release cut", phase: "cut" } as any]),
        jobs: [],
        actions: { run: async () => true, loadNotes: async () => "", saveNotes: async () => {} },
        lock: { pending: "", run: async () => false },
        awaits: undefined,
        startedat: Date.now() - 2 * Min,
        abandon: async () => {},
        error: null,
        prompt: null,
    } as unknown as ReleaseFollow;
}

function cardProps(): ProjectCardProps {
    const runs =
        State === "idle" || State === "ci"
            ? [earlier]
            : State === "failed"
              ? [
                    build({
                        state: "failure",
                        finishedat: Date.now() - 30_000,
                        phases: ["prepare", "frontend", "verify"],
                    }),
                    earlier,
                ]
              : [build(), earlier];
    return {
        project: { workspace: { oid: "w1" } as Workspace, dir: Dir, facts: null },
        projectName: "orbit-notes",
        snapshot,
        refresh: () => {},
        pipeline,
        runs,
        ci: State === "idle" ? { runs: [], branches: [] } : ciState(),
        reloadCi: () => {},
        release: null,
        reloadRelease: () => {},
        releaseFollow: State === "waiting" ? waitingFollow() : ({ run: null } as unknown as ReleaseFollow),
        startBuild: async () => "",
        startStep: () => {},
        runCi: () => {},
        showRuns: () => {},
        group: null,
    };
}

export function ProjectViewPreview() {
    const [ready, setReady] = useState(false);
    // The app awaits the interface language before its first render; the cards read their texts when they render.
    useEffect(() => {
        I18nModel.getInstance()
            .whenReady()
            .then(() => setReady(true));
    }, []);
    const props = useMemo(cardProps, []);
    const regions = { ...layoutProjectCards(BuiltinProjectCards), header: [], map: [] };
    const rowCards = shownProjectCards(regions.cards, props);
    if (!ready) {
        return null;
    }
    return (
        <div
            className="@container flex w-full flex-col bg-(--block-bg-color) text-foreground"
            style={{ maxWidth: Width }}
            data-testid="project-view-preview"
        >
            <ProjectBody regions={regions} rowCards={rowCards} props={props} />
        </div>
    );
}
