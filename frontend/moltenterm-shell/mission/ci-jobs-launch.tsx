// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What the Run of a manual job does in the Jobs tab (#2698): the launchers that already exist, each through its own
// rule. A build and an adapter step start through the trust rule (useStartRun), a deploy asks first when its
// environment is production-like or marked confirm (useConfirmedDeploy), a dependency sync is the one call every Sync
// button makes, and a release is started from the Project's Release menu, which picks the version and the channel, so
// its Run opens the Project. The panel's Actions bar (#2697) will hold the same launchers; this file is where the Jobs
// tab says how a job starts.

import { fireAndForget } from "@/util/util";
import { ReactNode, useState } from "react";
import { openMoltentermView } from "../open-view";
import { usePanelOrigin } from "../panel-cta";
import { MoltentermProjectView } from "../project/project-model";
import type { JobLaunch } from "./ci-jobs-page-model";
import type { CicdJob } from "./cicd-live-client";
import { syncDependency } from "./dep-sync";
import { useConfirmedDeploy } from "./deploy-menu";
import { deployRevision, deployTarget } from "./deploy-model";
import type { MissionSnapshot, RunRecord } from "./mission-model";
import { useStartRun } from "./runs-view";

export type JobLauncher = {
    run: (job: CicdJob, kind: JobLaunch, event?: React.MouseEvent) => void;
    // Why the last start failed, until it is dismissed.
    error: string;
    clearError: () => void;
    // The trust prompt and the deploy confirmation, while one is open.
    dialogs: ReactNode;
};

// A sync job's id is "sync:<index of the dependency>".
function syncIndex(job: CicdJob): number {
    return Number(job.id.split(":")[1]);
}

export function useJobLauncher({
    dir,
    projectName,
    snapshot,
    runs,
}: {
    dir: string;
    projectName: string;
    snapshot: MissionSnapshot;
    runs: RunRecord[];
}): JobLauncher {
    const origin = usePanelOrigin();
    const [syncError, setSyncError] = useState<string>(null);
    const { start, prompt, error, clearError } = useStartRun(dir, projectName);
    const steps = snapshot?.pipeline?.pipeline?.steps ?? [];
    const { deploy, dialog } = useConfirmedDeploy(deployRevision(snapshot?.git), (stepId) => start("step", stepId));
    const run = (job: CicdJob, kind: JobLaunch, event?: React.MouseEvent) => {
        setSyncError(null);
        switch (kind) {
            case "build":
                start("build", job.key);
                return;
            case "step":
                start("step", job.key);
                return;
            case "deploy": {
                const step = steps.find((s) => s.id === job.key);
                if (step) {
                    deploy(deployTarget(step, runs));
                }
                return;
            }
            case "sync":
                fireAndForget(async () => {
                    const result = await syncDependency(dir, { project: job.name, index: syncIndex(job) });
                    if (!result.ok && !result.cancelled) {
                        setSyncError(result.error ?? "");
                    }
                });
                return;
            case "release":
                fireAndForget(() => openMoltentermView(MoltentermProjectView, origin(event)));
                return;
        }
    };
    return {
        run,
        error: error || syncError,
        clearError: () => {
            clearError();
            setSyncError(null);
        },
        dialogs: (
            <>
                {prompt}
                {dialog}
            </>
        ),
    };
}
