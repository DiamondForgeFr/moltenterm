// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The Project overview's header band (FR-MC-021), a passenger information screen: the next station and its state,
// what waits on the trunk, Mission Control's only copy of the actions (Run CI on develop, Build local, Release, Deploy
// to, Clean branches), and a fixed list of the latest pending changes. What it shows comes from next-station-model.ts.
// The Waiting block opens what would ship, grouped by ticket (#903, pending-changes-dialog.tsx).

import { fireAndForget } from "@/util/util";
import { useMemo, useState } from "react";
import { useLocale, useT, useTCount } from "../i18n/i18n";
import { RunningDot } from "../mission/action-button";
import { BranchCleanupButton } from "../mission/branch-cleanup";
import { BuildLocalMenu } from "../mission/build-local-menu";
import { DeployMenu } from "../mission/deploy-menu";
import { deployRevision, deployTargets, stepRunning } from "../mission/deploy-model";
import { latestRun } from "../mission/mission-model";
import { ReleaseMenu, ReleaseSetupEntry } from "../mission/release-menu";
import { openWebLink } from "../open-web-link";
import { MoltenButton } from "../suite/button";
import { Tag, type TagTone } from "../suite/labels";
import { DominoLoader } from "../suite/suite";
import { WorkspaceIcon } from "../workspace-icon";
import { WorkspaceIconSource, workspaceIconSource } from "../workspace-icon-model";
import { GoldMarker } from "./gold-marker";
import {
    countsLine,
    NextStation,
    nextStation,
    runCiTarget,
    StationSchedule,
    stationSchedule,
    TickerItem,
    tickerItems,
    waitingCounts,
} from "./next-station-model";
import { PendingChangesDialog } from "./pending-changes-dialog";
import { ProjectCardProps } from "./project-context";

const LatestShown = 3;

// Only a decision asks for something: it gets the warning tone, the other states stay calm. A chip that shows the due
// date asks for attention only once the day has come or passed.
function chipTone(station: NextStation): TagTone {
    if (station.chiptitle == null) {
        return station.state === "decision" ? "warning" : "neutral";
    }
    return station.urgent ? "warning" : "neutral";
}

function Eyebrow({ children }: { children: React.ReactNode }) {
    return <span className="text-11 font-semibold tracking-[0.14em] text-muted uppercase">{children}</span>;
}

// The workspace's badge, as the rail shows it (FR-SHELL-031 AC8); the project's initial only when there is no
// workspace to take it from.
function ProjectBadge({ name, source }: { name: string; source: WorkspaceIconSource }) {
    if (source.image || source.logo || source.icon) {
        return (
            <span
                className="flex h-12 w-12 shrink-0 items-center justify-center rounded-6 border border-border bg-hover text-icon-20"
                aria-hidden
            >
                <WorkspaceIcon source={source} />
            </span>
        );
    }
    return (
        <span
            className="flex h-12 w-12 shrink-0 items-center justify-center rounded-6 bg-[var(--mt-action)] text-20 leading-none font-semibold text-[var(--mt-action-fg)]"
            aria-hidden
        >
            {(name || "?").slice(0, 1).toUpperCase()}
        </span>
    );
}

// The milestone after the station's, beside the version: small and muted, so the band keeps its look. The station's
// own due date is in the chip.
function StationScheduleText({ schedule }: { schedule: StationSchedule }) {
    return (
        <span className="flex items-baseline gap-2 text-12 text-muted" data-testid="next-station-schedule">
            {schedule.then ? (
                // A button, not a link: Wave's link colour would make the line louder than the band around it.
                <button
                    type="button"
                    onClick={() => fireAndForget(() => openWebLink(schedule.then.url))}
                    className="cursor-pointer rounded-4 text-muted hover:text-primary"
                    data-tip={schedule.then.title}
                    data-testid="next-station-then"
                >
                    {schedule.then.label}
                </button>
            ) : null}
        </span>
    );
}

