// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What the Queue view of Brokk's Agents panel says (FR-MC-055, #2986): the tasks of the one list in their start order, each
// with its place, what it waits for, the priority it holds from, why it stands there and when it should start; what runs
// now; the room this computer gives. Pure over the words it is handed, so the rules are tested without a window.

import { jobCategory, jobLabel } from "../activity/job-words";
import { workspaceOfProject } from "../agent-queue/agent-queue-groups";
import {
    baseName,
    ordinalForm,
    QueueManagerSnapshot,
    QueueProposal,
    QueueRow,
    RunningRow,
    type PriorityEntry,
} from "../agent-queue/queue-model";
import { translate, translateCount } from "../i18n/i18n-core";
import { duration } from "../time-format";
import type { WorkspaceEntry } from "./brokk-agents-model";

type Vars = Record<string, string | number>;

export type QueueWords = {
    locale: string;
    t: (key: string, vars?: Vars) => string;
    tc: (key: string, count: number, vars?: Vars) => string;
    // A coding agent's name from its id ("claude" is "Claude Code").
    provider: (id: string) => string;
};

export function queueWords(locale: string, provider: (id: string) => string = (id) => id): QueueWords {
    return {
        locale,
        t: (key, vars) => translate(locale, key, vars),
        tc: (key, count, vars) => translateCount(locale, key, count, vars),
        provider,
    };
}

// The project a task belongs to, as the window names it: its workspace's name and colour, else its folder's name.
export type ProjectInfo = { dir: string; name: string; color: string };

export type ProjectNames = (dir: string) => ProjectInfo;

export function plainProjectNames(dir: string): ProjectInfo {
    return { dir, name: baseName(dir), color: "" };
}

// "Atelier 2.4.0", "Billing #93", "Site": what a priority is called wherever it is written.
export function entryName(entry: PriorityEntry, names: ProjectNames): string {
    const project = names(entry.dir).name;
    if (entry.kind === "milestone") {
        return `${project} ${entry.milestone ?? ""}`.trim();
    }
    if (entry.kind === "ticket") {
        return `${project} #${entry.ticket ?? 0}`.trim();
    }
    return project;
}

export type Glyph = "agent" | "ci" | "build" | "tests" | "command";

export function glyphOf(kind: string): Glyph {
    if (kind === "agent") {
        return "agent";
    }
    return jobCategory(kind);
}

export const AgentRoom = "agentroom";
export const SlotRoom = "slot";

function upperFirst(text: string): string {
    return text === "" ? text : text[0].toUpperCase() + text.slice(1);
}

// "Local CI", "Tests (Go)", "Build": the kind of a heavy run, as the windows word it everywhere.
export function jobText(w: QueueWords, kind: string): string {
    return upperFirst(jobLabel(w.t, { kind }));
}

export type EtaView = {
    text: string;
    // next: it starts at the next look; dep: it waits for another ticket; plain: an estimate; none: nobody can say.
    tone: "next" | "dep" | "plain" | "none";
};

const MinuteMs = 60_000;

export function etaOf(row: QueueRow, w: QueueWords): EtaView {
    if (row.wait === "after" && (row.waitingfor ?? 0) > 0) {
        return { text: w.t("queue.eta.after", { ticket: row.waitingfor }), tone: "dep" };
    }
    if (row.etams < 0) {
        return { text: "", tone: "none" };
    }
    if (row.etams === 0) {
        return { text: w.t("queue.eta.next"), tone: "next" };
    }
    return {
        text: w.t("queue.eta.in", { time: duration(Math.max(row.etams, MinuteMs), "coarse", w.locale) }),
        tone: "plain",
    };
}

export type TagView = {
    // The place of the priority in the list (1 is the first); 0 for a task no priority has been asked about.
    rank: number;
    label: string;
    tone: "ranked" | "rest" | "none";
};

// The priority a task holds its place from: "1 · Atelier 2.4.0", "3 · The rest". With no priority set, "No priority yet"
// while Brokk still has to ask, and "Arrival" once the order is the arrival order by choice.
export function tagOf(row: QueueRow, snap: QueueManagerSnapshot, names: ProjectNames, w: QueueWords): TagView {
    const entries = snap.priorities.entries;
    if (entries.length === 0) {
        return { rank: 0, label: w.t(snap.ask === "none" ? "queue.tag.arrival" : "queue.tag.none"), tone: "none" };
    }
    const entry = entries[row.class];
    if (row.by === "rest" || entry == null) {
        return { rank: entries.length + 1, label: w.t("queue.rest"), tone: "rest" };
    }
    return { rank: row.class + 1, label: entryName(entry, names), tone: "ranked" };
}

