// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What Brokk's Agents panel lists and how it orders, folds, searches and filters it (FR-BOSS-009, AC121 to AC128, #2091).
// Every agent is a main agent, one row of two lines, under the workspace that holds it; the sub-agents of a main agent
// are folded under it. A sub-agent is read from the agent state that already exists, never from a call of its own: the
// sessions an agent handed work to (FR-SHELL-058, #933) and the sub-agents the agent's own turn runs now (the agent's
// state carries them, FR-SHELL-018, FR-SHELL-084). Pure, so the rules are tested without a window.

import { jobLine, jobsView, subagentTaskTitle, subagentTicket, waitingWords } from "../activity/job-words";
import { NoWorkspaceGroupId, type LaunchGroup } from "../agent-queue/agent-queue-groups";
import type { QueueLaunch } from "../agent-queue/agent-queue-model";
import { agentStateMark, agentStateMessage, type AgentStateInfo, type SubagentWork } from "../agent-state-model";
import { t, tCount } from "../i18n/i18n";
import type { StateMarkKind } from "../state-mark";
import type { CardGroup, CardRow } from "./boss-card-model";
import { agentKey, subKey, wsKey, type TreeItem } from "./brokk-agents-keys";
import { matches } from "./brokk-agents-search";

// What the state filter and the counts tell apart: an agent is working, waits for the developer, failed, or is idle
// (which covers an agent that finished).
export type Bucket = "waiting" | "failed" | "working" | "idle";

// The filter chips' order.
export const Buckets: readonly Bucket[] = ["working", "waiting", "failed", "idle"];

// The order inside a workspace (AC123): waiting for the developer, then failed, then working, then idle or finished.
const Rank: Record<Bucket, number> = { waiting: 0, failed: 1, working: 2, idle: 3 };

export const BucketMarks: Record<Bucket, StateMarkKind> = {
    waiting: "waiting",
    failed: "blocked",
    working: "running",
    idle: "draft",
};

export function bucketOf(state: string): Bucket {
    switch (state) {
        case "waiting":
            return "waiting";
        case "error":
            return "failed";
        case "working":
            return "working";
        default:
            return "idle";
    }
}

// An agent that finished reads "Done", not "Idle": the filter puts both under Idle.
export function stateTextOf(state: string): string {
    return t(state === "done" ? "boss.agents.state.done" : `boss.agents.state.${bucketOf(state)}`);
}

export type SubLine = {
    key: string;
    kind: "session" | "task";
    // The first name of a session the agent handed work to; a sub-agent of the agent's own turn has none.
    who: string;
    ticket: number;
    title: string;
    bucket: Bucket;
    mark: StateMarkKind;
    stateText: string;
    // The session its click leads to: its own for a session, the main agent's for a sub-agent of its turn, which has no
    // view of its own.
    goId: string;
    canShow: boolean;
    tip: string;
};

export type SubAlert = { bucket: "failed" | "waiting"; text: string };

export type MainAgent = {
    key: string;
    row: CardRow;
    bucket: Bucket;
    mark: StateMarkKind;
    stateText: string;
    subs: SubLine[];
    // A sub-agent that failed or waits for the developer shows on its main agent's line, in place of the count.
    subAlert: SubAlert;
    // What failed, in one translated line, for a failed agent.
    why: string;
    // The ticket and the title the second line says: the pull request's title, else the project.
    ticket: number;
    title: string;
    tip: string;
};

export type WorkspaceEntry = {
    id: string;
    title: string;
    color: string;
    current: boolean;
    // The sessions no pane shows, and the launches of a project no workspace carries: not a workspace.
    unplaced: boolean;
    mains: MainAgent[];
    waiting: QueueLaunch[];
    // Something works, waits for the developer or failed here, or a launch is in line (AC122).
    active: boolean;
    // The main agents by state, and every agent of the workspace (sub-agents too).
    counts: Record<Bucket, number>;
    lineCounts: Record<Bucket, number>;
};

function emptyCounts(): Record<Bucket, number> {
    return { waiting: 0, failed: 0, working: 0, idle: 0 };
}

function taskTip(work: SubagentWork): string {
    const view = jobsView(t, work.jobs ?? []);
    if (view == null) {
        return "";
    }
    return `${waitingWords(t, view.category)} ${jobLine(t, view)}`;
}

