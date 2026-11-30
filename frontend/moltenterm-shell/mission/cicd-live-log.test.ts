// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Which job's log the local CI's unfolded row shows (#2696): the one that runs, else the one that failed, else the last.

import { describe, expect, it } from "vitest";
import type { CicdRun, CicdStep } from "./cicd-live-client";
import { cicdLogJob } from "./cicd-live-log";

function run(steps: CicdStep[]): CicdRun {
    return { id: "ci:1", source: "ci", place: "local", ref: "1", state: "running", steps };
}

const step = (id: string, status: CicdStep["status"]): CicdStep => ({ id, name: id, status });

describe("the job whose log goes beside a local CI run's steps", () => {
    it("is the job that runs", () => {
        expect(cicdLogJob(run([step("a", "done"), step("b", "running"), step("c", "todo")]))).toBe("b");
    });

    it("is the job that failed when none runs, the first one when several did", () => {
        expect(cicdLogJob(run([step("a", "done"), step("b", "failed"), step("c", "failed")]))).toBe("b");
    });

    it("keeps the running job over a failed one the run went on past", () => {
        expect(cicdLogJob(run([step("a", "failed"), step("b", "running")]))).toBe("b");
    });

    it("is the last job of a run that ended well, and the preparation before any job exists", () => {
        expect(cicdLogJob(run([step("a", "done"), step("b", "done")]))).toBe("b");
        expect(cicdLogJob(run([]))).toBe("prepare");
    });
});
