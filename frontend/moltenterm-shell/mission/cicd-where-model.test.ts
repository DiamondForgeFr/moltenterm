// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Where each job of a local CI run ran, and why, in the words of the CI/CD panel (#2984, FR-MC-053): the Tags of a run, the place
// beside each step, what a step says on its right, the reasons under a run, and the links to the remote run. The words are the
// interface's (English here, French in the last test).

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { I18nModel, t, tCount } from "../i18n/i18n";
import { duration } from "../time-format";
import type { CicdRemote, CicdRun, CicdStep } from "./cicd-live-client";
import {
    cicdBandRow,
    cicdCompactRow,
    cicdLiveView,
    cicdPhases,
    cicdRunContext,
    cicdRunningSummary,
} from "./cicd-live-model";
import {
    failedRemotePage,
    failedRemoteRunner,
    handedContext,
    handedSummary,
    placeName,
    remoteRunOf,
    runIsMixed,
    runPlaces,
    runPlaceTags,
    runWhyGroups,
    servesContext,
    sharedRunner,
    stepMeta,
    stepWhere,
    waitsForRemote,
} from "./cicd-where-model";

const Now = 1_000_000_000;
const Min = 60_000;
const RunUrl = "https://github.com/acme/app/actions/runs/9154";

function remote(name: string, status: CicdRemote["status"], over: Partial<CicdRemote> = {}): CicdRemote {
    return { file: "ci.yml", name, runid: 9154, url: `${RunUrl}/job/${name}`, status, ...over };
}

function here(id: string, status: CicdStep["status"], over: Partial<CicdStep> = {}): CicdStep {
    return { id, name: id, status, place: "local", ...over };
}

function away(id: string, status: CicdStep["status"], jobs: CicdRemote[], over: Partial<CicdStep> = {}): CicdStep {
    return {
        id,
        name: id,
        status,
        place: "remote",
        where: "github-actions run 9154",
        url: RunUrl,
        remote: jobs,
        why: "remote: this computer is loaded",
        whytext: { code: "mission.ci.overflow.loaded" },
        ...over,
    };
}

function ciRun(steps: CicdStep[], over: Partial<CicdRun> = {}): CicdRun {
    return {
        id: "ci:1",
        source: "ci",
        place: "local",
        ref: "1",
        state: "running",
        startedat: Now - 5 * Min,
        steps,
        ...over,
    };
}

const Mixed = ciRun([
    here("ledger", "done"),
    away("typecheck", "done", [remote("Typecheck", "done")], { startedat: Now - 4 * Min, finishedat: Now - 3 * Min }),
    away("vitest", "running", [remote("Frontend", "running", { sub: "vitest run", subindex: 4, subtotal: 7 })], {
        startedat: Now - 2 * Min,
    }),
    here("build", "todo", {
        why: "local: this job needs this computer",
        whytext: { code: "mission.ci.placement.needsComputer" },
    }),
]);

