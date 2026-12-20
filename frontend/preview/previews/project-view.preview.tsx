// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The Project view's cards and its "In progress" band (#2613, FR-MC-024) on an invented project, under the view's own
// content wrapper (ProjectBody), so the blocks, the tiles' room and the band's heat are the real ones. The line map and
// the header are left out: they are not blocks.
// ?state=idle|ci|running|waiting|failed what runs (default running: a gold build under way and a branch's CI whose jobs
// are part done; ci: the CI run alone), ?ci=0 without the CI run, ?ci=failed a CI run with a failed job, ?ci=trunk the CI run is on develop, ?w=N the view's width in px,
// ?theme=light, ?lang=fr, ?steps=1 a pipeline that declares steps for the overview (the fourth card): one with a
// description whose last run failed nine days ago, printing why (#2756), one that succeeded, one never run;
// ?agents=1 two agents in the workspace. The gold build was delivered, so its line offers Show in folder and Rebuild.
// ?header=1 the Project panel's header above the cards, with the gold marker (FR-REL-009): ?line=open a release line is open
// (the Build menu offers it and the trunk, the marker says where the installed gold stands: ?gold=behind|current|other,
// ?source=trunk the developer kept the trunk), ?line=none no line is open (the menu offers a gold for the next release, whose
// confirmation lists its tickets; ?blocked=1 with two tickets of the milestone still open). ?line=open is also an RC
// (FR-REL-010): the header has its two rows and the RC's block stands under it, open with a conflict to hand to an agent
// and a ticket to carry; ?block=folded a block with nothing to do, folded on its line. ?choice=1 the freeze's confirmation
// offers the commit of the gold and the head of the trunk (the Release menu's Freeze, with no line open).

import { TabRpcClient } from "@/app/store/wshrpcutil";
import { useEffect, useMemo, useState } from "react";
import { AgentStates } from "../../moltenterm-shell/agent-state-store";
import { I18nModel } from "../../moltenterm-shell/i18n/i18n";
import { CiJobRecord, CiState } from "../../moltenterm-shell/mission/ci-model";
import {
    MissionBuildsCommand,
    MissionBuildSourceCommand,
    MissionCancelTicketCommand,
    MissionFreezePreviewCommand,
    MissionLineShipsCommand,
    MissionLogCommand,
    MissionMoveTicketsCommand,
    MissionRefreshCommand,
} from "../../moltenterm-shell/mission/mission-client";
import { MissionSnapshot, PipelineDef, RunRecord } from "../../moltenterm-shell/mission/mission-model";
import { ReleaseFacts, releaseRun } from "../../moltenterm-shell/mission/release-run";
import type { ReleaseFollow } from "../../moltenterm-shell/mission/release-run-panel";
import { NextStationHeader } from "../../moltenterm-shell/project/next-station-header";
import { BuiltinProjectCards, RcBlockCardId } from "../../moltenterm-shell/project/project-builtin-cards";
import { layoutProjectCards, shownProjectCards } from "../../moltenterm-shell/project/project-cards";
import { ProjectCardProps } from "../../moltenterm-shell/project/project-context";
import { ProjectBody } from "../../moltenterm-shell/project/project-view";
import { installPreviewRpc } from "../mock/preview-rpc";
import { rcLineFacts, RcName } from "../mock/rc-line-fixture";
import { shipsReport } from "../mock/ships-fixture";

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
const WithAgents = query.get("agents") === "1";
const WithHeader = query.get("header") === "1";
const LineDemo = query.get("line");
const GoldDemo = query.get("gold") ?? "behind";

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
        remoteurl: "https://github.com/acme/notes",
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
    // What the collector works out for the number (FR-REL-011, `molten release plan`): the first public number is a choice.
    nextrelease: {
        public: { channel: "public", how: "decision", base: "1.0.0", version: "1.0.0", tag: "v1.0.0", reason: "" },
        rc: { channel: "rc", how: "decision", base: "1.0.0", version: "1.0.0-13", tag: "v1.0.0-13", reason: "" },
    },
    pipeline: { path: ".molten/project.json", present: true, valid: true, errors: [], warnings: [] },
};

