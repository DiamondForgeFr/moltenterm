// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The Project overview's header band while a release line is open (FR-REL-010, DS-REL-009): one row for the RC, in the
// order of the release, and one for develop after it. The RC's row says when and where it was frozen, what it ships (the
// entry to FR-REL-011's list), its gold and its own Release button, which offers its version and no other; develop's row
// shows the station that follows and counts only what waits on develop since the RC forked, never what the freeze holds.
// The project's actions stay on develop's row, and develop has no Release button while an RC is open: one RC at a time.
// Everything it shows comes from the collector's facts (release-line-model.ts); it reads no git or GitHub of its own.

import { MoreHorizontal, Play, Undo2 } from "lucide-react";
import { useMemo, useState } from "react";
import { useLocale, useT, useTCount } from "../i18n/i18n";
import { MenuPopover } from "../menu/menu-popover";
import { AbandonRcDialog } from "../mission/abandon-rc-dialog";
import { developCounts, developGit, developStation, rcStation } from "../mission/release-line-model";
import { ReleaseMenu } from "../mission/release-menu";
import { DefaultTagPrefix } from "../releases/versions";
import { StateMark } from "../state-mark";
import { MoltenButton } from "../suite/button";
import { Tag } from "../suite/labels";
import { when } from "../time-format";
import { workspaceIconSource } from "../workspace-icon-model";
import { GoldMarker } from "./gold-marker";
import { countsLine, tickerItems } from "./next-station-model";
import { PendingChangesDialog } from "./pending-changes-dialog";
import { ProjectActions } from "./project-actions";
import type { ProjectCardProps } from "./project-context";
import { ShipsDialog } from "./ships-dialog";
import { Eyebrow, LatestChanges, ProjectBadge, StationScheduleText } from "./station-parts";

// The swatch before a row's name: the colour of the lane it stands for on the map below.
function LaneSwatch({ lane }: { lane: "rc" | "develop" }) {
    return (
        <span
            className="mr-1.5 inline-block h-[3px] w-4 rounded-full align-middle"
            style={{
                background:
                    lane === "rc" ? "color-mix(in srgb, var(--color-primary) 70%, transparent)" : "var(--mt-chart-1)",
            }}
            aria-hidden
            data-testid={`lane-swatch-${lane}`}
        />
    );
}

function Divider() {
    return <div className="hidden w-px self-stretch bg-border @min-[42rem]:block" aria-hidden />;
}

// The RC's ⋯ menu: the CI on the RC, and abandoning it.
function RcMoreMenu({
    branch,
    running,
    hasCiJobs,
    onRunCi,
    onAbandon,
}: {
    branch: string;
    running: boolean;
    hasCiJobs: boolean;
    onRunCi: () => void;
    onAbandon: () => void;
}) {
    const t = useT();
    const [open, setOpen] = useState(false);
    const [anchor, setAnchor] = useState<HTMLDivElement>(null);
    const item =
        "flex w-full cursor-pointer items-center gap-2 rounded-4 px-2 py-1.5 text-left text-12 text-primary hover:bg-hover disabled:cursor-default disabled:opacity-50 disabled:hover:bg-transparent";
    return (
        <div ref={setAnchor} className="relative">
            <MoltenButton
                variant="icon"
                type="button"
                aria-label={t("project.rc.moreLabel")}
                aria-expanded={open}
                aria-haspopup="menu"
                data-tip={t("project.rc.moreTip")}
                onClick={() => setOpen(!open)}
                data-testid="rc-more"
            >
                <MoreHorizontal className="size-3.5" aria-hidden />
            </MoltenButton>
            {open ? (
                <MenuPopover
                    anchor={anchor}
                    onClose={() => setOpen(false)}
                    placement="bottom-end"
                    focusManaged
                    role="menu"
                    ariaLabel={t("project.rc.moreLabel")}
                    className="flex w-64 flex-col gap-0.5 p-1.5"
                >
                    <button
                        type="button"
                        role="menuitem"
                        className={item}
                        disabled={!hasCiJobs || running}
                        onClick={() => {
                            setOpen(false);
                            onRunCi();
                        }}
                        data-testid="rc-run-ci"
                    >
                        <Play className="size-3" aria-hidden />
                        {running ? t("project.rc.ciRunning", { branch }) : t("project.rc.runCi")}
                    </button>
                    <button
                        type="button"
                        role="menuitem"
                        className={item}
                        onClick={() => {
                            setOpen(false);
                            onAbandon();
                        }}
                        data-testid="rc-abandon"
                    >
                        <Undo2 className="size-3" aria-hidden />
                        {t("project.rc.abandon.entry")}
                    </button>
                </MenuPopover>
            ) : null}
        </div>
    );
}

