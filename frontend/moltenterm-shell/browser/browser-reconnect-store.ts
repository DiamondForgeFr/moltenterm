// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The run of "Reconnect and share" and "Restart and share" (#2724, FR-BRW-011), one request per agent. It never types
// into an agent that works or waits for an answer: the request waits for the agent to be idle and then runs the plan of
// browser-reconnect.ts. Once the action answered, it waits for the agent's browser session to exist (the link registry's
// event brings it at once, a slow poll backs it up), shares every tab asked for, and says the outcome. A request that
// cannot finish says why and offers to try again; nothing is shared without a session.
//
// The routes, the jotai store and the clock are given (ReconnectDeps), so the whole flow runs in a test without wavesrv
// and without waiting.

import { atom, type Atom, type PrimitiveAtom } from "jotai";
import type { LinkState } from "../agent-links/agent-links-model";
import {
    type ActionResult,
    type ReconnectFailure,
    reconnectInFlight,
    type ReconnectPlan,
    type ReconnectRequestView,
    type ReconnectState,
} from "./browser-reconnect";

// How long a request waits for the agent's session after a reconnect that kept its conversation, and after a restart, which
// has the exit, the new shell's prompt and the resume to go through (wavesrv gives the restart itself up to a minute).
export const HotBoundMs = 30000;
export const RestartBoundMs = 60000;
// The registry's event brings the session at once; the poll only covers an event that never came.
export const SessionPollMs = 3000;

export type ReconnectStore = {
    get: <T>(source: Atom<T>) => T;
    set: <T>(source: PrimitiveAtom<T>, value: T) => void;
    sub: (source: Atom<unknown>, listener: () => void) => () => void;
};

export type BrowserSessionRef = { blockid: string; sessionid: string };

export type ReconnectOutcome = {
    blockId: string;
    agentName: string;
    outcome: "shared" | "failed" | "asks";
    guessed?: boolean;
    // asks: what the restart would lose, in words, and the losses these words tell.
    question?: string;
    losses?: string[];
    failure?: ReconnectFailure;
};

export type ReconnectDeps = {
    store: ReconnectStore;
    // The agent's prompt state ("working", "waiting", "idle"...), undefined when unknown.
    agentState: (blockId: string) => Atom<string | undefined>;
    // The state of the pane's browser link in the registry, undefined when it has none.
    linkState: (blockId: string) => Atom<LinkState | undefined>;
    // An unsent message may be in the agent's prompt: what the share would clear (a restart's exit, a typed line).
    hasDraft: (blockId: string) => Promise<boolean>;
    // accepted: the losses of the question the developer agreed to.
    restart: (blockId: string, agentId: string, accepted?: string[]) => Promise<ActionResult>;
    typeReconnect: (blockId: string, agentId: string) => Promise<ActionResult>;
    linkReconnect: (blockId: string, linkKey: string) => Promise<ActionResult>;
    // A route's error in the interface language.
    errorText: (e: unknown) => string;
    // A one-shot timer; the function it returns cancels it.
    timer: (fn: () => void, ms: number) => () => void;
    notify: (outcome: ReconnectOutcome) => void;
};

// One tab asked to be shared with the agent: the panel that asked, and what it shares with once the session exists.
export type ShareTarget = {
    key: string;
    share: (sessionId: string) => void;
    // The agents of that panel's tab connected to MoltenTerm's browser.
    sessions: () => Promise<BrowserSessionRef[]>;
};

export type StartRequest = {
    blockId: string;
    agentId: string;
    agentName: string;
    plan: ReconnectPlan;
    // The stopped link of a linkreconnect.
    linkKey?: string;
    target: ShareTarget;
};

type Run = {
    input: StartRequest;
    view: ReconnectRequestView;
    targets: Map<string, ShareTarget>;
    // The losses the developer agreed to.
    accepted?: string[];
    cancels: (() => void)[];
    // Bumped by each stage: an answer that arrives after a later stage began, or after the run ended, is dropped.
    stage: number;
    ended: boolean;
    checking: boolean;
};

export function shareTargetKey(panelBlockId: string, tabId: string): string {
    return `${panelBlockId}/${tabId}`;
}

export class ReconnectCoordinator {
    dataAtom = atom({}) as PrimitiveAtom<Record<string, ReconnectRequestView>>;
    viewAtoms = new Map<string, Atom<ReconnectRequestView>>();
    runs = new Map<string, Run>();
    deps: ReconnectDeps;

    constructor(deps: ReconnectDeps) {
        this.deps = deps;
    }

