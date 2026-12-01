// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The kit pieces of the CI/CD redesign (#2694, epic #2638, mockup #2693 v5) on invented data (the project orbit-notes): the
// pipeline block with its bar of BarTools that fits its line (BarPlace, BlockBar), the runs under it (RunRow folded, with
// StepBar and its one line; compact, under GroupHeader bands), a run unfolded (StepTimeline and the log, RunUnfolded), the
// facts rows of a Jobs list (FactRow under bands) and the compact SegmentedControl of a panel header.
// ?section=bar|runs|unfolded|facts|header|timeline shows one part (default: all), ?w=N the width of the frame in px
// (default 1180), ?theme=light, ?lang=fr, ?bar=tight|narrow only shows the bar's block at that width, ?fluid=1 with
// ?section=bar one pipeline block as wide as the window, which the gutter sweep resizes to prove the fitting in pixels at
// every width: --surface page --page "preview=suite-run-kit&section=bar&fluid=1&lang=en". ?picked=prepare|cut|build the
// release row's phase picked on its bar (the pressed segment's liseré, the line naming it).

import {
    Activity,
    Boxes,
    ChevronDown,
    Cloud,
    Globe,
    Hammer,
    History,
    Laptop,
    ListChecks,
    Moon,
    Play,
    Rocket,
    Server,
    Workflow,
} from "lucide-react";
import { LinkChip } from "../../moltenterm-shell/companion/companion-tasks";
import { I18nModel } from "../../moltenterm-shell/i18n/i18n";
import { RowMark, RunLogArea, RunRow, RunSteps, RunUnfolded } from "../../moltenterm-shell/mission/run-row";
import type { BandRow, RowPhase } from "../../moltenterm-shell/mission/run-row-model";
import "../../moltenterm-shell/molten-button.css";
import "../../moltenterm-shell/moltenterm-shell.css";
import { StateMark } from "../../moltenterm-shell/state-mark";
import { stepMark } from "../../moltenterm-shell/step-mark";
import { BarPlace, BarTool } from "../../moltenterm-shell/suite/bar-tool";
import { MoltenButton } from "../../moltenterm-shell/suite/button";
import "../../moltenterm-shell/suite/button.css";
import { SegmentedControl } from "../../moltenterm-shell/suite/controls";
import { EmptyLine } from "../../moltenterm-shell/suite/empty-line";
import { FactRow } from "../../moltenterm-shell/suite/fact-row";
import { GroupHeader } from "../../moltenterm-shell/suite/group-header";
import { Tag } from "../../moltenterm-shell/suite/labels";
import { PanelToolbar } from "../../moltenterm-shell/suite/panel-toolbar";
import { StepTimeline } from "../../moltenterm-shell/suite/step-timeline";
import { BlockCount, BlockRows, SectionBlock } from "../../moltenterm-shell/suite/suite";

const query = new URLSearchParams(globalThis.location?.search);
if (query.get("lang")) {
    I18nModel.getInstance().setLanguageSetting(query.get("lang"));
}
if (query.get("theme") === "light") {
    globalThis.document?.documentElement.classList.add("mt-light", "df-light");
}
const Only = query.get("section");
const Width = Number(query.get("w")) || 1180;
const Fluid = query.get("fluid") === "1";
const Now = Date.now();
const Min = 60_000;

const Icon = "size-3.5 shrink-0";

function phase(id: string, label: string, status: RowPhase["status"], progress = "", current = false): RowPhase {
    return {
        id,
        label,
        status,
        fill: status === "done" ? 1 : 0,
        current,
        progress,
        says:
            status === "done" ? "done" : status === "running" ? "running" : status === "failed" ? "failed" : "to come",
    };
}

const ci: BandRow = {
    id: "ci",
    kind: "work",
    tone: "working",
    name: "Local CI · fix/1234-export-csv",
    context: "This computer · a1b2c3d · asked by the agent Lucie",
    note: "",
    phases: [
        phase("ledger", "Ledger · checks", "done"),
        phase("lockfile", "Lockfile · checks", "done"),
        phase("typecheck", "Typecheck · checks", "done"),
        phase("vitest", "Vitest · front", "running", "1 min 51", true),
        phase("gotest", "Go tests · back", "todo"),
        phase("build", "Build · back", "todo"),
    ],
    startedat: Now - 4 * Min - 12_000,
    endedat: 0,
    estimateMs: 7 * Min,
};