export function LineStationHeader(props: ProjectCardProps) {
    const {
        project,
        projectName,
        snapshot,
        pipeline,
        runs,
        ci,
        release,
        reloadRelease,
        refresh,
        startBuild,
        runCi,
        showRuns,
    } = props;
    const line = snapshot.line;
    const t = useT();
    const tCount = useTCount();
    const locale = useLocale();
    const git = snapshot.git;
    const milestones = snapshot.github?.milestones;
    const prefix = git?.tagprefix || DefaultTagPrefix;
    const trunk = line.trunk || git?.trunk || "develop";
    const rc = useMemo(() => rcStation(line, prefix, milestones), [line, prefix, milestones, locale]);
    const dev = useMemo(
        () => developStation(line, prefix, milestones, snapshot.nextrelease),
        [line, prefix, milestones, snapshot.nextrelease, locale]
    );
    const counts = useMemo(() => developCounts(line, trunk), [line, trunk, locale]);
    const trunkGit = useMemo(() => developGit(git, line), [git, line]);
    const items = useMemo(() => tickerItems(trunkGit), [trunkGit]);
    const iconSource = workspaceIconSource(project.workspace);
    const hasCiJobs = (pipeline?.ci?.jobs ?? []).length > 0;
    const runningCi = (ci?.runs ?? []).find((r) => r.id === ci?.running);
    const [shipRc, setShipRc] = useState(false);
    const [shipDev, setShipDev] = useState(false);
    const [abandon, setAbandon] = useState(false);
    const chipTone = rc.schedule?.urgent ? "warning" : "neutral";
    const devChipTone = dev.schedule?.urgent ? "warning" : "neutral";
    return (
        <div className="flex flex-col" data-testid="next-station" data-lines="two">
            <div className="h-1 bg-[var(--mt-accent)]" aria-hidden />
            <div className="flex gap-x-7 px-4 py-4 @min-[42rem]:px-6">
                <ProjectBadge name={projectName} source={iconSource} />
                <div className="flex min-w-0 flex-1 flex-col">
                    <div
                        className="flex flex-wrap items-center gap-x-7 gap-y-4 border-b border-border pb-4"
                        data-testid="next-station-rc"
                        data-line="rc"
                    >
                        <div className="flex min-w-0 flex-col gap-0.5" data-testid="next-station-version">
                            <Eyebrow>
                                <LaneSwatch lane="rc" />
                                {t("project.rc.eyebrow", { version: line.version })}
                            </Eyebrow>
                            <div className="flex flex-wrap items-baseline gap-x-3.5 gap-y-1">
                                <span className="text-32 leading-none font-semibold tracking-tight text-primary">
                                    {rc.tag}
                                </span>
                                {rc.schedule?.chip ? (
                                    <Tag tone={chipTone} data-tip={rc.schedule.title} data-testid="next-station-state">
                                        {rc.schedule.chip}
                                    </Tag>
                                ) : null}
                            </div>
                            <span className="text-13 text-secondary" data-testid="next-station-frozen">
                                {Number.isFinite(rc.frozenAt)
                                    ? t("project.rc.frozenOn", {
                                          date: when(rc.frozenAt, "day"),
                                          sha: rc.cut.slice(0, 7),
                                      })
                                    : t("project.rc.frozenAt", { sha: rc.cut.slice(0, 7) })}
                            </span>
                        </div>
                        <Divider />
                        <button
                            type="button"
                            onClick={() => setShipRc(true)}
                            data-tip={t("project.rc.ships.openTitle", { tag: rc.tag })}
                            className="-mx-2 -my-1 flex min-w-0 cursor-pointer flex-col gap-0.5 rounded-4 px-2 py-1 text-left hover:bg-hover"
                            data-testid="rc-ships"
                        >
                            <Eyebrow>{t("project.rc.ships.eyebrow", { tag: rc.tag })}</Eyebrow>
                            <div className="flex items-baseline gap-2.5">
                                <span className="text-32 leading-none font-semibold text-[var(--mt-accent)] tabular-nums">
                                    {rc.tickets >= 0 ? rc.tickets : "…"}
                                </span>
                                <span className="text-13 leading-5 text-secondary">{t("project.rc.ships.scope")}</span>
                            </div>
                            <span className="text-13 text-secondary" data-testid="rc-ships-fixes">
                                {tCount("project.rc.sinceFreeze", rc.fixes)}
                            </span>
                            {rc.notOnTrunk > 0 ? (
                                <span
                                    className="flex items-center gap-1.5 text-13 text-secondary"
                                    data-testid="rc-not-on-trunk"
                                >
                                    <StateMark kind="waiting" />
                                    {tCount("project.rc.notOnTrunk", rc.notOnTrunk, { trunk })}
                                </span>
                            ) : null}
                        </button>
                        {pipeline ? (
                            <GoldMarker
                                dir={project.dir}
                                gitAt={snapshot.gitat}
                                runs={runs}
                                startBuild={startBuild}
                                heading={<Eyebrow>{t("project.gold.eyebrow")}</Eyebrow>}
                            />
                        ) : null}
                        <div className="flex items-center gap-2 @min-[64rem]:ml-auto" data-testid="rc-actions">
                            {pipeline ? (
                                <ReleaseMenu
                                    dir={project.dir}
                                    projectName={projectName}
                                    session={release}
                                    rcSteps={pipeline.release?.rc ?? []}
                                    publicSteps={pipeline.release?.public ?? []}
                                    milestones={milestones}
                                    line={{ version: line.version, name: line.name }}
                                    trunk={trunk}
                                    onStarted={() => {
                                        reloadRelease();
                                        showRuns();
                                    }}
                                    onShowRelease={showRuns}
                                    onShowShips={() => setShipRc(true)}
                                />
                            ) : null}
                            <RcMoreMenu
                                branch={line.name}
                                running={runningCi?.branch === line.name}
                                hasCiJobs={hasCiJobs}
                                onRunCi={() => runCi(line.name)}
                                onAbandon={() => setAbandon(true)}
                            />
                        </div>
                    </div>
                    <div
                        className="flex flex-wrap items-center gap-x-7 gap-y-4 pt-4"
                        data-testid="next-station-develop"
                        data-line="develop"
                    >
                        <div className="flex min-w-0 flex-col gap-0.5">
                            <Eyebrow>
                                <LaneSwatch lane="develop" />
                                {t("project.line.developEyebrow", { trunk })}
                            </Eyebrow>
                            <div className="flex flex-wrap items-baseline gap-x-3.5 gap-y-1">
                                <span className="text-32 leading-none font-semibold tracking-tight text-primary">
                                    {dev.tag ?? t("project.station.nothingYet")}
                                </span>
                                {dev.schedule?.chip ? (
                                    <Tag
                                        tone={devChipTone}
                                        data-tip={dev.schedule.title}
                                        data-testid="next-station-develop-state"
                                    >
                                        {dev.schedule.chip}
                                    </Tag>
                                ) : null}
                                {dev.schedule?.then ? <StationScheduleText schedule={dev.schedule} /> : null}
                            </div>
                            <span className="text-13 text-secondary" data-testid="next-station-develop-note">
                                {dev.milestone
                                    ? tCount("project.line.developNote", dev.milestone.open_issues, {
                                          milestone: dev.milestone.title,
                                      })
                                    : t("project.line.noNext", { tag: rc.tag })}
                            </span>
                        </div>
                        <Divider />
                        <button
                            type="button"
                            onClick={() => setShipDev(true)}
                            disabled={git == null}
                            data-tip={t("project.ship.openTitle")}
                            className="-mx-2 -my-1 flex min-w-0 cursor-pointer flex-col gap-0.5 rounded-4 px-2 py-1 text-left hover:bg-hover disabled:cursor-default disabled:hover:bg-transparent"
                            data-testid="next-station-waiting"
                        >
                            <Eyebrow>{counts.title}</Eyebrow>
                            <div className="flex items-baseline gap-2.5">
                                <span className="text-32 leading-none font-semibold text-[var(--mt-accent)] tabular-nums">
                                    {counts.total ?? "…"}
                                </span>
                                <span className="text-13 leading-5 text-secondary">{counts.scope}</span>
                            </div>
                            <span className="text-13 text-secondary" data-testid="next-station-counts">
                                {countsLine(counts)}
                            </span>
                        </button>
                        <ProjectActions {...props} releaseEntry={null} />
                    </div>
                </div>
            </div>
            {items.length > 0 ? <LatestChanges items={items} trunk={trunk} total={counts.total} /> : null}
            {shipRc ? (
                <ShipsDialog
                    dir={project.dir}
                    prefix={prefix}
                    proposal={snapshot.nextrelease?.public}
                    onClose={() => setShipRc(false)}
                    onChanged={refresh}
                />
            ) : null}
            {shipDev && git != null ? (
                <PendingChangesDialog
                    dir={project.dir}
                    git={trunkGit}
                    tag={dev.tag}
                    counts={counts}
                    planned={null}
                    onClose={() => setShipDev(false)}
                />
            ) : null}
            {abandon ? (
                <AbandonRcDialog
                    dir={project.dir}
                    version={line.version}
                    trunk={trunk}
                    line={line.name}
                    notOnTrunk={rc.notOnTrunk}
                    onClose={() => setAbandon(false)}
                    onDone={() => {
                        setAbandon(false);
                        refresh();
                    }}
                />
            ) : null}
        </div>
    );
}
