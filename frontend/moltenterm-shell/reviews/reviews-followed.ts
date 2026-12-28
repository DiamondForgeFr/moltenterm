// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The projects MoltenTerm follows, kept read for Brokk (FR-BOSS-013, #2927). His pull request cards come from the review
// answers of the page, and a page only held the answers of the projects it asked about: the rail asks for the window's
// workspace. He is omniscient, so every project of every workspace is followed: a window on one context hears of a pull
// request of a project it never opened. It adds no poller of its own: each project gets the rail's watch (reviews-client.ts
// watchReviewsRail), which asks passively, only while the view shows (#2154), and which the sidebar shares for the
// projects of its own workspace.

import { atoms } from "@/app/store/global";
import { globalStore } from "@/app/store/jotaiStore";
import { projectRepoDir, readProjects } from "../sidebar/workspace-projects";
import { readWorkspaceProject } from "../workspace-project";
import type { WorkspaceRailSource } from "../workspace-rail-model";
import { subscribeWorkspaceSources } from "../workspace-sources";
import { watchReviewsRail } from "./reviews-client";
import { workspaceProjectDirs } from "./reviews-workspace-model";

// The repository of each project of every workspace, each once, in the workspaces' order.
export function followedProjectDirs(workspaces: readonly Workspace[]): string[] {
    const dirs: string[] = [];
    for (const workspace of workspaces) {
        const own = workspaceProjectDirs(readProjects(workspace), projectRepoDir, readWorkspaceProject(workspace).repo);
        for (const dir of own) {
            if (!dirs.includes(dir)) {
                dirs.push(dir);
            }
        }
    }
    return dirs;
}

// The followed projects among the workspaces the rail read, with the workspace on screen: the one list the watch below and
// whatever else follows the projects (#3140: the explanations written ahead) read, so they never follow two sets.
export function followedDirsOf(sources: readonly WorkspaceRailSource[]): string[] {
    const workspaces = sources.map((source) => source.workspace);
    const onScreen = atoms?.workspace != null ? globalStore.get(atoms.workspace) : null;
    if (onScreen != null) {
        workspaces.push(onScreen);
    }
    return followedProjectDirs(workspaces);
}

// Watches the pull requests of every followed project, and follows the workspaces: a project linked, moved or removed, a
// workspace made or deleted. Returns how it stops.
export function followProjectReviews(watch: (dir: string) => () => void = watchReviewsRail): () => void {
    const watching = new Map<string, () => void>();
    const follow = (sources: WorkspaceRailSource[]) => {
        const dirs = followedDirsOf(sources);
        for (const [dir, stop] of [...watching]) {
            if (!dirs.includes(dir)) {
                stop();
                watching.delete(dir);
            }
        }
        for (const dir of dirs) {
            if (!watching.has(dir)) {
                watching.set(dir, watch(dir));
            }
        }
    };
    const unsubscribe = subscribeWorkspaceSources(follow);
    return () => {
        unsubscribe();
        watching.forEach((stop) => stop());
        watching.clear();
    };
}
