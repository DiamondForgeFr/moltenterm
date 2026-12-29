// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The windows' copy of wavesrv's queue manager (FR-MC-055, #2986): the snapshot at start, the events that follow, and the
// commands the Queue view calls (write the priorities, place a priority's tasks, propose, draft). The engine is a fake that
// answers on the route the real one uses; nothing waits for a clock.

import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
    handler: null as null | ((event: { data: unknown }) => void),
    resubscribed: null as null | (() => void),
    calls: [] as Array<{ command: string; data: unknown; opts: { route: string; timeout: number } }>,
    answer: (_command: string, _data: unknown): unknown => ({}),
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
import { Atelier, Billing, row, snapshot, withEntries } from "../boss/brokk-queue-fixtures";
import {
    EmptyManager,
    QueueDismissCommand,
    QueueDraftCommand,
    QueueEvent,
    QueueListCommand,
    QueuePinCommand,
    QueueProposeCommand,
    QueueRoute,
    QueueSetCommand,
    type PriorityEntry,
} from "./queue-model";
import { QueueManager } from "./queue-store";

const Ticket: PriorityEntry = { kind: "ticket", dir: Billing, ticket: 93 };

let queue: QueueManager;
const read = () => globalStore.get(queue.snapshotAtom);

beforeAll(async () => {
    m.answer = () => snapshot({ at: 1 });
    queue = QueueManager.getInstance();
    await vi.waitFor(() => expect(globalStore.get(queue.loadedAtom)).toBe(true));
});

afterEach(() => {
    vi.restoreAllMocks();
    globalStore.set(queue.snapshotAtom, EmptyManager);
    globalStore.set(queue.unreachableAtom, false);
    m.calls.length = 0;
    m.answer = () => snapshot({ at: 1 });
});

describe("the queue manager's copy in the window", () => {
    it("subscribes to the engine's event and reads the snapshot on the engine's route when it starts", () => {
        expect(m.handler).not.toBeNull();
        expect(QueueEvent).toBe("molten:queue");
        expect(QueueRoute).toBe("molten:queue");
        expect(globalStore.get(queue.unreachableAtom)).toBe(false);
    });

    it("takes the events the engine publishes", () => {
        m.handler({ data: snapshot({ at: 50, ask: "priorities" }) });
        expect(read().at).toBe(50);
        expect(read().ask).toBe("priorities");
    });

    it("keeps the newer look when an older one arrives late", () => {
        m.handler({ data: snapshot({ at: 60 }) });
        m.handler({ data: snapshot({ at: 55, ask: "priorities" }) });
        expect(read().at).toBe(60);
        expect(read().ask).toBe("none");
    });

    it("reads again after the events were subscribed again", async () => {
        m.answer = () => snapshot({ at: 70 });
        m.resubscribed();
        await vi.waitFor(() => expect(read().at).toBe(70));
        expect(m.calls.some((call) => call.command === QueueListCommand && call.opts.route === QueueRoute)).toBe(true);
    });
});

describe("a snapshot that does not come", () => {
    it("says so when the engine does not answer, and recovers when it does", async () => {
        vi.useFakeTimers();
        try {
            m.answer = () => {
                throw new Error("no route");
            };
            const reading = queue.load();
            await vi.runAllTimersAsync();
            expect(await reading).toBeNull();
            expect(globalStore.get(queue.unreachableAtom)).toBe(true);
        } finally {
            vi.useRealTimers();
        }
        m.answer = () => snapshot({ at: 80 });
        await queue.load();
        expect(globalStore.get(queue.unreachableAtom)).toBe(false);
        expect(read().at).toBe(80);
    });
});

describe("writing the priorities", () => {
    it("sends the list with the time it was written, and reads the queue again", async () => {
        const prio = { version: 1, entries: [Ticket], updatedat: 7 };
        m.answer = (command) =>
            command === QueueSetCommand
                ? { status: "saved", priorities: { ...prio, updatedat: 8 } }
                : snapshot({ at: 90 });
        const answer = await queue.setPriorities(prio);
        expect(answer.status).toBe("saved");
        const set = m.calls.find((call) => call.command === QueueSetCommand);
        expect(set.opts.route).toBe(QueueRoute);
        expect(set.data).toEqual({ priorities: prio, base: 7 });
        expect(m.calls.some((call) => call.command === QueueListCommand)).toBe(true);
        expect(read().at).toBe(90);
    });

    it("sends the base it is given, so an undo never conflicts with the change it takes back", async () => {
        const back = { version: 1, entries: [], updatedat: 7 };
        m.answer = (command) =>
            command === QueueSetCommand ? { status: "saved", priorities: back } : snapshot({ at: 91 });
        await queue.setPriorities(back, 12);
        expect(m.calls.find((call) => call.command === QueueSetCommand).data).toEqual({ priorities: back, base: 12 });
    });

    it("gives the engine's refusal as it is", async () => {
        m.answer = (command) =>
            command === QueueSetCommand
                ? { status: "conflict", priorities: { version: 1, entries: [], updatedat: 9 } }
                : snapshot({ at: 92 });
        const answer = await queue.setPriorities({ version: 1, entries: [Ticket], updatedat: 1 });
        expect(answer.status).toBe("conflict");
    });

    it("says nothing was written when the engine does not answer", async () => {
        m.answer = () => {
            throw new Error("gone");
        };
        vi.spyOn(console, "log").mockImplementation(() => {});
        expect(await queue.setPriorities({ version: 1, entries: [Ticket], updatedat: 1 })).toBeNull();
        expect(globalStore.get(queue.unreachableAtom)).toBe(true);
    });
});

