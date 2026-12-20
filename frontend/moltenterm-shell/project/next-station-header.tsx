// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The Project overview's header band (FR-MC-021), a passenger information screen: the next station and its state,
// what waits on the trunk, Mission Control's only copy of the actions (Run CI on develop, Build local, Release, Deploy
// to, Clean branches), and a fixed list of the latest pending changes. What it shows comes from next-station-model.ts.
// The Waiting block opens what would ship, grouped by ticket (#903, pending-changes-dialog.tsx).
//
// While a release line is open (FR-REL-010) the band has two rows instead, one for the line and one for develop
// (line-station-header.tsx, loaded then); a project with none gets this band as it always was (AC-6).

import { lazy, Suspense, useMemo, useState } from "react";
import { useLocale, useT } from "../i18n/i18n";
import { ReleaseMenu, ReleaseSetupEntry } from "../mission/release-menu";
import { Tag } from "../suite/labels";
import { DominoLoader } from "../suite/suite";
import { workspaceIconSource } from "../workspace-icon-model";
import { GoldMarker } from "./gold-marker";
import { countsLine, nextStation, stationSchedule, tickerItems, waitingCounts } from "./next-station-model";
import { PendingChangesDialog } from "./pending-changes-dialog";
import { ProjectActions } from "./project-actions";
import { ProjectCardProps } from "./project-context";
import { chipTone, Eyebrow, LatestChanges, ProjectBadge, StationScheduleText } from "./station-parts";

const LineStationHeader = lazy(() => import("./line-station-header").then((m) => ({ default: m.LineStationHeader })));

export function NextStationHeader(props: ProjectCardProps) {
    if (props.snapshot?.line == null) {
        return <SingleStationHeader {...props} />;
    }
    return (
        <Suspense fallback={<div className="h-[124px]" data-testid="next-station" aria-hidden />}>
            <LineStationHeader {...props} />
        </Suspense>
    );
}

function SingleStationHeader(props: ProjectCardProps) {
    const { project, projectName, snapshot, pipeline, runs, release, reloadRelease, refresh, startBuild, showRuns } =
        props;
    const t = useT();
    const locale = useLocale();
    const git = snapshot?.git;
    const milestones = snapshot?.github?.milestones;
    const proposals = snapshot?.nextrelease;
    const station = useMemo(
        () => nextStation(git, release, proposals, milestones),
        [git, release, proposals, milestones, locale]
    );
    const schedule = useMemo(
        () => stationSchedule(station, milestones, git?.tagprefix, undefined, proposals?.following?.[0]),
        [station, milestones, git?.tagprefix, proposals]
    );
    const counts = useMemo(() => waitingCounts(git), [git, locale]);
    const items = useMemo(() => tickerItems(git), [git]);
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
                            {station?.commitsnote ? (
                                <span data-testid="next-station-commits-note"> {station.commitsnote}</span>
                            ) : null}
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
                <ProjectActions
                    {...props}
                    releaseEntry={
                        pipeline ? (
                            <ReleaseMenu
                                dir={project.dir}
                                projectName={projectName}
                                session={release}
                                rcSteps={pipeline.release?.rc ?? []}
                                publicSteps={pipeline.release?.public ?? []}
                                milestones={milestones}
                                trunk={trunk}
                                onFrozen={refresh}
                                onStarted={() => {
                                    reloadRelease();
                                    showRuns();
                                }}
                                onShowRelease={showRuns}
                            />
                        ) : snapshot != null && !snapshot.pipeline?.present ? (
                            <ReleaseSetupEntry dir={project.dir} projectName={projectName} />
                        ) : null
                    }
                />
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
