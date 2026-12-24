// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// How a view follows a terminal's conversation (FR-CONV-002, #3069): the lease, its renewal, the pull that each event of
// wavesrv starts, the answer that does not fit, and the end. The collaborators are fakes the test drives by hand, so
// nothing waits on a clock.

import { describe, expect, it } from "vitest";
import { ConversationDeps, followConversation, LeaseRenewMs } from "./conversation-follow";
import {
    ConversationCloseCommand,
    ConversationCommand,
    ConversationState,
    ConversationView,
    ConvItem,
    ConvTurn,
    emptyConversation,
} from "./conversation-model";

type Call = { command: string; data: any; answer: (view: ConversationView) => void; fail: (e: unknown) => void };

// The wavesrv side of a test: every call waits for the test to answer it, so the order of what happens is the test's.
function makeFixture(initial?: ConversationState) {
    const calls: Call[] = [];
    const states: ConversationState[] = [];
    const pings: (() => void)[] = [];
    const renewals: { ms: number; run: () => void; stopped: boolean }[] = [];
    const log: string[] = [];
    // Whether the view shows, and who is told when it comes back.
    let showing = true;
    const comebacks: (() => void)[] = [];
    const show = (next: boolean) => {
        const was = showing;
        showing = next;
        if (next && !was) {
            comebacks.forEach((handler) => handler());
        }
    };
    const deps: ConversationDeps = {
        call: (command, data) =>
            new Promise((resolve, reject) => {
                calls.push({ command, data, answer: resolve as any, fail: reject });
            }),
        subscribe: (_blockId, handler) => {
            pings.push(handler);
            return () => log.push("unsubscribed");
        },
        every: (ms, run) => {
            const job = { ms, run, stopped: false };
            renewals.push(job);
            return () => {
                job.stopped = true;
                log.push("renewal stopped");
            };
        },
        shown: () => showing,
        onShown: (handler) => {
            comebacks.push(handler);
            return () => log.push("comeback stopped");
        },
    };
    const stop = followConversation({ blockId: "b1", viewId: "v1", deps, onState: (s) => states.push(s), initial });
    return { calls, states, pings, renewals, log, stop, show };
}

// The calls are settled on microtasks: let the ones that are due run before looking.
const settled = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

const item = (key: string, rev: number, extra: Partial<ConvItem> = {}): ConvItem => ({
    key,
    rev,
    kind: "text",
    text: key,
    ...extra,
});
const turn = (key: string, rev: number, items: ConvItem[], keys?: string[]): ConvTurn => ({
    key,
    rev,
    items,
    itemkeys: keys ?? items.map((i) => i.key),
});
const answer = (
    rev: number,
    turns: ConvTurn[],
    keys: string[],
    extra: Partial<ConversationView> = {}
): ConversationView => ({
    blockid: "b1",
    status: "ready",
    rev,
    turns,
    keys,
    ...extra,
});

