// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What the status bar shows: the focused pane's project, branch, CI verdict and pull request on the left
// (FR-SHELL-010), the build of Moltenterm that runs as one badge on the right (FR-SHELL-008). Kept apart from the
// components so the rules can be tested without the app.

import { BuildChannel, makeBuildIdentity } from "./build/build-identity";
import type { MoltentermBuildInfo } from "./build/build-info";
import { t } from "./i18n/i18n";
import {
    checkAbsolutePath,
    checkPathInside,
    effectiveWorkspaceFolder,
    pathBaseName,
    readWorkspaceProject,
} from "./workspace-project";

export type StatusBarChannel = BuildChannel;

// The dev channel's text colour, shared by the status bar badge and the widget bar's dev icon.
export const MoltentermDevChannelText = "text-secondary";

export type StatusBarView = {
    channel: StatusBarChannel;
    channelLabel: string;
    // The single build badge: the channel of a local build ("Gold"), the version of a release (#187).
    badge: string;
    version: string;
    tooltip: string;
};

export function makeStatusBarView(
    build: MoltentermBuildInfo,
    opts: { isDev: boolean; runtimeChannel?: string; version: string }
): StatusBarView {
    const identity = makeBuildIdentity(build, opts);
    const tooltipLines = [
        t("status.build.identity", {
            version: identity.version || t("status.build.unknownVersion"),
            wave: identity.waveBase,
        }),
        identity.buildLine,
    ];
    if (build?.builtAt) {
        tooltipLines.push(t("status.build.builtAt", { date: build.builtAt }));
    }
    if (identity.commitLine) {
        tooltipLines.push(identity.commitLine);
    }
    return {
        channel: identity.channel,
        channelLabel: identity.channelLabel,
        badge: identity.badge,
        version: identity.version,
        tooltip: tooltipLines.filter((s) => s).join("\n"),
    };
}

// must match PaneState in pkg/molten/mission/pane.go
export type PaneState = {
    dir: string;
    root?: string;
    project?: string;
    name?: string;
    logo?: string;
    branch?: string;
    sha?: string;
    detached?: boolean;
    upstream?: string;
    ahead?: number;
    behind?: number;
    dirty?: boolean;
    ci?: string;
    pr?: { number: number; title: string; url: string; draft?: boolean };
    giterror?: string;
    at?: number;
    // FR-SHELL-016: the tree is a linked worktree; the worktree the terminal is linked to, when it asked.
    worktree?: boolean;
    linked?: { path: string; branch?: string; sha?: string; dirty?: boolean; missing?: boolean; inside?: boolean };
    // #961: the branch a detached HEAD stands for; the open PRs are known; root is the only repository below dir.
    detachedbranch?: string;
    prknown?: boolean;
    below?: boolean;
};

export type PaneBlockMeta = { view?: string; connection?: string; "cmd:cwd"?: string; "molten:worktree"?: string };

function trimFolder(path: string): string {
    const trimmed = path.replace(/[/\\]+$/, "");
    return trimmed === "" ? path.slice(0, 1) : trimmed;
}

// The folder a block works in: a local terminal's current folder, kept by shell integration in cmd:cwd (the most
// recent cd). A web page, sysinfo, a remote terminal or a terminal that has not reported yet has none.
export function blockFolder(meta: PaneBlockMeta): string {
    if (meta?.view !== "term") {
        return "";
    }
    const connection = meta.connection ?? "";
    if (connection !== "" && connection !== "local") {
        return "";
    }
    const cwd = meta["cmd:cwd"] ?? "";
    return checkAbsolutePath(cwd) ? trimFolder(cwd) : "";
}

export type StatusBarFolder = { folder: string; fromPane: boolean };

// The folder the left side describes: the focused pane's, else the workspace's (FR-SHELL-009), else its project.
export function statusBarFolder(meta: PaneBlockMeta, ws: Workspace): StatusBarFolder {
    const pane = blockFolder(meta);
    if (pane !== "") {
        return { folder: pane, fromPane: true };
    }
    const project = readWorkspaceProject(ws);
    const folder = effectiveWorkspaceFolder(ws) || project.dir;
    // A project's folder holds its context; the branch, PR and CI the bar shows are its repository's.
    return { folder: folder === project.dir ? project.repo : folder, fromPane: false };
}

export type CiVerdictView = { status: string; label: string; iconClass: string };

// No run on this code ("missing") says nothing worth the room: the segment shows once a run exists (FR-SHELL-055).
// Dictionary keys.
const CiVerdictLabels: Record<string, string> = {
    success: "status.ci.passed",
    failure: "status.ci.failed",
    running: "status.ci.running",
};

