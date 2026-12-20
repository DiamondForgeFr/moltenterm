// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The History tab of the CI/CD panel (#2699, epic #2693, mockup v5): every run of the project, on this computer and on GitHub,
// by day with a filter; then the trunk and release branches' latest CI, which a release waits on; then the scheduled
// workflows. It replaces the CI local and CI remote tabs. Everything is composed from the suite's kit (SectionBlock,
// GroupHeader band, the compact RunRow, StepTimeline through RunSteps, FactRow, BlockEmpty); nothing here draws a mark, a band
// or a bar. The data comes in as props and the commands through HistoryEnv, so the preview server and the tests draw it
// without wavesrv.

import { cn, fireAndForget } from "@/util/util";
import {
    CalendarClock,
    Cloud,
    ExternalLink,
    History,
    Laptop,
    List,
    Radio,
    Rocket,
    RotateCcw,
    TriangleAlert,
} from "lucide-react";
import { createContext, Fragment, useContext, useEffect, useRef, useState } from "react";
import { useT } from "../i18n/i18n";
import { serverErrorText, serverText } from "../i18n/server-text";
import { StateMark } from "../state-mark";
import { MoltenButton } from "../suite/button";
import { SegmentedControl } from "../suite/controls";
import { BlockEmpty } from "../suite/empty-line";
import { FactRow } from "../suite/fact-row";
import { GroupHeader } from "../suite/group-header";
import { Callout, Tag } from "../suite/labels";
import { StepBar, type StepBarStep, type StepStatus } from "../suite/step-timeline";
import { BlockRows, LoadingState, SectionBlock, type SuiteIcon } from "../suite/suite";
import { ago, duration, when } from "../time-format";
import type { BranchCiAnswer } from "./branch-ci";
import { CiPrepareJob, shortSha } from "./ci-model";
import { RerunConfirm } from "./ci-row-actions";
import {
    type CiPipelineFact,
    filterHistory,
    githubRunState,
    groupByDay,
    historyCanRerun,
    historyEmptyKey,
    historyGithubUrl,
    historyLogJob,
    type HistoryRun,
    historyRunForSha,
    historyTimeText,
    reusedJobs,
    reusedText,
    type ScheduledLine,
    type TrunkBranch,
    trunkBranches,
    trunkContext,
    type TrunkLine,
    trunkPhases,
} from "./cicd-history-model";
import type { CicdStepStatus } from "./cicd-live-client";
import type { CicdRunLog } from "./cicd-live-log";
import { cicdBandRow, cicdCompactRow, cicdStateMark, cicdStepsTitle } from "./cicd-live-model";
import { RunMark } from "./cicd-run-mark";
import { type HistoryFilter, HistoryFilters, type HistoryFocus } from "./cicd-tabs";
import { RemoteRunLink, RunPlaceTags, RunWhyLines } from "./cicd-where";
import { handedContext } from "./cicd-where-model";
import { describeCron } from "./github";
import { RowInsetClass, RunLogArea, RunRow, RunSteps, RunUnfolded } from "./run-row";
import { saysOf } from "./run-row-model";

// What the tab asks of its host: the log a row reads (a hook, called while the row is rendered), what starts a run again and
// what opens a page. The local CI starts one run at a time: while one goes, no row of this computer can run again.
export type HistoryEnv = {
    useLog: (run: HistoryRun, job?: string) => CicdRunLog;
    rerun: (run: HistoryRun) => Promise<void>;
    localCiRunning: boolean;
    open: (url: string) => void;
    showRelease: () => void;
};

const HistoryEnvContext = createContext<HistoryEnv>(null);

export const HistoryEnvProvider = HistoryEnvContext.Provider;

function useHistoryEnv(): HistoryEnv {
    return useContext(HistoryEnvContext);
}

const Icon = "size-3.5 shrink-0";

// The column a run row's text stands on, after its state mark (px): the band heads put their name on it too.
const RowInset = 38;

const FilterMarks: Record<HistoryFilter, SuiteIcon> = {
    all: List,
    local: Laptop,
    github: Cloud,
    failed: TriangleAlert,
};