// ?line=open is an RC too (FR-REL-010): the header band has its two rows, and the RC's block stands under the map. The
// milestones are the RC's, due in four days, and the one after it.
if (LineDemo === "open") {
    const waiting = snapshot.git.ahead.slice(0, 9).map((c) => c.sha);
    snapshot.git.tags = [{ name: "v1.1.0", sha: "t11", date: new Date(Date.now() - 40 * Day).toISOString() }];
    snapshot.git.lastpublic = "v1.1.0";
    snapshot.line = { ...rcLineFacts(Date.now()), waitingshas: waiting };
    snapshot.github.milestones = [
        {
            number: 2,
            title: "1.2.0",
            open_issues: 0,
            closed_issues: 16,
            due_on: new Date(Date.now() + 4 * Day).toISOString(),
            html_url: "https://example.test/milestone/2",
        },
        {
            number: 3,
            title: "1.3.0",
            open_issues: 11,
            closed_issues: 0,
            due_on: new Date(Date.now() + 32 * Day).toISOString(),
            html_url: "https://example.test/milestone/3",
        },
    ];
    const lineNumber = { how: "line" as const, base: "1.2.0", level: "minor" as const, source: RcName, reason: "" };
    snapshot.nextrelease = {
        public: { ...lineNumber, channel: "public", version: "1.2.0", tag: "v1.2.0" },
        rc: { ...lineNumber, channel: "rc", version: "1.2.0-2", tag: "v1.2.0-2" },
        following: [snapshot.github.milestones[1]],
    };
    if (query.get("block") === "folded") {
        snapshot.line = {
            ...snapshot.line,
            fixes: snapshot.line.fixes.filter((f) => f.state !== "conflict"),
            toline: [],
        };
    }
}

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
    steps: WithSteps
        ? [
              {
                  id: "explain-next",
                  title: "Explain the next version",
                  section: "timeline",
                  description:
                      "Explains which version comes next, and why, from the commits since the last public release.",
                  run: "./scripts/explain-next.sh",
              },
              { id: "lint", title: "Lint", section: "timeline", run: "task lint" },
              {
                  id: "docs",
                  title: "Check the documentation links",
                  section: "timeline",
                  description: "Opens every link of the documentation site and lists the broken ones.",
                  run: "task docs:links",
              },
          ]
        : [],
} as unknown as PipelineDef;

const ExplainLog = [
    "Reading the commits since the last public release…",
    "Found 214 commits on develop.",
    "No public release yet: the first version is a decision, not a derivation.",
    "exit status 1",
].join("\n");

function stepRuns(): RunRecord[] {
    if (!WithSteps) {
        return [];
    }
    const step = (over: Partial<RunRecord>): RunRecord => ({
        id: "s0",
        dir: Dir,
        kind: "step",
        stepid: "explain-next",
        command: "./scripts/explain-next.sh",
        startedat: Date.now() - 9 * Day,
        finishedat: Date.now() - 9 * Day + 4000,
        state: "failure",
        exit: 1,
        phases: [],
        logsize: ExplainLog.length,
        ...over,
    });
    return [
        step({}),
        step({
            id: "s1",
            stepid: "lint",
            command: "task lint",
            state: "success",
            exit: 0,
            startedat: Date.now() - 2 * Day,
        }),
    ];
}

function seedAgents() {
    if (!WithAgents) {
        return;
    }
    AgentStates.getInstance().apply([
        {
            blockid: "a1",
            tabid: "t1",
            workspaceid: "w1",
            agent: "claude",
            agentname: "Claude Code",
            firstname: "Flore",
            state: "working",
            since: Date.now() - 12 * Min,
            version: 1,
        },
        {
            blockid: "a2",
            tabid: "t2",
            workspaceid: "w1",
            agent: "codex",
            agentname: "Codex",
            firstname: "Basile",
            state: "waiting",
            since: Date.now() - 3 * Min,
            version: 1,
        },
    ]);
}

const LineHead = "7c2e4b1d0f3a9e8b6c5d4a3b2c1d0e9f8a7b6c5d";
const InstalledGold = "5a4b3c2d1e0f9a8b7c6d5e4f3a2b1c0d9e8f7a6b";

// The builds' facts (FR-MC-012, FR-REL-009): the gold's manifest, and with ?line the release line, what the developer kept,
// where the installed gold stands against the line, or the milestone a gold for the next release would freeze.
function buildsFacts() {
    const delivered = new Date(earlier.finishedat).toISOString();
    if (LineDemo == null) {
        return { builds: [{ id: "gold", last: { commit: earlier.commit, builtAt: delivered } }] };
    }
    const open = LineDemo === "open";
    const gold = {
        id: "gold",
        title: "Gold",
        kind: "gold",
        last: { commit: InstalledGold, builtAt: delivered, branch: open ? "rc-1.2.0" : "develop" },
    };
    const trunk = { trunk: "develop", trunksha: "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678", builds: [gold] };
    if (!open) {
        return {
            ...trunk,
            next: { version: "1.2.0", milestone: "1.2.0", opencount: query.get("blocked") === "1" ? 2 : 0 },
        };
    }
    const installed =
        GoldDemo === "current"
            ? { commit: LineHead, branch: "rc-1.2.0", current: true, known: true, online: true, count: 0 }
            : GoldDemo === "other"
              ? { commit: InstalledGold, branch: "develop", current: false, known: true, online: false, count: 0 }
              : {
                    commit: InstalledGold,
                    branch: "rc-1.2.0",
                    current: false,
                    known: true,
                    online: true,
                    count: 3,
                    tickets: [214, 211, 207],
                };
    return {
        ...trunk,
        trunkchanges: 4,
        source: query.get("source") === "trunk" ? "trunk" : "line",
        line: { name: "rc-1.2.0", version: "1.2.0", commit: LineHead },
        gold: installed,
    };
}

