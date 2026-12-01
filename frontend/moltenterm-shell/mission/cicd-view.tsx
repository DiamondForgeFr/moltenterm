// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Mission Control's CI/CD workshop (FR-MC-025), modelled on Notulia's Dev › CI: for the active workspace's project, what runs
// now (Live), every CI job (Jobs, #637), the history of the runs with the trunk and release CI and the scheduled workflows
// (History) and the builds and the tag registry (Builds and releases), which replaced the CI local, CI remote and CD tabs
// (#2699). The actions and summaries live in Project (DS-MC-012); the header links back to it.

import type { BlockNodeModel } from "@/app/block/blocktypes";
import { getOverrideConfigAtom } from "@/app/store/global";
import { atom, useAtomValue } from "jotai";
import { lazy, Suspense, useEffect, useState } from "react";
import { useT } from "../i18n/i18n";
import { CicdRunsKey } from "../widget-options";
import { pathBaseName } from "../workspace-project";
import { AdapterSteps } from "./adapter-steps";
import { CiJobsTab } from "./ci-jobs-panel";
import { CicdHeader } from "./cicd-header";
import { CicdTabRequestAtom, CicdViewType } from "./cicd-open";
import { ReviewsLine } from "./cicd-reviews-line";
import { type CicdTabId, cicdTarget, type HistoryFilter, type HistorySection } from "./cicd-tabs";
import { useMissionRuns } from "./mission-client";
import { ActiveProject, MissionFrame, PipelineBanner } from "./mission-frame";
import { tAtom } from "./mission-i18n";
import { MissionSnapshot } from "./mission-model";

export const MoltentermCicdView = CicdViewType;

// The live, history and builds tabs (their rows, steps and the kit under them) are code the entry bundle does not carry: a tab
// loads when the panel shows it (#2696, #2699), the live one with the pipeline's actions plugged into its slots (#2697).
const CicdLiveHost = lazy(() => import("./cicd-live-host").then((m) => ({ default: m.CicdLiveHost })));
const CicdHistoryTab = lazy(() => import("./cicd-history-tab").then((m) => ({ default: m.CicdHistoryTab })));
const CicdBuildsTab = lazy(() => import("./cicd-builds-tab").then((m) => ({ default: m.CicdBuildsTab })));

// A request from elsewhere to show a tab (openCicdTab) counts for this long: a panel created by it reads it on mount.
const TabRequestFreshMs = 10000;

// The room of a tab made of blocks: their icon tiles hang out of the corner, so the sides take the tile's overhang.
const BlocksRoom = "df-tile-room flex min-h-0 flex-1 flex-col gap-6 overflow-auto py-5";

export class CicdViewModel implements ViewModel {
    viewType = MoltentermCicdView;
    blockId: string;
    nodeModel: BlockNodeModel;
    viewIcon = atom("list-check");
    viewName = tAtom("mc.cicd.viewName");
    noPadding = atom(true);

    constructor({ blockId, nodeModel }: ViewModelInitType) {
        this.blockId = blockId;
        this.nodeModel = nodeModel;
    }

    get viewComponent(): ViewComponent {
        return CicdView;
    }
}

function CicdView({ blockId }: ViewComponentProps<CicdViewModel>) {
    const t = useT();
    // The runs the command panel chose (This panel, else All CI/CD panels) open the tab; a click on a tab stays local. A value
    // saved before the panel's tabs changed (local, remote, cd) lands on the tab that holds what its tab held (cicd-tabs.ts).
    const target = cicdTarget(useAtomValue(getOverrideConfigAtom(blockId, CicdRunsKey as keyof SettingsType)));
    const [tab, setTab] = useState<CicdTabId>(target.tab);
    const [filter, setFilter] = useState<HistoryFilter>(target.filter ?? "all");
    const [focus, setFocus] = useState<{ section: HistorySection; at: number }>(null);
    const request = useAtomValue(CicdTabRequestAtom);
    useEffect(() => {
        setTab(target.tab);
        setFilter(target.filter ?? "all");
    }, [target.tab, target.filter]);
    useEffect(() => {
        if (request != null && Date.now() - request.at < TabRequestFreshMs) {
            setTab(request.tab);
            setFilter(request.filter ?? "all");
            setFocus(request.section ? { section: request.section, at: request.at } : null);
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
    focus: { section: HistorySection; at: number };
}) {
    const t = useT();
    const runs = useMissionRuns(project.dir);
    const report = snapshot?.pipeline;
    const pipeline = report?.valid ? report.pipeline : null;
    const projectName = project.facts?.name ?? pathBaseName(project.dir);
    // The adapter steps a pipeline declares for a section stay where their tab was until the pipeline's Actions list them
    // (#2697): under Builds and releases for cd, under the History for cilocal and ciremote.
    const steps = (section: "cilocal" | "ciremote" | "cd") => (
        <AdapterSteps
            dir={project.dir}
            projectName={projectName}
            pipeline={pipeline}
            runs={runs}
            section={section}
            git={snapshot?.git}
        />
    );
    return (
        <>
            <CicdHeader project={project} snapshot={snapshot} refresh={refresh} tab={tab} setTab={setTab} />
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
                    {steps("cilocal")}
                    {steps("ciremote")}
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
                    {steps("cd")}
                </div>
            ) : null}
            {tab === "jobs" ? (
                <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-auto">
                    <CiJobsTab
                        dir={project.dir}
                        snapshot={snapshot}
                        blockId={blockId}
                        workspaceId={project.workspace?.oid}
                    />
                </div>
            ) : null}
        </>
    );
}
