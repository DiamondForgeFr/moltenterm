// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { globalStore } from "@/app/store/jotaiStore";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
    ActivityPolicy,
    ActivityRunReason,
    ActivityScheduler,
    ActivityState,
    isShowing,
    whileShown,
} from "../tab-activity-model";
import { PermitRoute, PermitViewWatchEveryMs, PermitWatchEveryMs } from "./companion-permit-model";
import { PermitModel, startPermitWatch } from "./companion-permit-store";

const m = vi.hoisted(() => ({
    rpc: vi.fn(),
    handler: null as () => void,
    unsubscribe: vi.fn(),
}));
vi.mock("@/app/store/wps", () => ({
    waveEventSubscribeSingle: ({ handler }: any) => {
        m.handler = handler;
        return m.unsubscribe;
    },
}));
vi.mock("@/app/store/wshrpcutil", () => ({ TabRpcClient: { wshRpcCall: m.rpc } }));
vi.mock("@/app/store/jotaiStore", async () => ({ globalStore: (await import("jotai")).createStore() }));

const Session = "11111111-2222-3333-4444-555555555555";

beforeEach(() => {
    vi.useFakeTimers();
    m.rpc.mockReset();
    m.unsubscribe.mockReset();
    vi.stubGlobal("window", { addEventListener: vi.fn() });
    PermitModel.resetInstance();
});
afterEach(() => {
    PermitModel.resetInstance();
    vi.unstubAllGlobals();
    vi.useRealTimers();
});

function calls(command: string) {
    return m.rpc.mock.calls.filter((c) => c[0] === command);
}

