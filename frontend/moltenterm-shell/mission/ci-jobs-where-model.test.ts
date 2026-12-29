// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Where each job of the local CI runs, on the Jobs tab (#2984, FR-MC-053, AC-2): the Tag and the line of a job's row, the remote
// jobs that give its verdict, the choices of its menu, the place filter and the status of a job that ran remote. The placements
// are wavesrv's (CiPlacements): nothing here decides one. The words are the interface's (English here, French in the last test).

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { I18nModel } from "../i18n/i18n";
import { filterJobs, jobMatches, jobRow, localJobLasts, localStatus, type JobRowContext } from "./ci-jobs-page-model";
import {
    bandDefaultNote,
    choiceKeyTarget,
    defaultKind,
    jobRunner,
    jobWhere,
    placeFits,
    placementOf,
    remoteJobWords,
    whereMenu,
} from "./ci-jobs-where-model";
import type { CiRunRecord } from "./ci-model";
import type { CiRunners } from "./ci-runners-model";
import type { CicdJob } from "./cicd-live-client";
import type { CiPlacementJob, CiPlacements } from "./mission-model";

const Now = new Date(2026, 0, 15, 12, 0, 0).getTime();
const RunUrl = "https://github.com/acme/app/actions/runs/9154";

function local(name: string, over: Partial<CicdJob> = {}): CicdJob {
    return {
        id: `local:${name}`,
        kind: "local",
        place: "local",
        key: name,
        name,
        lane: "main",
        order: 1,
        trigger: "manual",
        triggers: [],
        ...over,
    } as CicdJob;
}

function entry(name: string, over: Partial<CiPlacementJob>): CiPlacementJob {
    return {
        name,
        effective: "local",
        source: "noremotejobs",
        note: "no remote job runs this job's commands",
        ...over,
    };
}

const Ledger = entry("ledger", { notetext: { code: "mission.ci.placement.noRemoteJobs" } });
const Typecheck = entry("typecheck", {
    remotejobs: [".github/workflows/ci.yml / Typecheck"],
    effective: "loaded",
    source: "visibility",
    note: "the repository is not public: on the remote CI while this computer is loaded",
    notetext: { code: "mission.ci.placement.byPrivate" },
});
const Vitest = entry("vitest", {
    placement: "remote",
    remotejobs: [".github/workflows/ci.yml / Frontend"],
    effective: "remote",
    source: "placement",
    note: "placed on the remote CI",
    notetext: { code: "mission.ci.placement.placedRemote" },
});
const Build = entry("build", {
    needscomputer: true,
    remotejobs: [],
    source: "needscomputer",
    note: "this job needs this computer",
    notetext: { code: "mission.ci.placement.needsComputer" },
});

function placementsOf(over: Partial<CiPlacements> = {}): CiPlacements {
    return {
        dir: "/p",
        default: "visibility",
        visibility: "private",
        jobs: [Ledger, Typecheck, Vitest, Build],
        ...over,
    };
}

const Placements = placementsOf();

