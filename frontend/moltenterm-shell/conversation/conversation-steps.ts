// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The steps of a turn (FR-CONV-002, #3069, AC-2 and AC-9): what the agent did between the developer's message and its
// answer, as a list of steps on one line of progress. A pure function of the turn's items, so that nothing about steps is
// in wavesrv: the steps come from the agent's own plan when it keeps one (the snapshots of its task list the timeline
// records), and from what it says between its tool calls when it does not.

import type { ConvEdit, ConvItem, ConvTurn } from "./conversation-model";

// More steps to come than this fold: the first ones show, the others are behind a line that counts them.
export const FoldToComeAfter = 4;
export const ToComeShown = 2;
export const TitleMaxChars = 80;

export type StepStatus = "done" | "doing" | "todo" | "left" | "stopped";

export type Step = {
    // Stable while the turn goes on, so that a step keeps its fold and its place: the plan's index, or the first item.
    key: string;
    // What the step is called: the plan's own words, the first sentence of what the agent said, or "" when it said none
    // (the view then names the step by the call in titleTool).
    title: string;
    titleTool?: ConvItem;
    status: StepStatus;
    // The record times of the step (Unix ms): when it began and, once it is over, when it ended.
    start?: number;
    end?: number;
    added: number;
    removed: number;
    // What the agent said and the calls it made for the step, in order.
    items: ConvItem[];
};

export type WorkBlock = {
    kind: "work";
    key: string;
    source: "plan" | "narration";
    steps: Step[];
    done: number;
    // How many steps the plan has: absent for steps read from what the agent said, which has no total.
    total?: number;
    // How long the work took, once it is over.
    ms?: number;
};

export type Block =
    | { kind: "message"; item: ConvItem }
    | { kind: "note"; item: ConvItem }
    | WorkBlock
    | { kind: "answer"; key: string; items: ConvItem[] };

export type TurnPlan = {
    blocks: Block[];
    // The turn goes on and nothing in its last block says what the agent does now: the view says it works, under the blocks.
    idle: boolean;
};

const PlanTools = new Set(["TodoWrite", "TaskCreate", "TaskUpdate", "TaskGet", "TaskList"]);

// The calls that keep the plan are not work of the step: their effect is the plan itself.
export function isPlanTool(item: ConvItem): boolean {
    return item.kind === "tool" && PlanTools.has(item.tool?.name ?? "");
}

function cutChars(text: string, max: number): string {
    const chars = Array.from(text);
    if (chars.length <= max) {
        return text;
    }
    const head = chars.slice(0, max - 1).join("");
    const space = head.lastIndexOf(" ");
    return `${space > max / 2 ? head.slice(0, space) : head}…`;
}

