// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The run of "Reconnect and share" (#2724): a hot reconnect, the restart fallback, an agent busy and then idle, a draft, a
// failure, and the share once the session appears. The routes, the stores and the clock are fakes: no test waits for
// time, the bounds and the poll are timers the test fires, and "later" is a microtask flush.

import { atom, createStore, type Atom } from "jotai";
import { describe, expect, it, vi } from "vitest";
import type { LinkState } from "../agent-links/agent-links-model";
import type { ActionResult } from "./browser-reconnect";
import {
    HotBoundMs,
    ReconnectCoordinator,
    RestartBoundMs,
    SessionPollMs,
    shareTargetKey,
    type BrowserSessionRef,
    type StartRequest,
} from "./browser-reconnect-store";

const Block = "term-a";

// Every promise the coordinator awaits settles in a few microtasks: nothing here depends on how loaded the machine is.
async function settle(): Promise<void> {
    for (let i = 0; i < 40; i++) {
        await Promise.resolve();
    }
}

function deferred<T>() {
    let resolve: (value: T) => void;
    const promise = new Promise<T>((r) => (resolve = r));
    return { promise, resolve };
}

type Timer = { fn: () => void; ms: number; off: boolean };

function harness() {
    const store = createStore();
    const states = atom<Record<string, string>>({});
    const links = atom<Record<string, LinkState>>({});
    const stateAtoms = new Map<string, Atom<string | undefined>>();
    const linkAtoms = new Map<string, Atom<LinkState | undefined>>();
    const timers: Timer[] = [];
    const sessions: BrowserSessionRef[] = [];
    const fake = {
        draft: false,
        restart: vi.fn(
            async (_blockId: string, _agentId: string, _accepted?: string[]): Promise<ActionResult> => ({
                kind: "done",
            })
        ),
        typeReconnect: vi.fn(async (): Promise<ActionResult> => ({ kind: "done" })),
        linkReconnect: vi.fn(async (): Promise<ActionResult> => ({ kind: "done" })),
        hasDraft: vi.fn(async () => fake.draft),
        notify: vi.fn(),
        listSessions: vi.fn(async (): Promise<BrowserSessionRef[]> => [...sessions]),
    };
    const coordinator = new ReconnectCoordinator({
        store,
        agentState: (id) => {
            if (!stateAtoms.has(id)) {
                stateAtoms.set(
                    id,
                    atom((get) => get(states)[id])
                );
            }
            return stateAtoms.get(id);
        },
        linkState: (id) => {
            if (!linkAtoms.has(id)) {
                linkAtoms.set(
                    id,
                    atom((get) => get(links)[id])
                );
            }
            return linkAtoms.get(id);
        },
        hasDraft: fake.hasDraft,
        restart: fake.restart,
        typeReconnect: fake.typeReconnect,
        linkReconnect: fake.linkReconnect,
        errorText: (e) => (e instanceof Error ? e.message : String(e)),
        timer: (fn, ms) => {
            // A one-shot timer is over once it fired.
            const timer: Timer = {
                fn: () => {
                    timer.off = true;
                    fn();
                },
                ms,
                off: false,
            };
            timers.push(timer);
            return () => {
                timer.off = true;
            };
        },
        notify: fake.notify,
    });
    const target = (tab = "t1") => ({
        key: shareTargetKey("web-1", tab),
        share: vi.fn<(sessionId: string) => void>(),
        sessions: fake.listSessions,
    });
    const request = (over: Partial<StartRequest> = {}): StartRequest => ({
        blockId: Block,
        agentId: "claude",
        agentName: "Albane",
        plan: "restart",
        target: target(),
        ...over,
    });
    return {
        coordinator,
        fake,
        timers,
        target,
        request,
        view: () => store.get(coordinator.viewAtom(Block)),
        setState: (state: string) => store.set(states, { [Block]: state }),
        setLink: (state: LinkState) => store.set(links, { [Block]: state }),
        // The agent's session appears in wavesrv's list.
        openSession: (sessionid = "s-new") => sessions.push({ blockid: Block, sessionid }),
        closeSessions: () => sessions.splice(0),
        pending: (ms: number) => timers.filter((t) => t.ms === ms && !t.off),
        live: () => timers.filter((t) => !t.off),
    };
}

