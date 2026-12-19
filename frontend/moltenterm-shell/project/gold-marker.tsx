// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Where the installed gold stands against the open release line (FR-REL-009 AC-5): how many fixes the line took since the
// gold was built, with "Build a new gold" to follow it. Nothing builds unasked. It is one small column of the Project
// header, which draws nothing while no line is open or no gold was delivered, so that a later redesign of the panel (#2914)
// can move it as one piece.

import { fireAndForget } from "@/util/util";
import { useEffect, useState } from "react";
import { useT } from "../i18n/i18n";
import { BuildsFacts, BuildStart, goldMarkerView, shortSha } from "../mission/builds-model";
import { missionBuilds } from "../mission/mission-client";
import { latestRun, RunRecord } from "../mission/mission-model";
import { StateMark } from "../state-mark";
import { MoltenButton } from "../suite/button";

// The builds' facts as the backend read them last: again when a build starts or ends, and when the project's git state was
// read again (the line moves with the fixes merged into it).
function useBuildsFacts(dir: string, runs: RunRecord[], gitAt: number): BuildsFacts {
    const [facts, setFacts] = useState<BuildsFacts>(null);
    const builds = (runs ?? [])
        .filter((r) => r.kind === "build")
        .map((r) => `${r.id}:${r.state}`)
        .join(",");
    useEffect(() => {
        let cancelled = false;
        fireAndForget(async () => {
            try {
                const next = await missionBuilds(dir, false);
                if (!cancelled) {
                    setFacts(next);
                }
            } catch {
                if (!cancelled) {
                    setFacts(null);
                }
            }
        });
        return () => {
            cancelled = true;
        };
    }, [dir, builds, gitAt]);
    return facts;
}

export function GoldMarker({
    dir,
    gitAt,
    runs,
    startBuild,
    heading,
}: {
    dir: string;
    // When the project's git state was read: the marker reads the line again after it.
    gitAt: number;
    runs: RunRecord[];
    startBuild: (buildId: string, build?: BuildStart) => Promise<string>;
    heading: React.ReactNode;
}) {
    const t = useT();
    const facts = useBuildsFacts(dir, runs, gitAt);
    const [error, setError] = useState<string>(null);
    const view = goldMarkerView(facts);
    const gold = (facts?.builds ?? []).find((b) => b.kind === "gold");
    if (view == null || gold == null) {
        return null;
    }
    const line = facts.line;
    const last = latestRun(runs, "build");
    const building = last?.state === "running" && last.stepid === gold.id ? last : null;
    const build = () =>
        fireAndForget(async () => {
            setError(null);
            const failure = await startBuild(gold.id, { source: "line" });
            if (failure) {
                setError(failure);
            }
        });
    return (
        <div
            className="flex min-w-0 flex-col gap-0.5"
            data-testid="gold-marker"
            data-state={building ? "building" : view.state}
        >
            {heading}
            <div className="flex min-w-0 items-center gap-2 text-13 text-primary">
                <StateMark kind={building ? "running" : view.state === "unknown" ? "draft" : "ready"} />
                <span className="truncate" data-testid="gold-marker-built">
                    {building
                        ? t("project.gold.building", { line: line.name, sha: shortSha(building.commit) })
                        : view.built}
                </span>
            </div>
            <span className="text-13 text-secondary" data-testid="gold-marker-since">
                {building ? t("project.gold.followed") : view.since}
            </span>
            {!building && view.state !== "current" ? (
                <MoltenButton
                    variant="link"
                    size="sm"
                    type="button"
                    className="self-start"
                    data-testid="gold-marker-build"
                    data-tip={t("project.gold.buildTip", { line: line.name })}
                    onClick={build}
                >
                    {t("project.gold.build")}
                </MoltenButton>
            ) : null}
            {error ? (
                <span className="text-12 text-danger" data-testid="gold-marker-error">
                    {error}
                </span>
            ) : null}
        </div>
    );
}
