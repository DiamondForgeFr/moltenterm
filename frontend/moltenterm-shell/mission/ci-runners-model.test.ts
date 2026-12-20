// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// A machine of the project's own as a runner of its remote CI (#2982): the counts of the block's line, the marks of the
// states, the words that come from the answer, and the commands of the guide (which carry a label and a repository, never an
// address, a key or a token of the developer's).

import { describe, expect, it } from "vitest";
import {
    CiRunner,
    CiRunners,
    exposedNames,
    handedJobName,
    listWords,
    repositoryExposure,
    runnerJobTitles,
    runnerMark,
    runnerSource,
    tallyRunners,
    workflowPathOf,
} from "./ci-runners-model";
import { guideCommands, newRunnerPage } from "./runner-guide-model";

function runner(partial: Partial<CiRunner>): CiRunner {
    return {
        label: "vps-atelier",
        from: "pipeline",
        file: ".molten/project.json",
        field: "ci.runner",
        state: "online",
        registered: 1,
        jobs: [],
        files: [],
        handed: [],
        ...partial,
    };
}

function answer(runners: CiRunner[], partial: Partial<CiRunners> = {}): CiRunners {
    return { dir: "/p", saasfoundry: false, problems: 0, runners, ...partial };
}

describe("the Remote CI block's counts", () => {
    it("counts GitHub's hosted runners as a row, always", () => {
        expect(tallyRunners(answer([])).rows).toBe(1);
        expect(tallyRunners(answer([runner({})])).rows).toBe(2);
        expect(tallyRunners(null).rows).toBe(1);
    });

    it("counts what is offline apart from what is unknown, and what is to fix", () => {
        const tally = tallyRunners(
            answer([
                runner({ label: "a", state: "offline" }),
                runner({ label: "b", state: "unknown" }),
                runner({ label: "c", unused: true }),
                runner({ label: "d", exposed: [".github/workflows/ci.yml › Backend"] }),
                runner({ label: "e" }),
            ])
        );
        expect(tally).toEqual({ rows: 6, offline: 1, unknown: 1, fix: 2 });
    });
});

describe("the mark of a state", () => {
    it("is the ready dot online, the dominoes busy, and the hollow dot for what is off or not known: nothing failed", () => {
        expect(runnerMark("online")).toBe("ready");
        expect(runnerMark("busy")).toBe("dominos");
        expect(runnerMark("offline")).toBe("draft");
        expect(runnerMark("unknown")).toBe("draft");
        for (const state of ["online", "busy", "offline", "unknown"] as const) {
            expect(runnerMark(state), `${state} is never the red state`).not.toBe("blocked");
        }
    });
});

describe("the words taken from the answer", () => {
    it("names where the label is written", () => {
        expect(runnerSource(runner({}))).toBe(".molten/project.json › ci.runner");
        expect(
            runnerSource(
                runner({ from: "manifest", file: ".saasfoundry.json", field: "ci.resources.machines[0].label" })
            )
        ).toBe(".saasfoundry.json › ci.resources.machines[0].label");
    });

    it("names the jobs that run on the machine by their titles, else their names", () => {
        expect(runnerJobTitles(runner({ jobs: [{ name: "gotest", title: "Go tests" }, { name: "lint" }] }))).toEqual([
            "Go tests",
            "lint",
        ]);
    });

    it("names the job this computer's own run handed to the machine", () => {
        expect(handedJobName(runner({}))).toBe("");
        expect(
            handedJobName(runner({ handed: [{ run: "7", job: "gotest", title: "Go tests", page: "https://x/y" }] }))
        ).toBe("Go tests");
        expect(handedJobName(runner({ handed: [{ run: "7", job: "gotest" }] }))).toBe("gotest");
    });

    it("softens the warning only on a repository known to be private or internal: an unknown visibility counts as public", () => {
        const answer = (visibility?: string): CiRunners => ({
            dir: "/p",
            saasfoundry: false,
            problems: 0,
            runners: [],
            visibility,
        });
        expect(repositoryExposure(answer("public"))).toBe("public");
        expect(repositoryExposure(answer("private"))).toBe("closed");
        expect(repositoryExposure(answer("internal"))).toBe("closed");
        for (const visibility of ["unknown", "", undefined]) {
            expect(repositoryExposure(answer(visibility)), String(visibility)).toBe("unknown");
        }
        expect(repositoryExposure(null)).toBe("unknown");
    });

    it("shortens the jobs a fork could start to their file and name", () => {
        expect(exposedNames(runner({ exposed: [".github/workflows/ci.yml › Backend"] }))).toEqual(["ci.yml › Backend"]);
        expect(exposedNames(runner({ exposed: [".github/workflows/ci.yml › build/test", "ci.yml › lint"] }))).toEqual([
            "ci.yml › build/test",
            "ci.yml › lint",
        ]);
    });

    it("lists words the way the language does", () => {
        expect(listWords(["Typecheck", "Vitest", "Go tests"])).toMatch(/^Typecheck, Vitest,? and Go tests$/);
        expect(listWords(["Go tests"])).toBe("Go tests");
    });

    it("finds the workflow file to open in the catalogue, else under the project", () => {
        const workflows = [{ file: "ci.yml", path: "/p/.github/workflows/ci.yml" }];
        expect(workflowPathOf(".github/workflows/ci.yml", workflows, "/p")).toBe("/p/.github/workflows/ci.yml");
        expect(workflowPathOf(".github/workflows/other.yml", workflows, "/p")).toBe("/p/.github/workflows/other.yml");
    });
});