const github: BandRow = {
    id: "gh",
    kind: "work",
    tone: "working",
    name: "GitHub Actions · CI of PR #1234",
    context: "GitHub · pull_request · fix/1234-export-csv",
    note: "",
    phases: [
        phase("lint", "Lint", "done"),
        phase("front", "Frontend", "done"),
        phase("back", "Backend", "running", "62 %", true),
        phase("pack", "Package", "todo"),
    ],
    startedat: Now - 7 * Min,
    endedat: 0,
    estimateMs: 9 * Min,
};

const release: BandRow = {
    id: "rel",
    kind: "release",
    tone: "working",
    name: "Release candidate 1.0.0",
    context: "branch rc-1.0.0 · tag v1.0.0-rc.1 pushed",
    note: "",
    phases: [
        phase("prepare", "Prepare: notes and number", "done"),
        phase("cut", "Cut: branch rc-1.0.0, tag v1.0.0-rc.1", "done"),
        phase("build", "Build: release.yml › build", "running", "notarize", true),
        phase("publish", "Publish the GitHub release", "todo"),
        phase("back", "Back to develop", "todo"),
    ],
    startedat: Now - 31 * Min,
    endedat: 0,
    estimateMs: 0,
};

const nightly: BandRow = {
    id: "nightly",
    kind: "work",
    tone: "failed",
    name: "Nightly",
    context: "GitHub · scheduled · develop @ 9f8e7d6",
    note: "Full suites: 3 Go tests failed in pkg/sync",
    phases: [phase("full", "Full suites", "failed", "", true)],
    startedat: Now - 23 * Min,
    endedat: Now,
    estimateMs: 0,
};

const gold: BandRow = {
    id: "gold",
    kind: "build",
    tone: "working",
    name: "Build gold",
    context: "local build · develop @ 9f8e7d6",
    note: "",
    phases: [
        phase("prepare", "Prepare", "done"),
        phase("frontend", "Frontend", "done"),
        phase("wavesrv", "Wavesrv", "done"),
        phase("package", "Package", "running", "60 %", true),
        phase("install", "Install", "todo"),
    ],
    startedat: Now - 5 * Min - 12_000,
    endedat: 0,
    estimateMs: 9 * Min,
};

const waiting: BandRow[] = [
    {
        id: "q1",
        kind: "work",
        tone: "waiting",
        name: "CI · develop (push)",
        context: "fix(#1233): filters keep their order · awaited by the release rc-1.0.0",
        note: "",
        phases: [],
        startedat: 0,
        endedat: 0,
        estimateMs: 0,
    },
    {
        id: "q2",
        kind: "work",
        tone: "waiting",
        name: "Local CI · feature/1240-tags",
        context: "asked by the agent Bastien · starts as soon as the local CI is free",
        note: "",
        phases: [],
        startedat: 0,
        endedat: 0,
        estimateMs: 0,
    },
];

const finished: { row: BandRow; ok: boolean; place: "local" | "github"; took: string; age: string }[] = [
    {
        row: {
            ...gold,
            id: "f1",
            tone: "working",
            name: "Local CI · develop",
            context: "9f8e7d6 · 6 jobs green",
            phases: [],
        },
        ok: true,
        place: "local",
        took: "6 min 00",
        age: "3 h ago",
    },
    {
        row: {
            ...gold,
            id: "f2",
            tone: "failed",
            name: "CI · PR #1240",
            context: "feature/1240-tags · Frontend failed",
            phases: [],
        },
        ok: false,
        place: "github",
        took: "9 min 00",
        age: "26 h ago",
    },
    {
        row: {
            ...gold,
            id: "f3",
            tone: "working",
            name: "Deploy to preprod",
            context: "develop @ 9f8e7d6 · preprod.orbit.test",
            phases: [],
        },
        ok: true,
        place: "local",
        took: "1 min 40",
        age: "yesterday, 18:02",
    },
];

