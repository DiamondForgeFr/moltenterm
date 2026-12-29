// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The windows' copy of wavesrv's agent queue (FR-MC-056, #2995): the snapshot at start, the events that follow, the
// launches that turn into agents, and the three commands a surface calls. The engine is a fake that answers on the route
// the real one uses.

import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
    handler: null as null | ((event: { data: unknown }) => void),
    resubscribed: null as null | (() => void),
    calls: [] as Array<{ command: string; data: unknown; opts: { route: string; timeout: number } }>,
    answer: (_command: string, _data: unknown): unknown => ({ at: 1, available: 0, launches: [] }),
}));

vi.mock("@/app/store/wps", () => ({
    waveEventSubscribeSingle: (sub: { handler: (event: { data: unknown }) => void }) => {
        m.handler = sub.handler;
    },
}));
vi.mock("@/app/store/wshrpcutil", () => ({
    TabRpcClient: {
        wshRpcCall: async (command: string, data: unknown, opts: { route: string; timeout: number }) => {
            m.calls.push({ command, data, opts });
            return m.answer(command, data);
        },
    },
}));
vi.mock("../ws-resubscribe", () => ({
    onEventsResubscribed: (callback: () => void) => {
        m.resubscribed = callback;
    },
}));

import { globalStore } from "@/app/store/jotaiStore";
import {
    AgentQueueEvent,
    AgentQueueListCommand,
    AgentQueueMoveCommand,
    AgentQueueRemoveCommand,
    AgentQueueRoute,
    AgentQueueStartNowCommand,
    EmptyQueue,
    QueueLaunch,
    QueueSnapshot,
} from "./agent-queue-model";
import { AgentQueue } from "./agent-queue-store";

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

function snapshot(at: number, ...launches: QueueLaunch[]): QueueSnapshot {
    return { at, available: 0, launches };
}

let queue: AgentQueue;
const read = () => globalStore.get(queue.snapshotAtom);

beforeAll(async () => {
    m.answer = () => snapshot(1, launch("from-start"));
    queue = AgentQueue.getInstance();
    await vi.waitFor(() => expect(globalStore.get(queue.loadedAtom)).toBe(true));
});

afterEach(() => {
    vi.restoreAllMocks();
    globalStore.set(queue.snapshotAtom, EmptyQueue);
    m.calls.length = 0;
});

describe("the queue's copy in the window", () => {
    it("subscribes to the engine's event and reads the snapshot on the engine's route when it starts", () => {
        expect(m.handler).not.toBeNull();
        expect(AgentQueueEvent).toBe("molten:agentqueue");
        expect(AgentQueueRoute).toBe("molten:agentqueue");
    });

    it("takes the events the engine publishes", () => {
        m.handler({ data: snapshot(50, launch("a")) });
        expect(read().launches.map((l) => l.id)).toEqual(["a"]);
    });

    it("keeps the newest look when a late one arrives", () => {
        m.handler({ data: snapshot(60, launch("new")) });
        m.handler({ data: snapshot(55, launch("old")) });
        expect(read().launches.map((l) => l.id)).toEqual(["new"]);
    });

    it("reads the queue again after a reconnect", async () => {
        m.answer = () => snapshot(70, launch("again"));
        m.resubscribed();
        await vi.waitFor(() => expect(read().launches.map((l) => l.id)).toEqual(["again"]));
        expect(m.calls[0].command).toBe(AgentQueueListCommand);
        expect(m.calls[0].opts.route).toBe(AgentQueueRoute);
    });
});

