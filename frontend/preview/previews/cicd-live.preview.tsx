// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The "En direct" tab of the CI/CD panel (#2696, epic #2693, mockup v5) on invented data (the project orbit-notes): the
// panel's one-line header over the Pipeline block, drawn by the app's own components with a live answer as props and a
// stub of the commands. ?scene=live|steps|empty|rest|waiting|github|loading shows one state (default live: five runs, two
// waiting, four recent), ?w=N the width of the panel in px (default 1180), ?theme=light, ?lang=fr, ?actions=0 leaves the
// block's bar empty (the bar's tools are #2697's: a stub of them stands in by default, as the mockup draws them),
// ?open=1 puts the actions' band back above the runs.

import { ChevronDown, Cloud, Globe, Hammer, Laptop, ListChecks, Moon, Rocket, Server } from "lucide-react";
import { useState } from "react";
import { I18nModel } from "../../moltenterm-shell/i18n/i18n";
import { CicdHeader } from "../../moltenterm-shell/mission/cicd-header";
import type { CicdLive, CicdRun, CicdStep } from "../../moltenterm-shell/mission/cicd-live-client";
import { CicdLiveEnv, CicdLiveEnvProvider, CicdPipeline } from "../../moltenterm-shell/mission/cicd-live-pipeline";
import { RowMark } from "../../moltenterm-shell/mission/run-row";
import "../../moltenterm-shell/molten-button.css";
import "../../moltenterm-shell/moltenterm-shell.css";
import { StateMark } from "../../moltenterm-shell/state-mark";
import { BarPlace, BarTool } from "../../moltenterm-shell/suite/bar-tool";
import { MoltenButton } from "../../moltenterm-shell/suite/button";
import "../../moltenterm-shell/suite/button.css";
import { FactRow } from "../../moltenterm-shell/suite/fact-row";
import { GroupHeader } from "../../moltenterm-shell/suite/group-header";
import { Tag } from "../../moltenterm-shell/suite/labels";
import { BlockRows } from "../../moltenterm-shell/suite/suite";

const query = new URLSearchParams(globalThis.location?.search);
if (query.get("lang")) {
    I18nModel.getInstance().setLanguageSetting(query.get("lang"));
}
if (query.get("theme") === "light") {
    globalThis.document?.documentElement.classList.add("mt-light", "df-light");
}
const Scene = query.get("scene") ?? "live";
const Width = Number(query.get("w")) || 1180;
const WithActions = query.get("actions") !== "0";
const Open = query.get("open") === "1";

const Now = Date.now();
const Min = 60_000;
const Hour = 60 * Min;
const Repo = "https://github.com/acme/orbit-notes";

function step(id: string, name: string, status: CicdStep["status"], over: Partial<CicdStep> = {}): CicdStep {
    return { id, name, status, ...over };
}

const nightly: CicdRun = {
    id: "gh:9101:1",
    source: "github",
    place: "github",
    ref: "9101",
    name: "Nightly",
    state: "failure",
    pinned: true,
    branch: "develop",
    sha: "9f8e7d6aaaa",
    event: "schedule",
    attempt: 1,
    createdat: Now - 30 * Min,
    startedat: Now - 23 * Min,
    finishedat: Now,
    url: `${Repo}/actions/runs/9101`,
    steps: [step("lint", "Lint", "done"), step("full", "Full suites", "failed")],
    failure: { step: "Full suites", detail: "3 Go tests failed in pkg/sync" },
    rerun: { runid: 9101, failed: true },
};

const ci: CicdRun = {
    id: "ci:20261130-1",
    source: "ci",
    place: "local",
    ref: "20261130-1",
    actionid: "ci",
    state: "running",
    branch: "fix/1234-export-csv",
    sha: "a1b2c3d4e5f6",
    startedat: Now - 4 * Min - 12_000,
    usualms: 7 * Min,
    cancel: true,
    ticket: 1234,
    steps: [
        step("ledger", "Ledger", "done", { lane: "checks" }),
        step("lockfile", "Lockfile", "done", { lane: "checks" }),
        step("typecheck", "Typecheck", "done", { lane: "checks" }),
        step("vitest", "Vitest", "running", { lane: "front", startedat: Now - 111_000 }),
        step("gotest", "Go tests", "todo", { lane: "back" }),
        step("build", "Build", "todo", { lane: "back" }),
    ],
    now: { index: 3, step: "Vitest", since: Now - 111_000 },
};