// The log of a run: this computer's as it goes, a GitHub run's once it ended, which says whether it is the whole log or the
// steps that failed. While a GitHub job runs, the row says when its log will be there. bare: it sits in a cell of RunUnfolded.
function HistoryLog({ run, job, bare }: { run: HistoryRun; job?: string; bare?: boolean }) {
    const t = useT();
    const env = useHistoryEnv();
    const log = env.useLog(run, job);
    const place = bare ? undefined : cn("mt-3", RowInsetClass);
    const step = job ? run.steps?.find((s) => s.id === job) : undefined;
    if (!log.shown) {
        return (
            <p className={cn("text-12 text-muted", place)} data-testid="cicd-history-no-log">
                {t("mc.cicd.live.noLog")}
            </p>
        );
    }
    return (
        <div className={cn("flex min-w-0 flex-col gap-2", place)}>
            {run.source === "github" && log.text ? (
                <p className="text-12 text-muted" data-testid="cicd-history-log-kind">
                    {log.failedonly ? t("mc.remote.failedSteps") : t("mc.remote.wholeLog")}
                    {log.truncated ? t("mc.remote.itsEnd") : ""}
                </p>
            ) : null}
            <RunLogArea
                log={log.text}
                testId="cicd-history-log"
                bare
                more={step ? <RemoteRunLink step={step} open={env.open} /> : undefined}
            />
        </div>
    );
}

const BarStatuses: Record<CicdStepStatus, StepStatus> = {
    todo: "pending",
    running: "in_progress",
    waiting: "waiting",
    done: "completed",
    failed: "failed",
};

// A local CI run unfolded: its jobs as steps, and the log of one of them beside, which the developer picks from a bar of one
// segment per job (the prepare step first). What the CI local tab's job chips were.
function CiDetail({ run, now }: { run: HistoryRun; now: number }) {
    const t = useT();
    const [picked, setPicked] = useState<string>(null);
    const job = historyLogJob(run, picked);
    const row = cicdBandRow(run, now);
    const jobName = run.steps.find((step) => step.id === job)?.name ?? t("mc.ciLocal.prepare");
    const segments: StepBarStep[] = [
        {
            id: CiPrepareJob,
            status: run.error ? "failed" : "completed",
            label: `${t("mc.ciLocal.prepare")}: ${saysOf(run.error ? "failed" : "done")}`,
            current: job === CiPrepareJob,
            testId: `cicd-history-job-${CiPrepareJob}`,
        },
        ...run.steps.map(
            (step): StepBarStep => ({
                id: step.id,
                status: BarStatuses[step.status],
                label: `${step.name}: ${saysOf(step.status)}`,
                current: job === step.id,
                testId: `cicd-history-job-${step.id}`,
            })
        ),
    ];
    const hasSteps = row.phases.length > 0;
    const log = (
        <div className="flex min-w-0 flex-col gap-2">
            <StepBar steps={segments} label={t("mc.cicd.history.pickJob")} picked={job} onPick={setPicked} />
            <p className="text-12 text-muted" data-testid="cicd-history-job-caption">
                {t("mc.cicd.history.logOf", { job: jobName })}
            </p>
            <HistoryLog run={run} job={job} bare />
        </div>
    );
    return (
        <>
            <p className={cn("mt-2 text-12 text-muted", RowInsetClass)} data-testid="cicd-history-facts">
                {when(run.startedat, "dayClock")} · {duration((run.finishedat || now) - run.startedat)} ·{" "}
                {t("mc.ciLocal.tree")} {shortSha(run.tree)} · {run.ref}
                {handedContext(run) ? ` · ${handedContext(run)}` : ""}
            </p>
            <RunWhyLines run={run} className={RowInsetClass} />
            {reusedJobs(run.steps).map((group) => (
                <p
                    key={group.sha}
                    className={cn("mt-1 text-12 text-muted", RowInsetClass)}
                    data-testid="cicd-history-reused"
                >
                    {reusedText(group, run.sha)}
                </p>
            ))}
            {run.error ? (
                <div className={cn("mt-2", RowInsetClass)}>
                    <Callout tone="danger">{serverText(run.errortext, run.error)}</Callout>
                </div>
            ) : null}
            <RunUnfolded steps={hasSteps ? <RunSteps row={row} title={cicdStepsTitle(run)} /> : null} log={log} />
        </>
    );
}

