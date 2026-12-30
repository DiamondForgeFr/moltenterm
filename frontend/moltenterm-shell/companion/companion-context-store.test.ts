// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What the Context block does (FR-LRN-009, #3041): its readings, a choice that waits, the careful restart and its question, the
// commands typed in the terminal and the word that they were done. On an invented wavesrv and a clock of the test.

import { globalStore } from "@/app/store/jotaiStore";
import { describe, expect, it, vi } from "vitest";
import type { AgentInputRequest, AgentInputResult } from "../command-panel/agent-commands";
import type { AgentRestartOutcome, AgentRestartRequest } from "../sessions/sessions-bulk";
import {
    contextRoom,
    ContextRunAt,
    ContextTerminal,
    fullContext,
    skill,
    waitingContext,
} from "./companion-context-fixture";
import type { ContextPart, ContextView } from "./companion-context-model";
import { ContextModel, type ContextRun } from "./companion-context-store";

function deferred<T>() {
    let resolve: (value: T) => void;
    let reject: (e: Error) => void;
    const promise = new Promise<T>((yes, no) => {
        resolve = yes;
        reject = no;
    });
    return { promise, resolve, reject };
}

function setup(view: ContextView = fullContext(1)) {
    const reads: { refresh: boolean; answer: ReturnType<typeof deferred<ContextView>> }[] = [];
    const switches: { part: ContextPart; off: boolean }[] = [];
    const runs: ContextRun[] = [];
    const restarts: AgentRestartRequest[] = [];
    const inputs: AgentInputRequest[] = [];
    const timers: { ms: number; fn: () => void; stopped: boolean }[] = [];
    const answers = {
        switched: waitingContext(1) as ContextView | Error,
        restart: { status: "restarted", message: "" } as AgentRestartOutcome | Error,
        input: { result: "sent", message: "" } as AgentInputResult | Error,
    };
    const given = <T>(answer: T | Error): Promise<T> =>
        answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer);
    const model = ContextModel.make(
        ContextTerminal,
        {
            read: (_, refresh) => {
                const answer = deferred<ContextView>();
                reads.push({ refresh, answer });
                return answer.promise;
            },
            switchPart: (of, part, off) => {
                runs.push(of);
                switches.push({ part, off });
                return given(answers.switched);
            },
            undo: (of) => {
                runs.push(of);
                return given(fullContext(1));
            },
            restart: (req) => {
                restarts.push(req);
                return given(answers.restart);
            },
            input: (req) => {
                inputs.push(req);
                return given(answers.input);
            },
            later: (ms, fn) => {
                const timer = { ms, fn, stopped: false };
                timers.push(timer);
                return () => {
                    timer.stopped = true;
                };
            },
        },
        view
    );
    const get = {
        view: () => globalStore.get(model.viewAtom),
        busy: () => globalStore.get(model.busyAtom),
        note: () => globalStore.get(model.noteAtom),
        question: () => globalStore.get(model.questionAtom),
        clearing: () => globalStore.get(model.clearingAtom),
        error: () => globalStore.get(model.errorAtom),
    };
    const ring = () => {
        for (const timer of timers.filter((one) => !one.stopped)) {
            timer.stopped = true;
            timer.fn();
        }
    };
    return { model, reads, switches, runs, restarts, inputs, timers, answers, get, ring };
}

describe("the readings", () => {
    it("are one at a time, what was asked meanwhile once after it, with the files read again when one of them asked it", async () => {
        const f = setup();
        const first = f.model.read(false);
        void f.model.read(true);
        void f.model.read(false);
        expect(f.reads.map((r) => r.refresh)).toEqual([false]);
        f.reads[0].answer.resolve({ ...fullContext(1), percent: 40 });
        await vi.waitFor(() => expect(f.reads.map((r) => r.refresh)).toEqual([false, true]));
        f.reads[1].answer.resolve({ ...fullContext(1), percent: 41 });
        await first;
        expect(f.get.view().percent).toBe(41);
        expect(f.reads).toHaveLength(2);
    });

    // A reading asked before the developer turned something off is older than the answer to it: it would put the switch back.
    it("that an action overtook are thrown away and asked again", async () => {
        const f = setup();
        const reading = f.model.read(false);
        await f.model.switchPart(skill("browser-tests"), true);
        expect(f.get.view().waiting).toBe(2);
        f.reads[0].answer.resolve(fullContext(1));
        await vi.waitFor(() => expect(f.reads).toHaveLength(2));
        expect(f.get.view().waiting).toBe(2);
        f.reads[1].answer.resolve(waitingContext(1));
        await reading;
        expect(f.get.view().waiting).toBe(2);
    });

    it("keep what is shown when one fails, and never take another terminal's", async () => {
        const f = setup();
        const reading = f.model.read(true);
        f.reads[0].answer.reject(new Error("no companion"));
        await reading;
        expect(f.get.view().percent).toBe(38);
        expect(f.get.error()).toContain("no companion");
        f.model.accept({ ...fullContext(1), blockid: "another", percent: 90 });
        expect(f.get.view().percent).toBe(38);
    });
});

