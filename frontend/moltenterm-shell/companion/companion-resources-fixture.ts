// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Invented readings of a 10-core, 64 GB computer for the tests of the Resources block and its preview (#2769): the numbers
// of the validated mockup (the processor 8.3 of 10 busy, 35.1 GB of 64 in use, load 0.9 per core), with Hilda at work on
// #2758, Sven waiting, Ingrid running a build outside the queue, and Rémy, an agent of another workspace, holding the second
// slot. Synthetic data only.

import type { ResourcesSettings, ResourcesView } from "../agent-state-model";
import { agentState, OtherWorkspace, statesOf, ThisWorkspace } from "./companion-holds-fixture";

export const GiB = 1024 ** 3;
const Min = 60_000;

export const gib = (n: number) => Math.round(n * GiB);

const machine = {
    known: true,
    cores: 10,
    perfcores: 8,
    memtotal: gib(64),
    pressure: "normal" as const,
    loaded: false,
};
const reserve = { cores: 3, mem: gib(12.8) };
const budget = { perslot: 3, permem: gib(1.5), permemfrom: "default" as const, perslotfrom: "default" as const };

// Nothing set by the developer: each number is what automatic gives (#2773).
const automatic: ResourcesSettings = {
    reservecores: { set: false, value: 3, auto: 3 },
    reservemem: { set: false, value: gib(12.8), auto: gib(12.8) },
    slots: { set: false, value: 2, auto: 2 },
    agents: { set: false, value: 6, auto: 6 },
    freeidle: { set: false, value: true, auto: true },
};

// The reading with the developer's numbers set: each one in force (set), what it was before kept as what automatic gives.
export function setBy(
    view: ResourcesView,
    changes: Partial<Record<Exclude<keyof ResourcesSettings, "freeidle">, number>>
): ResourcesView {
    const settings: ResourcesSettings = { ...view.settings };
    for (const id of Object.keys(changes) as Exclude<keyof ResourcesSettings, "freeidle">[]) {
        settings[id] = { set: true, value: changes[id], auto: view.settings[id].auto };
    }
    return { ...view, settings };
}

// The developer turned "free an idle slot by itself" off (#3063).
export function freeIdleOff(view: ResourcesView): ResourcesView {
    return { ...view, settings: { ...view.settings, freeidle: { set: true, value: false, auto: true } } };
}

// Both slots taken (one by an agent of another workspace), one run queued and one outside the queue: room for 2 more agents,
// not for their tests.
export function busyReading(now: number): ResourcesView {
    return {
        at: now,
        machine: { ...machine, load1: 9, load5: 7.2, percore: 0.9, cpubusy: 0.83, memavailable: gib(28.9) },
        reserve,
        slots: {
            max: 2,
            ceiling: 2,
            inuse: 2,
            threads: 3,
            open: true,
            holders: [
                {
                    id: "s1",
                    agent: "Hilda",
                    workspaceid: ThisWorkspace,
                    ticket: 2758,
                    kind: "vitest",
                    branch: "fix/2758-telemetry-flood",
                    since: now - 4 * Min,
                    cores: 2.9,
                    mem: gib(1.8),
                },
                {
                    id: "s2",
                    agent: "Rémy",
                    workspaceid: OtherWorkspace,
                    ticket: 2763,
                    kind: "gotest",
                    branch: "fix/2763-queue",
                    since: now - 3 * Min,
                    cores: 2.7,
                    mem: gib(2.4),
                },
            ],
            queued: [{ agent: "Sven", ticket: 2761, kind: "gotest", position: 1, since: now - 2 * Min }],
            outside: [
                {
                    agent: "Ingrid",
                    ticket: 2770,
                    kind: "buildfrontend",
                    since: now - Min,
                    cores: 1.6,
                    mem: gib(0.9),
                },
            ],
        },
        agents: { ...budget, working: 4, max: 6, available: 2, measured: 4, mem: gib(13.5) },
        settings: automatic,
        disk: { data: { free: gib(412), total: gib(926) }, low: false },
    };
}