// A trunk or release run unfolded: its jobs as steps, each with how long it took against its usual time and the steps that
// failed in it, and the log beside.
function TrunkDetail({ line, now }: { line: TrunkLine; now: number }) {
    const row = { ...cicdBandRow(line.run, now), phases: trunkPhases(line.branchRun, now) };
    const hasSteps = row.phases.length > 0;
    return (
        <>
            {line.branchRun.jobserror ? (
                <div className={cn("mt-2", RowInsetClass)}>
                    <Callout tone="danger">{line.branchRun.jobserror}</Callout>
                </div>
            ) : null}
            <RunUnfolded
                steps={hasSteps ? <RunSteps row={row} title={line.run.name} fullMeta /> : null}
                log={<HistoryLog run={line.run} bare={hasSteps} />}
            />
        </>
    );
}

// A run on one line: its state, its name and what it ran on, where it ran, how long it took and when, with Log (which unfolds
// the run under the row), Rerun (after a question, in the row) and the run's page on GitHub.
function HistoryRow({
    run,
    now,
    github,
    line,
    open: initiallyOpen,
    focusAt,
}: {
    run: HistoryRun;
    now: number;
    github: string;
    line?: TrunkLine;
    open?: boolean;
    // A caller asked for this run (the header's CI verdict, #2740): it unfolds and comes into view, once per ask.
    focusAt?: number;
}) {
    const t = useT();
    const env = useHistoryEnv();
    const [open, setOpen] = useState((initiallyOpen ?? false) || focusAt != null);
    const [confirming, setConfirming] = useState(false);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string>(null);
    const rerunRef = useRef<HTMLButtonElement>(null);
    const rowRef = useRef<HTMLDivElement>(null);
    // A row drawn for the ask is unfolded from its first draw; one already on screen unfolds when a new ask comes.
    useEffect(() => {
        if (focusAt == null) {
            return;
        }
        setOpen(true);
        rowRef.current?.scrollIntoView({ block: "start" });
    }, [focusAt]);
    const compact = cicdCompactRow(run, now);
    const row = line != null ? { ...compact.row, context: trunkContext(line) } : compact.row;
    const url = historyGithubUrl(run, github);
    const canRerun = historyCanRerun(run, env.localCiRunning);
    const failed = run.rerun?.failed ?? false;
    const where = run.branch ?? shortSha(run.sha);
    const closeConfirm = () => {
        setConfirming(false);
        setError(null);
        rerunRef.current?.focus();
    };
    const rerun = () =>
        fireAndForget(async () => {
            setBusy(true);
            setError(null);
            try {
                await env.rerun(run);
                setConfirming(false);
            } catch (e) {
                setError(serverErrorText(e));
            } finally {
                setBusy(false);
            }
        });
    const rerunLabel =
        run.place === "local"
            ? canRerun
                ? t("mc.ci.rerun")
                : t("mc.ci.rerunLater")
            : !canRerun
              ? t("mc.remote.rerunLater")
              : failed
                ? t("mc.remote.rerunFailed")
                : t("mc.ci.rerun");
    const question =
        run.place === "local"
            ? t("mc.ciLocal.rerunQuestion", { branch: where })
            : t(failed ? "mc.remote.rerunFailedQuestion" : "mc.remote.rerunQuestion", {
                  workflow: run.name,
                  branch: where,
              });
    const awaited = line?.branchRun.awaitedby;
    return (
        <RunRow
            row={row}
            now={now}
            density="compact"
            phasesLabel=""
            rowRef={rowRef}
            testId="cicd-history-run"
            mark={<RunMark state={run.state} />}
            place={<RunPlaceTags run={run} />}
            timeText={historyTimeText(run, now, line, compact.timeText)}
            age={compact.age}
            actions={
                <>
                    {awaited ? (
                        <MoltenButton
                            variant="icon"
                            type="button"
                            aria-label={t("mc.remote.awaitedBy", { tag: awaited })}
                            data-tip={t("mc.remote.awaitedTitle")}
                            onClick={() => env.showRelease()}
                            data-testid="ci-branch-awaited"
                        >
                            <Rocket className={Icon} aria-hidden />
                        </MoltenButton>
                    ) : null}
                    <MoltenButton
                        variant="ghost"
                        size="sm"
                        type="button"
                        aria-expanded={open}
                        onClick={() => setOpen(!open)}
                        data-testid="cicd-history-log-toggle"
                    >
                        {t("mc.run.log")}
                    </MoltenButton>
                    {run.place === "github" || run.source === "ci" ? (
                        <MoltenButton
                            ref={rerunRef}
                            variant="icon"
                            type="button"
                            disabled={!canRerun}
                            aria-label={rerunLabel}
                            data-tip={rerunLabel}
                            onClick={() => setConfirming(true)}
                            data-testid="cicd-history-rerun"
                        >
                            <RotateCcw className={Icon} aria-hidden />
                        </MoltenButton>
                    ) : (
                        // A build or a step starts again from the project: its place stays, so every row's time and age stand in the same columns.
                        <span className="w-(--df-btn-icon-md) shrink-0" aria-hidden />
                    )}
                    <MoltenButton
                        variant="icon"
                        type="button"
                        disabled={!url}
                        aria-label={
                            run.place === "github"
                                ? t("mc.remote.openOnGithub")
                                : t(url ? "mc.ci.openCommit" : "mc.ci.notOnGithub")
                        }
                        data-tip={
                            run.place === "github"
                                ? t("mc.remote.openOnGithub")
                                : t(url ? "mc.ci.openCommit" : "mc.ci.notOnGithub")
                        }
                        onClick={() => url && env.open(url)}
                        data-testid="cicd-history-github"
                    >
                        <ExternalLink className={Icon} aria-hidden />
                    </MoltenButton>
                </>
            }
        >
            {confirming ? (
                <RerunConfirm
                    question={question}
                    confirmLabel={run.place === "github" && failed ? t("mc.remote.rerunFailedShort") : t("mc.ci.rerun")}
                    busy={busy}
                    error={error}
                    onConfirm={rerun}
                    onCancel={closeConfirm}
                />
            ) : null}
            {open ? (
                line != null ? (
                    <TrunkDetail line={line} now={now} />
                ) : run.source === "ci" ? (
                    <CiDetail run={run} now={now} />
                ) : (
                    <HistoryLog run={run} />
                )
            ) : null}
        </RunRow>
    );
}