    viewAtom(blockId: string): Atom<ReconnectRequestView> {
        let rtn = this.viewAtoms.get(blockId);
        if (rtn == null) {
            rtn = atom((get) => get(this.dataAtom)[blockId]);
            this.viewAtoms.set(blockId, rtn);
        }
        return rtn;
    }

    // What holds the action back: the agent works, or waits for the developer's answer.
    busyOf(blockId: string): "working" | "waiting" | null {
        const state = this.deps.store.get(this.deps.agentState(blockId));
        return state === "working" || state === "waiting" ? state : null;
    }

    // A click on the row. A request already running takes the tab as one more to share and starts nothing; one that
    // ended (failed, shared) starts again.
    start(input: StartRequest): void {
        const current = this.runs.get(input.blockId);
        if (current != null && !current.ended && reconnectInFlight(current.view.state)) {
            current.targets.set(input.target.key, input.target);
            this.publish();
            return;
        }
        if (current != null) {
            this.end(current);
        }
        const run: Run = {
            input,
            view: { blockId: input.blockId, plan: input.plan, state: "queued", targets: [] },
            targets: new Map([[input.target.key, input.target]]),
            cancels: [],
            stage: 0,
            ended: false,
            checking: false,
        };
        this.runs.set(input.blockId, run);
        // The mcp reconnect and the restart type or end the agent's session; only the registry's own Reconnect is free
        // of that, and it needs no idle agent.
        this.runWhenIdle(run);
    }

    runWhenIdle(run: Run): void {
        const busy = run.input.plan === "linkreconnect" ? null : this.busyOf(run.input.blockId);
        if (busy != null) {
            this.queue(run, busy);
            return;
        }
        void this.execute(run);
    }

    // "Restart anyway": the restart goes on with the losses of the question that was read, and asks again about anything
    // more. The question may be an older one than the request's: a toast stays while another one comes.
    accept(blockId: string, losses: string[]): void {
        const run = this.runs.get(blockId);
        if (run == null || run.view.state !== "asks") {
            return;
        }
        run.accepted = losses;
        this.runWhenIdle(run);
    }

    // "Cancel" of a request waiting for the agent: nothing was done, nothing is left.
    cancel(blockId: string): void {
        const run = this.runs.get(blockId);
        if (run == null || run.view.state !== "queued") {
            return;
        }
        this.end(run);
        this.runs.delete(blockId);
        this.publish();
    }

    // A tab that changed session (private, discreet or normal, #2727) no longer waits to be shared: the share queued for
    // it ends here. A request that only waited, for the agent to be idle or for the developer's answer, with no other tab
    // to share, is withdrawn; one that already reconnects the agent goes on with that, and shares nothing.
    dropTarget(targetKey: string): void {
        for (const [blockId, run] of Array.from(this.runs)) {
            const waits = run.view.state === "queued" || run.view.state === "asks";
            if (!run.targets.delete(targetKey) || run.targets.size > 0 || !waits) {
                continue;
            }
            this.end(run);
            this.runs.delete(blockId);
        }
        this.publish();
    }

    // "Try again" of a failure noticed somewhere else than on the row (a toast).
    retry(blockId: string): void {
        const run = this.runs.get(blockId);
        if (run?.view.state === "failed") {
            this.start(run.input);
        }
    }

    publish(): void {
        const next: Record<string, ReconnectRequestView> = {};
        for (const [blockId, run] of this.runs) {
            next[blockId] = { ...run.view, targets: [...run.targets.keys()] };
        }
        this.deps.store.set(this.dataAtom, next);
    }

    setState(run: Run, state: ReconnectState): void {
        run.view = { ...run.view, state };
        this.publish();
    }

    // Every wait of the stage that ends: subscriptions and timers.
    stopStage(run: Run): void {
        for (const cancel of run.cancels.splice(0)) {
            cancel();
        }
        run.stage++;
    }

    end(run: Run): void {
        this.stopStage(run);
        run.ended = true;
    }

    queue(run: Run, busy: "working" | "waiting"): void {
        this.stopStage(run);
        run.view = { ...run.view, state: "queued", busy };
        this.publish();
        const unsubscribe = this.deps.store.sub(this.deps.agentState(run.view.blockId), () => {
            const now = this.busyOf(run.view.blockId);
            if (now != null) {
                run.view = { ...run.view, busy: now };
                this.publish();
                return;
            }
            void this.execute(run);
        });
        run.cancels.push(unsubscribe);
    }

