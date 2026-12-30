// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The Context block of a terminal's companion (FR-LRN-009, #3041), one model per terminal: a restart takes the block away
// (the companion waits for the session) and brings it back, so what it was doing and what it says of it live here.
//
// Nothing is polled: the block asks when it opens and when the companion says that something changed. Every action goes
// through wavesrv's own guards: a command is typed by moltenagentinput, a restart is made by moltenagentrestart, and both
// refuse, with their reason, while the agent works or waits for an answer.

import { globalStore } from "@/app/store/jotaiStore";
import { TabRpcClient } from "@/app/store/wshrpcutil";
import { atom, PrimitiveAtom } from "jotai";
import {
    AgentInputCommand,
    AgentInputRoute,
    ContextAction,
    type AgentInputRequest,
    type AgentInputResult,
} from "../command-panel/agent-commands";
import { serverErrorText } from "../i18n/server-text";
import {
    AgentRestartCommand,
    AgentRestartRoute,
    type AgentRestartOutcome,
    type AgentRestartRequest,
} from "../sessions/sessions-bulk";
import { termupdateMessage } from "../termupdate/termupdate-text";
import {
    CompanionContextCommand,
    CompanionContextSwitchCommand,
    CompanionContextUndoCommand,
    type ContextPart,
    type ContextView,
} from "./companion-context-model";
import { CompanionRoute } from "./companion-model";

const ReadTimeoutMs = 10000;
const InputTimeoutMs = 20000;
// wavesrv gives a restart a minute: the agent's exit, the new shell's prompt.
const RestartTimeoutMs = 70000;
// How long the block shows that an agent summarises its conversation, or gives its report, with no word of it.
export const CompactWaitMs = 300_000;
export const AskWaitMs = 45_000;
// A note about what went well leaves by itself; one that says what did not stays until the next action.
export const NoteMs = 30_000;

export type ContextCommand = "compact" | "clear";

export type ContextBusy = "" | "restart" | ContextCommand | "ask";

// What the block says of the last action. key: a text of companion.context.said; text: words wavesrv gave.
export type ContextNote = { tone: "success" | "warning" | "danger" | "info"; key?: string; text?: string };

// What the developer has to answer before the action goes on: wavesrv's own question, and what goes on when he agrees.
export type ContextQuestion = { text: string; what: "restart" | "draft"; go: () => Promise<void> };

// The run whose lists the block shows. must match contextRun of pkg/molten/companion/contextview.go
export type ContextRun = { blockid: string; agent: string; run: number };

export type ContextDeps = {
    read: (blockId: string, refresh: boolean) => Promise<ContextView>;
    switchPart: (of: ContextRun, part: ContextPart, off: boolean) => Promise<ContextView>;
    undo: (of: ContextRun) => Promise<ContextView>;
    restart: (req: AgentRestartRequest) => Promise<AgentRestartOutcome>;
    input: (req: AgentInputRequest) => Promise<AgentInputResult>;
    later: (ms: number, fn: () => void) => () => void;
};

const WindowDeps: ContextDeps = {
    read: (blockid, refresh) =>
        TabRpcClient.wshRpcCall(
            CompanionContextCommand,
            { blockid, refresh },
            { route: CompanionRoute, timeout: ReadTimeoutMs }
        ),
    switchPart: (of, part, off) =>
        TabRpcClient.wshRpcCall(
            CompanionContextSwitchCommand,
            { ...of, kind: part.kind, name: part.name, plugin: part.plugin, off },
            { route: CompanionRoute, timeout: ReadTimeoutMs }
        ),
    undo: (of) =>
        TabRpcClient.wshRpcCall(CompanionContextUndoCommand, of, { route: CompanionRoute, timeout: ReadTimeoutMs }),
    restart: (req) =>
        TabRpcClient.wshRpcCall(AgentRestartCommand, req, { route: AgentRestartRoute, timeout: RestartTimeoutMs }),
    input: (req) =>
        TabRpcClient.wshRpcCall(AgentInputCommand, req, { route: AgentInputRoute, timeout: InputTimeoutMs }),
    later: (ms, fn) => {
        const timer = setTimeout(fn, ms);
        return () => clearTimeout(timer);
    },
};

