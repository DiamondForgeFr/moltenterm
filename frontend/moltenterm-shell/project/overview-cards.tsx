// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The row of four cards under the line map (FR-MC-024, DS-MC-012), each the only home of its summary: Next public
// release (what waits on the trunk, by kind, and the milestone), Releases (the last release candidate and the last
// public release), Now (the CI on the trunk, the last local build, the last release, the agents: one flat line for each,
// what runs being in the "In progress" band above, #2188) and Project steps (the pipeline's overview steps, FR-MC-018).
// They are contributions like a mod's card (project-builtin-cards.tsx).

import { makeORef, useWaveObjectValue } from "@/app/store/wos";
import { cn, fireAndForget } from "@/util/util";
import { useMemo, useRef, useState } from "react";
import { AgentNameLockMark } from "../agent-name-lock-mark";
import { AgentMini } from "../agent-queue/agent-mini";
import { useArrival, useQueueClock, useQueueLaunches } from "../agent-queue/agent-queue-hooks";
import { placeOf, projectLine } from "../agent-queue/agent-queue-model";
import { NumberedText } from "../agent-queue/numbered-text";
import { SeeQueue, usePlacesText } from "../agent-queue/see-queue";
import { WaitingLine } from "../agent-queue/waiting-launch";
import {
    agentCallName,
    agentLabel,
    AgentStateInfo,
    agentStateLabel,
    agentStateMark,
    agentStateTitle,
    stateWithSubagents,
} from "../agent-state-model";
import { useWorkspaceAgentsData } from "../agent-state-reads";
import { agentWorkText, batchOriginOf } from "../agent-work-model";
import { useCompanionFollow } from "../companion/companion-follow";
import { useLocale, useT, useTCount } from "../i18n/i18n";
import { AdapterSteps } from "../mission/adapter-steps";
import { deliveredBy } from "../mission/builds-model";
import { latestRun, MissionSnapshot, toTreeData } from "../mission/mission-model";
import { openSetupTab } from "../mission/pipeline-tab-open";
import { NextPublicRelease, ReleaseHistory } from "../mission/release-state-panel";
import { showBuildInFolder, useDeliveredManifest } from "../mission/runs-view";
import { releaseState, treeRules } from "../mission/versions";
import { useFlipMove } from "../molten-motion";
import { MoltentermNotifications } from "../notifications-store";
import { usePaneStatus } from "../pane-status";
import { useBatchRun } from "../reviews/reviews-batch-client";
import { formatShortcutById } from "../shortcuts/format";
import { StateMark, StateMarkKind } from "../state-mark";
import { blockFolder, makePaneView } from "../status-bar-model";
import { MoltenButton } from "../suite/button";
import { DominoLoader } from "../suite/suite";
import {
    buildNowLine,
    CardTone,
    hasOverviewSteps,
    MaxSubagentsShown,
    nextReleaseView,
    NowLine,
    NowSubagents,
    nowSubagents,
    OverviewSection,
    releaseNowLine,
    releasesView,
    runningRelease,
    trunkCiLine,
} from "./overview-cards-model";
import { ProjectCardProps } from "./project-context";
import { workspaceAgents } from "./project-model";
import { buildInBand } from "./running-band-model";
import { useNow } from "./use-now";

const MaxAgentsShown = 5;
// The launches in line the card lists before "and N more waiting".
const MaxLaunchesShown = 5;

const ToneMarks: Record<Exclude<CardTone, "running">, StateMarkKind> = {
    success: "ready",
    failure: "blocked",
    neutral: "draft",
};

const ToneText: Record<CardTone, string> = {
    running: "text-[var(--mt-state-working)]",
    success: "text-success",
    failure: "text-danger",
    neutral: "text-muted",
};

const AgentStateText: Record<string, string> = {
    waiting: "text-[var(--mt-state-waiting)]",
    error: "text-danger",
    working: "text-[var(--mt-state-working)]",
    done: "text-success",
    idle: "text-muted",
};

function paletteShortcut(): string {
    return formatShortcutById("palette");
}

function useReleaseState(snapshot: MissionSnapshot) {
    const git = snapshot?.git;
    const tree = useMemo(() => (git ? toTreeData(git) : null), [git]);
    const state = useMemo(() => (tree ? releaseState(tree.tags, git.ahead ?? [], treeRules(tree)) : null), [tree, git]);
    return { tree, state };
}

