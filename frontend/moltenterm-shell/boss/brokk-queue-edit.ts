// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The priority editor of the Queue view (FR-MC-055, #2986, AC1 and AC3), apart from the window: a short ranked list of
// projects, milestones and tickets, each with a part of the starts if the developer wants one, the rest always last. The
// engine checks the list again when it is written (shares from 0 to 90 %, 90 % at most in all, 20 entries); the editor says
// what is wrong before Apply so the developer never waits for a refusal.

import {
    AskedRest,
    MaxEntries,
    MaxSharePercent,
    PriorityEntry,
    QueueManagerSnapshot,
    QueueRow,
    sameEntry,
    samePriorities,
    type Priorities,
} from "../agent-queue/queue-model";
import { entryName, ProjectInfo, ProjectNames } from "./brokk-queue-model";

export type ShareProblem = "" | "range" | "total";

export function sharesTotal(entries: readonly PriorityEntry[]): number {
    return entries.reduce((total, e) => total + (e.share ?? 0), 0);
}

export function shareProblem(entries: readonly PriorityEntry[]): ShareProblem {
    if (entries.some((e) => (e.share ?? 0) < 0 || (e.share ?? 0) > MaxSharePercent)) {
        return "range";
    }
    return sharesTotal(entries) > MaxSharePercent ? "total" : "";
}

export function addEntry(entries: readonly PriorityEntry[], entry: PriorityEntry): PriorityEntry[] {
    if (entries.length >= MaxEntries || entries.some((e) => sameEntry(e, entry))) {
        return [...entries];
    }
    return [...entries, entry];
}

export function removeEntry(entries: readonly PriorityEntry[], index: number): PriorityEntry[] {
    return entries.filter((_, i) => i !== index);
}

// The entry at from goes to to (an index of the list as it is after the move); out of range, nothing moves.
export function moveEntry(entries: readonly PriorityEntry[], from: number, to: number): PriorityEntry[] {
    if (from < 0 || from >= entries.length || to < 0 || to >= entries.length || from === to) {
        return [...entries];
    }
    const rest = entries.filter((_, i) => i !== from);
    return [...rest.slice(0, to), entries[from], ...rest.slice(to)];
}

// A share typed by the developer: whole percent, "" for none. What is not a whole number is kept out of the list.
export function setShare(entries: readonly PriorityEntry[], index: number, typed: string): PriorityEntry[] {
    const digits = typed.replace(/[^0-9]/g, "").slice(0, 3);
    return entries.map((e, i) => {
        if (i !== index) {
            return e;
        }
        const { share: _gone, ...bare } = e;
        return digits === "" || Number(digits) === 0 ? bare : { ...bare, share: Number(digits) };
    });
}

// Whether Apply does anything: the list holds a change and every share is right.
export function canApply(entries: readonly PriorityEntry[], saved: Priorities): boolean {
    return shareProblem(entries) === "" && !samePriorities({ ...saved, entries: [...entries] }, saved);
}

// Brokk's question about a project that joined the queue, answered "With the rest": the list stays as it is and the engine
// remembers the answer, so that he does not ask again for this project.
export function answeredWithRest(prio: Priorities, dir: string): Priorities {
    return { ...prio, asked: { ...(prio.asked ?? {}), [dir]: AskedRest } };
}

// "Before {the last priority}": the project takes the rank of the last priority, which goes down one; the rest stays last.
export function placedBeforeLast(prio: Priorities, dir: string): Priorities {
    const added = addEntry(prio.entries, { kind: "project", dir });
    if (added.length === prio.entries.length || added.length < 2) {
        return { ...prio, entries: added };
    }
    return { ...prio, entries: moveEntry(added, added.length - 1, added.length - 2) };
}

// How many of the tasks that wait a priority names, for "Billing · 3 waiting".
export function waitingFor(entry: PriorityEntry, rows: readonly QueueRow[]): number {
    return rows.filter((r) => {
        if (r.dir !== entry.dir) {
            return false;
        }
        if (entry.kind === "milestone") {
            return r.milestone === entry.milestone;
        }
        return entry.kind === "project" || r.ticket === entry.ticket;
    }).length;
}

export type Candidate = {
    entry: PriorityEntry;
    name: string;
    project: ProjectInfo;
    // The tasks that wait under it now: the ones that matter come first.
    waiting: number;
    // A ticket's title, a milestone's due date.
    detail: string;
};

function keyOf(e: PriorityEntry): string {
    return `${e.kind}|${e.dir}|${e.milestone ?? ""}|${e.ticket ?? 0}`;
}

// What the add field can offer: the projects, milestones and tickets of this computer, those with work waiting first.
export function candidatesOf(
    snap: QueueManagerSnapshot,
    knownProjects: readonly string[],
    taken: readonly PriorityEntry[],
    names: ProjectNames
): Candidate[] {
    const found = new Map<string, Candidate>();
    const offer = (entry: PriorityEntry, detail: string, waiting: boolean) => {
        const key = keyOf(entry);
        const have = found.get(key);
        if (have != null) {
            have.waiting += waiting ? 1 : 0;
            return;
        }
        found.set(key, {
            entry,
            name: entryName(entry, names),
            project: names(entry.dir),
            waiting: waiting ? 1 : 0,
            detail,
        });
    };
    for (const dir of knownProjects) {
        offer({ kind: "project", dir }, "", false);
    }
    for (const row of [...snap.waiting, ...snap.yours]) {
        if ((row.dir ?? "") === "") {
            continue;
        }
        offer({ kind: "project", dir: row.dir }, "", true);
        if ((row.milestone ?? "") !== "") {
            offer({ kind: "milestone", dir: row.dir, milestone: row.milestone }, "", true);
        }
        if ((row.ticket ?? 0) > 0) {
            offer({ kind: "ticket", dir: row.dir, ticket: row.ticket }, row.title ?? "", true);
        }
    }
    const open = [...found.values()].filter((c) => !taken.some((e) => sameEntry(e, c.entry)));
    return open.sort((a, b) => b.waiting - a.waiting || a.name.localeCompare(b.name));
}

// The candidates a query finds: every word of the query is inside the name or the detail, in any order.
export function search(candidates: readonly Candidate[], query: string, limit: number): Candidate[] {
    const words = query
        .toLowerCase()
        .split(/\s+/)
        .filter((w) => w !== "");
    if (words.length === 0) {
        return candidates.slice(0, limit);
    }
    return candidates
        .filter((c) => {
            const hay = `${c.name} ${c.detail} ${c.entry.kind}`.toLowerCase();
            return words.every((w) => hay.includes(w));
        })
        .slice(0, limit);
}