function place(where: "local" | "github") {
    return <Tag icon={where === "local" ? Laptop : Cloud}>{where === "local" ? "This computer" : "GitHub"}</Tag>;
}

function Journal() {
    return (
        <MoltenButton variant="secondary" type="button" className="inline-flex items-center gap-1.5 rounded-4">
            Log
            <i className="fa fa-solid fa-chevron-down text-11" aria-hidden />
        </MoltenButton>
    );
}

function ActionBar({ open }: { open?: boolean }) {
    return (
        <>
            <BarPlace icon={Laptop} label="On this computer" />
            <BarTool
                label="Local CI · running, Vitest 1 min 51"
                icon={ListChecks}
                text="Local CI"
                mark={<RowMark tone="working" />}
            />
            <BarTool
                label="Gold build · running, Package 60 %"
                icon={Hammer}
                text="Gold"
                mark={<RowMark tone="working" />}
            />
            <BarTool
                label="Release · running, notarize"
                icon={Rocket}
                text="Release"
                mark={<RowMark tone="working" />}
            />
            <BarTool
                label="Preprod · succeeded yesterday"
                icon={Server}
                text="Preprod"
                mark={<StateMark kind="ready" />}
            />
            <BarTool label="Prod · succeeded 3 days ago" icon={Globe} text="Prod" mark={<StateMark kind="ready" />} />
            <BarPlace icon={Cloud} label="On GitHub" />
            <BarTool
                label="Nightly · failed 23 min ago"
                icon={Moon}
                text="Nightly"
                mark={<StateMark kind="blocked" />}
            />
            <BarTool
                label={open ? "Fold the actions" : "All the actions"}
                tip={open ? "Fold the actions" : "All the actions, with what each one does"}
                expanded={!!open}
            >
                <ChevronDown className="df-bar-icon" aria-hidden />
            </BarTool>
        </>
    );
}

function PipelineBlock({
    children,
    width,
    testId = "kit-pipeline",
}: {
    children?: React.ReactNode;
    width?: number;
    testId?: string;
}) {
    return (
        <div className="@container" style={width ? { width } : undefined}>
            <SectionBlock
                title="Pipeline"
                icon={Workflow}
                count={
                    <BlockCount className="hidden @min-[40rem]:inline-flex" data-testid="kit-activity">
                        <RowMark tone="working" />
                        <span className="tabular-nums text-[var(--mt-state-running)]">4 running</span>
                        <span className="text-muted">·</span>
                        <StateMark kind="blocked" />
                        <span className="tabular-nums text-[var(--mt-state-blocked-text)]">1 failed</span>
                    </BlockCount>
                }
                actions={<ActionBar />}
                data-testid={testId}
            >
                {children}
            </SectionBlock>
        </div>
    );
}