// Review of #3041: "Restart and share" exists for the agents started with options such as --strict-mcp-config, which the
// restart does not repeat.
describe("a restart that would lose what the agent was started with", () => {
    const losses = ["run:200:4000", "option:--strict-mcp-config"];
    const asks: ActionResult = { kind: "asks", question: "It loses --strict-mcp-config.", losses };

    it("stops at the question, and restarts with what it told once the developer agrees", async () => {
        const h = harness();
        h.fake.restart.mockResolvedValueOnce(asks);
        const target = h.target();
        h.coordinator.start(h.request({ target }));
        await settle();
        expect(h.view()).toMatchObject({ state: "asks", question: "It loses --strict-mcp-config." });
        expect(h.fake.notify).toHaveBeenCalledWith(
            expect.objectContaining({
                blockId: Block,
                outcome: "asks",
                question: "It loses --strict-mcp-config.",
                losses,
            })
        );
        expect(h.live()).toEqual([]);
        h.openSession();
        h.coordinator.accept(Block, losses);
        await settle();
        expect(h.fake.restart.mock.calls.map((c) => c[2])).toEqual([undefined, losses]);
        expect(h.view()).toMatchObject({ state: "shared", question: undefined });
        expect(target.share).toHaveBeenCalledTimes(1);
    });

    it("asks again when the answer comes back with more to lose", async () => {
        const h = harness();
        h.fake.restart.mockResolvedValueOnce(asks);
        h.fake.restart.mockResolvedValueOnce({
            kind: "asks",
            question: "And --tools.",
            losses: [...losses, "option:--tools"],
        });
        h.coordinator.start(h.request());
        await settle();
        h.coordinator.accept(Block, losses);
        await settle();
        const more = [...losses, "option:--tools"];
        expect(h.view()).toMatchObject({ state: "asks", question: "And --tools.", losses: more });
        expect(h.fake.restart).toHaveBeenCalledTimes(2);
        // The first question, still on the screen, answers for what it told and no more.
        h.coordinator.accept(Block, losses);
        await settle();
        expect(h.fake.restart.mock.calls.map((c) => c[2])).toEqual([undefined, losses, losses]);
    });

    it("waits for the agent before it restarts with the answer, and takes no answer twice", async () => {
        const h = harness();
        h.fake.restart.mockResolvedValueOnce(asks);
        h.coordinator.start(h.request());
        await settle();
        h.setState("working");
        h.coordinator.accept(Block, losses);
        h.coordinator.accept(Block, losses);
        await settle();
        expect(h.view()).toMatchObject({ state: "queued", busy: "working" });
        expect(h.fake.restart).toHaveBeenCalledTimes(1);
        h.setState("idle");
        await settle();
        expect(h.fake.restart.mock.calls.map((c) => c[2])).toEqual([undefined, losses]);
    });

    it("asks from the start on a new request, and drops the question with the tab it was for", async () => {
        const h = harness();
        h.fake.restart.mockResolvedValue(asks);
        const target = h.target();
        h.coordinator.start(h.request({ target }));
        await settle();
        h.coordinator.start(h.request({ target }));
        await settle();
        expect(h.fake.restart.mock.calls.map((c) => c[2])).toEqual([undefined, undefined]);
        h.coordinator.dropTarget(target.key);
        expect(h.view()).toBeUndefined();
        h.coordinator.accept(Block, losses);
        await settle();
        expect(h.fake.restart).toHaveBeenCalledTimes(2);
    });
});

describe("a reconnect that keeps the agent's session (Claude Code, #2724)", () => {
    it("types the reconnect, waits for the browser's link, then shares the tab once with the new session", async () => {
        const h = harness();
        const target = h.target();
        h.coordinator.start(h.request({ plan: "mcpreconnect", target }));
        await settle();
        expect(h.fake.hasDraft).toHaveBeenCalledWith(Block);
        expect(h.fake.typeReconnect).toHaveBeenCalledTimes(1);
        expect(h.fake.typeReconnect).toHaveBeenCalledWith(Block, "claude");
        expect(h.fake.restart).not.toHaveBeenCalled();
        expect(h.view()).toMatchObject({ state: "reconnecting", plan: "mcpreconnect", targets: [target.key] });
        expect(target.share).not.toHaveBeenCalled();

        h.openSession("s-new");
        h.setLink("connected");
        await settle();
        expect(target.share).toHaveBeenCalledTimes(1);
        expect(target.share).toHaveBeenCalledWith("s-new");
        expect(h.view()).toMatchObject({ state: "shared", sessionId: "s-new" });
        expect(h.fake.notify).toHaveBeenCalledTimes(1);
        expect(h.fake.notify).toHaveBeenCalledWith(expect.objectContaining({ outcome: "shared", agentName: "Albane" }));
        expect(h.live()).toEqual([]);
    });

    it("does not look for the session when the link is only coming back", async () => {
        const h = harness();
        h.coordinator.start(h.request({ plan: "mcpreconnect" }));
        await settle();
        const asked = h.fake.listSessions.mock.calls.length;
        h.setLink("reconnecting");
        await settle();
        expect(h.fake.listSessions.mock.calls.length).toBe(asked);
        h.setLink("connected");
        await settle();
        expect(h.fake.listSessions.mock.calls.length).toBe(asked + 1);
    });
});

