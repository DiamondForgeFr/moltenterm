// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The "En direct" tab of the CI/CD panel (#2696, epic #2693): the Pipeline block over the project's live answer. It reads the
// answer of wavesrv when the tab opens and every 15 s while it shows, takes the next ones from the event
// (useCicdLive), and gives the block the commands a row can start. The block itself is cicd-live-pipeline.tsx: it draws
// from props, so the preview server and the tests draw it without wavesrv.

import { fireAndForget } from "@/util/util";
import { ReactNode, useEffect, useMemo, useState } from "react";
import { openMoltentermView } from "../open-view";
import { openWebLink } from "../open-web-link";
import { usePanelOrigin } from "../panel-cta";
import { githubBase } from "../project/next-station-model";
import { MoltentermProjectView } from "../project/project-model";
import { whileShown } from "../tab-activity";
import { everyInPanel, usePanelBlockId } from "../view360/offcarpet-model";
import type { CicdLive } from "./cicd-live-client";
import { missionCicdDismiss, useCicdLive } from "./cicd-live-client";
import { useCicdRunLog } from "./cicd-live-log";
import { CicdLiveEnv, CicdLiveEnvProvider, CicdPipeline } from "./cicd-live-pipeline";
import { ciCancel, githubRunRerun, missionCancel } from "./mission-client";
import type { ActiveProject } from "./mission-frame";
import type { MissionSnapshot } from "./mission-model";

const BusyClockMs = 1000;
const RestClockMs = 30000;

// The clock the rows read: every second while something runs or waits, every half minute at rest ("last one 3 h ago").
export function useLiveClock(live: CicdLive): number {
    const panelId = usePanelBlockId();
    const busy = (live?.summary?.running ?? 0) + (live?.summary?.queued ?? 0) > 0;
    const [now, setNow] = useState(Date.now());
    useEffect(() => {
        setNow(Date.now());
        return everyInPanel(
            panelId,
            whileShown(busy ? BusyClockMs : RestClockMs),
            () => setNow(Date.now()),
            "cicd-live"
        );
    }, [busy, panelId]);
    return now;
}

// What a host gives the tab: the bar of the block's line and the Actions section unfolded (#2697), and where "All the
// history" goes.
export type CicdLiveSlots = {
    actions?: ReactNode;
    actionsOpen?: boolean;
    actionsSection?: ReactNode;
    onShowHistory?: () => void;
};

export function CicdLiveTab({
    project,
    snapshot,
    actions,
    actionsOpen,
    actionsSection,
    onShowHistory,
}: { project: ActiveProject; snapshot: MissionSnapshot } & CicdLiveSlots) {
    const dir = project.dir;
    const origin = usePanelOrigin();
    const { live, reload } = useCicdLive(dir);
    const now = useLiveClock(live);
    const github = snapshot?.github?.url || githubBase(snapshot?.git?.remoteurl);
    const env = useMemo<CicdLiveEnv>(
        () => ({
            useLog: (run) => useCicdRunLog(dir, run),
            cancel: (run) => (run.source === "ci" ? ciCancel(dir, run.ref) : missionCancel(dir, run.ref)),
            dismiss: async (run) => {
                await missionCicdDismiss(dir, run.id);
                reload();
            },
            rerunFailed: async (run) => {
                await githubRunRerun(dir, run.rerun.runid, run.rerun.failed ?? true);
                reload();
            },
            open: (url) => fireAndForget(() => openWebLink(url)),
            followRelease: () => fireAndForget(() => openMoltentermView(MoltentermProjectView, origin())),
            showHistory: () => onShowHistory?.(),
        }),
        [dir, reload, origin, onShowHistory]
    );
    return (
        <CicdLiveEnvProvider value={env}>
            <CicdPipeline
                live={live}
                now={now}
                github={github}
                actions={actions}
                actionsOpen={actionsOpen}
                actionsSection={actionsSection}
            />
        </CicdLiveEnvProvider>
    );
}