function Runs() {
    const actions = (cancel: boolean) => (
        <>
            <Journal />
            {cancel ? (
                <MoltenButton variant="secondary" type="button" className="inline-flex items-center gap-1.5 rounded-4">
                    Cancel
                </MoltenButton>
            ) : null}
        </>
    );
    return (
        <PipelineBlock>
            <BlockRows data-testid="kit-runs">
                <RunRow
                    row={nightly}
                    now={Now}
                    phasesLabel="Steps of Nightly"
                    actions={actions(false)}
                    testId="kit-run-nightly"
                />
                <RunRow
                    row={ci}
                    now={Now}
                    phasesLabel="Steps of the local CI"
                    actions={actions(true)}
                    testId="kit-run-ci"
                />
                <RunRow
                    row={github}
                    now={Now}
                    phasesLabel="Steps of the CI"
                    actions={actions(false)}
                    testId="kit-run-github"
                />
                <RunRow
                    row={release}
                    now={Now}
                    phasesLabel="Steps of the release"
                    actions={actions(false)}
                    picked={query.get("picked") ?? undefined}
                    onPick={() => {}}
                    testId="kit-run-release"
                />
                <RunRow
                    row={gold}
                    now={Now}
                    phasesLabel="Steps of the build"
                    actions={actions(true)}
                    testId="kit-run-gold"
                />
            </BlockRows>
            <GroupHeader form="band" title="Waiting" count={waiting.length} inset={38} />
            <BlockRows>
                {waiting.map((row, i) => (
                    <RunRow
                        key={row.id}
                        row={row}
                        now={Now}
                        phasesLabel=""
                        density="compact"
                        place={place(i === 0 ? "github" : "local")}
                        timeText={i === 0 ? "queued" : "2nd"}
                        age={i === 0 ? "for 2 min" : "for 1 min"}
                        actions={
                            <MoltenButton variant="ghost" size="sm" type="button">
                                {i === 0 ? "On GitHub" : "Remove"}
                            </MoltenButton>
                        }
                    />
                ))}
            </BlockRows>
            <GroupHeader
                form="band"
                title="Finished recently"
                count={finished.length}
                inset={38}
                actions={
                    <MoltenButton variant="link" type="button">
                        All the history
                    </MoltenButton>
                }
            />
            <BlockRows>
                {finished.map((f) => (
                    <RunRow
                        key={f.row.id}
                        row={f.row}
                        now={Now}
                        phasesLabel=""
                        density="compact"
                        mark={<StateMark kind={f.ok ? "ready" : "blocked"} />}
                        place={place(f.place)}
                        timeText={f.took}
                        age={f.age}
                        actions={
                            <MoltenButton variant="ghost" size="sm" type="button">
                                Log
                            </MoltenButton>
                        }
                    />
                ))}
            </BlockRows>
        </PipelineBlock>
    );
}

const vitestLog = [
    " RUN  v3.2.4 /projects/orbit-notes",
    " ✓ frontend/notes/export-csv.test.ts (14 tests) 212ms",
    " ✓ frontend/notes/editor.test.tsx (38 tests) 1.4s",
    " ✓ frontend/notes/search.test.ts (22 tests) 380ms",
    " ✓ frontend/sync/queue.test.ts (9 tests) 96ms",
    " ❯ frontend/sync/conflict.test.ts (12 tests | 4 skipped)",
    " ❯ frontend/export/columns.test.ts 7/18",
].join("\n");

const releaseLog = [
    "▶ phase: build",
    "The tag v1.0.0-rc.1 started release.yml (run 9154).",
    "Waiting for release.yml on v1.0.0-rc.1…",
    "  build (macos-14): running · step notarize",
    "  build (ubuntu-22.04): succeeded in 11 min 40",
    "  publish: waiting for build",
].join("\n");

function Unfolded() {
    return (
        <PipelineBlock>
            <BlockRows>
                <RunRow
                    row={ci}
                    now={Now}
                    phasesLabel="Steps of the local CI"
                    actions={<Journal />}
                    testId="kit-run-ci-open"
                >
                    <RunUnfolded
                        steps={<RunSteps row={ci} title="Local CI" />}
                        log={<RunLogArea log={vitestLog} bare />}
                    />
                </RunRow>
                <RunRow
                    row={release}
                    now={Now}
                    phasesLabel="Steps of the release"
                    actions={<Journal />}
                    testId="kit-run-release-open"
                >
                    <RunUnfolded steps={<RunSteps row={release} />} log={<RunLogArea log={releaseLog} bare />} />
                </RunRow>
            </BlockRows>
        </PipelineBlock>
    );
}