describe("turning a skill or a server off", () => {
    it("sends the part itself, and says why when it was not kept", async () => {
        const f = setup();
        const part = skill("a'; rm -rf ~ #", { plugin: "x" });
        await f.model.switchPart(part, true);
        expect(f.switches).toEqual([{ part, off: true }]);
        expect(f.get.note()).toBeNull();
        f.answers.switched = new Error("The change could not be kept");
        await f.model.switchPart(part, false);
        expect(f.get.note()).toMatchObject({ tone: "danger" });
        expect(f.get.note().text).toContain("could not be kept");
    });

    it("is undone in one go", async () => {
        const f = setup(waitingContext(1));
        await f.model.undo();
        expect(f.get.view().waiting).toBeUndefined();
    });

    // wavesrv refuses a change of lists that are another run's: the block then shows the lists of the one that runs now.
    it("says which run its lists are of, and reads them again when it was refused", async () => {
        const f = setup();
        const run = { blockid: ContextTerminal, agent: "claude", run: ContextRunAt };
        f.answers.switched = new Error("This is not the agent the list was read for");
        await f.model.switchPart(skill("browser-tests"), true);
        expect(f.reads).toEqual([expect.objectContaining({ refresh: true })]);
        f.reads[0].answer.resolve({ ...waitingContext(1), run: ContextRunAt + 1 });
        await vi.waitFor(() => expect(f.get.view().run).toBe(ContextRunAt + 1));
        expect(f.get.note()).toMatchObject({ tone: "danger" });
        await f.model.undo();
        expect(f.runs).toEqual([run, { ...run, run: ContextRunAt + 1 }]);
    });
});

describe("restarting to apply it", () => {
    it("asks for the careful restart of this terminal's agent, says so while it lasts and what came of it", async () => {
        const f = setup(waitingContext(1));
        const restart = f.model.restart();
        expect(f.get.busy()).toBe("restart");
        void f.model.restart();
        await restart;
        expect(f.restarts).toEqual([{ blockid: ContextTerminal, agent: "claude", careful: true, accepted: [] }]);
        expect(f.get.busy()).toBe("");
        expect(f.get.note()).toEqual({ tone: "success", key: "restarted" });
        f.ring();
        expect(f.get.note()).toBeNull();
    });

    it("stops at what wavesrv asks, and restarts only when the developer agrees", async () => {
        const f = setup(waitingContext(1));
        const losses = ["run:200:4000", "service:a", "service:b"];
        f.answers.restart = {
            status: "needconfirm",
            message: "The services left running (2) will stop with it.",
            losses,
        };
        await f.model.restart();
        expect(f.get.question()).toMatchObject({ what: "restart", text: expect.stringContaining("services left") });
        await f.model.answer(false);
        expect(f.restarts).toHaveLength(1);
        expect(f.get.question()).toBeNull();
        await f.model.restart();
        // One more thing to lose since the question: it is asked again, with what it tells now.
        f.answers.restart = { status: "needconfirm", message: "Three services.", losses: [...losses, "service:c"] };
        await f.model.answer(true);
        expect(f.get.question()).toMatchObject({ what: "restart", text: "Three services." });
        expect(f.get.busy()).toBe("");
        f.answers.restart = { status: "restarted", message: "" };
        await f.model.answer(true);
        expect(f.restarts.map((r) => r.accepted)).toEqual([[], [], losses, [...losses, "service:c"]]);
        expect(f.get.note()).toEqual({ tone: "success", key: "restarted" });
    });

    it("says why wavesrv refused, and the choices keep waiting", async () => {
        const f = setup(waitingContext(1));
        f.answers.restart = { status: "agentbusy", message: "Claude Code is working." };
        await f.model.restart();
        expect(f.get.note()).toEqual({ tone: "warning", text: "Claude Code is working." });
        expect(f.get.view().waiting).toBe(2);
        f.ring();
        expect(f.get.note()).not.toBeNull();
    });

    // Only a session wavesrv is sure of is said to be resumed: the other two outcomes keep wavesrv's own words.
    it("never says the conversation was resumed when wavesrv is not sure of it", async () => {
        const f = setup(waitingContext(1));
        f.answers.restart = { status: "restarted", message: "Restarted. It opens its latest one.", guessed: true };
        await f.model.restart();
        expect(f.get.note()).toEqual({ tone: "success", text: "Restarted. It opens its latest one." });
        f.answers.restart = { status: "restarted", message: "Restarted. Nothing to resume yet.", fresh: true };
        await f.model.restart();
        expect(f.get.note()).toEqual({ tone: "success", text: "Restarted. Nothing to resume yet." });
        f.answers.restart = new Error("timeout");
        await f.model.restart();
        expect(f.get.note()).toMatchObject({ tone: "danger" });
        expect(f.get.busy()).toBe("");
    });
});

