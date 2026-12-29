// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What every card of the Project tab receives: the data is read once by the tab (the same hooks as Mission Control's
// panels) and handed to the cards, so a card never opens its own subscription or poll.

import { useSyncExternalStore } from "react";
import type { BuildStart } from "../mission/builds-model";
import { CiState } from "../mission/ci-model";
import { ProjectGroup } from "../mission/group-model";
import { ActiveProject } from "../mission/mission-frame";
import { MissionSnapshot, PipelineDef, RunRecord } from "../mission/mission-model";
import { ReleaseSession } from "../mission/release-model";
import type { ReleaseFollow } from "../mission/release-run-panel";
import { ProjectCard, ProjectCardRegistry } from "./project-cards";

export type ProjectCardProps = {
    project: ActiveProject;
    projectName: string;
    snapshot: MissionSnapshot;
    refresh: () => void;
    pipeline: PipelineDef;
    runs: RunRecord[];
    ci: CiState;
    reloadCi: () => void;
    release: ReleaseSession;
    reloadRelease: () => void;
    // The release in flight, followed once by the Project view for the "In progress" band and the Now card (#2188).
    releaseFollow?: ReleaseFollow;
    // Starts a declared build (the trust prompt opens when needed); resolves to the error, if any. build says what it is
    // made from (FR-REL-009); without it the project's kept source decides.
    startBuild: (buildId: string, build?: BuildStart) => Promise<string>;
    // Starts a declared adapter step as the CD tab's Run button does (the trust prompt opens when needed).
    startStep: (stepId: string) => void;
    // Starts the local CI on a branch (the trust prompt opens when needed).
    runCi: (branch: string) => void;
    // Scrolls the run cards into view after a start.
    showRuns: () => void;
    // The product group around the linked project (FR-MC-028); null when it is in none.
    group: ProjectGroup;
    // The Project panel, whose command panel options (its branch filter) the cards follow (FR-SHELL-049).
    blockId?: string;
    // The line map's Full size (FR-SHELL-094): the map over the whole Project panel, the panel magnified.
    mapFull?: boolean;
    toggleMapFull?: () => void;
};

export const ProjectCards = new ProjectCardRegistry<ProjectCardProps>();

// Registers a card of the Project tab: the hook for contributions (a mod's card, later). Returns the unregister.
export function registerProjectCard(card: ProjectCard<ProjectCardProps>): () => void {
    return ProjectCards.register(card);
}

const subscribe = (listener: () => void) => ProjectCards.subscribe(listener);
const snapshot = () => ProjectCards.cards;

export function useProjectCards(): ProjectCard<ProjectCardProps>[] {
    return useSyncExternalStore(subscribe, snapshot);
}
