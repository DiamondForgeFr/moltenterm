// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// FR-BOSS-013 (#2927): Brokk sees every context, workspace and project in every window. A window plays the part of one
// window of the app by the context it is on; the stores are the page's, as boss-store.test.ts has them.

import { beforeEach, describe, expect, it, vi } from "vitest";

const Scope = vi.hoisted(() => ({ facts: null as any, window: null as any, other: null as any }));

vi.mock("@/app/store/jotaiStore", async () => ({ globalStore: (await import("jotai")).createStore() }));
vi.mock("@/app/store/global", async () => {
    const { atom } = await import("jotai");
    const { globalStore } = await import("@/app/store/jotaiStore");
    const settings = atom({} as Record<string, unknown>);
    const workspaces = atom({} as Record<string, { name: string }>);
    return {
        globalStore,
        atoms: { uiContext: atom({ windowid: "w1" }) },
        getSettingsKeyAtom: (key: string) => atom((get) => get(settings)[key]),
        WOS: {
            makeORef: (type: string, id: string) => `${type}:${id}`,
            getObjectValue: (_oref: string, get: (a: unknown) => unknown) => get(atom({ meta: {} })),
            getWaveObjectAtom: (oref: string) => atom((get) => get(workspaces)[oref] ?? null),
        },
    };
});
vi.mock("@/app/store/wshclientapi", () => ({ RpcApi: { SetMetaCommand: vi.fn() } }));
vi.mock("@/app/store/wshrpcutil", () => ({ TabRpcClient: { wshRpcCall: async () => [] } }));
vi.mock("@/app/store/wps", () => ({ waveEventSubscribeSingle: () => () => {} }));
vi.mock("../agent-handoff", () => ({
    AgentHandoffPendingEvent: "molten:agenthandoffpending",
    readPendingHandoffs: async () => [],
    answerAgentHandoff: vi.fn(),
}));
vi.mock("../agent-state-store", async () => {
    const { atom } = await import("jotai");
    const dataAtom = atom({ states: {}, versions: {} });
    const loadedAtom = atom(false);
    return { AgentStates: { getInstance: () => ({ dataAtom, loadedAtom }) } };
});
vi.mock("../notifications-store", async () => {
    const { atom } = await import("jotai");
    const entriesAtom = atom([]);
    return {
        MoltentermNotifications: {
            getInstance: () => ({ entriesAtom, shownEntriesAtom: entriesAtom, clear: vi.fn() }),
        },
        registerNotificationGesture: vi.fn(),
    };
});
vi.mock("../sessions/sessions-store", async () => {
    const { atom } = await import("jotai");
    const dataAtom = atom(null);
    return { DurableSessions: { getInstance: () => ({ dataAtom }) } };
});
// The window's context and where the workspaces are: what the real store reads from the client and the workspaces.
vi.mock("../contexts/context-scope", async () => {
    const { atom } = await import("jotai");
    const { EmptyScopeFacts, otherContextOf } = await import("../contexts/context-scope-model");
    Scope.facts = atom(EmptyScopeFacts);
    Scope.window = atom("");
    Scope.other = atom((get) => otherContextOf(get(Scope.facts), get(Scope.window)));
    return { ContextScope: { getInstance: () => ({ otherContextAtom: Scope.other, start: () => {} }) } };
});

import { globalStore } from "@/app/store/jotaiStore";
import type { AgentStateInfo } from "../agent-state-model";
import { AgentStates } from "../agent-state-store";
import { EmptyScopeFacts } from "../contexts/context-scope-model";
import { SharedReviewsAnswersAtom } from "../reviews/reviews-state-atoms";
import { DurableSessions } from "../sessions/sessions-store";
import { EmptyHandled } from "./boss-handled";
import { PendingHandoffs } from "./boss-handoffs";
import { BossBubbleModel } from "./boss-store";
import { BrokkMarks } from "./brokk-marks-store";

const agents = AgentStates.getInstance();
const sessions = DurableSessions.getInstance();
const model = BossBubbleModel.getInstance();

// Two contexts, "work" and "book": the first holds the workspace w1 and the forge project, the second w2 and the novel.
const Facts = {
    loaded: true,
    contextOf: { w1: "work", w2: "book" },
    dirContext: { "/src/forge": "work", "/src/novel": "book" },
};

function agent(blockid: string, state: AgentStateInfo["state"], workspaceid: string): AgentStateInfo {
    return { blockid, workspaceid, agent: "claude", state, version: 1 };
}

function setAgents(...infos: AgentStateInfo[]) {
    globalStore.set(agents.dataAtom, { states: Object.fromEntries(infos.map((i) => [i.blockid, i])), versions: {} });
    globalStore.set(sessions.dataAtom, {
        sessions: infos.map((i) => ({ id: `s-${i.blockid}`, blockid: i.blockid, workspaceid: i.workspaceid })),
    } as any);
}

function failing(number: number) {
    return {
        number,
        title: `PR ${number}`,
        url: `https://example.test/pull/${number}`,
        branch: `feature/${number}-x`,
        base: "develop",
        createdat: "2026-11-01T10:00:00Z",
        updatedat: "2026-11-01T10:00:00Z",
        draft: false,
        merge: "clean",
        ci: { state: "failure", success: 0, failure: 1, pending: 0, checks: [] },
        report: { state: "present" },
        unpublished: 0,
    };
}