// The first sentence of what the agent said, with no Markdown marks, at most TitleMaxChars: the name of a step.
export function titleOf(text: string): string {
    let fenced = false;
    let line = "";
    for (const raw of (text ?? "").split("\n")) {
        const l = raw.trim();
        if (/^(```|~~~)/.test(l)) {
            fenced = !fenced;
            continue;
        }
        if (!fenced && l !== "") {
            line = l;
            break;
        }
    }
    let title = line
        .replace(/^(#{1,6}\s+|[-*+]\s+|\d+[.)]\s+|>\s*)/, "")
        .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
        .replace(/[*_`]/g, "")
        .trim();
    const sentence = /^(.+?)[.!?:…](\s|$)/.exec(title);
    if (sentence != null) {
        title = sentence[1];
    }
    title = title.replace(/[.:\s]+$/, "");
    return cutChars(title, TitleMaxChars);
}

function planStatus(status: string): "pending" | "in_progress" | "completed" {
    return status === "completed" || status === "in_progress" ? status : "pending";
}

function linesOf(item: ConvItem): { added: number; removed: number } {
    return { added: item.tool?.added ?? 0, removed: item.tool?.removed ?? 0 };
}

type RunContext = {
    // The agent still works on this run: the turn is open and it is the last one.
    live: boolean;
    interrupted: boolean;
    turnStart?: number;
    // When the run ended, if it did: the time of its answer or of the turn's end.
    endAt?: number;
};

// The step a plan snapshot says the agent works on: the one in progress, else the first not done, else the last.
function ownerOf(plan: { status: string }[]): number {
    const doing = plan.findIndex((todo) => planStatus(todo.status) === "in_progress");
    if (doing >= 0) {
        return doing;
    }
    const next = plan.findIndex((todo) => planStatus(todo.status) !== "completed");
    return next >= 0 ? next : plan.length - 1;
}

function planSteps(items: ConvItem[], ctx: RunContext): Step[] {
    const snapshots = items.filter((item) => item.kind === "plan" && (item.plan?.length ?? 0) > 0);
    if (snapshots.length === 0) {
        return [];
    }
    const latest = snapshots[snapshots.length - 1].plan;
    const n = latest.length;
    const startAt: number[] = new Array(n).fill(undefined);
    const endAt: number[] = new Array(n).fill(undefined);
    for (const snapshot of snapshots) {
        snapshot.plan.slice(0, n).forEach((todo, i) => {
            const status = planStatus(todo.status);
            // A step first seen done began when the one before it ended: the snapshot only says when it was ticked.
            if (status === "in_progress" && startAt[i] === undefined) {
                startAt[i] = snapshot.at;
            }
            if (status === "completed" && endAt[i] === undefined) {
                endAt[i] = snapshot.at;
            }
        });
    }
    const steps: Step[] = latest.map((todo, i) => {
        const status = planStatus(todo.status);
        let state: StepStatus;
        if (status === "completed") {
            state = "done";
        } else if (status === "in_progress") {
            state = ctx.live ? "doing" : ctx.interrupted ? "stopped" : "left";
        } else {
            state = ctx.live ? "todo" : "left";
        }
        let start = startAt[i];
        if (start === undefined && endAt[i] !== undefined) {
            start = i > 0 ? endAt[i - 1] : ctx.turnStart;
        }
        return {
            key: `plan:${i}`,
            title: todo.text,
            status: state,
            start,
            end: state === "done" ? endAt[i] : undefined,
            added: 0,
            removed: 0,
            items: [],
        };
    });
    let owner = ownerOf(snapshots[0].plan);
    for (const item of items) {
        if (item.kind === "plan") {
            if ((item.plan?.length ?? 0) > 0) {
                owner = ownerOf(item.plan);
            }
            continue;
        }
        if (isPlanTool(item)) {
            continue;
        }
        const step = steps[Math.min(Math.max(owner, 0), n - 1)];
        step.items.push(item);
        const lines = linesOf(item);
        step.added += lines.added;
        step.removed += lines.removed;
    }
    return steps;
}

function narrationSteps(items: ConvItem[], ctx: RunContext): Step[] {
    const steps: Step[] = [];
    let current: Step = null;
    let hasTool = false;
    for (const item of items) {
        if (item.kind === "plan" || isPlanTool(item)) {
            continue;
        }
        // What the agent says after a call starts what it does next; what it says before one is that step's.
        if (current == null || (item.kind === "text" && hasTool)) {
            current = {
                key: `step:${item.key}`,
                title: item.kind === "text" ? titleOf(item.text) : "",
                status: "done",
                start: item.at,
                added: 0,
                removed: 0,
                items: [],
            };
            hasTool = false;
            steps.push(current);
        }
        current.items.push(item);
        if (item.kind === "tool") {
            hasTool = true;
            if (current.title === "" && current.titleTool == null) {
                current.titleTool = item;
            }
            const lines = linesOf(item);
            current.added += lines.added;
            current.removed += lines.removed;
        }
    }
    steps.forEach((step, i) => {
        const next = steps[i + 1];
        if (next != null) {
            step.end = next.start;
        } else if (!ctx.live) {
            step.end = ctx.endAt ?? step.items[step.items.length - 1]?.at;
        }
    });
    const last = steps[steps.length - 1];
    if (last != null && ctx.live) {
        last.status = "doing";
    } else if (last != null && ctx.interrupted) {
        last.status = "stopped";
    }
    return steps;
}

// The blocks one stretch of the agent's work makes: its steps, and the answer that ends it.
function workBlocks(run: ConvItem[], ctx: RunContext): Block[] {
    let cut = run.length;
    while (cut > 0 && run[cut - 1].kind === "text") {
        cut--;
    }
    const worked = cut > 0;
    const trailing = run.slice(cut);
    // The text after the last call is the answer once the work is over; while it goes on, it is what the agent says of
    // what it does next, which the step in progress is named by. A run with no call is the answer from the start.
    const stepItems = worked ? (ctx.live ? run : run.slice(0, cut)) : [];
    const answerItems = !worked || !ctx.live ? trailing : [];
    const blocks: Block[] = [];
    if (worked) {
        const hasPlan = stepItems.some((item) => item.kind === "plan" && (item.plan?.length ?? 0) > 0);
        const endAt = answerItems[0]?.at ?? run[run.length - 1]?.at;
        const steps = hasPlan ? planSteps(stepItems, ctx) : narrationSteps(stepItems, { ...ctx, endAt });
        if (steps.length > 0) {
            const first = steps.find((step) => step.start !== undefined)?.start ?? ctx.turnStart;
            blocks.push({
                kind: "work",
                key: `work:${run[0].key}`,
                source: hasPlan ? "plan" : "narration",
                steps,
                done: steps.filter((step) => step.status === "done").length,
                total: hasPlan ? steps.length : undefined,
                ms: !ctx.live && first != null && endAt != null && endAt > first ? endAt - first : undefined,
            });
        }
    }
    if (answerItems.length > 0) {
        blocks.push({ kind: "answer", key: `answer:${answerItems[0].key}`, items: answerItems });
    }
    return blocks;
}

export function planTurn(turn: ConvTurn, open: boolean): TurnPlan {
    type Segment = { kind: "run"; items: ConvItem[] } | { kind: "message" | "note"; item: ConvItem };
    const segments: Segment[] = [];
    for (const item of turn.items ?? []) {
        if (item.kind === "text" || item.kind === "tool" || item.kind === "plan") {
            const last = segments[segments.length - 1];
            if (last?.kind === "run") {
                last.items.push(item);
            } else {
                segments.push({ kind: "run", items: [item] });
            }
        } else {
            segments.push({ kind: item.kind === "user" || item.kind === "queued" ? "message" : "note", item });
        }
    }
    const lastRun = segments.map((segment) => segment.kind).lastIndexOf("run");
    const blocks: Block[] = [];
    segments.forEach((segment, i) => {
        if (segment.kind !== "run") {
            blocks.push({ kind: segment.kind, item: segment.item });
            return;
        }
        blocks.push(
            ...workBlocks(segment.items, {
                live: open && i === lastRun,
                interrupted: turn.interrupted === true && i === lastRun,
                turnStart: turn.start,
            })
        );
    });
    const tail = blocks[blocks.length - 1];
    const working = tail?.kind === "work" && tail.steps.some((step) => step.status === "doing");
    return { blocks, idle: open && !working };
}

export type ChangedFile = {
    path: string;
    added: number;
    removed: number;
    created: boolean;
    deleted: boolean;
    // The diffs of each change of the file, in order.
    edits: ConvEdit[];
};

// What a turn changed, file by file, from the diffs its calls carry. The counts of a file that a call changed past what the
// timeline keeps a diff of are the call's own, with no diff.
export function changesOf(turn: ConvTurn): ChangedFile[] {
    const byPath = new Map<string, ChangedFile>();
    for (const item of turn.items ?? []) {
        for (const edit of item.tool?.edits ?? []) {
            let file = byPath.get(edit.path);
            if (file == null) {
                file = { path: edit.path, added: 0, removed: 0, created: false, deleted: false, edits: [] };
                byPath.set(edit.path, file);
            }
            file.added += edit.added ?? 0;
            file.removed += edit.removed ?? 0;
            file.created = file.created || edit.kind === "add";
            file.deleted = edit.kind === "delete";
            file.edits.push(edit);
        }
    }
    return [...byPath.values()];
}

// How many lines the turn added and removed: the sum of its calls', which counts the files past the ones whose diff is kept.
export function turnLines(turn: ConvTurn): { added: number; removed: number } {
    let added = 0;
    let removed = 0;
    for (const item of turn.items ?? []) {
        added += item.tool?.added ?? 0;
        removed += item.tool?.removed ?? 0;
    }
    return { added, removed };
}

export function hasChanges(turn: ConvTurn): boolean {
    const { added, removed } = turnLines(turn);
    return added > 0 || removed > 0;
}

// The steps a list draws and the ones it folds under "N more to come": past FoldToComeAfter steps to come, the first
// ToComeShown show and the others are counted in one line.
export function splitToCome(steps: Step[]): { listed: Step[]; folded: Step[] } {
    const toCome = steps.filter((step) => step.status === "todo");
    if (toCome.length <= FoldToComeAfter) {
        return { listed: steps, folded: [] };
    }
    const folded = new Set(toCome.slice(ToComeShown));
    return { listed: steps.filter((step) => !folded.has(step)), folded: [...folded] };
}

// What a plan or a narration of the whole turn says when it is folded: the done and the total of its steps.
export function stepCount(blocks: Block[]): { done: number; total: number | undefined; count: number } {
    let done = 0;
    let count = 0;
    let total: number | undefined;
    for (const block of blocks) {
        if (block.kind !== "work") {
            continue;
        }
        done += block.done;
        count += block.steps.length;
        if (block.total !== undefined) {
            total = (total ?? 0) + block.total;
        }
    }
    return { done, total, count };
}