describe("where each job of a run ran", () => {
    it("counts the jobs of a run on each side, and calls a run mixed only when both have some", () => {
        expect(runPlaces(Mixed)).toEqual({ here: 2, remote: 2 });
        expect(runIsMixed(Mixed)).toBe(true);
        expect(runIsMixed(ciRun([here("a", "done")]))).toBe(false);
        expect(runIsMixed(ciRun([away("a", "done", [remote("A", "done")])]))).toBe(false);
        expect(runPlaces({ ...Mixed, source: "github" })).toEqual({ here: 0, remote: 0 });
    });

    it("gives a mixed run one Tag per place with its count, and any other run the one place it has", () => {
        expect(runPlaceTags(Mixed).map((tag) => [tag.place, tag.text])).toEqual([
            ["local", "This computer · 2"],
            ["remote", "GitHub · 2"],
        ]);
        expect(runPlaceTags(ciRun([here("a", "done")])).map((tag) => tag.text)).toEqual(["This computer"]);
        expect(runPlaceTags(ciRun([away("a", "done", [remote("A", "done")])])).map((tag) => tag.text)).toEqual([
            "GitHub",
        ]);
        expect(runPlaceTags({ ...Mixed, source: "github", place: "github", steps: [] }).map((tag) => tag.text)).toEqual(
            ["GitHub"]
        );
        expect(runPlaceTags(ciRun([])).map((tag) => tag.text)).toEqual(["This computer"]);
    });

    it("names the place by one helper: GitHub, or a runner of the project by its label", () => {
        expect(placeName()).toBe("GitHub");
        expect(placeName("orbit-runner")).toBe("orbit-runner");
    });

    it("says how many jobs were handed over in the summary and in the context of a run, and nothing when none was", () => {
        expect(handedSummary([Mixed, ciRun([here("a", "done")])])).toBe("2 jobs handed to GitHub");
        expect(handedSummary([ciRun([away("a", "done", [remote("A", "done")])])])).toBe("1 job handed to GitHub");
        expect(handedSummary([ciRun([here("a", "done")])])).toBe(false);
        expect(handedContext(Mixed)).toBe("2 on GitHub");
        expect(handedContext(ciRun([here("a", "done")]))).toBe("");
    });

    it("tells a GitHub run which jobs of the local CI it gives a verdict to", () => {
        const gh: CicdRun = { ...Mixed, source: "github", place: "github", serves: ["Typecheck", "Vitest"], steps: [] };
        expect(servesContext(gh)).toBe("gives 2 verdicts to the local CI");
        expect(servesContext({ ...gh, serves: ["Typecheck"] })).toBe("gives 1 verdict to the local CI");
        expect(servesContext({ ...gh, serves: undefined })).toBe("");
        expect(cicdRunContext(gh)).toContain("gives 2 verdicts to the local CI");
    });

    it("adds the jobs handed over to the running block's summary, after where the runs are", () => {
        const view = cicdLiveView({
            dir: "/p",
            rev: 1,
            at: Now,
            githublive: true,
            runs: [Mixed],
            queued: [],
            recent: [],
            summary: { running: 1, failed: 0, queued: 0 },
            lasts: {},
        });
        expect(cicdRunningSummary({ t, tc: tCount }, view, Now)).toBe("1 on this computer · 2 jobs handed to GitHub");
    });
});

describe("the place beside each step", () => {
    it("says a remote step's place and the job that gives its verdict, with the reason in the tip", () => {
        const where = stepWhere(Mixed.steps[1]);
        expect(where.kind).toBe("remote");
        expect(where.text).toBe("GitHub · Typecheck");
        expect(where.tip).toBe("Remote: this computer is loaded.");
    });

    it("says a job that stays here, one that needs this computer, and one that came back", () => {
        expect(stepWhere(Mixed.steps[0])).toMatchObject({ kind: "here", text: "here" });
        expect(stepWhere(Mixed.steps[3])).toMatchObject({ kind: "pinned", text: "here · needs this computer" });
        const back = here("gotest", "running", {
            back: true,
            why: "local: no remote run ran ci.yml / Backend on a1b2c3d",
            whytext: { code: "mission.ci.overflow.notCovered", vars: { jobs: "ci.yml / Backend", sha: "a1b2c3d" } },
        });
        expect(stepWhere(back)).toMatchObject({ kind: "back", text: "here" });
        expect(stepWhere(back).tip).toBe("Here: no remote run ran ci.yml / Backend on a1b2c3d.");
    });

    it("says nothing for a step with no place (a build's phase, a job from before the place was kept)", () => {
        expect(stepWhere({ id: "package", name: "Package", status: "running" })).toBeUndefined();
    });

    it("names the first remote job and counts the others", () => {
        const two = away("front", "running", [remote("Frontend", "running"), remote("Lint", "done")]);
        expect(stepWhere(two).text).toBe("GitHub · Frontend +1");
    });

    it("hands the phases of a run its place and what it says on the right", () => {
        const phases = cicdPhases(Mixed, Now);
        expect(phases.map((phase) => phase.where?.kind)).toEqual(["here", "remote", "remote", "pinned"]);
        expect(phases[2].meta).toBe("4/7");
        expect(phases[1].meta).toBe(duration(Min));
    });

    it("leaves a run that is not the local CI as it was", () => {
        const gh: CicdRun = { ...Mixed, source: "github", place: "github" };
        expect(cicdPhases(gh, Now).every((phase) => phase.where == null && phase.meta == null)).toBe(true);
    });
});

