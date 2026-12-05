// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The "En direct" tab of the CI/CD panel (#2696, #2747, epic #2693): the live blocks over the project's live answer. It reads
// the answer of wavesrv when the tab opens and every 15 s while it shows, takes the next ones from the event
// (useCicdLive), keeps the blocks' folds (cicd-live-folds.ts) and gives them the commands a row can start. The blocks
// themselves are cicd-live-pipeline.tsx: they draw from props, so the preview server and the tests draw them without wavesrv.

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
import { useCicdLiveFolds } from "./cicd-live-folds";
import { useCicdRunLog } from "./cicd-live-log";
import { CicdLiveBlocks, CicdLiveEnv, CicdLiveEnvProvider } from "./cicd-live-pipeline";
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

// What a host gives the tab: the Actions block (#2697, #2747), shown last, and where "All the history" goes.
export type CicdLiveSlots = {
    actions?: ReactNode;
    onShowHistory?: () => void;
};

export function CicdLiveTab({
    project,
    snapshot,
    actions,
    onShowHistory,
}: { project: ActiveProject; snapshot: MissionSnapshot } & CicdLiveSlots) {
    const dir = project.dir;
    const origin = usePanelOrigin();
    const { live, reload } = useCicdLive(dir);
    const now = useLiveClock(live);
    const folds = useCicdLiveFolds(dir);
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
            <CicdLiveBlocks live={live} now={now} github={github} actions={actions} folds={folds} />
        </CicdLiveEnvProvider>
    );
}
