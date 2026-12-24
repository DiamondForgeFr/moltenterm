// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// How a terminal's look is kept up to date (FR-CONV-001, #3068): wavesrv is asked when the agent's run changes and again
// only when it said the session may still be found, never on a timer; an answer for a run that is over is dropped; a
// hidden terminal asks nothing. The store runs on plain atoms and a fake wavesrv, whose answers the test releases itself,
// so nothing here depends on how fast the machine is.

import { globalStore } from "@/app/store/jotaiStore";
import { atom, PrimitiveAtom } from "jotai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { keep, keptOf } from "./conversation-kept";
import { Availability, Look, refusalOf, runKey } from "./look-model";
import { LookDeps, LookSources, LookStore } from "./look-store";

vi.mock("@/app/store/global", () => ({ getBlockMetaKeyAtom: vi.fn(), getSettingsKeyAtom: vi.fn() }));
vi.mock("@/app/store/wos", () => ({ makeORef: (type: string, id: string) => `${type}:${id}` }));
vi.mock("@/app/store/wps", () => ({ waveEventSubscribeSingle: vi.fn() }));
vi.mock("@/app/store/wshclientapi", () => ({ RpcApi: { SetMetaCommand: vi.fn() } }));
vi.mock("@/app/store/wshrpcutil", () => ({ TabRpcClient: { wshRpcCall: vi.fn() } }));
vi.mock("../agent-state-store", () => ({ AgentStates: { getInstance: () => ({ blockAtom: () => null }) } }));

const Blk = "b1";
const Claude = runKey({ agent: "claude", started: 1, hooked: true });
const ClaudeAgain = runKey({ agent: "claude", started: 2, hooked: true });
const Codex = runKey({ agent: "codex", started: 1, hooked: true });

const available: Availability = { blockid: Blk, status: "available" };
const searching: Availability = {
    blockid: Blk,
    status: "searching",
    message: "MoltenTerm has not found this agent's session yet.",
    messagetext: { code: "conversation.searching" },
    choose: true,
};

type Question = { command: string; data: unknown; answer: (a: Availability | Error) => void };

// A fake wavesrv: each question waits until the test answers it.
function makeFixture() {
    const preview = atom(true) as PrimitiveAtom<boolean>;
    const openAs = atom([] as string[]) as PrimitiveAtom<string[]>;
    const chosen = atom(undefined as unknown) as PrimitiveAtom<unknown>;
    const connection = atom("") as PrimitiveAtom<string>;
    const run = atom(Claude) as PrimitiveAtom<string>;
    const questions: Question[] = [];
    const writes: { blockId: string; look: Look }[] = [];
    let subscriptions = 0;
    let stops = 0;
    let onEvent: () => void = null;
    const deps: LookDeps = {
        call: (command, data) =>
            new Promise((resolve, reject) => {
                questions.push({
                    command,
                    data,
                    answer: (a) => (a instanceof Error ? reject(a) : resolve(a)),
                });
            }),
        subscribe: (_blockId, handler) => {
            subscriptions++;
            onEvent = handler;
            return () => {
                stops++;
                onEvent = null;
            };
        },
        write: async (blockId, look) => {
            writes.push({ blockId, look });
        },
    };
    const sources: LookSources = {
        previewAtom: preview,
        openAsAtom: openAs,
        chosenAtom: () => chosen,
        connectionAtom: () => connection,
        runKeyAtom: () => run,
    };
    const store = new LookStore(deps, sources);
    return {
        store,
        preview,
        openAs,
        chosen,
        connection,
        run,
        questions,
        writes,
        subscriptions: () => subscriptions,
        stops: () => stops,
        fireEvent: () => onEvent?.(),
        hasListener: () => onEvent != null,
    };
}

// Answers the oldest unanswered question and lets what waited on it run.
async function answerNext(f: ReturnType<typeof makeFixture>, answer: Availability | Error) {
    const question = f.questions.shift();
    expect(question, "wavesrv was asked").toBeDefined();
    question.answer(answer);
    // The store is done with the answer once it asked again (a question is out) or stopped asking.
    await vi.waitFor(() => expect(f.questions.length > 0 || !f.store.asking.has(Blk)).toBe(true), {
        timeout: 30000,
    });
}

beforeEach(() => {
    LookStore.resetInstance();
});

afterEach(() => {
    vi.restoreAllMocks();
});

