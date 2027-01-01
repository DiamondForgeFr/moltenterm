// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What a turn is drawn as (FR-CONV-002, #3069, #3220): each text of the agent's at its place, the calls between two texts as one
// group of steps, and the agent's plan at the end when it keeps one.

import { describe, expect, it } from "vitest";
import type { ConvItem, ConvToolCall, ConvTurn } from "./conversation-model";
import {
    answerOf,
    Block,
    blockKeyOf,
    changesOf,
    filesPastKept,
    plannedTurn,
    planTurn,
    reusePlan,
    splitToCome,
    turnLines,
    WorkBlock,
} from "./conversation-steps";

let counter = 0;
const item = (kind: ConvItem["kind"], extra: Partial<ConvItem> = {}): ConvItem => ({
    key: `o${++counter}`,
    rev: 1,
    kind,
    at: counter * 1000,
    ...extra,
});
const text = (value: string, at?: number) => item("text", { text: value, ...(at ? { at } : {}) });
const user = (value: string) => item("user", { text: value });
const tool = (name: string, extra: Partial<ConvToolCall> = {}, at?: number) =>
    item("tool", {
        ...(at ? { at } : {}),
        tool: { name, family: name === "Edit" ? "edit" : name === "Bash" ? "command" : "read", done: true, ...extra },
    });
// A call as Claude Code records it, with the message of the agent it was made in.
const callOf = (msgid: string, extra: Partial<ConvToolCall> = {}) =>
    item("tool", { msgid, tool: { name: "Bash", family: "command", done: true, ...extra } });
const plan = (at: number, ...steps: [string, string][]) =>
    item("plan", { at, plan: steps.map(([text, status]) => ({ text, status })) });
const turn = (items: ConvItem[], extra: Partial<ConvTurn> = {}): ConvTurn => ({
    key: "o0",
    rev: 1,
    start: 1000,
    items,
    ...extra,
});
const work = (blocks: Block[]): WorkBlock[] => blocks.filter((b): b is WorkBlock => b.kind === "work");
const groups = (blocks: Block[]) => work(blocks).filter((b) => b.source === "calls");
const planOf = (blocks: Block[]) => work(blocks).find((b) => b.source === "plan");
const kinds = (blocks: Block[]) => blocks.map((b) => b.kind);
// The blocks as one reads them: the words of a text, how many steps a group holds.
const read = (blocks: Block[]) =>
    blocks.map((b) =>
        b.kind === "text" ? b.items.map((i) => i.text).join(" | ") : b.kind === "work" ? b.steps.length : b.item.kind
    );
const statuses = (block: WorkBlock) => block.steps.map((s) => s.status);

