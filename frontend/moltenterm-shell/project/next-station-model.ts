// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What the Project overview's header band shows (FR-MC-021, DS-MC-012, DS-MC-013): the next station, what waits on
// the trunk, the ticker of those changes and the trunk the Run CI button runs on. Computed from what the core already
// hands every card (no new git or GitHub call), and kept apart from the component so it can be tested without the app.

import { t, tCount } from "../i18n/i18n";
import { CiState } from "../mission/ci-model";
import { Milestone, milestoneKey } from "../mission/github";
import { MissionGit, PipelineDef, RawCommit, toTreeData } from "../mission/mission-model";
import {
    commitsNoteText,
    levelWord,
    proposalSourceText,
    ProposedMilestone,
    ReleaseProposal,
    ReleaseProposals,
} from "../mission/next-release";
import { ReleaseSession } from "../mission/release-model";
import { planReasonText, readableSubject, treeRules } from "../mission/versions";
import {
    compareVersions,
    DefaultTagPrefix,
    lastPublic,
    lastRc,
    parseBase,
    PlanResult,
    Version,
} from "../releases/versions";
import { when } from "../time-format";
import { commitKind, pendingCommits } from "./overview-cards-model";

const TickerMax = 40;

export type NextStationState = "decision" | "derived" | "chosen" | "planned" | "nothing";

export type NextStation = {
    // "v1.2.0"; null when nothing justifies a release.
    tag: string;
    state: NextStationState;
    // The chip next to the version: the schedule of the station's milestone when it has a due date ("due today",
    // "overdue by 2 days"), else "to decide", the bump level, "chosen"; null when there is no version.
    chip: string;
    // One line of explanation under the version.
    note: string;
    // The chip shows a due date that is today or past: it asks for attention.
    urgent?: boolean;
    // "Due 13 Oct (milestone 1.0.0)" when the chip shows the schedule.
    chiptitle?: string;
    // The bump level and the commits' reason of a derived station, so a dated one can word its note again.
    level?: string;
    reason?: string;
    // The milestones' due dates contradict their versions: a higher version is due before the station's (#2976). The
    // station stays the next version up; this only warns.
    warning?: string;
    // What the commits alone would suggest when the number is a milestone's or the line's, said as a note: never a second
    // proposal and never a confirmation (FR-REL-011).
    commitsnote?: string;
    // The number is the open RC's: the note says so, and a due date never words it again as derived from the commits.
    fromrc?: boolean;
    // The project has no version scheme yet: no tag, no settings (#2556).
    noscheme?: boolean;
};

export type WaitingCounts = {
    // "Waiting on develop"
    title: string;
    total: number;
    features: number;
    fixes: number;
    other: number;
    // "changes, not yet on main", "changes since v1.1.0"
    scope: string;
};

export type TickerItem = { key: string; ticket: string; text: string; url: string };

export type RunCiTarget = {
    branch: string;
    // The CI runs on the trunk right now.
    running: boolean;
    // Why the button cannot start a run; null when it can.
    disabled: string;
};

// The next station of the header, which the line map's terminus also reads (buildLineMap in
// ../mission/line-map-build.ts), so the header and the map name the same next version in the same state. The version is
// the collector's proposal (FR-REL-011: one rule, in Go, the one `molten release plan` reads); this words it and decides
// nothing. Null while the snapshot holds no proposal. Given the milestones, a dated station shows its schedule in the chip
// and keeps what the chip said in its note.
export function nextStation(
    git: MissionGit,
    session: ReleaseSession,
    proposals: ReleaseProposals,
    milestones?: readonly Milestone[],
    now: number = Date.now()
): NextStation {
    const station = plainStation(git, session, proposals);
    if (station == null || milestones == null) {
        return station;
    }
    const schedule = stationSchedule(station, milestones, git.tagprefix, now, proposals?.following?.[0]);
    const scheduled = scheduledStation(station, schedule);
    const warning = datesWarning(scheduled, milestones, git.tagprefix);
    return warning ? { ...scheduled, warning } : scheduled;
}

