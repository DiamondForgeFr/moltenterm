// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from "vitest";
import { I18nModel } from "../i18n/i18n";
import { CiState } from "../mission/ci-model";
import { Milestone } from "../mission/github";
import { buildLineMap } from "../mission/line-map-build";
import { layoutLineMap, terminusText } from "../mission/line-map-geometry";
import { canSetUpRelease } from "../mission/line-map-model";
import { MissionGit, PipelineDef } from "../mission/mission-model";
import type { ProposedMilestone, ReleaseProposal, ReleaseProposals } from "../mission/next-release";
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

// What the collector hands the window (pkg/molten/release/proposal.go, `molten release plan` reads the same): the one rule is
// Go's and has its own vectors (testdata/proposal-vectors.json). The station words these, so the cases below give each answer
// the rule can make and check what the window says of it.
function proposal(over: Partial<ReleaseProposal>): ReleaseProposal {
    return { channel: "public", how: "derived", reason: "", ...over };
}

function proposals(publicOver: Partial<ReleaseProposal>, extra: Partial<ReleaseProposals> = {}): ReleaseProposals {
    const pub = proposal(publicOver);
    return { public: pub, rc: { ...pub, channel: "rc" }, ...extra };
}

const FirstPublic = proposals({ how: "decision", base: "1.0.0", version: "1.0.0", tag: "v1.0.0", reason: "A choice." });
const Derived = proposals({
    how: "derived",
    base: "1.2.0",
    version: "1.2.0",
    tag: "v1.2.0",
    level: "minor",
    lastpublic: "v1.1.0",
});
const Nothing = proposals({ how: "refused", lastpublic: "v1.1.0", reason: "nothing" });

function open(number: number, title: string, extra: Partial<ProposedMilestone> = {}): ProposedMilestone {
    return {
        number,
        title,
        open_issues: 27,
        html_url: `https://github.com/o/r/milestone/${number}`,
        ...extra,
    };
}

// The number is a milestone's (how "milestone"), the one the collector's rule picked (release.NextMilestone).
function milestoneOf(title: string, extra: Partial<ReleaseProposal> = {}, milestone?: ProposedMilestone) {
    const version = title.replace(/^v/, "");
    return proposals(
        { how: "milestone", base: version, version, tag: `v${version}`, level: "patch", source: title, ...extra },
        { milestone: milestone ?? open(title.length, title) }
    );
}

describe("a project without a version scheme (#2556)", () => {
    const NoScheme = git({ versionsdeclared: false, trunk: "development", trunkfrom: "origin/HEAD" });

    it("invents no first version without a tag or settings", () => {
        const station = nextStation(NoScheme, null, FirstPublic);
        expect(station).toMatchObject({ tag: null, state: "nothing", noscheme: true });
        const model = buildLineMap({ git: NoScheme, nextrelease: FirstPublic, now: Now, days: 21 });
        expect(model.terminus.tag).toBeNull();
        expect(terminusText(model).status).toBe("no version tagged yet");
        expect(canSetUpRelease(model.terminus, null)).toBe(false);
    });

    it("reads the scheme from a tag, a release candidate or the settings", () => {
        const tagged = git({
            versionsdeclared: false,
            tags: [{ name: "v0.3.0-1", sha: "t1", date: "2026-09-20T10:00:00Z" }],
        });
        expect(nextStation(tagged, null, FirstPublic).noscheme).toBeUndefined();
        expect(nextStation(git(), null, FirstPublic)).toMatchObject({ tag: "v1.0.0", state: "decision" });
    });

    it("still follows a milestone that names a version", () => {
        expect(nextStation(NoScheme, null, milestoneOf("2.0.0", { level: "major" }), undefined, Now)).toMatchObject({
            tag: "v2.0.0",
            state: "planned",
        });
    });
});