// What runs shows the dominoes at icon size (DS-SHELL-154); the other tones keep their dot.
function Dot({ tone, className }: { tone: CardTone; className?: string }) {
    if (tone === "running") {
        return <DominoLoader className={cn("mt-dominos-icon text-[var(--mt-state-working)]", className)} />;
    }
    return <StateMark kind={ToneMarks[tone]} className={className} />;
}

// One flat line of the Now card: a mark, what it is, how it stands, and the action that follows from it (Rebuild).
// Nothing leaves the block (#2756): the state text is capped so the name keeps its room, and the actions are a group of
// their own that wraps under the line once the name part would fall under its minimum width. The tip holds it all.
function StatusLine({ line, testId, actions }: { line: NowLine; testId: string; actions?: React.ReactNode }) {
    return (
        <div
            className="flex min-w-0 flex-wrap items-center justify-end gap-x-2.5 gap-y-0.5 text-13"
            data-tip={[line.label, line.text, line.title].filter((s) => !!s).join("\n")}
            data-testid={testId}
        >
            <span className="flex min-w-[min(100%,12rem)] flex-1 items-center gap-2.5" data-testid={`${testId}-name`}>
                <Dot tone={line.tone} />
                <span className="min-w-0 flex-1 truncate text-primary" data-testid={`${testId}-label`}>
                    {line.label}
                </span>
                {line.text ? (
                    <span
                        className={cn("max-w-[60%] shrink-0 truncate text-12 tabular-nums", ToneText[line.tone])}
                        data-testid={`${testId}-state`}
                    >
                        {line.text}
                    </span>
                ) : null}
            </span>
            {actions ? (
                <span
                    className="flex min-w-0 flex-wrap items-center justify-end gap-x-2.5"
                    data-testid={`${testId}-actions`}
                >
                    {actions}
                </span>
            ) : null}
        </div>
    );
}

function SubHeading({ children }: { children: React.ReactNode }) {
    return <span className="text-12 text-muted">{children}</span>;
}

export function NextReleaseCard({ snapshot }: ProjectCardProps) {
    const locale = useLocale();
    const { state } = useReleaseState(snapshot);
    const github = snapshot?.github;
    const view = useMemo(
        () => nextReleaseView(state, snapshot?.git, github?.milestones, github?.state, snapshot?.nextrelease),
        [state, snapshot?.git, snapshot?.nextrelease, github, locale]
    );
    return <NextPublicRelease view={view} />;
}

export function ReleasesCard({ snapshot }: ProjectCardProps) {
    const locale = useLocale();
    const { state } = useReleaseState(snapshot);
    const proposal = snapshot?.nextrelease?.public;
    const view = useMemo(() => releasesView(state, proposal), [state, proposal, locale]);
    return <ReleaseHistory view={view} />;
}