describe("what the agent says among its calls (#3220)", () => {
    const Records = () => [
        user("fix it, and why did it break?"),
        text("It broke because of the date. I read the file, then edit it.", 2000),
        tool("Read", { target: "a.go" }, 3000),
        tool("Read", { target: "b.go" }, 3500),
        text("Found it. Now the edit.", 4000),
        tool("Edit", { target: "a.go", added: 3, removed: 1 }, 5000),
        tool("Bash", { target: "go test" }, 6000),
        text("Done. The tests pass.", 9000),
    ];
    const Read = [
        "user",
        "It broke because of the date. I read the file, then edit it.",
        2,
        "Found it. Now the edit.",
        2,
        "Done. The tests pass.",
    ];

    it("is each text whole at its place, and the calls between two texts are one group", () => {
        const over = planTurn(turn(Records(), { ended: true, end: 9500 }), false);
        expect(read(over.blocks)).toEqual(Read);
        expect(over.idle).toBe(false);
    });

    it("reads the same while the turn goes on as once it is over", () => {
        const records = Records();
        const live = planTurn(turn(records), true).blocks;
        expect(read(live)).toEqual(Read);
        expect(live.map(blockKeyOf)).toEqual(planTurn(turn(records, { ended: true }), false).blocks.map(blockKeyOf));
    });

    it("keeps its block, its kind and its place at every record that comes and when the turn ends", () => {
        const records = [
            ...Records().slice(0, 2),
            item("tool", { tool: { name: "TodoWrite", family: "other", done: true } }),
            plan(2500, ["Edit", "in_progress"]),
            ...Records().slice(2),
        ];
        const placeOf = (blocks: Block[]) =>
            blocks.flatMap((b, i) => (b.kind === "text" ? [`${i} ${b.key} ${b.items.map((x) => x.key)}`] : []));
        let before: string[] = [];
        for (let count = 1; count <= records.length; count++) {
            const now = placeOf(planTurn(turn(records.slice(0, count)), true).blocks);
            expect(now.slice(0, before.length), `after ${count} records`).toEqual(before);
            before = now;
        }
        expect(before).toHaveLength(3);
        expect(placeOf(planTurn(turn(records, { ended: true }), false).blocks)).toEqual(before);
    });

    it("is no step's title: a step is its call, with its time and the lines it changed", () => {
        const [first, second] = groups(planTurn(turn(Records(), { ended: true }), false).blocks);
        const steps = [...first.steps, ...second.steps];
        expect(steps.map((s) => s.title)).toEqual(["", "", "", ""]);
        expect(steps.map((s) => s.items.map((i) => i.tool.target))).toEqual([
            ["a.go"],
            ["b.go"],
            ["a.go"],
            ["go test"],
        ]);
        expect(steps.map((s) => [s.start, s.end])).toEqual([
            [3000, 3500],
            [3500, 4000],
            [5000, 6000],
            [6000, 9000],
        ]);
        expect(second.steps[0]).toMatchObject({ added: 3, removed: 1, status: "done" });
        expect(first.total).toBeUndefined();
    });

    it("joins the text before it when nothing came between them", () => {
        const plan = planTurn(turn([user("hi"), text("Hello."), text("And more.")], { ended: true }), false);
        expect(read(plan.blocks)).toEqual(["user", "Hello. | And more."]);
    });

    it("stands alone in a turn with no call, and the turn says the agent works until it ends", () => {
        const items = [user("hi"), text("Hello.")];
        expect(read(planTurn(turn(items, { ended: true }), false).blocks)).toEqual(["user", "Hello."]);
        const open = planTurn(turn(items), true);
        expect(read(open.blocks)).toEqual(["user", "Hello."]);
        expect(open.idle).toBe(true);
    });

    it("is the turn's answer when no work comes after it", () => {
        const records = Records();
        const textOf = (items: ConvItem[]) =>
            answerOf(planTurn(turn(items, { ended: true }), false).blocks)?.items.map((i) => i.text);
        expect(textOf(records)).toEqual(["Done. The tests pass."]);
        // The agent was stopped at work: what it said before that work is not its answer.
        expect(textOf(records.slice(0, -1))).toBeUndefined();
        // Its plan stands at the end of the turn, and is no work after the answer.
        expect(textOf([user("go"), plan(2000, ["A", "completed"]), tool("Read"), text("There.")])).toEqual(["There."]);
    });
});