export type HistoryBlockProps = {
    // Every run of the project, null while the panel reads them.
    runs: HistoryRun[];
    filter: HistoryFilter;
    onFilter: (filter: HistoryFilter) => void;
    now: number;
    // The repository's address, to link a run of this computer to its commit.
    github: string;
    // What the pipeline says about the local CI, which an empty list explains.
    pipelineFact: CiPipelineFact;
    // Why GitHub's runs are not in the list, in words; empty when they are, or when GitHub has not been read.
    githubNote: string;
    // Run ids unfolded at first (the preview and the tests); the developer opens the others with Log.
    unfolded?: readonly string[];
    // A caller asked for the local CI's run of a commit: that run unfolds and comes into view.
    focus?: HistoryFocus;
};

export function HistoryBlock({
    runs,
    filter,
    onFilter,
    now,
    github,
    pipelineFact,
    githubNote,
    unfolded,
    focus,
}: HistoryBlockProps) {
    const t = useT();
    const days = groupByDay(filterHistory(runs ?? [], filter), now);
    const focused = focus?.sha ? historyRunForSha(runs, focus.sha) : null;
    return (
        <SectionBlock
            title={t("mc.cicd.history.title")}
            icon={History}
            description={t("mc.cicd.history.hint")}
            actions={
                <>
                    <span className="hidden @min-[40rem]:inline-flex" data-testid="cicd-history-filter-words">
                        <SegmentedControl
                            size="sm"
                            label={t("mc.cicd.history.filters")}
                            selected={filter}
                            onSelect={onFilter}
                            segments={HistoryFilters.map((value) => ({
                                value,
                                label: t(`mc.cicd.history.filter.${value}`),
                                testId: `cicd-history-filter-${value}`,
                            }))}
                        />
                    </span>
                    <span className="inline-flex @min-[40rem]:hidden" data-testid="cicd-history-filter-icons">
                        <SegmentedControl
                            size="sm"
                            compact="always"
                            label={t("mc.cicd.history.filters")}
                            selected={filter}
                            onSelect={onFilter}
                            segments={HistoryFilters.map((value) => {
                                const Mark = FilterMarks[value];
                                return {
                                    value,
                                    label: t(`mc.cicd.history.filter.${value}`),
                                    mark: <Mark className={Icon} aria-hidden />,
                                };
                            })}
                        />
                    </span>
                </>
            }
            data-testid="cicd-history"
        >
            {githubNote ? (
                <div className="px-4 pt-1 pb-3">
                    <Callout tone="info" data-testid="cicd-history-github-note">
                        {githubNote}
                    </Callout>
                </div>
            ) : null}
            {runs == null ? (
                <LoadingState height={132} testId="cicd-history-loading" />
            ) : days.length === 0 ? (
                <BlockEmpty data-testid="cicd-history-empty">{t(historyEmptyKey(filter, pipelineFact))}</BlockEmpty>
            ) : (
                days.map((day) => (
                    <Fragment key={day.day}>
                        <GroupHeader
                            form="band"
                            title={day.label}
                            count={day.runs.length}
                            inset={RowInset}
                            data-testid="cicd-history-day"
                        />
                        <BlockRows>
                            {day.runs.map((run) => (
                                <HistoryRow
                                    key={run.id}
                                    run={run}
                                    now={now}
                                    github={github}
                                    open={unfolded?.includes(run.id)}
                                    focusAt={run.id === focused?.id ? focus.at : undefined}
                                />
                            ))}
                        </BlockRows>
                    </Fragment>
                ))
            )}
        </SectionBlock>
    );
}