describe("the proposal an agent put before the developer", () => {
    const proposed = {
        priorities: { version: 1, entries: [Ticket], updatedat: 7 },
        order: [],
        moves: [],
        at: 4,
        base: 7,
    };

    it("is read from the snapshot, and nothing else of it is kept", () => {
        queue.apply({ ...snapshot({ at: 50 }), proposed });
        expect(globalStore.get(queue.proposedAtom)).toEqual(proposed);
        queue.apply(snapshot({ at: 51 }));
        expect(globalStore.get(queue.proposedAtom)).toBeNull();
    });

    it("is confirmed by writing its list with the stamp it was worked out against", async () => {
        m.answer = (command) =>
            command === QueueSetCommand
                ? { status: "saved", priorities: { ...proposed.priorities, updatedat: 8 } }
                : snapshot({ at: 60 });
        const answer = await queue.confirmProposal(proposed);
        expect(answer.status).toBe("saved");
        const set = m.calls.find((call) => call.command === QueueSetCommand);
        expect(set.opts.route).toBe(QueueRoute);
        expect(set.data).toEqual({ priorities: proposed.priorities, base: 7 });
    });

    it("is refused, not applied over a list that changed meanwhile", async () => {
        m.answer = (command) =>
            command === QueueSetCommand
                ? { status: "conflict", priorities: { version: 1, entries: [], updatedat: 9 } }
                : snapshot({ at: 61 });
        expect((await queue.confirmProposal(proposed)).status).toBe("conflict");
    });

    it("is cancelled on the engine's route, and the queue is read again", async () => {
        m.answer = (command) => (command === QueueDismissCommand ? {} : snapshot({ at: 62 }));
        await queue.dismissProposal();
        const dismiss = m.calls.find((call) => call.command === QueueDismissCommand);
        expect(dismiss.opts.route).toBe(QueueRoute);
        expect(m.calls.some((call) => call.command === QueueListCommand)).toBe(true);
        expect(read().at).toBe(62);
    });

    it("says the engine does not answer when a cancel does not get through", async () => {
        m.answer = () => {
            throw new Error("gone");
        };
        vi.spyOn(console, "log").mockImplementation(() => {});
        await queue.dismissProposal();
        expect(globalStore.get(queue.unreachableAtom)).toBe(true);
    });
});

describe("what Brokk has to ask, read from the snapshot", () => {
    it("is the question of the snapshot, and the same one while only its counts move", () => {
        expect(globalStore.get(queue.questionAtom)).toBeNull();
        queue.apply(
            snapshot({ at: 70, ask: "priorities", waiting: [row("a", { dir: Atelier }), row("b", { dir: Billing })] })
        );
        const first = globalStore.get(queue.questionAtom);
        expect(first).toMatchObject({ ask: "priorities", projects: 2, tasks: 2 });
        queue.apply(
            snapshot({
                at: 71,
                ask: "priorities",
                waiting: [row("a", { dir: Atelier }), row("b", { dir: Billing }), row("c", { dir: Billing })],
            })
        );
        expect(globalStore.get(queue.questionAtom)).toBe(first);
        queue.apply(snapshot({ at: 72, ask: "none" }));
        expect(globalStore.get(queue.questionAtom)).toBeNull();
    });
});

describe("placing the tasks of a priority", () => {
    it("sends the ids in the order wanted and says how many were placed", async () => {
        m.answer = (command) => (command === QueuePinCommand ? { pinned: 2 } : snapshot({ at: 100 }));
        expect(await queue.pin(["b", "a"])).toBe(2);
        expect(m.calls.find((call) => call.command === QueuePinCommand).data).toEqual({ ids: ["b", "a"] });
        expect(read().at).toBe(100);
    });

    it("says -1 when the engine does not answer", async () => {
        m.answer = () => {
            throw new Error("gone");
        };
        vi.spyOn(console, "log").mockImplementation(() => {});
        expect(await queue.pin(["a"])).toBe(-1);
        expect(globalStore.get(queue.unreachableAtom)).toBe(true);
    });
});

describe("what a list of priorities would change", () => {
    it("is worked out by the engine from the list held with the entries given, and written nowhere", async () => {
        globalStore.set(queue.snapshotAtom, withEntries([], { at: 5 }));
        const proposal = { priorities: { version: 1, entries: [Ticket], updatedat: 0 }, moves: [] };
        m.answer = () => proposal;
        expect(await queue.propose([Ticket])).toEqual(proposal);
        const call = m.calls.find((c) => c.command === QueueProposeCommand);
        expect(call.data).toEqual({ priorities: { version: 1, entries: [Ticket], updatedat: 5 } });
        expect(m.calls.some((c) => c.command === QueueSetCommand)).toBe(false);
    });

    it("is null when the engine does not answer", async () => {
        m.answer = () => {
            throw new Error("gone");
        };
        vi.spyOn(console, "log").mockImplementation(() => {});
        expect(await queue.propose([Ticket])).toBeNull();
        expect(await queue.draft()).toBeNull();
    });

    it("has a first list drafted from the milestones, with the time GitHub may take", async () => {
        const draft = {
            priorities: {
                version: 1,
                entries: [{ kind: "milestone", dir: Atelier, milestone: "2.4.0" }],
                updatedat: 0,
            },
            moves: [],
        };
        m.answer = () => draft;
        expect(await queue.draft()).toEqual(draft);
        const call = m.calls.find((c) => c.command === QueueDraftCommand);
        expect(call.opts.route).toBe(QueueRoute);
        expect(call.opts.timeout).toBeGreaterThan(5000);
    });
});