describe("a group of calls", () => {
    it("is listed until the agent speaks after it, and then is one line", () => {
        const items = [user("go"), text("First."), tool("Read"), tool("Bash")];
        expect(groups(planTurn(turn(items), true).blocks).map((b) => b.listed)).toEqual([true]);
        const spoken = [...items, text("Then.")];
        expect(groups(planTurn(turn(spoken), true).blocks).map((b) => b.listed)).toEqual([false]);
        const further = [...spoken, tool("Bash")];
        expect(groups(planTurn(turn(further), true).blocks).map((b) => b.listed)).toEqual([false, true]);
        expect(
            groups(planTurn(turn([...further, text("Done.")], { ended: true }), false).blocks).map((b) => b.listed)
        ).toEqual([false, false]);
    });

    it("stays listed in a turn stopped before the agent spoke, and while one of its calls is still being done", () => {
        const stopped = turn([user("go"), text("First."), tool("Read"), tool("Bash")], {
            ended: true,
            interrupted: true,
        });
        expect(groups(planTurn(stopped, false).blocks)[0].listed).toBe(true);
        const running = [user("go"), callOf("m1", { done: false }), callOf("m1"), text("While it runs, I read.")];
        const [block] = groups(planTurn(turn(running), true).blocks);
        expect(statuses(block)).toEqual(["doing", "done"]);
        expect(block.listed).toBe(true);
    });

    it("has its last call in progress while the turn goes on, whether its result came or not", () => {
        for (const done of [true, false]) {
            const plan = planTurn(turn([user("go"), text("Testing."), tool("Read"), tool("Bash", { done })]), true);
            const [block] = groups(plan.blocks);
            expect(statuses(block)).toEqual(["done", "doing"]);
            expect(block.steps[1].end).toBeUndefined();
            expect(plan.idle).toBe(false);
        }
    });

    it("has nothing in progress once the agent has spoken: the turn says it works", () => {
        const plan = planTurn(turn([user("go"), tool("Read"), text("Now I change the code.")]), true);
        expect(statuses(groups(plan.blocks)[0])).toEqual(["done"]);
        expect(plan.idle).toBe(true);
    });

    // #3097: two calls in one message of the agent, a command and a question, each with its own result and answer.
    it("keeps a call that has not ended as being done, while the next one of its message asks", () => {
        const long = callOf("m1", { target: "go test", done: false });
        const ask = callOf("m1", { name: "AskUserQuestion", family: "question", done: false });
        expect(statuses(groups(planTurn(turn([user("go"), long, ask]), true).blocks)[0])).toEqual(["doing", "doing"]);
    });

    // Point 9 of the review of #3102: a call of an earlier message with no result is not "being done" in a live turn.
    it("keeps only the calls of the last message as being done", () => {
        const plan = planTurn(turn([user("go"), callOf("m1", { done: false }), callOf("m2")]), true);
        expect(statuses(groups(plan.blocks)[0])).toEqual(["done", "doing"]);
    });

    it("keeps the calls of Codex with no result since it last spoke as being done, as it names no message", () => {
        const earlier = tool("exec_command", { done: false });
        const first = tool("exec_command", { done: false });
        const plan = planTurn(
            turn([user("go"), earlier, text("Next."), first, tool("exec_command"), tool("exec_command")]),
            true
        );
        expect(groups(plan.blocks).map(statuses)).toEqual([["done"], ["doing", "done", "doing"]]);
    });

    it("stops its last call in an interrupted turn", () => {
        const items = [user("go"), text("Testing."), tool("Read"), tool("Bash")];
        const plan = planTurn(turn(items, { ended: true, interrupted: true }), false);
        expect(statuses(groups(plan.blocks)[0])).toEqual(["done", "stopped"]);
        // Stopped as it wrote: no call was.
        const wrote = planTurn(turn([...items, text("So I")], { ended: true, interrupted: true }), false);
        expect(statuses(groups(wrote.blocks)[0])).toEqual(["done", "done"]);
    });
});

describe("the other records of a turn", () => {
    it("say the agent works when nothing in the turn says what it does", () => {
        expect(planTurn(turn([user("go")]), true).idle).toBe(true);
        expect(planTurn(turn([user("go")], { ended: true }), false).idle).toBe(false);
    });

    it("leave the word to the step in progress when a message waits under it (#3159)", () => {
        const plan = planTurn(
            turn([user("go"), text("Testing."), tool("Bash", { done: false }), item("queued", { text: "and also" })]),
            true
        );
        expect(kinds(plan.blocks)).toEqual(["message", "text", "work", "message"]);
        expect(statuses(groups(plan.blocks)[0])).toEqual(["doing"]);
        expect(plan.idle).toBe(false);
    });

    it("end the work above a message the agent took, and say it works under that message (#3159)", () => {
        const plan = planTurn(turn([user("go"), text("Testing."), tool("Bash"), user("and also the total")]), true);
        expect(kinds(plan.blocks)).toEqual(["message", "text", "work", "message"]);
        expect(statuses(groups(plan.blocks)[0])).toEqual(["done"]);
        expect(plan.idle).toBe(true);
    });

    it("split the calls at a message the developer typed while the agent worked", () => {
        const plan = planTurn(
            turn([user("go"), text("First."), tool("Read"), user("and also"), tool("Bash"), tool("Bash")]),
            true
        );
        expect(read(plan.blocks)).toEqual(["user", "First.", 1, "user", 2]);
        expect(groups(plan.blocks).map(statuses)).toEqual([["done"], ["done", "doing"]]);
    });

    it("leave a compaction, a clear and what the terminal shows where they stand", () => {
        const plan = planTurn(
            turn([item("compact"), item("unknown", { count: 2 }), item("clear")], { ended: true }),
            false
        );
        expect(kinds(plan.blocks)).toEqual(["note", "note", "note"]);
    });
});