function branchTitle(branch: TrunkBranch, t: (key: string) => string): string {
    return [branch.branch, ...branch.roles.map((role) => t(`mc.remote.role.${role}`))].join(" · ");
}

export type TrunkBlockProps = {
    // The branches' CI answer, null while it is read.
    answer: BranchCiAnswer;
    error: unknown;
    now: number;
    github: string;
    unfolded?: readonly string[];
};

// The latest run of each workflow on the trunk and the release branches: what a release waits on.
export function TrunkBlock({ answer, error, now, github, unfolded }: TrunkBlockProps) {
    const t = useT();
    const branches = trunkBranches(answer);
    const reading = (answer == null || !answer.state) && !error;
    return (
        <SectionBlock
            title={t("mc.cicd.history.trunk.title")}
            icon={Radio}
            description={t("mc.cicd.history.trunk.hint")}
            data-testid="ci-branches"
        >
            {error ? (
                <div className="px-4 pt-1 pb-3">
                    <Callout tone="danger">{serverErrorText(error)}</Callout>
                </div>
            ) : null}
            {reading ? <LoadingState height={92} testId="cicd-history-trunk-loading" /> : null}
            {branches.map((branch) => (
                <Fragment key={branch.branch}>
                    <GroupHeader
                        form="band"
                        title={branchTitle(branch, t)}
                        inset={RowInset}
                        data-testid="ci-branch"
                        data-branch={branch.branch}
                    />
                    {branch.error ? (
                        <BlockRows>
                            <div className="px-4 py-3">
                                <Callout tone="danger">{branch.error}</Callout>
                            </div>
                        </BlockRows>
                    ) : branch.lines.length === 0 ? (
                        <BlockEmpty>{t("mc.remote.noBranchRun", { branch: branch.branch })}</BlockEmpty>
                    ) : (
                        <BlockRows>
                            {branch.lines.map((line) => (
                                <HistoryRow
                                    key={line.run.id}
                                    run={line.run}
                                    line={line}
                                    now={now}
                                    github={github}
                                    open={unfolded?.includes(line.run.id)}
                                />
                            ))}
                        </BlockRows>
                    )}
                </Fragment>
            ))}
        </SectionBlock>
    );
}

