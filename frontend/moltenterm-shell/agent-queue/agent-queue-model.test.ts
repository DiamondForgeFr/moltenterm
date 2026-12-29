// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What the windows ask of the agent queue (FR-MC-056, #2995): which launches are in line and in which order, where each
// stands, why it waits, what a failed start says. Synthetic launches only.

import { describe, expect, it } from "vitest";
import {
    applyQueue,
    canTryAgain,
    confirmText,
    EmptyQueue,
    failureText,
    hasDetail,
    isHeadOfProject,
    isTailOfProject,
    launchAgentName,
    lineOf,
    lineOfProject,
    needsHand,
    PendingKeepMs,
    pendingStarts,
    placeOf,
    placeTotal,
    priorityLabel,
    projectLine,
    projectName,
    QueueLaunch,
    sameProject,
    startedByBlock,
    TerminalGraceMs,
    terminalLate,
    waitingCount,
    whyText,
} from "./agent-queue-model";

const Now = 1_000_000_000_000;

function launch(id: string, over: Partial<QueueLaunch> = {}): QueueLaunch {
    return {
        id,
        dir: "/p/orbit",
        ticket: 400,
        provider: "claude",
        branch: "feature/400-x",
        priority: "normal",
        state: "waiting",
        ...over,
    };
}

describe("the newest look of the queue wins", () => {
    it("takes a later look and keeps the current one against an older look", () => {
        const first = { at: 10, available: 0, launches: [launch("a")] };
        const second = { at: 20, available: 1, launches: [launch("b")] };
        expect(applyQueue(EmptyQueue, first)).toEqual(first);
        expect(applyQueue(second, first)).toBe(second);
        expect(applyQueue(first, second).launches.map((l) => l.id)).toEqual(["b"]);
    });

    it("never fails on a look with no launches or no look at all", () => {
        expect(applyQueue(EmptyQueue, { at: 5, available: 0 } as never).launches).toEqual([]);
        expect(applyQueue(EmptyQueue, null)).toBe(EmptyQueue);
    });
});

describe("the line", () => {
    it("holds what waits, what is starting and what waits for the developer, and not what started", () => {
        const all = [
            launch("w", { position: 1 }),
            launch("s", { state: "starting" }),
            launch("h", { state: "held" }),
            launch("done", { state: "started" }),
        ];
        expect(lineOf(all).map((l) => l.id)).toEqual(["s", "w", "h"]);
        expect(waitingCount(all)).toBe(3);
    });

    it("puts the one being started first, the waiting ones in their start order, the ones that need a hand last", () => {
        const all = [
            launch("late", { position: 3 }),
            launch("held", { state: "held" }),
            launch("first", { position: 1 }),
            launch("noagent", { position: 2, errorcode: "noagent" }),
            launch("starting", { state: "starting" }),
            launch("second", { position: 2 }),
        ];
        expect(lineOf(all).map((l) => l.id)).toEqual(["starting", "first", "second", "late", "noagent", "held"]);
    });

    it("keeps the given order for launches of the same place", () => {
        const all = [launch("a", { position: 1 }), launch("b", { position: 1 })];
        expect(lineOf(all).map((l) => l.id)).toEqual(["a", "b"]);
    });

    it("reads one project's line, a trailing slash and all", () => {
        const all = [launch("a", { dir: "/p/orbit/" }), launch("b", { dir: "/p/other" })];
        expect(lineOfProject(all, "/p/orbit").map((l) => l.id)).toEqual(["a"]);
        expect(sameProject("/p/orbit/", "/p/orbit")).toBe(true);
        expect(sameProject("", "")).toBe(false);
    });

    it("says a launch that waits for the developer needs a hand, and one that only waits does not", () => {
        expect(needsHand(launch("a", { state: "held" }))).toBe(true);
        expect(needsHand(launch("b", { errorcode: "noagent" }))).toBe(true);
        expect(needsHand(launch("c", { errorcode: "worktree" }))).toBe(false);
        expect(needsHand(launch("d"))).toBe(false);
    });
});