describe("when wavesrv is asked about a terminal's session", () => {
    it("asks once when the terminal watched runs Claude Code, and shows what it answered", async () => {
        const f = makeFixture();
        const stop = f.store.watch(Blk);
        expect(f.questions.map((q) => [q.command, q.data])).toEqual([
            ["moltenconversationavailable", { blockid: Blk }],
        ]);
        await answerNext(f, available);
        expect(f.store.state(Blk)).toMatchObject({ shown: true, displayed: "terminal", conversationEnabled: true });
        expect(f.questions).toHaveLength(0);
        stop();
    });

    it("asks nothing while the preview is off, for an agent that is not read or with no agent at all", () => {
        const f = makeFixture();
        globalStore.set(f.preview, false);
        const stop = f.store.watch(Blk);
        globalStore.set(f.run, Codex);
        globalStore.set(f.run, "");
        expect(f.questions).toHaveLength(0);
        expect(f.store.state(Blk).shown).toBe(false);
        stop();
    });

    it("asks when the preview is turned on while a Claude Code terminal is open", async () => {
        const f = makeFixture();
        globalStore.set(f.preview, false);
        const stop = f.store.watch(Blk);
        expect(f.questions).toHaveLength(0);
        globalStore.set(f.preview, true);
        expect(f.questions).toHaveLength(1);
        await answerNext(f, available);
        stop();
    });

    it("asks again for another run of the agent, and drops the answer of a run that is over", async () => {
        const f = makeFixture();
        const stop = f.store.watch(Blk);
        await answerNext(f, available);
        expect(f.store.state(Blk).displayed).toBe("terminal");
        globalStore.set(f.chosen, "conversation");
        expect(f.store.state(Blk).displayed).toBe("conversation");
        globalStore.set(f.run, ClaudeAgain);
        // Nothing is known of the new run until wavesrv says: the conversation is not shown on the old run's word.
        expect(f.store.state(Blk).displayed).toBe("terminal");
        expect(f.questions).toHaveLength(1);
        await answerNext(f, available);
        expect(f.store.state(Blk).displayed).toBe("conversation");
        stop();
    });

    it("drops an answer that arrives after the run it was asked for ended", async () => {
        const f = makeFixture();
        const stop = f.store.watch(Blk);
        globalStore.set(f.chosen, "conversation");
        globalStore.set(f.run, Codex);
        await answerNext(f, available);
        expect(f.store.state(Blk).displayed).toBe("terminal");
        expect(f.store.state(Blk).shown).toBe(false);
        stop();
    });

    it("keeps one question out at a time and asks again once, whatever the number of changes that came meanwhile", async () => {
        const f = makeFixture();
        const stop = f.store.watch(Blk);
        f.store.ask(Blk);
        f.store.ask(Blk);
        f.store.ask(Blk);
        expect(f.questions).toHaveLength(1);
        await answerNext(f, searching);
        await vi.waitFor(() => expect(f.questions).toHaveLength(1), { timeout: 30000 });
        await answerNext(f, available);
        expect(f.questions).toHaveLength(0);
        expect(f.store.state(Blk).reason).toBeNull();
        stop();
    });

    it("says it could not ask, in words, and lets the developer try again", async () => {
        const f = makeFixture();
        const stop = f.store.watch(Blk);
        globalStore.set(f.chosen, "conversation");
        await answerNext(f, new Error("wavesrv is not there"));
        const state = f.store.state(Blk);
        expect(state.displayed).toBe("terminal");
        expect(state.banner).toMatchObject({ retry: true, choose: false });
        expect(state.banner.message).toContain("wavesrv is not there");
        f.store.retry(Blk);
        await answerNext(f, available);
        expect(f.store.state(Blk).displayed).toBe("conversation");
        stop();
    });

    it("does not ask for a terminal nobody watches", () => {
        const f = makeFixture();
        const stop = f.store.watch(Blk);
        stop();
        f.questions.length = 0;
        globalStore.set(f.run, ClaudeAgain);
        expect(f.questions).toHaveLength(0);
    });
});

describe("what keeps the look current without a timer", () => {
    it("listens to the companion only while the session may still be found, and asks again on its events", async () => {
        const f = makeFixture();
        const timeout = vi.spyOn(globalThis, "setTimeout");
        const interval = vi.spyOn(globalThis, "setInterval");
        const stop = f.store.watch(Blk);
        expect(f.subscriptions()).toBe(0);
        await answerNext(f, searching);
        expect(f.subscriptions()).toBe(1);
        expect(f.hasListener()).toBe(true);
        f.fireEvent();
        expect(f.questions).toHaveLength(1);
        await answerNext(f, available);
        expect(f.stops()).toBe(1);
        expect(f.hasListener()).toBe(false);
        f.fireEvent();
        expect(f.questions).toHaveLength(0);
        // The store never started a timer: nothing could ask again by itself.
        expect(timeout).not.toHaveBeenCalled();
        expect(interval).not.toHaveBeenCalled();
        stop();
    });

    it("listens too after the view refused the session, and stops when the terminal is no longer watched", async () => {
        const f = makeFixture();
        const stop = f.store.watch(Blk);
        await answerNext(f, available);
        expect(f.subscriptions()).toBe(0);
        f.store.refuse(Blk, refusalOf("Claude Code 9.9 writes a session MoltenTerm cannot read."));
        expect(f.subscriptions()).toBe(1);
        expect(f.questions).toHaveLength(1);
        await answerNext(f, available);
        stop();
        expect(f.stops()).toBe(1);
        expect(f.hasListener()).toBe(false);
    });

    it("does one piece of work for the view, the switch and the shortcut that watch the same terminal", async () => {
        const f = makeFixture();
        const stopView = f.store.watch(Blk);
        const stopSwitch = f.store.watch(Blk);
        expect(f.questions).toHaveLength(1);
        await answerNext(f, searching);
        expect(f.subscriptions()).toBe(1);
        stopView();
        expect(f.hasListener()).toBe(true);
        stopSwitch();
        stopSwitch();
        expect(f.hasListener()).toBe(false);
        expect(f.stops()).toBe(1);
    });

    it("forgets what the window kept of the conversation when the terminal is no longer watched", async () => {
        const f = makeFixture();
        const stop = f.store.watch(Blk);
        await answerNext(f, available);
        keep(Blk, { draft: "a message not sent" });
        expect(keptOf(Blk)).not.toBeNull();
        stop();
        expect(keptOf(Blk)).toBeNull();
        expect(f.store.state(Blk).shown).toBe(true);
    });
});

