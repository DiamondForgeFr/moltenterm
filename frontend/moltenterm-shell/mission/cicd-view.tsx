// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Mission Control's CI/CD workshop (FR-MC-025), modelled on Notulia's Dev › CI: for the active workspace's project, what runs
// now (Live), every CI job (Jobs, #637), the history of the runs with the trunk and release CI and the scheduled workflows
// (History) and the builds and the tag registry (Builds and releases), which replaced the CI local, CI remote and CD tabs
// (#2699). The actions and summaries live in Project (DS-MC-012); the header links back to it.

import { getOverrideConfigAtom } from "@/app/store/global";
import { useAtomValue } from "jotai";
import { lazy, Suspense, useEffect, useState } from "react";
import { useT } from "../i18n/i18n";
import { CicdRunsKey } from "../widget-options";
import { CiJobsTab } from "./ci-jobs-panel";
import { CicdHeader } from "./cicd-header";
import { CicdTabRequestAtom } from "./cicd-open";
import { ReviewsLine } from "./cicd-reviews-line";
import { type CicdTabId, cicdTarget, type HistoryFilter, type HistoryFocus } from "./cicd-tabs";
import type { CicdViewModel } from "./cicd-view-model";
import { useMissionRuns } from "./mission-client";
import { ActiveProject, MissionFrame, PipelineBanner } from "./mission-frame";
import { MissionSnapshot } from "./mission-model";

// The live, history and builds tabs (their rows, steps and the kit under them) are code the entry bundle does not carry: a tab
// loads when the panel shows it (#2696, #2699), the live one with the pipeline's actions plugged into its slots (#2697).
const CicdLiveHost = lazy(() => import("./cicd-live-host").then((m) => ({ default: m.CicdLiveHost })));
const CicdHistoryTab = lazy(() => import("./cicd-history-tab").then((m) => ({ default: m.CicdHistoryTab })));
const CicdBuildsTab = lazy(() => import("./cicd-builds-tab").then((m) => ({ default: m.CicdBuildsTab })));
// The tune's nudge is one line that appears once per change (#2983): its code loads with the panel and weighs nothing at start.
const CicdTuneNudge = lazy(() => import("./ci-tune-nudge").then((m) => ({ default: m.CicdTuneNudge })));

// A request from elsewhere to show a tab (openCicdTab) counts for this long: a panel created by it reads it on mount.
const TabRequestFreshMs = 10000;

// The room of a tab made of blocks: their icon tiles hang out of the corner, so the sides take the tile's overhang.
const BlocksRoom = "df-tile-room flex min-h-0 flex-1 flex-col gap-6 overflow-auto py-5";

export function CicdView({ blockId }: ViewComponentProps<CicdViewModel>) {
    const t = useT();
    // The runs the command panel chose (This panel, else All CI/CD panels) open the tab; a click on a tab stays local. A value
    // saved before the panel's tabs changed (local, remote, cd) lands on the tab that holds what its tab held (cicd-tabs.ts).
    const target = cicdTarget(useAtomValue(getOverrideConfigAtom(blockId, CicdRunsKey as keyof SettingsType)));
    const [tab, setTab] = useState<CicdTabId>(target.tab);
    const [filter, setFilter] = useState<HistoryFilter>(target.filter ?? "all");
    const [focus, setFocus] = useState<HistoryFocus>(null);
    const request = useAtomValue(CicdTabRequestAtom);
    useEffect(() => {
        setTab(target.tab);
        setFilter(target.filter ?? "all");
    }, [target.tab, target.filter]);
    // What a caller asked to bring into view is for the History it opened: another tab, then History again, shows it as
    // the developer left it. Declared before the request's effect, which sets the tab and the focus together.
    useEffect(() => {
        if (tab !== "history") {
            setFocus(null);
        }
    }, [tab]);
    useEffect(() => {
        if (request != null && Date.now() - request.at < TabRequestFreshMs) {
            setTab(request.tab);
            setFilter(request.filter ?? "all");
            setFocus(
                request.section || request.sha ? { section: request.section, sha: request.sha, at: request.at } : null
            );
        }
    }, [request?.at]);
    return (
        <MissionFrame title={t("mc.cicd.frameTitle")} gitPanel="cicd">
            {({ project, snapshot, refresh }) => (
                <CicdContent
                    blockId={blockId}
                    project={project}
                    snapshot={snapshot}
                    refresh={refresh}
                    tab={tab}
                    setTab={setTab}
                    filter={filter}
                    setFilter={setFilter}
                    focus={focus}
                />
            )}
        </MissionFrame>
    );
}