// launchId: the queued launch this agent was started from, when it is one (#2995): its line was the launch's a moment
// ago, so it keeps its place in the list and comes in over the empty seat.
function AgentLine({ info: reported, dir, launchId }: { info: AgentStateInfo; dir: string; launchId?: string }) {
    const t = useT();
    useLocale();
    const arrival = useArrival(launchId);
    const view = useCompanionFollow(reported.blockid);
    const [expanded, setExpanded] = useState(false);
    const subs = nowSubagents(view, reported, expanded);
    // A lead idle or done while its sub-agents work is working in the background, as the Integration panel and the
    // activity indicator say, and not finished (#2294).
    const info = stateWithSubagents(reported, subs.rows.length + subs.hidden);
    const [block] = useWaveObjectValue<Block>(makeORef("block", info.blockid));
    const meta = block?.meta;
    const folder = blockFolder({ view: meta?.view, connection: meta?.connection, "cmd:cwd": meta?.["cmd:cwd"] });
    const paneState = usePaneStatus(folder, null);
    // What the agent works on comes before its folder's git state (#1123): a merge queue's agent sits on a detached
    // commit that says nothing of the PRs it rebases.
    const batchOrigin = batchOriginOf(meta);
    const batchRun = useBatchRun(batchOrigin ? dir : null, batchOrigin?.base);
    const work = agentWorkText(meta, batchRun?.blockid === info.blockid ? batchRun : null);
    const branch = !work && folder ? makePaneView(folder, paneState, null).branch : "";
    const goTo = () =>
        fireAndForget(() =>
            MoltentermNotifications.getInstance().goTo({
                workspaceid: info.workspaceid,
                tabid: info.tabid,
                blockid: info.blockid,
            })
        );
    return (
        <div className="flex min-w-0 flex-col" data-motion-key={launchId ?? reported.blockid}>
            <button
                type="button"
                onClick={goTo}
                data-tip={[agentStateTitle(info), branch, work, t("project.agents.goToPane")]
                    .filter((s) => !!s)
                    .join("\n")}
                className={cn(
                    "-mx-1 flex min-w-0 cursor-pointer flex-col rounded-6 px-1 py-0.5 text-left text-13 hover:bg-hover",
                    arrival && "mt-q-arrived"
                )}
                data-testid="project-agent"
            >
                <span className="flex min-w-0 items-center gap-2">
                    <AgentMini name={agentCallName(info)} mark={agentStateMark(info.state)} arrival={arrival} />
                    <span className="min-w-0 flex-1 truncate text-primary">{agentLabel(info)}</span>
                    {info.namelockedfor ? (
                        <AgentNameLockMark name={info.firstname} folder={info.namelockedfor} />
                    ) : null}
                    <span
                        className={cn(
                            "max-w-[55%] shrink-0 truncate text-12",
                            AgentStateText[info.state] ?? "text-muted"
                        )}
                    >
                        {agentStateLabel(info.state)}
                        {branch ? <span className="text-muted"> · {branch}</span> : null}
                    </span>
                </span>
                {work ? (
                    // The work gets its own line: it is what the developer reads the line for (#1123).
                    <span className="min-w-0 truncate pl-7 text-12 text-secondary" data-testid="project-agent-work">
                        {work}
                    </span>
                ) : null}
            </button>
            <AgentSubagents
                info={info}
                subs={subs}
                expanded={expanded}
                onToggle={() => setExpanded(!expanded)}
                onGoTo={goTo}
            />
        </div>
    );
}

// The agent's running sub-agents, as its companion lists them (#967, FR-MC-024): name, ticket, branch and state.
function AgentSubagents({
    info,
    subs,
    expanded,
    onToggle,
    onGoTo,
}: {
    info: AgentStateInfo;
    subs: NowSubagents;
    expanded: boolean;
    onToggle: () => void;
    onGoTo: () => void;
}) {
    const t = useT();
    useLocale();
    if (subs.rows.length === 0) {
        return null;
    }
    return (
        <ul
            className="ml-[5px] flex min-w-0 flex-col border-l border-border pl-3"
            aria-label={t("project.agents.subagents", { name: agentCallName(info) })}
            data-testid="project-subagents"
        >
            {subs.rows.map((row) => {
                // The ticket and the branch get a line of their own (#2756): beside the name they left it a few letters.
                const meta = [row.ticket, row.branch].filter((s) => !!s).join(" · ");
                return (
                    <li key={row.id} className="min-w-0">
                        <button
                            type="button"
                            onClick={onGoTo}
                            data-tip={[
                                row.name,
                                [row.stateLabel, meta].filter((s) => !!s).join(" · "),
                                row.configTitle,
                                t("project.agents.goToPane"),
                            ]
                                .filter((s) => !!s)
                                .join("\n")}
                            className="-mx-1 flex w-full min-w-0 cursor-pointer flex-col rounded-6 px-1 py-0.5 text-left text-12 hover:bg-hover"
                            data-testid="project-subagent"
                        >
                            <span className="flex min-w-0 items-center gap-2">
                                <StateMark kind="running" />
                                <span
                                    className="min-w-0 flex-1 truncate text-primary"
                                    data-testid="project-subagent-name"
                                >
                                    {row.name}
                                </span>
                                <span className="max-w-[45%] shrink-0 truncate text-[var(--mt-state-working)]">
                                    {row.stateLabel}
                                </span>
                            </span>
                            {meta ? (
                                <span className="min-w-0 truncate pl-4 text-muted" data-testid="project-subagent-meta">
                                    {meta}
                                </span>
                            ) : null}
                        </button>
                    </li>
                );
            })}
            {subs.hidden > 0 || (expanded && subs.rows.length > MaxSubagentsShown) ? (
                <li>
                    <MoltenButton
                        type="button"
                        variant="link"
                        size="sm"
                        onClick={onToggle}
                        className="pt-0.5"
                        data-testid="project-subagents-more"
                    >
                        {expanded ? t("project.agents.subagentsLess") : subs.moreLabel}
                    </MoltenButton>
                </li>
            ) : null}
        </ul>
    );
}