describe("the view's refusal and the way back", () => {
    it("puts the terminal back with the reason when the view cannot show the session, and asks wavesrv", async () => {
        const f = makeFixture();
        const stop = f.store.watch(Blk);
        globalStore.set(f.chosen, "conversation");
        await answerNext(f, available);
        expect(f.store.state(Blk).displayed).toBe("conversation");
        f.store.refuse(Blk, refusalOf("Claude Code 9.9 writes a session MoltenTerm cannot read."));
        const state = f.store.state(Blk);
        expect(state.displayed).toBe("terminal");
        expect(state.wanted).toBe("conversation");
        expect(state.banner.message).toContain("Claude Code 9.9");
        await answerNext(f, available);
        expect(f.store.state(Blk).displayed).toBe("terminal");
        f.store.retry(Blk);
        await answerNext(f, available);
        expect(f.store.state(Blk).displayed).toBe("conversation");
        stop();
    });

    it("ignores a refusal that comes for no run", () => {
        const f = makeFixture();
        globalStore.set(f.run, "");
        const stop = f.store.watch(Blk);
        f.store.refuse(Blk, refusalOf("x"));
        expect(f.questions).toHaveLength(0);
        stop();
    });
});

describe("the developer's choice", () => {
    it("writes the look to the terminal's meta, and asks again when it is the conversation", async () => {
        const f = makeFixture();
        const stop = f.store.watch(Blk);
        await answerNext(f, searching);
        await f.store.choose(Blk, "conversation");
        expect(f.writes).toEqual([{ blockId: Blk, look: "conversation" }]);
        expect(f.questions).toHaveLength(1);
        await answerNext(f, searching);
        f.questions.length = 0;
        await f.store.choose(Blk, "terminal");
        expect(f.writes[1]).toEqual({ blockId: Blk, look: "terminal" });
        expect(f.questions).toHaveLength(0);
        stop();
    });

    it("gives the shortcut the other look than the one wanted, and none when there is no switch", async () => {
        const f = makeFixture();
        globalStore.set(f.preview, false);
        expect(f.store.nextLook(Blk)).toBeNull();
        globalStore.set(f.preview, true);
        const stop = f.store.watch(Blk);
        await answerNext(f, available);
        expect(f.store.nextLook(Blk)).toBe("conversation");
        globalStore.set(f.chosen, "conversation");
        expect(f.store.nextLook(Blk)).toBe("terminal");
        globalStore.set(f.chosen, "terminal");
        globalStore.set(f.connection, "user@host");
        expect(f.store.nextLook(Blk)).toBeNull();
        globalStore.set(f.connection, "");
        globalStore.set(f.run, Codex);
        expect(f.store.nextLook(Blk)).toBeNull();
        stop();
    });

    it("keeps the choice of a conversation that cannot show yet, and brings the terminal back by the shortcut", async () => {
        const f = makeFixture();
        const stop = f.store.watch(Blk);
        await answerNext(f, searching);
        globalStore.set(f.chosen, "conversation");
        expect(f.store.state(Blk)).toMatchObject({ wanted: "conversation", displayed: "terminal" });
        expect(f.store.nextLook(Blk)).toBe("terminal");
        stop();
    });

    it("gives a terminal the look its agent is set to open as", async () => {
        const f = makeFixture();
        globalStore.set(f.openAs, ["claude"]);
        const stop = f.store.watch(Blk);
        await answerNext(f, available);
        expect(f.store.state(Blk)).toMatchObject({ wanted: "conversation", displayed: "conversation" });
        globalStore.set(f.chosen, "terminal");
        expect(f.store.state(Blk).displayed).toBe("terminal");
        stop();
    });
});
