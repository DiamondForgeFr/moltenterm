// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What the Project overview's four cards show (FR-MC-024, DS-MC-012), computed from what the core already hands every
// card: no new git or GitHub call. Kept apart from the components so the rules can be tested without the app.

import { AgentStateInfo } from "../agent-state-model";
import { CompanionView } from "../companion/companion-model";
import { AgentRow, agentsView } from "../companion/companion-recap-model";
import { getLocale, t, tCount } from "../i18n/i18n";
import { branchCi, CiState, CiStatusLabels } from "../mission/ci-model";
import { GithubRelease, Milestone, milestoneKey, releaseNotesText } from "../mission/github";
import {
    GithubState,
    MissionGit,
    PipelineDef,
    RawCommit,
    RawTag,
    RunRecord,
    RunStateLabels,
} from "../mission/mission-model";
import type { ReleaseRun } from "../mission/release-run";
import { ReleaseState } from "../mission/versions";

const TypeRegex = /^([a-z]+)(\([^)]*\))?!?:/;
const NotesExcerptChars = 220;

// The overview section of the pipeline's steps; must match PipelineSections in pkg/molten/pipeline.go.
export const OverviewSection = "timeline";

// The Project steps card has something to list (#2188): without a step in the overview section it gives its place to the
// other cards.
export function hasOverviewSteps(pipeline: PipelineDef): boolean {
    return (pipeline?.steps ?? []).some((s) => s.section === OverviewSection);
}

export type CardTone = "running" | "success" | "failure" | "neutral";

export type ReleaseBar = { key: "feat" | "fix" | "other"; label: string; count: number; share: number };

export type MilestoneView = {
    title: string;
    url: string;
    percent: number;
    open: number;
    closed: number;
};

export type NextReleaseView = {
    // What the bars count: "on develop, not yet on main", or "since v1.1.0" on a single-branch project.
    scope: string;
    total: number;
    bars: ReleaseBar[];
    milestone: MilestoneView;
    // Why no milestone shows, when none does.
    milestoneNote: string;
};

export type ReleaseView = { tag: string; date: string; excerpt: string };

export type ReleasesView = {
    rc: ReleaseView;
    public: ReleaseView;
    // "v1.0.0 will be the first.", when there is no public release yet.
    firstPublic: string;
};

export type NowLine = { label: string; text: string; tone: CardTone; title?: string };

export function commitKind(subject: string): "feat" | "fix" | "other" {
    const type = TypeRegex.exec(subject ?? "")?.[1] ?? "";
    return type === "feat" || type === "fix" ? type : "other";
}

export function releaseBars(commits: readonly RawCommit[]): { total: number; bars: ReleaseBar[] } {
    const counts = { feat: 0, fix: 0, other: 0 };
    for (const c of commits ?? []) {
        counts[commitKind(c.subject)]++;
    }
    const total = counts.feat + counts.fix + counts.other;
    const bar = (key: ReleaseBar["key"], label: string): ReleaseBar => ({
        key,
        label,
        count: counts[key],
        share: total === 0 ? 0 : counts[key] / total,
    });
    return {
        total,
        bars: [
            bar("feat", t("project.overview.bars.features")),
            bar("fix", t("project.overview.bars.fixes")),
            bar("other", t("project.overview.bars.others")),
        ],
    };
}

// The milestone of the next version: its title names the version ("1.2.0", "v1.2.0") or its line ("v1" for 1.x.y);
// else the open milestone due first, else the first GitHub lists.
export function pickMilestone(milestones: readonly Milestone[], version: string): Milestone {
    const list = (milestones ?? []).filter((m) => m != null);
    if (list.length === 0) {
        return null;
    }
    if (version) {
        const exact = list.find((m) => milestoneKey(m.title) === version);
        if (exact) {
            return exact;
        }
        const line = list.find((m) => {
            const key = milestoneKey(m.title);
            return /^\d+(\.\d+)?$/.test(key) && version.startsWith(key + ".");
        });
        if (line) {
            return line;
        }
    }
    const dated = list.filter((m) => m.due_on).sort((a, b) => a.due_on.localeCompare(b.due_on));
    return dated[0] ?? list[0];
}

