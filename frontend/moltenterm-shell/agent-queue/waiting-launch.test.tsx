// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// A launch in line, drawn next to the real agents (FR-MC-056, #2995, AC-3 to AC-5): not an agent (an empty seat, never a
// portrait or a live state), its place in the line, why it waits, the controls of both surfaces, a failed start worded
// by its code. Markup of synthetic launches only; the controls' calls are the store's (agent-queue-store.test.ts).

import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/app/store/wps", () => ({ waveEventSubscribeSingle: () => {} }));
vi.mock("@/app/store/wshrpcutil", () => ({
    TabRpcClient: { wshRpcCall: async () => ({ at: 1, available: 0, launches: [] }) },
}));
vi.mock("../ws-resubscribe", () => ({ onEventsResubscribed: () => {} }));

import type { QueueLaunch } from "./agent-queue-model";
import { Seat, WaitingCard, WaitingLine } from "./waiting-launch";

const Now = 1_000_000_000_000;

function launch(id: string, over: Partial<QueueLaunch> = {}): QueueLaunch {
    return {
        id,
        dir: "/p/orbit",
        ticket: 418,
        title: "Export the usage as CSV",
        ticketurl: "https://github.test/orbit/issues/418",
        provider: "claude",
        agentname: "Claude Code",
        branch: "feature/418-export",
        priority: "normal",
        state: "waiting",
        position: 2,
        projectposition: 1,
        why: "queue",
        ...over,
    };
}

const Line = [
    launch("a", { position: 2, projectposition: 1 }),
    launch("b", { position: 4, projectposition: 2, ticket: 419, title: "Second one" }),
    launch("c", { position: 5, projectposition: 3, ticket: 420, title: "Third one" }),
    launch("other", { dir: "/p/other", position: 3, projectposition: 1, ticket: 77 }),
];

const projectRow = (l: QueueLaunch, over: { now?: number } = {}) =>
    renderToStaticMarkup(<WaitingLine launch={l} line={Line.slice(0, 3)} all={Line} now={over.now ?? Now} />);
const brokkRow = (l: QueueLaunch, over: { now?: number } = {}) =>
    renderToStaticMarkup(<WaitingCard launch={l} line={Line} all={Line} now={over.now ?? Now} />);

describe("a launch in line is not an agent (AC-3)", () => {
    it("has an empty seat with its number, and neither a portrait nor a live state", () => {
        for (const html of [projectRow(Line[0]), brokkRow(Line[0])]) {
            expect(html).toContain('data-seat="waiting"');
            expect(html).not.toContain('data-testid="agent-mini"');
            expect(html).not.toContain("mt-sb-mini");
            expect(html).not.toContain("data-state-mark");
        }
        expect(projectRow(Line[0])).toMatch(/data-seat="waiting"[^>]*>1</);
        expect(brokkRow(Line[0])).toMatch(/data-seat="waiting"[^>]*>2</);
    });

    it("has the number of the ticket and its title, linked to the ticket", () => {
        const html = projectRow(Line[0]);
        expect(html).toContain("#418");
        expect(html).toContain("Export the usage as CSV");
        expect(html).toContain('data-url="https://github.test/orbit/issues/418"');
        expect(html).toContain('data-link="ticket"');
    });

    it("keeps the ticket as plain text while its address is not known", () => {
        const html = projectRow(launch("a", { ticketurl: "" }));
        expect(html).toContain("#418");
        expect(html).not.toContain("data-url=");
    });

    it("is not the live row of an agent: no working, waiting or done mark", () => {
        const html = brokkRow(Line[0]);
        expect(html).not.toMatch(/data-testid="state-mark"/);
        expect(html).toContain('data-testid="brokk-launch-row"');
    });
});

