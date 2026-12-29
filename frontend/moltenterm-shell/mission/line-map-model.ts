// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What the line map draws (FR-MC-022, DS-MC-013), in time rather than pixels: develop and main, the branches that left
// and rejoined develop, the ones still open, every version tag as a station with the develop commit it came from,
// and the next public release ahead. The types of that model, and the few things the startup reads (the view's type,
// the window's choices); line-map-build.ts computes it from what the collector returns, and line-map-geometry.ts turns
// it into pixels.
//
// Keep this module light: the entry chunk imports it, so every function written here is in the JavaScript each tab view
// loads. What only the map's view needs goes in line-map-build.ts, which loads with the view (build/entry-guard.ts).

import type { NextStation } from "../project/next-station-model";
import type { BranchPr } from "../project/project-model";
import type { CiBranch, CiState, CiVerdictStatus } from "./ci-model";
import type { GithubRelease, Milestone, PullRequest } from "./github";
import type { BuildMarker, LocalBuild } from "./line-map-builds";
import type { MissionGit } from "./mission-model";
import type { ReleaseProposals } from "./next-release";
import type { LineCarry, LineConflict, LineFacts, LineFixState } from "./release-line-facts";
import type { ReleaseSession } from "./release-model";

const Day = 86_400_000;

// The line map full size's view type (line-map-view.tsx); here so pure code (the split's picker) can name it.
export const MoltentermLineMapView = "molten-linemap";

// The branch the local CI runs on, if a run is under way.
export function ciRunningBranch(ci: CiState): string {
    if (!ci?.running) {
        return null;
    }
    return (ci.runs ?? []).find((r) => r.id === ci.running)?.branch || null;
}

export const DefaultLineMapDays = 21;
export const DefaultFullLineMapDays = 60;
export const LineMapDayChoices = [7, 14, 21, 30, 60, 90];
export const FullLineMapDayChoices = [7, 14, 21, 30, 60, 90, 180];

export type LineMapCommit = { sha: string; at: number; date: string; subject: string };

export type LineMapBranch = {
    id: string;
    name: string;
    ticket: string;
    state: "merged" | "open";
    // When it left develop; false when nothing tells (a squash merge), and the drawing makes it short.
    fork: number;
    forkKnown: boolean;
    // When it rejoined develop; null while open.
    merge: number;
    mergeSha: string;
    // Its own commits when known (open branches), newest first; count holds the number either way.
    commits: LineMapCommit[];
    count: number;
    // The count stops at what the collector reads.
    countCapped: boolean;
    pr: BranchPr;
    prNumber: number;
    ci: CiVerdictStatus;
    url: string;
    // An agent tool's worktree branch (#1123), labelled as such.
    agentTree?: boolean;
    // The linked worktree holding it (#1133): the row names the branch, the worktree shows on hover only.
    worktree?: string;
};

export type StationKind = "rc" | "public";

export type LineMapStation = {
    name: string;
    sha: string;
    at: number;
    date: string;
    kind: StationKind;
    notes: string;
    // The develop commit pushed to main for this tag; null when develop's history does not reach it.
    source: LineMapCommit;
    latest: boolean;
    url: string;
};

// The next station of the Project header, from the same function (nextStation), so both always agree; and how many
// changes wait for it. With a release line open the station is the line's own version, which leaves from the line
// (FR-REL-010): fromLine holds its version.
export type LineMapTerminus = NextStation & { waiting: number; fromLine?: string };

// The next version is a button (FR-MC-022, #1384) when a release can be set up: something waits on the trunk and no
// release is under way. The action orange is for what clicks, so the ring is neutral otherwise. A line's release is
// started from the line's own Release menu, never from the map.
export function canSetUpRelease(terminus: LineMapTerminus, session: ReleaseSession): boolean {
    return (
        terminus != null &&
        terminus.fromLine == null &&
        terminus.state !== "nothing" &&
        (terminus.state !== "planned" || terminus.waiting > 0) &&
        terminus.tag != null &&
        session == null
    );
}

// A fix merged into the release line: a tick on its lane, with its ticket and the state of its carry to the trunk.
export type LineMapFix = {
    key: string;
    ticket: number;
    title: string;
    at: number;
    sha: string;
    state: LineFixState;
    pr: number;
    url: string;
    carry: LineCarry;
    conflict: LineConflict;
};

// A candidate tag of the line (v1.2.0-1): a station on the line's lane, not on main.
export type LineMapLineStation = { name: string; sha: string; at: number; date: string; url: string; notes: string };

