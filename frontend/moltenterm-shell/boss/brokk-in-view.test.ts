// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Brokk does not come for what the developer already has in view (FR-BOSS-009, AC63 and AC64, #2166), and a card whose
// source is in view is seen (FR-BOSS-014, AC120).

import { globalStore } from "@/app/store/jotaiStore";
import { atom, Atom, createStore, PrimitiveAtom } from "jotai";
import { afterEach, describe, expect, it } from "vitest";
import type { AgentSeenView, AgentStateInfo, AgentStatesData } from "../agent-state-model";
import { LookSource, NotificationLookWatcher } from "../notification-settle";
import { toastsToShow } from "../notification-toasts";
import { activeEntries, MoltentermNotification } from "../notifications-model";
import type { ReviewPr, ReviewsAnswer } from "../reviews/reviews-model";
import {
    eventSourceInView,
    NothingInView,
    notificationInView,
    prCardDir,
    prCardSeenInView,
    projectInView,
} from "../source-in-view";
import { EmptyHandled, HandledRows, markRowHandled } from "./boss-handled";
import { buildToHandle, ToHandleInput } from "./boss-to-handle-model";
import { edgeNewsAfter, NoNews } from "./brokk-edge-model";
import { BrokkHub, HubDeps } from "./brokk-hub";
import { avatarBadgeOf } from "./brokk-hub-feed";
import { hideSeen, startSeenRows } from "./brokk-seen";
import { LeftViewDelayMs } from "./brokk-visit";
import { DefaultVisitSettings, type BrokkEvent } from "./brokk-visit-events";
import { EmptyShared, SharedVisit } from "./brokk-visit-share";

// 14:00 on the local clock, far from the default quiet hours. The clock only moves by hand.
const T = new Date(2026, 10, 6, 14, 0, 0).getTime();
const Min = 60_000;
const Source = "test";

// An agent that has waited past the default threshold of 5 min: set to Vient by default.
const waiting: BrokkEvent = { key: "agent:blockA", kind: "blocked", since: T - 6 * Min };

const showsA: AgentSeenView = { active: true, blockIds: ["blockA", "blockB"], focusedBlockId: "blockB" };
const showsOther: AgentSeenView = { active: true, blockIds: ["blockC"], focusedBlockId: "blockC" };
const unfocused: AgentSeenView = NothingInView;

function fixture(shared: { stored: SharedVisit } = { stored: EmptyShared }) {
    const clock = { now: T };
    const pending = new Map<number, { run: () => void; at: number }>();
    let nextId = 1;
    const deps: HubDeps = {
        now: () => clock.now,
        setTimer: (run, ms) => {
            const id = nextId++;
            pending.set(id, { run, at: clock.now + ms });
            return id;
        },
        clearTimer: (id) => pending.delete(id as number),
        overlayOpen: () => false,
        openPanel: () => {},
        readShared: () => shared.stored,
        writeShared: (next) => {
            shared.stored = next;
        },
    };
    const hub = new BrokkHub(deps);
    const advance = (ms: number) => {
        const target = clock.now + ms;
        for (;;) {
            const due = [...pending.entries()].filter(([, t]) => t.at <= target).sort((a, b) => a[1].at - b[1].at);
            if (due.length === 0) {
                break;
            }
            const [id, timer] = due[0];
            pending.delete(id);
            clock.now = Math.max(clock.now, timer.at);
            timer.run();
        }
        clock.now = target;
    };
    hub.markReady();
    return { hub, clock, advance, shared };
}

function notice(id: string, blockid: string): MoltentermNotification {
    return { id, blockid, source: "agent", kind: "warning", title: id, time: T, updated: T, read: false } as any;
}

