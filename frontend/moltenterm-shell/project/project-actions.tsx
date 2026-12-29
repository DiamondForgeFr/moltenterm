// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Mission Control's only copy of the project's actions (Run CI on develop, Build local, Release, Deploy to, Clean branches),
// shared by the header band's two forms: the one next station (next-station-header.tsx) and the band of a project with a
// release line open (line-station-header.tsx), where the Release button belongs to the line's row and the rest stays here.

import { useT } from "../i18n/i18n";
import { RunningDot } from "../mission/action-button";
import { BranchCleanupButton } from "../mission/branch-cleanup";
import { BuildLocalMenu } from "../mission/build-local-menu";
import { DeployMenu } from "../mission/deploy-menu";
import { deployRevision, deployTargets, stepRunning } from "../mission/deploy-model";
import { latestRun } from "../mission/mission-model";
import { MoltenButton } from "../suite/button";
import { runCiTarget } from "./next-station-model";
import type { ProjectCardProps } from "./project-context";

export function ProjectActions({
    project,
    projectName,
    snapshot,
    pipeline,
    runs,
    ci,
    refresh,
    startBuild,
    startStep,
    runCi,
    showRuns,
    releaseEntry,
}: ProjectCardProps & {
    // The Release entry of this form of the band, or nothing when the row of a release line carries it.
    releaseEntry: React.ReactNode;
}) {
    const t = useT();
    const git = snapshot?.git;
    const target = runCiTarget(git, pipeline, ci);
    const hasCiJobs = (pipeline?.ci?.jobs ?? []).length > 0;
    const lastBuild = latestRun(runs, "build");
    const trunk = git?.trunk || "develop";
    return (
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
            {releaseEntry}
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
    );
}
