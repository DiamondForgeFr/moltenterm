// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The Remote CI block at the top of the CI/CD panel's Jobs tab (#2982, FR-MC-051, DS-MC-034): where the jobs that leave this
// computer run. GitHub's hosted runners are always a row of it; each machine of the project's own is another, with its
// label, the file that names it, the jobs that run on it and its state as GitHub gives it (online, busy, offline, or
// unknown without the admin role). An offline machine is grey with a yellow rail, never red: nothing failed, its jobs run on
// this computer and each run says why. The backend reads the state, through the developer's own gh, on a slow cadence and
// when asked (the refresh tool); this block never reaches GitHub, holds no field and no Register button, and never shows an
// address or a token (AC-4).

import { TabRpcClient } from "@/app/store/wshrpcutil";
import { fireAndForget } from "@/util/util";
import { ArrowRight, BookOpen, Cloud, FileCode, RefreshCw, Server } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useT } from "../i18n/i18n";
import { serverErrorText, serverText } from "../i18n/server-text";
import { openMoltentermView } from "../open-view";
import { openWebLink } from "../open-web-link";
import { usePanelOrigin } from "../panel-cta";
import { BlockTag } from "../settings/settings-scope";
import { StateMark } from "../state-mark";
import { BarTool } from "../suite/bar-tool";
import { MoltenButton } from "../suite/button";
import { FactRow } from "../suite/fact-row";
import { Callout, Tag } from "../suite/labels";
import { BlockRows, DominoLoader, SectionBlock } from "../suite/suite";
import { whileShown } from "../tab-activity";
import { openFileInPreview } from "../term-copy/term-copy";
import { ago } from "../time-format";
import { everyInPanel, usePanelBlockId } from "../view360/offcarpet-model";
import { pathBaseName, projectFilePath } from "../workspace-project";
import {
    CiRunner,
    CiRunners,
    exposedNames,
    handedJobName,
    listWords,
    RepositoryExposure,
    repositoryExposure,
    runnerJobTitles,
    runnerMark,
    runnerSource,
    tallyRunners,
    workflowPathOf,
} from "./ci-runners-model";
import { MissionCiRunnersCommand, MissionRouteId } from "./mission-client";
import { MoltentermRunnerGuideView } from "./runner-guide-model";

// The backend keeps a read for 30 s and never reads GitHub twice within 5 s, so this cadence only moves the block when the
// state has: one question a minute while the panel is shown, none while it is hidden.
const RunnersPollMs = 60000;
const RunnersTimeoutMs = 20000;

const IconClass = "size-3.5 shrink-0";

const ExposedNoteKeys: Record<RepositoryExposure, string> = {
    closed: "mc.runners.exposed",
    public: "mc.runners.exposedPublic",
    unknown: "mc.runners.exposedUnknown",
};

function readRunners(dir: string, refresh: boolean): Promise<CiRunners> {
    return TabRpcClient.wshRpcCall(
        MissionCiRunnersCommand,
        { dir, refresh },
        { route: MissionRouteId, timeout: RunnersTimeoutMs }
    );
}

export type CiRunnersState = {
    answer: CiRunners;
    error: string;
    reading: boolean;
    // Asks the backend to read GitHub again (it still holds to its shortest gap between two reads).
    refresh: () => void;
};

// stamp: what moves the answer besides the clock (the pipeline file, the workflow files): a change re-asks the backend,
// which answers from its last read while that stands.
export function useCiRunners(dir: string, stamp: string): CiRunnersState {
    const panelId = usePanelBlockId();
    const [answer, setAnswer] = useState<CiRunners>(null);
    const [error, setError] = useState<string>(null);
    const [reading, setReading] = useState(false);
    const load = useRef<(refresh: boolean) => void>(() => {});
    useEffect(() => {
        setAnswer(null);
        setError(null);
    }, [dir]);
    useEffect(() => {
        if (!dir) {
            return;
        }
        let active = true;
        let sequence = 0;
        load.current = (refresh) => {
            const mine = ++sequence;
            setReading(true);
            fireAndForget(async () => {
                try {
                    const next = await readRunners(dir, refresh);
                    if (active && mine === sequence && next?.dir === dir) {
                        setAnswer(next);
                        setError(null);
                    }
                } catch (e) {
                    if (active && mine === sequence) {
                        setError(serverErrorText(e));
                    }
                } finally {
                    if (active && mine === sequence) {
                        setReading(false);
                    }
                }
            });
        };
        load.current(false);
        const stop = everyInPanel(
            panelId,
            whileShown(RunnersPollMs),
            () => load.current(false),
            "mission-runners-poll"
        );
        return () => {
            active = false;
            stop();
            load.current = () => {};
        };
    }, [dir, stamp, panelId]);
    const refresh = useCallback(() => load.current(true), []);
    return { answer: answer?.dir === dir ? answer : null, error, reading, refresh };
}