describe("MoltenTerm's own reconnect of a stopped link", () => {
    it("types nothing and does not wait for an idle agent", async () => {
        const h = harness();
        h.setState("working");
        const target = h.target();
        h.coordinator.start(h.request({ plan: "linkreconnect", linkKey: "molten-browser:42", target }));
        await settle();
        expect(h.fake.linkReconnect).toHaveBeenCalledWith(Block, "molten-browser:42");
        expect(h.fake.hasDraft).not.toHaveBeenCalled();
        expect(h.fake.typeReconnect).not.toHaveBeenCalled();
        expect(h.fake.restart).not.toHaveBeenCalled();
        expect(h.view().state).toBe("reconnecting");
        h.openSession("s-link");
        h.setLink("connected");
        await settle();
        expect(target.share).toHaveBeenCalledWith("s-link");
    });
});

describe("the restart fallback", () => {
    it("restarts the agent once, says so while it runs, then waits for its browser and shares the tab", async () => {
        const h = harness();
        const restart = deferred<ActionResult>();
        h.fake.restart.mockReturnValueOnce(restart.promise);
        const target = h.target();
        h.coordinator.start(h.request({ target }));
        await settle();
        expect(h.fake.restart).toHaveBeenCalledTimes(1);
        expect(h.fake.restart).toHaveBeenCalledWith(Block, "claude", undefined);
        expect(h.view().state).toBe("restarting");

        restart.resolve({ kind: "done", guessed: false });
        await settle();
        expect(h.view().state).toBe("waitingsession");
        expect(target.share).not.toHaveBeenCalled();

        h.openSession("s-restarted");
        h.setLink("connected");
        await settle();
        expect(target.share).toHaveBeenCalledTimes(1);
        expect(target.share).toHaveBeenCalledWith("s-restarted");
        expect(h.view()).toMatchObject({ state: "shared", sessionId: "s-restarted" });
        expect(h.fake.restart).toHaveBeenCalledTimes(1);
    });

    it("says when the agent resumed the folder's most recent conversation rather than its own", async () => {
        const h = harness();
        h.fake.restart.mockResolvedValueOnce({ kind: "done", guessed: true });
        h.coordinator.start(h.request());
        await settle();
        h.openSession();
        h.setLink("connected");
        await settle();
        expect(h.view().guessed).toBe(true);
        expect(h.fake.notify).toHaveBeenCalledWith(expect.objectContaining({ outcome: "shared", guessed: true }));
    });

    it("finds the session by the slow poll when the registry's event never comes", async () => {
        const h = harness();
        const target = h.target();
        h.coordinator.start(h.request({ target }));
        await settle();
        expect(h.pending(SessionPollMs)).toHaveLength(1);
        h.openSession("s-polled");
        h.pending(SessionPollMs)[0].fn();
        await settle();
        expect(target.share).toHaveBeenCalledWith("s-polled");
        expect(h.view().state).toBe("shared");
        expect(h.live()).toEqual([]);
    });

    it("keeps polling until the session is there", async () => {
        const h = harness();
        const target = h.target();
        h.coordinator.start(h.request({ target }));
        await settle();
        h.pending(SessionPollMs)[0].fn();
        await settle();
        expect(h.pending(SessionPollMs)).toHaveLength(1);
        expect(target.share).not.toHaveBeenCalled();
    });
});