function CicdContent({
    blockId,
    project,
    snapshot,
    refresh,
    tab,
    setTab,
    filter,
    setFilter,
    focus,
}: {
    blockId: string;
    project: ActiveProject;
    snapshot: MissionSnapshot;
    refresh: () => void;
    tab: CicdTabId;
    setTab: (tab: CicdTabId) => void;
    filter: HistoryFilter;
    setFilter: (filter: HistoryFilter) => void;
    focus: HistoryFocus;
}) {
    const t = useT();
    const runs = useMissionRuns(project.dir);
    const report = snapshot?.pipeline;
    const [tuneOpen, setTuneOpen] = useState(false);
    const request = useAtomValue(CicdTabRequestAtom);
    useEffect(() => {
        setTuneOpen(false);
    }, [project.dir]);
    useEffect(() => {
        if (request?.tune && Date.now() - request.at < TabRequestFreshMs) {
            setTuneOpen(true);
        }
    }, [request?.at]);
    const nudgeStamp = [
        snapshot?.githubat ?? 0,
        ...(runs ?? []).slice(0, 6).map((run) => `${run.id}:${run.state}`),
    ].join("|");
    return (
        <>
            <CicdHeader project={project} snapshot={snapshot} refresh={refresh} tab={tab} setTab={setTab} />
            <Suspense fallback={null}>
                <CicdTuneNudge
                    dir={project.dir}
                    stamp={nudgeStamp}
                    onTune={() => {
                        setTuneOpen(true);
                        setTab("jobs");
                    }}
                />
            </Suspense>
            {tab === "live" ? (
                <div className={BlocksRoom}>
                    <ReviewsLine
                        github={snapshot?.github}
                        target={snapshot?.prtarget || snapshot?.git?.trunk}
                        dir={project.dir}
                    />
                    <Suspense fallback={null}>
                        <CicdLiveHost
                            project={project}
                            snapshot={snapshot}
                            refresh={refresh}
                            onShowHistory={() => {
                                setFilter("all");
                                setTab("history");
                            }}
                        />
                    </Suspense>
                </div>
            ) : null}
            {tab === "history" ? (
                <div className={BlocksRoom}>
                    <PipelineBanner dir={project.dir} report={report} />
                    <Suspense fallback={null}>
                        <CicdHistoryTab
                            project={project}
                            snapshot={snapshot}
                            runs={runs}
                            filter={filter}
                            onFilter={setFilter}
                            focus={focus}
                            refresh={refresh}
                        />
                    </Suspense>
                    {report?.warnings?.length ? (
                        <div className="text-11 text-muted">
                            {report.warnings.map((w) => (
                                <div key={w}>{t("mc.cicd.warning", { warning: w })}</div>
                            ))}
                        </div>
                    ) : null}
                </div>
            ) : null}
            {tab === "builds" ? (
                <div className={BlocksRoom}>
                    <Suspense fallback={null}>
                        <CicdBuildsTab snapshot={snapshot} runs={runs} />
                    </Suspense>
                </div>
            ) : null}
            {tab === "jobs" ? (
                <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-auto">
                    <CiJobsTab
                        dir={project.dir}
                        snapshot={snapshot}
                        blockId={blockId}
                        workspaceId={project.workspace?.oid}
                        tuneOpen={tuneOpen}
                        onTuneOpen={setTuneOpen}
                    />
                </div>
            ) : null}
        </>
    );
}