// The sub-agents the agent's own turn runs now, as its state says them (AC125): each works, since the state lists no other.
function taskLines(main: CardRow, info: AgentStateInfo): SubLine[] {
    const work = info?.work ?? [];
    const lines: SubLine[] = work.map((w) => {
        const description = (w.description ?? "").trim();
        const title = subagentTaskTitle(description);
        const ticket = subagentTicket(description);
        return {
            key: `t:${main.id}:${w.id}`,
            kind: "task",
            who: "",
            ticket,
            title: title || (ticket > 0 ? "" : t("boss.agents.subUnnamed")),
            bucket: "working",
            mark: agentStateMark("working"),
            stateText: stateTextOf("working"),
            goId: main.id,
            canShow: main.canShow,
            tip: taskTip(w),
        };
    });
    // The state counts sub-agents its list does not name (a list bounded, an agent whose files are not read).
    const unnamed = Math.max(0, (info?.subagents ?? 0) - work.length);
    for (let i = 0; i < unnamed; i++) {
        lines.push({
            key: `t:${main.id}:?${i}`,
            kind: "task",
            who: "",
            ticket: 0,
            title: t("boss.agents.subUnnamed"),
            bucket: "working",
            mark: agentStateMark("working"),
            stateText: stateTextOf("working"),
            goId: main.id,
            canShow: main.canShow,
            tip: "",
        });
    }
    return lines;
}

function sessionLine(row: CardRow): SubLine {
    return {
        key: `s:${row.id}`,
        kind: "session",
        who: row.name,
        ticket: row.ticket,
        title: row.title || row.project,
        bucket: bucketOf(row.state),
        mark: agentStateMark(row.state),
        stateText: stateTextOf(row.state),
        goId: row.id,
        canShow: row.canShow,
        tip: rowTip(row),
    };
}

// The model, the branch and how long it has run, which the two-line row leaves out (AC124).
export function rowTip(row: CardRow): string {
    return [row.agentName, row.model, row.branch, row.up ? t("sessions.up", { age: row.up }) : "", row.host]
        .filter((p) => p)
        .join(" · ");
}

function alertOf(subs: SubLine[]): SubAlert {
    const failed = subs.filter((s) => s.bucket === "failed").length;
    if (failed > 0) {
        return { bucket: "failed", text: tCount("boss.agents.subsFailed", failed, { count: failed }) };
    }
    const waiting = subs.filter((s) => s.bucket === "waiting").length;
    if (waiting > 0) {
        return { bucket: "waiting", text: tCount("boss.agents.subsWaiting", waiting, { count: waiting }) };
    }
    return null;
}

function byRank<T extends { bucket: Bucket }>(items: T[]): T[] {
    return items
        .map((item, index) => ({ item, index }))
        .sort((a, b) => Rank[a.item.bucket] - Rank[b.item.bucket] || a.index - b.index)
        .map((x) => x.item);
}

// Every main agent of a group with its sub-agents. A session another handed work to goes under the first session of its
// chain that is listed here; one whose parent is not listed (a terminal, an agent no longer there) is a main agent.
function mainsOf(rows: CardRow[], infos: Record<string, AgentStateInfo>): MainAgent[] {
    const byId = new Map(rows.map((r) => [r.id, r]));
    const topOf = (row: CardRow): CardRow => {
        const seen = new Set<string>([row.id]);
        let cur = row;
        for (;;) {
            const parent = cur.parent ? byId.get(cur.parent) : null;
            if (parent == null) {
                return cur;
            }
            if (seen.has(parent.id)) {
                return row;
            }
            seen.add(parent.id);
            cur = parent;
        }
    };
    const handed = new Map<string, CardRow[]>();
    const mains: CardRow[] = [];
    for (const row of rows) {
        const top = topOf(row);
        if (top.id === row.id) {
            mains.push(row);
            continue;
        }
        handed.set(top.id, [...(handed.get(top.id) ?? []), row]);
    }
    const made = mains.map((row): MainAgent => {
        const info = infos?.[row.blockId];
        const subs = byRank([...(handed.get(row.id) ?? []).map(sessionLine), ...taskLines(row, info)]);
        const failed = row.state === "error";
        return {
            key: row.id,
            row,
            bucket: bucketOf(row.state),
            mark: agentStateMark(row.state),
            stateText: stateTextOf(row.state),
            subs,
            subAlert: alertOf(subs),
            why: failed ? agentStateMessage(info) || t("boss.agents.failedGeneric") : "",
            ticket: row.ticket,
            title: row.title || row.project,
            tip: rowTip(row),
        };
    });
    return byRank(made);
}

function countOf(mains: MainAgent[], all: boolean): Record<Bucket, number> {
    const counts = emptyCounts();
    for (const main of mains) {
        counts[main.bucket]++;
        if (all) {
            for (const sub of main.subs) {
                counts[sub.bucket]++;
            }
        }
    }
    return counts;
}