const TrunkHead = "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678";

// The open tickets the preview has moved or cancelled, which its next read no longer lists.
const Settled = new Set<number>();

function freezePreview(data?: { choice?: boolean; at?: string }) {
    const open = [
        { number: 219, title: "Export breaks on notes with a table", url: "https://example.test/issues/219" },
        { number: 220, title: "A crash when the folder is read-only", url: "https://example.test/issues/220" },
    ].filter((issue) => query.get("blocked") === "1" && !Settled.has(issue.number));
    // The Release menu's Freeze reads the choice: the commit of the installed gold by default, and the trunk's head.
    const choice = data?.choice
        ? {
              defaultcommit: InstalledGold,
              defaultsubject: "feat(#207): the sidebar keeps its width between launches",
              defaultkind: "gold",
              head: TrunkHead,
              headsubject: "fix(#214): a note that lost its title on reopening",
              headahead: 3,
          }
        : {};
    return {
        version: "1.2.0",
        line: "rc-1.2.0",
        milestone: "1.2.0",
        url: "https://example.test/milestone/2",
        commit: data?.choice ? data.at || InstalledGold : TrunkHead,
        subject: "fix(#214): a note that lost its title on reopening",
        since: "v1.0.0-12",
        ...choice,
        tickets: [
            { number: 214, title: "A note that lost its title on reopening", types: ["fix"] },
            { number: 211, title: "Search finds notes by their tags", types: ["feat"] },
            { number: 207, title: "The sidebar keeps its width between launches", types: ["feat"] },
            { number: 203, title: "Pasting an image no longer duplicates it", types: ["fix"] },
        ],
        moretickets: 12,
        open,
        opencount: open.length,
        moves: [
            { number: 3, title: "1.3.0" },
            { number: 4, title: "2.0.0" },
        ],
    };
}

// What wavesrv would answer for the cards' own reads: the gold build's manifest (so its line offers Show in folder)
// and the steps' logs. Everything else answers nothing, as in the other previews.
function installMissionAnswers() {
    installPreviewRpc("preview:project-view");
    const answers: Record<string, (data: any) => unknown> = {
        [MissionBuildsCommand]: () => buildsFacts(),
        [MissionBuildSourceCommand]: () => ({}),
        [MissionRefreshCommand]: () => snapshot,
        [MissionFreezePreviewCommand]: (data) => freezePreview(data),
        [MissionLineShipsCommand]: () => shipsReport("all", Date.now()),
        [MissionMoveTicketsCommand]: (data) => {
            const moved = data?.ticket ? [data.ticket] : [219, 220];
            moved.forEach((n) => Settled.add(n));
            return { milestone: data?.to ?? "1.3.0", moved };
        },
        [MissionCancelTicketCommand]: (data) => {
            Settled.add(data?.ticket);
            return null;
        },
        [MissionLogCommand]: (data) => {
            const text = data?.runid === "s0" ? ExplainLog : "";
            return { text: data?.from > 0 ? "" : text, size: text.length };
        },
    };
    TabRpcClient.wshRpcCall = ((command: string, data: any) =>
        Promise.resolve(answers[command]?.(data) ?? null)) as typeof TabRpcClient.wshRpcCall;
}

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
    artifact: "/builds/gold/Orbit Notes",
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
    runs.push(...stepRuns());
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
        installMissionAnswers();
        seedAgents();
        I18nModel.getInstance()
            .whenReady()
            .then(() => setReady(true));
    }, []);
    const props = useMemo(cardProps, []);
    const laid = layoutProjectCards(BuiltinProjectCards);
    const regions = {
        ...laid,
        header: [],
        map: shownProjectCards(
            laid.map.filter((card) => card.id === RcBlockCardId),
            props
        ),
    };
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
            {WithHeader ? <NextStationHeader {...props} /> : null}
            <ProjectBody regions={regions} rowCards={rowCards} props={props} />
        </div>
    );
}
