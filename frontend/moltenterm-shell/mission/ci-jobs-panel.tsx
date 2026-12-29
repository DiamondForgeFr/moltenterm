// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The CI/CD panel's Jobs tab (#637, redesigned by trigger in #2698, epic #2693): every job of the project filed once under
// how it starts, in three blocks (on a schedule, by hand, on an event), each job a FactRow with what it is for, when it
// runs in words, what it waits for, its last result and how long it usually takes. The kit draws it (SectionBlock,
// GroupHeader band, FactRow, SearchField, SegmentedControl); the rules that file the jobs and word the rows are in
// ci-jobs-page-model.ts. The tab only reads: a job is opened at its line in its file, a job without a description can be
// described by the workspace's agent, as a change the developer reviews, and what someone starts has its Run. The plan is
// read when the tab opens and again when a workflow file, the pipeline or a run changes.

import { TabRpcClient } from "@/app/store/wshrpcutil";
import { cn, fireAndForget } from "@/util/util";
import {
    ArrowRight,
    CalendarClock,
    Cloud,
    FileCode,
    Filter,
    Gauge,
    GitCommitHorizontal,
    GitPullRequest,
    Hand,
    Laptop,
    ListChecks,
    Lock,
    MessageSquare,
    Play,
    Rocket,
    Server,
    ShieldCheck,
    Tag as TagIcon,
    Wand2,
    Workflow,
    Zap,
} from "lucide-react";
import { Fragment, lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { agentCallName, agentLabel, AgentStateInfo } from "../agent-state-model";
import { useWorkspaceAgentsData } from "../agent-state-reads";
import { useT } from "../i18n/i18n";
import { serverErrorText, serverText } from "../i18n/server-text";
import { MenuPopover } from "../menu/menu-popover";
import { openWebLink } from "../open-web-link";
import { workspaceAgents } from "../project/project-model";
import { BlockTag } from "../settings/settings-scope";
import { StateMark } from "../state-mark";
import { MoltenButton } from "../suite/button";
import { SegmentedControl } from "../suite/controls";
import { EmptyLine } from "../suite/empty-line";
import { FactRow } from "../suite/fact-row";
import { SearchField } from "../suite/fields";
import { GroupHeader } from "../suite/group-header";
import { Callout, Tag } from "../suite/labels";
import { PanelToolbar } from "../suite/panel-toolbar";
import { BlockRows, DominoLoader, SectionBlock, SuiteIcon } from "../suite/suite";
import { whileShown } from "../tab-activity";
import { openFileInPreview } from "../term-copy/term-copy";
import { everyInPanel, usePanelBlockId } from "../view360/offcarpet-model";
import { pathBaseName } from "../workspace-project";
import { useJobLauncher } from "./ci-jobs-launch";
import {
    CatalogueWorkflow,
    CiCatalogue,
    describeOutcome,
    JobDescribeResult,
    MissionJobDescribeCommand,
    MissionJobsCommand,
} from "./ci-jobs-model";
import {
    FactSymbol,
    filterJobs,
    groupJobs,
    JobBand,
    JobBandId,
    JobFilter,
    JobFilters,
    jobRow,
    JobRowContext,
    JobRowModel,
    JobStatus,
    localCiNote,
    localJobLasts,
    RelationSymbol,
    summarize,
} from "./ci-jobs-page-model";
import { PlacementApi, useJobPlacements, WhereChangeRow, WhereMenuButton, WhereTag } from "./ci-jobs-where";
import { bandDefaultNote } from "./ci-jobs-where-model";
import { CiRunRecord } from "./ci-model";
import { RemoteCiBlock, useCiRunners } from "./ci-runners-block";
import { CiRunners } from "./ci-runners-model";
import { CicdJob, CicdPlan, CicdTrigger, useCicdPlan } from "./cicd-live-client";
import { WorkflowRun } from "./github";
import { MissionRouteId, useCiState, useMissionRuns } from "./mission-client";
import { MissionSnapshot, PipelineDef } from "./mission-model";

// The Tune block (#2983) is code the entry bundle does not carry: it loads when the developer opens it.
const TuneBlockLoader = lazy(() => import("./ci-tune-block").then((m) => ({ default: m.TuneBlockHost })));

const JobsTimeoutMs = 15000;
// A job's "in 6 h" and "3 h ago" move slowly; a job that runs shows its seconds.
const IdleClockMs = 30000;
const RunningClockMs = 1000;

const IconClass = "size-3.5 shrink-0";

const FactSymbols: Record<FactSymbol, SuiteIcon> = {
    schedule: CalendarClock,
    manual: Hand,
    pullrequest: GitPullRequest,
    push: GitCommitHorizontal,
    tag: TagIcon,
    comment: MessageSquare,
    workflow: Workflow,
    event: Zap,
    condition: Filter,
    here: Laptop,
    pinned: Lock,
    remote: Cloud,
};

const RelationSymbols: Record<RelationSymbol, SuiteIcon> = {
    after: ArrowRight,
    call: Workflow,
    security: ShieldCheck,
    release: Rocket,
    tag: TagIcon,
    ci: ListChecks,
    verdict: Cloud,
};

const BlockIcons: Record<CicdTrigger, SuiteIcon> = {
    schedule: CalendarClock,
    manual: Hand,
    event: Zap,
};

type DescribeTarget = { kind: "workflow" | "local"; file?: string; job: string };

function readCatalogue(dir: string): Promise<CiCatalogue> {
    return TabRpcClient.wshRpcCall(MissionJobsCommand, { dir }, { route: MissionRouteId, timeout: JobsTimeoutMs });
}

function askDescribe(dir: string, blockId: string, target: DescribeTarget): Promise<JobDescribeResult> {
    return TabRpcClient.wshRpcCall(
        MissionJobDescribeCommand,
        { dir, blockid: blockId, ...target },
        { route: MissionRouteId, timeout: JobsTimeoutMs }
    );
}

function openAt(path: string, line: number, fromBlockId: string) {
    fireAndForget(() => openFileInPreview({ path, line: line > 0 ? line : undefined, conn: "" }, fromBlockId));
}

function AskAgent({ dir, target, agents }: { dir: string; target: DescribeTarget; agents: AgentStateInfo[] }) {
    const t = useT();
    const [outcome, setOutcome] = useState<{ ok: boolean; text: string }>(null);
    const [busy, setBusy] = useState(false);
    const [anchor, setAnchor] = useState<HTMLElement>(null);
    const buttonRef = useRef<HTMLButtonElement>(null);
    const send = (agent: AgentStateInfo) => {
        setAnchor(null);
        setBusy(true);
        fireAndForget(async () => {
            let result: JobDescribeResult = null;
            try {
                result = await askDescribe(dir, agent.blockid, target);
            } catch (e) {
                result = { sent: false, message: serverErrorText(e) };
            }
            setBusy(false);
            setOutcome(describeOutcome(result, agentCallName(agent)));
        });
    };
    const noAgent = agents.length === 0;
    return (
        <span className="flex flex-col items-start gap-1">
            <MoltenButton
                ref={buttonRef}
                variant="secondary"
                size="sm"
                type="button"
                disabled={noAgent || busy}
                data-tip={noAgent ? t("mc.jobs.ui.askNoAgent") : t("mc.jobs.ui.askTip")}
                onClick={(e) => {
                    e.stopPropagation();
                    if (agents.length === 1) {
                        send(agents[0]);
                        return;
                    }
                    setAnchor(buttonRef.current);
                }}
                className="inline-flex w-fit items-center gap-1.5"
                data-testid="ci-job-ask"
            >
                {busy ? <DominoLoader /> : <Wand2 className={IconClass} aria-hidden />}
                {t("mc.jobs.ui.ask")}
            </MoltenButton>
            {outcome ? (
                <span className={cn("text-11", outcome.ok ? "text-success" : "text-warning")} role="status">
                    {outcome.text}
                </span>
            ) : null}
            {anchor ? (
                <MenuPopover
                    anchor={anchor}
                    onClose={() => setAnchor(null)}
                    className="flex w-72 flex-col gap-1"
                    ariaLabel={t("mc.jobs.ui.askPick")}
                >
                    <div className="px-1 text-11 text-muted">{t("mc.jobs.ui.askPick")}</div>
                    {agents.map((agent) => (
                        <button
                            key={agent.blockid}
                            type="button"
                            onClick={() => send(agent)}
                            className="cursor-pointer rounded-6 px-2 py-1 text-left text-12 text-primary hover:bg-hover"
                        >
                            {agentLabel(agent)}
                            {agent.state && agent.state !== "idle" ? (
                                <span className="ml-1.5 text-11 text-muted">{agent.state}</span>
                            ) : null}
                        </button>
                    ))}
                </MenuPopover>
            ) : null}
        </span>
    );
}

function StatusText({ status }: { status: JobStatus }) {
    const t = useT();
    const running = status.kind === "running";
    // run-row.tsx stays out of this tab's code: it is imported by the Project band's lazy view alone (running-band.test.tsx).
    const mark = running ? (
        <DominoLoader className="mt-dominos-icon text-[var(--mt-state-running)]" />
    ) : (
        <StateMark kind={status.kind} />
    );
    const text = running ? <span className="text-[var(--mt-state-running)]">{status.text}</span> : status.text;
    if (!status.url) {
        return (
            <span className="inline-flex items-center gap-1.5" data-tip={status.tip}>
                {mark}
                {text}
            </span>
        );
    }
    return (
        <MoltenButton
            variant="link"
            type="button"
            onClick={() => fireAndForget(() => openWebLink(status.url))}
            className="inline-flex items-center gap-1.5"
            data-tip={[status.tip, t("mc.jobs.page.status.openRun")].filter(Boolean).join("\n")}
        >
            {mark}
            {text}
        </MoltenButton>
    );
}

function JobRowView({
    model,
    job,
    placement,
    dir,
    blockId,
    agents,
    running,
    onRun,
}: {
    model: JobRowModel;
    job: CicdJob;
    // Where each job of the local CI goes, and the means to change it (#2984).
    placement?: PlacementApi;
    dir: string;
    blockId: string;
    agents: AgentStateInfo[];
    // The action this job starts is already running.
    running: boolean;
    onRun: (event: React.MouseEvent) => void;
}) {
    const t = useT();
    const PlaceIcon = model.place === "local" ? Laptop : Cloud;
    const runTip = running
        ? t("mc.jobs.page.runningTip")
        : model.launch === "release"
          ? t("mc.jobs.page.runReleaseTip")
          : model.launchAsks
            ? t("mc.jobs.page.runAsksTip")
            : t("mc.jobs.page.runTip");
    return (
        <>
            <FactRow
                density={model.compact ? "compact" : "comfortable"}
                lead={model.lane ? <Tag>{model.lane}</Tag> : null}
                title={model.title}
                meta={
                    <>
                        {model.runner ? (
                            <Tag icon={Server} data-tip={t("mc.runners.placeTip", { label: model.runner })}>
                                {model.runner}
                            </Tag>
                        ) : model.place ? (
                            <Tag icon={PlaceIcon}>{t(`mc.jobs.page.place.${model.place}`)}</Tag>
                        ) : null}
                        {model.where ? <WhereTag where={model.where} /> : null}
                        <code className="text-(length:--df-text-meta) font-mono text-muted" data-tip={model.idTip}>
                            {model.idText}
                        </code>
                    </>
                }
                description={
                    model.description ??
                    (model.ask ? (
                        <span className="flex flex-col items-start gap-1.5">
                            <span className="text-muted italic">{t("mc.jobs.ui.noDescription")}</span>
                            <AskAgent dir={dir} target={model.ask} agents={agents} />
                        </span>
                    ) : undefined)
                }
                facts={model.facts.map((fact) => {
                    const Icon = FactSymbols[fact.symbol];
                    return {
                        icon: <Icon className={IconClass} aria-hidden />,
                        text: fact.code ? (
                            <>
                                {fact.text} <code className="text-(length:--df-text-meta) font-mono">{fact.code}</code>
                            </>
                        ) : (
                            fact.text
                        ),
                        tip: fact.tip,
                    };
                })}
                relations={
                    model.relations.length > 0 ? (
                        <>
                            {model.relations.map((relation) => (
                                <Tag
                                    key={relation.text}
                                    icon={RelationSymbols[relation.symbol]}
                                    data-tip={relation.tip}
                                >
                                    {relation.text}
                                </Tag>
                            ))}
                        </>
                    ) : undefined
                }
                status={
                    <>
                        <StatusText status={model.status} />
                        {model.usual ? (
                            <span className="text-muted" data-tip={t("mc.jobs.page.status.usualTip")}>
                                · {model.usual}
                            </span>
                        ) : null}
                    </>
                }
                actions={
                    <>
                        {model.where && placement ? (
                            <WhereMenuButton job={job} where={model.where} api={placement} />
                        ) : null}
                        {model.launch ? (
                            <MoltenButton
                                variant="secondary"
                                size="sm"
                                type="button"
                                disabled={running}
                                onClick={onRun}
                                className="inline-flex items-center gap-1.5"
                                data-tip={runTip}
                                data-testid="ci-job-run"
                            >
                                <Play className="size-3" aria-hidden />
                                {t(model.launchAsks ? "mc.jobs.page.runAsks" : "mc.jobs.page.run")}
                            </MoltenButton>
                        ) : null}
                        <MoltenButton
                            variant="icon"
                            type="button"
                            disabled={!model.open}
                            onClick={() => model.open && openAt(model.open.path, model.open.line, blockId)}
                            aria-label={t("mc.jobs.ui.openFile")}
                            data-tip={t("mc.jobs.ui.openFile")}
                            data-testid="ci-job-open"
                        >
                            <FileCode className={IconClass} aria-hidden />
                        </MoltenButton>
                    </>
                }
                data-testid="ci-job"
            />
            {model.where && placement ? (
                <WhereChangeRow change={placement.changes[job.key]} where={model.where} />
            ) : null}
        </>
    );
}

export type CiJobsPageProps = {
    plan: CicdPlan;
    catalogue: CiCatalogue;
    ciRuns: readonly CiRunRecord[];
    workflowRuns: readonly WorkflowRun[];
    pipeline: PipelineDef;
    pipelinePath: string;
    now: number;
    agents: AgentStateInfo[];
    dir: string;
    blockId: string;
    query: string;
    filter: JobFilter;
    onQuery: (query: string) => void;
    onFilter: (filter: JobFilter) => void;
    // Starts what a manual job names; the job's action is "running" while its last run is.
    onRun: (job: CicdPlan["jobs"][number], kind: JobRowModel["launch"], event: React.MouseEvent) => void;
    // A failure to say above the blocks (a launch that did not start).
    notice?: React.ReactNode;
    // The Remote CI block (#2982), first in the tab: where the jobs that leave this computer run.
    remote?: React.ReactNode;
    // Where each job of the local CI goes and the means to change it (#2984, FR-MC-053).
    placement?: PlacementApi;
    // What the Remote CI block read of the project's own machines: a job of the local CI that goes remote on one is named by
    // the machine's label (#2982).
    runners?: CiRunners;
    // The Tune block (#2983, FR-MC-052), first in the tab when the developer opens it with the toolbar's Tune.
    tune?: React.ReactNode;
    tuneOpen?: boolean;
    onTune?: () => void;
};

function bandTitleKey(id: JobBandId): string {
    return `mc.jobs.page.bands.${id}`;
}

function SummaryBar({
    plan,
    jobs,
    now,
    query,
    filter,
    onQuery,
    onFilter,
    tuneOpen,
    onTune,
}: Pick<CiJobsPageProps, "plan" | "now" | "query" | "filter" | "onQuery" | "onFilter" | "tuneOpen" | "onTune"> & {
    jobs: CicdPlan["jobs"];
}) {
    const t = useT();
    const summary = summarize(jobs, plan.jobs.length, now);
    return (
        <div className="sticky top-0 z-10 bg-(--block-bg-color)">
            <PanelToolbar
                layout="wrap"
                density="snug"
                tone="note"
                className="gap-x-4 gap-y-2 px-4"
                data-testid="ci-jobs-summary"
            >
                <span className="min-w-0 grow text-(length:--df-text-row) text-secondary" data-testid="ci-jobs-counts">
                    <span className="font-semibold text-primary">{summary.jobs}</span>
                    {summary.parts.map((part) => ` · ${part}`).join("")}
                    {summary.next ? (
                        <>
                            {" · "}
                            {summary.next.label} <span className="text-primary">{summary.next.value}</span>
                        </>
                    ) : null}
                </span>
                {/* The track keeps its words and wraps under the field when the row is narrow: a compact track's host takes
                    only the room its row leaves it, and this row is as wide as its content, so it spilled over the field
                    (#2744). The counts grow, so the row stands at the right of their line, and at the start of its own. */}
                <span className="flex min-w-0 flex-wrap items-center gap-2" data-testid="ci-jobs-find">
                    <SearchField
                        value={query}
                        onChange={(e) => onQuery(e.target.value)}
                        onClear={() => onQuery("")}
                        clearLabel={t("common.clearSearch")}
                        placeholder={t("mc.jobs.page.search")}
                        aria-label={t("mc.jobs.page.search")}
                        className="w-48"
                    />
                    <SegmentedControl
                        size="sm"
                        label={t("mc.jobs.page.filter.label")}
                        segments={JobFilters.map((value) => ({
                            value,
                            label: t(`mc.jobs.page.filter.${value}`),
                            mark:
                                value === "local" ? (
                                    <Laptop className={IconClass} aria-hidden />
                                ) : value === "github" ? (
                                    <Cloud className={IconClass} aria-hidden />
                                ) : undefined,
                        }))}
                        selected={filter}
                        onSelect={onFilter}
                    />
                    {onTune ? (
                        <MoltenButton
                            variant="secondary"
                            size="sm"
                            type="button"
                            active={tuneOpen}
                            aria-pressed={tuneOpen}
                            onClick={onTune}
                            className="inline-flex items-center gap-1.5"
                            data-tip={t("mc.tune.buttonTip")}
                            data-testid="ci-jobs-tune"
                        >
                            <Gauge className={IconClass} aria-hidden />
                            {t("mc.tune.button")}
                        </MoltenButton>
                    ) : null}
                </span>
            </PanelToolbar>
        </div>
    );
}

export function CiJobsPage(props: CiJobsPageProps) {
    const { plan, catalogue, ciRuns, workflowRuns, pipeline, pipelinePath, now, agents, dir, blockId, query, filter } =
        props;
    const t = useT();
    const placements = props.placement?.placements;
    const shown = useMemo(
        () => filterJobs(plan.jobs, query, filter, placements),
        [plan.jobs, query, filter, placements]
    );
    const blocks = useMemo(() => groupJobs(shown), [shown]);
    const ctx: JobRowContext = useMemo(
        () => ({
            now,
            jobs: plan.jobs,
            actions: plan.actions,
            workflows: new Map((catalogue?.workflows ?? []).map((wf) => [wf.file, wf] as const)),
            workflowRuns,
            locals: localJobLasts(ciRuns),
            pipelinePath,
            securityChecks: pipeline?.ci?.security?.checks ?? [],
            hasRelease: (pipeline?.release?.rc?.length ?? 0) + (pipeline?.release?.public?.length ?? 0) > 0,
            placements,
            runners: props.runners,
        }),
        [now, plan, catalogue, workflowRuns, ciRuns, pipelinePath, pipeline, placements, props.runners]
    );
    const models = useMemo(() => new Map(shown.map((job) => [job.id, jobRow(job, ctx)] as const)), [shown, ctx]);
    const localNote = useMemo(
        () =>
            localCiNote(
                plan.jobs.filter((job) => job.kind === "local"),
                plan.jobs,
                plan.statuses === "github"
            ),
        [plan]
    );
    const defaultNote = bandDefaultNote(placements);
    const unreadable = (catalogue?.workflows ?? []).filter((wf) => wf.error);
    const undescribed = [...models.values()].some((model) => model.ask);
    const notices = [
        props.notice,
        plan.present && !plan.valid && plan.errors?.length ? (
            <Callout key="problems" tone="warning" compact>
                {t("mc.jobs.page.pipelineProblems", { errors: plan.errors.join(" ") })}
            </Callout>
        ) : null,
        ...unreadable.map((wf: CatalogueWorkflow) => (
            <Callout key={wf.file} tone="danger" compact>
                {t("mc.jobs.ui.unreadable", { error: `${wf.file}: ${serverText(wf.errortext, wf.error)}` })}
            </Callout>
        )),
        undescribed && agents.length === 0 ? (
            <Callout key="noagent" compact>
                {t("mc.jobs.ui.askNoAgent")}
            </Callout>
        ) : null,
    ].filter(Boolean);
    const row = (jobId: string) => {
        const job = shown.find((j) => j.id === jobId);
        const model = models.get(jobId);
        return (
            <JobRowView
                key={jobId}
                model={model}
                job={job}
                placement={props.placement}
                dir={dir}
                blockId={blockId}
                agents={agents}
                running={model.launch != null && job.last?.state === "running"}
                onRun={(event) => props.onRun(job, model.launch, event)}
            />
        );
    };
    const band = (bandOfBlock: JobBand) => {
        const head = (
            <GroupHeader
                form="band"
                title={t(bandTitleKey(bandOfBlock.id))}
                count={bandOfBlock.jobs.length}
                inset={16}
            />
        );
        const rows = <BlockRows>{bandOfBlock.jobs.map((job) => row(job.id))}</BlockRows>;
        if (bandOfBlock.id !== "local") {
            return (
                <Fragment key={bandOfBlock.id}>
                    {head}
                    {rows}
                </Fragment>
            );
        }
        // The note belongs to the band: it stands under its head without the body's gap, as the head and the rows do.
        return (
            <div key={bandOfBlock.id}>
                {head}
                <p className="pt-3 pb-3 text-(length:--df-text-row) text-secondary" data-testid="ci-jobs-local-note">
                    {localNote}
                    {defaultNote ? (
                        <>
                            {" "}
                            <span className="text-primary" data-testid="ci-jobs-default-note">
                                {defaultNote}
                            </span>
                        </>
                    ) : null}
                </p>
                {rows}
            </div>
        );
    };
    return (
        <div className="flex min-w-0 flex-col" data-testid="ci-jobs">
            <SummaryBar
                plan={plan}
                jobs={shown}
                now={now}
                query={query}
                filter={filter}
                onQuery={props.onQuery}
                onFilter={props.onFilter}
                tuneOpen={props.tuneOpen}
                onTune={props.onTune}
            />
            <div className="df-tile-room flex min-w-0 flex-col gap-6 py-5">
                {props.tune}
                {props.remote}
                {notices.length > 0 ? <div className="flex flex-col gap-2">{notices}</div> : null}
                {plan.jobs.length === 0 ? <EmptyLine pad="lg">{t("mc.jobs.page.none")}</EmptyLine> : null}
                {plan.jobs.length > 0 && blocks.length === 0 ? (
                    <EmptyLine pad="lg" data-testid="ci-jobs-nomatch">
                        {t("mc.jobs.page.noMatch")}
                    </EmptyLine>
                ) : null}
                {blocks.map((block) => (
                    <SectionBlock
                        key={block.trigger}
                        title={t(`mc.jobs.page.blocks.${block.trigger}.title`)}
                        icon={BlockIcons[block.trigger]}
                        count={<BlockTag>{block.count}</BlockTag>}
                        description={t(`mc.jobs.page.blocks.${block.trigger}.note`)}
                        data-testid={`ci-jobs-block-${block.trigger}`}
                    >
                        {block.trigger === "schedule" ? (
                            <BlockRows>{block.bands.flatMap((b) => b.jobs).map((job) => row(job.id))}</BlockRows>
                        ) : (
                            block.bands.map(band)
                        )}
                    </SectionBlock>
                ))}
            </div>
        </div>
    );
}

function useJobsClock(running: boolean): number {
    const panelId = usePanelBlockId();
    const [now, setNow] = useState(Date.now());
    useEffect(() => {
        setNow(Date.now());
        return everyInPanel(
            panelId,
            whileShown(running ? RunningClockMs : IdleClockMs),
            () => setNow(Date.now()),
            "mission-jobs-clock"
        );
    }, [panelId, running]);
    return now;
}

function runsStamp(runs: readonly { id: string; state?: string; status?: string }[]): string {
    return (runs ?? [])
        .slice(0, 12)
        .map((run) => `${run.id}:${run.state ?? run.status}`)
        .join(",");
}

export function CiJobsTab({
    dir,
    snapshot,
    blockId,
    workspaceId,
    tuneOpen,
    onTuneOpen,
}: {
    dir: string;
    snapshot: MissionSnapshot;
    blockId: string;
    workspaceId: string;
    // The Tune block (#2983) is open: the toolbar's Tune and the panel's nudge open it, its close tool and the toolbar's
    // Tune close it.
    tuneOpen?: boolean;
    onTuneOpen?: (open: boolean) => void;
}) {
    const t = useT();
    const [catalogue, setCatalogue] = useState<CiCatalogue>(null);
    const [error, setError] = useState<string>(null);
    const [query, setQuery] = useState("");
    const [filter, setFilter] = useState<JobFilter>("all");
    const agentData = useWorkspaceAgentsData(workspaceId);
    const agents = useMemo(() => workspaceAgents(agentData.states, workspaceId), [agentData, workspaceId]);
    const missionRuns = useMissionRuns(dir);
    const { state: ci } = useCiState(dir);
    const workflowsStamp = snapshot?.workflowsstamp ?? "";
    const pipeline = snapshot?.pipeline?.valid ? snapshot.pipeline.pipeline : null;
    const pipelineKey = JSON.stringify(pipeline ?? null);
    // What moves a job's row: the files, the pipeline, GitHub's runs, and the local runs and builds starting or ending.
    const planStamp = [
        workflowsStamp,
        pipelineKey,
        snapshot?.githubat ?? 0,
        runsStamp(missionRuns),
        runsStamp(ci?.runs),
    ].join("|");
    const { plan } = useCicdPlan(dir, planStamp);
    const runners = useCiRunners(dir, [workflowsStamp, pipelineKey].join("|"));
    const placement = useJobPlacements(dir, planStamp);
    useEffect(() => {
        if (!dir) {
            return;
        }
        let cancelled = false;
        fireAndForget(async () => {
            try {
                const next = await readCatalogue(dir);
                if (!cancelled && next?.dir === dir) {
                    setCatalogue(next);
                    setError(null);
                }
            } catch (e) {
                if (!cancelled) {
                    setError(serverErrorText(e));
                }
            }
        });
        return () => {
            cancelled = true;
        };
    }, [dir, workflowsStamp]);
    const projectName = snapshot?.pipeline?.pipeline?.name || pathBaseName(dir);
    const launcher = useJobLauncher({ dir, projectName, snapshot, runs: missionRuns });
    const going = (plan?.jobs ?? []).some((job) => job.last?.state === "running") || ci?.running != null;
    const now = useJobsClock(going);
    if (plan == null) {
        return (
            <div className="df-tile-room py-5">
                {error ? (
                    <Callout tone="danger">{t("mc.jobs.ui.loadFailed", { error })}</Callout>
                ) : (
                    <Callout busy>{t("mc.jobs.ui.loading")}</Callout>
                )}
            </div>
        );
    }
    return (
        <>
            <CiJobsPage
                plan={plan}
                catalogue={catalogue}
                ciRuns={ci?.runs ?? []}
                workflowRuns={snapshot?.github?.runs ?? []}
                pipeline={pipeline}
                pipelinePath={snapshot?.pipeline?.path ?? ""}
                now={now}
                agents={agents}
                dir={dir}
                blockId={blockId}
                query={query}
                filter={filter}
                onQuery={setQuery}
                onFilter={setFilter}
                onRun={(job, kind, event) => launcher.run(job, kind, event)}
                remote={
                    <RemoteCiBlock
                        state={runners}
                        dir={dir}
                        blockId={blockId}
                        now={now}
                        pipelinePath={snapshot?.pipeline?.path ?? ""}
                        workflows={(catalogue?.workflows ?? []).map((wf) => ({ file: wf.file, path: wf.path }))}
                    />
                }
                placement={placement}
                runners={runners.answer}
                tuneOpen={tuneOpen}
                onTune={onTuneOpen ? () => onTuneOpen(!tuneOpen) : undefined}
                tune={
                    tuneOpen ? (
                        <Suspense fallback={null}>
                            <TuneBlockLoader
                                dir={dir}
                                blockId={blockId}
                                now={now}
                                stamp={[pipelineKey, runsStamp(ci?.runs)].join("|")}
                                onClose={() => onTuneOpen?.(false)}
                            />
                        </Suspense>
                    ) : null
                }
                notice={
                    launcher.error ? (
                        <Callout tone="danger" compact>
                            <MoltenButton
                                variant="link"
                                type="button"
                                onClick={launcher.clearError}
                                className="text-left"
                            >
                                {launcher.error}
                            </MoltenButton>
                        </Callout>
                    ) : null
                }
            />
            {launcher.dialogs}
        </>
    );
}