// A pull request's card as the merge queue publishes it (pkg/molten/review/batch_notify.go): no pane, and a click action
// that opens the card in the Integration panel of its project.
function prCard(id: string, dir: string, over: Partial<MoltentermNotification> = {}): MoltentermNotification {
    return {
        id,
        source: "agent",
        kind: "warning",
        title: `${id} needs you`,
        time: T,
        updated: T,
        read: false,
        actions: [
            {
                id: "card",
                label: "Show in Integration",
                kind: "gesture",
                gesture: "reviews:card",
                args: { dir, number: 7 },
                lasting: true,
            },
        ],
        ...over,
    } as MoltentermNotification;
}

describe("what is in view (source-in-view.ts)", () => {
    it("knows an agent's pane, a finished agent and a pull request's project, only in the active view", () => {
        const view: AgentSeenView = { ...showsA, prDirs: ["C:\\work\\app"] };
        expect(eventSourceInView("agent:blockA", view)).toBe(true);
        expect(eventSourceInView("finished:blockB", view)).toBe(true);
        expect(eventSourceInView("agent:blockC", view)).toBe(false);
        expect(eventSourceInView("ci:C:\\work\\app:12", view)).toBe(true);
        expect(eventSourceInView("ready:/other:3", view)).toBe(false);
        expect(eventSourceInView("download:x", view)).toBe(false);
        expect(eventSourceInView("agent:blockA", { ...view, active: false })).toBe(false);
        expect(notificationInView({ blockid: "blockA" }, view)).toBe(true);
        expect(notificationInView({ blockid: "blockA" }, unfocused)).toBe(false);
        expect(notificationInView({}, view)).toBe(false);
    });

    it("knows the Integration panel of a project whatever its trailing separator, only in the active view", () => {
        const view: AgentSeenView = { ...showsA, prDirs: ["/work/app/"] };
        expect(projectInView("/work/app", view)).toBe(true);
        expect(projectInView("/work/other", view)).toBe(false);
        expect(projectInView("", view)).toBe(false);
        expect(projectInView("/work/app", { ...view, active: false })).toBe(false);
        expect(eventSourceInView("ready:/work/app:3", view)).toBe(true);
    });

    it("knows every kind of pull request card on the Integration panel of its project, a blocked one included", () => {
        const view: AgentSeenView = { ...showsOther, prDirs: ["/work/app"] };
        for (const kind of ["warning", "error", "success", "info"] as const) {
            const card = prCard(`n-${kind}`, "/work/app", { kind });
            expect(prCardDir(card)).toBe("/work/app");
            expect(notificationInView(card, view)).toBe(true);
            expect(notificationInView(card, unfocused)).toBe(false);
        }
        expect(notificationInView(prCard("n", "/work/elsewhere"), view)).toBe(false);
        expect(notificationInView(prCard("n", "/work/app"), { ...view, prDirs: [] })).toBe(false);
        expect(prCardDir(notice("n1", "blockA"))).toBe("");
    });

    it("holds back the toast of a pull request's card whose project is in view, and no other", () => {
        const view: AgentSeenView = { ...showsOther, prDirs: ["/work/app"] };
        const entries = [prCard("blocked", "/work/app"), prCard("elsewhere", "/work/elsewhere")];
        const ids = new Set(["blocked", "elsewhere"]);
        expect(toastsToShow(entries, ids, view).map((e) => e.id)).toEqual(["elsewhere"]);
        expect(toastsToShow(entries, ids, unfocused).map((e) => e.id)).toEqual(["blocked", "elsewhere"]);
    });

    it("sees a pull request's card unless it asks for an answer or is closed", () => {
        const view: AgentSeenView = { ...showsOther, prDirs: ["/work/app"] };
        expect(prCardSeenInView(prCard("blocked", "/work/app"), view)).toBe(true);
        expect(prCardSeenInView(prCard("waiting", "/work/app", { blockid: "blockC" }), view)).toBe(false);
        expect(prCardSeenInView(prCard("closed", "/work/app", { archived: T }), view)).toBe(false);
        expect(prCardSeenInView(prCard("blocked", "/work/app"), unfocused)).toBe(false);
        expect(prCardSeenInView(notice("n1", "blockA"), view)).toBe(false);
    });
});