// The release line drawn between main and develop (FR-REL-010): forked from develop at the freeze commit, fixes as ticks,
// its candidates as stations, the gold on the commit it was built from. A closed line is drawn rejoining develop like a
// merged branch; the collector keeps no record of its fixes, so it shows its candidates only.
export type LineMapLine = {
    name: string;
    version: string;
    // "v1.2.0"
    tag: string;
    closed: boolean;
    // When it left develop (the freeze commit's date); NaN when nothing tells.
    forkAt: number;
    cut: string;
    // Where the line points now, with its date; null when the date is unknown or the line is closed. A build made from it
    // stands on the lane even when no fix or candidate names the commit (a carry merged into the line).
    head: { sha: string; at: number; subject: string };
    // Closed: when it rejoined develop, and the merge commit.
    closedAt: number;
    mergeSha: string;
    fixes: LineMapFix[];
    stations: LineMapLineStation[];
    url: string;
};

export type LineMapModel = {
    start: number;
    now: number;
    days: number;
    trunk: string;
    // null in a single-branch project: everything happens on the trunk.
    release: string;
    head: LineMapCommit;
    // develop's own commits in the window, merge commits aside: the work that landed, oldest first.
    commits: LineMapCommit[];
    branches: LineMapBranch[];
    stations: LineMapStation[];
    // Tags older than the window, newest first: one "earlier" marker.
    earlier: LineMapStation[];
    terminus: LineMapTerminus;
    github: string;
    // When the window starts before the oldest develop commit the collector read (it reads a bounded history), the
    // date from which the map is complete; null when it is complete over the whole window.
    historyFrom: number;
    // Where the most recent local build of each flavor sits (#288).
    builds?: BuildMarker[];
    // The release line between main and develop (FR-REL-010); null with none open and none closed in the window, and the
    // map is as it was.
    line?: LineMapLine;
    // Where the trunk's name was read (MissionGit.trunkfrom, #2556).
    trunkFrom?: string;
    // The newest activity the collector read (a commit on any branch read, a tag); NaN when none.
    lastActivity?: number;
    // Nothing happened in the window: the map would be an empty line, and the panel says so instead (#2556).
    quiet?: boolean;
};

// The window that reaches the last activity of a quiet map (#2556): the smallest choice that shows it; null when none
// does, since a wider empty line would explain nothing more.
export function widerWindow(model: LineMapModel, choices: readonly number[]): number {
    if (!model?.quiet || !Number.isFinite(model.lastActivity)) {
        return null;
    }
    return choices.find((d) => d > model.days && model.now - d * Day <= model.lastActivity) ?? null;
}

export type LineMapInput = {
    git: MissionGit;
    prs?: readonly PullRequest[];
    ciBranches?: readonly CiBranch[];
    releases?: readonly GithubRelease[];
    // The release under way: a public one carries the number chosen in the Release menu.
    session?: ReleaseSession;
    // The open GitHub milestones: the terminus shows its milestone's due date as the header's chip does.
    milestones?: readonly Milestone[];
    // The version the next release carries, as the collector proposes it (FR-REL-011): the terminus words it as the header
    // does.
    nextrelease?: ReleaseProposals;
    // The delivered local builds, from their manifests.
    builds?: readonly LocalBuild[];
    // The open release line, as the collector read it (FR-REL-010).
    line?: LineFacts;
    now: number;
    days: number;
};

export function commitUrl(model: LineMapModel, sha: string): string {
    return model.github && sha ? `${model.github}/commit/${sha}` : null;
}

// The window each project's map was left at, overview and full size apart, kept in the client's meta: it lives in
// the app's database, follows restarts, and never reaches the project.
export const LineMapMetaKey = "molten:linemap";

export type LineMapPrefs = Record<string, { days?: number; fulldays?: number }>;

export function lineMapDays(prefs: unknown, dir: string, full: boolean): number {
    const entry = prefs != null && typeof prefs === "object" ? (prefs as LineMapPrefs)[dir] : null;
    const value = full ? entry?.fulldays : entry?.days;
    const choices = full ? FullLineMapDayChoices : LineMapDayChoices;
    if (typeof value === "number" && choices.includes(value)) {
        return value;
    }
    return full ? DefaultFullLineMapDays : DefaultLineMapDays;
}

export function withLineMapDays(prefs: unknown, dir: string, full: boolean, days: number): LineMapPrefs {
    const current = prefs != null && typeof prefs === "object" ? (prefs as LineMapPrefs) : {};
    return { ...current, [dir]: { ...current[dir], [full ? "fulldays" : "days"]: days } };
}