const githubPr: CicdRun = {
    id: "gh:9102:1",
    source: "github",
    place: "github",
    ref: "9102",
    name: "CI",
    state: "running",
    branch: "fix/1234-export-csv",
    sha: "a1b2c3d4e5f6",
    event: "pull_request",
    attempt: 1,
    createdat: Now - 7 * Min,
    startedat: Now - 7 * Min,
    usualms: 9 * Min,
    url: `${Repo}/actions/runs/9102`,
    pr: { number: 1234, title: "Export notes as CSV", url: `${Repo}/pull/1234` },
    ticket: 1234,
    steps: [
        step("lint", "Lint", "done"),
        step("front", "Frontend", "done"),
        step("back", "Backend", "running", { startedat: Now - 3 * Min, usualms: 5 * Min }),
        step("pack", "Package", "todo"),
    ],
    now: { index: 2, step: "Backend", sub: "go test ./pkg/...", subindex: 4, subtotal: 7 },
};

const release: CicdRun = {
    id: "run:rel-1",
    source: "release",
    place: "local",
    ref: "rel-1",
    name: "Release candidate 1.0.0",
    actionid: "release",
    state: "running",
    branch: "rc-1.0.0",
    tag: "v1.0.0-rc.1",
    startedat: Now - 31 * Min,
    cancel: true,
    steps: [
        step("prepare", "Prepare: notes and number", "done"),
        step("cut", "Cut: branch rc-1.0.0, tag v1.0.0-rc.1", "done"),
        step("build", "Build: release.yml › build", "running", { startedat: Now - 24 * Min }),
        step("publish", "Publish the GitHub release", "todo"),
        step("back", "Back to develop", "todo"),
    ],
    now: { index: 2, step: "Build: release.yml › build" },
};

const gold: CicdRun = {
    id: "run:gold-1",
    source: "build",
    place: "local",
    ref: "gold-1",
    name: "Build gold",
    actionid: "build:gold",
    state: "running",
    branch: "develop",
    sha: "9f8e7d6aaaa",
    startedat: Now - 5 * Min - 12_000,
    usualms: 9 * Min,
    cancel: true,
    steps: [
        step("prepare", "Prepare", "done"),
        step("frontend", "Frontend", "done"),
        step("wavesrv", "Wavesrv", "done"),
        step("package", "Package", "running", { startedat: Now - 90_000, usualms: 150_000 }),
        step("install", "Install", "todo"),
    ],
    now: { index: 3, step: "Package" },
};

const queued: CicdRun = {
    id: "gh:9103:1",
    source: "github",
    place: "github",
    ref: "9103",
    name: "CI",
    state: "queued",
    branch: "develop",
    sha: "9f8e7d6aaaa",
    event: "push",
    createdat: Now - 2 * Min,
    title: "fix(#1233): filters keep their order",
    url: `${Repo}/actions/runs/9103`,
    steps: [],
};

const approval: CicdRun = {
    id: "gh:9104:1",
    source: "github",
    place: "github",
    ref: "9104",
    name: "Release",
    state: "waiting",
    branch: "v1.0.0-rc.1",
    event: "push",
    createdat: Now - Min,
    title: "Release candidate 1.0.0",
    url: `${Repo}/actions/runs/9104`,
    steps: [],
};