describe("the place of a job of the local CI", () => {
    it("finds the entry of a local job by its name, and none for any other kind of job", () => {
        expect(placementOf(local("vitest"), Placements)).toBe(Vitest);
        expect(placementOf(local("other"), Placements)).toBeUndefined();
        expect(placementOf(local("vitest", { kind: "workflow" }), Placements)).toBeUndefined();
        expect(placementOf(local("vitest"), null)).toBeUndefined();
    });

    it("tags a job that stays here, one that goes by load, one placed remote and one that needs this computer", () => {
        expect(jobWhere(local("ledger"), Placements)).toMatchObject({ kind: "here", tag: "This computer" });
        expect(jobWhere(local("typecheck"), Placements)).toMatchObject({ kind: "loaded", tag: "GitHub when loaded" });
        expect(jobWhere(local("vitest"), Placements)).toMatchObject({ kind: "remote", tag: "GitHub" });
        expect(jobWhere(local("build"), Placements)).toMatchObject({ kind: "pinned", tag: "This computer" });
    });

    it("says where the placement comes from with the engine's own sentence", () => {
        expect(jobWhere(local("typecheck"), Placements).fact).toEqual({
            source: "default",
            text: "Project default: the repository is not public: on the remote CI while this computer is loaded",
        });
        expect(jobWhere(local("vitest"), Placements).fact).toEqual({
            source: "set",
            text: "Set for this job: placed on the remote CI",
        });
        expect(jobWhere(local("build"), Placements).fact).toEqual({
            source: "pinned",
            text: "Needs this computer: it always runs here",
        });
        expect(jobWhere(local("ledger"), Placements).fact).toEqual({
            source: "here",
            text: "Here: no remote job runs this job's commands",
        });
    });

    it("names the remote jobs that give a verdict, and the choice the job's own file makes", () => {
        expect(jobWhere(local("typecheck"), Placements)).toMatchObject({
            verdicts: ["ci.yml › Typecheck"],
            own: "default",
        });
        expect(jobWhere(local("vitest"), Placements)).toMatchObject({ verdicts: ["ci.yml › Frontend"], own: "remote" });
        expect(jobWhere(local("ledger"), Placements).verdicts).toEqual([]);
    });

    it("locks the menu of a job that needs this computer and of a job no remote job runs", () => {
        expect(jobWhere(local("build"), Placements).locked).toBe("pinned");
        expect(jobWhere(local("ledger"), Placements).locked).toBe("noremote");
        expect(jobWhere(local("typecheck"), Placements).locked).toBeUndefined();
    });

    it("says what this checkout's file says when it is not what runs read yet", () => {
        const checkout = placementsOf({
            jobs: [
                {
                    ...Typecheck,
                    incheckout: {
                        placement: "remote",
                        note: "in this checkout the job is placed remote: runs apply it once it is in /p",
                        notetext: {
                            code: "mission.ci.placement.inCheckout",
                            vars: { folder: "/p" },
                            parts: {
                                what: { code: "mission.ci.placement.inCheckoutPlaced", vars: { placement: "remote" } },
                            },
                        },
                    },
                },
            ],
        });
        expect(jobWhere(local("typecheck"), checkout).checkout).toBe(
            "In this checkout, the job is placed remote: runs apply it once it is in /p."
        );
    });

    it("has nothing to say while the placements are not read", () => {
        expect(jobWhere(local("vitest"), undefined)).toBeUndefined();
    });
});

describe("the filter by place", () => {
    it("lists under GitHub the jobs that can go there, and under this computer those that can run here", () => {
        const names = (filter: "all" | "local" | "github") =>
            ["ledger", "typecheck", "vitest", "build"].filter((name) => placeFits(local(name), filter, Placements));
        expect(names("all")).toEqual(["ledger", "typecheck", "vitest", "build"]);
        expect(names("github")).toEqual(["typecheck", "vitest"]);
        expect(names("local")).toEqual(["ledger", "typecheck", "build"]);
    });

    it("keeps the place of every other job, and of the local CI's while the placements are not read", () => {
        const workflow = { ...local("ci"), kind: "workflow", place: "github" } as CicdJob;
        expect(placeFits(workflow, "github", Placements)).toBe(true);
        expect(placeFits(workflow, "local", Placements)).toBe(false);
        expect(placeFits(local("vitest"), "local", undefined)).toBe(true);
        expect(placeFits(local("vitest"), "github", undefined)).toBe(false);
    });

    it("applies with the search, and through jobMatches and filterJobs", () => {
        const jobs = [local("ledger"), local("typecheck"), local("vitest"), local("build")];
        expect(filterJobs(jobs, "", "github", Placements).map((job) => job.key)).toEqual(["typecheck", "vitest"]);
        expect(filterJobs(jobs, "vit", "github", Placements).map((job) => job.key)).toEqual(["vitest"]);
        expect(jobMatches(local("ledger"), "", "github", Placements)).toBe(false);
        expect(jobMatches(local("ledger"), "", "github")).toBe(false);
    });
});