// The due dates only date the station (#2976): when a higher version's milestone is due before the station's, the
// station says so instead of moving to it. The one due first among them is named.
function datesWarning(station: NextStation, milestones: readonly Milestone[], tagprefix: string): string {
    const prefix = tagprefix || DefaultTagPrefix;
    const version = station?.tag ? station.tag.slice(prefix.length) : "";
    const current = stationMilestone(milestones, version);
    const floor = parseBase(version);
    if (!current?.due_on || floor == null) {
        return null;
    }
    const due = utcDay(current.due_on);
    const before = namedMilestones(milestones, floor)
        .filter(({ m }) => m.due_on && utcDay(m.due_on) < due)
        .sort((a, b) => utcDay(a.m.due_on).localeCompare(utcDay(b.m.due_on)) || compareVersions(a.version, b.version));
    if (before.length === 0) {
        return null;
    }
    return t("project.station.datesOutOfOrder", {
        later: prefix + milestoneKey(before[0].m.title),
        tag: station.tag,
    });
}

function scheduledStation(station: NextStation, schedule: StationSchedule): NextStation {
    if (!schedule?.chip) {
        return station;
    }
    let note = station.note;
    if (station.state === "decision") {
        note = t("project.station.decisionNote");
    } else if (station.state === "derived" && station.chip && !station.fromrc) {
        note = station.reason
            ? t("project.station.levelDerivedReason", { level: station.chip, reason: station.reason })
            : t("project.station.levelDerived", { level: station.chip });
    }
    return { ...station, chip: schedule.chip, urgent: schedule.urgent, chiptitle: schedule.title, note };
}

function plainStation(git: MissionGit, session: ReleaseSession, proposals: ReleaseProposals): NextStation {
    if (git == null || proposals?.public == null) {
        return null;
    }
    const tree = toTreeData(git);
    const rules = treeRules(tree);
    const prefix = rules.tagprefix || DefaultTagPrefix;
    const proposal = proposals.public;
    // Picking the number happens in the Release menu: a public release on its way carries the chosen one.
    if (session?.channel === "public" && session.tag) {
        const decided = proposal.how === "decision" || proposal.base !== session.version;
        return {
            tag: session.tag,
            state: decided ? "chosen" : "derived",
            chip: decided ? t("project.station.chosen") : levelLabel(proposal.level),
            note: decided
                ? t("project.station.chosenNote", { tag: session.tag })
                : t("project.station.onItsWay", { tag: session.tag }),
        };
    }
    if (proposal.how === "refused" || !proposal.tag) {
        return {
            tag: null,
            state: "nothing",
            chip: null,
            note: proposal.lastpublic
                ? t("mc.versionReason.nothingVisible", { tag: proposal.lastpublic })
                : t("project.station.nothing"),
        };
    }
    if (proposal.how === "milestone") {
        return milestoneStation(proposals, prefix);
    }
    if (proposal.how === "line") {
        return lineStation(proposal, prefix);
    }
    const commits = (git.sincepublic ?? []).map((c) => ({ subject: c.subject }));
    const commitsReason = proposal.how === "derived" || proposal.how === "decision";
    const reason = commitsReason ? planReasonText(proposal as PlanResult, rules, commits) : "";
    if (proposal.how === "decision") {
        const names = tree.tags.map((tag) => tag.name);
        if (!lastPublic(rules, names) && !lastRc(rules, names) && !git.versionsdeclared) {
            // No tag and no settings: the project has no version scheme, and no first number is made up (#2556).
            return { tag: null, state: "nothing", chip: null, note: t("project.station.noScheme"), noscheme: true };
        }
        return {
            tag: proposal.tag,
            state: "decision",
            chip: t("project.station.toDecide"),
            note: reason || t("project.station.choice"),
        };
    }
    const note = commitsNoteText(proposal, prefix);
    return {
        tag: proposal.tag,
        state: "derived",
        chip: levelLabel(proposal.level),
        note: reason ? t("project.station.derivedReason", { reason }) : t("project.station.derived"),
        level: proposal.level,
        reason,
        ...(note ? { commitsnote: note } : {}),
    };
}

function levelLabel(level: string): string {
    return level ? levelWord(level) : null;
}

