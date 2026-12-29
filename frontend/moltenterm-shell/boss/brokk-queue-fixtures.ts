// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Synthetic queues for the tests and the preview of the Queue view (FR-MC-055, #2986): invented projects, tickets and people,
// shaped as wavesrv's snapshot (pkg/molten/scheduler/snapshot.go) gives them.

import {
    EmptyManager,
    QueueManagerSnapshot,
    QueueProposal,
    QueueRow,
    RunningRow,
    type PriorityEntry,
} from "../agent-queue/queue-model";
import { PresetColours } from "../workspace-colour";
import { plainProjectNames, queueWords, type ProjectNames, type QueueWords } from "./brokk-queue-model";

export const Atelier = "/p/atelier";
export const Billing = "/p/billing";
export const Site = "/p/site";
export const Notes = "/p/notes";

export function row(id: string, over: Partial<QueueRow> = {}): QueueRow {
    return {
        id,
        source: "agentqueue",
        resource: "agentroom",
        kind: "agent",
        dir: Atelier,
        class: 0,
        by: "project",
        etams: -1,
        provider: "claude",
        ...over,
    };
}

export function slotRow(id: string, kind: string, over: Partial<QueueRow> = {}): QueueRow {
    return row(id, { source: "slot", resource: "slot", kind, provider: undefined, agent: "Hugo", ...over });
}

export function running(id: string, over: Partial<RunningRow> = {}): RunningRow {
    return { id, kind: "vitest", dir: Atelier, ticket: 407, agent: "Inès", since: 1_000, ...over };
}

export function snapshot(over: Partial<QueueManagerSnapshot> = {}): QueueManagerSnapshot {
    return {
        ...EmptyManager,
        at: 10,
        room: {
            slots: { max: 2, ceiling: 2, inuse: 2, open: true },
            agents: { working: 3, max: 3, available: 0, reason: "loaded" },
        },
        ...over,
    };
}

export function withEntries(entries: PriorityEntry[], over: Partial<QueueManagerSnapshot> = {}): QueueManagerSnapshot {
    return snapshot({ priorities: { version: 1, entries, updatedat: 5 }, ...over });
}

export const Projects: ProjectNames = (dir) => {
    const names: Record<string, { name: string; color: string }> = {
        [Atelier]: { name: "Atelier", color: PresetColours[0].value },
        [Billing]: { name: "Billing", color: PresetColours[1].value },
        [Site]: { name: "Site", color: PresetColours[2].value },
        [Notes]: { name: "Notes", color: PresetColours[3].value },
    };
    return names[dir] == null ? plainProjectNames(dir) : { dir, ...names[dir] };
};

export function words(locale = "en"): QueueWords {
    return queueWords(locale, (id) => (id === "claude" ? "Claude Code" : id === "codex" ? "Codex" : id));
}

// The queue of the validated mockup, a little shorter: three priorities and rows of the four projects.
export function mockupQueue(): QueueManagerSnapshot {
    const entries: PriorityEntry[] = [
        { kind: "milestone", dir: Atelier, milestone: "2.4.0", share: 60 },
        { kind: "ticket", dir: Billing, ticket: 93 },
    ];
    return withEntries(entries, {
        running: [running("run1", { kind: "vitest" }), running("run2", { kind: "moltenci", ticket: 90, dir: Billing })],
        waiting: [
            slotRow("w1", "moltenci", {
                ticket: 412,
                ticketurl: "https://example.test/atelier/issues/412",
                title: "Release line in the Project panel",
                class: 0,
                by: "milestone",
                milestone: "2.4.0",
                position: 1,
                etams: 0,
                why: "finishing",
            }),
            row("w2", {
                ticket: 418,
                ticketurl: "https://example.test/atelier/issues/418",
                title: "Export the usage as CSV",
                class: 0,
                by: "milestone",
                milestone: "2.4.0",
                position: 2,
                etams: 360_000,
            }),
            row("w3", {
                dir: Billing,
                provider: "codex",
                ticket: 93,
                ticketurl: "https://example.test/billing/issues/93",
                title: "Monthly statement e-mail",
                class: 1,
                by: "ticket",
                position: 3,
                etams: 840_000,
                why: "share",
            }),
            slotRow("w4", "gotest", {
                dir: Billing,
                ticket: 88,
                ticketurl: "https://example.test/billing/issues/88",
                class: 2,
                by: "rest",
                position: 4,
                etams: 420_000,
            }),
            row("w5", {
                dir: Site,
                provider: "codex",
                ticket: 57,
                ticketurl: "https://example.test/site/issues/57",
                title: "Pricing page",
                class: 2,
                by: "rest",
                position: 5,
                etams: 2_400_000,
            }),
        ],
        yours: [
            row("h1", {
                dir: Billing,
                provider: "codex",
                ticket: 95,
                title: "Credit notes in the export",
                class: 2,
                by: "rest",
                state: "failed",
                errorcode: "noagent",
            }),
        ],
        ask: "none",
    });
}

export function proposalOf(snap: QueueManagerSnapshot, entries: PriorityEntry[]): QueueProposal {
    return {
        priorities: { ...snap.priorities, entries },
        order: snap.waiting.map((r, i) => ({
            task: { id: r.id },
            merged: snap.waiting.length - i,
            class: r.class,
            by: r.by,
        })),
        moves: snap.waiting.map((r, i) => ({
            id: r.id,
            kind: r.kind,
            dir: r.dir ?? "",
            from: i + 1,
            to: snap.waiting.length - i,
            fromclass: r.class,
            toclass: r.class,
            classlabel: "",
        })),
    };
}