describe("the agent's plan", () => {
    const todo = (a: string, b: string, c: string): [string, string][] => [
        ["Read the code", a],
        ["Rename the greeting", b],
        ["Add a test", c],
    ];
    const Items = () => [
        user("rename it"),
        text("I will do this in three steps."),
        tool("TodoWrite"),
        plan(2000, ...todo("in_progress", "pending", "pending")),
        tool("Read", { target: "a.go" }),
        tool("TodoWrite"),
        plan(5000, ...todo("completed", "in_progress", "pending")),
        text("The greeting is in two places."),
        tool("Edit", { added: 3, removed: 1 }),
        tool("TodoWrite"),
        plan(8000, ...todo("completed", "completed", "in_progress")),
        tool("Bash", { target: "go test" }),
        tool("TodoWrite"),
        plan(13000, ...todo("completed", "completed", "completed")),
        text("Renamed it."),
    ];
    const over = () => planTurn(turn(Items(), { ended: true }), false);

    it("is one list at the end of the turn, in the plan's words, with the state of its last snapshot", () => {
        const { blocks } = over();
        expect(read(blocks)).toEqual([
            "user",
            "I will do this in three steps.",
            1,
            "The greeting is in two places.",
            2,
            "Renamed it.",
            3,
        ]);
        const block = blocks[blocks.length - 1] as WorkBlock;
        expect(block).toMatchObject({ source: "plan", done: 3, total: 3, listed: true });
        expect(block.steps.map((s) => [s.title, s.status])).toEqual([
            ["Read the code", "done"],
            ["Rename the greeting", "done"],
            ["Add a test", "done"],
        ]);
    });

    it("leaves the work to the groups, and the calls that keep it to none", () => {
        const { blocks } = over();
        expect(planOf(blocks).steps.flatMap((s) => s.items)).toEqual([]);
        expect(groups(blocks).map((b) => b.steps.map((s) => s.items[0].tool.name))).toEqual([
            ["Read"],
            ["Edit", "Bash"],
        ]);
    });

    // FR-CONV-004: Codex keeps its plan with update_plan, which the session also records as a plan: its call is no work.
    it("is read the same from the plan tool of another agent", () => {
        const { blocks } = planTurn(
            turn(
                [
                    user("rename it"),
                    text("I read it first."),
                    tool("update_plan"),
                    plan(2000, ...todo("in_progress", "pending", "pending")),
                    tool("exec_command", { target: "go test" }),
                    tool("update_plan"),
                    plan(5000, ...todo("completed", "in_progress", "pending")),
                    text("Renamed it."),
                ],
                { ended: true }
            ),
            false
        );
        expect(read(blocks)).toEqual(["user", "I read it first.", 1, "Renamed it.", 3]);
        expect(groups(blocks)[0].steps[0].items[0].tool.name).toBe("exec_command");
    });

    it("stays over the messages that wait for the agent", () => {
        const items = [user("go"), plan(2000, ["A", "in_progress"]), tool("Read"), item("queued"), item("queued")];
        const { blocks } = planTurn(turn(items), true);
        expect(blocks.map((b) => (b.kind === "work" ? b.source : b.kind))).toEqual([
            "message",
            "calls",
            "plan",
            "message",
            "message",
        ]);
    });

    it("times a step by the snapshots that began and ended it", () => {
        expect(planOf(over().blocks).steps.map((s) => [s.start, s.end])).toEqual([
            [2000, 5000],
            [5000, 8000],
            [8000, 13000],
        ]);
    });

    it("shows the steps to come, the one in progress and the ones done, which says the agent works, also as it writes", () => {
        const live = planTurn(turn(Items().slice(0, 8)), true);
        expect(read(live.blocks).slice(-2)).toEqual(["The greeting is in two places.", 3]);
        const block = planOf(live.blocks);
        expect(statuses(block)).toEqual(["done", "doing", "todo"]);
        expect(block).toMatchObject({ done: 1, total: 3 });
        expect(block.steps[2].start).toBeUndefined();
        expect(block.steps[2].end).toBeUndefined();
        expect(live.idle).toBe(false);
    });

    it("counts steps not done as left, in a turn that ended before them", () => {
        const items = [
            user("go"),
            plan(2000, ["A", "completed"], ["B", "in_progress"], ["C", "pending"]),
            tool("Read"),
        ];
        expect(statuses(planOf(planTurn(turn(items, { ended: true }), false).blocks))).toEqual([
            "done",
            "left",
            "left",
        ]);
        const stopped = planTurn(turn(items, { ended: true, interrupted: true }), false);
        expect(statuses(planOf(stopped.blocks))).toEqual(["done", "stopped", "left"]);
    });

    it("folds what comes after the first two of more than four steps to come", () => {
        const many: [string, string][] = [
            ["Now", "in_progress"],
            ...["a", "b", "c", "d", "e"].map((x): [string, string] => [x, "pending"]),
        ];
        const block = planOf(planTurn(turn([user("go"), plan(2000, ...many), tool("Read")]), true).blocks);
        const { listed, folded } = splitToCome(block.steps);
        expect(listed.map((s) => s.title)).toEqual(["Now", "a", "b"]);
        expect(folded.map((s) => s.title)).toEqual(["c", "d", "e"]);
        // Four are listed whole.
        const four = splitToCome(block.steps.slice(0, 5));
        expect(four.folded).toHaveLength(0);
        expect(four.listed).toHaveLength(5);
    });

    it("is not drawn for an empty snapshot", () => {
        const { blocks } = planTurn(
            turn([user("go"), item("plan", { plan: [] }), text("Hello.")], { ended: true }),
            false
        );
        expect(kinds(blocks)).toEqual(["message", "text"]);
    });

    // A snapshot holds the steps the turn changed, and not where each stands in the whole plan.
    it("tells a step by its text and not by its place, so the same step is the same wherever a snapshot lists it", () => {
        const items = [
            user("go"),
            plan(2000, ["B", "in_progress"]),
            tool("Read"),
            plan(5000, ["B", "completed"], ["D", "in_progress"]),
            tool("Edit", { added: 2 }),
            plan(8000, ["A", "in_progress"], ["B", "completed"], ["D", "completed"]),
            tool("Bash"),
        ];
        const block = planOf(planTurn(turn(items), true).blocks);
        expect(block.steps.map((s) => [s.title, s.status, s.key])).toEqual([
            ["A", "doing", "plan:0:A"],
            ["B", "done", "plan:0:B"],
            ["D", "done", "plan:0:D"],
        ]);
        expect(block.steps[1]).toMatchObject({ start: 2000, end: 5000 });
        expect(block.steps[2]).toMatchObject({ start: 5000, end: 8000 });
        expect(block.steps[0].start).toBe(8000);
    });

    it("gives two steps of the same text a key each, and keeps a step's key when a step is added before it", () => {
        const stepsOf = (...snapshots: ConvItem[]) =>
            planOf(planTurn(turn([user("go"), ...snapshots]), true).blocks).steps;
        expect(stepsOf(plan(2000, ["Same", "completed"], ["Same", "pending"])).map((s) => s.key)).toEqual([
            "plan:0:Same",
            "plan:1:Same",
        ]);
        const first = plan(2000, ["Last", "pending"]);
        const after = stepsOf(first, plan(3000, ["New", "pending"], ["Last", "pending"]));
        expect(after.find((s) => s.title === "Last").key).toBe(stepsOf(first)[0].key);
    });
});

