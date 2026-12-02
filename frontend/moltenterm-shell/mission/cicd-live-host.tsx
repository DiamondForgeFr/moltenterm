// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The CI/CD panel's "En direct" tab with the pipeline's Actions plugged into its slots (#2697, epic #2693): the bar on the
// Pipeline block's line and the Actions section above the runs while it is unfolded. The tab (cicd-live-tab.tsx) reads the
// live answer and draws the block; this host reads the plan (what the pipeline lets the developer start, CicdPlan.actions),
// holds the fold of the section per project, and puts the launchers behind the bar's tools and the rows' buttons.
//
// cicd-view.tsx imports this file lazily, as it did the tab: the bar, the rows and the kit under them stay out of the
// budgeted entry bundle (build/cicd-live-surface.test.ts).

import { fireAndForget } from "@/util/util";
import { useMemo, useRef } from "react";
import { openWebLink } from "../open-web-link";
import { githubBase } from "../project/next-station-model";
import { pathBaseName } from "../workspace-project";
import { CicdActionsBar, CicdActionsEnvContext, CicdActionsSection, type CicdActionsEnv } from "./cicd-actions";
import { useCicdActionsOpen } from "./cicd-actions-fold";
import { ActionTrigger, CicdLaunchProvider, useCicdLaunch } from "./cicd-actions-launch";
import { cicdActionViews, cicdBarViews } from "./cicd-actions-model";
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
}: {
    project: ActiveProject;
    snapshot: MissionSnapshot;
    onShowHistory?: () => void;
}) {
    const dir = project.dir;
    const projectName = project.facts?.name ?? pathBaseName(dir);
    const github = snapshot?.github?.url || githubBase(snapshot?.git?.remoteurl);
    const pipeline = snapshot?.pipeline?.valid ? snapshot.pipeline.pipeline : null;
    const root = useRef<HTMLDivElement>(null);
    const { live, reload } = useCicdLive(dir);
    const now = useLiveClock(live);
    const { plan } = useCicdPlan(dir, snapshot?.workflowsstamp);
    const views = useMemo(() => cicdActionViews(plan, live?.lasts, github), [plan, live?.lasts, github]);
    const [open, setOpen] = useCicdActionsOpen(dir);
    const { launch, overlay, error, dismissError, ask } = useCicdLaunch({
        dir,
        projectName,
        pipeline,
        milestones: snapshot?.github?.milestones,
        github,
        revision: deployRevision(snapshot?.git),
        live,
        views,
        root,
        reload,
        open: (url) => fireAndForget(() => openWebLink(url)),
    });
    const hasActions = cicdBarViews(views).length > 0;
    // A launch that did not start says why at the top of the section, so the section stays open until it is dismissed; a build
    // that asks what to do while every heavy-work slot is taken asks there too.
    const unfolded = hasActions && (open || error != null || ask != null);
    const toggle = () => {
        if (unfolded) {
            dismissError();
            setOpen(false);
            return;
        }
        setOpen(true);
    };
    return (
        <CicdActionsEnvContext.Provider value={ActionsEnv}>
            <CicdLaunchProvider value={launch}>
                <div ref={root} className="contents" data-testid="cicd-live-host">
                    <CicdLiveTab
                        project={project}
                        snapshot={snapshot}
                        onShowHistory={onShowHistory}
                        actions={
                            hasActions ? (
                                <CicdActionsBar views={views} live={live} now={now} open={unfolded} onToggle={toggle} />
                            ) : undefined
                        }
                        actionsOpen={unfolded}
                        actionsSection={
                            hasActions ? (
                                <CicdActionsSection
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
