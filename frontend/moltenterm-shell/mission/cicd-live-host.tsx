// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The CI/CD panel's "En direct" tab with the pipeline's Actions plugged into its slot (#2697, #2747, epic #2693): the Actions
// block, last after the live blocks. The tab (cicd-live-tab.tsx) reads the live answer and draws the live blocks; this host
// reads the plan (what the pipeline lets the developer start, CicdPlan.actions) and puts the launchers behind the rows'
// buttons.
//
// cicd-view.tsx imports this file lazily, as it did the tab: the rows and the kit under them stay out of the budgeted entry
// bundle (build/cicd-live-surface.test.ts).

import { fireAndForget } from "@/util/util";
import { useMemo, useRef } from "react";
import { openWebLink } from "../open-web-link";
import { githubBase } from "../project/next-station-model";
import { pathBaseName } from "../workspace-project";
import { CicdActionsBlock, CicdActionsEnvContext, type CicdActionsEnv } from "./cicd-actions";
import { ActionTrigger, CicdLaunchProvider, useCicdLaunch } from "./cicd-actions-launch";
import { cicdActionViews } from "./cicd-actions-model";
import { useCicdLive, useCicdPlan } from "./cicd-live-client";
import { CicdLiveTab, useLiveClock } from "./cicd-live-tab";
import { deployRevision } from "./deploy-model";
import type { ActiveProject } from "./mission-frame";
import type { MissionSnapshot } from "./mission-model";

const ActionsEnv: CicdActionsEnv = { Trigger: ActionTrigger };

export function CicdLiveHost({
    project,
    snapshot,
    onShowHistory,
    refresh,
}: {
    project: ActiveProject;
    snapshot: MissionSnapshot;
    onShowHistory?: () => void;
    // The panel's own facts read again, once an open ticket of the RC was moved, cancelled or finished.
    refresh?: () => void;
}) {
    const dir = project.dir;
    const projectName = project.facts?.name ?? pathBaseName(dir);
    const github = snapshot?.github?.url || githubBase(snapshot?.git?.remoteurl);
    const pipeline = snapshot?.pipeline?.valid ? snapshot.pipeline.pipeline : null;
    const lineVersion = snapshot?.line?.version;
    const lineName = snapshot?.line?.name;
    const line = useMemo(
        () => (lineVersion && lineName ? { version: lineVersion, name: lineName } : undefined),
        [lineVersion, lineName]
    );
    const root = useRef<HTMLDivElement>(null);
    const { live, reload } = useCicdLive(dir);
    const now = useLiveClock(live);
    const { plan } = useCicdPlan(dir, snapshot?.workflowsstamp);
    const views = useMemo(() => cicdActionViews(plan, live?.lasts, github), [plan, live?.lasts, github]);
    const { launch, overlay, error, dismissError, ask } = useCicdLaunch({
        dir,
        projectName,
        pipeline,
        milestones: snapshot?.github?.milestones,
        github,
        line,
        prefix: snapshot?.git?.tagprefix,
        proposal: snapshot?.nextrelease?.public,
        refresh,
        revision: deployRevision(snapshot?.git),
        live,
        views,
        root,
        reload,
        open: (url) => fireAndForget(() => openWebLink(url)),
    });
    return (
        <CicdActionsEnvContext.Provider value={ActionsEnv}>
            <CicdLaunchProvider value={launch}>
                <div ref={root} className="contents" data-testid="cicd-live-host">
                    <CicdLiveTab
                        project={project}
                        snapshot={snapshot}
                        onShowHistory={onShowHistory}
                        actions={
                            views.length > 0 ? (
                                <CicdActionsBlock
                                    views={views}
                                    live={live}
                                    now={now}
                                    error={error}
                                    onDismissError={dismissError}
                                    ask={ask}
                                />
                            ) : undefined
                        }
                    />
                </div>
                {overlay}
            </CicdLaunchProvider>
        </CicdActionsEnvContext.Provider>
    );
}