export function milestoneView(m: Milestone): MilestoneView {
    if (m == null) {
        return null;
    }
    const open = m.open_issues ?? 0;
    const closed = m.closed_issues ?? 0;
    return {
        title: m.title,
        url: m.html_url,
        percent: open + closed === 0 ? 0 : Math.round((closed / (open + closed)) * 100),
        open,
        closed,
    };
}

function milestoneNote(githubState: GithubState): string {
    if (githubState == null) {
        return t("project.overview.milestone.notRead");
    }
    if (githubState !== "ok") {
        return t("project.overview.milestone.needsGithub");
    }
    return t("project.overview.milestone.none");
}

// What waits for the next public release: on the trunk and not yet on the release branch, or, on a single-branch
// project, what came since the last public tag. The header band (FR-MC-021) counts the same set.
export function pendingCommits(git: Pick<MissionGit, "trunk" | "release" | "ahead" | "sincepublic">): RawCommit[] {
    const singleBranch = !git.release || git.release === git.trunk;
    return (singleBranch ? git.sincepublic : git.ahead) ?? [];
}

// The next version itself lives in the header band (DS-MC-012: one home); the card shows what it is made of.
export function nextReleaseView(
    state: ReleaseState,
    git: Pick<MissionGit, "trunk" | "release" | "ahead" | "sincepublic" | "lastpublic">,
    milestones: readonly Milestone[],
    githubState: GithubState
): NextReleaseView {
    if (state == null || git == null) {
        return null;
    }
    const { next } = state;
    const singleBranch = !git.release || git.release === git.trunk;
    const { total, bars } = releaseBars(pendingCommits(git));
    const scope = singleBranch
        ? git.lastpublic
            ? t("project.overview.scope.since", { tag: git.lastpublic })
            : t("project.overview.scope.on", { branch: git.trunk || t("project.theTrunk") })
        : t("project.overview.scope.notYetOn", { trunk: git.trunk, release: git.release });
    const m = milestoneView(pickMilestone(milestones, next.version));
    return {
        scope,
        total,
        bars,
        milestone: m,
        milestoneNote: m ? null : milestoneNote(githubState),
    };
}

// The start of a release's notes as one reads them: no headings, no tables, the first lines up to a few sentences.
export function notesExcerpt(notes: string, max = NotesExcerptChars): string {
    const text = releaseNotesText(notes)
        .replace(/\n{2,}/g, "\n")
        .trim();
    if (text.length <= max) {
        return text;
    }
    const cut = text.slice(0, max);
    const space = cut.lastIndexOf(" ");
    return (space > max * 0.6 ? cut.slice(0, space) : cut).replace(/[\s,.;:]+$/, "") + "…";
}

function releaseOf(tag: RawTag): ReleaseView {
    if (tag == null) {
        return null;
    }
    return { tag: tag.name, date: tag.date, excerpt: notesExcerpt(tag.notes ?? tag.notesInternal ?? "") };
}

// Both come from the repository's tags (the collector reads them with git), so a project without GitHub shows them too.
export function releasesView(state: ReleaseState, tagPrefix = "v"): ReleasesView {
    if (state == null) {
        return null;
    }
    const rc = releaseOf(state.lastRc);
    const pub = releaseOf(state.lastPublic);
    return {
        rc,
        public: pub,
        firstPublic:
            pub == null && state.next.version
                ? t("project.overview.firstPublic", { tag: `${tagPrefix}${state.next.version}` })
                : "",
    };
}