// The same marks as the CI/CD panel (ci-local-panel.tsx); a running CI shows the falling dominoes instead (#739).
const CiVerdictIcons: Record<string, string> = {
    success: "fa-circle-check text-success",
    failure: "fa-circle-xmark text-error",
};

export function ciVerdictView(status: string): CiVerdictView {
    return status && CiVerdictLabels[status]
        ? { status, label: t(CiVerdictLabels[status]), iconClass: CiVerdictIcons[status] }
        : null;
}

export type PaneView = {
    folder: string;
    // The workspace's linked project: shown with the workspace's own icon.
    linked: boolean;
    projectName: string;
    projectLogo: string;
    projectTitle: string;
    branch: string;
    branchTitle: string;
    // The commit the tree is at, which the local CI verdict is about.
    sha: string;
    ahead: number;
    // The commits of its upstream the branch does not have, and that upstream, "" when it follows none.
    behind: number;
    upstream: string;
    // HEAD is on a commit, not on a branch; the branch it stands for (#961), "" when none.
    detached: boolean;
    detachedBranch: string;
    dirty: boolean;
    ci: CiVerdictView;
    pr: PaneState["pr"];
};

export function shortSha(sha: string): string {
    return (sha ?? "").slice(0, 7);
}

// A detached HEAD names the branch it stands for (#961), else its commit: never a bare "detached".
function paneBranchLabel(state: PaneState): string {
    if (state?.branch) {
        return state.branch;
    }
    if (!state?.detached) {
        return "";
    }
    const at = state.detachedbranch || shortSha(state.sha);
    return at ? t("status.branch.detachedLabel", { at }) : "";
}

// state is the answer for folder, or null while it is asked (or for a folder of another tree).
export function makePaneView(folder: string, state: PaneState, ws: Workspace): PaneView {
    const linkedDir = readWorkspaceProject(ws).repo;
    const project = state?.project || state?.root || folder;
    const linked =
        linkedDir !== "" && (state?.project ? state.project === linkedDir : checkPathInside(folder, linkedDir));
    const projectName = state?.name || (linked ? pathBaseName(linkedDir) : pathBaseName(project));
    const branch = paneBranchLabel(state);
    const branchLines: string[] = [];
    if (branch !== "") {
        branchLines.push(
            state.detached
                ? t("status.branch.detachedAt", { sha: shortSha(state.sha) })
                : t("status.branch.at", { branch, sha: shortSha(state.sha) })
        );
        if (state.detached && !state.detachedbranch) {
            branchLines.push(t("status.branch.onNoBranch"));
        }
        if (state.prknown && !state.pr && (!state.detached || state.detachedbranch)) {
            branchLines.push(t("status.branch.noPr"));
        }
        if (state.upstream) {
            branchLines.push(
                t("status.branch.aheadBehind", {
                    ahead: state.ahead ?? 0,
                    behind: state.behind ?? 0,
                    upstream: state.upstream,
                })
            );
        } else if ((state.ahead ?? 0) > 0) {
            branchLines.push(
                t(state.ahead === 1 ? "status.branch.noRemote.one" : "status.branch.noRemote.other", {
                    count: state.ahead,
                })
            );
        }
        if (state.dirty) {
            branchLines.push(t("status.branch.uncommitted"));
        }
        branchLines.push(t("status.branch.openProjectTab"));
    }
    const ci = ciVerdictView(state?.ci);
    return {
        folder,
        linked,
        projectName,
        projectLogo: state?.logo ?? "",
        projectTitle: [
            projectName,
            state?.below && state.root ? t("status.project.below", { name: pathBaseName(state.root) }) : "",
            folder,
        ]
            .filter((s) => s)
            .join("\n"),
        branch,
        branchTitle: branchLines.join("\n"),
        sha: state?.sha ?? "",
        ahead: branch !== "" ? (state.ahead ?? 0) : 0,
        behind: branch !== "" ? (state.behind ?? 0) : 0,
        upstream: branch !== "" ? (state.upstream ?? "") : "",
        detached: branch !== "" && !!state.detached,
        detachedBranch: state?.detachedbranch ?? "",
        dirty: branch !== "" && !!state.dirty,
        ci,
        pr: state?.pr ?? null,
    };
}

// The answer to keep while a new one is asked: one for the same tree still describes the pane (a cd in the tree).
export function keepPaneState(previous: PaneState, folder: string): PaneState {
    if (previous == null || folder === "") {
        return null;
    }
    if (previous.dir === folder || (previous.root && checkPathInside(folder, previous.root))) {
        return previous;
    }
    return null;
}
