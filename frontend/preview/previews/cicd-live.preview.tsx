// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The "En direct" tab of the CI/CD panel (#2696, #2747, epic #2693) on invented data (the project orbit-notes): the panel's
// one-line header over the live blocks (En cours, En attente while something waits, Terminés récemment) and the Actions
// block last, drawn by the app's own components with a live answer as props and a stub of the commands.
// ?scene=live|steps|many|empty|rest|waiting|github|loading shows one state (default live: three runs, one waiting, four
// recent); places|remotefail|waitremote|back show where each job of a local CI run goes (#2984): jobs on both sides, a red
// remote job, a run that waits for the remote one to start, a job that came back here. ?w=N the width of the panel in px
// (default 1180), ?theme=light, ?lang=fr, ?actions=0 leaves the Actions block out, ?fold=running,waiting,recent folds those
// blocks. The Actions block is the app's own component (#2697) over an invented plan and the answer's last runs; what
// starts an action is a stub that does nothing.

import { useMemo, useState } from "react";
import { I18nModel } from "../../moltenterm-shell/i18n/i18n";
import {
    ActionTriggerProps,
    CicdActionsBlock,
    CicdActionsEnvContext,
} from "../../moltenterm-shell/mission/cicd-actions";
import { cicdActionViews } from "../../moltenterm-shell/mission/cicd-actions-model";
import { CicdHeader } from "../../moltenterm-shell/mission/cicd-header";
import type {
    CicdAction,
    CicdLast,
    CicdLive,
    CicdPlan,
    CicdRemote,
    CicdRun,
    CicdStep,
} from "../../moltenterm-shell/mission/cicd-live-client";
import type { CicdLiveBlockId, CicdLiveFoldState } from "../../moltenterm-shell/mission/cicd-live-folds";
import { cicdLogJob } from "../../moltenterm-shell/mission/cicd-live-log";
import { CicdLiveBlocks, CicdLiveEnv, CicdLiveEnvProvider } from "../../moltenterm-shell/mission/cicd-live-pipeline";
import { ReviewsLine } from "../../moltenterm-shell/mission/cicd-reviews-line";
import type { CicdTabId } from "../../moltenterm-shell/mission/cicd-tabs";
import { SlotAsk } from "../../moltenterm-shell/mission/slot-ask";
import type { SlotBusy } from "../../moltenterm-shell/mission/slot-ask-model";
import "../../moltenterm-shell/molten-button.css";
import "../../moltenterm-shell/moltenterm-shell.css";
import "../../moltenterm-shell/suite/button.css";

const query = new URLSearchParams(globalThis.location?.search);
if (query.get("lang")) {
    I18nModel.getInstance().setLanguageSetting(query.get("lang"));
}
if (query.get("theme") === "light") {
    globalThis.document?.documentElement.classList.add("mt-light", "df-light");
}
const French = query.get("lang") === "fr";
const Scene = query.get("scene") ?? "live";
const Width = Number(query.get("w")) || 1180;
const WithActions = query.get("actions") !== "0";
const Folded = (query.get("fold") ?? "").split(",").filter((id) => id);
// ?ask=1 shows the question a build asks while every heavy-work slot is taken (#2768), at the top of the Actions block.
const Ask = query.get("ask") === "1";
const Busy: SlotBusy = {
    holders: [
        { agent: "Hilda", ticket: 2758, kind: "vitest" },
        { agent: "Sven", ticket: 2761, kind: "gotest" },
    ],
    inuse: 2,
    ceiling: 2,
    open: true,
};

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
    startedat: Now - 28 * Min,
    finishedat: Now - 5 * Min,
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