describe("making room", () => {
    it("summarises without a question, until the agent says that it did", async () => {
        const f = setup({ ...fullContext(1), compactions: 2 });
        await f.model.compact();
        expect(f.inputs).toEqual([
            { blockid: ContextTerminal, agent: "claude", action: "compact", confirmeddraft: false },
        ]);
        expect(f.get.busy()).toBe("compact");
        f.model.accept({ ...fullContext(1), compactions: 2, percent: 39 });
        expect(f.get.busy()).toBe("compact");
        f.model.accept({ ...fullContext(1), compactions: 3, percent: 12 });
        expect(f.get.busy()).toBe("");
        expect(f.get.note()).toEqual({ tone: "success", key: "compacted" });
    });

    it("sees a summary that was written before the command's own answer came back", async () => {
        const f = setup();
        const sent = deferred<AgentInputResult>();
        f.model.deps.input = () => sent.promise;
        const compact = f.model.compact();
        f.model.accept({ ...fullContext(1), compactions: 1 });
        sent.resolve({ result: "sent", message: "" });
        await compact;
        expect(f.get.busy()).toBe("");
        expect(f.get.note()).toEqual({ tone: "success", key: "compacted" });
    });

    it("says that it does not know when no word of the summary comes", async () => {
        const f = setup();
        await f.model.compact();
        f.ring();
        expect(f.get.busy()).toBe("");
        expect(f.get.note()).toEqual({ tone: "info", key: "nocompact" });
    });

    it("empties the conversation only through the question, which it closes", async () => {
        const f = setup();
        f.model.askClear(true);
        expect(f.get.clearing()).toBe(true);
        expect(f.inputs).toEqual([]);
        f.model.askClear(false);
        expect(f.get.clearing()).toBe(false);
        f.model.askClear(true);
        await f.model.clear();
        expect(f.inputs.map((i) => i.action)).toEqual(["clear"]);
        expect(f.get.clearing()).toBe(false);
        expect(f.get.note()).toEqual({ tone: "success", key: "cleared" });
    });

    it("asks before it throws away a text left in the terminal, and says why a command was refused", async () => {
        const f = setup();
        f.answers.input = { result: "refused", reason: "draft", message: "The prompt holds a text." };
        await f.model.compact();
        expect(f.get.busy()).toBe("");
        expect(f.get.question()).toMatchObject({ what: "draft", text: "The prompt holds a text." });
        f.answers.input = { result: "sent", message: "" };
        await f.model.answer(true);
        expect(f.inputs.map((i) => i.confirmeddraft)).toEqual([false, true]);
        expect(f.get.busy()).toBe("compact");
        f.ring();
        f.answers.input = { result: "refused", reason: "working", message: "Claude Code is working." };
        await f.model.clear();
        expect(f.get.note()).toEqual({ tone: "warning", text: "Claude Code is working." });
    });
});

describe("the room of each part", () => {
    it("is waited for until the report is newer than the one shown, or no report comes", async () => {
        const f = setup(fullContext(10));
        await f.model.askRooms();
        expect(f.inputs.map((i) => i.action)).toEqual(["context"]);
        expect(f.get.busy()).toBe("ask");
        f.model.accept(fullContext(10));
        expect(f.get.busy()).toBe("ask");
        f.model.accept({ ...fullContext(10), room: contextRoom(20) });
        expect(f.get.busy()).toBe("");
        expect(f.get.note()).toBeNull();
        await f.model.askRooms();
        f.ring();
        expect(f.get.note()).toEqual({ tone: "info", key: "noreport" });
    });
});

describe("the model of a terminal", () => {
    it("is the same one while a block draws it or it has something to say, and is forgotten after", () => {
        const id = "context-store-terminal";
        const model = ContextModel.forTerminal(id);
        const release = model.hold();
        expect(ContextModel.forTerminal(id)).toBe(model);
        globalStore.set(model.busyAtom, "restart");
        release();
        expect(ContextModel.forTerminal(id)).toBe(model);
        globalStore.set(model.busyAtom, "");
        model.hold()();
        expect(ContextModel.forTerminal(id)).not.toBe(model);
    });
});
