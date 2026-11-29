// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The "In progress" band itself (FR-MC-024, #2188): one band across the full width above the cards, with one border and
// one row per run (the local build, the release in flight, any other run). The runs' actions and logs are on their rows;
// the Now card keeps one flat line for each. The band is a suite section block (#2613): its tile, edge and label take the
// heat of its hottest row, and the pill on its border counts the rows. running-band.tsx loads this file when something
// runs.

import { cn, fireAndForget } from "@/util/util";
import { Hammer } from "lucide-react";
import { useMemo } from "react";
import { useLocale, useT } from "../i18n/i18n";
import { BuildRunRow } from "../mission/build-run-row";
import { latestRun } from "../mission/mission-model";
import { ReleaseFollowRow } from "../mission/release-run-row";
import { RunRow } from "../mission/run-row";
import { releaseBandRow, RowTone, workBandRow } from "../mission/run-row-model";
import { BlockTag } from "../settings/settings-scope";
import { BlockRows, SectionBlock } from "../suite/suite";
import { ProjectBlockClass } from "./project-cards";
import { ProjectCardProps } from "./project-context";
import { bandWork, buildInBand } from "./running-band-model";
import { useNow } from "./use-now";

// The heat scale's state each tone stands for: data-tile-heat makes tokens.css paint the tile in it, and it sets
// --df-tile-heat for the two classes below.
const BandHeat: Record<RowTone, string> = {
    working: "running",
    waiting: "waiting",
    failed: "blocked",
};

// The block's line (its outline, the notch around the chip and the pill) and the label's text take that heat: the line a
// third of it over the usual line, the label nearly all of it. The chip keeps its grey fill.
const BandHeatClass =
    "[--df-line:color-mix(in_srgb,var(--df-tile-heat)_36%,var(--mt-line-2))] [&_.df-chip]:text-[color:color-mix(in_srgb,var(--df-tile-heat)_85%,var(--mt-text-main))]";

export function RunningBandView({
    pipeline,
    runs,
    ci,
    release,
    startBuild,
    snapshot,
    releaseFollow,
}: ProjectCardProps) {
    const t = useT();
    useLocale();
    const trunk = snapshot?.git?.trunk ?? "";
    const lastBuild = latestRun(runs, "build");
    const buildShown = buildInBand(lastBuild);
    const buildDef = (pipeline?.builds ?? []).find((b) => b.id === lastBuild?.stepid);
    const work = useMemo(
        () => bandWork(ci, runs, release, { pipelined: pipeline != null }),
        [ci, runs, release, pipeline]
    );
    const followed = releaseFollow?.run ?? null;
    const count = (buildShown ? 1 : 0) + (followed ? 1 : 0) + work.length;
    const now = useNow(count > 0);
    if (count === 0) {
        return null;
    }
    const tones: RowTone[] = [
        ...(buildShown ? [lastBuild.state === "running" ? "working" : "failed"] : []),
        ...(followed ? [releaseBandRow(followed, releaseFollow.jobs, releaseFollow.startedat).tone] : []),
        ...work.map(() => "working"),
    ] as RowTone[];
    const tone: RowTone = tones.includes("failed") ? "failed" : tones.includes("waiting") ? "waiting" : "working";
    return (
        <SectionBlock
            title={t("project.band.title")}
            count={
                <BlockTag title={t("project.band.hint")} data-testid="project-band-pill">
                    <span className="tabular-nums" data-testid="project-band-count">
                        {count}
                    </span>
                    <span className="hidden @min-[42rem]:inline">· {t("project.band.scope")}</span>
                </BlockTag>
            }
            icon={Hammer}
            className={cn(ProjectBlockClass, BandHeatClass)}
            data-testid="project-band"
            data-band-tone={tone}
            data-tile-heat={BandHeat[tone]}
        >
            <BlockRows>
                {buildShown ? (
                    <BuildRunRow
                        key={lastBuild.id}
                        run={lastBuild}
                        phases={buildDef?.phases ?? []}
                        manifest={null}
                        runs={runs}
                        trunk={trunk}
                        now={now}
                        onRetry={() => fireAndForget(() => startBuild(lastBuild.stepid))}
                    />
                ) : null}
                {followed ? (
                    <div>
                        <ReleaseFollowRow follow={releaseFollow} now={now} />
                    </div>
                ) : null}
                {work.map((item) => {
                    const row = workBandRow(item, now);
                    return (
                        <RunRow
                            key={item.id}
                            row={row}
                            now={now}
                            phasesLabel={t("project.band.jobsOf", { name: row.name })}
                            testId="project-work"
                            actions={null}
                        />
                    );
                })}
            </BlockRows>
        </SectionBlock>
    );
}