describe("an agent that works or waits for an answer", () => {
    it("waits at the row, types nothing and restarts nothing, and runs once when the agent is idle", async () => {
        const h = harness();
        h.setState("working");
        const target = h.target();
        h.coordinator.start(h.request({ target }));
        await settle();
        expect(h.view()).toMatchObject({ state: "queued", busy: "working" });
        expect(h.fake.hasDraft).not.toHaveBeenCalled();
        expect(h.fake.restart).not.toHaveBeenCalled();
        expect(h.fake.typeReconnect).not.toHaveBeenCalled();

        h.setState("waiting");
        await settle();
        expect(h.view()).toMatchObject({ state: "queued", busy: "waiting" });
        expect(h.fake.restart).not.toHaveBeenCalled();

        h.setState("idle");
        await settle();
        expect(h.fake.restart).toHaveBeenCalledTimes(1);
        expect(h.view().state).toBe("waitingsession");

        h.openSession();
        h.setLink("connected");
        await settle();
        expect(target.share).toHaveBeenCalledTimes(1);
        h.setState("working");
        h.setState("idle");
        await settle();
        expect(h.fake.restart).toHaveBeenCalledTimes(1);
    });

    it("queues the typed reconnect too, and types it only at the idle prompt", async () => {
        const h = harness();
        h.setState("waiting");
        h.coordinator.start(h.request({ plan: "mcpreconnect" }));
        await settle();
        expect(h.view()).toMatchObject({ state: "queued", busy: "waiting", plan: "mcpreconnect" });
        expect(h.fake.typeReconnect).not.toHaveBeenCalled();
        h.setState("idle");
        await settle();
        expect(h.fake.typeReconnect).toHaveBeenCalledTimes(1);
    });

    it("goes back to the queue when the agent turned busy between the click and the answer", async () => {
        const h = harness();
        h.setState("idle");
        h.fake.restart.mockImplementationOnce(async () => {
            h.setState("working");
            return { kind: "busy", busy: "working" };
        });
        h.coordinator.start(h.request());
        await settle();
        expect(h.fake.restart).toHaveBeenCalledTimes(1);
        expect(h.view()).toMatchObject({ state: "queued", busy: "working" });

        h.setState("idle");
        await settle();
        expect(h.fake.restart).toHaveBeenCalledTimes(2);
        expect(h.view().state).toBe("waitingsession");
    });

    it("takes the refusal of a typed line to mean the same", async () => {
        const h = harness();
        h.fake.typeReconnect.mockImplementationOnce(async () => {
            h.setState("waiting");
            return { kind: "busy", busy: "waiting" };
        });
        h.coordinator.start(h.request({ plan: "mcpreconnect" }));
        await settle();
        expect(h.view()).toMatchObject({ state: "queued", busy: "waiting" });
        h.setState("idle");
        await settle();
        expect(h.fake.typeReconnect).toHaveBeenCalledTimes(2);
    });

    it("does nothing at all when the request is cancelled while it waits", async () => {
        const h = harness();
        h.setState("working");
        h.coordinator.start(h.request());
        await settle();
        h.coordinator.cancel(Block);
        expect(h.view()).toBeUndefined();
        h.setState("idle");
        await settle();
        expect(h.fake.hasDraft).not.toHaveBeenCalled();
        expect(h.fake.restart).not.toHaveBeenCalled();
        expect(h.live()).toEqual([]);
    });

    it("cannot cancel what already runs", async () => {
        const h = harness();
        h.coordinator.start(h.request());
        await settle();
        h.coordinator.cancel(Block);
        expect(h.view().state).toBe("waitingsession");
    });
});