export function agoText(at: number, now = Date.now()): string {
    if (!at) {
        return "";
    }
    const minutes = Math.round((now - at) / 60_000);
    if (minutes < 1) {
        return t("project.justNow");
    }
    const rtf = new Intl.RelativeTimeFormat(getLocale(), { numeric: "auto" });
    if (minutes < 60) {
        return rtf.format(-minutes, "minute");
    }
    const hours = Math.round(minutes / 60);
    if (hours < 48) {
        return rtf.format(-hours, "hour");
    }
    return rtf.format(-Math.round(hours / 24), "day");
}

export function formatWhen(iso: string): string {
    return new Date(iso).toLocaleString(getLocale() === "en" ? "en-GB" : getLocale(), {
        dateStyle: "medium",
        timeStyle: "short",
    });
}

export function clockElapsed(ms: number): string {
    const seconds = Math.max(0, Math.floor(ms / 1000));
    const h = Math.floor(seconds / 3600);
    const m = Math.floor((seconds % 3600) / 60);
    const s = seconds % 60;
    const mmss = `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
    return h > 0 ? `${h}:${mmss}` : mmss;
}

function ciTone(status: string): CardTone {
    if (status === "running" || status === "queued") {
        return "running";
    }
    if (status === "success") {
        return "success";
    }
    if (status === "failure" || status === "interrupted") {
        return "failure";
    }
    return "neutral";
}

// The local CI on the trunk: while it runs it is a row of the "In progress" band with its jobs (#2613), so the line
// says "running, see above"; else the result of the last run of the trunk's head and when, else the verdict the CI
// keeps for the head's code, else "not run".
export function trunkCiLine(ci: CiState, trunk: string, now = Date.now()): NowLine {
    if (!trunk) {
        return null;
    }
    const label = t("project.now.ciOn", { branch: trunk });
    const status = branchCi(ci, trunk);
    const { running, last } = status;
    if (status.source === "running") {
        const done = running.jobs.filter((j) => j.status === "success").length;
        return {
            label,
            text: t("project.now.runningAbove"),
            tone: "running",
            title: t("project.now.jobsDone", { done, total: running.jobs.length }),
        };
    }
    // The status bar reads the CI's verdict on the checked-out code: a run of an older trunk commit says nothing about
    // the trunk as it is now, so the line follows the trunk's head (#234). CI/CD's branch marks read the same rule.
    const lastText = last
        ? [CiStatusLabels[last.status] ?? last.status, agoText(last.finishedat || last.startedat, now)]
              .filter((s) => s)
              .join(" · ")
        : "";
    if (status.source === "run") {
        return { label, text: lastText, tone: ciTone(last.status) };
    }
    if (status.source === "verdict") {
        return {
            label,
            text:
                status.status === "success"
                    ? t("project.now.passed")
                    : status.status === "failure"
                      ? t("project.now.failed")
                      : t("project.now.runningShort"),
            tone: ciTone(status.status),
        };
    }
    if (last) {
        return {
            label,
            text: t("project.now.notRunLatest"),
            tone: "neutral",
            title: t("project.now.lastRun", { sha: (last.sha ?? "").slice(0, 7), text: lastText }),
        };
    }
    return { label, text: t("project.now.notRun"), tone: "neutral" };
}

function runTone(state: string): CardTone {
    if (state === "running") {
        return "running";
    }
    if (state === "success") {
        return "success";
    }
    if (state === "failure" || state === "lost") {
        return "failure";
    }
    return "neutral";
}

export function lastBuildLine(build: RunRecord, now = Date.now()): NowLine {
    if (build == null) {
        return { label: t("project.now.noBuild"), text: "", tone: "neutral" };
    }
    const label = build.title || build.stepid;
    const state = RunStateLabels[build.state] ?? build.state;
    const text =
        build.state === "running"
            ? `${state} · ${clockElapsed(now - build.startedat)}`
            : [state, agoText(build.finishedat || build.startedat, now)].filter((s) => s).join(" · ");
    return {
        label,
        text,
        tone: runTone(build.state),
        title: build.commit ? t("project.now.commit", { sha: build.commit.slice(0, 7) }) : null,
    };
}

// While the build is a row of the band, its line in Now says where to look (#2188).
export function buildNowLine(build: RunRecord, inBand: boolean, now = Date.now()): NowLine {
    if (build == null || !inBand) {
        return lastBuildLine(build, now);
    }
    const running = build.state === "running";
    return {
        label: build.title || build.stepid,
        text: running ? t("project.now.runningAbove") : t("project.now.failedAbove"),
        tone: running ? "running" : "failure",
    };
}

// The release in the band, as its Now line reads it: where it is, from its phases.
export type RunningRelease = { tag: string; failed?: boolean; building?: boolean; published?: boolean };

export function runningRelease(run: Pick<ReleaseRun, "tag" | "current" | "phases">): RunningRelease {
    const phase = (id: string) => run.phases.find((p) => p.id === id);
    return {
        tag: run.tag,
        failed: run.phases.some((p) => p.status === "failed"),
        building: run.current === "build",
        published: phase("publish")?.status === "done",
    };
}

// The latest release the history holds, a candidate or a public one. A tag is not a publication (#2368): "published
// 4 min ago" only once its GitHub release exists and is not a draft, "tag pushed 4 min ago" while that is not known.
// While a release is a row of the band, its line says where it is and where to look. null when the project has never
// released. releases: the project's GitHub releases, null when they were not read.
export function releaseNowLine(
    state: ReleaseState,
    running: RunningRelease | null,
    now = Date.now(),
    releases: readonly GithubRelease[] = null
): NowLine {
    if (running != null) {
        const label = t("project.now.release", { tag: running.tag });
        if (running.failed) {
            return { label, text: t("project.now.failedAbove"), tone: "failure" };
        }
        const text = running.published
            ? t("project.now.publishedAbove")
            : running.building
              ? t("project.now.buildingAbove")
              : t("project.now.runningAbove");
        return { label, text, tone: "running" };
    }
    const tags = [state?.lastRc, state?.lastPublic].filter((tag) => tag != null);
    const latest = tags.sort((a, b) => Date.parse(b.date) - Date.parse(a.date))[0];
    if (latest == null) {
        return null;
    }
    const label = t("project.now.release", { tag: latest.name });
    const release = (releases ?? []).find((r) => r.tagName === latest.name);
    if (release != null && !release.isDraft) {
        const when = release.publishedAt || latest.date;
        const ago = agoText(Date.parse(when), now);
        return {
            label,
            text: ago ? t("project.now.published", { ago }) : t("project.now.publishedUndated"),
            tone: "success",
            title: formatWhen(when),
        };
    }
    if (release != null) {
        return { label, text: t("project.now.draftRelease"), tone: "neutral", title: formatWhen(latest.date) };
    }
    const ago = agoText(Date.parse(latest.date), now);
    return {
        label,
        text: ago ? t("project.now.tagPushed", { ago }) : t("project.now.tagPushedUndated"),
        tone: "neutral",
        title: formatWhen(latest.date),
    };
}

// The running sub-agents of one of the workspace's agents, as the companion's Agents at work lists them (#967): the
// first MaxSubagentsShown, the rest behind "+N sub-agents" until expanded.
export const MaxSubagentsShown = 3;

export type NowSubagents = { rows: AgentRow[]; hidden: number; moreLabel: string };

export function nowSubagents(
    view: CompanionView,
    agentState: AgentStateInfo,
    expanded: boolean,
    now = Date.now()
): NowSubagents {
    const all = view == null ? [] : agentsView(view, agentState, now).rows.filter((row) => !row.main);
    const rows = expanded ? all : all.slice(0, MaxSubagentsShown);
    const hidden = all.length - rows.length;
    return { rows, hidden, moreLabel: hidden > 0 ? tCount("project.agents.subagentsMore", hidden) : "" };
}