describe("the guide's commands", () => {
    const comments = {
        token: "# token",
        machine: "# machine",
        service: "# service",
        pipeline: "# pipeline",
        manifest: "# manifest",
    };

    it("take the repository and the label of the project, else placeholders", () => {
        const known = guideCommands("acme/app", "vps-atelier", comments);
        expect(known.token[1]).toBe(
            "gh api -X POST repos/acme/app/actions/runners/registration-token --jq .token | <clipboard tool>"
        );
        expect(known.machine[1]).toBe(
            "sudo -u <dedicated user> ./config.sh --url https://github.com/acme/app --labels vps-atelier"
        );
        const unknown = guideCommands("", "", comments);
        expect(unknown.token[1]).toContain("repos/<owner>/<repo>/");
        expect(unknown.workflow.join("\n")).toContain("runs-on: [self-hosted, <label>]");
        expect(unknown.pipeline[1]).toBe('"ci": { "runner": "<label>", "jobs": [ … ] }');
    });

    // The registration token is a secret that opens the machine to the repository: it never goes where MoltenTerm or an agent
    // reads. Not on a command line (config.sh asks for it, which keeps it out of the shell's history), not on the screen of a
    // terminal MoltenTerm hosts (it goes to the clipboard, from a terminal outside MoltenTerm).
    it("never put the registration token on a command line or on the screen", () => {
        const commands = guideCommands("acme/app", "vps-atelier", comments);
        const lines = Object.values(commands)
            .flat()
            .filter((line) => !line.startsWith("#"));
        expect(lines.filter((line) => /--token\b|\$\{?\w*token/i.test(line))).toEqual([]);
        const request = lines.filter((line) => line.includes("registration-token"));
        expect(request).toHaveLength(1);
        expect(request[0]).toMatch(/--jq \.token \| <clipboard tool>$/);
    });

    it("register the runner as the dedicated user and install its service from the administrator account", () => {
        const commands = guideCommands("acme/app", "vps-atelier", comments);
        expect(commands.machine[1]).toMatch(/^sudo -u <dedicated user> \.\/config\.sh /);
        expect(commands.service.slice(1)).toEqual(["sudo ./svc.sh install <dedicated user>", "sudo ./svc.sh start"]);
        expect(commands.machine.join("\n")).not.toContain("svc.sh");
    });

    it("show the condition that keeps the project's own workflows from sending a fork there, a second line only", () => {
        expect(guideCommands("", "", comments).workflow.join("\n")).toContain(
            "github.event.pull_request.head.repo.full_name == github.repository"
        );
    });

    it("name the machine by its label alone: no address, no user, no key, no token of a project's file", () => {
        const commands = guideCommands("acme/app", "vps-atelier", comments);
        const files = [...commands.pipeline, ...commands.manifest].join("\n");
        expect(files).not.toMatch(/\b(host|address|ssh|password|secret|key)\b/i);
        expect(files).not.toMatch(/\d+\.\d+\.\d+\.\d+/);
        expect(files).not.toMatch(/token/i);
    });

    it("link to the repository's page of new runners, when its address is known", () => {
        expect(newRunnerPage("https://github.com/acme/app")).toBe(
            "https://github.com/acme/app/settings/actions/runners/new"
        );
        expect(newRunnerPage("https://github.com/acme/app/")).toBe(
            "https://github.com/acme/app/settings/actions/runners/new"
        );
        expect(newRunnerPage("")).toBe("");
    });
});