// What the pipeline lets the developer start (#2697): the actions of the plan, as wavesrv's answer names them.
const actions: CicdAction[] = [
    { id: "ci", kind: "ci", place: "local" },
    {
        id: "build:gold",
        kind: "build",
        place: "local",
        targetid: "gold",
        title: "Gold",
        variant: "gold",
        description: French
            ? "Compile et installe la version gold depuis develop."
            : "Compiles and installs the gold version from develop.",
    },
    { id: "release", kind: "release", place: "local", channels: ["rc", "public"] },
    {
        id: "step:deploy-preprod",
        kind: "deploy",
        place: "local",
        targetid: "deploy-preprod",
        title: "Deploy to preprod",
        environment: "preprod",
    },
    {
        id: "step:deploy-prod",
        kind: "deploy",
        place: "local",
        targetid: "deploy-prod",
        title: "Deploy to production",
        environment: "production",
    },
    {
        id: "workflow:nightly.yml",
        kind: "workflow",
        place: "github",
        targetid: "nightly.yml",
        title: "Nightly",
        file: "nightly.yml",
        dispatch: true,
        description: French
            ? "Toutes les suites sur GitHub, sans attendre 03:00."
            : "All the suites on GitHub, without waiting for 03:00.",
    },
    {
        id: "workflow:ci.yml",
        kind: "workflow",
        place: "github",
        targetid: "ci.yml",
        title: "CI",
        file: "ci.yml",
        automatic: true,
        description: French
            ? "Démarre seul à chaque push et pull request."
            : "Starts by itself on every push and pull request.",
    },
];

const plan: CicdPlan = { dir: "/projects/orbit-notes", at: Now, valid: true, present: true, actions, jobs: [] };

function last(state: CicdLast["state"], over: Partial<CicdLast> = {}): CicdLast {
    return { state, progress: -1, ...over };
}

// At rest: every last run ended, the nightly's red.
const IdleLasts: Record<string, CicdLast> = {
    ci: last("success", { startedat: Now - 3 * Hour - 6 * Min, finishedat: Now - 3 * Hour }),
    "build:gold": last("success", { startedat: Now - 50 * Hour - 9 * Min, finishedat: Now - 50 * Hour }),
    release: last("success", { startedat: Now - 9 * 24 * Hour, finishedat: Now - 9 * 24 * Hour }),
    "step:deploy-preprod": last("success", { startedat: Now - 26 * Hour, finishedat: Now - 26 * Hour }),
    "step:deploy-prod": last("success", { startedat: Now - 72 * Hour, finishedat: Now - 72 * Hour }),
    "workflow:nightly.yml": last("failure", {
        runid: nightly.id,
        source: "github",
        startedat: Now - 28 * Min,
        finishedat: Now - 5 * Min,
    }),
    "workflow:ci.yml": last("success", { startedat: Now - 3 * Hour - 9 * Min, finishedat: Now - 3 * Hour }),
};

// While things go: the CI and the release run, the nightly failed, the gold build and the CI on GitHub ended.
const BusyLasts: Record<string, CicdLast> = {
    ...IdleLasts,
    ci: last("running", { runid: ci.id, source: "ci", startedat: ci.startedat, usualms: ci.usualms, progress: 0.59 }),
    "build:gold": last("success", { startedat: Now - 2 * 24 * Hour - 9 * Min, finishedat: Now - 2 * 24 * Hour }),
    release: last("running", { source: "release", step: "notarize", startedat: release.startedat, tag: "v1.0.0-rc.1" }),
};

// The busiest day: the gold build and the pull request's CI run too.
const ManyLasts: Record<string, CicdLast> = {
    ...BusyLasts,
    "build:gold": last("running", {
        runid: gold.id,
        source: "build",
        step: "Package",
        startedat: gold.startedat,
        usualms: gold.usualms,
        progress: 0.6,
    }),
    "workflow:ci.yml": last("running", {
        runid: githubPr.id,
        source: "github",
        startedat: githubPr.startedat,
        usualms: githubPr.usualms,
        progress: 0.78,
    }),
};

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
        lasts: IdleLasts,
        ...over,
    };
}

const BusyAnswer: Partial<CicdLive> = {
    runs: [nightly, ci, release],
    queued: [queued],
    summary: { running: 2, failed: 1, queued: 1, lastendat: Now - 5 * Min },
    lasts: BusyLasts,
};

