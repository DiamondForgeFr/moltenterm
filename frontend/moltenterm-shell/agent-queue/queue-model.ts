// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The queue manager as the windows read it (FR-MC-055, #2986): the one order in which MoltenTerm starts what waits for this
// computer's room (the agent launches of FR-MC-054 and the heavy runs that wait for a slot), ranked by the developer's
// priorities. The ranking is wavesrv's (pkg/molten/scheduler): this file types its Snapshot and answers the questions a
// surface asks of it, so the rules are tested without a window.

export const QueueRoute = "molten:queue";
export const QueueEvent = "molten:queue";
export const QueueListCommand = "moltenqueuelist";
export const QueueExplainCommand = "moltenqueueexplain";
export const QueueProposeCommand = "moltenqueuepropose";
export const QueueDraftCommand = "moltenqueuedraft";
export const QueueSetCommand = "moltenqueuesetpriorities";
export const QueuePinCommand = "moltenqueuepin";
export const QueueDismissCommand = "moltenqueuedismiss";

export const PriorityKinds = ["project", "milestone", "ticket"] as const;

export type PriorityKind = (typeof PriorityKinds)[number];

// A priority names a project, a milestone of a project or a ticket of it; a share is the part of the starts it takes.
export type PriorityEntry = {
    kind: PriorityKind;
    dir: string;
    milestone?: string;
    ticket?: number;
    share?: number;
};

export type Priorities = {
    version: number;
    entries: PriorityEntry[];
    asked?: Record<string, string>;
    updatedat: number;
};

export const MaxEntries = 20;
export const MaxSharePercent = 90;

export type Room = {
    slots: { max: number; ceiling: number; inuse: number; open: boolean; reason?: string };
    agents: { working: number; max: number; available: number; reason?: string };
};

// What put a task where it is, as pkg/molten/scheduler words it.
export type RowWhy = "developer" | "share" | "pin" | "finishing" | "turn" | "order" | "";

// What a task waits for besides its turn (agentqueue's codes, plus the scheduler's gate).
export type RowWait = "loaded" | "memory" | "agentlimit" | "after" | "ticket" | "retry" | "finishing" | "";

export type QueueRow = {
    id: string;
    source: string;
    // "agentroom" waits for room for an agent, "slot" for a place of heavy work.
    resource: "agentroom" | "slot" | string;
    // agent for a launch, else the heavy run's kind (moltenci, build, vitest, gotest, affected, e2e...).
    kind: string;
    dir?: string;
    ticket?: number;
    title?: string;
    ticketurl?: string;
    milestone?: string;
    provider?: string;
    agent?: string;
    branch?: string;
    position?: number;
    resourceposition?: number;
    // The index of the priority that names the task, entries.length for the rest.
    class: number;
    by: "ticket" | "milestone" | "project" | "rest" | string;
    classlabel?: string;
    why?: RowWhy;
    developer?: boolean;
    finishing?: boolean;
    pinned?: boolean;
    wait?: RowWait;
    waitingfor?: number;
    // Milliseconds from the look to the expected start; -1 when nobody can say.
    etams: number;
    since?: number;
    state?: string;
    error?: string;
    errorcode?: string;
    tries?: number;
    locked?: boolean;
};

export type RunningRow = {
    id: string;
    kind: string;
    state?: string;
    dir?: string;
    ticket?: number;
    agent?: string;
    branch?: string;
    since?: number;
    over?: boolean;
    developer?: boolean;
    finishing?: boolean;
    // A test run on one or two files, which takes no heavy-work slot (#3178).
    small?: boolean;
};

export type QueueManagerSnapshot = {
    at: number;
    priorities: Priorities;
    room: Room;
    running: RunningRow[];
    waiting: QueueRow[];
    yours: QueueRow[];
    // What Brokk still has to ask: none | priorities | project:<folder>.
    ask: string;
    longwait: string[];
    // The proposal an agent put before the developer and he has not answered: it is applied by his Confirm, in the window.
    proposed?: ShownProposal;
};

export const EmptyPriorities: Priorities = { version: 1, entries: [], updatedat: 0 };

export const EmptyManager: QueueManagerSnapshot = {
    at: 0,
    priorities: EmptyPriorities,
    room: {
        slots: { max: 0, ceiling: 0, inuse: 0, open: true },
        agents: { working: 0, max: 0, available: 0 },
    },
    running: [],
    waiting: [],
    yours: [],
    ask: "none",
    longwait: [],
};

// A task that would move when a list of priorities is applied: where it stands and where it would stand.
export type QueueMove = {
    id: string;
    kind: string;
    dir: string;
    ticket?: number;
    from: number;
    to: number;
    fromclass: number;
    toclass: number;
    classlabel: string;
};

// A task as a proposed list of priorities would rank it: its place in the one list and the priority that would name it.
export type ProposedRank = {
    task: { id: string };
    merged: number;
    class: number;
    by: string;
    classlabel?: string;
    why?: string;
};

export type QueueProposal = {
    priorities: Priorities;
    order?: ProposedRank[];
    moves: QueueMove[];
};

