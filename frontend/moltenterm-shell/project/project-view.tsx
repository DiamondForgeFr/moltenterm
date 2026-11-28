// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The Project view (FR-MC-020, DS-MC-012): Mission Control's single overview of the linked project, shown by the
// Project tab (FR-SHELL-015, DS-SHELL-015). Top to bottom: the header band with the actions, the line map, the "In
// progress" band while something runs (#2188), then one row of four cards that wraps on narrow panes, and under it the
// foot. The core reads the project's data once and lays out the slots; the cards themselves come from the registry
// (project-cards.ts), built-in ones first. A card the core frames is a suite section block (#2613): its icon on the
// brass tile, its title in the label chip; the content is the card's own.

import type { BlockNodeModel } from "@/app/block/blocktypes";
import { ErrorBoundary } from "@/app/element/errorboundary";
import { cn, fireAndForget } from "@/util/util";
import { atom } from "jotai";
import { LayoutGrid } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { I18nModel, t, useLocale, useT } from "../i18n/i18n";
import { hasKey } from "../i18n/i18n-core";
import { serverErrorText } from "../i18n/server-text";
import { Notice, Problem } from "../mission/cicd-panels";
import { MoltentermCicdView } from "../mission/cicd-view";
import {
    ciRun,
    missionTrust,
    useCiState,
    useMissionGroup,
    useMissionRuns,
    useReleaseSession,
} from "../mission/mission-client";
import { ActiveProject, MissionFrame, MissionHeader, PipelineBanner } from "../mission/mission-frame";
import { MissionSnapshot, UntrustedInfo } from "../mission/mission-model";
import { useReleaseFollow } from "../mission/release-run-panel";
import { TrustPrompt, useStartRun } from "../mission/runs-view";
import { openMoltentermView } from "../open-view";
import { useNewViewHint, usePanelOrigin } from "../panel-cta";
import { ProjectSwitchChips } from "../sidebar/project-chips";
import { SectionBlock } from "../suite/suite";
import { openProjectSheet } from "../workspace-edit";
import { pathBaseName } from "../workspace-project";
import { useMapFull } from "./map-full";
import { BuiltinProjectCards, LineMapCardId, RunningBandCardId } from "./project-builtin-cards";
import {
    layoutProjectCards,
    ProjectBlockClass,
    ProjectCard,
    ProjectCardRegion,
    shownProjectCards,
} from "./project-cards";
import { ProjectCardProps, registerProjectCard, useProjectCards } from "./project-context";
import { MoltentermProjectView } from "./project-model";

// The cards that follow what runs: a start from the header scrolls the band into view, and the Now card when nothing
// shows it yet.
const NowCardId = "moltenterm:now";

// The cards of the row share it whatever their number: a card that has nothing to show gives its cell away (#2188).
function cardColumns(count: number): string {
    if (count <= 1) {
        return "";
    }
    if (count === 3) {
        return "@min-[42rem]:grid-cols-2 @min-[68.75rem]:grid-cols-3 @min-[42rem]:[&>*:last-child]:col-span-2 @min-[68.75rem]:[&>*:last-child]:col-span-1";
    }
    return count === 2 ? "@min-[42rem]:grid-cols-2" : "@min-[42rem]:grid-cols-2 @min-[68.75rem]:grid-cols-4";
}

for (const card of BuiltinProjectCards) {
    registerProjectCard(card);
}

export class ProjectViewModel implements ViewModel {
    viewType = MoltentermProjectView;
    blockId: string;
    nodeModel: BlockNodeModel;
    viewIcon = atom("gauge");
    viewName = atom((get) => {
        get(I18nModel.getInstance().localeAtom);
        return t("project.viewName");
    });
    noPadding = atom(true);

    constructor({ blockId, nodeModel }: ViewModelInitType) {
        this.blockId = blockId;
        this.nodeModel = nodeModel;
    }

    get viewComponent(): ViewComponent {
        return ProjectView;
    }
}

function ProjectView({ blockId, model }: ViewComponentProps<ProjectViewModel>) {
    const t = useT();
    return (
        <MissionFrame title={t("project.frameTitle")} gitPanel="project">
            {({ project, snapshot, refresh }) => (
                <ProjectContent
                    key={project.dir}
                    blockId={blockId}
                    nodeModel={model?.nodeModel}
                    project={project}
                    snapshot={snapshot}
                    refresh={refresh}
                />
            )}
        </MissionFrame>
    );
}

function CardFailed({ error, title }: { error?: Error; title: string }) {
    const t = useT();
    return <Problem text={t("project.cardFailed", { title, error: error?.message ?? t("project.unknownError") })} />;
}

// A built-in card's title in the interface language (project.cards.<id>); a mod's card keeps its own title.
function cardTitle(card: ProjectCard<ProjectCardProps>): string {
    const key = `project.cards.${card.id}`;
    return hasKey(key) ? t(key) : card.title;
}