// Where each job of a local CI run goes, and why (#2984): jobs of the run handed to the remote CI, the remote run they give
// their verdict from, a job that came back here, and the run that waits for the remote one to start.
const RemoteRunId = 9154;
const RemoteRunUrl = `${Repo}/actions/runs/${RemoteRunId}`;
const LoadedWhy: Partial<CicdStep> = {
    why: "remote: this computer is loaded",
    whytext: { code: "mission.ci.overflow.loaded" },
};
const PinnedWhy: Partial<CicdStep> = {
    why: "local: this job needs this computer",
    whytext: { code: "mission.ci.placement.needsComputer" },
};

function here(
    id: string,
    name: string,
    lane: string,
    status: CicdStep["status"],
    over: Partial<CicdStep> = {}
): CicdStep {
    return step(id, name, status, { lane, place: "local", ...over });
}

function remoteJob(name: string, status: CicdRemote["status"], over: Partial<CicdRemote> = {}): CicdRemote {
    return { file: "ci.yml", name, runid: RemoteRunId, url: `${RemoteRunUrl}/job/${name}`, status, ...over };
}

function away(
    id: string,
    name: string,
    lane: string,
    status: CicdStep["status"],
    remote: CicdRemote[],
    over: Partial<CicdStep> = {}
): CicdStep {
    return step(id, name, status, {
        lane,
        place: "remote",
        ...LoadedWhy,
        where: `github-actions run ${RemoteRunId}`,
        url: RemoteRunUrl,
        remote,
        ...over,
    });
}

const mixed: CicdRun = {
    ...ci,
    steps: [
        here("ledger", "Ledger", "checks", "done"),
        here("lockfile", "Lockfile", "checks", "done"),
        away("typecheck", "Typecheck", "checks", "done", [remoteJob("Typecheck", "done", { conclusion: "success" })], {
            startedat: Now - 200_000,
            finishedat: Now - 110_000,
        }),
        away(
            "vitest",
            "Vitest",
            "front",
            "running",
            [remoteJob("Frontend", "running", { sub: "vitest run", subindex: 4, subtotal: 7 })],
            {
                startedat: Now - 111_000,
            }
        ),
        away("gotest", "Go tests", "back", "running", [remoteJob("Backend", "todo")], { startedat: Now - 111_000 }),
        here("build", "Build", "back", "todo", PinnedWhy),
    ],
    now: { index: 3, step: "Vitest", since: Now - 111_000 },
};

const remoteGithub: CicdRun = {
    id: `gh:${RemoteRunId}:1`,
    source: "github",
    place: "github",
    ref: String(RemoteRunId),
    name: "CI",
    state: "running",
    branch: "fix/1234-export-csv",
    sha: ci.sha,
    event: "push",
    attempt: 1,
    createdat: Now - 4 * Min,
    startedat: Now - 4 * Min,
    usualms: 9 * Min,
    url: RemoteRunUrl,
    serves: ["Typecheck", "Vitest", "Go tests"],
    steps: [
        step("typecheck", "Typecheck", "done"),
        step("frontend", "Frontend", "running", { startedat: Now - 111_000, usualms: 3 * Min }),
        step("backend", "Backend", "todo"),
    ],
    now: { index: 1, step: "Frontend", sub: "vitest run", subindex: 4, subtotal: 7 },
};

const RemoteRedWhy = {
    why: "The remote job ci.yml / Frontend ended in failure in GitHub Actions run 9154.",
    whytext: {
        code: "mission.ci.overflow.remoteRed",
        vars: { job: "ci.yml / Frontend", conclusion: "failure", run: String(RemoteRunId) },
    },
};