// The next open milestone is the number (FR-REL-011, #2971, #2976): the lowest version above the last release when it is
// dated or finished, else the lowest finished one, else the lowest version, and the commits are a note beside it. The
// collector chose it with the rule of `molten release plan` (release.NextMilestone); the station words it.
function milestoneStation(proposals: ReleaseProposals, prefix: string): NextStation {
    const proposal = proposals.public;
    const note = commitsNoteText(proposal, prefix);
    return {
        tag: proposal.tag,
        state: "planned",
        chip: levelLabel(proposal.level),
        note: t("project.station.planned", {
            tag: proposal.tag,
            open: tCount("project.station.open", proposals.milestone?.open_issues ?? 0),
        }),
        level: proposal.level,
        ...(note ? { commitsnote: note } : {}),
    };
}

// Under an open RC the number is the RC's: the public release it leads to (FR-REL-011). Its note says where the number comes
// from, never "derived from the commits", which the commits' own note beside it would contradict. The map's terminus keeps
// the derived state, which counts the changes that wait for the release.
function lineStation(proposal: ReleaseProposal, prefix: string): NextStation {
    const note = commitsNoteText(proposal, prefix);
    return {
        tag: proposal.tag,
        state: "derived",
        chip: levelLabel(proposal.level),
        note: proposalSourceText(proposal),
        level: proposal.level,
        fromrc: true,
        ...(note ? { commitsnote: note } : {}),
    };
}

function namedMilestones(milestones: readonly Milestone[], floor: Version): { m: Milestone; version: Version }[] {
    return (milestones ?? [])
        .filter((m) => m != null)
        .map((m) => ({ m, version: parseBase(milestoneKey(m.title)) }))
        .filter(({ version }) => version != null && (floor == null || compareVersions(version, floor) > 0));
}

export type StationSchedule = {
    // "due 13 Oct"; null when the station's milestone has no due date.
    due: string;
    overdue: boolean;
    // The due date from today, for the chip: "overdue by 2 days", "due today", "due tomorrow", "due in 3 days", then
    // "due Oct 20" from a week on; null without a due date.
    chip: string;
    // Overdue or due today.
    urgent: boolean;
    // "Due Oct 13 (milestone 1.0.0)"; null without a due date.
    title: string;
    // The milestone after the station's; null when none is planned.
    then: { label: string; url: string; title: string };
};

// GitHub stores a due date as a day: read it in UTC so that no time zone moves it to the day before.
function shortDate(iso: string): string {
    return when(iso, "day", { timeZone: "UTC" });
}

function utcDay(iso: string): string {
    return iso ? new Date(iso).toISOString().slice(0, 10) : "";
}

const DayMs = 24 * 60 * 60 * 1000;
// From this many days on, the chip gives the date rather than a count.
const RelativeDaysMax = 6;

// Whole days from today to the due day, both read in UTC as GitHub stores the day.
function daysUntil(iso: string, now: number): number {
    const due = Date.parse(utcDay(iso) + "T00:00:00Z");
    const today = Date.parse(new Date(now).toISOString().slice(0, 10) + "T00:00:00Z");
    return Math.round((due - today) / DayMs);
}

function relativeDue(days: number, date: string): string {
    const plural = (n: number) => tCount("project.schedule.days", n);
    if (days < 0) {
        return t("project.schedule.overdue", { days: plural(-days) });
    }
    if (days === 0) {
        return t("project.schedule.today");
    }
    if (days === 1) {
        return t("project.schedule.tomorrow");
    }
    return days <= RelativeDaysMax
        ? t("project.schedule.dueIn", { days: plural(days) })
        : t("project.schedule.due", { date });
}

// The milestone of the station's version: its title names it ("1.2.0", "v1.2.0") or its line ("v1" for 1.x.y). No
// fallback here, unlike the Next release card: a date shown beside a version must be that version's.
export function stationMilestone(milestones: readonly Milestone[], version: string): Milestone {
    if (!version) {
        return null;
    }
    const list = (milestones ?? []).filter((m) => m != null);
    return (
        list.find((m) => milestoneKey(m.title) === version) ??
        list.find((m) => {
            const key = milestoneKey(m.title);
            return /^\d+(\.\d+)?$/.test(key) && version.startsWith(key + ".");
        }) ??
        null
    );
}