const recent: CicdRun[] = [
    {
        id: "ci:20261130-0",
        source: "ci",
        place: "local",
        ref: "20261130-0",
        state: "success",
        branch: "develop",
        sha: "9f8e7d6aaaa",
        startedat: Now - 3 * Hour - 6 * Min,
        finishedat: Now - 3 * Hour,
        steps: ["ledger", "lockfile", "typecheck", "vitest", "gotest", "build"].map((id) => step(id, id, "done")),
    },
    {
        id: "gh:9099:1",
        source: "github",
        place: "github",
        ref: "9099",
        name: "CI",
        state: "failure",
        branch: "feature/1240-tags",
        event: "pull_request",
        pr: { number: 1240, url: `${Repo}/pull/1240` },
        startedat: Now - 26 * Hour - 9 * Min,
        finishedat: Now - 26 * Hour,
        steps: [],
        failure: { step: "Frontend" },
        url: `${Repo}/actions/runs/9099`,
    },
    {
        id: "run:deploy-1",
        source: "step",
        place: "local",
        ref: "deploy-1",
        name: "Deploy to preprod",
        state: "success",
        branch: "develop",
        sha: "9f8e7d6aaaa",
        startedat: Now - 28 * Hour - 100_000,
        finishedat: Now - 28 * Hour,
        steps: [],
    },
    {
        id: "run:gold-0",
        source: "build",
        place: "local",
        ref: "gold-0",
        name: "Build gold",
        state: "success",
        branch: "develop",
        sha: "7a6b5c4aaaa",
        startedat: Now - 50 * Hour - 9 * Min,
        finishedat: Now - 50 * Hour,
        steps: [],
    },
];

function answer(over: Partial<CicdLive>): CicdLive {
    return {
        dir: "/projects/orbit-notes",
        rev: 1,
        at: Now,
        githubstate: "ok",
        githublive: true,
        runs: [],
        queued: [],
        recent,
        summary: { running: 0, failed: 0, queued: 0, lastendat: Now - 3 * Hour },
        lasts: {},
        ...over,
    };
}

const Scenes: Record<string, CicdLive> = {
    live: answer({
        runs: [nightly, ci, githubPr, release, gold],
        queued: [queued, approval],
        summary: { running: 4, failed: 1, queued: 2, lastendat: Now },
    }),
    steps: answer({
        runs: [nightly, ci, githubPr, release, gold],
        queued: [queued, approval],
        summary: { running: 4, failed: 1, queued: 2, lastendat: Now },
    }),
    empty: answer({}),
    rest: answer({ recent: [], summary: { running: 0, failed: 0, queued: 0 } }),
    waiting: answer({
        queued: [queued, approval],
        summary: { running: 0, failed: 0, queued: 2, lastendat: Now - 3 * Hour },
    }),
    github: answer({
        githubstate: "loggedout",
        runs: [ci, gold],
        recent: recent.filter((run) => run.place === "local"),
        summary: { running: 2, failed: 0, queued: 0, lastendat: Now - 3 * Hour },
    }),
    loading: null,
};

const vitestLog = [
    " RUN  v3.2.4 /projects/orbit-notes",
    " ✓ frontend/notes/export-csv.test.ts (14 tests) 212ms",
    " ✓ frontend/notes/editor.test.tsx (38 tests) 1.4s",
    " ✓ frontend/notes/search.test.ts (22 tests) 380ms",
    " ✓ frontend/sync/queue.test.ts (9 tests) 96ms",
    " ❯ frontend/sync/conflict.test.ts (12 tests | 4 skipped)",
    " ✓ frontend/sync/conflict.test.ts (12 tests | 4 skipped) 640ms",
    " ❯ frontend/export/columns.test.ts 7/18",
].join("\n");

const releaseLog = [
    "▶ phase: build",
    "The tag v1.0.0-rc.1 started release.yml (run 9154).",
    "Waiting for release.yml on v1.0.0-rc.1…",
    "  build (macos-14): running · step notarize",
    "  build (ubuntu-22.04): succeeded in 11 min 40",
    "  publish: waiting for build",
    "Waiting for release.yml on v1.0.0-rc.1…",
    "  build (macos-14): running · step notarize (Apple: In Progress)",
].join("\n");

const env: CicdLiveEnv = {
    useLog: (run) => {
        if (run.source === "github" && run.state === "running") {
            return { text: "", shown: false };
        }
        return { text: run.source === "ci" ? vitestLog : releaseLog, shown: true };
    },
    cancel: async () => {},
    dismiss: async () => {},
    rerunFailed: async () => {},
    open: () => {},
    followRelease: () => {},
    showHistory: () => {},
};