const Working: readonly Bucket[] = ["waiting", "failed", "working"];

function isBusy(counts: Record<Bucket, number>): boolean {
    return Working.some((b) => counts[b] > 0);
}

// The panel's workspaces (AC121): the window's own first, then the other active ones, then the inactive ones, each group
// in the order the sessions came in. The launches of a project no workspace carries stay last.
export function buildEntries(args: {
    groups: ReadonlyArray<LaunchGroup<CardGroup>>;
    infos: Record<string, AgentStateInfo>;
    workspaces: Map<string, Workspace>;
}): WorkspaceEntry[] {
    const made = args.groups.map((group): WorkspaceEntry => {
        const workspace = group.unplaced ? null : args.workspaces?.get(group.id);
        const mains = mainsOf(group.rows, args.infos);
        const counts = countOf(mains, false);
        const lineCounts = countOf(mains, true);
        const waiting = group.waiting ?? [];
        return {
            id: group.id,
            title: group.title || workspace?.name || "",
            color: group.color || workspace?.color || "",
            current: group.current,
            unplaced: group.unplaced,
            mains,
            waiting,
            active: isBusy(lineCounts) || waiting.length > 0,
            counts,
            lineCounts,
        };
    });
    const placed = made.filter((e) => e.id !== NoWorkspaceGroupId);
    const apart = made.filter((e) => e.id === NoWorkspaceGroupId);
    return [
        ...placed.filter((e) => e.current),
        ...placed.filter((e) => !e.current && e.active),
        ...placed.filter((e) => !e.current && !e.active),
        ...apart,
    ];
}

export function totalOf(entries: WorkspaceEntry[]): number {
    return entries.reduce((n, e) => n + e.mains.reduce((m, main) => m + 1 + main.subs.length, 0), 0);
}

// What a workspace's head counts (AC121): an active one the main agents that wait, failed or work, an inactive one the
// agents that rest. A workspace made active by a sub-agent alone counts its sub-agents, so that its head never says idle.
export function headCounts(entry: WorkspaceEntry): Array<{ bucket: Bucket; count: number }> {
    if (!entry.active) {
        return entry.counts.idle > 0 ? [{ bucket: "idle", count: entry.counts.idle }] : [];
    }
    const own = isBusy(entry.counts) ? entry.counts : entry.lineCounts;
    return Working.map((bucket) => ({ bucket, count: own[bucket] })).filter((c) => c.count > 0);
}

// What a workspace's head counts while a search or a filter is on: the main agents that are shown, by state, the way they
// read in the head when nothing is searched (waiting, failed, working), then those at rest.
export function shownCounts(mains: ReadonlyArray<{ main: MainAgent }>): Array<{ bucket: Bucket; count: number }> {
    const counts = emptyCounts();
    for (const { main } of mains) {
        counts[main.bucket]++;
    }
    return [...Working, "idle" as Bucket]
        .map((bucket) => ({ bucket, count: counts[bucket] }))
        .filter((c) => c.count > 0);
}

export type AgentsView = { query: string; filters: readonly Bucket[] };

export const NoView: AgentsView = { query: "", filters: [] };

export type ShownMain = {
    main: MainAgent;
    // The sub-agents listed when the row is open: all of them, or only those the search and the filter keep when the main
    // agent itself is not what they found.
    subs: SubLine[];
    // A sub-agent was found: the row opens by itself (AC126).
    foundBelow: boolean;
    // The agent itself matches, so its words are highlighted.
    found: boolean;
    // The keys of the sub-agents that match.
    subHits: ReadonlySet<string>;
};

export type ShownWorkspace = {
    entry: WorkspaceEntry;
    mains: ShownMain[];
    // The workspace's name was found.
    nameHit: boolean;
};

export type Shown = {
    workspaces: ShownWorkspace[];
    // Every agent, sub-agents included, and how many of them match the search and the filter.
    total: number;
    count: number;
    searching: boolean;
    // The filter chips' figures: every agent of each state, whatever the search.
    chips: Record<Bucket, number>;
    // The first main agent shown: where Enter goes (AC126).
    first: string;
};

function mainFields(main: MainAgent): string[] {
    return [
        main.row.name,
        main.row.agentName,
        main.ticket > 0 ? `#${main.ticket}` : "",
        main.row.title,
        main.row.project,
    ];
}

function subFields(sub: SubLine): string[] {
    return [sub.who, sub.ticket > 0 ? `#${sub.ticket}` : "", sub.title];
}