describe("what a turn changed", () => {
    it("lists files with their diffs, the lines added and removed, and counts the calls past the diffs kept", () => {
        const a = tool("Edit", {
            added: 2,
            removed: 1,
            edits: [
                { path: "a.go", kind: "update", added: 2, removed: 1, diff: "@@ -1 +1,2 @@\n-x\n+y\n+z\n" },
                { path: "b.go", kind: "add", added: 1, diff: "@@ -0,0 +1 @@\n+q\n" },
            ],
        });
        const b = tool("Edit", {
            added: 5,
            removed: 0,
            edits: [{ path: "a.go", added: 5, diff: "@@ -3 +3,5 @@\n+1\n" }],
        });
        const c = tool("Bash", { added: 40, removed: 4 });
        const t = turn([user("go"), a, b, c], { ended: true });
        expect(turnLines(t)).toEqual({ added: 47, removed: 5 });
        const files = changesOf(t);
        expect(files.map((f) => [f.path, f.added, f.removed, f.created, f.edits.length])).toEqual([
            ["a.go", 7, 1, false, 2],
            ["b.go", 1, 0, true, 1],
        ]);
    });

    it("counts the files a call changed past the ones whose diff it keeps, as its totals do", () => {
        const edits = Array.from({ length: 8 }, (_, i) => ({
            path: `f${i}.go`,
            added: 1,
            removed: 1,
            diff: "@@ -1 +1 @@\n-a\n+b\n",
        }));
        const bulk = tool("Bash", { added: 11, removed: 11, files: 11, edits });
        const one = tool("Edit", {
            added: 1,
            files: 1,
            edits: [{ path: "g.go", added: 1, diff: "@@ -1 +1 @@\n+x\n" }],
        });
        const t = turn([user("go"), bulk, one], { ended: true });
        expect(changesOf(t)).toHaveLength(9);
        expect(filesPastKept(t)).toBe(3);
        expect(filesPastKept(turn([user("go"), one]))).toBe(0);
        expect(filesPastKept(turn([user("go")]))).toBe(0);
    });
});