describe("the project's default", () => {
    it("is told from what wavesrv read", () => {
        expect(defaultKind(placementsOf({ visibility: "public" }))).toBe("public");
        expect(defaultKind(placementsOf({ visibility: "private" }))).toBe("private");
        expect(defaultKind(placementsOf({ visibility: undefined }))).toBe("unknown");
        expect(defaultKind(placementsOf({ default: "saasfoundry", overflow: true }))).toBe("overflow");
        expect(defaultKind(placementsOf({ default: "saasfoundry", overflow: false }))).toBe("noOverflow");
    });

    it("is one sentence at the end of the band's note, and nothing while the placements are not read", () => {
        expect(bandDefaultNote(Placements)).toBe(
            "Where they run: the repository is not public, so a job with remote jobs goes to GitHub while this computer is loaded, unless it says otherwise."
        );
        expect(bandDefaultNote(undefined)).toBe("");
    });
});

describe("the menu of a job", () => {
    it("offers the project's default and the three placements, each with what it does", () => {
        const menu = whereMenu(local("typecheck"), Placements);
        expect(menu.map((item) => [item.choice, item.label])).toEqual([
            ["default", "Project default"],
            ["local", "This computer"],
            ["remote", "GitHub, every run"],
            ["loaded", "GitHub when this computer is loaded"],
        ]);
        expect(menu[0].note).toBe("On GitHub while this computer is loaded: the repository is not public.");
        expect(menu[1].note).toBe("Always here; ci.yml › Typecheck is not used.");
        expect(menu[2].note).toBe("ci.yml › Typecheck gives its verdict on every run.");
        expect(menu[3].note).toBe("Here while a heavy-work slot is open, else on GitHub.");
    });

    it("has no choice for a job the pipeline does not list", () => {
        expect(whereMenu(local("other"), Placements)).toEqual([]);
    });
});

describe("the row of a job", () => {
    const ctx = (placements?: CiPlacements): JobRowContext => ({
        now: Now,
        jobs: [],
        actions: [],
        workflows: new Map(),
        workflowRuns: [],
        locals: new Map(),
        pipelinePath: "/p/.molten/project.json",
        securityChecks: [],
        hasRelease: false,
        placements,
    });

    it("carries its place, the line that says where it comes from and the verdicts as relations", () => {
        const row = jobRow(local("typecheck"), ctx(Placements));
        expect(row.where.kind).toBe("loaded");
        expect(row.facts[0]).toMatchObject({ symbol: "remote" });
        expect(row.facts[0].text).toMatch(/^Project default: /);
        expect(row.relations.map((relation) => [relation.symbol, relation.text])).toEqual([
            ["verdict", "verdict: ci.yml › Typecheck"],
        ]);
    });

    it("marks a job that needs this computer with a lock, and a job that stays here with its own symbol", () => {
        expect(jobRow(local("build"), ctx(Placements)).facts[0].symbol).toBe("pinned");
        expect(jobRow(local("ledger"), ctx(Placements)).facts[0].symbol).toBe("here");
    });

    it("is the row it was without placements", () => {
        const row = jobRow(local("typecheck"), ctx());
        expect(row.where).toBeUndefined();
        expect(row.facts).toEqual([]);
        expect(row.relations).toEqual([]);
    });
});