// The schedule of a station: its milestone's due date, and the milestone that follows it. The collector names the
// following one with the rule of the proposal (Proposals.Following), so the window never ranks milestones itself.
export function stationSchedule(
    station: NextStation,
    milestones: readonly Milestone[],
    prefix: string,
    now: number = Date.now(),
    next?: ProposedMilestone
): StationSchedule {
    const version = station?.tag ? station.tag.slice((prefix || DefaultTagPrefix).length) : "";
    const current = stationMilestone(milestones, version);
    if (current == null && !station?.tag) {
        return null;
    }
    const due = current?.due_on ? shortDate(current.due_on) : "";
    const days = due ? daysUntil(current.due_on, now) : null;
    const rtn: StationSchedule = {
        due: due ? t("project.schedule.due", { date: due }) : null,
        overdue: due !== "" && days < 0,
        chip: due ? relativeDue(days, due) : null,
        urgent: due !== "" && days <= 0,
        title: due ? t("project.schedule.title", { date: due, milestone: current.title }) : null,
        then: null,
    };
    if (next != null) {
        const tag = (prefix || DefaultTagPrefix) + milestoneKey(next.title);
        const date = next.due_on ? shortDate(next.due_on) : "";
        rtn.then = {
            label: date ? t("project.schedule.thenDated", { tag, date }) : t("project.schedule.then", { tag }),
            url: next.html_url,
            title: t("project.schedule.openMilestone", { milestone: next.title }),
        };
    }
    return rtn.due == null && rtn.then == null ? null : rtn;
}

function isSingleBranch(git: Pick<MissionGit, "trunk" | "release">): boolean {
    return !git.release || git.release === git.trunk;
}

export function waitingCounts(git: MissionGit): WaitingCounts {
    if (git == null) {
        return null;
    }
    const commits = pendingCommits(git);
    const counts = { feat: 0, fix: 0, other: 0 };
    for (const c of commits) {
        counts[commitKind(c.subject)]++;
    }
    const trunk = git.trunk || t("project.theTrunk");
    const n = commits.length;
    let scope = tCount("project.waiting.notYetOn", n, { release: git.release });
    if (isSingleBranch(git)) {
        scope = git.lastpublic
            ? tCount("project.waiting.since", n, { tag: git.lastpublic })
            : tCount("project.waiting.noPublic", n);
    }
    return {
        title: t("project.waiting.title", { trunk }),
        total: commits.length,
        features: counts.feat,
        fixes: counts.fix,
        other: counts.other,
        scope,
    };
}

export function countsLine(counts: WaitingCounts): string {
    if (counts == null) {
        return "";
    }
    return [
        tCount("project.counts.features", counts.features),
        tCount("project.counts.fixes", counts.fixes),
        tCount("project.counts.others", counts.other),
    ].join(" · ");
}

export function githubBase(remote: string): string {
    const url = (remote ?? "").replace(/\.git$/, "").replace(/\/+$/, "");
    return /^https:\/\/github\.com\/[^/]+\/[^/]+$/.test(url) ? url : "";
}

// The pending changes as the ticker reads them, newest first: the ticket and the subject without its type.
export function tickerItems(git: MissionGit, max = TickerMax): TickerItem[] {
    if (git == null) {
        return [];
    }
    const github = githubBase(git.remoteurl);
    // The collector lists the trunk's lead oldest first (git cherry) and what came since a public tag newest first.
    const pending = isSingleBranch(git) ? pendingCommits(git) : [...pendingCommits(git)].reverse();
    return pending.slice(0, max).map((c: RawCommit) => {
        const { ticket, text } = readableSubject(c.subject);
        return {
            key: c.sha,
            ticket,
            text: text || c.subject,
            url: github && ticket ? `${github}/issues/${ticket}` : null,
        };
    });
}

// The header promises "Run CI on develop": the trunk, whatever branch the checkout is on (CI/CD's CI local keeps its
// own run-on-a-branch button).
export function runCiTarget(git: MissionGit, pipeline: PipelineDef, ci: CiState): RunCiTarget {
    const branch = git?.trunk || "";
    const running = ci?.running ? (ci.runs ?? []).find((r) => r.id === ci.running) : null;
    const onTrunk = running != null && running.branch === branch;
    let disabled: string = null;
    if (!branch) {
        disabled = t("project.runCi.noTrunk");
    } else if ((pipeline?.ci?.jobs ?? []).length === 0) {
        disabled = t("project.runCi.noJob");
    } else if (ci?.running && !onTrunk) {
        disabled = running?.branch ? t("project.runCi.busyOn", { branch: running.branch }) : t("project.runCi.busy");
    }
    return { branch, running: onTrunk, disabled };
}