describe("the place in the line", () => {
    it("says the head of the project's line in full and the others short, in the project's own order", () => {
        expect(projectRow(Line[0])).toContain("1 of 3 in line");
        expect(projectRow(Line[1])).toContain(">2 of 3<");
        expect(projectRow(Line[2])).toContain(">3 of 3<");
    });

    it("tells, on hover, the computer's place as well as the project's", () => {
        expect(projectRow(Line[1])).toContain("In this project: 2. On this computer: 4 of 4.");
    });

    it("counts the computer's whole line in Brokk's panel", () => {
        expect(brokkRow(Line[0])).toContain("In line · 2 of 4");
        expect(brokkRow(Line[3])).toContain("In line · 3 of 4");
    });
});

describe("why it waits", () => {
    it("says it under the title, in both surfaces", () => {
        expect(projectRow(launch("a", { why: "loaded" }))).toContain("Starts when this computer has room");
        expect(brokkRow(launch("a", { why: "memory" }))).toContain("Starts when memory frees up");
        expect(projectRow(launch("a", { why: "after", waitingfor: 398 }))).toContain("Starts after #398 is merged");
    });

    it("names the project and the agent in Brokk's row, where the Project view's line already is in its project", () => {
        const card = brokkRow(Line[0]);
        expect(card).toContain("orbit");
        expect(card).toContain("Claude Code");
        expect(projectRow(Line[0])).not.toContain("Claude Code");
    });

    it("marks a priority that is not the usual one", () => {
        expect(projectRow(launch("a", { priority: "high" }))).toContain('data-testid="launch-priority"');
        expect(brokkRow(launch("a", { priority: "low" }))).toContain(">Low<");
        expect(projectRow(launch("a"))).not.toContain('data-testid="launch-priority"');
    });
});

describe("what the developer does from either surface (AC-4)", () => {
    it("moves it up and down, removes it, or starts it now", () => {
        for (const html of [projectRow(Line[1]), brokkRow(Line[1])]) {
            for (const id of ["launch-up", "launch-down", "launch-remove", "launch-start-now"]) {
                expect(html, id).toContain(`data-testid="${id}"`);
            }
            expect(html).toContain('aria-label="Start #419 now"');
        }
    });

    it("cannot move the head of its project's line up, nor its tail down", () => {
        const head = projectRow(Line[0]);
        expect(head).toMatch(/<button[^>]*disabled=""[^>]*data-testid="launch-up"/);
        expect(head).not.toMatch(/<button[^>]*disabled=""[^>]*data-testid="launch-down"/);
        const tail = brokkRow(Line[2]);
        expect(tail).toMatch(/<button[^>]*disabled=""[^>]*data-testid="launch-down"/);
        expect(tail).not.toMatch(/<button[^>]*disabled=""[^>]*data-testid="launch-up"/);
    });

    it("gives each icon a name for assistive technology and a tip, never a native title", () => {
        const html = projectRow(Line[1]);
        for (const label of ["Move up", "Move down", "Remove from the line"]) {
            expect(html).toContain(`aria-label="${label}"`);
            expect(html).toContain(`data-tip="${label}"`);
        }
        expect(html).not.toContain(" title=");
    });

    it("keeps the controls out of a row that is starting", () => {
        const html = projectRow(launch("a", { state: "starting", position: 0, projectposition: 0 }));
        expect(html).not.toContain('data-testid="launch-start-now"');
        expect(html).not.toContain('data-testid="launch-up"');
    });

    it("gives the place way to the controls only in a row that has some, so a word that has no controls stays", () => {
        expect(projectRow(Line[1])).toContain("data-acts");
        expect(projectRow(launch("a", { state: "starting", position: 0, projectposition: 0 }))).not.toContain(
            "data-acts"
        );
        expect(projectRow(launch("a", { state: "held", errorcode: "worktree", position: 0 }))).not.toContain(
            "data-acts"
        );
    });
});