describe("a launch's place", () => {
    const line = [
        launch("a", { position: 1, projectposition: 1 }),
        launch("b", { position: 2, projectposition: 1, dir: "/p/other" }),
        launch("c", { position: 3, projectposition: 2 }),
        launch("d", { state: "held" }),
    ];

    it("is its project's order in the Project view and the computer's in Brokk's panel", () => {
        expect(placeOf(line[2], "project")).toBe(2);
        expect(placeOf(line[2], "computer")).toBe(3);
        expect(placeOf(line[3], "computer")).toBe(0);
    });

    it("counts only the launches that are numbered", () => {
        expect(placeTotal(line, "computer")).toBe(3);
        expect(placeTotal(lineOfProject(line, "/p/orbit"), "project")).toBe(2);
    });

    it("tells the head and the tail of a project's own line, which a move cannot pass", () => {
        expect(isHeadOfProject(line[0])).toBe(true);
        expect(isHeadOfProject(line[2])).toBe(false);
        expect(isTailOfProject(line[2], line)).toBe(true);
        expect(isTailOfProject(line[0], line)).toBe(false);
        expect(isTailOfProject(line[1], line)).toBe(true);
    });
});

describe("the words of a launch", () => {
    it("names the agent by its name, else by its provider, and the project by its folder", () => {
        expect(launchAgentName(launch("a", { agentname: "Claude Code" }))).toBe("Claude Code");
        expect(launchAgentName(launch("a", { agentname: " " }))).toBe("claude");
        expect(projectName("/p/orbit/")).toBe("orbit");
    });

    it("says why a launch waits, by the reason the engine gave", () => {
        expect(whyText(launch("a", { why: "queue" }), Now)).toBe("Other launches start first");
        expect(whyText(launch("a", { why: "loaded" }), Now)).toBe("Starts when this computer has room");
        expect(whyText(launch("a", { why: "memory" }), Now)).toBe("Starts when memory frees up");
        expect(whyText(launch("a", { why: "agentlimit" }), Now)).toBe("Starts when an agent's place frees up");
        expect(whyText(launch("a", { why: "ticket" }), Now)).toBe("Starts once its ticket is read on GitHub");
        expect(whyText(launch("a", { why: "after", waitingfor: 398 }), Now)).toBe("Starts after #398 is merged");
    });

    it("falls back on the line's own reason for a reason it does not know", () => {
        expect(whyText(launch("a", { why: "" }), Now)).toBe("Other launches start first");
    });

    it("says when a start tries again, from the clock it is given", () => {
        const retry = launch("a", { why: "retry", retryat: Now + 4 * 60_000, errorcode: "worktree" });
        expect(whyText(retry, Now)).toContain("tries again in");
        expect(whyText(retry, Now)).toContain("4");
    });

    it("says a retry for a project with no workspace as the sentence that tells what to do", () => {
        const noWorkspace = launch("a", { why: "retry", errorcode: "noworkspace", retryat: Now + 60_000 });
        expect(whyText(noWorkspace, Now)).toBe(failureText(noWorkspace));
    });

    it("says what the launcher does while a launch starts", () => {
        expect(whyText(launch("a", { state: "starting" }), Now)).toBe("Opening its worktree and its terminal");
    });

    it("words a failed start by its code, with what to do, and never by the launcher's own line", () => {
        const raw = "exit status 128: fatal: a branch named 'feature/400-x' already exists";
        const branch = failureText(launch("a", { errorcode: "branchleft", error: raw }));
        expect(branch).toContain("feature/400-x");
        expect(branch).not.toContain("fatal");
        expect(failureText(launch("a", { errorcode: "noworkspace", error: raw }))).toContain("Link one");
        expect(failureText(launch("a", { errorcode: "noagent", agentname: "Codex" }))).toBe(
            "Codex is not installed on this computer. Install it, or remove this launch."
        );
        expect(failureText(launch("a", { errorcode: "worktree", error: raw }))).not.toContain("exit status");
        expect(failureText(launch("a", { errorcode: "ticket" }))).toContain("not an open issue");
        expect(failureText(launch("a", { errorcode: "other", error: raw }))).not.toContain("exit status");
    });

    it("says something sensible for a code it does not know and for none", () => {
        const sentence = "Its start failed. MoltenTerm's log has the detail.";
        expect(failureText(launch("a", { errorcode: "later-code" as never }))).toBe(sentence);
        expect(failureText(launch("a", { errorcode: "" }))).toBe(sentence);
    });

    it("offers the detail only where the sentence sends to the log", () => {
        expect(hasDetail(launch("a", { errorcode: "worktree", error: "boom" }))).toBe(true);
        expect(hasDetail(launch("a", { errorcode: "other", error: "boom" }))).toBe(true);
        expect(hasDetail(launch("a", { errorcode: "other", error: "" }))).toBe(false);
        expect(hasDetail(launch("a", { errorcode: "branchleft", error: "boom" }))).toBe(false);
    });

    it("offers to try again where trying again can work", () => {
        expect(canTryAgain(launch("a", { state: "held", errorcode: "worktree" }))).toBe(true);
        expect(canTryAgain(launch("a", { errorcode: "noagent" }))).toBe(false);
        expect(canTryAgain(launch("a"))).toBe(false);
    });

    it("words the confirmation of a start above the budget by the engine's reason", () => {
        expect(confirmText("loaded")).toContain("This computer is loaded");
        expect(confirmText("memory")).toContain("short of memory");
        expect(confirmText("agentlimit")).toContain("fill their places");
        expect(confirmText("other")).toContain("This computer is loaded");
    });

    it("labels only a priority that is not the usual one", () => {
        expect(priorityLabel(launch("a", { priority: "high" }))).toBe("High");
        expect(priorityLabel(launch("a", { priority: "low" }))).toBe("Low");
        expect(priorityLabel(launch("a"))).toBe("");
    });

    it("names no machine or system in any sentence of the queue", () => {
        const sentences = [
            ...["branchleft", "noworkspace", "noagent", "worktree", "ticket", "other"].map((errorcode) =>
                failureText(launch("a", { errorcode: errorcode as never }))
            ),
            confirmText("loaded"),
            confirmText("memory"),
            confirmText("agentlimit"),
        ];
        for (const sentence of sentences) {
            expect(sentence).not.toMatch(/\b(Mac|macOS|Windows|Finder|Linux)\b/);
        }
    });
});

