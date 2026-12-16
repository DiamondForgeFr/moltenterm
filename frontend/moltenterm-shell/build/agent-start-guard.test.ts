// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Past what this computer takes, MoltenTerm asks before it starts an agent, and never refuses (#2770, FR-SHELL-161).
// Every start of an agent the developer clicked goes through one question (agent-start/agent-start-model.ts: mayStart,
// drawn by AgentStartConfirm). The guard reads the sources: a surface that starts an agent without asking, or a new path
// that calls one of the starts below from another file, fails. It scans while the file is collected, so a loaded machine
// never stretches the scan past a test's own timeout.

import { readdirSync, readFileSync } from "fs";
import { join, resolve } from "path";
import { describe, expect, it } from "vitest";

const Root = resolve(__dirname, "../../..");
const Shell = "frontend/moltenterm-shell/";

// The paths that ask: the files that start the agent or draw the question, and what each must hold.
const AskingPaths: { path: string; file: string; has: string[] }[] = [
    {
        path: "the companion's Start",
        file: `${Shell}companion/companion-view.tsx`,
        has: ["mayStart(", "startCompanionAgent(", "<AgentStartConfirm"],
    },
    {
        path: "the review session",
        file: `${Shell}review/review-tab-model.ts`,
        has: ["mayStart(", "startReviewSession(", "startPrompt"],
    },
    {
        path: "the review session's panel",
        file: `${Shell}review/review-ai-view.tsx`,
        has: ["<AgentStartConfirm", "review.startPrompt"],
    },
    {
        path: "the release's agent",
        file: `${Shell}mission/release-resolve.tsx`,
        has: ["mayStart(", "actions.resolve(", "<AgentStartConfirm"],
    },
    {
        path: "the brainstorm's hand-off",
        file: `${Shell}brainstorm/brainstorm-launch-store.ts`,
        has: ["mayStart(", "HandoffStartCommand", "handoffPrompt"],
    },
    {
        path: "the hand-off card",
        file: `${Shell}brainstorm/brainstorm-launch.tsx`,
        has: ["<AgentStartConfirm", "model.handoffPrompt"],
    },
    {
        path: "Restart work and the Integration panel's agents",
        file: `${Shell}reviews/agent-choice.tsx`,
        has: ["validateAgentChoice(", "mayStart(", "answerAgentChoice(pending"],
    },
    {
        path: "the dialog of those agents",
        file: `${Shell}reviews/agent-choice-dialog.tsx`,
        has: ["validateAgentChoice(", "<AgentStartConfirm", "new StartPrompt()"],
    },
];

// What starts an agent, and the files that may call it: the ones above, and the file that defines it.
const Starts: { call: string; allowed: string[] }[] = [
    { call: "startCompanionAgent(", allowed: [`${Shell}companion/companion-attach.ts`, `${Shell}companion/companion-view.tsx`] },
    { call: "startReviewSession(", allowed: [`${Shell}review/review-session.ts`, `${Shell}review/review-tab-model.ts`] },
    { call: "answerAgentChoice(", allowed: [`${Shell}reviews/agent-choice.tsx`] },
    { call: "HandoffStartCommand", allowed: [`${Shell}brainstorm/brainstorm-boot.ts`, `${Shell}brainstorm/brainstorm-launch-store.ts`] },
    { call: "actions.resolve(", allowed: [`${Shell}mission/release-resolve.tsx`] },
];

// Starts of an agent the developer clicks that do not ask yet, each with why. The follow-up is a ticket of its own.
const NotAsking: { file: string; why: string }[] = [
    {
        file: `${Shell}palette/palette-actions.ts`,
        why: "the command palette's agent entries type the agent into a pane the palette opens: its overlay has no place for a question yet",
    },
    {
        file: `${Shell}reviews/carry-gesture.ts`,
        why: "Hand it to the agent is the action of a notification (FR-REL-008): a notification has no place for a question yet, and the agent works out of sight",
    },
    {
        file: `${Shell}sidebar/view-pins-store.ts`,
        why: "the agent slot of a pinned view types the agent into its terminal: a one-line banner with no place for a question yet",
    },
];

function sourceFiles(): string[] {
    const files: string[] = [];
    for (const rel of readdirSync(join(Root, "frontend"), { recursive: true }) as string[]) {
        const path = `frontend/${rel.split("\\").join("/")}`;
        if (!/\.tsx?$/.test(path) || /\.test\.tsx?$/.test(path) || path.includes("node_modules")) {
            continue;
        }
        if (path.startsWith(Shell) && !path.includes("/build/")) {
            files.push(path);
        }
    }
    return files;
}

const Sources = new Map(sourceFiles().map((path) => [path, readFileSync(join(Root, path), "utf8")]));
const AnswerDrawers = [...Sources]
    .filter(([path, source]) => path !== `${Shell}agent-start/agent-start-confirm.tsx` && source.includes("agentStart.anyway"))
    .map(([path]) => path);

describe("an agent MoltenTerm starts past what this computer takes asks first, never refuses (#2770)", () => {
    it("scans the shell's sources", () => {
        expect(Sources.size).toBeGreaterThan(200);
    });

    for (const entry of AskingPaths) {
        it(`${entry.path} asks: ${entry.file}`, () => {
            const source = Sources.get(entry.file);
            expect(source, `${entry.file} is missing`).toBeDefined();
            for (const piece of entry.has) {
                expect(source, `${entry.file} lost ${piece}`).toContain(piece);
            }
        });
    }

    for (const start of Starts) {
        it(`${start.call.trim()} is called only where the question is asked`, () => {
            const callers = [...Sources].filter(([, source]) => source.includes(start.call)).map(([path]) => path);
            const loose = callers.filter((path) => !start.allowed.includes(path));
            expect(loose, `a start of an agent that does not ask: ${loose.join(", ")}`).toEqual([]);
        });
    }

    it("the dialog never answers a choice without asking: it answers through validateAgentChoice", () => {
        const dialog = Sources.get(`${Shell}reviews/agent-choice-dialog.tsx`) ?? "";
        expect(dialog).not.toContain("answerAgentChoice(");
    });

    it("the answers of the question are drawn once, by AgentStartConfirm on the suite's inline confirm", () => {
        expect(Sources.get(`${Shell}agent-start/agent-start-confirm.tsx`)).toContain("<InlineConfirm");
        expect(AnswerDrawers, "a surface that draws the answers of the question again").toEqual([]);
    });

    it("lists the starts that do not ask yet, each with its reason, and they still exist", () => {
        for (const entry of NotAsking) {
            expect(entry.why.length, entry.file).toBeGreaterThan(30);
            expect(Sources.has(entry.file), `${entry.file} no longer exists: drop it from the list`).toBe(true);
        }
    });
});