describe("AC-1: an agent that waits or stopped stays listed while its pane is in view, and he does not come", () => {
    // An agent's row is never seen by being in view (AC120, below, AC16.2): the hub is fed it, and holds the visit back.
    it("he does not come and the sidebar does not move, but the badge counts it", () => {
        const { hub } = fixture();
        hub.inView(showsA);
        hub.feed(Source, [waiting]);
        const view = hub.getView();
        expect(view.visit).toBeNull();
        expect(view.cue).toBe(false);
        expect(view.badge).toBe(1);
        expect(view.badgeKeys).toEqual(["agent:blockA"]);
        expect(view.comingKeys).toEqual([]);
        expect(view.heldKeys).toEqual(["agent:blockA"]);
        const ready = edgeNewsAfter(NoNews, [], [], false, true);
        const step = edgeNewsAfter(ready.news, view.badgeKeys, view.comingKeys, false, true, view.heldKeys);
        expect(step.fresh).toBe(false);
    });

    it("folds a visit that is up when the developer brings the pane into view", () => {
        const { hub } = fixture();
        hub.inView(showsOther);
        hub.feed(Source, [waiting]);
        expect(hub.getView().visit).not.toBeNull();
        hub.inView(showsA);
        expect(hub.getView().visit).toBeNull();
    });

    it("toasts nothing for a notification of a pane in view, and the rest as before", () => {
        const entries = [notice("n1", "blockA"), notice("n2", "blockC")];
        const ids = new Set(["n1", "n2"]);
        expect(toastsToShow(entries, ids, showsA).map((e) => e.id)).toEqual(["n2"]);
        expect(toastsToShow(entries, ids, unfocused).map((e) => e.id)).toEqual(["n1", "n2"]);
    });
});

describe("AC-2: the pane is in another view, or the window is not focused", () => {
    it("he comes as today", () => {
        for (const view of [showsOther, unfocused]) {
            const { hub } = fixture();
            hub.inView(view);
            hub.feed(Source, [waiting]);
            expect(hub.getView().visit?.keys).toEqual(["agent:blockA"]);
            expect(hub.getView().comingKeys).toEqual(["agent:blockA"]);
            expect(hub.getView().heldKeys).toEqual([]);
        }
    });
});

describe("AC-3: the developer leaves the view while the agent still waits", () => {
    it("he comes once, about a minute after, as if it had just arrived", () => {
        const { hub, advance } = fixture();
        hub.inView(showsA);
        hub.feed(Source, [waiting]);
        advance(5 * Min);
        expect(hub.getView().visit).toBeNull();
        hub.inView(showsOther);
        expect(hub.getView().visit).toBeNull();
        advance(LeftViewDelayMs - 1000);
        expect(hub.getView().visit).toBeNull();
        expect(hub.getView().heldKeys).toEqual(["agent:blockA"]);
        advance(1000);
        expect(hub.getView().visit?.keys).toEqual(["agent:blockA"]);
        expect(hub.getView().comingKeys).toEqual(["agent:blockA"]);
        hub.open();
        // Until it turns grave (15 min of waiting), which is told again as before.
        advance(2 * Min);
        expect(hub.getView().visit).toBeNull();
    });

    it("the sidebar moves for it once it is let go", () => {
        const before = edgeNewsAfter(edgeNewsAfter(NoNews, [], [], false, true).news, ["k"], [], false, true, ["k"]);
        expect(before.fresh).toBe(false);
        const after = edgeNewsAfter(before.news, ["k"], ["k"], false, true, []);
        expect(after.fresh).toBe(true);
        expect(edgeNewsAfter(after.news, ["k"], ["k"], false, true, []).fresh).toBe(false);
    });

    it("nothing comes when the developer acted before leaving", () => {
        const { hub, advance } = fixture();
        hub.inView(showsA);
        hub.feed(Source, [waiting]);
        advance(Min);
        hub.feed(Source, []);
        hub.inView(showsOther);
        advance(10 * Min);
        expect(hub.getView().visit).toBeNull();
        expect(hub.getView().badge).toBe(0);
    });

    it("another view or window holds it too while the source is in view, and lets it go after the delay", () => {
        const shared = { stored: EmptyShared };
        const front = fixture(shared);
        front.hub.inView(showsA);
        front.hub.feed(Source, [waiting]);
        const other = fixture(shared);
        other.hub.inView(unfocused);
        other.hub.sharedChanged(shared.stored);
        other.hub.feed(Source, [waiting]);
        expect(other.hub.getView().visit).toBeNull();
        // The front view keeps renewing its hold while the pane stays shown.
        for (let i = 0; i < 6; i++) {
            front.advance(20_000);
            other.clock.now = front.clock.now;
            other.hub.sharedChanged(shared.stored);
            expect(other.hub.getView().visit).toBeNull();
        }
        // The front window closes: its last hold ends by itself, within a minute.
        other.advance(LeftViewDelayMs);
        expect(other.hub.getView().visit?.keys).toEqual(["agent:blockA"]);
    });
});