describe("the status of a job that ran remote", () => {
    function record(over: Partial<CiRunRecord["jobs"][number]>): CiRunRecord {
        return {
            id: "r1",
            dir: "/p",
            sha: "a1b2c3d4e5f",
            tree: "t",
            branch: "develop",
            startedat: Now - 10 * 60_000,
            finishedat: Now - 5 * 60_000,
            status: "success",
            jobs: [
                { name: "typecheck", status: "success", startedat: Now - 600_000, finishedat: Now - 300_000, ...over },
            ],
        };
    }

    it("says it ran on GitHub, with its run, and opens that run", () => {
        const lasts = localJobLasts([
            record({
                place: "remote",
                url: RunUrl,
                remote: [{ file: "ci.yml", name: "Typecheck", runid: 9154, status: "done", conclusion: "success" }],
            }),
        ]);
        const status = localStatus(lasts.get("typecheck"), Now);
        expect(status).toMatchObject({ kind: "ready", text: "green on GitHub run 9154", url: RunUrl });
    });

    it("says it ran on GitHub without a run while none is known", () => {
        const lasts = localJobLasts([record({ place: "remote", status: "failure" })]);
        expect(localStatus(lasts.get("typecheck"), Now)).toMatchObject({ kind: "blocked", text: "red on GitHub" });
    });

    it("says it goes on GitHub while it runs there", () => {
        const lasts = localJobLasts([record({ place: "remote", status: "running", finishedat: undefined })]);
        const status = localStatus(lasts.get("typecheck"), Now);
        expect(status.kind).toBe("running");
        expect(status.text).toMatch(/^running on GitHub/);
    });

    it("keeps the branch for a job that ran here, a job that came back included", () => {
        const lasts = localJobLasts([record({ place: "local", back: true })]);
        expect(localStatus(lasts.get("typecheck"), Now).text).toBe("green on develop");
        expect(localStatus(lasts.get("typecheck"), Now).url).toBeUndefined();
    });
});

describe("a job whose remote jobs run on the project's own machine (#2982)", () => {
    const Machine = "orbit-runner";
    const runners = (...machines: [label: string, jobs: string[]][]): CiRunners => ({
        dir: "/p",
        saasfoundry: false,
        problems: 0,
        runners: machines.map(([label, jobs]) => ({
            label,
            from: "pipeline",
            file: ".molten/project.json",
            field: "ci.runner",
            state: "online",
            registered: 1,
            jobs: jobs.map((name) => ({ name })),
            files: [],
            handed: [],
        })),
    });
    const ctx = (answer?: CiRunners): JobRowContext => ({
        now: Now,
        jobs: [],
        actions: [],
        workflows: new Map(),
        workflowRuns: [],
        locals: new Map(),
        pipelinePath: "/p/.molten/project.json",
        securityChecks: [],
        hasRelease: false,
        placements: Placements,
        runners: answer,
    });

    it("finds the machine that runs a job of the local CI, and none when none, or several, do", () => {
        const one = runners([Machine, ["vitest", "typecheck"]]);
        expect(jobRunner(local("vitest"), one)).toBe(Machine);
        expect(jobRunner(local("ledger"), one)).toBeUndefined();
        expect(
            jobRunner(local("vitest"), runners([Machine, ["vitest"]], ["other-runner", ["vitest"]]))
        ).toBeUndefined();
        expect(jobRunner(local("vitest"), undefined)).toBeUndefined();
        expect(jobRunner(local("vitest", { kind: "workflow" }), one)).toBeUndefined();
    });

    it("names the machine in the tag, the tip, the verdict relation and the menu where it would say GitHub", () => {
        const remote = jobWhere(local("vitest"), Placements, Machine);
        expect(remote).toMatchObject({ kind: "remote", tag: Machine, runner: Machine });
        expect(remote.tip).toContain(Machine);
        expect(jobWhere(local("typecheck"), Placements, Machine).tag).toBe("orbit-runner when loaded");
        expect(jobWhere(local("ledger"), Placements, Machine)).toMatchObject({ kind: "here", tag: "This computer" });
        const menu = whereMenu(local("typecheck"), Placements, Machine);
        expect(menu[2].label).toBe("orbit-runner, every run");
        expect(menu[3].label).toBe("orbit-runner when this computer is loaded");
        expect(whereMenu(local("typecheck"), Placements)[2].label).toBe("GitHub, every run");
    });

    it("gives a row the machine's name from what the Remote CI block read, and GitHub's while that is not read", () => {
        expect(jobRow(local("vitest"), ctx(runners([Machine, ["vitest"]]))).where).toMatchObject({
            tag: Machine,
            runner: Machine,
        });
        expect(jobRow(local("vitest"), ctx()).where.tag).toBe("GitHub");
        expect(jobRow(local("vitest"), ctx(runners([Machine, ["vitest"]]))).relations[0].tip).toContain(Machine);
    });

    it("says in the status which machine ran or runs a job", () => {
        const record = (over: Partial<CiRunRecord["jobs"][number]>): CiRunRecord => ({
            id: "r1",
            dir: "/p",
            sha: "a1b2c3d4e5f",
            tree: "t",
            branch: "develop",
            startedat: Now - 600_000,
            finishedat: Now - 300_000,
            status: "success",
            jobs: [{ name: "vitest", status: "success", startedat: Now - 600_000, finishedat: Now - 300_000, ...over }],
        });
        const done = localJobLasts([
            record({
                place: "remote",
                runner: Machine,
                remote: [{ file: "ci.yml", name: "Frontend", runid: 9154, status: "done", conclusion: "success" }],
            }),
        ]);
        expect(localStatus(done.get("vitest"), Now).text).toBe("green on orbit-runner run 9154");
        const going = localJobLasts([
            record({ place: "remote", runner: Machine, status: "running", finishedat: undefined }),
        ]);
        expect(localStatus(going.get("vitest"), Now).text).toMatch(/^running on orbit-runner/);
        const hosted = localJobLasts([record({ place: "remote" })]);
        expect(localStatus(hosted.get("vitest"), Now).text).toBe("green on GitHub");
    });
});