export class ContextModel {
    private static instances = new Map<string, ContextModel>();

    static forTerminal(blockId: string): ContextModel {
        let model = ContextModel.instances.get(blockId);
        if (model == null) {
            model = new ContextModel(blockId, WindowDeps);
            ContextModel.instances.set(blockId, model);
        }
        return model;
    }

    static make(blockId: string, deps: Partial<ContextDeps>, view?: ContextView): ContextModel {
        const model = new ContextModel(blockId, { ...WindowDeps, ...deps });
        globalStore.set(model.viewAtom, view ?? null);
        return model;
    }

    viewAtom = atom(null) as PrimitiveAtom<ContextView>;
    errorAtom = atom("") as PrimitiveAtom<string>;
    busyAtom = atom("") as PrimitiveAtom<ContextBusy>;
    noteAtom = atom(null) as PrimitiveAtom<ContextNote>;
    questionAtom = atom(null) as PrimitiveAtom<ContextQuestion>;
    // The developer was asked whether to start an empty conversation.
    clearingAtom = atom(false) as PrimitiveAtom<boolean>;

    blockId: string;
    deps: ContextDeps;
    // Counts the answers of the actions: a reading asked before one of them is older than what it gave.
    epoch = 0;
    reading = false;
    again: { refresh: boolean } = null;
    // What the agent had said when it was asked to summarise, or to give its report.
    asked: { compactions: number; at: number } = null;
    stopWait: () => void = null;
    stopNote: () => void = null;
    used = 0;

    constructor(blockId: string, deps: ContextDeps) {
        this.blockId = blockId;
        this.deps = deps;
    }

    // A block draws this model until it gives it back; one with nothing left to say is forgotten then.
    hold(): () => void {
        this.used++;
        return () => {
            this.used--;
            this.forget();
        };
    }

    forget() {
        const quiet =
            this.used === 0 && globalStore.get(this.busyAtom) === "" && globalStore.get(this.noteAtom) == null;
        if (quiet && ContextModel.instances.get(this.blockId) === this) {
            ContextModel.instances.delete(this.blockId);
        }
    }

    // One reading at a time: what is asked meanwhile is asked once, after it.
    async read(refresh: boolean): Promise<void> {
        if (this.reading) {
            this.again = { refresh: refresh || this.again?.refresh === true };
            return;
        }
        this.reading = true;
        const epoch = this.epoch;
        try {
            const view = await this.deps.read(this.blockId, refresh);
            if (epoch === this.epoch) {
                this.accept(view);
            } else {
                this.again ??= { refresh: false };
            }
            globalStore.set(this.errorAtom, "");
        } catch (e) {
            globalStore.set(this.errorAtom, serverErrorText(e));
        } finally {
            this.reading = false;
        }
        const again = this.again;
        this.again = null;
        if (again != null) {
            await this.read(again.refresh);
        }
    }

    accept(view: ContextView) {
        if (view == null || view.blockid !== this.blockId) {
            return;
        }
        globalStore.set(this.viewAtom, view);
        const busy = globalStore.get(this.busyAtom);
        if (busy === "compact" && this.asked != null && (view.compactions ?? 0) !== this.asked.compactions) {
            this.settle({ tone: "success", key: "compacted" });
        }
        if (busy === "ask" && this.asked != null && (view.room?.at ?? 0) > this.asked.at) {
            this.settle(null);
        }
    }

    say(note: ContextNote) {
        this.stopNote?.();
        this.stopNote = null;
        globalStore.set(this.noteAtom, note);
        if (note?.tone === "success") {
            this.stopNote = this.deps.later(NoteMs, () => {
                globalStore.set(this.noteAtom, null);
                this.forget();
            });
        }
    }

    start(busy: ContextBusy) {
        this.say(null);
        globalStore.set(this.questionAtom, null);
        globalStore.set(this.busyAtom, busy);
    }

    settle(note: ContextNote) {
        this.stopWait?.();
        this.stopWait = null;
        this.asked = null;
        globalStore.set(this.busyAtom, "");
        this.say(note);
    }