describe("the windows' copy of the permission gate", () => {
    it("reads the state at start and again on each event, only from the windows-only route", async () => {
        m.rpc.mockResolvedValue({ version: 1, requests: [], autonomy: [] });
        const model = PermitModel.getInstance();
        await vi.advanceTimersByTimeAsync(0);
        expect(calls("agentpermitstate")).toHaveLength(1);
        expect(m.rpc.mock.calls[0][2]).toMatchObject({ route: PermitRoute });
        expect(globalStore.get(model.stateAtom).version).toBe(1);

        m.rpc.mockResolvedValue({
            version: 2,
            requests: [{ id: "r1", blockid: "b1", tool: "Bash", at: 1, state: "held" }],
            autonomy: [],
        });
        m.handler();
        m.handler();
        await vi.advanceTimersByTimeAsync(100);
        expect(calls("agentpermitstate")).toHaveLength(2);
        expect(globalStore.get(model.stateAtom).requests).toHaveLength(1);
    });

    it("keeps the newer state when a read comes back late", async () => {
        m.rpc.mockResolvedValue({ version: 5, requests: [], autonomy: [] });
        const model = PermitModel.getInstance();
        await vi.advanceTimersByTimeAsync(0);
        model.apply({
            version: 4,
            requests: [{ id: "old", blockid: "b1", tool: "Bash", at: 1, state: "held" }],
            autonomy: [],
        });
        expect(globalStore.get(model.stateAtom).requests).toEqual([]);
    });

    it("sends the developer's click bound to the request, and reads the state again", async () => {
        m.rpc.mockResolvedValue({ version: 1, requests: [], autonomy: [] });
        const model = PermitModel.getInstance();
        await vi.advanceTimersByTimeAsync(0);
        m.rpc.mockReset();
        m.rpc.mockResolvedValue({ status: "answered" });
        const result = await model.answer({ id: "r1", blockid: "b1" }, "allow");
        expect(result.status).toBe("answered");
        expect(calls("agentpermitanswer")).toHaveLength(1);
        expect(calls("agentpermitanswer")[0][1]).toEqual({ id: "r1", blockid: "b1", decision: "allow" });
        expect(calls("agentpermitanswer")[0][2]).toMatchObject({ route: PermitRoute });
        await vi.advanceTimersByTimeAsync(100);
        expect(calls("agentpermitstate").length).toBeGreaterThan(0);

        m.rpc.mockResolvedValue({ status: "gone" });
        expect((await model.answer({ id: "r1", blockid: "b1" }, "terminal")).status).toBe("gone");
        expect(calls("agentpermitanswer")[1][1].decision).toBe("terminal");
    });

    it("sends the picks of a question, in places, only with the answer to it", async () => {
        m.rpc.mockResolvedValue({ version: 1, requests: [], autonomy: [] });
        const model = PermitModel.getInstance();
        await vi.advanceTimersByTimeAsync(0);
        m.rpc.mockReset();
        m.rpc.mockResolvedValue({ status: "answered" });
        const picks = [{ choices: [1], text: "" }];
        await model.answer({ id: "q1", blockid: "b1" }, "answer", picks);
        await model.answer({ id: "q1", blockid: "b1" }, "deny", picks);
        await model.answer({ id: "q1", blockid: "b1" }, "allow", picks);
        expect(calls("agentpermitanswer").map((c) => c[1])).toEqual([
            { id: "q1", blockid: "b1", decision: "answer", picks },
            { id: "q1", blockid: "b1", decision: "deny" },
            { id: "q1", blockid: "b1", decision: "allow" },
        ]);
    });

    it("asks to hold the agent's questions only for a conversation view, which says which one it is", async () => {
        m.rpc.mockResolvedValue({ version: 1, requests: [], autonomy: [] });
        const model = PermitModel.getInstance();
        await vi.advanceTimersByTimeAsync(0);
        m.rpc.mockReset();
        m.rpc.mockResolvedValue({ blockid: "b1", available: true, holds: true });
        await model.watch("b1");
        await model.watch("b1", "view-aaaaaaaa");
        expect(calls("agentpermitwatch").map((c) => c[1])).toEqual([
            { blockid: "b1" },
            { blockid: "b1", viewid: "view-aaaaaaaa" },
        ]);
    });

    it("says that a conversation view leaves, from the windows-only route, and reads the state again", async () => {
        m.rpc.mockResolvedValue({ version: 1, requests: [], autonomy: [] });
        const model = PermitModel.getInstance();
        await vi.advanceTimersByTimeAsync(0);
        m.rpc.mockReset();
        m.rpc.mockResolvedValue({ status: "left" });
        await model.leave("b1", "view-aaaaaaaa");
        expect(calls("agentpermitleave")).toHaveLength(1);
        expect(calls("agentpermitleave")[0][1]).toEqual({ blockid: "b1", viewid: "view-aaaaaaaa" });
        expect(calls("agentpermitleave")[0][2]).toMatchObject({ route: PermitRoute });
        await vi.advanceTimersByTimeAsync(100);
        expect(calls("agentpermitstate").length).toBeGreaterThan(0);
    });

    it("sends a period only with the mode that has one", async () => {
        m.rpc.mockResolvedValue({ version: 1, requests: [], autonomy: [] });
        const model = PermitModel.getInstance();
        await vi.advanceTimersByTimeAsync(0);
        m.rpc.mockReset();
        m.rpc.mockResolvedValue({ status: "set" });
        await model.setMode("b1", Session, "for", "4h");
        await model.setMode("b1", Session, "always", "4h");
        await model.setMode("b1", Session, "ask");
        const sent = calls("agentpermitmode").map((c) => c[1]);
        expect(sent).toEqual([
            { blockid: "b1", sessionid: Session, mode: "for", period: "4h" },
            { blockid: "b1", sessionid: Session, mode: "always", period: undefined },
            { blockid: "b1", sessionid: Session, mode: "ask", period: undefined },
        ]);
    });

    it("keeps what wavesrv says a terminal's session can do", async () => {
        m.rpc.mockResolvedValue({ version: 1, requests: [], autonomy: [] });
        const model = PermitModel.getInstance();
        await vi.advanceTimersByTimeAsync(0);
        m.rpc.mockReset();
        m.rpc.mockResolvedValue({ blockid: "b1", available: true, holds: true });
        await model.watch("b1");
        expect(globalStore.get(model.watchesAtom).b1).toEqual({ blockid: "b1", available: true, holds: true });
        expect(calls("agentpermitwatch")[0][1]).toEqual({ blockid: "b1" });
        m.rpc.mockResolvedValue({ blockid: "b1", available: false, holds: false, reason: "started outside" });
        await model.watch("b1");
        expect(globalStore.get(model.watchesAtom).b1.reason).toBe("started outside");
    });
});