const anyMatch = (fields: string[], query: string) => fields.some((f) => f !== "" && matches(f, query));

// The panel's rows under a search and a state filter (AC126, AC127): a workspace with no result is out, a main agent shows
// when it or one of its sub-agents matches, and the filter is by state, the search by words. Several states are an "or".
export function applyView(entries: WorkspaceEntry[], view: AgentsView): Shown {
    const query = view.query.trim();
    const filters = view.filters;
    const searching = query !== "" || filters.length > 0;
    const chips = emptyCounts();
    let total = 0;
    let count = 0;
    const passes = (bucket: Bucket) => filters.length === 0 || filters.includes(bucket);
    const workspaces: ShownWorkspace[] = [];
    for (const entry of entries) {
        const nameHit = query !== "" && matches(entry.title, query);
        const mains: ShownMain[] = [];
        for (const main of entry.mains) {
            chips[main.bucket]++;
            total++;
            for (const sub of main.subs) {
                chips[sub.bucket]++;
                total++;
            }
            if (!searching) {
                count += 1 + main.subs.length;
                mains.push({ main, subs: main.subs, foundBelow: false, found: false, subHits: new Set() });
                continue;
            }
            const found = (query === "" || nameHit || anyMatch(mainFields(main), query)) && passes(main.bucket);
            // A workspace found by its name keeps its main agents that the filter lets through; its sub-agents open a row
            // only for what they say themselves, or when their main agent cannot be shown by the filter.
            const subWords = (s: SubLine) =>
                query === "" || anyMatch(subFields(s), query) || (nameHit && !passes(main.bucket));
            const subHits = new Set(main.subs.filter((s) => subWords(s) && passes(s.bucket)).map((s) => s.key));
            if (!found && subHits.size === 0) {
                continue;
            }
            count += (found ? 1 : 0) + subHits.size;
            mains.push({
                main,
                subs: found ? main.subs : main.subs.filter((s) => subHits.has(s.key)),
                foundBelow: subHits.size > 0,
                found,
                subHits,
            });
        }
        if (!searching || mains.length > 0) {
            workspaces.push({ entry, mains, nameHit });
        }
    }
    return {
        workspaces,
        total,
        count,
        searching,
        chips,
        first: workspaces.find((w) => w.mains.length > 0)?.mains[0].main.key ?? "",
    };
}

// The lines that are drawn, in order, for the keyboard and the tab stop (AC129): a workspace folded shows its head alone, an
// agent folded shows no sub-agent. A search opens every workspace it found something in.
export function visibleItems(
    shown: Shown,
    wsOpen: (entry: WorkspaceEntry) => boolean,
    subsOpen: (main: ShownMain) => boolean
): TreeItem[] {
    const items: TreeItem[] = [];
    for (const ws of shown.workspaces) {
        const open = shown.searching || wsOpen(ws.entry);
        const parent = wsKey(ws.entry.id);
        items.push({ key: parent, kind: "ws", parent: "", expandable: true, expanded: open });
        if (!open) {
            continue;
        }
        for (const m of ws.mains) {
            const key = agentKey(m.main.key);
            const expandable = m.main.subs.length > 0;
            const expanded = expandable && subsOpen(m);
            items.push({ key, kind: "agent", parent, expandable, expanded });
            if (!expanded) {
                continue;
            }
            for (const sub of m.subs) {
                items.push({ key: subKey(sub.key), kind: "sub", parent: key, expandable: false, expanded: false });
            }
        }
    }
    return items;
}

// The panel's own count (AC128): every agent, "14", or what matches, "2 of 14".
export function countText(shown: Shown, unfiltered: string): string {
    return shown.searching ? t("boss.agents.count", { shown: shown.count, total: shown.total }) : unfiltered;
}

// The line that says nothing matches (AC128), naming the search and the filter.
export function noMatchText(view: AgentsView): string {
    const query = view.query.trim();
    const states = Buckets.filter((b) => view.filters.includes(b))
        .map((b) => t(`boss.agents.filterWord.${b}`))
        .join(", ");
    if (query !== "" && states !== "") {
        return t("boss.agents.noMatch.both", { query, states });
    }
    return query !== "" ? t("boss.agents.noMatch.search", { query }) : t("boss.agents.noMatch.filter", { states });
}

export function toggleBucket(filters: readonly Bucket[], bucket: Bucket): Bucket[] {
    return filters.includes(bucket) ? filters.filter((b) => b !== bucket) : [...filters, bucket];
}

export function isSearching(view: AgentsView): boolean {
    return view.query.trim() !== "" || view.filters.length > 0;
}