// The same, with Hilda's run on one test file beside the full slots, and one of Sven's that waits for a small place (#3178).
export function smallReading(now: number): ResourcesView {
    const view = busyReading(now);
    return {
        ...view,
        slots: {
            ...view.slots,
            small: {
                max: 2,
                running: [
                    {
                        id: "s5",
                        agent: "Hilda",
                        workspaceid: ThisWorkspace,
                        ticket: 2758,
                        kind: "vitest",
                        branch: "fix/2758-telemetry-flood",
                        since: now - Min,
                        cores: 1.1,
                        mem: gib(0.4),
                        small: true,
                    },
                ],
                queued: [{ id: "s6", agent: "Sven", ticket: 2761, kind: "gotest", position: 1, small: true }],
            },
        },
    };
}

// The computer is loaded and the agents are at their ceiling: nothing heavy starts, and no other agent should.
export function loadedReading(now: number): ResourcesView {
    const view = busyReading(now);
    return {
        ...view,
        machine: {
            ...view.machine,
            load1: 23,
            load5: 14,
            percore: 2.3,
            cpubusy: 1,
            memavailable: gib(21.1),
            loaded: true,
        },
        slots: {
            ...view.slots,
            open: false,
            reason: "machinebusy",
            holders: [
                { ...view.slots.holders[0], since: now - 11 * Min, cores: 3, mem: gib(1.9) },
                { ...view.slots.holders[1], since: now - 6 * Min, cores: 3, mem: gib(2.6) },
            ],
            queued: [
                { agent: "Sven", ticket: 2761, kind: "gotest", position: 1, since: now - 7 * Min },
                { agent: "Ragna", ticket: 2765, kind: "vitest", position: 2, since: now - 3 * Min },
            ],
            outside: [
                {
                    agent: "Ingrid",
                    ticket: 2770,
                    kind: "buildfrontend",
                    since: now - 5 * Min,
                    cores: 2.8,
                    mem: gib(3.4),
                },
            ],
        },
        agents: { ...view.agents, working: 6, available: 0, reason: "agentlimit", mem: gib(20.5) },
    };
}

// Nothing taken: 4 more agents may start and 2 heavy runs may start right away.
export function calmReading(now: number): ResourcesView {
    const view = busyReading(now);
    return {
        ...view,
        machine: { ...view.machine, load1: 2, load5: 1.6, percore: 0.2, cpubusy: 0.14, memavailable: gib(40.1) },
        slots: { ...view.slots, inuse: 0, holders: [], queued: [], outside: [] },
        agents: { ...view.agents, working: 2, available: 4, measured: 2, mem: gib(3.1) },
    };
}

// What this computer learned of its own agents (#2773): an agent takes 2.2 GB with its tools, and a slot serves 4 agents of
// them, learned since three days: room for 6 more agents of 8.
export function learnedReading(now: number): ResourcesView {
    const view = calmReading(now);
    const since = now - 3 * 24 * 60 * Min;
    return {
        ...view,
        agents: {
            ...view.agents,
            max: 8,
            available: 6,
            permem: gib(2.2),
            permemfrom: "learned",
            permemsince: since,
            perslot: 4,
            perslotfrom: "learned",
            perslotsince: since,
        },
    };
}

// The volume the data lives on is short of space: 3.2 GB free of 926.
export function shortDiskReading(now: number): ResourcesView {
    return { ...calmReading(now), disk: { data: { free: gib(3.2), total: gib(926) }, low: true } };
}

// The system tells too little: the safe default budget applies.
export function unknownReading(now: number): ResourcesView {
    return {
        at: now,
        machine: { known: false, cores: 4, pressure: "unknown", loaded: false },
        reserve: { cores: 2, mem: 0 },
        slots: { max: 1, ceiling: 1, inuse: 0, threads: 2, open: true, holders: [], queued: [], outside: [] },
        agents: { ...budget, working: 1, max: 3, available: 2, measured: 0 },
        settings: {
            reservecores: { set: false, value: 2, auto: 2 },
            reservemem: { set: false, value: 0, auto: 0 },
            slots: { set: false, value: 1, auto: 1 },
            agents: { set: false, value: 3, auto: 3 },
            freeidle: { set: false, value: true, auto: true },
        },
    };
}