function CardBody({ card, props }: { card: ProjectCard<ProjectCardProps>; props: ProjectCardProps }) {
    const Component = card.component;
    return (
        <ErrorBoundary fallback={<CardFailed title={cardTitle(card)} />}>
            <Component {...props} />
        </ErrorBoundary>
    );
}

export function CardSlot({ card, props }: { card: ProjectCard<ProjectCardProps>; props: ProjectCardProps }) {
    useLocale();
    if (card.bare) {
        return (
            <div className="min-w-0 empty:hidden" data-card={card.id}>
                <CardBody card={card} props={props} />
            </div>
        );
    }
    return (
        <SectionBlock
            title={cardTitle(card)}
            icon={card.icon ?? LayoutGrid}
            className={ProjectBlockClass}
            data-card={card.id}
        >
            <div className="flex min-h-0 flex-1 flex-col">
                <CardBody card={card} props={props} />
            </div>
        </SectionBlock>
    );
}

// What the view shows under its header band: the notices it is given, then the line map, the "In progress" band, the row
// of cards and the foot. The blocks' tiles hang out of their corners, so the content pads its sides by their overhang
// (the df-tile-room class, #2611) and the row's columns are as far apart (#2613).
export function ProjectBody({
    regions,
    rowCards,
    props,
    children,
}: {
    regions: Record<ProjectCardRegion, ProjectCard<ProjectCardProps>[]>;
    rowCards: ProjectCard<ProjectCardProps>[];
    props: ProjectCardProps;
    children?: React.ReactNode;
}) {
    return (
        <div className="df-tile-room flex flex-col gap-3 py-3">
            {children}
            {regions.map.length > 0 ? (
                <div className="flex flex-col gap-3" data-slot="map">
                    {regions.map.map((card) => (
                        <CardSlot key={card.id} card={card} props={props} />
                    ))}
                </div>
            ) : null}
            {regions.band.map((card) => (
                <CardSlot key={card.id} card={card} props={props} />
            ))}
            {rowCards.length > 0 ? (
                <div
                    className={cn(
                        "grid gap-y-3 gap-x-[calc(var(--df-tile-overhang)_+_var(--df-tile-room,12px))]",
                        cardColumns(rowCards.length)
                    )}
                    data-slot="cards"
                    data-testid="project-cards"
                >
                    {rowCards.map((card) => (
                        <CardSlot key={card.id} card={card} props={props} />
                    ))}
                </div>
            ) : null}
            {regions.foot.map((card) => (
                <CardSlot key={card.id} card={card} props={props} />
            ))}
        </div>
    );
}

// The header's way to CI/CD: the panel opens beside this one, in the same view (#1844, FR-SHELL-094, FR-SHELL-139 AC13).
export function CicdHeaderButton() {
    const t = useT();
    const origin = usePanelOrigin();
    const hint = useNewViewHint();
    return (
        <button
            type="button"
            onClick={(e) => fireAndForget(() => openMoltentermView(MoltentermCicdView, origin(e)))}
            className="flex cursor-pointer items-center gap-1.5 rounded-6 px-2 py-1 text-12 text-secondary hover:bg-hover hover:text-primary"
            title={hint(t("project.openCicdTitle"))}
            data-testid="project-open-cicd"
        >
            <i className="fa fa-solid fa-list-check text-11" />
            CI/CD
        </button>
    );
}