export type ScheduledBlockProps = {
    // The scheduled workflows, null while GitHub has not been read.
    lines: ScheduledLine[];
    now: number;
};

// The workflows that run on a schedule: when, the next runs and the last one, which opens on GitHub.
export function ScheduledBlock({ lines, now }: ScheduledBlockProps) {
    const t = useT();
    const env = useHistoryEnv();
    return (
        <SectionBlock
            title={t("mc.cicd.history.scheduled.title")}
            icon={CalendarClock}
            description={t("mc.cicd.history.scheduled.hint")}
            data-testid="cicd-history-scheduled"
        >
            {lines == null ? (
                <LoadingState height={92} testId="cicd-history-scheduled-loading" />
            ) : lines.length === 0 ? (
                <BlockEmpty>{t("mc.remote.noScheduled")}</BlockEmpty>
            ) : (
                <BlockRows>
                    {lines.map((line) => (
                        <FactRow
                            key={line.key}
                            density="compact"
                            title={line.name}
                            meta={line.file ? <code className="font-mono text-11 text-muted">{line.file}</code> : null}
                            description={
                                line.githubOnly
                                    ? t("mc.remote.scheduledOnGithub")
                                    : line.crons.map((cron) => describeCron(cron)).join(" · ")
                            }
                            relations={
                                line.next.length > 0
                                    ? line.next.map((at) => (
                                          <Tag key={at.toISOString()}>{when(at, "weekdayDayClock")}</Tag>
                                      ))
                                    : undefined
                            }
                            status={
                                line.last ? (
                                    <MoltenButton
                                        variant="link"
                                        type="button"
                                        className="inline-flex items-center gap-1.5"
                                        onClick={() => env.open(line.last.url)}
                                    >
                                        <StateMark
                                            kind={cicdStateMark(githubRunState(line.last.status, line.last.conclusion))}
                                        />
                                        {t("mc.remote.last", { when: ago(line.last.createdAt, now) })}
                                    </MoltenButton>
                                ) : null
                            }
                            data-testid={line.githubOnly ? "ci-scheduled-github-only" : "ci-scheduled"}
                        />
                    ))}
                </BlockRows>
            )}
        </SectionBlock>
    );
}

export type HistoryViewProps = HistoryBlockProps & {
    trunk: { answer: BranchCiAnswer; error: unknown };
    scheduled: ScheduledLine[];
    // A caller that opened the tab for one part of it (the release card's link to the CI it waits on) or for a commit's run
    // (the header's CI verdict).
    focus?: HistoryFocus;
};

// The tab: the history, then the trunk and release CI and the scheduled workflows. The last two are GitHub's: they are left out
// while GitHub cannot be read, and the note in the history says why.
export function HistoryView({ trunk, scheduled, focus, ...history }: HistoryViewProps) {
    const trunkRef = useRef<HTMLDivElement>(null);
    const githubReadable = !history.githubNote;
    const loaded = trunk != null && (trunk.answer != null || trunk.error != null);
    useEffect(() => {
        if (focus?.section === "trunk") {
            trunkRef.current?.scrollIntoView({ block: "start" });
        }
    }, [focus?.at, githubReadable, loaded]);
    return (
        <div className="flex min-w-0 flex-col gap-6" data-testid="cicd-history-tab">
            <HistoryBlock {...history} focus={focus} />
            {githubReadable ? (
                <>
                    <div ref={trunkRef}>
                        <TrunkBlock
                            answer={trunk?.answer}
                            error={trunk?.error}
                            now={history.now}
                            github={history.github}
                            unfolded={history.unfolded}
                        />
                    </div>
                    <ScheduledBlock lines={scheduled} now={history.now} />
                </>
            ) : null}
        </div>
    );
}