function pullRequests(...dirs: [string, number][]) {
    globalStore.set(
        SharedReviewsAnswersAtom,
        Object.fromEntries(dirs.map(([dir, n]) => [dir, { dir, state: "ok", ready: [failing(n)], drafts: [] } as any]))
    );
}

// What the window on this context lists, in order, and what its badge counts.
function windowOn(context: string) {
    globalStore.set(Scope.window, context);
    return {
        keys: globalStore.get(model.toHandleAtom).items.map((item) => item.key),
        badge: globalStore.get(model.badgeAtom),
    };
}

beforeEach(() => {
    BrokkMarks.getInstance().useDeps({
        now: () => Date.now(),
        read: () => ({}),
        write: () => {},
        subscribe: () => () => {},
    });
    globalStore.set(Scope.facts, Facts);
    globalStore.set(Scope.window, "work");
    globalStore.set(SharedReviewsAnswersAtom, {});
    globalStore.set(model.handledAtom, EmptyHandled);
    setAgents();
});

describe("two windows on two contexts (FR-BOSS-013, AC-1)", () => {
    beforeEach(() => {
        setAgents(agent("a", "waiting", "w1"), agent("b", "error", "w2"));
        pullRequests(["/src/forge", 3], ["/src/novel", 7]);
    });

    it("list the same items, and count the same", () => {
        const work = windowOn("work");
        const book = windowOn("book");
        expect([...work.keys].sort()).toEqual(["agent:a", "agent:b", "ci:/src/forge:3", "ci:/src/novel:7"]);
        expect([...book.keys].sort()).toEqual([...work.keys].sort());
        expect(work.badge).toMatchObject({ count: 4, tone: "error" });
        expect(book.badge).toEqual(work.badge);
    });

    it("lead with their own context at the same priority, and never ahead of what is more urgent", () => {
        const work = windowOn("work");
        // Both pull requests and the stopped agent are errors, the waiting agent comes after them.
        expect(work.keys[0]).toBe("ci:/src/forge:3");
        expect(work.keys[work.keys.length - 1]).toBe("agent:a");
        const book = windowOn("book");
        expect(book.keys.slice(0, 2).sort()).toEqual(["agent:b", "ci:/src/novel:7"]);
        expect(book.keys[2]).toBe("ci:/src/forge:3");
        expect(book.keys[book.keys.length - 1]).toBe("agent:a");
    });

    it("count the agents at work in every context, and peek at the rows of every context", () => {
        setAgents(agent("a", "working", "w1"), agent("b", "working", "w2"), agent("c", "waiting", "w2"));
        expect(globalStore.get(model.workingCountAtom)).toBe(2);
        windowOn("work");
        expect(globalStore.get(model.peekAtom).waiting.map((row) => row.id)).toEqual([
            "ci:/src/forge:3",
            "ci:/src/novel:7",
            "agent:c",
        ]);
    });
});

describe("a pull request of a project this window never opened (FR-BOSS-013, AC-2)", () => {
    it("shows in the window of another context, and counts", () => {
        pullRequests(["/src/novel", 7]);
        const work = windowOn("work");
        expect(work.keys).toEqual(["ci:/src/novel:7"]);
        expect(work.badge).toMatchObject({ count: 1, tone: "error" });
    });

    it("shows whichever the window's context, or none yet", () => {
        pullRequests(["/src/novel", 7]);
        globalStore.set(Scope.facts, EmptyScopeFacts);
        expect(windowOn("").keys).toEqual(["ci:/src/novel:7"]);
    });
});

describe("a window that changes context (FR-BOSS-013, AC-4)", () => {
    beforeEach(() => {
        setAgents(agent("a", "waiting", "w1"), agent("b", "error", "w2"));
        pullRequests(["/src/forge", 3], ["/src/novel", 7]);
    });

    it("rings no cue: nothing arrived", async () => {
        const detach = model.attach({ addEventListener: () => {}, removeEventListener: () => {} });
        globalStore.set(agents.loadedAtom, true);
        await vi.waitFor(() => expect(globalStore.get(PendingHandoffs.getInstance().loadedAtom)).toBe(true), {
            timeout: 30000,
        });
        const cue = globalStore.get(model.cueAtom);
        windowOn("book");
        windowOn("work");
        expect(globalStore.get(model.cueAtom)).toBe(cue);
        setAgents(agent("a", "waiting", "w1"), agent("b", "error", "w2"), agent("c", "error", "w2"));
        expect(globalStore.get(model.cueAtom)).toBe(cue + 1);
        detach();
    });

    it("gives the list back as it is when no row moves, so nothing is read again", () => {
        pullRequests(["/src/forge", 3]);
        setAgents(agent("a", "waiting", "w1"));
        windowOn("work");
        const before = globalStore.get(model.toHandleAtom);
        globalStore.set(Scope.window, "book");
        globalStore.set(Scope.window, "work");
        expect(globalStore.get(model.toHandleAtom)).toBe(before);
    });
});

describe("settling a card (FR-BOSS-013, AC-4)", () => {
    it("settles it for every window at once, whichever context it is of", () => {
        setAgents();
        pullRequests(["/src/novel", 7]);
        expect(windowOn("work").keys).toEqual(["ci:/src/novel:7"]);
        const row = globalStore.get(model.toHandleAtom).items[0];
        model.settleRow({ key: row.key, since: row.since, tone: row.tone });
        expect(windowOn("work").keys).toEqual([]);
        expect(windowOn("book").keys).toEqual([]);
        expect(windowOn("book").badge.count).toBe(0);
    });
});
