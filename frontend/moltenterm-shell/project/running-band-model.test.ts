// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from "vitest";
import { CiJobRecord, CiState } from "../mission/ci-model";
import { RunRecord } from "../mission/mission-model";
import { ciJobPhases, workBandRow } from "../mission/run-row-model";
import { bandWork, buildInBand } from "./running-band-model";

const build = (extra: Partial<RunRecord> = {}) =>
    ({
        id: "b1",
        dir: "/p",
        kind: "build",
        stepid: "gold",
        title: "Gold",
        command: "x",
        startedat: 1,
        state: "running",
        phases: [],
        logsize: 0,
        ...extra,
    }) as RunRecord;

describe("the build in the band (#2188)", () => {
    it("is there while it runs, and once it failed or was interrupted until it is closed", () => {
        expect(buildInBand(build())).toBe(true);
        expect(buildInBand(build({ state: "failure" }))).toBe(true);
        expect(buildInBand(build({ state: "lost" }))).toBe(true);
        expect(buildInBand(build({ state: "failure", closed: true }))).toBe(false);
    });

    it("leaves when it succeeded or was cancelled, and when there is none", () => {
        expect(buildInBand(build({ state: "success" }))).toBe(false);
        expect(buildInBand(build({ state: "cancelled" }))).toBe(false);
        expect(buildInBand(null)).toBe(false);
    });
});

const ci: CiState = {
    runs: [
        {
            id: "c1",
            dir: "/p",
            sha: "s",
            tree: "t",
            branch: "feature/2",
            startedat: 100,
            status: "running",
            jobs: [
                { name: "lint", status: "success" },
                { name: "test", status: "running" },
            ],
        },
    ],
    running: "c1",
    branches: [],
};

const runs = [
    { id: "b1", kind: "build", stepid: "gold", title: "Gold", state: "running", startedat: 50, phases: ["compile"] },
    { id: "s1", kind: "step", stepid: "deploy", title: "Deploy", state: "running", startedat: 60, phases: [] },
] as RunRecord[];

const session = { tag: "v1.2.0-rc.1", version: "1.2.0", channel: "rc" as const, startedat: 70 };

describe("what the band lists besides the build and the release followed (#2188)", () => {
    it("lists the CI run of a branch and the running steps", () => {
        const work = bandWork(ci, runs, null, { pipelined: true });
        expect(work.map((w) => [w.kind, w.label])).toEqual([
            ["ci", "CI on feature/2"],
            ["step", "Deploy"],
        ]);
    });

    // #2188 left the trunk's CI to its line in Now; #2613 follows every CI of the project in the band, the validated
    // mockup showing "CI on develop" there, and that line says "running, see above" meanwhile.
    it("lists the trunk's CI like any other branch's, and the builds only on the build row", () => {
        const onTrunk: CiState = { ...ci, runs: [{ ...ci.runs[0], branch: "develop" }] };
        const work = bandWork(onTrunk, runs, null, { pipelined: true });
        expect(work.map((w) => [w.kind, w.label])).toEqual([
            ["ci", "CI on develop"],
            ["step", "Deploy"],
        ]);
    });

    it("lists the release as a plain run only when no pipeline follows it", () => {
        expect(bandWork(null, [], session, { pipelined: true })).toEqual([]);
        expect(bandWork(null, [], session, { pipelined: false }).map((w) => w.kind)).toEqual(["release"]);
    });

    it("lists nothing when nothing runs, and nothing of a CI that ended", () => {
        expect(bandWork(null, [], null, { pipelined: true })).toEqual([]);
        expect(bandWork({ ...ci, running: undefined }, [], null, { pipelined: true })).toEqual([]);
    });
});

describe("workBandRow", () => {
    it("is a working row with its name, its detail, its start and a segment per job", () => {
        const [item] = bandWork(ci, [], null, { pipelined: true });
        expect(workBandRow(item, 1_000)).toMatchObject({
            kind: "work",
            tone: "working",
            name: "CI on feature/2",
            context: "1/2 jobs",
            startedat: 100,
            phases: [
                { id: "lint", label: "lint", status: "done", fill: 1, current: false, progress: "" },
                { id: "test", label: "test", status: "running", current: true },
            ],
        });
    });

    it("has no segments for a run that has no jobs", () => {
        const [item] = bandWork(null, runs, null, { pipelined: true });
        expect(item.kind).toBe("step");
        expect(workBandRow(item, 1_000).phases).toEqual([]);
    });
});

describe("the jobs of a CI run, one segment each (#2613)", () => {
    const Now = 1_000_000;
    const job = (name: string, status: CiJobRecord["status"], extra: Partial<CiJobRecord> = {}): CiJobRecord => ({
        name,
        status,
        ...extra,
    });

    it("says done, running and left in the order the run lists its jobs", () => {
        const phases = ciJobPhases(
            [
                job("ledger", "success"),
                job("lint", "success"),
                job("vitest", "running", { startedat: Now - 103_000 }),
                job("gotest", "queued"),
            ],
            Now
        );
        expect(phases.map((p) => [p.label, p.status, p.fill, p.current])).toEqual([
            ["ledger", "done", 1, false],
            ["lint", "done", 1, false],
            ["vitest", "running", 0.4, true],
            ["gotest", "todo", 0, false],
        ]);
    });

    it("gives the running job the time it has run, and no other job one", () => {
        const phases = ciJobPhases(
            [
                job("lint", "success", { startedat: Now - 9_000, finishedat: Now - 5_000 }),
                job("vitest", "running", { startedat: Now - 103_000 }),
            ],
            Now
        );
        expect(phases.map((p) => p.progress)).toEqual(["", "1 min 43"]);
    });

    it("leaves the time out for a running job that has no start yet", () => {
        expect(ciJobPhases([job("vitest", "running")], Now)[0].progress).toBe("");
    });

    it("names a failed job, an interrupted one, and leaves a cancelled one with those not run", () => {
        const phases = ciJobPhases([job("a", "failure"), job("b", "interrupted"), job("c", "cancelled")], Now);
        expect(phases.map((p) => [p.status, p.current, p.fill])).toEqual([
            ["failed", true, 1],
            ["failed", true, 1],
            ["todo", false, 0],
        ]);
    });

    it("shows the job's title when the project gives one, its name otherwise", () => {
        const phases = ciJobPhases([job("t", "queued", { title: "Type check" }), job("l", "queued")], Now);
        expect(phases.map((p) => p.label)).toEqual(["Type check", "l"]);
    });

    it("says each state in words, for assistive technologies", () => {
        const phases = ciJobPhases(
            [job("a", "success"), job("b", "running"), job("c", "queued"), job("d", "failure")],
            Now
        );
        expect(phases.map((p) => p.says)).toEqual(["done", "running", "to come", "failed"]);
    });

    it("has none for a missing job list", () => {
        expect(ciJobPhases(undefined, Now)).toEqual([]);
        expect(ciJobPhases(null, Now)).toEqual([]);
    });
});