// A stand-in for the pipeline's actions (#2697): the bar the mockup draws, so the block's line is seen as it will be.
function ActionBarStub({ idle }: { idle: boolean }) {
    const ready = <StateMark kind="ready" />;
    const going = (mark: React.ReactNode) => (idle ? ready : mark);
    const working = <RowMark tone="working" />;
    const fr = query.get("lang") === "fr";
    return (
        <>
            <BarPlace icon={Laptop} label={fr ? "Sur cet ordinateur" : "On this computer"} />
            <BarTool
                label={fr ? "CI locale" : "Local CI"}
                icon={ListChecks}
                text={fr ? "CI locale" : "Local CI"}
                mark={going(working)}
            />
            <BarTool label="Gold" icon={Hammer} text="Gold" mark={going(working)} />
            <BarTool label="Release" icon={Rocket} text="Release" mark={going(working)} />
            <BarTool label={fr ? "Préprod" : "Preprod"} icon={Server} text={fr ? "Préprod" : "Preprod"} mark={ready} />
            <BarTool label="Prod" icon={Globe} text="Prod" mark={ready} />
            <BarPlace icon={Cloud} label={fr ? "Sur GitHub" : "On GitHub"} />
            <BarTool label="Nightly" icon={Moon} text="Nightly" mark={<StateMark kind="blocked" />} />
            <BarTool label={fr ? "Toutes les actions" : "All the actions"} expanded={Open}>
                <ChevronDown className="df-bar-icon" aria-hidden />
            </BarTool>
        </>
    );
}

// A stand-in for the Actions section (#2697) that stands above the runs while the actions are unfolded.
function ActionsSectionStub() {
    const fr = query.get("lang") === "fr";
    const action = (name: string, what: string, label: string) => (
        <FactRow
            key={name}
            density="compact"
            title={name}
            meta={<Tag icon={Laptop}>{fr ? "Cet ordinateur" : "This computer"}</Tag>}
            description={what}
            actions={
                <MoltenButton variant="secondary" size="sm" type="button">
                    {label}
                </MoltenButton>
            }
        />
    );
    return (
        <>
            <GroupHeader form="band" title="Actions" count={2} inset={16} first />
            <BlockRows>
                {action(
                    fr ? "CI locale" : "Local CI",
                    fr
                        ? "Lance les jobs du pipeline sur cet ordinateur."
                        : "Runs the pipeline's jobs on this computer.",
                    fr ? "Lancer" : "Run"
                )}
                {action(
                    "Gold",
                    fr ? "Construit l'app locale depuis develop." : "Builds the local app from develop.",
                    fr ? "Construire" : "Build"
                )}
            </BlockRows>
        </>
    );
}

const project = {
    workspace: { oid: "w1" } as Workspace,
    dir: "/projects/orbit-notes",
    facts: { name: "orbit-notes" } as never,
};
const snapshot = { git: { trunk: "develop" }, gitat: Now, githubat: Now } as never;

export default function CicdLivePreview() {
    const [tab, setTab] = useState<"live" | "local" | "remote" | "cd" | "jobs">("live");
    const live = Scene in Scenes ? Scenes[Scene] : Scenes.live;
    const steps = Scene === "steps" ? [ci.id, release.id] : [];
    const idle = Scene === "empty" || Scene === "rest" || Scene === "waiting";
    return (
        <div
            className="@container flex flex-col overflow-hidden tabular-nums bg-(--block-bg-color) text-foreground"
            style={{ width: Width }}
            data-testid="cicd-live-frame"
        >
            <CicdHeader project={project} snapshot={snapshot} refresh={() => {}} tab={tab} setTab={setTab} />
            <div className="df-tile-room flex min-h-0 flex-1 flex-col gap-6 overflow-auto py-5">
                <CicdLiveEnvProvider value={env}>
                    <CicdPipeline
                        live={live}
                        now={Now}
                        github={Repo}
                        actions={WithActions ? <ActionBarStub idle={idle} /> : undefined}
                        actionsOpen={Open}
                        actionsSection={Open ? <ActionsSectionStub /> : undefined}
                        unfolded={steps}
                    />
                </CicdLiveEnvProvider>
            </div>
        </div>
    );
}