// The validated mockup's case (#3063): the one slot of a 10-core, 64 GB computer held for 47 min by Clara's browser test,
// which did nothing for 22 min of them, while Basile's tests and Sven's wait for it. Hilda, whose companion it is, works in
// the same workspace as Clara.
export function idleReading(now: number): ResourcesView {
    const view = calmReading(now);
    return {
        ...view,
        machine: { ...view.machine, load1: 4, load5: 3.4, percore: 0.4, cpubusy: 0.21, memavailable: gib(34.6) },
        slots: {
            ...view.slots,
            max: 1,
            ceiling: 1,
            inuse: 1,
            holders: [
                {
                    id: "s9",
                    agent: "Clara",
                    workspaceid: ThisWorkspace,
                    ticket: 418,
                    kind: "e2e",
                    branch: "feature/418-export-csv",
                    since: now - 47 * Min,
                    idlesince: now - 22 * Min,
                    mem: gib(0.3),
                },
            ],
            queued: [
                { id: "q1", agent: "Basile", ticket: 421, kind: "gotest", position: 1, since: now - 21 * Min },
                { id: "q2", agent: "Sven", ticket: 425, kind: "vitest", position: 2, since: now - 12 * Min },
            ],
            outside: [],
        },
        agents: { ...view.agents, working: 3, max: 5, available: 2, measured: 3, mem: gib(5.1) },
        settings: {
            ...view.settings,
            slots: { set: false, value: 1, auto: 1 },
            agents: { set: false, value: 5, auto: 5 },
        },
    };
}

// The same slot, held by an agent of another workspace: it is named all the same.
export function idleElsewhereReading(now: number): ResourcesView {
    const view = idleReading(now);
    const [holder] = view.slots.holders;
    return { ...view, slots: { ...view.slots, holders: [{ ...holder, workspaceid: OtherWorkspace }] } };
}

// Clara's slot was freed, by the developer or by itself: Basile's tests run on it, Sven's wait, and Clara's command goes on
// without a slot.
export function freedReading(now: number): ResourcesView {
    const view = idleReading(now);
    return {
        ...view,
        slots: {
            ...view.slots,
            holders: [
                {
                    id: "s10",
                    agent: "Basile",
                    workspaceid: ThisWorkspace,
                    ticket: 421,
                    kind: "gotest",
                    branch: "feature/421-rename-workspace",
                    since: now - Min,
                    cores: 3,
                    mem: gib(2.4),
                },
            ],
            queued: [{ id: "q2", agent: "Sven", ticket: 425, kind: "vitest", position: 1, since: now - 13 * Min }],
            outside: [
                {
                    agent: "Clara",
                    workspaceid: ThisWorkspace,
                    ticket: 418,
                    kind: "e2e",
                    branch: "feature/418-export-csv",
                    since: now - 48 * Min,
                    mem: gib(0.3),
                    freed: true,
                },
            ],
        },
    };
}

// Hilda works in the companion's workspace, Rémy in another one: his slot is counted, not named.
export const ResourcesStates = statesOf(
    agentState("hilda", "claude", "Claude Code", "Hilda", ThisWorkspace),
    agentState("remy", "codex", "Codex", "Rémy", OtherWorkspace)
);

// Hilda and Clara work in the companion's workspace: "Go to Clara" has her terminal (a tab of its own) to open.
export const IdleStates = statesOf(agentState("hilda", "claude", "Claude Code", "Hilda", ThisWorkspace), {
    ...agentState("clara", "claude", "Claude Code", "Clara", ThisWorkspace),
    tabid: "tab-clara",
});

// Clara works in another workspace, where "Go to Clara" leads.
export const IdleElsewhereStates = statesOf(agentState("hilda", "claude", "Claude Code", "Hilda", ThisWorkspace), {
    ...agentState("clara", "claude", "Claude Code", "Clara", OtherWorkspace),
    tabid: "tab-clara",
});