// The one sentence under a row when its place is not obvious: the reason, never a mechanism.
export function whyOf(row: QueueRow, snap: QueueManagerSnapshot, names: ProjectNames, w: QueueWords): string {
    if (row.developer) {
        return w.t("queue.why.developer");
    }
    if (row.wait === "after" && (row.waitingfor ?? 0) > 0) {
        return w.t("queue.why.after", { ticket: row.waitingfor });
    }
    if (row.wait === "finishing") {
        return w.t("queue.why.gate");
    }
    if (row.wait === "retry") {
        return w.t("queue.why.retry");
    }
    if (row.wait === "ticket") {
        return w.t("queue.why.ticket");
    }
    if (row.why === "finishing") {
        return w.t("queue.why.finishing");
    }
    if (row.why === "pin" || row.pinned) {
        return w.t("queue.why.pin");
    }
    if (row.why === "share") {
        // The task's own priority when it holds a share, else the one that does: the turn is the others' because its share is spent.
        const own = snap.priorities.entries[row.class];
        const holder = (own?.share ?? 0) > 0 ? own : snap.priorities.entries.find((e) => (e.share ?? 0) > 0);
        if (holder != null) {
            return w.t("queue.why.share", { name: entryName(holder, names), share: holder.share });
        }
    }
    return "";
}

export type ViewRow = {
    id: string;
    position: number;
    resource: string;
    // The seat is round for an agent that will sit down, square for a place of heavy work.
    seat: "agent" | "slot";
    glyph: Glyph;
    ticket: number;
    ticketUrl: string;
    // The ticket's title, from the launch or from another row of the same ticket.
    title: string;
    // The heavy run's kind ("Local CI"); "" for an agent launch.
    job: string;
    project: ProjectInfo;
    // "Agent · Codex" for a launch, the owner of a heavy run ("Hugo's run").
    who: string;
    eta: EtaView;
    tag: TagView;
    why: string;
    // Only a task that waits and is not being started can be dragged.
    draggable: boolean;
    row: QueueRow;
};

// A ticket's title by "<project folder>#<ticket>", from any task of the queue that carries it.
export function titlesByTicket(snap: QueueManagerSnapshot): Map<string, string> {
    const rtn = new Map<string, string>();
    for (const row of [...snap.waiting, ...snap.yours]) {
        if ((row.title ?? "") !== "" && (row.ticket ?? 0) > 0) {
            rtn.set(`${row.dir}#${row.ticket}`, row.title);
        }
    }
    return rtn;
}

function whoOf(row: QueueRow, w: QueueWords): string {
    if (row.kind === "agent") {
        return w.t("queue.who.agent", { provider: w.provider(row.provider ?? "") });
    }
    if (row.developer) {
        return w.t("queue.who.yours");
    }
    return (row.agent ?? "") === "" ? "" : w.t("queue.who.run", { agent: row.agent });
}

export function viewRow(
    row: QueueRow,
    snap: QueueManagerSnapshot,
    names: ProjectNames,
    w: QueueWords,
    titles: Map<string, string> = titlesByTicket(snap)
): ViewRow {
    const ticket = row.ticket ?? 0;
    return {
        id: row.id,
        position: row.position ?? 0,
        resource: row.resource,
        seat: row.resource === AgentRoom ? "agent" : "slot",
        glyph: glyphOf(row.kind),
        ticket,
        ticketUrl: row.ticketurl ?? "",
        title: (row.title ?? "") || titles.get(`${row.dir}#${ticket}`) || "",
        job: row.kind === "agent" ? "" : jobText(w, row.kind),
        project: names(row.dir ?? ""),
        who: whoOf(row, w),
        eta: etaOf(row, w),
        tag: tagOf(row, snap, names, w),
        why: whyOf(row, snap, names, w),
        draggable: row.locked !== true && row.state !== "starting" && row.developer !== true,
        row,
    };
}

export function viewRows(
    rows: readonly QueueRow[],
    snap: QueueManagerSnapshot,
    names: ProjectNames,
    w: QueueWords
): ViewRow[] {
    const titles = titlesByTicket(snap);
    return rows.map((row) => viewRow(row, snap, names, w, titles));
}

// What the Queue chip and the panel's count say: every task that waits, the ones that wait for the developer apart.
export function waitingCount(snap: QueueManagerSnapshot): number {
    return snap.waiting.length;
}

// The room this computer gives, in one line: "2 of 2 heavy-work slots taken · no room for an agent: this computer is loaded".
export function roomLine(snap: QueueManagerSnapshot, w: QueueWords): string {
    const { slots, agents } = snap.room;
    const places = w.t("queue.room.slots", { count: slots.inuse, max: slots.max });
    if (agents.available > 0) {
        return `${places} · ${w.tc("queue.room.agents", agents.available)}`;
    }
    const reason = ["loaded", "memory", "agentlimit"].includes(agents.reason ?? "") ? agents.reason : "agentlimit";
    return `${places} · ${w.t(`queue.room.no.${reason}`)}`;
}

