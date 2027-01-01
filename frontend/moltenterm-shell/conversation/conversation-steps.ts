// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What a turn is drawn as (FR-CONV-002, #3069, #3220), in the order of its records: what the agent says to the developer, each
// text at its place, and its work between two texts as one group of steps, a step for each call. The agent's own plan, when it
// keeps one (the snapshots of its task list the timeline records), is a list of its own at the end of the turn. A pure function
// of the turn's items, so that nothing about steps is in wavesrv.

import { askedLines, type ConvEdit, type ConvItem, type ConvPlanStep, type ConvTurn } from "./conversation-model";

// More steps to come than this fold: the first ones show, the others are behind a line that counts them.
export const FoldToComeAfter = 4;
export const ToComeShown = 2;
// The steps a list shows until the developer asks for all of them (#3184).
export const LastShown = 5;

export type StepStatus = "done" | "doing" | "todo" | "left" | "stopped";

export type Step = {
    // Stable while the turn goes on, so that a step keeps its fold and its place: the plan step's text, or its call.
    key: string;
    // The plan's own words. "" for a call, which names its step itself.
    title: string;
    status: StepStatus;
    // The record times of the step (Unix ms): when it began and, once it is over, when it ended.
    start?: number;
    end?: number;
    added: number;
    removed: number;
    // The call of the step. None for a step of the plan: its work is in the groups.
    items: ConvItem[];
};

export type WorkBlock = {
    kind: "work";
    key: string;
    source: "calls" | "plan";
    steps: Step[];
    // How many steps of the plan are done, out of how many: absent for a group of calls, which has no total.
    done?: number;
    total?: number;
    // The steps show until the developer folds them. A group is over once the agent has spoken after it: it is then one line,
    // which opens on a click.
    listed: boolean;
};

// Texts of the agent's with nothing between them.
export type TextBlock = { kind: "text"; key: string; items: ConvItem[] };

export type Block = { kind: "message"; item: ConvItem } | { kind: "note"; item: ConvItem } | WorkBlock | TextBlock;

export type TurnPlan = {
    blocks: Block[];
    // The turn goes on and no step in progress says what the agent does now: the view says it works, under the blocks. A message
    // that waits under the step in progress changes nothing: that step still says it (#3159).
    idle: boolean;
};

const PlanTools = new Set(["TodoWrite", "TaskCreate", "TaskUpdate", "TaskGet", "TaskList", "update_plan"]);

// The calls that keep the plan are not work: their effect is the plan itself.
export function isPlanTool(item: ConvItem): boolean {
    return item.kind === "tool" && PlanTools.has(item.tool?.name ?? "");
}

function planStatus(status: string): "pending" | "in_progress" | "completed" {
    return status === "completed" || status === "in_progress" ? status : "pending";
}

// A plan step is known by its text, the n-th step of the same text by its own number: a snapshot holds the steps the turn
// changed, so a step's place in a snapshot says nothing of which step it is.
function idsOf(plan: ConvPlanStep[]): string[] {
    const seen = new Map<string, number>();
    return plan.map((todo) => {
        const n = seen.get(todo.text) ?? 0;
        seen.set(todo.text, n + 1);
        return `${n}:${todo.text}`;
    });
}

// The steps of the plan as the last snapshot leaves them, timed by the snapshots that began and ended each.
function planSteps(snapshots: ConvItem[], turn: ConvTurn, open: boolean): Step[] {
    const latest = snapshots[snapshots.length - 1].plan;
    const latestIds = idsOf(latest);
    const startAt = new Map<string, number>();
    const endAt = new Map<string, number>();
    for (const snapshot of snapshots) {
        const ids = idsOf(snapshot.plan);
        snapshot.plan.forEach((todo, i) => {
            const status = planStatus(todo.status);
            // A step first seen done began when the one before it ended: the snapshot only says when it was ticked.
            if (status === "in_progress" && !startAt.has(ids[i])) {
                startAt.set(ids[i], snapshot.at);
            }
            if (status === "completed" && !endAt.has(ids[i])) {
                endAt.set(ids[i], snapshot.at);
            }
        });
    }
    return latest.map((todo, i) => {
        const status = planStatus(todo.status);
        let state: StepStatus;
        if (status === "completed") {
            state = "done";
        } else if (status === "in_progress") {
            state = open ? "doing" : turn.interrupted ? "stopped" : "left";
        } else {
            state = open ? "todo" : "left";
        }
        let start = startAt.get(latestIds[i]);
        if (start === undefined && endAt.has(latestIds[i])) {
            start = i > 0 ? endAt.get(latestIds[i - 1]) : turn.start;
        }
        return {
            key: `plan:${latestIds[i]}`,
            title: todo.text,
            status: state,
            start,
            end: state === "done" ? endAt.get(latestIds[i]) : undefined,
            added: 0,
            removed: 0,
            items: [],
        };
    });
}