describe("a launch being started", () => {
    it("has dominoes in its seat and says what the launcher does", () => {
        const starting = launch("a", { state: "starting", position: 0, projectposition: 0 });
        for (const html of [projectRow(starting), brokkRow(starting)]) {
            expect(html).toContain('data-seat="starting"');
            expect(html).toContain("Starting");
            expect(html).toContain("Opening its worktree and its terminal");
        }
    });

    it("keeps its row once started, until the agent shows, and says so when the terminal is late", () => {
        const started = launch("a", {
            state: "started",
            blockid: "b1",
            tabid: "t1",
            workspaceid: "w1",
            startedat: Now,
            position: 0,
            projectposition: 0,
        });
        expect(projectRow(started, { now: Now + 1000 })).toContain("Opening its worktree and its terminal");
        expect(projectRow(started, { now: Now + 1000 })).not.toContain('data-testid="launch-go"');
        const late = projectRow(started, { now: Now + 60_000 });
        expect(late).toContain("Started · its terminal has not shown yet");
        expect(late).toContain('data-testid="launch-go"');
        expect(brokkRow(started, { now: Now + 60_000 })).toContain('data-testid="launch-go"');
    });
});

describe("a start that failed (AC-5)", () => {
    const raw = "exit status 128: fatal: a branch named 'feature/418-export' already exists";
    const held = (over: Partial<QueueLaunch>) =>
        launch("a", { state: "held", position: 0, projectposition: 0, why: "failed", error: raw, ...over });

    it("says what failed and what to do in a sentence, never the launcher's own line", () => {
        const html = projectRow(held({ errorcode: "branchleft" }));
        expect(html).toContain("Its branch feature/418-export is left from an earlier try.");
        expect(html).not.toContain("fatal");
        expect(html).not.toContain("exit status");
        expect(brokkRow(held({ errorcode: "worktree" }))).not.toContain("exit status");
    });

    it("has an exclamation mark in its seat and the words for what it is", () => {
        const html = brokkRow(held({ errorcode: "worktree" }));
        expect(html).toContain('data-seat="held"');
        expect(html).toContain("Could not start");
    });

    it("offers to try again, to clean the branches when one is left, and to remove", () => {
        const html = projectRow(held({ errorcode: "branchleft" }));
        expect(html).toContain('data-testid="launch-try-again"');
        expect(html).toContain('data-testid="launch-clean-branches"');
        expect(html).toContain('data-testid="launch-remove"');
        expect(html).not.toContain('data-testid="launch-start-now"');
    });

    it("offers to copy the detail only where the sentence sends to the log", () => {
        expect(projectRow(held({ errorcode: "worktree" }))).toContain('data-testid="launch-copy-detail"');
        expect(projectRow(held({ errorcode: "branchleft" }))).not.toContain('data-testid="launch-copy-detail"');
    });

    it("does not offer to try again for an agent that is not installed, which a retry cannot bring", () => {
        const html = projectRow(launch("a", { errorcode: "noagent", agentname: "Codex", why: "retry", error: raw }));
        expect(html).toContain("Codex is not installed on this computer.");
        expect(html).not.toContain('data-testid="launch-try-again"');
        expect(html).toContain('data-testid="launch-remove"');
    });

    it("ends Brokk's row with the remove icon, where the Project view has the word", () => {
        const failed = held({ errorcode: "worktree" });
        expect(brokkRow(failed)).toContain('aria-label="Remove from the line"');
        expect(projectRow(failed)).toContain(">Remove<");
    });
});

describe("the seat", () => {
    it("shows its number while it waits, dominoes while it starts and an exclamation mark when it needs a hand", () => {
        expect(renderToStaticMarkup(<Seat kind="waiting" number={3} />)).toContain(">3<");
        expect(renderToStaticMarkup(<Seat kind="starting" />)).toContain("mt-q-seat-dom");
        expect(renderToStaticMarkup(<Seat kind="held" />)).toContain(">!<");
    });

    it("is decoration: assistive technology reads the row's own words", () => {
        expect(renderToStaticMarkup(<Seat kind="waiting" number={1} />)).toContain("aria-hidden");
    });
});