function ProjectContent({
    blockId,
    nodeModel,
    project,
    snapshot,
    refresh,
}: {
    blockId: string;
    nodeModel?: BlockNodeModel;
    project: ActiveProject;
    snapshot: MissionSnapshot;
    refresh: () => void;
}) {
    const t = useT();
    const dir = project.dir;
    const projectName = project.facts?.name ?? pathBaseName(dir);
    const runs = useMissionRuns(dir);
    const { state: ci, reload: reloadCi } = useCiState(dir);
    const { session: release, reload: reloadRelease } = useReleaseSession(dir);
    const group = useMissionGroup(project.workspace?.oid, dir);
    const { start, startAsync, prompt, error, clearError } = useStartRun(dir, projectName);
    const report = snapshot?.pipeline;
    const pipeline = report?.valid ? report.pipeline : null;
    const releaseFollow = useReleaseFollow({
        dir,
        repo: snapshot?.github?.repo,
        projectName,
        pipeline,
        runs,
        session: release,
        onEnded: reloadRelease,
    });
    const [ciError, setCiError] = useState<string>(null);
    const [untrusted, setUntrusted] = useState<{ branch: string; info: UntrustedInfo }>(null);
    const rootRef = useRef<HTMLDivElement>(null);
    const { mapFull, toggleMapFull } = useMapFull(nodeModel);
    // The CI's verdicts are read for the branches' heads: when the trunk moves, the verdict on its new head is asked
    // again, so the Now card follows the trunk as the status bar does (#234).
    const git = snapshot?.git;
    const trunkHead = (git?.branches ?? []).find((b) => b.name === git?.trunk)?.sha ?? "";
    const trunkHeadSeen = useRef(trunkHead);
    useEffect(() => {
        if (trunkHead === trunkHeadSeen.current) {
            return;
        }
        trunkHeadSeen.current = trunkHead;
        reloadCi();
    }, [trunkHead, reloadCi]);

    const runCi = useCallback(
        (branch: string) =>
            fireAndForget(async () => {
                setCiError(null);
                try {
                    const result = await ciRun(dir, branch, false);
                    if (result?.untrusted) {
                        setUntrusted({ branch, info: result.untrusted });
                    }
                } catch (e) {
                    setCiError(serverErrorText(e));
                }
            }),
        [dir]
    );
    const trustAndRunCi = () =>
        fireAndForget(async () => {
            const pending = untrusted;
            setUntrusted(null);
            try {
                await missionTrust(dir, pending.info.hash);
                runCi(pending.branch);
            } catch (e) {
                setCiError(serverErrorText(e));
            }
        });
    const showRuns = useCallback(() => {
        const root = rootRef.current;
        const target =
            root?.querySelector(`[data-card="${RunningBandCardId}"]`) ??
            root?.querySelector(`[data-card="${NowCardId}"]`);
        target?.scrollIntoView({ block: "nearest" });
    }, []);

    const cards = useProjectCards();
    const regions = useMemo(() => layoutProjectCards(cards), [cards]);
    const props: ProjectCardProps = {
        project,
        projectName,
        snapshot,
        refresh,
        pipeline,
        runs,
        ci,
        reloadCi,
        release,
        reloadRelease,
        releaseFollow,
        startBuild: (id) => startAsync("build", id),
        startStep: (id) => start("step", id),
        runCi,
        showRuns,
        group,
        blockId,
        mapFull,
        toggleMapFull,
    };
    const problem = error ?? ciError;
    const fullMapCard = mapFull ? regions.map.find((card) => card.id === LineMapCardId) : null;
    const rowCards = shownProjectCards(regions.cards, props);
    return (
        <>
            <MissionHeader project={project} snapshot={snapshot} onRefresh={refresh}>
                <button
                    type="button"
                    onClick={(e) => openProjectSheet(undefined, e.currentTarget, project.workspace?.oid)}
                    className="flex cursor-pointer items-center gap-1.5 rounded-6 px-2 py-1 text-12 text-secondary hover:bg-hover hover:text-primary"
                    data-action="project-sheet"
                    title={t("projectSheet.openTitle")}
                >
                    {t("projectSheet.open")}
                </button>
                <CicdHeaderButton />
            </MissionHeader>
            <ProjectSwitchChips workspace={project.workspace} />
            {fullMapCard != null ? (
                <div
                    className="flex min-h-0 flex-1 flex-col p-3"
                    data-card={fullMapCard.id}
                    data-testid="project-map-full"
                >
                    <CardBody card={fullMapCard} props={props} />
                </div>
            ) : null}
            <div
                ref={rootRef}
                className={cn("flex min-h-0 flex-1 flex-col overflow-auto", fullMapCard != null && "hidden")}
                data-testid="project-view"
            >
                {regions.header.length > 0 ? (
                    <section
                        aria-label={t("project.headerAria")}
                        className="flex flex-col border-b border-border bg-panel"
                        data-slot="header"
                    >
                        {regions.header.map((card) => (
                            <CardSlot key={card.id} card={card} props={props} />
                        ))}
                    </section>
                ) : null}
                <ProjectBody regions={regions} rowCards={rowCards} props={props}>
                    <PipelineBanner dir={dir} report={report} />
                    {problem ? (
                        <div className="flex items-center gap-2">
                            <div className="flex-1">
                                <Problem text={problem} />
                            </div>
                            <button
                                type="button"
                                onClick={() => {
                                    clearError();
                                    setCiError(null);
                                }}
                                className="cursor-pointer text-12 text-muted hover:text-primary"
                            >
                                {t("common.dismiss")}
                            </button>
                        </div>
                    ) : null}
                    {snapshot?.git?.fetcherror ? (
                        <Notice text={t("project.fetchFailed", { error: snapshot.git.fetcherror })} />
                    ) : null}
                </ProjectBody>
            </div>
            {prompt}
            {untrusted != null ? (
                <TrustPrompt
                    projectName={projectName}
                    dir={dir}
                    info={untrusted.info}
                    onTrust={trustAndRunCi}
                    onCancel={() => setUntrusted(null)}
                />
            ) : null}
        </>
    );
}