function callStep(item: ConvItem): Step {
    return {
        key: `step:${item.key}`,
        title: "",
        status: "done",
        start: item.at,
        added: item.tool?.added ?? 0,
        removed: item.tool?.removed ?? 0,
        items: [item],
    };
}

// The plan stands at the end of the turn while the agent works, over the messages that still wait for it.
function placePlan(blocks: Block[], plan: WorkBlock) {
    const waits = (block: Block) => block?.kind === "message" && block.item.kind === "queued";
    let place = blocks.length;
    while (waits(blocks[place - 1])) {
        place--;
    }
    blocks.splice(place, 0, plan);
}

export function planTurn(turn: ConvTurn, open: boolean): TurnPlan {
    const blocks: Block[] = [];
    const snapshots: ConvItem[] = [];
    const calls: Step[] = [];
    // What the next call or the next text joins.
    let group: WorkBlock = null;
    let said: TextBlock = null;
    // The last thing the agent did is a call, whatever message came since.
    let onCall = false;
    // The first of the calls made since the agent, or the developer, last spoke.
    let sinceSaid = 0;
    // A message the agent took ends the work above it, before the first record of what it does with it. One that waits does not.
    let taken = false;
    for (const item of turn.items ?? []) {
        if (item.kind === "plan" || isPlanTool(item)) {
            if (item.kind === "plan" && (item.plan?.length ?? 0) > 0) {
                snapshots.push(item);
            }
            said = null;
            taken = false;
            continue;
        }
        if (item.kind !== "text" && item.kind !== "tool") {
            blocks.push({ kind: item.kind === "user" || item.kind === "queued" ? "message" : "note", item });
            group = null;
            said = null;
            if (item.kind === "user") {
                taken = true;
                sinceSaid = calls.length;
            }
            continue;
        }
        taken = false;
        onCall = item.kind === "tool";
        if (group != null) {
            calls[calls.length - 1].end = item.at;
        }
        if (item.kind === "text") {
            group = null;
            sinceSaid = calls.length;
            if (said == null) {
                said = { kind: "text", key: `text:${item.key}`, items: [] };
                blocks.push(said);
            }
            said.items.push(item);
            continue;
        }
        said = null;
        if (group == null) {
            group = { kind: "work", key: `work:${item.key}`, source: "calls", steps: [], listed: true };
            blocks.push(group);
        }
        const step = callStep(item);
        group.steps.push(step);
        calls.push(step);
    }
    const last = calls[calls.length - 1];
    const live = open && !taken;
    if (onCall && (live || turn.interrupted)) {
        last.status = live ? "doing" : "stopped";
    }
    // The calls of one message run together: one of the last message that has not ended is still being done, whatever came
    // after it. A call of an earlier message with no result is not (point 9 of the review of #3102). Codex does not say which
    // message a call is of: those since the agent last spoke are taken as one.
    const lastMessage = last?.items[0].msgid;
    for (let i = calls.length - 1; live && i >= 0; i--) {
        const { msgid, tool: call } = calls[i].items[0];
        if (lastMessage ? msgid !== lastMessage : i < sinceSaid) {
            break;
        }
        if (!call?.done && !call?.error) {
            calls[i].status = "doing";
            calls[i].end = undefined;
        }
    }
    let spokenAfter = false;
    for (let i = blocks.length - 1; i >= 0; i--) {
        const block = blocks[i];
        if (block.kind === "work") {
            block.listed = !spokenAfter || block.steps.some((step) => step.status === "doing");
        }
        spokenAfter = spokenAfter || block.kind === "text";
    }
    if (snapshots.length > 0) {
        const steps = planSteps(snapshots, turn, open);
        placePlan(blocks, {
            kind: "work",
            key: `plan:${turn.key}`,
            source: "plan",
            steps,
            done: steps.filter((step) => step.status === "done").length,
            total: steps.length,
            listed: true,
        });
    }
    const working = blocks.some(
        (block) => block.kind === "work" && block.steps.some((step) => step.status === "doing")
    );
    return { blocks, idle: open && !working };
}

const Planned = new WeakMap<ConvTurn, { open: boolean; plan: TurnPlan }>();

// planTurn once per turn as it is held: the rows and the strip that names the step the agent is on read the same plan.
export function plannedTurn(turn: ConvTurn, open: boolean): TurnPlan {
    const held = Planned.get(turn);
    if (held?.open === open) {
        return held.plan;
    }
    const plan = planTurn(turn, open);
    Planned.set(turn, { open, plan });
    return plan;
}

// The answer of a turn that is over: what the agent said last, unless it worked after saying it.
export function answerOf(blocks: Block[]): TextBlock {
    for (let i = blocks.length - 1; i >= 0; i--) {
        const block = blocks[i];
        if (block.kind === "text") {
            return block;
        }
        if (block.kind === "work" && block.source === "calls") {
            return null;
        }
    }
    return null;
}

