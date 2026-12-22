// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The tune's nudge above the CI/CD panel (#2983, FR-MC-052, AC-4): one line per change, Tune and Not now, and nothing else. It
// is a line of the panel and never a dialog, a notification or a tab opened unasked, and a panel with nothing to say draws
// nothing at all. What says a change once is the backend's (pkg/molten/mission/ci_tune_test.go); the pixels are proven on the
// preview server (cicd-tune).

import fs from "node:fs";
import path from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { TuneChange } from "./ci-tune-model";
import { TuneNudgeLine } from "./ci-tune-nudge";

// Read while the file is collected, which has no timeout (AGENTS.md, "Load-proof tests").
const NudgeSource = fs.readFileSync(path.resolve(__dirname, "ci-tune-nudge.tsx"), "utf8");

const visibility: TuneChange = {
    signature: "visibility:public",
    kind: "visibility",
    message: "The repository became public: GitHub runs its jobs at no cost.",
    messagetext: { code: "resources.tune.nudge.public" },
};

const waits: TuneChange = {
    signature: "waits:gotest",
    kind: "waits",
    subject: "gotest",
    message: "Go tests waited for a heavy-work slot in 14 of its last 20 runs (11 min on average).",
    messagetext: {
        code: "resources.tune.nudge.waits",
        vars: { job: "Go tests", waited: "14", runs: "20", minutes: "11" },
    },
};

const text = (markup: string) =>
    markup
        .replace(/<[^>]+>/g, " ")
        .replace(/&#x27;/g, "'")
        .replace(/\s+/g, " ")
        .trim();

const render = (changes: TuneChange[]) =>
    renderToStaticMarkup(<TuneNudgeLine changes={changes} onTune={() => {}} onNotNow={() => {}} />);

describe("the nudge line", () => {
    it("draws nothing when no change is to say", () => {
        expect(render([])).toBe("");
    });

    it("says a change in one line, with the engine's words, and offers Tune and Not now", () => {
        const markup = render([visibility]);
        const words = text(markup);
        expect(markup).toContain('data-testid="tune-nudge"');
        expect(markup.match(/data-testid="tune-nudge-line"/g)).toHaveLength(1);
        expect(words).toContain("The repository became public: GitHub runs its jobs at no cost.");
        expect(words).toContain("MoltenTerm can propose where each job runs and a new heavy-work budget.");
        expect(markup).toContain('data-testid="tune-nudge-open"');
        expect(markup).toContain('data-testid="tune-nudge-dismiss"');
        expect(words).toContain("Tune");
        expect(words).toContain("Not now");
    });

    it("says several changes on their own lines in the one callout, and works the job's name into the words", () => {
        const markup = render([visibility, waits]);
        expect(markup.match(/data-testid="tune-nudge"/g)).toHaveLength(1);
        expect(markup.match(/data-testid="tune-nudge-line"/g)).toHaveLength(2);
        expect(text(markup)).toContain(
            "Go tests waited for a heavy-work slot in 14 of its last 20 runs (11 min on average)."
        );
    });

    it("is a note and not a warning unless a change says it is one, and never orange", () => {
        expect(render([visibility])).toContain('data-tone="info"');
        expect(render([{ ...visibility, warn: true }])).toContain('data-tone="warning"');
        expect(render([visibility])).not.toContain("molten-btn-wave");
    });
});

describe("what the nudge never does", () => {
    it("opens no dialog, sends no notification and asks for no polling of its own", () => {
        expect(NudgeSource).not.toMatch(/Notification|setInterval|setTimeout|everyInPanel|createPortal|openDialog/);
    });

    it("answers a change once, by its signature, whatever the developer chooses", () => {
        expect(NudgeSource).toContain("ciTuneNudgeAck(dir, signatures)");
        expect(NudgeSource).toMatch(/onTune=\{\(\) => \{\s*answer\(\);\s*onTune\(\);\s*\}\}/);
        expect(NudgeSource).toContain("onNotNow={answer}");
    });
});