// ---- AC120: a card whose source is in view is seen ----------------------------------------------------------------------

const Dir = "/work/app";
const InPane: AgentSeenView = { active: true, blockIds: ["blockA"], focusedBlockId: "blockA" };
const InIntegration: AgentSeenView = { active: true, blockIds: ["review"], focusedBlockId: "review", prDirs: [Dir] };

function agentState(state: AgentStateInfo["state"], since: number): AgentStateInfo {
    return {
        blockid: "blockA",
        workspaceid: "w1",
        agent: "claude",
        agentname: "Claude Code",
        firstname: "Ada",
        state,
        since,
        version: 1,
    };
}

function statesOf(...list: AgentStateInfo[]): AgentStatesData {
    return { states: Object.fromEntries(list.map((info) => [info.blockid, info])), versions: {} } as AgentStatesData;
}

function pr(number: number, over: Partial<ReviewPr> = {}): ReviewPr {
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
        ci: { state: "success", success: 1, failure: 0, pending: 0, checks: [] },
        report: { state: "present" },
        unpublished: 0,
        ...over,
    } as ReviewPr;
}

function failing(number: number, failedAt: string): ReviewPr {
    const ci = {
        state: "failure",
        success: 0,
        failure: 1,
        pending: 0,
        checks: [{ name: "build", state: "failure", completedat: failedAt }],
    };
    return pr(number, { ci: ci as ReviewPr["ci"] });
}

function answerOf(...list: ReviewPr[]): Record<string, ReviewsAnswer> {
    return { [Dir]: { dir: Dir, state: "ok", ready: list, drafts: [] } as ReviewsAnswer };
}

const NoRows: ToHandleInput = {
    states: statesOf(),
    notifications: [],
    answers: {},
    readied: {},
    sessions: [],
    parked: {},
};

// What the window does, wired as the app wires it (boss-store.ts): the rows are built with the marks, what is in view
// is left out of them, the marks are written for it, and the hub is fed the rows that are left.
function makeWorld(initial: Partial<ToHandleInput> = {}) {
    const store = createStore();
    const input = atom({ ...NoRows, ...initial }) as PrimitiveAtom<ToHandleInput>;
    const handled = atom(EmptyHandled) as PrimitiveAtom<HandledRows>;
    const view = atom(NothingInView) as PrimitiveAtom<AgentSeenView>;
    const raw = atom((get) => buildToHandle({ ...get(input), handled: get(handled) }));
    const shown = atom((get) => hideSeen(get(raw), get(view)));
    const { hub, clock, advance } = fixture();
    const feed = () => hub.syncRows(store.get(shown).items);
    const stops = [
        startSeenRows({
            store,
            listAtom: raw,
            viewAtom: view,
            settle: (rows) =>
                store.set(handled, (before) =>
                    rows.reduce((next, row) => markRowHandled(next, row, clock.now), before)
                ),
        }),
        store.sub(shown, feed),
        store.sub(view, () => hub.inView(store.get(view))),
    ];
    feed();
    return {
        hub,
        clock,
        advance,
        look: (next: AgentSeenView) => store.set(view, next),
        change: (over: Partial<ToHandleInput>) => store.set(input, (before) => ({ ...before, ...over })),
        listed: () => store.get(shown).items.map((item) => item.key),
        finishes: () => store.get(shown).info.map((item) => item.key),
        stop: () => stops.forEach((stop) => stop()),
    };
}