    async change(work: (of: ContextRun) => Promise<ContextView>): Promise<void> {
        const shown = globalStore.get(this.viewAtom);
        this.say(null);
        globalStore.set(this.questionAtom, null);
        try {
            const view = await work({ blockid: this.blockId, agent: shown?.agent ?? "", run: shown?.run ?? 0 });
            this.epoch++;
            this.accept(view);
        } catch (e) {
            this.say({ tone: "danger", text: serverErrorText(e) });
            // It may be refused because the lists are no longer this agent's.
            void this.read(true);
        }
    }

    switchPart(part: ContextPart, off: boolean): Promise<void> {
        return this.change((of) => this.deps.switchPart(of, part, off));
    }

    undo(): Promise<void> {
        return this.change((of) => this.deps.undo(of));
    }

    async restart(accepted: string[] = []): Promise<void> {
        const view = globalStore.get(this.viewAtom);
        if (globalStore.get(this.busyAtom) !== "" || !view?.agent) {
            return;
        }
        this.start("restart");
        try {
            const out = await this.deps.restart({ blockid: this.blockId, agent: view.agent, careful: true, accepted });
            if (out?.status === "needconfirm") {
                this.settle(null);
                globalStore.set(this.questionAtom, {
                    text: termupdateMessage(out),
                    what: "restart",
                    go: () => this.restart(out.losses),
                });
                return;
            }
            if (out?.status !== "restarted") {
                this.settle({ tone: "warning", ...(out == null ? { key: "unreachable" } : textOf(out)) });
                return;
            }
            // Which conversation it opened is certain only here: anything else is said in wavesrv's words.
            const plain = !out.fresh && !out.guessed;
            this.settle({ tone: "success", ...(plain ? { key: "restarted" } : textOf(out)) });
        } catch (e) {
            this.settle({ tone: "danger", text: serverErrorText(e) });
        }
    }

    async type(action: string, confirmeddraft: boolean): Promise<boolean> {
        const view = globalStore.get(this.viewAtom);
        try {
            const out = await this.deps.input({ blockid: this.blockId, agent: view.agent, action, confirmeddraft });
            if (out?.result === "sent") {
                return true;
            }
            if (out?.reason === "draft" && !confirmeddraft) {
                this.settle(null);
                globalStore.set(this.questionAtom, {
                    text: termupdateMessage(out),
                    what: "draft",
                    go: () => this.command(action, true),
                });
                return false;
            }
            this.settle({ tone: "warning", ...(out == null ? { key: "unreachable" } : textOf(out)) });
        } catch (e) {
            this.settle({ tone: "danger", text: serverErrorText(e) });
        }
        return false;
    }

    async command(action: string, confirmeddraft = false): Promise<void> {
        const view = globalStore.get(this.viewAtom);
        if (globalStore.get(this.busyAtom) !== "" || !view?.agent) {
            return;
        }
        const busy: ContextBusy = action === ContextAction ? "ask" : (action as ContextCommand);
        this.start(busy);
        globalStore.set(this.clearingAtom, false);
        // Read before the command is typed: its answer may come before the command's own.
        this.asked = { compactions: view.compactions ?? 0, at: view.room?.at ?? 0 };
        if (!(await this.type(action, confirmeddraft))) {
            return;
        }
        if (busy === "clear") {
            this.settle({ tone: "success", key: "cleared" });
            return;
        }
        if (globalStore.get(this.busyAtom) !== busy) {
            return;
        }
        this.stopWait = this.deps.later(busy === "ask" ? AskWaitMs : CompactWaitMs, () =>
            this.settle({ tone: "info", key: busy === "ask" ? "noreport" : "nocompact" })
        );
    }

    compact(): Promise<void> {
        return this.command("compact");
    }

    clear(): Promise<void> {
        return this.command("clear");
    }

    askRooms(): Promise<void> {
        return this.command(ContextAction);
    }

    askClear(asking: boolean) {
        this.say(null);
        globalStore.set(this.questionAtom, null);
        globalStore.set(this.clearingAtom, asking);
    }

    async answer(yes: boolean): Promise<void> {
        const question = globalStore.get(this.questionAtom);
        globalStore.set(this.questionAtom, null);
        if (yes) {
            await question?.go();
        }
    }
}

function textOf(result: { message?: string }): { text: string } {
    return { text: termupdateMessage(result) };
}
