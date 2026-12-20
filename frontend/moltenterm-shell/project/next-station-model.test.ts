// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from "vitest";
import { I18nModel } from "../i18n/i18n";
import { CiState } from "../mission/ci-model";
import { Milestone } from "../mission/github";
import { buildLineMap } from "../mission/line-map-build";
import { terminusText } from "../mission/line-map-geometry";
import { canSetUpRelease } from "../mission/line-map-model";
import { MissionGit, PipelineDef } from "../mission/mission-model";
import { ReleaseSession } from "../mission/release-model";
import {
    countsLine,
    githubBase,
    nextStation,
    runCiTarget,
    stationSchedule,
    tickerItems,
    waitingCounts,
} from "./next-station-model";

const Now = new Date("2026-10-05T12:00:00Z").getTime();

function commits(...subjects: string[]) {
    return subjects.map((subject, i) => ({ sha: `c${i}`, date: "2026-10-01T10:00:00Z", subject }));
}

// TC-MC-019's project: 3 feat, 2 fix and 1 chore on develop that main does not have, oldest first as git cherry
// lists them (the collector's "ahead"); "sincepublic" comes from git log, newest first.
const Pending = commits(
    "feat(#11): a welcome tour",
    "feat(#12): help pages",
    "feat(#13): dark editor",
    "fix(#14): tour skips a step",
    "fix(#15): links open twice",
    "chore(#16): bump dependencies"
);

function git(extra: Partial<MissionGit> = {}): MissionGit {
    return {
        trunk: "develop",
        release: "main",
        branches: [],
        tags: [],
        ahead: Pending,
        sincepublic: [...Pending].reverse(),
        tagprefix: "v",
        // A project whose settings declare its versions: before its first tag, the first number is a decision.
        versionsdeclared: true,
        ...extra,
    };
}

const Released = git({
    tags: [{ name: "v1.1.0", sha: "t1", date: "2026-09-20T10:00:00Z" }],
    lastpublic: "v1.1.0",
});

const Pipeline = { schema: 1, name: "p", ci: { jobs: [{ name: "lint", run: "true" }] } } as unknown as PipelineDef;

function session(channel: "rc" | "public", version: string, tag = `v${version}`): ReleaseSession {
    return { channel, version, tag, startedat: Now };
}

describe("a project without a version scheme (#2556)", () => {
    const NoScheme = git({ versionsdeclared: false, trunk: "development", trunkfrom: "origin/HEAD" });

    it("invents no first version without a tag or settings", () => {
        const station = nextStation(NoScheme, null);
        expect(station).toMatchObject({ tag: null, state: "nothing", noscheme: true });
        const model = buildLineMap({ git: NoScheme, now: Now, days: 21 });
        expect(model.terminus.tag).toBeNull();
        expect(terminusText(model).status).toBe("no version tagged yet");
        expect(canSetUpRelease(model.terminus, null)).toBe(false);
    });

    it("reads the scheme from a tag, a release candidate or the settings", () => {
        const tagged = git({
            versionsdeclared: false,
            tags: [{ name: "v0.3.0-1", sha: "t1", date: "2026-09-20T10:00:00Z" }],
        });
        expect(nextStation(tagged, null).noscheme).toBeUndefined();
        expect(nextStation(git(), null)).toMatchObject({ tag: "v1.0.0", state: "decision" });
    });

    it("still follows a milestone that names a version", () => {
        expect(
            nextStation(NoScheme, null, [{ number: 1, title: "2.0.0", open_issues: 3 } as Milestone], Now)
        ).toMatchObject({ tag: "v2.0.0", state: "planned" });
    });
});