describe("what a step says on its right", () => {
    it("tells the step of the remote job it is at, then that the job is queued, then its time", () => {
        expect(stepMeta(away("a", "running", [remote("A", "running", { subindex: 2, subtotal: 5 })]), Now)).toBe("2/5");
        expect(stepMeta(away("a", "running", [remote("A", "todo")]), Now)).toBe("queued on GitHub");
        expect(stepMeta(away("a", "running", [remote("A", "running")], { startedat: Now - 90_000 }), Now)).toBe(
            duration(90_000)
        );
        expect(
            stepMeta(away("a", "done", [remote("A", "done")], { startedat: Now - 3 * Min, finishedat: Now - Min }), Now)
        ).toBe(duration(2 * Min));
    });

    it("tells that the remote run has not started for a job still to do that waits for it", () => {
        const waiting = away("a", "todo", [remote("A", "todo", { runid: 0 })], {
            where: "",
            wait: "waiting for the remote run of a1b2c3d to start",
        });
        expect(stepMeta(waiting, Now)).toBe("run not started");
        expect(waitsForRemote(ciRun([waiting]))).toBe(true);
    });

    it("says nothing of a job that runs here, and a run waits for the remote one only when nothing else of it runs", () => {
        expect(stepMeta(here("a", "running"), Now)).toBe("");
        expect(waitsForRemote(Mixed)).toBe(false);
    });
});

describe("the reasons under a run", () => {
    it("says each reason once with the jobs it is for", () => {
        const run = ciRun([
            away("a", "done", [remote("A", "done")]),
            away("b", "running", [remote("B", "running")]),
            here("c", "todo", {
                why: "local: this job needs this computer",
                whytext: { code: "mission.ci.placement.needsComputer" },
            }),
        ]);
        expect(runWhyGroups(run)).toEqual([
            { kind: "remote", names: ["a", "b"], reason: "Remote: this computer is loaded." },
            { kind: "pinned", names: ["c"], reason: "Here: this job needs this computer." },
        ]);
    });

    it("has none for a run that kept every job here", () => {
        expect(
            runWhyGroups(
                ciRun([here("a", "done", { why: "local: x", whytext: { code: "mission.ci.overflow.build" } })])
            )
        ).toEqual([]);
    });

    it("says the job that came back, and why", () => {
        const run = ciRun([
            here("a", "running", {
                back: true,
                why: "local: no remote run ran ci.yml / Backend on a1b2c3d",
                whytext: { code: "mission.ci.overflow.notCovered", vars: { jobs: "ci.yml / Backend", sha: "a1b2c3d" } },
            }),
        ]);
        expect(runWhyGroups(run)).toEqual([
            { kind: "back", names: ["a"], reason: "Here: no remote run ran ci.yml / Backend on a1b2c3d." },
        ]);
    });

    it("does not say twice the reason a red run already says as its failure", () => {
        const red = {
            code: "mission.ci.overflow.remoteRed",
            vars: { job: "ci.yml / Frontend", conclusion: "failure", run: "9154" },
        };
        const run = ciRun(
            [
                away("typecheck", "done", [remote("Typecheck", "done")]),
                away("vitest", "failed", [remote("Frontend", "failed")], {
                    why: "The remote job ci.yml / Frontend ended in failure in GitHub Actions run 9154.",
                    whytext: red,
                }),
            ],
            {
                state: "failure",
                failure: {
                    step: "vitest",
                    detail: "The remote job ci.yml / Frontend ended in failure in GitHub Actions run 9154.",
                    detailtext: red,
                },
            }
        );
        expect(runWhyGroups(run)).toEqual([
            { kind: "remote", names: ["typecheck"], reason: "Remote: this computer is loaded." },
        ]);
    });

    it("does not break on a step without a place beside a remote one", () => {
        const run = ciRun([
            away("a", "done", [remote("A", "done")]),
            { id: "x", name: "x", status: "done", why: "something", whytext: undefined },
        ]);
        expect(runWhyGroups(run).map((group) => group.names)).toEqual([["a"], ["x"]]);
    });
});

describe("the links to the remote run", () => {
    it("gives the remote run a job's log belongs to, and none for a job that ran here", () => {
        expect(remoteRunOf(Mixed.steps[1])).toEqual({ runid: 9154, url: `${RunUrl}/job/Typecheck` });
        expect(remoteRunOf(Mixed.steps[0])).toBeNull();
        expect(remoteRunOf(away("a", "todo", [remote("A", "todo", { runid: 0 })], { url: "" }))).toBeNull();
    });

    it("opens the failed remote job of a red run as its remote log, and nothing for a red job here", () => {
        const red = ciRun(
            [
                here("ledger", "done"),
                away("vitest", "failed", [remote("Frontend", "failed", { conclusion: "failure" })]),
            ],
            { state: "failure" }
        );
        expect(failedRemotePage(red)).toBe(`${RunUrl}/job/Frontend`);
        expect(failedRemotePage(ciRun([here("a", "failed")], { state: "failure" }))).toBe("");
        expect(failedRemotePage({ ...red, source: "github" })).toBe("");
    });
});