function ChangeText({ item }: { item: TickerItem }) {
    return (
        <>
            {item.ticket ? <span className="mr-1.5 text-[var(--mt-accent)]">#{item.ticket}</span> : null}
            {item.text}
        </>
    );
}

// The latest changes waiting on the trunk, newest first, as a fixed list (FR-SHELL-057, DS-SHELL-099): nothing moves
// by itself; the Waiting count above says how many there are in all.
function LatestChanges({ items, trunk, total }: { items: TickerItem[]; trunk: string; total: number }) {
    const t = useT();
    const tCount = useTCount();
    const shown = items.slice(0, LatestShown);
    // The items stop at the ticker cap; the Waiting count above holds them all.
    const more = Math.max(total ?? 0, items.length) - shown.length;
    return (
        <section
            aria-label={t("project.latest.aria", { trunk })}
            className="flex flex-col gap-1 border-t border-border bg-background/60 px-4 py-2 @min-[42rem]:px-6"
            data-testid="next-station-latest"
        >
            <Eyebrow>{t("project.latest.heading", { trunk })}</Eyebrow>
            <ul className="flex min-w-0 flex-col text-12 text-secondary">
                {shown.map((item) => (
                    <li key={item.key} className="flex h-6 min-w-0 items-center">
                        {item.url ? (
                            <a
                                href={item.url}
                                onClick={(e) => {
                                    e.preventDefault();
                                    fireAndForget(() => openWebLink(item.url));
                                }}
                                className="min-w-0 cursor-pointer truncate rounded-4 hover:text-primary"
                                data-tip={t("project.latest.openTicket", { ticket: item.ticket })}
                            >
                                <ChangeText item={item} />
                            </a>
                        ) : (
                            <span className="min-w-0 truncate" data-tip={item.text}>
                                <ChangeText item={item} />
                            </span>
                        )}
                    </li>
                ))}
            </ul>
            {more > 0 ? <span className="text-11 text-muted">{tCount("project.latest.more", more)}</span> : null}
        </section>
    );
}

export function NextStationHeader({
    project,
    projectName,
    snapshot,
    pipeline,
    runs,
    ci,
    release,
    reloadRelease,
    refresh,
    startBuild,
    startStep,
    runCi,
    showRuns,
}: ProjectCardProps) {
    const t = useT();
    const locale = useLocale();
    const git = snapshot?.git;
    const milestones = snapshot?.github?.milestones;
    const station = useMemo(() => nextStation(git, release, milestones), [git, release, milestones, locale]);
    const schedule = useMemo(
        () => stationSchedule(station, milestones, git?.tagprefix),
        [station, milestones, git?.tagprefix]
    );
    const counts = useMemo(() => waitingCounts(git), [git, locale]);
    const items = useMemo(() => tickerItems(git), [git]);
    const target = runCiTarget(git, pipeline, ci);
    const hasCiJobs = (pipeline?.ci?.jobs ?? []).length > 0;
    const lastBuild = latestRun(runs, "build");
    const iconSource = workspaceIconSource(project.workspace);
    const trunk = git?.trunk || "develop";
    const [shipOpen, setShipOpen] = useState(false);
    return (
        <div className="flex flex-col" data-testid="next-station">
            <div className="h-1 bg-[var(--mt-accent)]" aria-hidden />
            <div className="flex flex-wrap items-center gap-x-7 gap-y-4 px-4 py-4 @min-[42rem]:px-6">
                <div className="flex min-w-0 items-center gap-x-7 gap-y-4 @max-[30rem]:flex-wrap">
                    <ProjectBadge name={projectName} source={iconSource} />
                    <div className="flex min-w-0 flex-col gap-0.5" data-testid="next-station-version">
                        <Eyebrow>{t("project.station.heading")}</Eyebrow>
                        <div className="flex flex-wrap items-baseline gap-x-3.5 gap-y-1">
                            <span className="text-32 leading-none font-semibold tracking-tight text-primary">
                                {station?.tag ?? (station ? t("project.station.nothingYet") : "…")}
                            </span>
                            {station?.chip ? (
                                <Tag
                                    tone={chipTone(station)}
                                    data-tip={station.chiptitle}
                                    data-testid="next-station-state"
                                >
                                    {station.chip}
                                </Tag>
                            ) : null}
                            {schedule?.then ? <StationScheduleText schedule={schedule} /> : null}
                        </div>
                        <span className="text-13 text-secondary">
                            {station?.note == null ? <DominoLoader className="mr-1.5" /> : null}
                            {station?.note ?? t("project.station.reading")}
                            {station?.warning ? (
                                <span data-testid="next-station-warning"> {station.warning}</span>
                            ) : null}
                        </span>
                    </div>
                </div>
                <div className="hidden w-px self-stretch bg-border @min-[42rem]:block" aria-hidden />
                <button
                    type="button"
                    disabled={git == null}
                    onClick={() => setShipOpen(true)}
                    data-tip={t("project.ship.openTitle")}
                    className="-mx-2 -my-1 flex min-w-0 cursor-pointer flex-col gap-0.5 rounded-4 px-2 py-1 text-left hover:bg-hover disabled:cursor-default disabled:hover:bg-transparent"
                    data-testid="next-station-waiting"
                >
                    <Eyebrow>{counts?.title ?? t("project.waiting.title", { trunk })}</Eyebrow>
                    <div className="flex items-baseline gap-2.5">
                        <span className="text-32 leading-none font-semibold text-[var(--mt-accent)] tabular-nums">
                            {counts?.total ?? "…"}
                        </span>
                        <span className="text-13 leading-5 text-secondary">{counts?.scope ?? ""}</span>
                    </div>
                    <span className="text-13 text-secondary" data-testid="next-station-counts">
                        {countsLine(counts)}
                    </span>
                </button>
                {pipeline ? (
                    <GoldMarker
                        dir={project.dir}
                        gitAt={snapshot?.gitat}
                        runs={runs}
                        startBuild={startBuild}
                        heading={<Eyebrow>{t("project.gold.eyebrow")}</Eyebrow>}
                    />
                ) : null}
                <div
                    className="flex w-full flex-wrap gap-2 @min-[64rem]:ml-auto @min-[64rem]:w-auto @min-[64rem]:max-w-[520px] @min-[64rem]:justify-end"
                    data-testid="project-actions"
                >
                    {target.running ? (
                        <MoltenButton
                            variant="primary"
                            type="button"
                            className="flex items-center gap-2 font-medium whitespace-nowrap"
                            onClick={showRuns}
                            data-tip={t("project.runCi.runningTitle", { branch: target.branch })}
                        >
                            <RunningDot className="text-current" />
                            {t("project.runCi.running", { branch: target.branch })}
                        </MoltenButton>
                    ) : !hasCiJobs ? null : (
                        // Hidden rather than disabled without CI jobs: a disabled primary button still reads as the
                        // main action (#745); the hint below and the pipeline banner say what brings it.
                        <MoltenButton
                            variant="primary"
                            type="button"
                            className="flex items-center gap-2 font-medium whitespace-nowrap"
                            disabled={target.disabled != null}
                            onClick={() => runCi(target.branch)}
                            data-tip={target.disabled ?? t("project.runCi.title", { branch: target.branch })}
                        >
                            <i className="fa fa-solid fa-play text-11" />
                            {t("project.runCi.button", { branch: target.branch || trunk })}
                        </MoltenButton>
                    )}
                    {pipeline ? (
                        <BuildLocalMenu
                            dir={project.dir}
                            projectName={projectName}
                            running={lastBuild?.state === "running" ? lastBuild : null}
                            onBuild={startBuild}
                            onShowRun={showRuns}
                        />
                    ) : null}
                    {pipeline ? (
                        <ReleaseMenu
                            dir={project.dir}
                            projectName={projectName}
                            session={release}
                            rcSteps={pipeline.release?.rc ?? []}
                            publicSteps={pipeline.release?.public ?? []}
                            milestones={milestones}
                            onStarted={() => {
                                reloadRelease();
                                showRuns();
                            }}
                            onShowRelease={showRuns}
                        />
                    ) : snapshot != null && !snapshot.pipeline?.present ? (
                        <ReleaseSetupEntry dir={project.dir} projectName={projectName} />
                    ) : null}
                    <DeployMenu
                        targets={deployTargets(pipeline, runs)}
                        revision={deployRevision(git)}
                        busy={stepRunning(runs)}
                        onRun={startStep}
                        onShowRun={showRuns}
                    />
                    <BranchCleanupButton dir={project.dir} onCleaned={refresh} />
                    {pipeline && hasCiJobs ? null : (
                        <p className="basis-full text-11 text-muted @min-[64rem]:text-right" data-testid="actions-hint">
                            {pipeline ? t("project.noCiJobs") : t("project.noPipelineActions")}
                        </p>
                    )}
                </div>
            </div>
            {items.length > 0 ? <LatestChanges items={items} trunk={trunk} total={counts?.total} /> : null}
            {shipOpen && git != null ? (
                <PendingChangesDialog
                    dir={project.dir}
                    git={git}
                    tag={station?.tag}
                    counts={counts}
                    planned={station?.state === "planned" ? station : null}
                    onClose={() => setShipOpen(false)}
                />
            ) : null}
        </div>
    );
}