describe("next station", () => {
    it("reads 'to decide' before the first public release", () => {
        expect(nextStation(git(), null)).toEqual({
            tag: "v1.0.0",
            state: "decision",
            chip: "to decide",
            note: "First public release: a choice, not a calculation.",
        });
    });

    it("shows the number chosen in the Release menu once a public release is on its way", () => {
        const s = nextStation(git(), session("public", "2.0.0"));
        expect(s).toMatchObject({ tag: "v2.0.0", state: "chosen", chip: "chosen" });
        expect(s.note).toContain("Chosen in the Release menu");
    });

    it("a release candidate on its way chooses nothing", () => {
        expect(nextStation(git(), session("rc", "1.0.0", "v1.0.0-1"))).toMatchObject({
            tag: "v1.0.0",
            state: "decision",
        });
    });

    it("derives the next version from the commits after a public release", () => {
        const s = nextStation(Released, null);
        expect(s).toMatchObject({ tag: "v1.2.0", state: "derived", chip: "minor" });
        expect(s.note).toMatch(/^Derived from the commits: 3 new feature/);
        expect(nextStation(Released, session("public", "1.2.0"))).toMatchObject({
            tag: "v1.2.0",
            state: "derived",
            chip: "minor",
        });
    });

    it("has no version when nothing a user sees changed", () => {
        const g = git({ ...Released, sincepublic: commits("chore: bump", "docs: readme") });
        const s = nextStation(g, null);
        expect(s.tag).toBeNull();
        expect(s.state).toBe("nothing");
        expect(s.note).toMatch(/^Nothing a user would see since v1\.1\.0/);
    });

    it("words the plan's reason in the interface language (#745)", () => {
        I18nModel.getInstance().setLanguageSetting("fr");
        try {
            expect(nextStation(git(), null).note).toBe("Première version publique\u00a0: un choix, pas un calcul.");
            expect(nextStation(Released, null).note).toBe("Déduit des commits\u00a0: 3 nouvelles fonctionnalités.");
            const fixOnly = nextStation(git({ ...Released, sincepublic: commits("fix: a") }), null);
            expect(fixOnly.note).toBe("Déduit des commits\u00a0: 1 correction, aucune nouvelle fonctionnalité.");
            const breaking = nextStation(git({ ...Released, sincepublic: commits("feat!: a") }), null);
            expect(breaking.note).toBe("Déduit des commits\u00a0: 1 changement incompatible.");
            const nothing = nextStation(git({ ...Released, sincepublic: commits("chore: bump") }), null);
            expect(nothing.note).toMatch(/^Rien qu'un utilisateur verrait depuis v1\.1\.0 /);
        } finally {
            I18nModel.getInstance().setLanguageSetting("en");
        }
        expect(nextStation(git({ ...Released, sincepublic: commits("fix: a", "fix: b") }), null).note).toBe(
            "Derived from the commits: 2 fixes, no new feature."
        );
    });

    it("follows the project's tag prefix", () => {
        expect(nextStation(git({ tagprefix: "release-" }), null).tag).toBe("release-1.0.0");
    });

    it("names the same version in the same state as the line map's terminus, in every state", () => {
        const since = (...subjects: string[]) => git({ ...Released, sincepublic: commits(...subjects) });
        const cases: [string, MissionGit, ReleaseSession, string][] = [
            ["to decide", git(), null, "to decide"],
            ["a release candidate on its way", git(), session("rc", "1.0.0", "v1.0.0-1"), "to decide"],
            ["major", since("feat(#1)!: drop the old format"), null, "major"],
            ["minor", Released, null, "minor"],
            ["patch", since("fix(#2): a crash"), null, "patch"],
            ["the derived number on its way", Released, session("public", "1.2.0"), "minor"],
            ["the first number chosen", git(), session("public", "1.0.0"), "chosen"],
            ["another number chosen", Released, session("public", "2.0.0"), "chosen"],
            ["nothing", since("chore: x"), null, null],
        ];
        for (const [name, g, s, chip] of cases) {
            const station = nextStation(g, s);
            const model = buildLineMap({ git: g, session: s, now: Now, days: 21 });
            const { status } = terminusText(model);
            expect({ name, chip: station.chip }).toEqual({ name, chip });
            expect({ name, tag: model.terminus.tag, state: model.terminus.state }).toEqual({
                name,
                tag: station.tag,
                state: station.state,
            });
            expect({ name, status: chip ? status.startsWith(chip) : status === "nothing to release yet" }).toEqual({
                name,
                status: true,
            });
        }
    });

    it("waits for the history", () => {
        expect(nextStation(null, null)).toBeNull();
    });
});

describe("waiting on develop", () => {
    it("counts features, fixes and other from the commit format", () => {
        const counts = waitingCounts(git());
        expect(counts).toEqual({
            title: "Waiting on develop",
            total: 6,
            features: 3,
            fixes: 2,
            other: 1,
            scope: "changes, not yet on main",
        });
        expect(countsLine(counts)).toBe("3 features · 2 fixes · 1 other");
    });

    it("on a single-branch project, counts what came since the last public release", () => {
        const counts = waitingCounts(
            git({ release: "main", trunk: "main", ahead: [], lastpublic: "v1.1.0", sincepublic: commits("fix: a") })
        );
        expect(counts).toMatchObject({ title: "Waiting on main", total: 1, fixes: 1, scope: "change since v1.1.0" });
        expect(countsLine(counts)).toBe("0 features · 1 fix · 0 others");
    });

    it("before the first public release, counts the trunk's commits the collector reads (#745)", () => {
        const counts = waitingCounts(
            git({
                release: "main",
                trunk: "main",
                ahead: [],
                lastpublic: "",
                sincepublic: commits("feat: b", "feat: a", "docs: c"),
            })
        );
        expect(counts).toMatchObject({
            total: 3,
            features: 2,
            fixes: 0,
            other: 1,
            scope: "changes, no public release yet",
        });
        expect(countsLine(counts)).toBe("2 features · 0 fixes · 1 other");
    });

    it("uses the French plural rule: 0 and 1 are singular (#745)", () => {
        I18nModel.getInstance().setLanguageSetting("fr");
        try {
            const none = waitingCounts(git({ release: "main", trunk: "main", ahead: [], sincepublic: [] }));
            expect(none.scope).toBe("changement, pas encore de version publique");
            expect(countsLine(none)).toBe("0 fonctionnalité · 0 correction · 0 autre");
            expect(countsLine(waitingCounts(git()))).toBe("3 fonctionnalités · 2 corrections · 1 autre");
        } finally {
            I18nModel.getInstance().setLanguageSetting("en");
        }
    });

    it("reads nothing waiting as zero", () => {
        expect(waitingCounts(git({ ahead: [] }))).toMatchObject({ total: 0, features: 0, fixes: 0, other: 0 });
        expect(countsLine(null)).toBe("");
    });
});

describe("ticker", () => {
    it("lists the pending changes, newest first, ticket and subject", () => {
        const items = tickerItems(git());
        expect(items).toHaveLength(6);
        expect(items[0]).toEqual({ key: "c5", ticket: "16", text: "bump dependencies", url: null });
        expect(items.map((i) => i.ticket)).toEqual(["16", "15", "14", "13", "12", "11"]);
        const single = tickerItems(git({ release: "develop", ahead: [], lastpublic: "v0.9.0" }));
        expect(single.map((i) => i.ticket)).toEqual(["16", "15", "14", "13", "12", "11"]);
    });

    it("links a ticket to its GitHub issue when the remote is on GitHub", () => {
        const items = tickerItems(git({ remoteurl: "https://github.com/acme/app.git" }));
        expect(items[0].url).toBe("https://github.com/acme/app/issues/16");
        expect(tickerItems(git({ remoteurl: "https://gitlab.com/acme/app" }))[0].url).toBeNull();
    });

    it("keeps a subject without ticket or type as it is", () => {
        const items = tickerItems(git({ ahead: commits("fix: no ticket", "Merge branch 'x'") }));
        expect(items.map((i) => [i.ticket, i.text])).toEqual([
            [null, "Merge branch 'x'"],
            [null, "no ticket"],
        ]);
    });

    it("is empty when nothing waits, and capped", () => {
        expect(tickerItems(git({ ahead: [] }))).toEqual([]);
        expect(tickerItems(null)).toEqual([]);
        expect(tickerItems(git(), 2)).toHaveLength(2);
    });
});

describe("githubBase", () => {
    it("keeps a GitHub web address only", () => {
        expect(githubBase("https://github.com/acme/app.git")).toBe("https://github.com/acme/app");
        expect(githubBase("https://github.com/acme/app/")).toBe("https://github.com/acme/app");
        expect(githubBase("https://gitlab.com/acme/app")).toBe("");
        expect(githubBase(null)).toBe("");
    });
});

describe("run CI on develop", () => {
    const run = (id: string, branch: string) => ({
        id,
        dir: "/p",
        sha: "s",
        tree: "t",
        branch,
        startedat: Now,
        status: "running" as const,
        jobs: [],
    });

    it("targets the trunk, not the checked-out branch", () => {
        const ci: CiState = { runs: [], branches: [], current: "feature/42-x" };
        expect(runCiTarget(git({ current: "feature/42-x" }), Pipeline, ci)).toEqual({
            branch: "develop",
            running: false,
            disabled: null,
        });
    });

    it("reads as running while the CI runs on the trunk", () => {
        const ci: CiState = { runs: [run("r1", "develop")], running: "r1", branches: [] };
        expect(runCiTarget(git(), Pipeline, ci)).toMatchObject({ running: true, disabled: null });
    });

    it("cannot start while a run is on its way elsewhere, nor without CI jobs", () => {
        const ci: CiState = { runs: [run("r1", "feature/3")], running: "r1", branches: [] };
        expect(runCiTarget(git(), Pipeline, ci)).toMatchObject({
            running: false,
            disabled: "A CI run is already on its way on feature/3.",
        });
        expect(runCiTarget(git(), null, null).disabled).toBe("The pipeline declares no CI job.");
        expect(runCiTarget(null, Pipeline, null).disabled).toBe("The project's trunk is not known yet.");
    });
});

describe("the next station's schedule", () => {
    const station = { tag: "v1.0.0", state: "decision" as const, chip: "to decide", note: "" };
    const m = (number: number, title: string, extra: Partial<Milestone> = {}): Milestone => ({
        number,
        title,
        open_issues: 0,
        closed_issues: 0,
        html_url: `https://github.com/o/r/milestone/${number}`,
        ...extra,
    });
    const Oct12 = new Date("2026-10-12T12:00:00Z").getTime();

    it("shows the due date and the milestone due first after it", () => {
        const milestones = [
            m(14, "Later", { due_on: "2026-10-15T07:00:00Z", created_at: "2026-09-01T00:00:00Z" }),
            m(13, "1.1.0", { due_on: "2026-10-20T07:00:00Z", created_at: "2026-10-04T00:00:00Z" }),
            m(15, "1.2.0", { due_on: "2026-11-02T07:00:00Z", created_at: "2026-10-03T00:00:00Z" }),
            m(12, "1.0.0", { due_on: "2026-10-13T07:00:00Z", created_at: "2026-09-20T00:00:00Z" }),
        ];
        expect(stationSchedule(station, milestones, "v", Oct12)).toEqual({
            due: "due 13 Oct",
            overdue: false,
            chip: "due tomorrow",
            urgent: false,
            title: "Due 13 Oct (milestone 1.0.0)",
            then: {
                label: "then v1.1.0 · 20 Oct",
                url: "https://github.com/o/r/milestone/13",
                title: "Open the milestone 1.1.0 on GitHub",
            },
        });
        expect(stationSchedule(station, milestones, "v", new Date("2026-10-14T09:00:00Z").getTime()).overdue).toBe(
            true
        );
    });

    it("without due dates, takes the next milestone created after the station's, never a bucket", () => {
        const milestones = [
            m(12, "1.0.0", { created_at: "2026-09-20T00:00:00Z" }),
            m(14, "Later", { created_at: "2026-09-25T00:00:00Z" }),
            m(16, "v1.2.0", { created_at: "2026-10-06T00:00:00Z" }),
            m(13, "1.1.0", { created_at: "2026-10-04T00:00:00Z" }),
            m(11, "0.9.0", { created_at: "2026-09-01T00:00:00Z" }),
        ];
        expect(stationSchedule(station, milestones, "v", Oct12)).toEqual({
            due: null,
            overdue: false,
            chip: null,
            urgent: false,
            title: null,
            then: {
                label: "then v1.1.0",
                url: "https://github.com/o/r/milestone/13",
                title: "Open the milestone 1.1.0 on GitHub",
            },
        });
    });

    it("shows nothing without a following milestone or a due date", () => {
        const alone = [m(12, "1.0.0", { created_at: "2026-09-20T00:00:00Z" }), m(14, "Later")];
        expect(stationSchedule(station, alone, "v", Oct12)).toBeNull();
        expect(stationSchedule(station, [], "v", Oct12)).toBeNull();
        expect(stationSchedule({ tag: null, state: "nothing", chip: null, note: "" }, [], "v", Oct12)).toBeNull();
    });

    it("reads the due date from today in UTC days", () => {
        const dueOn = (due_on: string) => [m(12, "1.0.0", { due_on })];
        const chip = (due_on: string, now: string) => {
            const s = stationSchedule(station, dueOn(due_on), "v", new Date(now).getTime());
            return [s.chip, s.urgent];
        };
        expect(chip("2026-10-13T07:00:00Z", "2026-10-13T00:10:00Z")).toEqual(["due today", true]);
        expect(chip("2026-10-13T07:00:00Z", "2026-10-13T23:50:00Z")).toEqual(["due today", true]);
        expect(chip("2026-10-13T07:00:00Z", "2026-10-12T23:59:00Z")).toEqual(["due tomorrow", false]);
        expect(chip("2026-10-16T07:00:00Z", "2026-10-13T23:00:00Z")).toEqual(["due in 3 days", false]);
        expect(chip("2026-10-19T07:00:00Z", "2026-10-13T09:00:00Z")).toEqual(["due in 6 days", false]);
        expect(chip("2026-10-20T07:00:00Z", "2026-10-13T09:00:00Z")).toEqual(["due 20 Oct", false]);
        expect(chip("2026-10-12T07:00:00Z", "2026-10-13T00:01:00Z")).toEqual(["overdue by 1 day", true]);
        expect(chip("2026-10-11T07:00:00Z", "2026-10-13T09:00:00Z")).toEqual(["overdue by 2 days", true]);
        // A due date a few hours later in the day is the same day, whatever time GitHub stored.
        expect(chip("2026-10-13T00:00:00Z", "2026-10-13T22:00:00Z")).toEqual(["due today", true]);
    });
});

describe("the next station with its milestone's due date", () => {
    const m = (title: string, due_on?: string): Milestone => ({
        number: title.length,
        title,
        open_issues: 0,
        closed_issues: 0,
        html_url: `https://github.com/o/r/milestone/${title}`,
        due_on,
    });
    const Oct13 = new Date("2026-10-13T09:00:00Z").getTime();

    it("shows the schedule in the chip and keeps 'to decide' in the note", () => {
        expect(nextStation(git(), null, [m("1.0.0", "2026-10-13T07:00:00Z")], Oct13)).toEqual({
            tag: "v1.0.0",
            state: "decision",
            chip: "due today",
            urgent: true,
            chiptitle: "Due 13 Oct (milestone 1.0.0)",
            note: "First public release: the number is a choice, pick it in the Release menu.",
        });
        expect(nextStation(git(), null, [m("1.0.0", "2026-10-16T07:00:00Z")], Oct13)).toMatchObject({
            chip: "due in 3 days",
            urgent: false,
        });
        expect(nextStation(git(), null, [m("1.0.0", "2026-10-11T07:00:00Z")], Oct13)).toMatchObject({
            chip: "overdue by 2 days",
            urgent: true,
        });
    });

    it("keeps the bump level in the note of a derived station", () => {
        const s = nextStation(Released, null, [m("1.2.0", "2026-10-20T07:00:00Z")], Oct13);
        expect(s).toMatchObject({ tag: "v1.2.0", state: "derived", chip: "due 20 Oct", urgent: false });
        expect(s.note).toMatch(/^A minor release, derived from the commits: 3 new feature/);
        const chosen = nextStation(Released, session("public", "2.0.0"), [m("v2", "2026-10-13T07:00:00Z")], Oct13);
        expect(chosen).toMatchObject({ tag: "v2.0.0", state: "chosen", chip: "due today", urgent: true });
        expect(chosen.note).toContain("Chosen in the Release menu");
    });

    it("is unchanged without a due date on the station's own milestone", () => {
        const plain = nextStation(git(), null);
        expect(nextStation(git(), null, [], Oct13)).toEqual(plain);
        expect(nextStation(git(), null, [m("1.0.0")], Oct13)).toEqual(plain);
        expect(nextStation(git(), null, [m("1.1.0", "2026-10-20T07:00:00Z")], Oct13)).toEqual(plain);
        expect(nextStation(git({ ...Released, sincepublic: commits("chore: x") }), null, [m("1.0.0")], Oct13)).toEqual(
            nextStation(git({ ...Released, sincepublic: commits("chore: x") }), null)
        );
    });

    it("reads the same chip as the line map's terminus", () => {
        const milestones = [m("1.0.0", "2026-10-11T07:00:00Z")];
        const station = nextStation(git(), null, milestones, Oct13);
        const model = buildLineMap({ git: git(), milestones, now: Oct13, days: 21 });
        expect(model.terminus).toMatchObject({ chip: station.chip, note: station.note, urgent: true });
        expect(terminusText(model).status).toBe("overdue by 2 days");
        const derived = [m("1.2.0", "2026-10-16T07:00:00Z")];
        const map = buildLineMap({ git: Released, milestones: derived, now: Oct13, days: 21 });
        expect(terminusText(map).status).toBe("due in 3 days · 6 changes waiting");
        expect(nextStation(Released, null, derived, Oct13).chip).toBe("due in 3 days");
    });
});

describe("the planned station: the open milestone when nothing is released (FR-MC-021, #1751)", () => {
    const Oct13 = new Date("2026-10-13T09:00:00Z").getTime();
    const ChoresOnly = git({ ...Released, sincepublic: commits("chore: bump dependencies", "docs: readme") });
    const planned = (title: string, extra: Partial<Milestone> = {}): Milestone => ({
        number: title.length,
        title,
        open_issues: 27,
        closed_issues: 3,
        html_url: `https://github.com/o/r/milestone/${title}`,
        ...extra,
    });
    const Note = "Planned — v1.1.1, 27 open in its milestone, nothing on develop yet";

    it("is the milestone's version, with its due date in the chip", () => {
        expect(nextStation(ChoresOnly, null, [planned("v1.1.1", { due_on: "2026-10-16T07:00:00Z" })], Oct13)).toEqual({
            tag: "v1.1.1",
            state: "planned",
            chip: "due in 3 days",
            urgent: false,
            chiptitle: "Due 16 Oct (milestone v1.1.1)",
            note: Note,
        });
    });

    it("reads 'to decide' without a due date", () => {
        expect(nextStation(ChoresOnly, null, [planned("v1.1.1")], Oct13)).toEqual({
            tag: "v1.1.1",
            state: "planned",
            chip: "to decide",
            note: Note,
        });
    });

    it("has nothing yet when no open milestone names a version above the last tag", () => {
        for (const milestones of [[], [planned("Later")], [planned("v1.1.0"), planned("1.0.0")]]) {
            expect(nextStation(ChoresOnly, null, milestones, Oct13)).toMatchObject({
                tag: null,
                state: "nothing",
                chip: null,
            });
        }
    });

    it("takes the lowest version above the last tag, whatever the due dates (#2976)", () => {
        const dated = [
            planned("1.1.1"),
            planned("1.2.0", { due_on: "2026-10-20T07:00:00Z" }),
            planned("1.3.0", { due_on: "2026-10-18T07:00:00Z" }),
        ];
        const station = nextStation(ChoresOnly, null, dated, Oct13);
        expect(station).toMatchObject({ tag: "v1.1.1", chip: "to decide" });
        expect(station.warning).toBeUndefined();
        expect(stationSchedule(station, dated, "v", Oct13).then.label).toBe("then v1.2.0 · 20 Oct");
        const undated = [planned("1.2.0"), planned("v1.1.2"), planned("1.10.0")];
        expect(nextStation(ChoresOnly, null, undated, Oct13)).toMatchObject({ tag: "v1.1.2", chip: "to decide" });
    });

    it("warns when a higher version is due before the planned one, and keeps the station (#2976)", () => {
        const crossed = [
            planned("1.2.0", { due_on: "2026-10-20T07:00:00Z" }),
            planned("1.1.1", { due_on: "2026-10-23T07:00:00Z" }),
        ];
        expect(nextStation(ChoresOnly, null, crossed, Oct13)).toMatchObject({
            tag: "v1.1.1",
            state: "planned",
            chip: "due 23 Oct",
            warning: "The milestone dates contradict the versions: v1.2.0 is due before v1.1.1.",
        });
    });

    it("goes to the milestone of the next version up even when the commits justify a bigger one (#2976)", () => {
        const s = nextStation(Released, null, [planned("v1.1.1")], Oct13);
        expect(s).toMatchObject({
            tag: "v1.1.1",
            state: "derived",
            chip: "patch",
            milestonefirst: true,
            derivedtag: "v1.2.0",
            bigger: true,
        });
    });

    it("words the note in French, with the open count's plural (#745)", () => {
        I18nModel.getInstance().setLanguageSetting("fr");
        try {
            expect(nextStation(ChoresOnly, null, [planned("v1.1.1")], Oct13).note).toBe(
                "Prévue — v1.1.1, 27 ouverts dans son jalon, rien encore sur develop"
            );
            expect(nextStation(ChoresOnly, null, [planned("1.1.1", { open_issues: 1 })], Oct13).note).toBe(
                "Prévue — v1.1.1, 1 ouvert dans son jalon, rien encore sur develop"
            );
        } finally {
            I18nModel.getInstance().setLanguageSetting("en");
        }
    });

    it("reads the same planned station on the line map's terminus, which offers no release set-up", () => {
        const milestones = [planned("v1.1.1", { due_on: "2026-10-16T07:00:00Z" })];
        const station = nextStation(ChoresOnly, null, milestones, Oct13);
        const model = buildLineMap({ git: ChoresOnly, milestones, now: Oct13, days: 21 });
        expect(model.terminus).toMatchObject({
            tag: station.tag,
            state: "planned",
            chip: station.chip,
            note: station.note,
        });
        expect(canSetUpRelease(model.terminus, null)).toBe(false);
    });
});

// #1808: SaaSFoundryAI as the gold read it on 2026-11-03: only chore and test commits since v1.1.0, two dated open
// milestones. The model names v1.1.1 from these milestones; the panel read "nothing" because a GitHub outage had
// emptied the snapshot's milestones (kept since by KeepLastGithub in pkg/molten/mission/github.go).
describe("the planned station on SaaSFoundryAI's data (#1808)", () => {
    const Nov3 = new Date("2026-11-03T13:00:00Z").getTime();
    const chores = commits(
        "chore(#1108): clear CLI dependency advisories and drop unused simple-git",
        "test(#1108): keep the host PATH out of the capture probe assertion",
        "chore(#1108): keep the test lanes' .tmp output out of format:check"
    );
    const SaasFoundry = git({
        release: "master",
        ahead: chores,
        sincepublic: [...chores].reverse(),
        lastpublic: "v1.1.0",
        remoteurl: "https://github.com/DiamondForgeFr/SaasFoundryAI",
        tags: [
            { name: "v1.1.0", sha: "18b3409", date: "2026-11-01T21:22:12+01:00" },
            { name: "v1.0.1", sha: "a615e6a", date: "2026-10-09T19:40:28+02:00" },
            { name: "v1.0.0", sha: "bea9d4d", date: "2026-09-28T14:27:35+02:00" },
            { name: "v1.0.0-beta", sha: "eec27f5", date: "2025-06-25T11:42:15+02:00" },
            { name: "v0.3.0-beta", sha: "d1", date: "2025-05-01T10:00:00+02:00" },
        ],
    });
    const Milestones: Milestone[] = [
        {
            number: 10,
            title: "v1.1.1",
            due_on: "2026-11-13T00:00:00Z",
            open_issues: 23,
            closed_issues: 0,
            html_url: "https://github.com/DiamondForgeFr/SaasFoundryAI/milestone/10",
        },
        {
            number: 9,
            title: "v1.2.0",
            due_on: "2026-11-27T00:00:00Z",
            open_issues: 29,
            closed_issues: 0,
            html_url: "https://github.com/DiamondForgeFr/SaasFoundryAI/milestone/9",
        },
    ];

    it("is v1.1.1 with its due date, in the header and on the line map", () => {
        const station = nextStation(SaasFoundry, null, Milestones, Nov3);
        expect(station).toMatchObject({
            tag: "v1.1.1",
            state: "planned",
            chip: "due 13 Nov",
            chiptitle: "Due 13 Nov (milestone v1.1.1)",
            note: "Planned — v1.1.1, 23 open in its milestone, nothing on develop yet",
        });
        const map = buildLineMap({ git: SaasFoundry, milestones: Milestones, now: Nov3, days: 21 });
        expect(map.terminus).toMatchObject({ tag: "v1.1.1", state: "planned", chip: "due 13 Nov" });
        expect(stationSchedule(station, Milestones, "v", Nov3).then?.label).toContain("v1.2.0");
    });

    it("has nothing yet only while the snapshot holds no milestone", () => {
        expect(nextStation(SaasFoundry, null, undefined, Nov3)).toMatchObject({ tag: null, state: "nothing" });
    });
});

// #2069: SaaSFoundryAI as the developer saw it: two features since v1.1.0, milestones v1.1.1 (Nov 20) and v1.2.0
// (Dec 4). The derived minor matched v1.2.0, and the header put the earlier v1.1.1 second.
describe("the milestone of the next version up wins over the derived version (FR-MC-021, #2069, #2976)", () => {
    const Nov7 = new Date("2026-11-07T10:00:00Z").getTime();
    const features = commits("feat(#1201): agents list", "feat(#1202): skill doctor", "chore(#1203): deps");
    const Project = git({
        release: "master",
        ahead: features,
        sincepublic: [...features].reverse(),
        lastpublic: "v1.1.0",
        tags: [{ name: "v1.1.0", sha: "18b3409", date: "2026-11-01T21:22:12+01:00" }],
    });
    const ms = (number: number, title: string, due_on?: string): Milestone => ({
        number,
        title,
        due_on,
        open_issues: 5,
        closed_issues: 0,
        html_url: `https://github.com/o/r/milestone/${number}`,
    });
    const Both = [ms(9, "v1.2.0", "2026-12-04T00:00:00Z"), ms(10, "v1.1.1", "2026-11-20T00:00:00Z")];

    it("is the lower version, then the higher one", () => {
        const station = nextStation(Project, null, Both, Nov7);
        expect(station).toMatchObject({
            tag: "v1.1.1",
            state: "derived",
            chip: "due 20 Nov",
            chiptitle: "Due 20 Nov (milestone v1.1.1)",
        });
        expect(stationSchedule(station, Both, "v", Nov7).then.label).toBe("then v1.2.0 · 4 Dec");
        const map = buildLineMap({ git: Project, milestones: Both, now: Nov7, days: 21 });
        expect(map.terminus).toMatchObject({ tag: "v1.1.1", note: station.note });
    });

    it("advises in one line when the commits call for a bigger bump than that milestone (#2268)", () => {
        const station = nextStation(Project, null, Both, Nov7);
        expect(station.note).toBe(
            "2 new features on develop: the changes call for a minor version (v1.2.0). The release planned as v1.1.1 can still go out under that number."
        );
        expect(station).toMatchObject({ milestonefirst: true, derivedtag: "v1.2.0", bigger: true });
        I18nModel.getInstance().setLanguageSetting("fr");
        try {
            expect(nextStation(Project, null, Both, Nov7).note).toBe(
                "2 nouvelles fonctionnalités sur develop : les changements demandent une version mineure (v1.2.0). La release prévue en v1.1.1 peut quand même sortir sous ce numéro."
            );
        } finally {
            I18nModel.getInstance().setLanguageSetting("en");
        }
    });

    it("names the next version up, written as a version, when the commits fit in it", () => {
        const higher = [ms(9, "1.3.0", "2026-11-14T00:00:00Z")];
        const station = nextStation(Project, null, higher, Nov7);
        expect(station).toMatchObject({
            tag: "v1.3.0",
            chip: "due 14 Nov",
            note: "v1.3.0 is the next version up; the changes on develop fit in it.",
            derivedtag: "v1.2.0",
            bigger: false,
        });
        expect(station.warning).toBeUndefined();
        I18nModel.getInstance().setLanguageSetting("fr");
        try {
            expect(nextStation(Project, null, higher, Nov7).note).toBe(
                "v1.3.0 est la prochaine version ; les changements sur develop y entrent."
            );
        } finally {
            I18nModel.getInstance().setLanguageSetting("en");
        }
    });

    it("keeps the derived version when it is the next milestone, before the first release and once chosen", () => {
        expect(nextStation(Project, null)).toMatchObject({ tag: "v1.2.0", state: "derived", chip: "minor" });
        const undated = [ms(10, "v1.3.0"), ms(9, "v1.2.0")];
        expect(nextStation(Project, null, undated, Nov7)).toMatchObject({ tag: "v1.2.0", chip: "minor" });
        expect(nextStation(Project, null, [], Nov7)).toMatchObject({ tag: "v1.2.0", chip: "minor" });
        expect(nextStation(git(), null, Both, Nov7)).toMatchObject({ tag: "v1.0.0", state: "decision" });
        expect(nextStation(Project, session("public", "1.2.0"), Both, Nov7)).toMatchObject({ tag: "v1.2.0" });
    });
});

// #2971: SaaSFoundryAI on develop as the developer saw it: fixes only since v1.5.0, milestone v1.6.0 open and due
// 2026-12-31 (35 open), v1.7.0 undated and empty, a "next" bucket. The station is v1.6.0, as `molten release plan`
// proposes (pkg/molten/release/plan_test.go, TestPlanProposesTheOpenDatedMilestoneOverAPatch), never v1.5.1.
describe("the open dated milestone wins over a patch from the commits (#2971)", () => {
    const Dec19 = new Date("2026-12-19T10:00:00Z").getTime();
    const fixes = commits("fix(#2960): a crash", "fix(#2961): a typo");
    const Project = git({
        release: "master",
        ahead: fixes,
        sincepublic: [...fixes].reverse(),
        lastpublic: "v1.5.0",
        tags: [{ name: "v1.5.0", sha: "t15", date: "2026-12-10T10:00:00Z" }],
    });
    const Board: Milestone[] = [
        {
            number: 14,
            title: "next",
            open_issues: 3,
            closed_issues: 0,
            html_url: "https://github.com/o/r/milestone/14",
        },
        {
            number: 13,
            title: "v1.7.0",
            open_issues: 0,
            closed_issues: 0,
            html_url: "https://github.com/o/r/milestone/13",
        },
        {
            number: 12,
            title: "v1.6.0",
            due_on: "2026-12-31T08:00:00Z",
            open_issues: 35,
            closed_issues: 4,
            html_url: "https://github.com/o/r/milestone/12",
        },
    ];

    it("is v1.6.0 with its due date, and keeps v1.5.1 beside it", () => {
        const station = nextStation(Project, null, Board, Dec19);
        expect(station).toMatchObject({
            tag: "v1.6.0",
            state: "derived",
            chip: "due 31 Dec",
            milestonefirst: true,
            derivedtag: "v1.5.1",
            bigger: false,
        });
        const map = buildLineMap({ git: Project, milestones: Board, now: Dec19, days: 21 });
        expect(map.terminus).toMatchObject({ tag: "v1.6.0", note: station.note });
    });

    it("is v1.6.0 too when the commits justify no release", () => {
        const choresOnly = git({ ...Project, ahead: commits("chore: bump"), sincepublic: commits("chore: bump") });
        expect(nextStation(choresOnly, null, Board, Dec19)).toMatchObject({ tag: "v1.6.0", state: "planned" });
    });
});

// #2976: the developer's decision of 2026-12-16. Versions go up: the station is the open milestone naming the smallest
// version above the last public tag; a due date only dates it, and warns when it contradicts the versions.
describe("the next station is ordered by version, dates only warn (#2976)", () => {
    const Dec16 = new Date("2026-12-16T10:00:00Z").getTime();
    const ms = (number: number, title: string, due_on?: string): Milestone => ({
        number,
        title,
        due_on,
        open_issues: 4,
        closed_issues: 0,
        html_url: `https://github.com/o/r/milestone/${number}`,
    });
    // 1.2.0 due in 10 days, 1.3.0 due in 4 days, after v1.1.0 (Released: three features, a minor bump to 1.2.0).
    const Crossed = [ms(21, "1.3.0", "2026-12-20T00:00:00Z"), ms(20, "1.2.0", "2026-12-26T00:00:00Z")];
    // Every version an English or French line writes carries the tag prefix.
    const BareVersion = /(?<![v\d.])\d+\.\d+\.\d+/;

    it("AC-1: is v1.2.0, then v1.3.0, with a warning that 1.3.0 is due first", () => {
        const station = nextStation(Released, null, Crossed, Dec16);
        expect(station).toMatchObject({
            tag: "v1.2.0",
            state: "derived",
            chip: "due 26 Dec",
            warning: "The milestone dates contradict the versions: v1.3.0 is due before v1.2.0.",
        });
        expect(stationSchedule(station, Crossed, "v", Dec16).then).toEqual({
            label: "then v1.3.0 · 20 Dec",
            url: "https://github.com/o/r/milestone/21",
            title: "Open the milestone 1.3.0 on GitHub",
        });
        const map = buildLineMap({ git: Released, milestones: Crossed, now: Dec16, days: 21 });
        expect(map.terminus).toMatchObject({ tag: "v1.2.0", warning: station.warning });
    });

    it("AC-1: also when the commits justify no release", () => {
        const choresOnly = git({ ...Released, sincepublic: commits("chore: bump", "docs: readme") });
        const station = nextStation(choresOnly, null, Crossed, Dec16);
        expect(station).toMatchObject({ tag: "v1.2.0", state: "planned", chip: "due 26 Dec" });
        expect(station.warning).toContain("v1.3.0 is due before v1.2.0");
        expect(stationSchedule(station, Crossed, "v", Dec16).then.label).toBe("then v1.3.0 · 20 Dec");
    });

    it("AC-2: writes every version as the tag and never 'milestone 1.2.0', in English and French", () => {
        const choresOnly = git({ ...Released, sincepublic: commits("chore: bump") });
        const lines = () => {
            const derived = nextStation(Released, null, Crossed, Dec16);
            const fits = nextStation(Released, null, [ms(21, "1.3.0", "2026-12-20T00:00:00Z")], Dec16);
            const planned = nextStation(choresOnly, null, Crossed, Dec16);
            return [
                derived.note,
                derived.warning,
                fits.note,
                planned.note,
                planned.warning,
                stationSchedule(derived, Crossed, "v", Dec16).then.label,
            ];
        };
        for (const lang of ["en", "fr"]) {
            I18nModel.getInstance().setLanguageSetting(lang);
            try {
                for (const line of lines()) {
                    expect({ lang, line, bare: BareVersion.test(line) }).toEqual({ lang, line, bare: false });
                    expect({ lang, line, jalon: /\b(jalon|milestone) v?\d/i.test(line) }).toEqual({
                        lang,
                        line,
                        jalon: false,
                    });
                }
                if (lang === "fr") {
                    expect(nextStation(Released, null, Crossed, Dec16).warning).toBe(
                        "Les dates des jalons contredisent les versions : v1.3.0 est prévue avant v1.2.0."
                    );
                }
            } finally {
                I18nModel.getInstance().setLanguageSetting("en");
            }
        }
    });

    it("AC-3: ignores a bucket like 'Later' due first, for the station and its 'then'", () => {
        const withLater = [ms(30, "Later", "2026-12-17T00:00:00Z"), ...Crossed, ms(31, "Backlog", "2026-12-18T00:00:00Z")];
        const station = nextStation(Released, null, withLater, Dec16);
        expect(station).toMatchObject({ tag: "v1.2.0", chip: "due 26 Dec" });
        expect(stationSchedule(station, withLater, "v", Dec16).then.label).toBe("then v1.3.0 · 20 Dec");
        const onlyLater = [ms(30, "Later", "2026-12-17T00:00:00Z"), ms(20, "1.2.0", "2026-12-26T00:00:00Z")];
        const alone = nextStation(Released, null, onlyLater, Dec16);
        expect(alone.warning).toBeUndefined();
        expect(stationSchedule(alone, onlyLater, "v", Dec16).then).toBeNull();
        const choresOnly = git({ ...Released, sincepublic: commits("chore: bump") });
        expect(nextStation(choresOnly, null, withLater, Dec16)).toMatchObject({ tag: "v1.2.0", state: "planned" });
    });

    it("AC-4: falls back to the derived version when no milestone names a version above the last tag", () => {
        const none = [ms(30, "Later", "2026-12-17T00:00:00Z"), ms(10, "1.1.0", "2026-12-18T00:00:00Z"), ms(9, "v1.0.0")];
        const station = nextStation(Released, null, none, Dec16);
        expect(station).toMatchObject({ tag: "v1.2.0", state: "derived", chip: "minor" });
        expect(station.milestonefirst).toBeUndefined();
        expect(station.warning).toBeUndefined();
        expect(stationSchedule(station, none, "v", Dec16)).toBeNull();
        expect(nextStation(Released, null, [], Dec16)).toEqual(nextStation(Released, null));
    });
});
