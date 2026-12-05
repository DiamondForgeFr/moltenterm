// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// A project step says what it does and, when it failed, why (#2756): its description under its title, the last
// meaningful line of its output as the reason (the whole line in its tip), the log one click away, and no frame drawn
// inside the block that holds it. Invented steps and logs only.

import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AdapterSteps, StepLogProvider } from "./adapter-steps";
import { failureReason, PipelineDef, RunRecord } from "./mission-model";

const Day = 24 * 60 * 60 * 1000;

const Why = "No public release yet: the first version is a decision, not a derivation.";

const ExplainLog = [
    "\u001b[1mReading the commits since the last public release…\u001b[0m",
    "Found 214 commits on develop.",
    Why,
    "",
].join("\n");

const pipeline = {
    schema: 1,
    name: "orbit-notes",
    steps: [
        {
            id: "explain-next",
            title: "Explain the next version",
            section: "timeline",
            description: "Explains which version comes next, and why, from the commits since the last public release.",
            run: "./scripts/explain-next.sh",
        },
        { id: "lint", title: "Lint", section: "timeline", run: "task lint" },
    ],
} as unknown as PipelineDef;

function run(over: Partial<RunRecord>): RunRecord {
    return {
        id: "r1",
        dir: "/projects/orbit-notes",
        kind: "step",
        stepid: "explain-next",
        command: "./scripts/explain-next.sh",
        startedat: Date.now() - 9 * Day,
        finishedat: Date.now() - 9 * Day + 4000,
        state: "failure",
        exit: 1,
        phases: [],
        logsize: ExplainLog.length,
        ...over,
    };
}

function render(runs: RunRecord[], logs: Record<string, string> = { r1: ExplainLog }) {
    return renderToStaticMarkup(
        <StepLogProvider value={(r) => logs[r.id] ?? ""}>
            <AdapterSteps
                dir="/projects/orbit-notes"
                projectName="orbit-notes"
                pipeline={pipeline}
                runs={runs}
                section="timeline"
            />
        </StepLogProvider>
    );
}

function stepHtml(html: string, id: string): string {
    const start = html.indexOf(`data-testid="adapter-step-${id}"`);
    const ends = pipeline.steps
        .filter((s) => s.id !== id)
        .map((s) => html.indexOf(`data-testid="adapter-step-${s.id}"`, start + 1))
        .filter((at) => at > 0);
    return html.slice(start, ends.length ? Math.min(...ends) : undefined);
}

describe("failureReason (#2756)", () => {
    it("is the last line that says something, without colours", () => {
        expect(failureReason(ExplainLog)).toBe(Why);
    });

    it("passes over the exit codes and the runners' trailers", () => {
        const log = [
            "Error: the staging host refused the upload (403).",
            "npm error code 1",
            "npm error path /projects/orbit-notes",
            "npm error command failed",
            "error Command failed with exit code 1.",
            'task: Failed to run task "deploy": exit status 1',
            "exit status 1",
            "----",
        ].join("\n");
        expect(failureReason(log)).toBe("Error: the staging host refused the upload (403).");
    });

    it("keeps the last line when every line is noise, and is empty for an empty log", () => {
        expect(failureReason("exit status 2\n")).toBe("exit status 2");
        expect(failureReason("")).toBe("");
        expect(failureReason("\n\n")).toBe("");
    });
});

describe("a project step (#2756)", () => {
    it("says what it does, under its title, when the pipeline gives a description", () => {
        const html = stepHtml(render([]), "explain-next");
        expect(html).toContain('data-testid="adapter-step-description"');
        expect(html).toContain("Explains which version comes next, and why");
        const lint = stepHtml(render([]), "lint");
        expect(lint).not.toContain('data-testid="adapter-step-description"');
    });

    it("shows why a failed step failed, the whole line in its tip, even long after", () => {
        const html = stepHtml(render([run({})]), "explain-next");
        const at = html.indexOf('data-testid="adapter-step-reason"');
        expect(at).toBeGreaterThan(0);
        const reason = html.slice(html.lastIndexOf("<", at), html.indexOf("</", at));
        expect(reason).toContain(`data-tip="${Why}"`);
        expect(reason).toContain("truncate");
        expect(reason).toContain(Why);
        expect(html).toContain(">Log<");
    });

    it("says the exit code when the failed step printed nothing", () => {
        const html = stepHtml(render([run({ exit: 3 })], {}), "explain-next");
        expect(html).toContain('data-testid="adapter-step-reason"');
        expect(html).toContain("3");
    });

    it("shows no reason for a step that succeeded, nor for one the developer hid", () => {
        expect(render([run({ state: "success", exit: 0 })])).not.toContain('data-testid="adapter-step-reason"');
        expect(render([run({ closed: true })])).not.toContain('data-testid="adapter-step-reason"');
    });

    it("draws no frame inside its block: no bordered log box", () => {
        const html = render([run({ state: "running", finishedat: undefined, exit: undefined })]);
        expect(html).not.toMatch(/<pre[^>]*\bborder\b/);
        expect(html).not.toMatch(
            /class="[^"]*\bborder border-border\b[^"]*rounded|class="[^"]*rounded[^"]*\bborder border-border\b/
        );
    });
});