describe("a failure", () => {
    it("refuses over an unsent message, before anything is typed or restarted", async () => {
        const h = harness();
        h.fake.draft = true;
        const target = h.target();
        h.coordinator.start(h.request({ target }));
        await settle();
        expect(h.fake.restart).not.toHaveBeenCalled();
        expect(h.view()).toMatchObject({ state: "failed", failure: { kind: "draft" } });
        expect(h.fake.notify).toHaveBeenCalledWith(
            expect.objectContaining({ outcome: "failed", failure: { kind: "draft" } })
        );
        expect(target.share).not.toHaveBeenCalled();

        h.fake.draft = false;
        h.coordinator.start(h.request({ target }));
        await settle();
        expect(h.fake.restart).toHaveBeenCalledTimes(1);
        expect(h.view().state).toBe("waitingsession");
    });

    it("takes the draft the typed line's own guard found", async () => {
        const h = harness();
        h.fake.typeReconnect.mockResolvedValueOnce({ kind: "draft" });
        h.coordinator.start(h.request({ plan: "mcpreconnect" }));
        await settle();
        expect(h.view()).toMatchObject({ state: "failed", failure: { kind: "draft" } });
    });

    it("says a refusal in the words wavesrv gave, and offers to try again", async () => {
        const h = harness();
        h.fake.restart.mockResolvedValueOnce({ kind: "failed", reason: "It did not exit in 10 s." });
        const target = h.target();
        h.coordinator.start(h.request({ target }));
        await settle();
        expect(h.view()).toMatchObject({
            state: "failed",
            failure: { kind: "failed", reason: "It did not exit in 10 s." },
        });
        expect(h.live()).toEqual([]);

        h.coordinator.start(h.request({ target }));
        await settle();
        expect(h.fake.restart).toHaveBeenCalledTimes(2);
        expect(h.view().state).toBe("waitingsession");
    });

    it("says a route that threw, and a link that could not be reconnected", async () => {
        const h = harness();
        h.fake.restart.mockRejectedValueOnce(new Error("the route is gone"));
        h.coordinator.start(h.request());
        await settle();
        expect(h.view().failure).toEqual({ kind: "failed", reason: "the route is gone" });
        h.fake.linkReconnect.mockRejectedValueOnce(new Error("not reachable"));
        h.coordinator.start(h.request({ plan: "linkreconnect", linkKey: "k" }));
        await settle();
        expect(h.view().failure).toEqual({ kind: "failed", reason: "not reachable" });
    });

    it("does not start again from the toast's Try again unless the request failed", async () => {
        const h = harness();
        h.coordinator.retry(Block);
        await settle();
        expect(h.fake.restart).not.toHaveBeenCalled();
        h.fake.restart.mockResolvedValueOnce({ kind: "failed", reason: "no" });
        h.coordinator.start(h.request());
        await settle();
        h.coordinator.retry(Block);
        await settle();
        expect(h.fake.restart).toHaveBeenCalledTimes(2);
        expect(h.view().state).toBe("waitingsession");
    });

    it("gives up after the bound of a restart, shares nothing, and says how long it waited", async () => {
        const h = harness();
        const target = h.target();
        h.coordinator.start(h.request({ target }));
        await settle();
        expect(h.pending(RestartBoundMs)).toHaveLength(1);
        h.pending(RestartBoundMs)[0].fn();
        await settle();
        expect(h.view()).toMatchObject({ state: "failed", failure: { kind: "timeout", seconds: 60 } });
        expect(target.share).not.toHaveBeenCalled();
        expect(h.live()).toEqual([]);
        expect(h.fake.notify).toHaveBeenCalledWith(
            expect.objectContaining({ outcome: "failed", failure: { kind: "timeout", seconds: 60 } })
        );
    });

    it("gives a hot reconnect a shorter bound", async () => {
        const h = harness();
        h.coordinator.start(h.request({ plan: "mcpreconnect" }));
        await settle();
        expect(h.pending(HotBoundMs)).toHaveLength(1);
        expect(h.pending(RestartBoundMs)).toHaveLength(0);
        h.pending(HotBoundMs)[0].fn();
        await settle();
        expect(h.view().failure).toEqual({ kind: "timeout", seconds: 30 });
    });

    it("drops a session list that arrives after the request failed", async () => {
        const h = harness();
        const list = deferred<BrowserSessionRef[]>();
        h.fake.listSessions.mockReturnValueOnce(list.promise);
        const target = h.target();
        h.coordinator.start(h.request({ target }));
        await settle();
        h.pending(RestartBoundMs)[0].fn();
        await settle();
        expect(h.view().state).toBe("failed");
        list.resolve([{ blockid: Block, sessionid: "too-late" }]);
        await settle();
        expect(target.share).not.toHaveBeenCalled();
        expect(h.view().state).toBe("failed");
    });

    it("ignores a list that cannot be read and asks again at the next event", async () => {
        const h = harness();
        const target = h.target();
        h.fake.listSessions.mockRejectedValueOnce(new Error("did not answer"));
        h.coordinator.start(h.request({ target }));
        await settle();
        expect(h.view().state).toBe("waitingsession");
        h.openSession("s-later");
        h.setLink("connected");
        await settle();
        expect(target.share).toHaveBeenCalledWith("s-later");
    });
});