describe("a launch that turns into its agent", () => {
    it("comes in with the transition when it was seen in line and started a moment ago", () => {
        m.handler({ data: snapshot(100, launch("seen")) });
        expect(queue.takeArrival("seen")).toBe(false);
        m.handler({ data: snapshot(101, launch("seen", { state: "started", blockid: "b1" })) });
        expect(queue.takeArrival("seen")).toBe(true);
        expect(queue.takeArrival("seen")).toBe(true);
    });

    it("shows an agent that was never seen in line as it is, with no transition", () => {
        m.handler({ data: snapshot(110, launch("stranger", { state: "started", blockid: "b2" })) });
        expect(queue.takeArrival("stranger")).toBe(false);
    });

    it("stops claiming the transition once the start is no longer fresh", () => {
        const now = Date.now();
        m.handler({ data: snapshot(120, launch("slow")) });
        m.handler({ data: snapshot(121, launch("slow", { state: "started", blockid: "b3" })) });
        vi.spyOn(Date, "now").mockReturnValue(now + 60_000);
        expect(queue.takeArrival("slow")).toBe(false);
    });

    it("counts a launch that is starting as still in line", () => {
        m.handler({ data: snapshot(130, launch("going", { state: "starting" })) });
        m.handler({ data: snapshot(131, launch("going", { state: "started", blockid: "b4" })) });
        expect(queue.takeArrival("going")).toBe(true);
    });
});

describe("what a surface asks of the engine", () => {
    it("moves a launch on the engine's route", async () => {
        m.answer = () => ({});
        expect(await queue.move("l1", "up")).toBe(true);
        expect(m.calls).toEqual([
            {
                command: AgentQueueMoveCommand,
                data: { id: "l1", where: "up" },
                opts: { route: AgentQueueRoute, timeout: 5000 },
            },
        ]);
    });

    it("removes a launch on the engine's route", async () => {
        m.answer = () => ({});
        expect(await queue.remove("l1")).toBe(true);
        expect(m.calls[0]).toMatchObject({ command: AgentQueueRemoveCommand, data: { id: "l1" } });
    });

    it("reads the queue again when the engine refuses, and says so", async () => {
        const calls: string[] = [];
        m.answer = (command) => {
            calls.push(command);
            if (command === AgentQueueMoveCommand) {
                throw new Error("the launch started meanwhile");
            }
            return snapshot(200, launch("meanwhile", { state: "started", blockid: "b5" }));
        };
        vi.spyOn(console, "log").mockImplementation(() => {});
        expect(await queue.move("l1", "down")).toBe(false);
        await vi.waitFor(() => expect(calls).toContain(AgentQueueListCommand));
    });

    it("starts a launch now, with a long wait for the worktree and the terminal, and gives the engine's answer", async () => {
        m.answer = (command) =>
            command === AgentQueueStartNowCommand
                ? { status: "confirm", reason: "loaded" }
                : snapshot(210, launch("x"));
        const answer = await queue.startNow("l1", false);
        expect(answer).toEqual({ status: "confirm", reason: "loaded" });
        expect(m.calls[0]).toMatchObject({
            command: AgentQueueStartNowCommand,
            data: { id: "l1", confirmed: false },
        });
        expect(m.calls[0].opts.timeout).toBeGreaterThan(60_000);
    });

    it("says the engine's answer once the developer confirmed the start above the budget", async () => {
        m.answer = (command) =>
            command === AgentQueueStartNowCommand
                ? { status: "started", launch: launch("l1", { state: "started", blockid: "b6" }) }
                : snapshot(220, launch("l1", { state: "started", blockid: "b6" }));
        const answer = await queue.startNow("l1", true);
        expect(answer.status).toBe("started");
        expect(m.calls[0].data).toEqual({ id: "l1", confirmed: true });
        await vi.waitFor(() => expect(m.calls.some((c) => c.command === AgentQueueListCommand)).toBe(true));
    });

    it("answers nothing when the queue does not answer, and reads it again", async () => {
        m.answer = (command) => {
            if (command === AgentQueueStartNowCommand) {
                throw new Error("route gone");
            }
            return snapshot(230);
        };
        vi.spyOn(console, "log").mockImplementation(() => {});
        expect(await queue.startNow("l1", false)).toBeNull();
        await vi.waitFor(() => expect(m.calls.some((c) => c.command === AgentQueueListCommand)).toBe(true));
    });
});