describe("what a turn's plan keeps of the one drawn before it", () => {
    // Three hundred texts, each with its calls: what a long turn holds.
    const long = Array.from({ length: 300 }, (_, i) => [text(`Part ${i}.`), tool("Read"), tool("Edit")]).flat();
    const base = [user("go"), plan(2000, ["A", "completed"], ["B", "in_progress"]), ...long];
    const grown = (held: Block[], ...more: ConvItem[]) => {
        const next = reusePlan(planTurn(turn([...base, ...more]), true), { blocks: held, idle: false }).blocks;
        const before = new Set<unknown>(held);
        return next.filter((block) => !before.has(block)).map((b) => (b.kind === "work" ? b.source : b.kind));
    };

    it("is the same plan when nothing changed", () => {
        const held = planTurn(turn(base), true);
        expect(reusePlan(planTurn(turn(base), true), held)).toBe(held);
        const fresh = planTurn(turn(base), true);
        expect(reusePlan(fresh, undefined)).toBe(fresh);
    });

    it("is all but the last group when one more record comes, however long the turn is", () => {
        const held = planTurn(turn(base), true).blocks;
        expect(held.length).toBeGreaterThan(600);
        // One more call goes on with the last group, and a text ends it: no other text, group or message is drawn again.
        expect(grown(held, tool("Bash"))).toEqual(["calls"]);
        expect(grown(held, text("So."))).toEqual(["calls", "text"]);
        expect(grown(held, item("queued", { text: "and also" }))).toEqual(["message"]);
    });

    it("is every step that did not change, and not the one whose status or time did", () => {
        const held = planTurn(turn(base), true);
        const next = reusePlan(planTurn(turn([...base, tool("Bash")]), true), held);
        const lastOf = (blocks: Block[]) => groups(blocks)[groups(blocks).length - 1].steps;
        expect(lastOf(next.blocks)).toHaveLength(3);
        expect(lastOf(next.blocks)[0]).toBe(lastOf(held.blocks)[0]);
        expect(lastOf(next.blocks)[1]).not.toBe(lastOf(held.blocks)[1]);
        const ended = reusePlan(planTurn(turn(base, { ended: true }), false), held);
        expect(planOf(ended.blocks).steps[0]).toBe(planOf(held.blocks).steps[0]);
        expect(planOf(ended.blocks).steps[1].status).toBe("left");
    });

    it("is a new group when the agent's words fold it", () => {
        const items = [user("go"), tool("Read"), tool("Read")];
        // Its last call ends with the turn, at no later time: only whether it is listed changes.
        const held = planTurn(turn([...items, user("more")]), true);
        const next = reusePlan(planTurn(turn([...items, user("more"), text("Yes.")]), true), held);
        expect([groups(held.blocks)[0].listed, groups(next.blocks)[0].listed]).toEqual([true, false]);
    });

    it("plans a turn as it is held once, whoever asks", () => {
        const t = turn(base);
        expect(plannedTurn(t, true)).toBe(plannedTurn(t, true));
        expect(plannedTurn(t, false)).not.toBe(plannedTurn(t, true));
        expect(plannedTurn(t, false).blocks.length).toBeGreaterThan(0);
    });
});