describe("one request per agent", () => {
    it("starts no second action on a second click, and shares the second tab too once the session is there", async () => {
        const h = harness();
        const first = h.target("t1");
        const second = h.target("t2");
        h.coordinator.start(h.request({ target: first }));
        await settle();
        h.coordinator.start(h.request({ target: second }));
        h.coordinator.start(h.request({ target: second }));
        await settle();
        expect(h.fake.restart).toHaveBeenCalledTimes(1);
        expect(h.fake.hasDraft).toHaveBeenCalledTimes(1);
        expect(h.view().targets).toEqual([first.key, second.key]);

        h.openSession("s-two");
        h.setLink("connected");
        await settle();
        expect(first.share).toHaveBeenCalledTimes(1);
        expect(second.share).toHaveBeenCalledTimes(1);
        expect(first.share).toHaveBeenCalledWith("s-two");
        expect(second.share).toHaveBeenCalledWith("s-two");
    });

    it("takes a second click on a queued request as one more tab", async () => {
        const h = harness();
        h.setState("working");
        const first = h.target("t1");
        const second = h.target("t2");
        h.coordinator.start(h.request({ target: first }));
        h.coordinator.start(h.request({ target: second }));
        await settle();
        expect(h.view().targets).toEqual([first.key, second.key]);
        h.setState("idle");
        await settle();
        expect(h.fake.restart).toHaveBeenCalledTimes(1);
    });

    it("keeps each agent's request apart", async () => {
        const h = harness();
        h.coordinator.start(h.request({ blockId: "term-a", agentName: "Albane" }));
        h.coordinator.start(h.request({ blockId: "term-b", agentName: "Gaspard", agentId: "codex" }));
        await settle();
        expect(h.fake.restart).toHaveBeenCalledWith("term-a", "claude", undefined);
        expect(h.fake.restart).toHaveBeenCalledWith("term-b", "codex", undefined);
        h.coordinator.cancel("term-a");
        expect(h.view()?.state).toBe("waitingsession");
    });

    // #2727: a tab that turned private or normal no longer waits to be shared.
    it("withdraws a request that only waited for the agent when its only tab changes session", async () => {
        const h = harness();
        h.setState("working");
        const target = h.target();
        h.coordinator.start(h.request({ target }));
        await settle();
        expect(h.view()).toMatchObject({ state: "queued" });
        h.coordinator.dropTarget(target.key);
        expect(h.view()).toBeUndefined();
        h.setState("idle");
        await settle();
        expect(h.fake.restart).not.toHaveBeenCalled();
        expect(target.share).not.toHaveBeenCalled();
        expect(h.live()).toEqual([]);
    });

    it("keeps the other tabs of a request when one tab changes session, and shares only those", async () => {
        const h = harness();
        h.setState("working");
        const first = h.target("t1");
        const second = h.target("t2");
        h.coordinator.start(h.request({ target: first }));
        h.coordinator.start(h.request({ target: second }));
        await settle();
        h.coordinator.dropTarget(first.key);
        expect(h.view()).toMatchObject({ state: "queued", targets: [second.key] });
        h.setState("idle");
        await settle();
        h.openSession("s-new");
        h.setLink("connected");
        await settle();
        expect(first.share).not.toHaveBeenCalled();
        expect(second.share).toHaveBeenCalledWith("s-new");
    });

    it("lets a reconnect in flight finish with nothing to share, and says nothing was shared", async () => {
        const h = harness();
        const target = h.target();
        h.coordinator.start(h.request({ plan: "mcpreconnect", target }));
        await settle();
        expect(h.view()).toMatchObject({ state: "reconnecting" });
        h.coordinator.dropTarget(target.key);
        h.openSession("s-new");
        h.setLink("connected");
        await settle();
        expect(target.share).not.toHaveBeenCalled();
        expect(h.fake.notify).not.toHaveBeenCalled();
        expect(h.view()).toBeUndefined();
        expect(h.live()).toEqual([]);
    });

    it("knows no tab it was never asked to share", async () => {
        const h = harness();
        h.coordinator.dropTarget(shareTargetKey("web-1", "nothing"));
        expect(h.view()).toBeUndefined();
    });

    it("starts again from a shared request when the agent loses its browser again", async () => {
        const h = harness();
        h.coordinator.start(h.request());
        await settle();
        h.openSession();
        h.setLink("connected");
        await settle();
        expect(h.view().state).toBe("shared");
        h.closeSessions();
        h.setLink("broken");
        h.coordinator.start(h.request());
        await settle();
        expect(h.fake.restart).toHaveBeenCalledTimes(2);
        expect(h.view().state).toBe("waitingsession");
    });
});
