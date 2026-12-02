// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Invented readings of a 10-core, 64 GB computer for the tests of the Resources block and its preview (#2769): the numbers
// of the validated mockup (the processor 8.3 of 10 busy, 35.1 GB of 64 in use, load 0.9 per core), with Hilda at work on
// #2758, Sven waiting, Ingrid running a build outside the queue, and Rémy, an agent of another workspace, holding the second
// slot. Synthetic data only.

import type { ResourcesView } from "../agent-state-model";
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
const budget = { perslot: 3, permem: gib(1.5) };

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

// The system tells too little: the safe default budget applies.
export function unknownReading(now: number): ResourcesView {
    return {
        at: now,
        machine: { known: false, cores: 4, pressure: "unknown", loaded: false },
        reserve: { cores: 2, mem: 0 },
        slots: { max: 1, ceiling: 1, inuse: 0, threads: 2, open: true, holders: [], queued: [], outside: [] },
        agents: { ...budget, working: 1, max: 3, available: 2, measured: 0 },
    };
}

// Hilda works in the companion's workspace, Rémy in another one: his slot is counted, not named.
export const ResourcesStates = statesOf(
    agentState("hilda", "claude", "Claude Code", "Hilda", ThisWorkspace),
    agentState("remy", "codex", "Codex", "Rémy", OtherWorkspace)
);