function sameItems(a: ConvItem[], b: ConvItem[]): boolean {
    return a.length === b.length && a.every((item, i) => item === b[i]);
}

function sameStep(a: Step, b: Step): boolean {
    return (
        a.key === b.key &&
        a.title === b.title &&
        a.status === b.status &&
        a.start === b.start &&
        a.end === b.end &&
        a.added === b.added &&
        a.removed === b.removed &&
        sameItems(a.items, b.items)
    );
}

export function blockKeyOf(block: Block): string {
    return block.kind === "message" || block.kind === "note" ? block.item.key : block.key;
}

function reuseBlock(block: Block, held: Block): Block {
    if (block.kind === "work" && held.kind === "work") {
        const before = new Map(held.steps.map((step) => [step.key, step]));
        const steps = block.steps.map((step) => {
            const old = before.get(step.key);
            return old != null && sameStep(step, old) ? old : step;
        });
        const same =
            steps.length === held.steps.length &&
            steps.every((step, i) => step === held.steps[i]) &&
            block.source === held.source &&
            block.done === held.done &&
            block.total === held.total &&
            block.listed === held.listed;
        return same ? held : { ...block, steps };
    }
    if (block.kind === "text" && held.kind === "text") {
        return sameItems(block.items, held.items) ? held : block;
    }
    if ((block.kind === "message" || block.kind === "note") && (held.kind === "message" || held.kind === "note")) {
        return block.kind === held.kind && block.item === held.item ? held : block;
    }
    return block;
}

// What a turn's plan keeps of the one drawn before it: a block or a step that did not change stays the same object, so a long
// turn that gets one more call draws that call's step and not all the others (the rows are memoised on what they are given).
export function reusePlan(next: TurnPlan, held: TurnPlan | undefined): TurnPlan {
    if (held == null) {
        return next;
    }
    const before = new Map(held.blocks.map((block) => [blockKeyOf(block), block]));
    const blocks = next.blocks.map((block) => {
        const old = before.get(blockKeyOf(block));
        return old == null ? block : reuseBlock(block, old);
    });
    const same =
        next.idle === held.idle &&
        blocks.length === held.blocks.length &&
        blocks.every((block, i) => block === held.blocks[i]);
    return same ? held : { blocks, idle: next.idle };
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

// How many files the turn's calls changed past the ones changesOf lists: a call keeps the diffs of its first files only, and
// the totals of its lines count all of them.
export function filesPastKept(turn: ConvTurn): number {
    let more = 0;
    for (const item of turn.items ?? []) {
        more += Math.max(0, (item.tool?.files ?? 0) - (item.tool?.edits?.length ?? 0));
    }
    return more;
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

// The steps the agent began, which the last ones are counted among: a step to come has its own rule (splitToCome), and one the
// turn ended before is not work that was done.
function begunSteps(steps: Step[]): Step[] {
    return steps.filter((step) => step.status !== "todo" && step.status !== "left");
}

// The steps a list folds under "N steps before" (#3184): all but the last LastShown of those begun. A step in progress, or one
// whose detail the developer unfolded, stays in view with those after it. One step alone is never folded: the line that counts
// it takes its room.
export function stepsBefore(steps: Step[], unfolded: (step: Step) => boolean): Step[] {
    const begun = begunSteps(steps);
    const held = begun.findIndex((step) => step.status === "doing" || unfolded(step));
    const last = begun.length - LastShown;
    const count = held < 0 ? last : Math.min(held, last);
    return count > 1 ? begun.slice(0, count) : [];
}

// How long a step that is over took, as its line says it: 0 when the record does not say.
export function stepMs(step: Step): number {
    return step.status === "done" && step.start != null && step.end != null ? Math.max(0, step.end - step.start) : 0;
}

// The calls of a step that failed. A question the developer declined ended in error without failing (ToolHeader,
// conversation-parts.tsx).
export function failuresOf(step: Step): number {
    return step.items.filter((item) => item.tool?.error && item.tool.family !== "question").length;
}

export type StepsSum = {
    added: number;
    removed: number;
    // The calls marked as failed, and a step that was stopped on a call with no result.
    failures: number;
    questions: number;
    // The sum of the times on the steps' lines, not the span from the first to the last.
    ms: number;
};

export function sumOfSteps(steps: Step[]): StepsSum {
    const sum: StepsSum = { added: 0, removed: 0, failures: 0, questions: 0, ms: 0 };
    for (const step of steps) {
        const failed = failuresOf(step);
        sum.added += step.added;
        sum.removed += step.removed;
        sum.failures += failed === 0 && step.status === "stopped" ? 1 : failed;
        sum.ms += stepMs(step);
        for (const item of step.items) {
            sum.questions += askedLines(item.tool)?.length ?? 0;
        }
    }
    return sum;
}