    async execute(run: Run): Promise<void> {
        this.stopStage(run);
        const stage = run.stage;
        const { blockId, agentId, plan, linkKey } = run.input;
        run.view = { ...run.view, busy: undefined, failure: undefined, question: undefined, losses: undefined };
        this.setState(run, plan === "restart" ? "restarting" : "reconnecting");
        let result: ActionResult;
        try {
            if (plan !== "linkreconnect" && (await this.deps.hasDraft(blockId))) {
                result = { kind: "draft" };
            } else if (plan === "restart") {
                result = await this.deps.restart(blockId, agentId, run.accepted);
            } else if (plan === "mcpreconnect") {
                result = await this.deps.typeReconnect(blockId, agentId);
            } else {
                result = await this.deps.linkReconnect(blockId, linkKey);
            }
        } catch (e) {
            result = { kind: "failed", reason: this.deps.errorText(e) };
        }
        if (run.ended || run.stage !== stage) {
            return;
        }
        switch (result.kind) {
            case "done":
                run.view = { ...run.view, guessed: result.guessed || undefined };
                this.watch(run);
                return;
            case "busy":
                // The agent turned busy between the click and the answer: back to the queue, which runs again when
                // it is idle.
                this.queue(run, this.busyOf(blockId) ?? result.busy);
                return;
            case "draft":
                this.fail(run, { kind: "draft" });
                return;
            case "asks":
                this.ask(run, result.question, result.losses);
                return;
        }
        this.fail(run, { kind: "failed", reason: result.reason });
    }

    ask(run: Run, question: string, losses: string[]): void {
        this.stopStage(run);
        run.view = { ...run.view, question, losses };
        this.setState(run, "asks");
        const { blockId, agentName } = run.input;
        this.deps.notify({ blockId, agentName, outcome: "asks", question, losses });
    }

    // The action answered: the agent's session shows up in the registry's event, in a slow poll, or not at all.
    watch(run: Run): void {
        const { blockId, plan } = run.input;
        const bound = plan === "restart" ? RestartBoundMs : HotBoundMs;
        this.setState(run, plan === "restart" ? "waitingsession" : "reconnecting");
        const stage = run.stage;
        const { store, linkState, timer } = this.deps;
        run.cancels.push(
            store.sub(linkState(blockId), () => {
                if (store.get(linkState(blockId)) === "connected") {
                    void this.check(run, stage);
                }
            })
        );
        const poll = () => {
            run.cancels.push(
                timer(async () => {
                    await this.check(run, stage);
                    if (!run.ended && run.stage === stage) {
                        poll();
                    }
                }, SessionPollMs)
            );
        };
        poll();
        run.cancels.push(
            timer(() => {
                if (!run.ended && run.stage === stage) {
                    this.fail(run, { kind: "timeout", seconds: bound / 1000 });
                }
            }, bound)
        );
        void this.check(run, stage);
    }

    async check(run: Run, stage: number): Promise<void> {
        if (run.checking || run.ended || run.stage !== stage) {
            return;
        }
        run.checking = true;
        try {
            const target = run.targets.values().next().value as ShareTarget;
            if (target == null) {
                // Every tab it was to share changed session meanwhile (#2727): the agent reconnects, nothing is shared.
                this.end(run);
                this.runs.delete(run.input.blockId);
                this.publish();
                return;
            }
            const sessions = await target.sessions();
            if (run.ended || run.stage !== stage) {
                return;
            }
            const found = (sessions ?? []).find((s) => s.blockid === run.input.blockId && s.sessionid);
            if (found != null) {
                this.finish(run, found.sessionid);
            }
        } catch {
            // The next event or poll asks again; the bound ends the wait.
        } finally {
            run.checking = false;
        }
    }

    finish(run: Run, sessionId: string): void {
        this.stopStage(run);
        run.view = { ...run.view, sessionId };
        this.setState(run, "shared");
        for (const target of run.targets.values()) {
            try {
                target.share(sessionId);
            } catch (e) {
                console.log("browser share: the share after the reconnect failed", e);
            }
        }
        this.deps.notify({
            blockId: run.input.blockId,
            agentName: run.input.agentName,
            outcome: "shared",
            guessed: run.view.guessed,
        });
    }

    fail(run: Run, failure: ReconnectFailure): void {
        this.stopStage(run);
        run.view = { ...run.view, failure, busy: undefined };
        this.setState(run, "failed");
        this.deps.notify({ blockId: run.input.blockId, agentName: run.input.agentName, outcome: "failed", failure });
    }
}