// A proposal before the developer: base is the priorities' stamp it was worked out against, sent back with his Confirm so
// that a list changed meanwhile is refused rather than overwritten. by is the first name of the agent that proposed it,
// absent when none can be told: the card then says "an agent".
export type ShownProposal = QueueProposal & { at: number; base: number; by?: string };

export type SetStatus = "saved" | "conflict" | "invalid" | "unreadable";

// A refusal says why as a code with its arguments (pkg/molten/scheduler Refused*); the window words it (queue-answer.ts).
export type SetAnswer = {
    status: SetStatus;
    code?: string;
    args?: Record<string, string>;
    priorities: Priorities;
};

export type PinAnswer = { pinned: number };

export const AskNone = "none";
export const AskPriorities = "priorities";
export const AskProjectPrefix = "project:";
// What the priorities remember of a project the developer answered "With the rest" for (pkg/molten/scheduler AskedRest).
export const AskedRest = "rest";

// The newest look wins: events and answers can arrive out of order, and a look that is not newer than the one held is
// the one held (the same object, so a selector does not run again).
export function applyManager(current: QueueManagerSnapshot, next: QueueManagerSnapshot): QueueManagerSnapshot {
    if (next == null || next.priorities == null || next.room == null) {
        return current;
    }
    if (current.at > 0 && next.at < current.at) {
        return current;
    }
    return {
        ...next,
        running: next.running ?? [],
        waiting: next.waiting ?? [],
        yours: next.yours ?? [],
        longwait: next.longwait ?? [],
        proposed: next.proposed ?? null,
        priorities: { ...next.priorities, entries: next.priorities.entries ?? [] },
    };
}

// What Brokk asks, read from the queue's snapshot: the project's folder and a task of it for the second kind, how many
// projects and tasks wait for the first. null when he has nothing to ask.
export type QueueQuestion = {
    ask: string;
    // The folder of the project that entered the queue, "" for the question about the priorities.
    dir: string;
    ticket: number;
    projects: number;
    tasks: number;
};

// Two looks at the same question: a count that moves while it stands does not make it a new one.
export function sameQuestion(a: QueueQuestion, b: QueueQuestion): boolean {
    return a?.ask === b?.ask && a?.ticket === b?.ticket;
}

export function questionOf(snap: QueueManagerSnapshot): QueueQuestion {
    if (snap.ask === AskPriorities) {
        const dirs = new Set(snap.waiting.map((row) => row.dir ?? "").filter((dir) => dir !== ""));
        return { ask: snap.ask, dir: "", ticket: 0, projects: dirs.size, tasks: snap.waiting.length };
    }
    const dir = askedProject(snap);
    if (dir === "") {
        return null;
    }
    const task =
        snap.waiting.find((row) => row.dir === dir && (row.ticket ?? 0) > 0) ??
        snap.waiting.find((row) => row.dir === dir);
    return {
        ask: snap.ask,
        dir,
        ticket: task?.ticket ?? 0,
        projects: 1,
        tasks: snap.waiting.filter((row) => row.dir === dir).length,
    };
}

// The ordinal form of a number in a language, as the keys of companion.resources.ordinal are named: "3rd" is few in English.
export function ordinalForm(locale: string, n: number): "one" | "two" | "few" | "other" {
    let form: string;
    try {
        form = new Intl.PluralRules(locale, { type: "ordinal" }).select(n);
    } catch {
        form = new Intl.PluralRules("en", { type: "ordinal" }).select(n);
    }
    return form === "one" || form === "two" || form === "few" ? form : "other";
}

export function hasPriorities(snap: QueueManagerSnapshot): boolean {
    return snap.priorities.entries.length > 0;
}

export function askedProject(snap: QueueManagerSnapshot): string {
    return snap.ask.startsWith(AskProjectPrefix) ? snap.ask.slice(AskProjectPrefix.length) : "";
}

export function baseName(dir: string): string {
    const parts = (dir ?? "").split(/[\\/]/).filter((p) => p !== "");
    return parts[parts.length - 1] ?? "";
}

export function sameEntry(a: PriorityEntry, b: PriorityEntry): boolean {
    return (
        a.kind === b.kind &&
        a.dir === b.dir &&
        (a.milestone ?? "") === (b.milestone ?? "") &&
        (a.ticket ?? 0) === (b.ticket ?? 0)
    );
}

export function samePriorities(a: Priorities, b: Priorities): boolean {
    if (a.entries.length !== b.entries.length) {
        return false;
    }
    return a.entries.every((e, i) => sameEntry(e, b.entries[i]) && (e.share ?? 0) === (b.entries[i].share ?? 0));
}

// The entries as the developer last confirmed them: what is sent to be written, without the engine's own bookkeeping.
export function entriesOf(prio: Priorities): PriorityEntry[] {
    return prio.entries.map((e) => ({ ...e }));
}

// The ids of the waiting tasks that the priority at index names, in the order the list gives them.
export function idsOfClass(rows: readonly QueueRow[], index: number): string[] {
    return rows.filter((r) => r.class === index).map((r) => r.id);
}