describe("the keys of the menu", () => {
    it("move the focus with the arrows, Home and End, round the four choices", () => {
        expect(choiceKeyTarget("ArrowDown", 0, 4)).toBe(1);
        expect(choiceKeyTarget("ArrowDown", 3, 4)).toBe(0);
        expect(choiceKeyTarget("ArrowUp", 0, 4)).toBe(3);
        expect(choiceKeyTarget("ArrowUp", 3, 4)).toBe(2);
        expect(choiceKeyTarget("Home", 2, 4)).toBe(0);
        expect(choiceKeyTarget("End", 1, 4)).toBe(3);
        expect(choiceKeyTarget("ArrowDown", -1, 4)).toBe(0);
        expect(choiceKeyTarget("ArrowUp", -1, 4)).toBe(3);
    });

    it("leave every other key, and a menu with no choice, alone", () => {
        for (const key of ["Enter", " ", "Tab", "Escape", "a", "ArrowLeft", "ArrowRight"]) {
            expect(choiceKeyTarget(key, 1, 4)).toBeNull();
        }
        expect(choiceKeyTarget("ArrowDown", 0, 0)).toBeNull();
    });
});

describe("the words of a remote job", () => {
    it("gives the file and the job of a remotejobs entry", () => {
        expect(remoteJobWords(".github/workflows/ci.yml / Backend")).toBe("ci.yml › Backend");
        expect(remoteJobWords(".github/workflows/release.yml / build / sign")).toBe("release.yml › build / sign");
        expect(remoteJobWords("Backend")).toBe("Backend");
    });
});

describe("the words in French", () => {
    beforeAll(() => I18nModel.getInstance().setLanguageSetting("fr"));
    afterAll(() => I18nModel.getInstance().setLanguageSetting("en"));

    it("say the place, the default and the choices in French", () => {
        expect(jobWhere(local("typecheck"), Placements).tag).toBe("GitHub quand chargé");
        expect(jobWhere(local("build"), Placements).fact.text).toBe(
            "A besoin de cet ordinateur : il tourne toujours ici"
        );
        expect(whereMenu(local("typecheck"), Placements)[2].label).toBe("GitHub, à chaque exécution");
        expect(bandDefaultNote(Placements)).toContain("Où ils tournent");
    });
});