describe("the rows of a run", () => {
    it("puts the jobs handed over in the context of a finished run's compact line", () => {
        const done = ciRun(
            Mixed.steps.map((s) => ({ ...s, status: "done" as const })),
            {
                state: "success",
                sha: "9f8e7d6aaaa",
                finishedat: Now,
            }
        );
        const compact = cicdCompactRow(done, Now);
        expect(compact.row.context).toContain("2 on GitHub");
    });

    it("builds the band row of a run with its phases' places", () => {
        const row = cicdBandRow(Mixed, Now);
        expect(row.phases.map((phase) => phase.where?.text)).toEqual([
            "here",
            "GitHub · Typecheck",
            "GitHub · Frontend",
            "here · needs this computer",
        ]);
    });
});

describe("a job the project's own machine ran (#2982)", () => {
    const Machine = "orbit-runner";
    const OnMachine = (id: string, status: CicdStep["status"], over: Partial<CicdStep> = {}) =>
        away(id, status, [remote(id, status === "done" ? "done" : "running")], {
            where: `self-hosted ${Machine} run 9154`,
            runner: Machine,
            ...over,
        });

    it("names the machine where a step would say GitHub, and keeps GitHub for a step no machine of the project ran", () => {
        expect(stepWhere(OnMachine("Typecheck", "done")).text).toBe("orbit-runner · Typecheck");
        expect(stepWhere(away("Typecheck", "done", [remote("Typecheck", "done")])).text).toBe("GitHub · Typecheck");
        expect(stepMeta(OnMachine("a", "running", { remote: [remote("A", "todo")] }), Now)).toBe(
            "queued on orbit-runner"
        );
    });

    it("gives the run's tags, summary and context the machine only when every handed job ran on the same one", () => {
        const all = ciRun([here("ledger", "done"), OnMachine("typecheck", "done"), OnMachine("vitest", "done")]);
        expect(runPlaceTags(all).map((tag) => tag.text)).toEqual(["This computer · 1", "orbit-runner · 2"]);
        expect(handedSummary([all])).toBe("2 jobs handed to orbit-runner");
        expect(handedContext(all)).toBe("2 on orbit-runner");
        const mixed = ciRun([OnMachine("typecheck", "done"), away("vitest", "done", [remote("Frontend", "done")])]);
        expect(runPlaceTags(mixed).map((tag) => tag.text)).toEqual(["GitHub"]);
        expect(handedSummary([mixed])).toBe("2 jobs handed to GitHub");
        expect(handedContext(mixed)).toBe("2 on GitHub");
    });

    it("says who shares the work only for a run with remote steps", () => {
        expect(sharedRunner([OnMachine("a", "done"), OnMachine("b", "done")])).toBe(Machine);
        expect(
            sharedRunner([OnMachine("a", "done"), OnMachine("b", "done", { runner: "other-runner" })])
        ).toBeUndefined();
        expect(sharedRunner([here("a", "done", { runner: Machine })])).toBeUndefined();
        expect(sharedRunner([])).toBeUndefined();
    });

    it("names the machine on the link to the remote run and on the remote log of a red run", () => {
        expect(remoteRunOf(OnMachine("Typecheck", "done"))).toEqual({
            runid: 9154,
            url: `${RunUrl}/job/Typecheck`,
            runner: Machine,
        });
        expect(remoteRunOf(Mixed.steps[1]).runner).toBeUndefined();
        const red = ciRun([OnMachine("vitest", "failed")], { state: "failure" });
        expect(failedRemoteRunner(red)).toBe(Machine);
        expect(failedRemoteRunner(ciRun([away("vitest", "failed", [remote("Frontend", "failed")])]))).toBeUndefined();
        expect(failedRemoteRunner({ ...red, source: "github" })).toBeUndefined();
    });
});

describe("the words in French", () => {
    beforeAll(() => I18nModel.getInstance().setLanguageSetting("fr"));
    afterAll(() => I18nModel.getInstance().setLanguageSetting("en"));

    it("say the place, the count and the reason in French", () => {
        expect(runPlaceTags(Mixed).map((tag) => tag.text)).toEqual(["Cet ordinateur · 2", "GitHub · 2"]);
        expect(handedSummary([Mixed])).toBe("2 jobs confiés à GitHub");
        expect(stepWhere(Mixed.steps[3]).text).toBe("ici · a besoin de cet ordinateur");
        expect(stepMeta(away("a", "running", [remote("A", "todo")]), Now)).toBe("en file sur GitHub");
    });
});