function Timeline() {
    return (
        <div
            className="@container flex flex-col gap-8"
            style={{ width: Math.min(Width, 520) }}
            data-testid="kit-timelines"
        >
            <StepTimeline
                title="Local CI"
                label="Steps of the local CI"
                steps={[
                    { text: "Ledger · checks", status: "completed", meta: "14:02" },
                    { text: "Lockfile · checks", status: "completed", meta: "14:03" },
                    { text: "Typecheck · checks", status: "completed", meta: "14:04" },
                    { text: "Vitest · front", status: "in_progress", meta: "1 min" },
                    { text: "Go tests · back", status: "pending" },
                    { text: "Build · back", status: "pending" },
                ]}
                time="in progress · 1 min"
                words={{ done: "Done", current: "Step in progress", todo: "To do", folded: (n) => `${n} steps done` }}
                mark={stepMark}
                data-testid="kit-timeline-ci"
            />
            <StepTimeline
                title="Release candidate 1.0.0"
                label="Steps of the release"
                steps={[
                    { text: "Prepare: notes and number", status: "completed", meta: "14:02" },
                    { text: "Cut: branch rc-1.0.0, tag v1.0.0-rc.1", status: "completed", meta: "14:07" },
                    {
                        text: "Build: release.yml › build",
                        status: "in_progress",
                        meta: "24 min",
                        trail: (
                            <LinkChip
                                agent={{
                                    id: "gh",
                                    name: "",
                                    state: "working",
                                    ticket: 0,
                                    description: "",
                                    kind: "macos-14",
                                    model: "notarize",
                                }}
                            />
                        ),
                    },
                    { text: "Publish the GitHub release", status: "pending" },
                    { text: "Back to develop", status: "pending" },
                ]}
                time="in progress · 24 min"
                words={{ done: "Done", current: "Step in progress", todo: "To do", folded: (n) => `${n} steps done` }}
                mark={stepMark}
                data-testid="kit-timeline-release"
            />
            <StepTimeline
                title="Nightly"
                label="Steps of the nightly"
                steps={[
                    { text: "Lint", status: "completed" },
                    { text: "Full suites", status: "failed", meta: "3 tests failed" },
                    { text: "Package", status: "waiting", meta: "waits for you" },
                    { text: "Publish", status: "pending" },
                ]}
                time="failed"
                timeTone="failed"
                words={{
                    done: "Done",
                    current: "Step in progress",
                    todo: "To do",
                    failed: "Failed",
                    waiting: "Waiting",
                    folded: (n) => `${n} step done`,
                }}
                mark={stepMark}
                data-testid="kit-timeline-failed"
            />
        </div>
    );
}

function Facts() {
    const lane = (name: string) => <Tag>{name}</Tag>;
    return (
        <div className="@container" style={{ width: Width }}>
            <SectionBlock title="Manual" icon={Play} count={<BlockCount>5</BlockCount>} data-testid="kit-facts">
                <GroupHeader form="band" title="Local CI" count={3} first />
                <BlockRows>
                    <FactRow
                        density="compact"
                        title="Vitest"
                        meta={
                            <>
                                {lane("front")}
                                <Tag icon={Laptop}>This computer</Tag>
                            </>
                        }
                        description="Runs the frontend unit tests."
                        facts={[
                            {
                                icon: <Hammer className={Icon} />,
                                text: "Started here, by an agent, or before the gold build",
                            },
                            { icon: <History className={Icon} />, text: "Usually 1 min 40" },
                        ]}
                        relations={
                            <>
                                <Tag>after Typecheck</Tag>
                                <Tag>the release waits for it</Tag>
                            </>
                        }
                        status={
                            <>
                                <StateMark kind="ready" />
                                succeeded 3 h ago
                            </>
                        }
                        actions={
                            <MoltenButton variant="secondary" size="sm" type="button">
                                Run
                            </MoltenButton>
                        }
                        data-testid="kit-fact-vitest"
                    />
                    <FactRow
                        density="compact"
                        title="Go tests"
                        meta={lane("back")}
                        description="Runs the backend tests."
                        facts={[
                            {
                                icon: <Hammer className={Icon} />,
                                text: "Started here, by an agent, or before the gold build",
                            },
                        ]}
                        status={
                            <>
                                <StateMark kind="blocked" />
                                failed 26 h ago
                            </>
                        }
                        actions={
                            <MoltenButton variant="secondary" size="sm" type="button">
                                Run
                            </MoltenButton>
                        }
                    />
                </BlockRows>
                <GroupHeader form="band" title="Builds" count={1} />
                <BlockRows>
                    <FactRow
                        title="Gold"
                        meta={<Tag icon={Laptop}>This computer</Tag>}
                        description="Builds the local app from develop and installs it."
                        facts={[
                            {
                                icon: <Boxes className={Icon} />,
                                text: "5 phases: prepare, frontend, wavesrv, package, install",
                            },
                            { icon: <ListChecks className={Icon} />, text: "Checks the commit with the CI first" },
                        ]}
                        status="Never run"
                        actions={
                            <MoltenButton variant="secondary" size="sm" type="button">
                                Build
                            </MoltenButton>
                        }
                        data-testid="kit-fact-gold"
                    />
                </BlockRows>
            </SectionBlock>
        </div>
    );
}