describe("following a conversation", () => {
    it("leases the block under the view's own id, asks from the start, and shows what wavesrv answers", async () => {
        const f = makeFixture();
        expect(f.calls).toHaveLength(1);
        expect(f.calls[0].command).toBe(ConversationCommand);
        expect(f.calls[0].data).toEqual({ blockid: "b1", viewid: "v1", since: 0 });
        f.calls[0].answer(answer(5, [turn("o0", 5, [item("o0", 5, { kind: "user" })])], ["o0"]));
        await settled();
        expect(f.states).toHaveLength(1);
        expect(f.states[0]).toMatchObject({ status: "ready", rev: 5 });
        expect(f.states[0].turns[0].items[0].text).toBe("o0");
        f.stop();
    });

    it("renews the lease on the period that keeps wavesrv's lease alive, and asks from the revision it holds", async () => {
        const f = makeFixture();
        f.calls[0].answer(answer(5, [turn("o0", 5, [item("o0", 5)])], ["o0"]));
        await settled();
        expect(f.renewals).toHaveLength(1);
        // The lease lasts 45 s in wavesrv: the renewal comes at a third of it.
        expect(f.renewals[0].ms).toBe(LeaseRenewMs);
        expect(LeaseRenewMs).toBeLessThanOrEqual(15000);
        f.renewals[0].run();
        expect(f.calls[1].data).toEqual({ blockid: "b1", viewid: "v1", since: 5 });
        f.calls[1].answer(answer(5, [], ["o0"]));
        await settled();
        // Nothing happened since: the window keeps the state it had, and draws nothing again.
        expect(f.states).toHaveLength(1);
        f.stop();
    });

    it("pulls what changed when wavesrv's event says so, and folds the delta into what it holds", async () => {
        const f = makeFixture();
        f.calls[0].answer(answer(5, [turn("o0", 5, [item("o0", 5)])], ["o0"]));
        await settled();
        f.pings[0]();
        expect(f.calls[1].data.since).toBe(5);
        f.calls[1].answer(answer(8, [turn("o0", 8, [item("o40", 8)], ["o0", "o40"])], ["o0"]));
        await settled();
        expect(f.states[1].turns[0].items.map((i) => i.key)).toEqual(["o0", "o40"]);
        expect(f.states[1].rev).toBe(8);
        f.stop();
    });

    it("asks nothing while the view is hidden, which would renew its lease, and asks once when it shows again", async () => {
        const f = makeFixture();
        f.calls[0].answer(answer(5, [turn("o0", 5, [item("o0", 5)])], ["o0"]));
        await settled();
        f.show(false);
        // The agent works on: events come, and the renewal fires late. None of them asks.
        f.pings[0]();
        f.pings[0]();
        f.renewals[0].run();
        f.pings[0]();
        await settled();
        expect(f.calls).toHaveLength(1);
        // It shows again: one question, from the revision it holds.
        f.show(true);
        expect(f.calls).toHaveLength(2);
        expect(f.calls[1].data).toEqual({ blockid: "b1", viewid: "v1", since: 5 });
        f.calls[1].answer(answer(9, [turn("o0", 9, [item("o40", 9)], ["o0", "o40"])], ["o0"]));
        await settled();
        expect(f.states.at(-1).turns[0].items.map((i) => i.key)).toEqual(["o0", "o40"]);
        // And it follows again as before.
        f.pings[0]();
        expect(f.calls).toHaveLength(3);
        f.stop();
    });

    it("asks one question at a time, and once more for every event that came while it waited", async () => {
        const f = makeFixture();
        f.calls[0].answer(answer(5, [turn("o0", 5, [item("o0", 5)])], ["o0"]));
        await settled();
        f.pings[0]();
        f.pings[0]();
        f.pings[0]();
        // One call is in flight; the events that came meanwhile make one more, never three.
        expect(f.calls).toHaveLength(2);
        f.calls[1].answer(answer(6, [turn("o0", 6, [item("o20", 6)], ["o0", "o20"])], ["o0"]));
        await settled();
        expect(f.calls).toHaveLength(3);
        expect(f.calls[2].data.since).toBe(6);
        f.calls[2].answer(answer(7, [turn("o0", 7, [item("o30", 7)], ["o0", "o20", "o30"])], ["o0"]));
        await settled();
        expect(f.calls).toHaveLength(3);
        expect(f.states.at(-1).turns[0].items.map((i) => i.key)).toEqual(["o0", "o20", "o30"]);
        f.stop();
    });

    it("asks again from the start, once, when the answer does not fit what it holds", async () => {
        const f = makeFixture();
        f.calls[0].answer(answer(5, [turn("o0", 5, [item("o0", 5)])], ["o0"]));
        await settled();
        f.pings[0]();
        // wavesrv lists a turn the window never received.
        f.calls[1].answer(answer(9, [], ["o0", "o500"]));
        await settled();
        expect(f.calls).toHaveLength(3);
        expect(f.calls[2].data.since).toBe(0);
        f.calls[2].answer(
            answer(
                9,
                [turn("o0", 5, [item("o0", 5)]), turn("o500", 9, [item("o500", 9, { kind: "user" })])],
                ["o0", "o500"]
            )
        );
        await settled();
        expect(f.states.at(-1).turns.map((t) => t.key)).toEqual(["o0", "o500"]);
        // A whole answer that still does not fit is shown as far as it goes: no third question.
        f.pings[0]();
        f.calls[3].answer(answer(10, [], ["o0", "o500", "o900"]));
        await settled();
        expect(f.calls).toHaveLength(5);
        f.calls[4].answer(answer(10, [turn("o0", 5, [item("o0", 5)])], ["o0", "o500"]));
        await settled();
        expect(f.calls).toHaveLength(5);
        f.stop();
    });

    it("ignores the answer for another block", async () => {
        const f = makeFixture();
        f.calls[0].answer(answer(5, [turn("o0", 5, [item("o0", 5)])], ["o0"], { blockid: "b2" }));
        await settled();
        expect(f.states).toHaveLength(0);
        f.stop();
    });

    it("says why when its first question fails, and keeps what it shows when a later one does", async () => {
        const f = makeFixture();
        f.calls[0].fail(
            new Error('uimsg:{"code":"companion.toomanyviews"}\nToo many views of this companion are open.')
        );
        await settled();
        expect(f.states).toHaveLength(1);
        expect(f.states[0]).toMatchObject({ status: "reason", message: "Too many views of this companion are open." });
        expect(f.states[0].messagetext).toEqual({ code: "companion.toomanyviews" });

        f.pings[0]();
        f.calls[1].answer(answer(5, [turn("o0", 5, [item("o0", 5)])], ["o0"]));
        await settled();
        expect(f.states.at(-1).status).toBe("ready");

        f.pings[0]();
        f.calls[2].fail(new Error("the connection closed"));
        await settled();
        expect(f.states.at(-1).status).toBe("ready");
        expect(f.states.at(-1).turns).toHaveLength(1);
        // The next event asks again.
        f.pings[0]();
        expect(f.calls).toHaveLength(4);
        f.stop();
    });

    it("closes the lease and lets go of the event and the renewal when it ends, and shows nothing after", async () => {
        const f = makeFixture();
        f.stop();
        expect(f.log.sort()).toEqual(["comeback stopped", "renewal stopped", "unsubscribed"]);
        expect(f.calls.map((c) => c.command)).toEqual([ConversationCommand, ConversationCloseCommand]);
        expect(f.calls[1].data).toEqual({ blockid: "b1", viewid: "v1" });
        // An answer that arrives late, an event or a renewal that fires late: nothing is shown, nothing is asked.
        f.calls[0].answer(answer(5, [turn("o0", 5, [item("o0", 5)])], ["o0"]));
        await settled();
        f.pings[0]();
        f.renewals[0].run();
        expect(f.states).toHaveLength(0);
        expect(f.calls).toHaveLength(2);
        f.stop();
        expect(f.calls).toHaveLength(2);
    });

    it("shows no reason for a question that fails after it ended", async () => {
        const f = makeFixture();
        f.stop();
        f.calls[0].fail(new Error("the connection closed"));
        await settled();
        expect(f.states).toHaveLength(0);
    });
});