describe("AC120: a card whose source is in view is seen", () => {
    let world: ReturnType<typeof makeWorld>;

    afterEach(() => world?.stop());

    describe("AC-1: it leaves the badge and the list", () => {
        it("a failing CI, while the Integration panel of its project is in view, and stays gone after leaving", () => {
            world = makeWorld({ answers: answerOf(failing(7, "2026-11-06T09:00:00Z")) });
            expect(world.listed()).toEqual([`ci:${Dir}:7`]);
            expect(world.hub.getView().badgeKeys).toEqual([`ci:${Dir}:7`]);

            world.look(InIntegration);
            expect(world.listed()).toEqual([]);
            expect(world.hub.getView().badge).toBe(0);
            expect(world.hub.getView().heldKeys).toEqual([]);

            world.look(NothingInView);
            world.advance(10 * Min);
            expect(world.listed()).toEqual([]);
            expect(world.hub.getView().badge).toBe(0);
            expect(world.hub.getView().visit).toBeNull();
        });

        it("a pull request ready to merge, the same way", () => {
            world = makeWorld({ answers: answerOf(pr(8)) });
            expect(world.listed()).toEqual([`ready:${Dir}:8`]);
            world.look(InIntegration);
            expect(world.listed()).toEqual([]);
            world.look(NothingInView);
            expect(world.listed()).toEqual([]);
            expect(world.hub.getView().badge).toBe(0);
        });

        it("a card that arrives while its source is in view is never listed", () => {
            world = makeWorld();
            world.look(InIntegration);
            world.change({ answers: answerOf(failing(7, "2026-11-06T09:00:00Z")) });
            expect(world.listed()).toEqual([]);
            expect(world.hub.getView().badge).toBe(0);
        });

        it("an agent that finished, while its pane is in view", () => {
            world = makeWorld({ states: statesOf(agentState("done", T - Min)) });
            expect(world.finishes()).toEqual(["done:blockA"]);
            world.look(InPane);
            expect(world.finishes()).toEqual([]);
            world.look(NothingInView);
            expect(world.finishes()).toEqual([]);
        });

        it("not a card of another pane or another project", () => {
            world = makeWorld({
                states: statesOf(agentState("waiting", T - 6 * Min)),
                answers: answerOf(failing(7, "2026-11-06T09:00:00Z")),
            });
            world.look({ active: true, blockIds: ["blockC"], focusedBlockId: "blockC", prDirs: ["/work/other"] });
            expect(world.listed().sort()).toEqual(["agent:blockA", `ci:${Dir}:7`]);
            world.look({ ...InIntegration, active: false });
            expect(world.listed().sort()).toEqual(["agent:blockA", `ci:${Dir}:7`]);
        });
    });

    describe("AC-2: it comes back only when its state changes", () => {
        it("the CI fails again, or the pull request is updated", () => {
            world = makeWorld({ answers: answerOf(failing(7, "2026-11-06T09:00:00Z")) });
            world.look(InIntegration);
            world.look(NothingInView);
            expect(world.listed()).toEqual([]);

            world.change({ answers: answerOf(failing(7, "2026-11-06T09:00:00Z")) });
            expect(world.listed()).toEqual([]);

            world.change({ answers: answerOf(failing(7, "2026-11-07T09:00:00Z")) });
            expect(world.listed()).toEqual([`ci:${Dir}:7`]);
            expect(world.hub.getView().badge).toBe(1);

            world.look(InIntegration);
            expect(world.listed()).toEqual([]);
            world.look(NothingInView);

            world.change({ answers: answerOf(pr(9)) });
            expect(world.listed()).toEqual([`ready:${Dir}:9`]);
            world.look(InIntegration);
            world.look(NothingInView);
            expect(world.listed()).toEqual([]);
            world.change({ answers: answerOf(pr(9, { updatedat: "2026-11-08T09:00:00Z" })) });
            expect(world.listed()).toEqual([`ready:${Dir}:9`]);
        });

        it("the agent finishes again", () => {
            world = makeWorld({ states: statesOf(agentState("done", T - 2 * Min)) });
            world.look(InPane);
            world.look(NothingInView);
            expect(world.finishes()).toEqual([]);
            world.change({ states: statesOf(agentState("done", T - Min)) });
            expect(world.finishes()).toEqual(["done:blockA"]);
        });

        it("the card is never brought back by leaving the view, however long after", () => {
            world = makeWorld({
                answers: answerOf(failing(7, "2026-11-06T09:00:00Z")),
                states: statesOf(agentState("done", T - Min)),
            });
            world.look({ ...InIntegration, blockIds: ["blockA"] });
            world.advance(LeftViewDelayMs);
            world.look(showsOther);
            world.advance(LeftViewDelayMs + 1000);
            world.look(unfocused);
            world.advance(30 * Min);
            expect(world.listed()).toEqual([]);
            expect(world.finishes()).toEqual([]);
            expect(world.hub.getView().visit).toBeNull();
            expect(world.hub.getView().badge).toBe(0);
        });
    });

    describe("AC-4: an agent that waits or stopped, and what asks for an answer, are not settled by looking at it", () => {
        it("an agent that waits stays in To handle and on the badge while its pane is in view, and he does not come", () => {
            world = makeWorld({ states: statesOf(agentState("waiting", T - 6 * Min)) });
            expect(world.listed()).toEqual(["agent:blockA"]);
            world.look(InPane);
            expect(world.listed()).toEqual(["agent:blockA"]);
            expect(world.hub.getView().badge).toBe(1);
            expect(world.hub.getView().badgeKeys).toEqual(["agent:blockA"]);
            expect(world.hub.getView().heldKeys).toEqual(["agent:blockA"]);
            expect(world.hub.getView().visit).toBeNull();
        });

        it("an agent that stopped on an error stays listed and counted while its pane is in view", () => {
            world = makeWorld({ states: statesOf(agentState("error", T - 6 * Min)) });
            world.look(InPane);
            expect(world.listed()).toEqual(["agent:blockA"]);
            expect(world.hub.getView().badge).toBe(1);
            expect(world.hub.getView().visit).toBeNull();
        });

        it("the agent that waited is still listed once the developer leaves the view, and he comes as AC63 says", () => {
            world = makeWorld({ states: statesOf(agentState("waiting", T - 6 * Min)) });
            world.look(InPane);
            world.look(showsOther);
            expect(world.listed()).toEqual(["agent:blockA"]);
            world.advance(LeftViewDelayMs);
            expect(world.listed()).toEqual(["agent:blockA"]);
            expect(world.hub.getView().badge).toBe(1);
            expect(world.hub.getView().visit?.keys).toEqual(["agent:blockA"]);
        });

        it("an agent that waits is not marked as handled by being in view", () => {
            world = makeWorld({ states: statesOf(agentState("waiting", T - 6 * Min)) });
            world.look(InPane);
            world.look(NothingInView);
            world.change({ states: statesOf(agentState("waiting", T - 6 * Min)) });
            expect(world.listed()).toEqual(["agent:blockA"]);
        });

        it("an agent's question stays listed and counted, and he does not come while its pane is in view", () => {
            world = makeWorld({
                states: statesOf(agentState("waiting", T - 6 * Min)),
                notifications: [notice("question", "blockA")],
            });
            world.look(InPane);
            expect(world.listed()).toEqual(["agent:blockA"]);
            expect(world.hub.getView().badge).toBe(1);
            expect(world.hub.getView().visit).toBeNull();
            expect(world.hub.getView().heldKeys).toEqual(["agent:blockA"]);

            world.look(showsOther);
            world.advance(LeftViewDelayMs);
            expect(world.listed()).toEqual(["agent:blockA"]);
            expect(world.hub.getView().visit?.keys).toEqual(["agent:blockA"]);
        });

        it("a hand-off request stays listed wherever the developer looks", () => {
            world = makeWorld({
                handoffs: [
                    {
                        requestid: "r1",
                        fromblockid: "blockA",
                        toblockid: "blockB",
                        from: "Ada",
                        to: "Léa",
                        goal: "A goal",
                        createdat: T,
                    },
                ],
            });
            world.look({ ...InPane, prDirs: [Dir] });
            expect(world.listed()).toEqual(["handoff:r1"]);
        });

        it("an agent that waits with a question is settled once it moves on, as before", () => {
            world = makeWorld({
                states: statesOf(agentState("waiting", T - 6 * Min)),
                notifications: [notice("question", "blockA")],
            });
            world.look(InPane);
            world.change({ states: statesOf(agentState("working", T)), notifications: [] });
            expect(world.listed()).toEqual([]);
        });
    });
});