// The workspace's agents and, after them, the project's launches that wait for this computer to have room (FR-MC-056).
// The count beside the heading only appears when a launch waits: with no queue the card is what it always was.
function Agents({ workspaceId, dir }: { workspaceId: string; dir: string }) {
    const t = useT();
    const tc = useTCount();
    const placesText = usePlacesText();
    const data = useWorkspaceAgentsData(workspaceId);
    const agents = useMemo(() => workspaceAgents(data.states, workspaceId), [data, workspaceId]);
    const launches = useQueueLaunches();
    const now = useQueueClock(launches);
    const [showAll, setShowAll] = useState(false);
    const listRef = useRef<HTMLDivElement>(null);
    const view = useMemo(() => {
        const blocks = new Set(agents.map((a) => a.blockid));
        return projectLine(launches, dir, (blockId) => blocks.has(blockId), now);
    }, [launches, dir, agents, now]);
    const rows = [...view.pending, ...view.line];
    const shown = showAll ? rows : rows.slice(0, MaxLaunchesShown);
    const hidden = rows.length - shown.length;
    const shownAgents = agents.slice(0, MaxAgentsShown);
    useFlipMove(listRef, [
        shownAgents.map((a) => view.byBlock.get(a.blockid)?.id ?? a.blockid).join("|"),
        shown.map((l) => l.id).join("|"),
    ]);
    return (
        <div className="flex flex-col gap-1.5">
            <div className="flex items-baseline gap-2">
                <SubHeading>{t("project.agents.heading")}</SubHeading>
                {view.waiting > 0 ? (
                    <span className="ml-auto text-12 text-muted tabular-nums" data-testid="project-agents-count">
                        <NumberedText
                            text={t("project.agents.count", { working: agents.length, waiting: view.waiting })}
                        />
                    </span>
                ) : null}
            </div>
            {agents.length === 0 && rows.length === 0 ? (
                <p className="text-12 text-muted">{t("project.agents.none", { keys: paletteShortcut() })}</p>
            ) : (
                <div className="flex flex-col" data-testid="project-agents" ref={listRef}>
                    {shownAgents.map((info) => (
                        <AgentLine
                            key={view.byBlock.get(info.blockid)?.id ?? info.blockid}
                            info={info}
                            dir={dir}
                            launchId={view.byBlock.get(info.blockid)?.id}
                        />
                    ))}
                    {agents.length > MaxAgentsShown ? (
                        <span className="pt-0.5 text-11 text-muted">
                            {t("project.agents.more", { count: agents.length - MaxAgentsShown })}
                        </span>
                    ) : null}
                    {shown.length > 0 && agents.length > 0 ? <div className="mt-q-gap" /> : null}
                    {shown.map((launch) => (
                        <WaitingLine key={launch.id} launch={launch} line={view.line} all={launches} now={now} />
                    ))}
                    {hidden > 0 || (showAll && rows.length > MaxLaunchesShown) ? (
                        <div className="mt-q-more" data-testid="project-launches-more">
                            {hidden > 0 ? <span>{t("agentQueue.moreWaiting", { count: hidden })}</span> : null}
                            <MoltenButton
                                type="button"
                                variant="link"
                                size="sm"
                                onClick={() => setShowAll(!showAll)}
                                data-testid="project-launches-toggle"
                            >
                                {t(showAll ? "agentQueue.showFewer" : "agentQueue.showAll")}
                            </MoltenButton>
                        </div>
                    ) : null}
                    {view.line.length > 0 ? (
                        <SeeQueue
                            dir={dir}
                            testId="project-queue-link"
                            text={tc("queue.entry.mine", view.line.length, {
                                places: placesText(view.line.map((launch) => placeOf(launch, "computer"))),
                            })}
                        />
                    ) : null}
                </div>
            )}
        </div>
    );
}