const Tabs = [
    { value: "live", label: "Live", icon: Activity },
    { value: "jobs", label: "Jobs", icon: ListChecks },
    { value: "history", label: "History", icon: History },
    { value: "builds", label: "Builds and releases", icon: Boxes },
];

function Header() {
    const widths = [Width, 560];
    return (
        <div className="flex flex-col gap-6">
            {widths.map((w) => (
                <div key={w} style={{ width: w }}>
                    <PanelToolbar
                        layout="line"
                        density="roomy"
                        className="min-w-0 flex-nowrap gap-2"
                        data-testid={`kit-header-${w}`}
                    >
                        <span className="min-w-0 truncate text-secondary text-12">orbit-notes · develop</span>
                        <SegmentedControl
                            variant="tabs"
                            label="CI/CD"
                            compact
                            selected="live"
                            onSelect={() => {}}
                            className="shrink-0"
                            segments={Tabs.map((tab) => ({
                                value: tab.value,
                                label: tab.label,
                                mark: <tab.icon className={Icon} aria-hidden />,
                            }))}
                        />
                    </PanelToolbar>
                </div>
            ))}
            <div style={{ width: Width }}>
                <PanelToolbar layout="line" density="roomy" data-testid="kit-header-always">
                    <SegmentedControl
                        variant="radio"
                        label="Where it runs"
                        compact="always"
                        selected="all"
                        onSelect={() => {}}
                        segments={[
                            { value: "all", label: "All", mark: <Boxes className={Icon} aria-hidden /> },
                            { value: "local", label: "This computer", mark: <Laptop className={Icon} aria-hidden /> },
                            { value: "github", label: "GitHub", mark: <Cloud className={Icon} aria-hidden /> },
                        ]}
                    />
                </PanelToolbar>
            </div>
        </div>
    );
}

function Bar() {
    const widths =
        Only === "bar" && query.get("bar") ? (query.get("bar") === "narrow" ? [560] : [760]) : [1180, 900, 760, 560];
    if (Fluid) {
        return (
            <PipelineBlock testId="kit-pipeline-fluid">
                <EmptyLine pad="block" loose>
                    Nothing is running, neither on this computer nor on GitHub.
                </EmptyLine>
            </PipelineBlock>
        );
    }
    return (
        <div className="flex flex-col gap-10">
            {widths.map((w) => (
                <PipelineBlock key={w} width={w} testId={`kit-pipeline-${w}`}>
                    <EmptyLine pad="block" loose>
                        Nothing is running, neither on this computer nor on GitHub.
                    </EmptyLine>
                </PipelineBlock>
            ))}
        </div>
    );
}

export default function SuiteRunKitPreview() {
    const show = (name: string) => Only == null || Only === name;
    return (
        <div
            className="df-tile-room flex min-w-0 flex-col gap-12 py-6"
            style={Fluid ? { width: "100%" } : { width: Width + 120 }}
        >
            {show("bar") ? <Bar /> : null}
            {show("runs") ? (
                <div className="@container" style={{ width: Width }}>
                    <Runs />
                </div>
            ) : null}
            {show("unfolded") ? (
                <div className="@container" style={{ width: Width }}>
                    <Unfolded />
                </div>
            ) : null}
            {show("timeline") ? <Timeline /> : null}
            {show("facts") ? <Facts /> : null}
            {show("header") ? <Header /> : null}
        </div>
    );
}