describe("AC-3: a blocked pull request's card is seen on the Integration panel of its project", () => {
    const entries = atom([]) as PrimitiveAtom<MoltentermNotification[]>;
    const view = atom(NothingInView) as PrimitiveAtom<AgentSeenView>;
    const source = atom((get) => ({ entries: get(entries), view: get(view) })) as Atom<LookSource>;
    let stop: () => void;

    // What the notification centre does when the developer saw a card: resolved and filed (notifications-store.ts handle).
    const settle = (ids: string[]) =>
        globalStore.set(entries, (list) =>
            list.map((e) => (ids.includes(e.id) ? { ...e, resolved: T, archived: T, read: true } : e))
        );
    const listed = () =>
        buildToHandle({ ...NoRows, notifications: activeEntries(globalStore.get(entries)) }).items.map(
            (item) => item.key
        );
    const badge = () =>
        avatarBadgeOf(
            buildToHandle({ ...NoRows, notifications: activeEntries(globalStore.get(entries)) }).items,
            0,
            DefaultVisitSettings
        ).count;
    const blocked = (id: string, reason: string) =>
        prCard(id, Dir, { title: `#7 needs you: the merge queue stopped on it`, message: `Reason: ${reason}.` });

    afterEach(() => {
        stop?.();
        globalStore.set(entries, []);
        globalStore.set(view, NothingInView);
    });

    it("leaves the badge while the Integration panel is in view, stays gone after leaving, and comes back for a new block", () => {
        globalStore.set(entries, [blocked("stop1", "GitHub blocks the merge (a review or a rule)")]);
        stop = new NotificationLookWatcher(source, settle, 1500).start();
        expect(listed()).toEqual(["notif:stop1"]);
        expect(badge()).toBe(1);

        globalStore.set(view, InIntegration);
        expect(listed()).toEqual([]);
        expect(badge()).toBe(0);

        globalStore.set(view, NothingInView);
        expect(listed()).toEqual([]);
        expect(badge()).toBe(0);

        globalStore.set(entries, (list) => [...list, blocked("stop2", "its checks did not finish in time")]);
        expect(listed()).toEqual(["notif:stop2"]);
        expect(badge()).toBe(1);

        globalStore.set(view, InIntegration);
        expect(listed()).toEqual([]);
        expect(badge()).toBe(0);
    });

    it("stays listed while another project's Integration panel is in view", () => {
        globalStore.set(entries, [blocked("stop1", "GitHub blocks the merge (a review or a rule)")]);
        stop = new NotificationLookWatcher(source, settle, 1500).start();
        globalStore.set(view, { ...InIntegration, prDirs: ["/work/other"] });
        expect(listed()).toEqual(["notif:stop1"]);
        expect(badge()).toBe(1);
    });
});
