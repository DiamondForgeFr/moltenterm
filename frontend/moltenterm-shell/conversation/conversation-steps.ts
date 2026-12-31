// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The steps of a turn (FR-CONV-002, #3069, AC-2 and AC-9): what the agent did between the developer's message and its
// answer, as a list of steps on one line of progress. A pure function of the turn's items, so that nothing about steps is
// in wavesrv: the steps come from the agent's own plan when it keeps one (the snapshots of its task list the timeline
// records), and from what it says between its tool calls when it does not.

import { askedLines, type ConvEdit, type ConvItem, type ConvPlanStep, type ConvTurn } from "./conversation-model";

// More steps to come than this fold: the first ones show, the others are behind a line that counts them.
export const FoldToComeAfter = 4;
export const ToComeShown = 2;
// The steps a list shows until the developer asks for all of them (#3184).
export const LastShown = 5;
export const TitleMaxChars = 80;

export type StepStatus = "done" | "doing" | "todo" | "left" | "stopped";

export type Step = {
    // Stable while the turn goes on, so that a step keeps its fold and its place: the plan step's text, or the first item.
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
    // The turn goes on and no step in progress says what the agent does now: the view says it works, under the blocks. A message
    // that waits under the step in progress changes nothing: that step still says it (#3159).
    idle: boolean;
};

const PlanTools = new Set(["TodoWrite", "TaskCreate", "TaskUpdate", "TaskGet", "TaskList", "update_plan"]);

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

const MaxTitleScan = 600;