const remoteRed: CicdRun = {
    ...ci,
    state: "failure",
    pinned: true,
    cancel: false,
    finishedat: Now - 2 * Min,
    steps: [
        here("ledger", "Ledger", "checks", "done"),
        here("lockfile", "Lockfile", "checks", "done"),
        away("typecheck", "Typecheck", "checks", "done", [remoteJob("Typecheck", "done", { conclusion: "success" })], {
            startedat: Now - 200_000,
            finishedat: Now - 110_000,
        }),
        away("vitest", "Vitest", "front", "failed", [remoteJob("Frontend", "failed", { conclusion: "failure" })], {
            ...RemoteRedWhy,
            startedat: Now - 200_000,
            finishedat: Now - 2 * Min,
        }),
        away("gotest", "Go tests", "back", "done", [remoteJob("Backend", "done", { conclusion: "success" })], {
            startedat: Now - 200_000,
            finishedat: Now - 100_000,
        }),
        here("build", "Build", "back", "todo", PinnedWhy),
    ],
    now: undefined,
    failure: { step: "Vitest", detail: RemoteRedWhy.why, detailtext: RemoteRedWhy.whytext },
};

const waitingRemote: CicdRun = {
    ...ci,
    startedat: Now - 40_000,
    steps: [
        here("ledger", "Ledger", "checks", "done"),
        here("lockfile", "Lockfile", "checks", "done"),
        ...["typecheck", "vitest", "gotest"].map((id, i) =>
            away(
                id,
                ["Typecheck", "Vitest", "Go tests"][i],
                ["checks", "front", "back"][i],
                "todo",
                [remoteJob(["Typecheck", "Frontend", "Backend"][i], "todo", { runid: 0, url: undefined })],
                {
                    where: "",
                    url: "",
                    wait: "waiting for the remote run of a1b2c3d to start",
                    waittext: { code: "mission.ci.overflow.waitStart", vars: { sha: "a1b2c3d" } },
                }
            )
        ),
        here("build", "Build", "back", "todo", PinnedWhy),
    ],
    now: { index: 2, step: "Lockfile", since: Now - 40_000 },
    wait: "waiting for the remote run of a1b2c3d to start",
    waittext: { code: "mission.ci.overflow.waitStart", vars: { sha: "a1b2c3d" } },
};

const cameBack: CicdRun = {
    ...ci,
    steps: [
        here("ledger", "Ledger", "checks", "done"),
        here("lockfile", "Lockfile", "checks", "done"),
        away("typecheck", "Typecheck", "checks", "done", [remoteJob("Typecheck", "done", { conclusion: "success" })], {
            startedat: Now - 200_000,
            finishedat: Now - 110_000,
        }),
        here("vitest", "Vitest", "front", "running", {
            startedat: Now - 111_000,
            back: true,
            why: "local: no remote run ran ci.yml / Frontend on a1b2c3d",
            whytext: { code: "mission.ci.overflow.notCovered", vars: { jobs: "ci.yml / Frontend", sha: "a1b2c3d" } },
        }),
        here("gotest", "Go tests", "back", "todo"),
        here("build", "Build", "back", "todo", PinnedWhy),
    ],
    now: { index: 3, step: "Vitest", since: Now - 111_000 },
};