export type RunningView = {
    id: string;
    glyph: Glyph;
    // "Tests (vitest)", "Starting".
    title: string;
    ticket: number;
    project: ProjectInfo;
    // "Inès · #407 · slot 1 of 2".
    detail: string;
    // How long it has run: "3 min", "" before it has a start.
    age: string;
    over: boolean;
};

export function runningViews(
    snap: QueueManagerSnapshot,
    names: ProjectNames,
    w: QueueWords,
    now: number
): RunningView[] {
    let slot = 0;
    return snap.running.map((run: RunningRow) => {
        const heavy = run.kind !== "agent";
        const small = run.small === true;
        slot += heavy && !small ? 1 : 0;
        const place = small
            ? w.t("queue.run.small")
            : w.t("queue.run.slot", { n: slot, max: Math.max(snap.room.slots.max, slot) });
        const parts = [
            (run.agent ?? "") === "" ? "" : run.agent,
            (run.ticket ?? 0) > 0 ? `#${run.ticket}` : "",
            heavy ? place : "",
        ].filter((p) => p !== "");
        return {
            id: run.id,
            glyph: glyphOf(run.kind),
            title: heavy ? jobText(w, run.kind) : w.t("queue.run.starting"),
            ticket: run.ticket ?? 0,
            project: names(run.dir ?? ""),
            detail: parts.join(" · "),
            age: (run.since ?? 0) > 0 && now >= run.since ? duration(now - run.since, "coarse", w.locale) : "",
            over: run.over === true,
        };
    });
}

// A main agent at work, as the Running now band lists it (the same agents as the Agents view, working only).
export type RunningAgent = {
    key: string;
    sessionId: string;
    name: string;
    tool: string;
    stateText: string;
    ticket: number;
    title: string;
    subs: number;
    color: string;
    mark: WorkspaceEntry["mains"][number]["mark"];
    canShow: boolean;
};

export function runningAgents(entries: readonly WorkspaceEntry[]): RunningAgent[] {
    const rtn: RunningAgent[] = [];
    for (const entry of entries) {
        for (const main of entry.mains) {
            if (main.bucket !== "working") {
                continue;
            }
            rtn.push({
                key: main.key,
                sessionId: main.row.id,
                name: main.row.name,
                tool: main.row.agentName ?? "",
                stateText: main.stateText,
                ticket: main.ticket,
                title: main.title,
                subs: main.subs.length,
                color: entry.color,
                mark: main.mark,
                canShow: main.row.canShow,
            });
        }
    }
    return rtn;
}

// How many rows the view lists before it says "and N more": the long queue stays light.
export const ShownRows = 12;

export type Shown<T> = { shown: T[]; more: number };

export function limitRows<T>(rows: readonly T[], all: boolean, limit: number = ShownRows): Shown<T> {
    if (all || rows.length <= limit) {
        return { shown: [...rows], more: 0 };
    }
    return { shown: rows.slice(0, limit), more: rows.length - limit };
}

// The queue as a proposed list of priorities would give it, before the developer confirms: the same tasks in the order and
// under the priorities the proposal ranks them, and how many places each would move (positive: up).
export function proposedSnapshot(snap: QueueManagerSnapshot, proposal: QueueProposal): QueueManagerSnapshot {
    const ranks = [...(proposal.order ?? [])].sort((a, b) => a.merged - b.merged);
    if (ranks.length === 0) {
        return { ...snap, priorities: proposal.priorities };
    }
    const byId = new Map(snap.waiting.map((row) => [row.id, row] as const));
    const waiting: QueueRow[] = [];
    for (const rank of ranks) {
        const row = byId.get(rank.task.id);
        if (row == null) {
            continue;
        }
        waiting.push({
            ...row,
            class: rank.class,
            by: rank.by,
            classlabel: rank.classlabel ?? row.classlabel,
            why: (rank.why ?? row.why) as QueueRow["why"],
            position: waiting.length + 1,
        });
    }
    return { ...snap, priorities: proposal.priorities, waiting: waiting.length === 0 ? snap.waiting : waiting };
}

export function placesMoved(proposal: QueueProposal): Map<string, number> {
    return new Map((proposal.moves ?? []).map((move) => [move.id, move.from - move.to] as const));
}

// The project of a folder as the window's workspaces name it: the workspace that carries it, else the folder's own name.
export function workspaceNames(workspaces: Map<string, Workspace>): ProjectNames {
    return (dir) => {
        const id = workspaceOfProject(workspaces, dir);
        const workspace = id === "" ? null : workspaces.get(id);
        return { dir, name: (workspace?.name ?? "").trim() || baseName(dir), color: workspace?.color ?? "" };
    };
}

// The place of a row in words: "3rd" in English, "3e" in French (the companion's ordinal suffixes).
export function placeWords(n: number, w: QueueWords): string {
    return `${n}${w.t(`companion.resources.ordinal.${ordinalForm(w.locale, n)}`)}`;
}