// What happens now, one flat line for each thing (#2188): the CI on the trunk, the last local build, the last release,
// then the workspace's agents. What runs is a row of the band above, and its line here says "running, see above".
export function NowCard({ project, pipeline, runs, ci, startBuild, snapshot, releaseFollow }: ProjectCardProps) {
    const t = useT();
    useLocale();
    const trunk = snapshot?.git?.trunk;
    const { state } = useReleaseState(snapshot);
    const lastBuild = latestRun(runs, "build");
    const delivered = useDeliveredManifest(project.dir, lastBuild);
    const now = useNow(!!ci?.running);
    const ciLine = trunkCiLine(ci, trunk, now);
    const inBand = buildInBand(lastBuild);
    const buildLine = buildNowLine(lastBuild, inBand, now);
    const followed = releaseFollow?.run ?? null;
    const github = snapshot?.github;
    const releaseLine = releaseNowLine(
        state,
        followed && runningRelease(followed),
        now,
        github?.state === "ok" && github.errors?.releases == null ? (github.releases ?? []) : null
    );
    const rebuildable = lastBuild != null && !inBand && (pipeline?.builds ?? []).some((b) => b.id === lastBuild.stepid);
    const folder = lastBuild != null && !!lastBuild.artifact && deliveredBy(lastBuild, delivered) != null;
    return (
        <div className="flex flex-col gap-3" data-testid="project-now">
            <div className="flex flex-col gap-2">
                {ciLine ? <StatusLine line={ciLine} testId="project-now-ci" /> : null}
                <StatusLine
                    line={buildLine}
                    testId="project-now-build"
                    actions={
                        folder || rebuildable ? (
                            <>
                                {folder ? (
                                    <MoltenButton
                                        type="button"
                                        variant="link"
                                        tone="accent"
                                        onClick={() => showBuildInFolder(lastBuild)}
                                        className="shrink-0"
                                        data-testid="project-now-build-folder"
                                    >
                                        {t("mc.builds.showInFolder")}
                                    </MoltenButton>
                                ) : null}
                                {rebuildable ? (
                                    <MoltenButton
                                        type="button"
                                        variant="link"
                                        tone="accent"
                                        onClick={() => fireAndForget(() => startBuild(lastBuild.stepid))}
                                        className="shrink-0"
                                        data-testid="project-now-build-rebuild"
                                    >
                                        {t("project.now.rebuild")}
                                    </MoltenButton>
                                ) : null}
                            </>
                        ) : null
                    }
                />
                {releaseLine ? <StatusLine line={releaseLine} testId="project-now-release" /> : null}
            </div>
            <div className="h-px bg-border" />
            <Agents workspaceId={project.workspace?.oid} dir={project.dir} />
        </div>
    );
}

export function StepsCard({ project, projectName, pipeline, runs }: ProjectCardProps) {
    if (!hasOverviewSteps(pipeline)) {
        return null;
    }
    return (
        <div data-testid="project-steps">
            <AdapterSteps
                dir={project.dir}
                projectName={projectName}
                pipeline={pipeline}
                runs={runs}
                section={OverviewSection}
            />
        </div>
    );
}

// Where the Project steps card was: when the pipeline declares no overview step, the card gives its cell to the others
// and leaves this one discreet line under the row (#2188). It goes by itself once there are steps.
export function StepsHint({ project, projectName, pipeline }: ProjectCardProps) {
    const t = useT();
    const [error, setError] = useState<string>(null);
    if (hasOverviewSteps(pipeline)) {
        return null;
    }
    if (!pipeline) {
        return (
            <p className="px-1 text-12 text-muted" data-testid="project-steps-hint">
                {t("project.steps.noPipeline")}
            </p>
        );
    }
    return (
        <p className="flex flex-wrap items-baseline gap-x-2 px-1 text-12 text-muted" data-testid="project-steps-hint">
            <span>{t("project.steps.none", { section: OverviewSection })}</span>
            <MoltenButton
                type="button"
                variant="link"
                tone="accent"
                onClick={() => {
                    setError(null);
                    openSetupTab(project.dir, projectName, undefined, setError);
                }}
                data-testid="project-steps-add"
            >
                {t("project.steps.add")}
            </MoltenButton>
            <span>{t("project.steps.comesBack")}</span>
            {error ? <span className="text-danger">{error}</span> : null}
        </p>
    );
}