const Scenes: Record<string, CicdLive> = {
    places: answer({
        runs: [mixed, remoteGithub],
        summary: { running: 2, failed: 0, queued: 0, lastendat: Now - 3 * Hour },
        lasts: {
            ...BusyLasts,
            ci: last("running", { runid: mixed.id, source: "ci", startedat: mixed.startedat, progress: 0.59 }),
        },
    }),
    remotefail: answer({
        runs: [remoteRed],
        summary: { running: 0, failed: 1, queued: 0, lastendat: Now - 2 * Min },
    }),
    waitremote: answer({
        runs: [waitingRemote],
        summary: { running: 1, failed: 0, queued: 0, lastendat: Now - 3 * Hour },
        lasts: {
            ...BusyLasts,
            ci: last("running", {
                runid: waitingRemote.id,
                source: "ci",
                startedat: waitingRemote.startedat,
                progress: 0.2,
            }),
        },
    }),
    back: answer({
        runs: [cameBack],
        summary: { running: 1, failed: 0, queued: 0, lastendat: Now - 3 * Hour },
        lasts: {
            ...BusyLasts,
            ci: last("running", { runid: cameBack.id, source: "ci", startedat: cameBack.startedat, progress: 0.59 }),
        },
    }),
    live: answer(BusyAnswer),
    steps: answer(BusyAnswer),
    many: answer({
        runs: [nightly, ci, githubPr, release, gold],
        queued: [queued, approval],
        summary: { running: 4, failed: 1, queued: 2, lastendat: Now - 5 * Min },
        lasts: ManyLasts,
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
        lasts: { ci: ManyLasts.ci, "build:gold": ManyLasts["build:gold"] },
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
        return {
            text: run.source === "ci" ? vitestLog : releaseLog,
            shown: true,
            job: run.source === "ci" ? cicdLogJob(run) : undefined,
        };
    },
    cancel: async () => {},
    dismiss: async () => {},
    rerunFailed: async () => {},
    open: () => {},
    followRelease: () => {},
    showHistory: () => {},
};

// What starts an action does nothing here: the controls are drawn as the app draws them, a card opening under the ones that
// choose first.
const ActionsEnv = {
    Trigger: ({ view, render }: ActionTriggerProps) => {
        const menu = view.mode === "launch" && view.asks === "menu";
        const control = render({ onClick: () => {}, opens: menu ? { open: false } : undefined });
        // The cards of the CI, the builds and the release draw this wrapper under their control, as the app's do.
        return menu ? <div className="relative">{control}</div> : <>{control}</>;
    },
};

const project = {
    workspace: { oid: "w1" } as Workspace,
    dir: "/projects/orbit-notes",
    facts: { name: "orbit-notes" } as never,
};
const snapshot = { git: { trunk: "develop" }, gitat: Now, githubat: Now } as never;
// One pull request waits for a review, for the line to Integration over the blocks.
const github = { prs: [{ number: 1241, isDraft: false, baseRefName: "develop" }] } as never;

export default function CicdLivePreview() {
    const [tab, setTab] = useState<CicdTabId>("live");
    const [folded, setFolded] = useState<readonly string[]>(Folded);
    const folds: CicdLiveFoldState = {
        isOpen: (id) => !folded.includes(id),
        onToggle: (id: CicdLiveBlockId, open: boolean) =>
            setFolded((prev) => (open ? prev.filter((other) => other !== id) : [...prev, id])),
    };
    const live = Scene in Scenes ? Scenes[Scene] : Scenes.live;
    const steps =
        Scene === "steps"
            ? [ci.id, release.id]
            : ["places", "remotefail", "waitremote", "back"].includes(Scene)
              ? live.runs.filter((run) => run.source === "ci").map((run) => run.id)
              : [];
    const views = useMemo(() => cicdActionViews(plan, live?.lasts, Repo), [live]);
    return (
        <div
            className="@container flex flex-col overflow-hidden tabular-nums bg-(--block-bg-color) text-foreground"
            style={{ width: Width }}
            data-testid="cicd-live-frame"
        >
            <CicdHeader project={project} snapshot={snapshot} refresh={() => {}} tab={tab} setTab={setTab} />
            <div className="df-tile-room flex min-h-0 flex-1 flex-col gap-6 overflow-auto py-5">
                <ReviewsLine github={github} target="develop" dir={project.dir} />
                <CicdLiveEnvProvider value={env}>
                    <CicdActionsEnvContext.Provider value={ActionsEnv}>
                        <CicdLiveBlocks
                            live={live}
                            now={Now}
                            github={Repo}
                            actions={
                                WithActions ? (
                                    <CicdActionsBlock
                                        views={views}
                                        live={live}
                                        now={Now}
                                        ask={
                                            Ask ? (
                                                <SlotAsk
                                                    busy={Busy}
                                                    onAnswer={() => {}}
                                                    onCancel={() => {}}
                                                    className="mx-4 my-2"
                                                />
                                            ) : undefined
                                        }
                                    />
                                ) : undefined
                            }
                            unfolded={steps}
                            folds={folds}
                        />
                    </CicdActionsEnvContext.Provider>
                </CicdLiveEnvProvider>
            </div>
        </div>
    );
}