describe("the word that a window shows the companion", () => {
    // The tab activity's own scheduler, on the fake clock: what every periodic job of the frontend goes through.
    function activity(state: ActivityState) {
        const scheduler = new ActivityScheduler(state);
        const policies: ActivityPolicy[] = [];
        const listeners = new Set<(shown: boolean) => void>();
        return {
            scheduler,
            policies,
            every: (policy: ActivityPolicy, run: (reason: ActivityRunReason) => void, label?: string) => {
                policies.push(policy);
                return scheduler.every(policy, run, label);
            },
            shown: () => isShowing(scheduler.state),
            onShownChange: (run: (shown: boolean) => void) => {
                listeners.add(run);
                return () => {
                    listeners.delete(run);
                };
            },
            // The tab activity's own change of state: the jobs follow it, and who asked is told when the view is seen or not.
            setState: (next: ActivityState) => {
                const before = isShowing(scheduler.state);
                scheduler.setState(next);
                if (before !== isShowing(next)) {
                    listeners.forEach((run) => run(isShowing(next)));
                }
            },
        };
    }

    async function started() {
        m.rpc.mockResolvedValue({ version: 1, requests: [], autonomy: [] });
        const model = PermitModel.getInstance();
        await vi.advanceTimersByTimeAsync(0);
        m.rpc.mockReset();
        m.rpc.mockResolvedValue({ blockid: "b1", available: true, holds: true });
        return model;
    }

    it("is said at once and renewed while the window can be seen, and ends with the companion", async () => {
        const model = await started();
        const stop = startPermitWatch(model, "b1", activity("active"));
        expect(calls("agentpermitwatch")).toHaveLength(1);
        await vi.advanceTimersByTimeAsync(PermitWatchEveryMs * 3);
        expect(calls("agentpermitwatch")).toHaveLength(4);
        stop();
        await vi.advanceTimersByTimeAsync(PermitWatchEveryMs * 3);
        expect(calls("agentpermitwatch")).toHaveLength(4);
    });

    it("is renewed in a window that shows without the focus, and only while the view shows", async () => {
        const model = await started();
        const act = activity("visible");
        const stop = startPermitWatch(model, "b1", act);
        expect(act.policies[0]).toEqual(whileShown(PermitWatchEveryMs));
        await vi.advanceTimersByTimeAsync(PermitWatchEveryMs * 2);
        expect(calls("agentpermitwatch")).toHaveLength(3);
        stop();
    });

    it("is not said by a view that is hidden or a window that is minimised, and is said again when it comes back", async () => {
        const model = await started();
        const act = activity("hidden");
        const stop = startPermitWatch(model, "b1", act);
        expect(calls("agentpermitwatch")).toHaveLength(1);
        await vi.advanceTimersByTimeAsync(PermitWatchEveryMs * 3);
        expect(calls("agentpermitwatch")).toHaveLength(1);
        act.scheduler.setState("minimized");
        await vi.advanceTimersByTimeAsync(PermitWatchEveryMs * 3);
        expect(calls("agentpermitwatch")).toHaveLength(1);
        act.scheduler.setState("active");
        expect(calls("agentpermitwatch")).toHaveLength(2);
        stop();
    });

    it("never names a view for the companion, and never says it leaves", async () => {
        const model = await started();
        const stop = startPermitWatch(model, "b1", activity("active"));
        await vi.advanceTimersByTimeAsync(PermitWatchEveryMs);
        expect(calls("agentpermitwatch").every((c) => c[1].viewid == null && c[1].questions == null)).toBe(true);
        stop();
        await vi.advanceTimersByTimeAsync(PermitWatchEveryMs);
        expect(calls("agentpermitleave")).toHaveLength(0);
    });

    describe("of a conversation view", () => {
        const View = "view-aaaaaaaa";
        const calledAs = () =>
            m.rpc.mock.calls
                .filter((c) => c[0] === "agentpermitwatch" || c[0] === "agentpermitleave")
                .map((c) => `${c[0].replace("agentpermit", "")}:${c[1].viewid ?? ""}`);

        it("is said under its own id, every few seconds and often enough for a lease of three renewals", async () => {
            const model = await started();
            const stop = startPermitWatch(model, "b1", activity("active"), View);
            await vi.advanceTimersByTimeAsync(0);
            expect(calls("agentpermitwatch")).toHaveLength(1);
            await vi.advanceTimersByTimeAsync(PermitViewWatchEveryMs * 2);
            const sent = calls("agentpermitwatch").map((c) => c[1]);
            expect(sent).toHaveLength(3);
            expect(sent.every((s) => s.blockid === "b1" && s.viewid === View && s.questions == null)).toBe(true);
            expect(PermitViewWatchEveryMs).toBeLessThan(PermitWatchEveryMs);
            stop();
        });

        it("keeps its period in step with the lease wavesrv gives it", () => {
            const source = readFileSync(resolve(__dirname, "../../../pkg/molten/keepawake/gate.go"), "utf8");
            const lease = /ViewLease\s*=\s*(\d+)\s*\*\s*time\.Second/.exec(source);
            expect(lease).not.toBeNull();
            expect(Number(lease[1]) * 1000).toBe(PermitViewWatchEveryMs * 3);
        });

        it("says that it leaves when it ends, once, and says nothing more", async () => {
            const model = await started();
            const stop = startPermitWatch(model, "b1", activity("active"), View);
            await vi.advanceTimersByTimeAsync(0);
            stop();
            await vi.advanceTimersByTimeAsync(PermitViewWatchEveryMs * 3);
            expect(calledAs()).toEqual([`watch:${View}`, `leave:${View}`]);
            expect(calls("agentpermitleave")[0][1]).toEqual({ blockid: "b1", viewid: View });
        });

        it("never lets a leave overtake the watch before it, nor a watch follow the leave", async () => {
            const model = await started();
            let release: (value: unknown) => void;
            m.rpc.mockReset();
            m.rpc.mockImplementationOnce(() => new Promise((resolveCall) => (release = resolveCall)));
            m.rpc.mockResolvedValue({ status: "left" });
            const stop = startPermitWatch(model, "b1", activity("active"), View);
            await vi.advanceTimersByTimeAsync(0);
            await vi.advanceTimersByTimeAsync(PermitViewWatchEveryMs);
            stop();
            await vi.advanceTimersByTimeAsync(0);
            expect(calledAs()).toEqual([`watch:${View}`]);
            release({ blockid: "b1", available: true, holds: true });
            await vi.advanceTimersByTimeAsync(0);
            expect(calledAs()).toEqual([`watch:${View}`, `leave:${View}`]);
        });

        it("says that it leaves when it stops being seen, and says it looks again at once when it comes back", async () => {
            const model = await started();
            const act = activity("active");
            const stop = startPermitWatch(model, "b1", act, View);
            await vi.advanceTimersByTimeAsync(0);
            act.setState("hidden");
            await vi.advanceTimersByTimeAsync(PermitViewWatchEveryMs * 5);
            expect(calledAs()).toEqual([`watch:${View}`, `leave:${View}`]);
            act.setState("minimized");
            await vi.advanceTimersByTimeAsync(PermitViewWatchEveryMs);
            expect(calledAs()).toEqual([`watch:${View}`, `leave:${View}`]);
            act.setState("visible");
            await vi.advanceTimersByTimeAsync(0);
            expect(calledAs()).toEqual([`watch:${View}`, `leave:${View}`, `watch:${View}`]);
            stop();
            await vi.advanceTimersByTimeAsync(0);
            expect(calledAs().slice(-1)).toEqual([`leave:${View}`]);
        });

        it("does not say it looks while no one can see it, from the start", async () => {
            const model = await started();
            const act = activity("hidden");
            const stop = startPermitWatch(model, "b1", act, View);
            await vi.advanceTimersByTimeAsync(PermitViewWatchEveryMs * 3);
            expect(calls("agentpermitwatch")).toHaveLength(0);
            act.setState("active");
            await vi.advanceTimersByTimeAsync(0);
            expect(calls("agentpermitwatch")).toHaveLength(1);
            stop();
        });

        it("is told apart from another view of the same terminal: each leaves under its own id", async () => {
            const model = await started();
            const first = startPermitWatch(model, "b1", activity("active"), "view-11111111");
            const second = startPermitWatch(model, "b1", activity("active"), "view-22222222");
            await vi.advanceTimersByTimeAsync(0);
            first();
            await vi.advanceTimersByTimeAsync(PermitViewWatchEveryMs);
            expect(calledAs()).toEqual([
                "watch:view-11111111",
                "watch:view-22222222",
                "leave:view-11111111",
                "watch:view-22222222",
            ]);
            second();
            await vi.advanceTimersByTimeAsync(0);
            expect(calledAs().slice(-1)).toEqual(["leave:view-22222222"]);
        });

        it("survives a failing call, and still says that it leaves", async () => {
            const model = await started();
            m.rpc.mockReset();
            m.rpc.mockRejectedValue(new Error("offline"));
            const log = vi.spyOn(console, "log").mockImplementation(() => {});
            const stop = startPermitWatch(model, "b1", activity("active"), View);
            await vi.advanceTimersByTimeAsync(PermitViewWatchEveryMs);
            expect(calls("agentpermitwatch")).toHaveLength(2);
            stop();
            await vi.advanceTimersByTimeAsync(0);
            expect(calls("agentpermitleave")).toHaveLength(1);
            log.mockRestore();
        });
    });

    it("survives a failing call", async () => {
        const model = await started();
        m.rpc.mockReset();
        m.rpc.mockRejectedValue(new Error("offline"));
        const log = vi.spyOn(console, "log").mockImplementation(() => {});
        const stop = startPermitWatch(model, "b1", activity("active"));
        await vi.advanceTimersByTimeAsync(PermitWatchEveryMs);
        expect(calls("agentpermitwatch")).toHaveLength(2);
        stop();
        log.mockRestore();
    });
});