// What the first text of a step says beyond its title: the title is the first sentence of that text, and the line of the step
// already says it. null when the title is not the start of the text (it was cut, or the text opens on a code block).
export function restAfterTitle(text: string, title: string): string | null {
    if (title === "" || title.endsWith("…")) {
        return null;
    }
    const body = (text ?? "").replace(/^\s+/, "");
    const end = body.indexOf("\n");
    const line = end < 0 ? body : body.slice(0, end);
    const more = end < 0 ? "" : body.slice(end + 1);
    const head = line.slice(0, MaxTitleScan);
    if (/^(```|~~~)/.test(head) || titleOf(head) !== title) {
        return null;
    }
    // The shortest start of the line that gives the title: what follows it, the full stop and the marks that close it, are not
    // the next sentence's.
    let low = 1;
    let high = head.length;
    while (low < high) {
        const mid = (low + high) >> 1;
        if (titleOf(head.slice(0, mid)) === title) {
            high = mid;
        } else {
            low = mid + 1;
        }
    }
    const after = line.slice(low).replace(/^[*_`]*[.!?:…]*[*_`]*\s*/, "");
    if (after !== "") {
        return more === "" ? after : `${after}\n${more}`;
    }
    return more.replace(/^\s*\n/, "").replace(/^\s+$/, "");
}

const Rests = new WeakMap<ConvItem, ConvItem>();

// What the unfolded detail of a step shows: its items, but for a step read from what the agent says, whose title is the first
// sentence of its first text, that text from what the title does not already say. A text that is only its title is not shown
// twice, and what is left of one keeps its object while the item does not change, so the row is not drawn again.
export function detailOf(step: Step): ConvItem[] {
    const first = step.items[0];
    if (!step.key.startsWith("step:") || step.title === "" || first?.kind !== "text") {
        return step.items;
    }
    let rest = Rests.get(first);
    if (rest === undefined) {
        const text = restAfterTitle(first.text, step.title);
        rest = text == null ? first : text.trim() === "" ? null : { ...first, text };
        Rests.set(first, rest);
    }
    if (rest === first) {
        return step.items;
    }
    return rest == null ? step.items.slice(1) : [rest, ...step.items.slice(1)];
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

// The step a plan snapshot says the agent works on: the one in progress, else the first not done, else the last.
function ownerOf(plan: ConvPlanStep[]): string {
    const ids = idsOf(plan);
    const doing = plan.findIndex((todo) => planStatus(todo.status) === "in_progress");
    if (doing >= 0) {
        return ids[doing];
    }
    const next = plan.findIndex((todo) => planStatus(todo.status) !== "completed");
    return ids[next >= 0 ? next : plan.length - 1];
}

function planSteps(items: ConvItem[], ctx: RunContext): Step[] {
    const snapshots = items.filter((item) => item.kind === "plan" && (item.plan?.length ?? 0) > 0);
    if (snapshots.length === 0) {
        return [];
    }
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
        let start = startAt.get(latestIds[i]);
        if (start === undefined && endAt.has(latestIds[i])) {
            start = i > 0 ? endAt.get(latestIds[i - 1]) : ctx.turnStart;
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
    const byId = new Map(latestIds.map((id, i) => [id, steps[i]]));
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
        // The work of a step the plan dropped since (a deleted task) goes to the last one.
        const step = byId.get(owner) ?? steps[steps.length - 1];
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
    let lastCall: ConvItem = null;
    for (const item of items) {
        if (item.kind === "plan" || isPlanTool(item)) {
            continue;
        }
        // What the agent says after a call starts what it does next; what it says before one is that step's. The calls of one
        // message of the agent (a command and a question, #3097) run together: each is a step of its own, with its result and
        // its answers, named by its call.
        const sameMessage =
            item.kind === "tool" && item.msgid != null && item.msgid !== "" && lastCall?.msgid === item.msgid;
        if (current == null || (item.kind === "text" && hasTool) || sameMessage) {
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
            lastCall = item;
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
    if (ctx.live && lastCall?.msgid) {
        // The calls of one message run together: one of the last message that has not ended is still being done, whichever
        // step comes after it. A call of an earlier message with no result is not (point 9 of the review of #3102).
        const running = (item: ConvItem) =>
            item.kind === "tool" && item.msgid === lastCall.msgid && !item.tool?.done && !item.tool?.error;
        for (const step of steps) {
            if (step.items.some(running)) {
                step.status = "doing";
                step.end = undefined;
            }
        }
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
    // A message the agent took ends the work above it, before the first record of what it does with it. One that waits does not.
    const taken = segments.slice(lastRun + 1).some((segment) => segment.kind !== "run" && segment.item.kind === "user");
    const blocks: Block[] = [];
    segments.forEach((segment, i) => {
        if (segment.kind !== "run") {
            blocks.push({ kind: segment.kind, item: segment.item });
            return;
        }
        blocks.push(
            ...workBlocks(segment.items, {
                live: open && i === lastRun && !taken,
                interrupted: turn.interrupted === true && i === lastRun,
                turnStart: turn.start,
            })
        );
    });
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

function sameItems(a: ConvItem[], b: ConvItem[]): boolean {
    return a.length === b.length && a.every((item, i) => item === b[i]);
}

function sameStep(a: Step, b: Step): boolean {
    return (
        a.key === b.key &&
        a.title === b.title &&
        a.titleTool === b.titleTool &&
        a.status === b.status &&
        a.start === b.start &&
        a.end === b.end &&
        a.added === b.added &&
        a.removed === b.removed &&
        sameItems(a.items, b.items)
    );
}

function blockKeyOf(block: Block): string {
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
            block.ms === held.ms;
        return same ? held : { ...block, steps };
    }
    if (block.kind === "answer" && held.kind === "answer") {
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

export type StepsSum = {
    added: number;
    removed: number;
    // The calls the detail of a step marks as failed, and a step that was stopped on a call with no result.
    failures: number;
    questions: number;
    // The sum of the times on the steps' lines, not the span from the first to the last.
    ms: number;
};

export function sumOfSteps(steps: Step[]): StepsSum {
    const sum: StepsSum = { added: 0, removed: 0, failures: 0, questions: 0, ms: 0 };
    for (const step of steps) {
        // A question the developer declined ended in error without failing (ToolHeader, conversation-parts.tsx).
        const failed = step.items.filter((item) => item.tool?.error && item.tool.family !== "question").length;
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