describe("next station", () => {
    it("reads 'to decide' before the first public release", () => {
        expect(nextStation(git(), null, FirstPublic)).toEqual({
            tag: "v1.0.0",
            state: "decision",
            chip: "to decide",
            note: "First public release: a choice, not a calculation.",
        });
    });

    it("shows the number chosen in the Release menu once a public release is on its way", () => {
        const s = nextStation(git(), session("public", "2.0.0"), FirstPublic);
        expect(s).toMatchObject({ tag: "v2.0.0", state: "chosen", chip: "chosen" });
        expect(s.note).toContain("Chosen in the Release menu");
    });

    it("a release candidate on its way chooses nothing", () => {
        expect(nextStation(git(), session("rc", "1.0.0", "v1.0.0-1"), FirstPublic)).toMatchObject({
            tag: "v1.0.0",
            state: "decision",
        });
    });

    it("words the derived number the collector proposes after a public release", () => {
        const s = nextStation(Released, null, Derived);
        expect(s).toMatchObject({ tag: "v1.2.0", state: "derived", chip: "minor" });
        expect(s.note).toMatch(/^Derived from the commits: 3 new feature/);
        expect(nextStation(Released, session("public", "1.2.0"), Derived)).toMatchObject({
            tag: "v1.2.0",
            state: "derived",
            chip: "minor",
        });
    });

    it("has no version when the collector finds nothing to release", () => {
        const g = git({ ...Released, sincepublic: commits("chore: bump", "docs: readme") });
        const s = nextStation(g, null, Nothing);
        expect(s.tag).toBeNull();
        expect(s.state).toBe("nothing");
        expect(s.note).toMatch(/^Nothing a user would see since v1\.1\.0/);
    });

    it("words the plan's reason in the interface language (#745)", () => {
        I18nModel.getInstance().setLanguageSetting("fr");
        try {
            expect(nextStation(git(), null, FirstPublic).note).toBe(
                "Première version publique : un choix, pas un calcul."
            );
            expect(nextStation(Released, null, Derived).note).toBe("Déduit des commits : 3 nouvelles fonctionnalités.");
            const fixOnly = nextStation(git({ ...Released, sincepublic: commits("fix: a") }), null, Derived);
            expect(fixOnly.note).toBe("Déduit des commits : 1 correction, aucune nouvelle fonctionnalité.");
            const breaking = nextStation(git({ ...Released, sincepublic: commits("feat!: a") }), null, Derived);
            expect(breaking.note).toBe("Déduit des commits : 1 changement incompatible.");
            const nothing = nextStation(git({ ...Released, sincepublic: commits("chore: bump") }), null, Nothing);
            expect(nothing.note).toMatch(/^Rien qu'un utilisateur verrait depuis v1\.1\.0 /);
        } finally {
            I18nModel.getInstance().setLanguageSetting("en");
        }
        expect(nextStation(git({ ...Released, sincepublic: commits("fix: a", "fix: b") }), null, Derived).note).toBe(
            "Derived from the commits: 2 fixes, no new feature."
        );
    });

    it("takes the number as the proposal gives it, tag prefix included", () => {
        const prefixed = proposals({ how: "decision", base: "1.0.0", tag: "release-1.0.0" });
        expect(nextStation(git({ tagprefix: "release-" }), null, prefixed).tag).toBe("release-1.0.0");
    });

    it("computes no number of its own: without the collector's proposal there is no station", () => {
        expect(nextStation(git(), null, undefined)).toBeNull();
        expect(nextStation(Released, null, { public: undefined, rc: undefined })).toBeNull();
    });

    it("names the same version in the same state as the line map's terminus, in every state", () => {
        const since = (...subjects: string[]) => git({ ...Released, sincepublic: commits(...subjects) });
        const major = proposals({ how: "derived", base: "2.0.0", tag: "v2.0.0", level: "major", lastpublic: "v1.1.0" });
        const patch = proposals({ how: "derived", base: "1.1.1", tag: "v1.1.1", level: "patch", lastpublic: "v1.1.0" });
        const cases: [string, MissionGit, ReleaseSession, ReleaseProposals, string][] = [
            ["to decide", git(), null, FirstPublic, "to decide"],
            ["a release candidate on its way", git(), session("rc", "1.0.0", "v1.0.0-1"), FirstPublic, "to decide"],
            ["major", since("feat(#1)!: drop the old format"), null, major, "major"],
            ["minor", Released, null, Derived, "minor"],
            ["patch", since("fix(#2): a crash"), null, patch, "patch"],
            ["the derived number on its way", Released, session("public", "1.2.0"), Derived, "minor"],
            ["the first number chosen", git(), session("public", "1.0.0"), FirstPublic, "chosen"],
            ["another number chosen", Released, session("public", "2.0.0"), Derived, "chosen"],
            ["nothing", since("chore: x"), null, Nothing, null],
        ];
        for (const [name, g, s, p, chip] of cases) {
            const station = nextStation(g, s, p);
            const model = buildLineMap({ git: g, session: s, nextrelease: p, now: Now, days: 21 });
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

    it("says what the commits alone would suggest as a note, never as a second number (FR-REL-011)", () => {
        const breaking = milestoneOf("1.2.0", { commitssuggest: "2.0.0", commitslevel: "major", understates: true });
        const station = nextStation(Released, null, breaking);
        expect(station).toMatchObject({
            tag: "v1.2.0",
            state: "planned",
            commitsnote:
                "The commits alone would suggest v2.0.0 (a major version): this number understates the changes.",
        });
        expect(Object.keys(station)).not.toContain("derivedtag");
        expect(Object.keys(station)).not.toContain("bigger");
        expect(nextStation(Released, null, milestoneOf("1.2.0")).commitsnote).toBeUndefined();
        const plain = milestoneOf("1.2.0", { commitssuggest: "1.3.0", commitslevel: "" });
        expect(nextStation(Released, null, plain).commitsnote).toBe("The commits alone would suggest v1.3.0.");
        I18nModel.getInstance().setLanguageSetting("fr");
        try {
            expect(nextStation(Released, null, breaking).commitsnote).toBe(
                "Les commits seuls suggéreraient v2.0.0 (une version majeure) : ce numéro sous-estime les changements."
            );
        } finally {
            I18nModel.getInstance().setLanguageSetting("en");
        }
    });

    it("waits for the history", () => {
        expect(nextStation(null, null, Derived)).toBeNull();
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

    it("shows the due date, and the milestone after it that the collector names", () => {
        const milestones = [
            m(14, "Later", { due_on: "2026-10-15T07:00:00Z", created_at: "2026-09-01T00:00:00Z" }),
            m(13, "1.1.0", { due_on: "2026-10-20T07:00:00Z", created_at: "2026-10-04T00:00:00Z" }),
            m(12, "1.0.0", { due_on: "2026-10-13T07:00:00Z", created_at: "2026-09-20T00:00:00Z" }),
        ];
        expect(
            stationSchedule(station, milestones, "v", Oct12, open(13, "1.1.0", { due_on: "2026-10-20T07:00:00Z" }))
        ).toEqual({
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

    it("picks no 'then' of its own: without the collector's milestone there is none, whatever the list holds", () => {
        const milestones = [
            m(12, "1.0.0", { due_on: "2026-10-13T07:00:00Z" }),
            m(13, "1.1.0", { due_on: "2026-10-20T07:00:00Z" }),
        ];
        expect(stationSchedule(station, milestones, "v", Oct12).then).toBeNull();
    });

    it("without due dates, says the milestone that follows without a date", () => {
        const milestones = [m(12, "1.0.0")];
        expect(stationSchedule(station, milestones, "v", Oct12, open(13, "1.1.0"))).toEqual({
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
        expect(nextStation(git(), null, FirstPublic, [m("1.0.0", "2026-10-13T07:00:00Z")], Oct13)).toEqual({
            tag: "v1.0.0",
            state: "decision",
            chip: "due today",
            urgent: true,
            chiptitle: "Due 13 Oct (milestone 1.0.0)",
            note: "First public release: the number is a choice, pick it in the Release menu.",
        });
        expect(nextStation(git(), null, FirstPublic, [m("1.0.0", "2026-10-16T07:00:00Z")], Oct13)).toMatchObject({
            chip: "due in 3 days",
            urgent: false,
        });
        expect(nextStation(git(), null, FirstPublic, [m("1.0.0", "2026-10-11T07:00:00Z")], Oct13)).toMatchObject({
            chip: "overdue by 2 days",
            urgent: true,
        });
    });

    it("keeps the bump level in the note of a derived station", () => {
        const s = nextStation(Released, null, Derived, [m("1.2.0", "2026-10-20T07:00:00Z")], Oct13);
        expect(s).toMatchObject({ tag: "v1.2.0", state: "derived", chip: "due 20 Oct", urgent: false });
        expect(s.note).toMatch(/^A minor release, derived from the commits: 3 new feature/);
        const chosen = nextStation(
            Released,
            session("public", "2.0.0"),
            Derived,
            [m("v2", "2026-10-13T07:00:00Z")],
            Oct13
        );
        expect(chosen).toMatchObject({ tag: "v2.0.0", state: "chosen", chip: "due today", urgent: true });
        expect(chosen.note).toContain("Chosen in the Release menu");
    });

    it("is unchanged without a due date on the station's own milestone", () => {
        const plain = nextStation(git(), null, FirstPublic);
        expect(nextStation(git(), null, FirstPublic, [], Oct13)).toEqual(plain);
        expect(nextStation(git(), null, FirstPublic, [m("1.0.0")], Oct13)).toEqual(plain);
        expect(nextStation(git(), null, FirstPublic, [m("1.1.0", "2026-10-20T07:00:00Z")], Oct13)).toEqual(plain);
        const choresOnly = git({ ...Released, sincepublic: commits("chore: x") });
        expect(nextStation(choresOnly, null, Nothing, [m("1.0.0")], Oct13)).toEqual(
            nextStation(choresOnly, null, Nothing)
        );
    });

    it("reads the same chip as the line map's terminus", () => {
        const milestones = [m("1.0.0", "2026-10-11T07:00:00Z")];
        const station = nextStation(git(), null, FirstPublic, milestones, Oct13);
        const model = buildLineMap({ git: git(), nextrelease: FirstPublic, milestones, now: Oct13, days: 21 });
        expect(model.terminus).toMatchObject({ chip: station.chip, note: station.note, urgent: true });
        expect(terminusText(model).status).toBe("overdue by 2 days");
        const derived = [m("1.2.0", "2026-10-16T07:00:00Z")];
        const map = buildLineMap({ git: Released, nextrelease: Derived, milestones: derived, now: Oct13, days: 21 });
        expect(terminusText(map).status).toBe("due in 3 days · 6 changes waiting");
        expect(nextStation(Released, null, Derived, derived, Oct13).chip).toBe("due in 3 days");
    });
});

// The number of the next open milestone (FR-REL-011): the collector's rule picks it (the lowest version above the last
// release when it is dated or finished, else the lowest finished one, else the lowest version, whatever the commits would
// call for), and the window words it.
describe("the station that is a milestone's number (FR-MC-021, #1751, #2976)", () => {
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
    const Note = "v1.1.1 is the number of the next open milestone, with 27 open.";

    it("is the milestone's version, with its due date in the chip", () => {
        const dated = planned("v1.1.1", { due_on: "2026-10-16T07:00:00Z" });
        expect(nextStation(ChoresOnly, null, milestoneOf("v1.1.1"), [dated], Oct13)).toEqual({
            tag: "v1.1.1",
            state: "planned",
            chip: "due in 3 days",
            urgent: false,
            chiptitle: "Due 16 Oct (milestone v1.1.1)",
            note: Note,
            level: "patch",
        });
    });

    it("says the step from the last release in its chip when the milestone has no due date", () => {
        expect(nextStation(ChoresOnly, null, milestoneOf("v1.1.1"), [planned("v1.1.1")], Oct13)).toEqual({
            tag: "v1.1.1",
            state: "planned",
            chip: "patch",
            note: Note,
            level: "patch",
        });
    });

    it("is the same number whatever the commits say: they only add a note beside it", () => {
        const withCommits = nextStation(Released, null, milestoneOf("v1.1.1"));
        expect(withCommits).toMatchObject({ tag: "v1.1.1", state: "planned", chip: "patch" });
        expect(withCommits.note).toBe(Note);
    });

    it("warns when a higher version is due before the number's milestone, and keeps the station (#2976)", () => {
        const crossed = [
            planned("1.2.0", { due_on: "2026-10-20T07:00:00Z" }),
            planned("1.1.1", { due_on: "2026-10-23T07:00:00Z" }),
        ];
        expect(nextStation(ChoresOnly, null, milestoneOf("v1.1.1"), crossed, Oct13)).toMatchObject({
            tag: "v1.1.1",
            state: "planned",
            chip: "due 23 Oct",
            warning: "The milestone dates contradict the versions: v1.2.0 is due before v1.1.1.",
        });
    });

    it("warns for no bucket: a 'Later' due first names no version, so it contradicts none", () => {
        const withLater = [
            planned("Later", { due_on: "2026-10-14T07:00:00Z" }),
            planned("Backlog", { due_on: "2026-10-15T07:00:00Z" }),
            planned("1.1.1", { due_on: "2026-10-23T07:00:00Z" }),
        ];
        const station = nextStation(ChoresOnly, null, milestoneOf("v1.1.1"), withLater, Oct13);
        expect(station).toMatchObject({ tag: "v1.1.1", chip: "due 23 Oct" });
        expect(station.warning).toBeUndefined();
    });

    it("says the milestone after it from the collector's list, never one it ranks itself", () => {
        const dated = [
            planned("1.1.1"),
            planned("1.2.0", { due_on: "2026-10-20T07:00:00Z" }),
            planned("1.3.0", { due_on: "2026-10-18T07:00:00Z" }),
        ];
        const following = [open(2, "1.2.0", { due_on: "2026-10-20T07:00:00Z" }), open(3, "1.3.0")];
        const withFollowing = proposals(milestoneOf("1.1.1").public, { milestone: open(1, "1.1.1"), following });
        const station = nextStation(ChoresOnly, null, withFollowing, dated, Oct13);
        expect(station).toMatchObject({ tag: "v1.1.1", state: "planned" });
        expect(station.warning).toBeUndefined();
        const schedule = stationSchedule(station, dated, "v", Oct13, following[0]);
        expect(schedule.then.label).toBe("then v1.2.0 · 20 Oct");
        const without = nextStation(ChoresOnly, null, milestoneOf("1.1.1"), dated, Oct13);
        expect(stationSchedule(without, dated, "v", Oct13)).toBeNull();
    });

    it("has nothing yet when the collector finds no milestone above the last tag", () => {
        expect(nextStation(ChoresOnly, null, Nothing, [planned("Later")], Oct13)).toMatchObject({
            tag: null,
            state: "nothing",
            chip: null,
        });
    });

    it("words the note in French, with the open count's plural (#745)", () => {
        I18nModel.getInstance().setLanguageSetting("fr");
        try {
            expect(nextStation(ChoresOnly, null, milestoneOf("v1.1.1")).note).toBe(
                "v1.1.1 est le numéro du prochain jalon ouvert, avec 27 ouverts."
            );
            const one = milestoneOf("v1.1.1", {}, open(6, "v1.1.1", { open_issues: 1 }));
            expect(nextStation(ChoresOnly, null, one).note).toBe(
                "v1.1.1 est le numéro du prochain jalon ouvert, avec 1 ouvert."
            );
        } finally {
            I18nModel.getInstance().setLanguageSetting("en");
        }
    });

    it("reads the same station on the line map's terminus, which offers a release set-up only when changes wait", () => {
        const milestones = [planned("v1.1.1", { due_on: "2026-10-16T07:00:00Z" })];
        const Quiet = git({ ...Released, ahead: [], sincepublic: [] });
        const station = nextStation(Quiet, null, milestoneOf("v1.1.1"), milestones, Oct13);
        const model = buildLineMap({
            git: Quiet,
            nextrelease: milestoneOf("v1.1.1"),
            milestones,
            now: Oct13,
            days: 21,
        });
        expect(model.terminus).toMatchObject({
            tag: station.tag,
            state: "planned",
            chip: station.chip,
            note: station.note,
        });
        expect(model.terminus.waiting).toBe(0);
        expect(canSetUpRelease(model.terminus, null)).toBe(false);
        expect(terminusText(model).status).toBe("due in 3 days");
        const waiting = buildLineMap({ git: Released, nextrelease: milestoneOf("v1.1.1"), now: Oct13, days: 21 });
        expect(waiting.terminus.waiting).toBeGreaterThan(0);
        expect(canSetUpRelease(waiting.terminus, null)).toBe(true);
        expect(terminusText(waiting).status).toMatch(/^patch · \d+ changes waiting$/);
    });

    it("draws the line map of a first public release with no level, no due date and nothing waiting (#3125)", () => {
        const Candidates = git({
            tags: [{ name: "v1.0.0-13", sha: "t1", date: "2026-10-12T10:00:00Z" }],
            ahead: [],
            sincepublic: [],
        });
        const first = milestoneOf("v1.0.0", { level: undefined }, open(1, "v1.0.0", { open_issues: 0 }));
        const model = buildLineMap({
            git: Candidates,
            nextrelease: first,
            milestones: [planned("v1.0.0")],
            now: Oct13,
            days: 21,
        });
        expect(model.terminus).toMatchObject({ tag: "v1.0.0", state: "planned", chip: null, waiting: 0 });
        expect(terminusText(model).status).toBe("all on main");
        expect(layoutLineMap(model, { width: 900 }).width).toBe(900);
    });
});

// #2971: SaaSFoundryAI on develop as the developer saw it: fixes only since v1.5.0, milestone v1.6.0 open and due
// 2026-12-31 (35 open), v1.7.0 undated and empty, a "next" bucket. The number is v1.6.0, as `molten release plan` proposes
// (pkg/molten/release/plan_test.go, TestPlanProposesTheOpenDatedMilestoneOverAPatch), never v1.5.1: the commits' own
// suggestion is a note.
describe("the open milestone wins over a patch from the commits (#2971)", () => {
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
    const Proposal = milestoneOf(
        "v1.6.0",
        { level: "minor", lastpublic: "v1.5.0", commitssuggest: "1.5.1", commitslevel: "patch" },
        open(12, "v1.6.0", { open_issues: 35, due_on: "2026-12-31T08:00:00Z" })
    );

    it("is v1.6.0 with its due date, the commits' v1.5.1 as a note", () => {
        const station = nextStation(Project, null, Proposal, Board, Dec19);
        expect(station).toMatchObject({
            tag: "v1.6.0",
            state: "planned",
            chip: "due 31 Dec",
            commitsnote: "The commits alone would suggest v1.5.1 (a patch version).",
        });
        expect(station.note).toBe("v1.6.0 is the number of the next open milestone, with 35 open.");
        const map = buildLineMap({ git: Project, nextrelease: Proposal, milestones: Board, now: Dec19, days: 21 });
        expect(map.terminus).toMatchObject({ tag: "v1.6.0", note: station.note });
    });

    it("is v1.6.0 too when the commits justify no release", () => {
        const choresOnly = git({ ...Project, ahead: commits("chore: bump"), sincepublic: commits("chore: bump") });
        expect(nextStation(choresOnly, null, Proposal, Board, Dec19)).toMatchObject({
            tag: "v1.6.0",
            state: "planned",
        });
    });
});

// #2976: the developer's decision of 2026-12-16. Versions go up: the number is the open milestone naming the smallest
// version above the last public tag; a due date only dates it, and warns when it contradicts the versions.
describe("the dates only warn (#2976)", () => {
    const Dec16 = new Date("2026-12-16T10:00:00Z").getTime();
    const ms = (number: number, title: string, due_on?: string): Milestone => ({
        number,
        title,
        due_on,
        open_issues: 4,
        closed_issues: 0,
        html_url: `https://github.com/o/r/milestone/${number}`,
    });
    // 1.2.0 due in 10 days, 1.3.0 due in 4 days, after v1.1.0.
    const Crossed = [ms(21, "1.3.0", "2026-12-20T00:00:00Z"), ms(20, "1.2.0", "2026-12-26T00:00:00Z")];
    const Next = milestoneOf("1.2.0", { level: "minor", lastpublic: "v1.1.0" }, open(20, "1.2.0"));
    const Following = proposals(Next.public, {
        milestone: Next.milestone,
        following: [open(21, "1.3.0", { due_on: "2026-12-20T00:00:00Z" })],
    });
    // Every version an English or French line writes carries the tag prefix.
    const BareVersion = /(?<![v\d.])\d+\.\d+\.\d+/;

    it("AC-1: is v1.2.0, then v1.3.0, with a warning that 1.3.0 is due first", () => {
        const station = nextStation(Released, null, Following, Crossed, Dec16);
        expect(station).toMatchObject({
            tag: "v1.2.0",
            state: "planned",
            chip: "due 26 Dec",
            warning: "The milestone dates contradict the versions: v1.3.0 is due before v1.2.0.",
        });
        expect(stationSchedule(station, Crossed, "v", Dec16, Following.following[0]).then).toEqual({
            label: "then v1.3.0 · 20 Dec",
            url: "https://github.com/o/r/milestone/21",
            title: "Open the milestone 1.3.0 on GitHub",
        });
        const map = buildLineMap({ git: Released, nextrelease: Following, milestones: Crossed, now: Dec16, days: 21 });
        expect(map.terminus).toMatchObject({ tag: "v1.2.0", warning: station.warning });
    });

    it("AC-2: writes every version as the tag and never 'milestone 1.2.0', in English and French", () => {
        const lines = () => {
            const station = nextStation(Released, null, Following, Crossed, Dec16);
            const note = nextStation(
                Released,
                null,
                milestoneOf("1.2.0", { commitssuggest: "2.0.0", commitslevel: "major" })
            );
            return [
                station.note,
                station.warning,
                note.commitsnote,
                stationSchedule(station, Crossed, "v", Dec16, Following.following[0]).then.label,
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
                    expect(nextStation(Released, null, Following, Crossed, Dec16).warning).toBe(
                        "Les dates des jalons contredisent les versions : v1.3.0 est prévue avant v1.2.0."
                    );
                }
            } finally {
                I18nModel.getInstance().setLanguageSetting("en");
            }
        }
    });

    it("AC-3: ignores a bucket like 'Later' due first, for the station and its warning", () => {
        const withLater = [
            ms(30, "Later", "2026-12-17T00:00:00Z"),
            ...Crossed,
            ms(31, "Backlog", "2026-12-18T00:00:00Z"),
        ];
        const station = nextStation(Released, null, Following, withLater, Dec16);
        expect(station).toMatchObject({ tag: "v1.2.0", chip: "due 26 Dec" });
        expect(station.warning).toContain("v1.3.0 is due before v1.2.0");
        const onlyLater = [ms(30, "Later", "2026-12-17T00:00:00Z"), ms(20, "1.2.0", "2026-12-26T00:00:00Z")];
        expect(nextStation(Released, null, Next, onlyLater, Dec16).warning).toBeUndefined();
    });

    it("AC-4: a derived number has no milestone to date it, so no warning and no 'then'", () => {
        const none = [
            ms(30, "Later", "2026-12-17T00:00:00Z"),
            ms(10, "1.1.0", "2026-12-18T00:00:00Z"),
            ms(9, "v1.0.0"),
        ];
        const station = nextStation(Released, null, Derived, none, Dec16);
        expect(station).toMatchObject({ tag: "v1.2.0", state: "derived", chip: "minor" });
        expect(station.warning).toBeUndefined();
        expect(stationSchedule(station, none, "v", Dec16)).toBeNull();
        expect(nextStation(Released, null, Derived, [], Dec16)).toEqual(nextStation(Released, null, Derived));
    });
});

describe("the station under an open RC (FR-REL-011, #2915)", () => {
    const Dec16 = new Date("2026-12-16T10:00:00Z").getTime();
    const Rc = proposals({
        how: "line",
        base: "1.2.0",
        version: "1.2.0",
        tag: "v1.2.0",
        level: "minor",
        source: "rc-1.2.0",
        lastpublic: "v1.1.0",
        commitssuggest: "1.3.0",
        commitslevel: "minor",
    });
    const Note = "The number frozen on rc-1.2.0.";
    const dated: Milestone = {
        number: 20,
        title: "1.2.0",
        due_on: "2026-12-26T00:00:00Z",
        open_issues: 4,
        closed_issues: 0,
        html_url: "https://github.com/o/r/milestone/20",
    };

    it("says where the number comes from, never that the commits derive it", () => {
        const station = nextStation(Released, null, Rc);
        expect(station).toMatchObject({ tag: "v1.2.0", state: "derived", chip: "minor", note: Note, fromrc: true });
        expect(station.note).not.toContain("Derived");
        expect(station.commitsnote).toContain("v1.3.0");
    });

    it("keeps that note when the RC's milestone has a due date, which takes the chip only", () => {
        const station = nextStation(Released, null, Rc, [dated], Dec16);
        expect(station).toMatchObject({ tag: "v1.2.0", chip: "due 26 Dec", note: Note });
    });

    it("is the note of the line map's terminus, which reads the same station", () => {
        const model = buildLineMap({ git: Released, nextrelease: Rc, now: Now, days: 21 });
        expect(model.terminus.note).toBe(Note);
    });

    it("says it in French when the interface is", () => {
        I18nModel.getInstance().setLanguageSetting("fr");
        try {
            expect(nextStation(Released, null, Rc).note).toBe("Le numéro figé sur rc-1.2.0.");
        } finally {
            I18nModel.getInstance().setLanguageSetting("en");
        }
    });
});