// FR-CONV-001 (#3068): a view that is back after the terminal was shown as itself holds what it held, and asks for what
// changed since, not for the whole session again.
describe("following a conversation the window kept", () => {
    const kept = (): ConversationState => ({
        ...emptyConversation("ready"),
        rev: 5,
        turns: [turn("o0", 5, [item("o0", 5)])],
    });

    it("asks from the revision it holds, and folds the delta into what it held", async () => {
        const f = makeFixture(kept());
        expect(f.calls).toHaveLength(1);
        expect(f.calls[0].data).toEqual({ blockid: "b1", viewid: "v1", since: 5 });
        f.calls[0].answer(answer(8, [turn("o0", 8, [item("o40", 8)], ["o0", "o40"])], ["o0"]));
        await settled();
        expect(f.states).toHaveLength(1);
        expect(f.states[0].rev).toBe(8);
        expect(f.states[0].turns[0].items.map((i) => i.key)).toEqual(["o0", "o40"]);
        f.stop();
    });

    it("draws nothing again when nothing happened while the terminal was in front", async () => {
        const f = makeFixture(kept());
        f.calls[0].answer(answer(5, [], ["o0"]));
        await settled();
        expect(f.states).toHaveLength(0);
        f.stop();
    });

    it("asks again from the start, once, when the answer lists a turn the window never received", async () => {
        const f = makeFixture(kept());
        f.calls[0].answer(answer(2, [], ["o0", "o9"]));
        await settled();
        expect(f.calls).toHaveLength(2);
        expect(f.calls[1].data.since).toBe(0);
        f.stop();
    });

    it("starts from nothing when what the window kept was never read", async () => {
        const f = makeFixture({ ...emptyConversation("reason"), rev: 7 });
        expect(f.calls[0].data.since).toBe(0);
        f.stop();
    });
});