function openFileAt(path: string, line: number, fromBlockId: string) {
    if (!path) {
        return;
    }
    fireAndForget(() => openFileInPreview({ path, line: line > 0 ? line : undefined, conn: "" }, fromBlockId));
}

function RunnerStatus({ runner, now }: { runner: CiRunner; now: number }) {
    const t = useT();
    const state = runner.state;
    const mark = runnerMark(state);
    const job = handedJobName(runner);
    const url = runner.handed?.[0]?.page;
    const age = runner.since ? ago(runner.since, now, "compact") : "";
    const text =
        state === "busy"
            ? job
                ? t("mc.runners.state.busyJob", { job })
                : t("mc.runners.state.busy")
            : state === "offline" && age
              ? t("mc.runners.state.offlineSeen", { age })
              : t(`mc.runners.state.${state}`);
    const tip = t(state === "offline" && age ? "mc.runners.stateTip.offlineSince" : `mc.runners.stateTip.${state}`, {
        label: runner.label,
        age,
    });
    const markView =
        mark === "dominos" ? (
            <DominoLoader className="mt-dominos-icon text-[var(--mt-state-running)]" />
        ) : (
            <StateMark kind={mark} />
        );
    if (state === "busy" && url) {
        return (
            <MoltenButton
                variant="link"
                type="button"
                onClick={() => fireAndForget(() => openWebLink(url))}
                className="inline-flex items-center gap-1.5"
                data-tip={[tip, t("mc.runners.openRun")].join("\n")}
                data-testid="runner-state"
            >
                {markView}
                <span className="text-[var(--mt-state-running)]">{text}</span>
            </MoltenButton>
        );
    }
    return (
        <span className="inline-flex items-center gap-1.5" data-tip={tip} data-testid="runner-state">
            {markView}
            {state === "busy" ? <span className="text-[var(--mt-state-running)]">{text}</span> : text}
        </span>
    );
}

type RunnerRowsProps = {
    runner: CiRunner;
    exposure: RepositoryExposure;
    dir: string;
    blockId: string;
    now: number;
    pipelinePath: string;
    workflows: { file: string; path: string }[];
};

// One machine: its row, then what it says in flat rows with a rail (a banner is flat inside a block).
function RunnerRows({ runner, exposure, dir, blockId, now, pipelinePath, workflows }: RunnerRowsProps) {
    const t = useT();
    const jobs = runnerJobTitles(runner);
    const files = runner.files?.map((file) => pathBaseName(file.file)) ?? [];
    const description =
        jobs.length > 0
            ? t("mc.runners.runs", { jobs: listWords(jobs), label: runner.label })
            : files.length > 0
              ? t("mc.runners.runsFiles", { files: listWords(files), label: runner.label })
              : undefined;
    const ownFile = runner.from === "pipeline" && pipelinePath ? pipelinePath : projectFilePath(dir, runner.file);
    const reason = runner.reason ? serverText(runner.reasontext, runner.reason) : "";
    const exposed = exposedNames(runner);
    const open = runner.open ? workflowPathOf(runner.open, workflows, dir) : "";
    return (
        <div className="flex flex-col" data-testid="runner" data-state={runner.state} data-label={runner.label}>
            <FactRow
                lead={<Server className={IconClass} aria-hidden />}
                title={runner.label}
                meta={<Tag>{t("mc.runners.selfHosted")}</Tag>}
                description={description}
                facts={[
                    {
                        icon: <FileCode className={IconClass} aria-hidden />,
                        text: <code className="text-(length:--df-text-meta) font-mono">{runnerSource(runner)}</code>,
                        tip: t("mc.runners.sourceTip", { file: runner.file, line: runner.line ?? 0 }),
                    },
                ]}
                status={<RunnerStatus runner={runner} now={now} />}
                actions={
                    <MoltenButton
                        variant="icon"
                        type="button"
                        disabled={!ownFile}
                        onClick={() => openFileAt(ownFile, runner.line ?? 0, blockId)}
                        aria-label={t("mc.runners.openFile", { file: runner.file })}
                        data-tip={t("mc.runners.openFile", { file: runner.file })}
                        data-testid="runner-open"
                    >
                        <FileCode className={IconClass} aria-hidden />
                    </MoltenButton>
                }
                data-testid="runner-row"
            />
            {runner.state === "offline" ? (
                <Callout tone="warning" compact data-testid="runner-offline-note">
                    {jobs.length > 0
                        ? t("mc.runners.offlineNote", { label: runner.label, jobs: listWords(jobs) })
                        : t("mc.runners.offlineNoteAll", { label: runner.label })}
                </Callout>
            ) : null}
            {runner.state === "unknown" ? (
                <Callout compact data-testid="runner-unknown-note">
                    {t("mc.runners.unknownNote", { reason })}
                </Callout>
            ) : null}
            {runner.unused ? (
                <Callout tone="warning" compact data-testid="runner-unused-note">
                    {t("mc.runners.unused", { label: runner.label })}
                    {open ? (
                        <>
                            {" "}
                            <MoltenButton
                                variant="link"
                                tone="accent"
                                type="button"
                                onClick={() => openFileAt(open, 0, blockId)}
                                data-testid="runner-unused-open"
                            >
                                {t("mc.runners.unusedOpen", { file: pathBaseName(runner.open) })}
                            </MoltenButton>
                        </>
                    ) : null}
                </Callout>
            ) : null}
            {exposed.length > 0 ? (
                <Callout
                    tone={exposure === "closed" ? "warning" : "danger"}
                    compact
                    data-testid="runner-exposed-note"
                    data-public={exposure === "closed" ? undefined : "true"}
                    data-visibility-unknown={exposure === "unknown" ? "true" : undefined}
                >
                    {t(ExposedNoteKeys[exposure], { jobs: listWords(exposed), label: runner.label })}
                </Callout>
            ) : null}
        </div>
    );
}