describe("a launch that started", () => {
    it("is found by the block of its agent", () => {
        const all = [
            launch("a", { state: "started", blockid: "b1" }),
            launch("b", { state: "started" }),
            launch("c", { blockid: "b3" }),
        ];
        expect([...startedByBlock(all).keys()]).toEqual(["b1"]);
        expect(startedByBlock(all).get("b1")?.id).toBe("a");
    });

    it("keeps drawing the launch whose terminal is not an agent of the window yet", () => {
        const all = [
            launch("a", { state: "started", blockid: "b1" }),
            launch("b", { state: "started", blockid: "b2" }),
            launch("c", { state: "waiting" }),
        ];
        expect(pendingStarts(all, (block) => block === "b2").map((l) => l.id)).toEqual(["a"]);
    });

    it("says the terminal is late once the grace is over, and not before", () => {
        const started = launch("a", { state: "started", startedat: Now });
        expect(terminalLate(started, Now + TerminalGraceMs - 1)).toBe(false);
        expect(terminalLate(started, Now + TerminalGraceMs)).toBe(true);
        expect(terminalLate(launch("b"), Now + TerminalGraceMs)).toBe(false);
    });
});

describe("what one project's surface shows", () => {
    const all = [
        launch("w1", { position: 1, projectposition: 1 }),
        launch("w2", { position: 3, projectposition: 2 }),
        launch("other", { dir: "/p/other", position: 2, projectposition: 1 }),
        launch("p", { state: "started", blockid: "b-new", startedat: Now - 10_000 }),
        launch("old", { state: "started", blockid: "b-old", startedat: Now - PendingKeepMs - 1 }),
        launch("shown", { state: "started", blockid: "b-shown", startedat: Now - 10_000 }),
    ];
    const shown = (block: string) => block === "b-shown";

    it("holds its own launches in line, and counts those whose agent has not shown yet as waiting too", () => {
        const view = projectLine(all, "/p/orbit", shown, Now);
        expect(view.line.map((l) => l.id)).toEqual(["w1", "w2"]);
        expect(view.pending.map((l) => l.id)).toEqual(["p"]);
        expect(view.waiting).toBe(3);
    });

    it("drops a started launch whose agent never shows after a while", () => {
        expect(projectLine(all, "/p/orbit", shown, Now).pending.map((l) => l.id)).not.toContain("old");
    });

    it("finds the launches whose agent runs by the agent's block", () => {
        const view = projectLine(all, "/p/orbit", shown, Now);
        expect(view.byBlock.get("b-shown")?.id).toBe("shown");
    });

    it("holds nothing for a project with no launch", () => {
        const view = projectLine(all, "/p/none", shown, Now);
        expect(view.waiting).toBe(0);
        expect(view.line).toEqual([]);
    });
});