export type RemoteCiBlockProps = {
    state: CiRunnersState;
    dir: string;
    blockId: string;
    now: number;
    pipelinePath: string;
    workflows: { file: string; path: string }[];
};

export function RemoteCiBlock({ state, dir, blockId, now, pipelinePath, workflows }: RemoteCiBlockProps) {
    const t = useT();
    const origin = usePanelOrigin();
    const { answer, error, reading } = state;
    const tally = answer ? tallyRunners(answer) : null;
    const openGuide = (event: React.MouseEvent) =>
        fireAndForget(() => openMoltentermView(MoltentermRunnerGuideView, origin(event)));
    const refreshTip = [
        t("mc.runners.refresh"),
        answer?.at ? t("mc.runners.readAt", { age: ago(answer.at, now, "compact") }) : "",
    ]
        .filter(Boolean)
        .join("\n");
    const hostedNote =
        answer == null || answer.runners.length === 0 ? "only" : answer.saasfoundry ? "overflow" : "default";
    return (
        <SectionBlock
            title={t("mc.runners.title")}
            icon={Server}
            count={
                <>
                    <BlockTag>{tally?.rows ?? 1}</BlockTag>
                    {tally && tally.fix > 0 ? (
                        <Tag tone="warning" data-testid="runners-fix-tag">
                            {t("mc.runners.fixTag", { count: tally.fix })}
                        </Tag>
                    ) : null}
                    {tally && tally.offline > 0 ? (
                        <Tag tone="warning" data-testid="runners-offline-tag">
                            {t("mc.runners.offlineTag", { count: tally.offline })}
                        </Tag>
                    ) : null}
                </>
            }
            summary={t("mc.runners.hint")}
            actions={
                <>
                    <BarTool
                        icon={RefreshCw}
                        label={t("mc.runners.refresh")}
                        tip={refreshTip}
                        busy={reading}
                        onClick={state.refresh}
                        testId="runners-refresh"
                    />
                    <BarTool
                        icon={BookOpen}
                        text={t("mc.runners.guide")}
                        label={t("mc.runners.guide")}
                        tip={t("mc.runners.guideTip")}
                        onClick={openGuide}
                        testId="runners-guide"
                    />
                </>
            }
            data-testid="ci-runners"
        >
            <BlockRows>
                <FactRow
                    lead={<Cloud className={IconClass} aria-hidden />}
                    title={t("mc.runners.hosted")}
                    description={t(`mc.runners.hostedNote.${hostedNote}`)}
                    status={<span className="text-muted">{t("mc.runners.alwaysThere")}</span>}
                    data-testid="runners-hosted"
                />
                {answer?.runners.map((runner) => (
                    <RunnerRows
                        key={runner.label}
                        runner={runner}
                        exposure={repositoryExposure(answer)}
                        dir={dir}
                        blockId={blockId}
                        now={now}
                        pipelinePath={pipelinePath}
                        workflows={workflows}
                    />
                ))}
                {answer && answer.runners.length === 0 ? (
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2.5" data-testid="runners-none">
                        <span className="min-w-0 flex-1 text-(length:--df-text-row) text-secondary">
                            {t("mc.runners.noneNote")}
                        </span>
                        <MoltenButton
                            variant="link"
                            tone="accent"
                            type="button"
                            onClick={openGuide}
                            className="inline-flex items-center gap-1"
                            data-testid="runners-add"
                        >
                            {t("mc.runners.addOne")}
                            <ArrowRight className="size-3" aria-hidden />
                        </MoltenButton>
                    </div>
                ) : null}
                {answer?.saasfoundry ? (
                    <Callout compact data-testid="runners-sf-note">
                        {t("mc.runners.sfNote")}
                    </Callout>
                ) : null}
                {answer == null && error ? (
                    <Callout tone="danger" compact data-testid="runners-error">
                        {t("mc.runners.loadFailed", { error })}
                    </Callout>
                ) : null}
                {answer == null && !error ? (
                    <Callout busy compact data-testid="runners-loading">
                        {t("mc.runners.loading")}
                    </Callout>
                ) : null}
            </BlockRows>
        </SectionBlock>
    );
}
