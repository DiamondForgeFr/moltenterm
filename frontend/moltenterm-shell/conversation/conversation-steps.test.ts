// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The steps of a turn (FR-CONV-002, #3069, AC-2, AC-9): from the agent's plan when it keeps one, from what it says between
// its calls when it does not, and the answer that ends them.

import { describe, expect, it } from "vitest";
import type { ConvItem, ConvToolCall, ConvTurn } from "./conversation-model";
import {
    Block,
    changesOf,
    detailOf,
    filesPastKept,
    plannedTurn,
    planTurn,
    restAfterTitle,
    reusePlan,
    splitToCome,
    stepCount,
    TitleMaxChars,
    titleOf,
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
const kinds = (blocks: Block[]) => blocks.map((b) => b.kind);

describe("the title of a step", () => {
    it("is the first sentence of what the agent said, with no Markdown mark", () => {
        expect(titleOf("I will read the file first. Then I will **edit** it.")).toBe("I will read the file first");
        expect(titleOf("Now the tests:\n\n```\ngo test\n```")).toBe("Now the tests");
        expect(titleOf("## Looking at [the parser](https://example.com/p)")).toBe("Looking at the parser");
        expect(titleOf("- `hello.go` first")).toBe("hello.go first");
        expect(titleOf("```go\nx\n```\nafter")).toBe("after");
        expect(titleOf("")).toBe("");
    });

    it("is cut at a word to at most the length a row holds", () => {
        const long = `${"word ".repeat(40)}end`;
        const title = titleOf(long);
        expect(Array.from(title).length).toBeLessThanOrEqual(TitleMaxChars);
        expect(title.endsWith("…")).toBe(true);
        expect(title).not.toMatch(/\s…$/);
    });
});

describe("steps read from what the agent says", () => {
    const edit = tool("Edit", { added: 3, removed: 1, path: "a.go" });

    it("start at what the agent says before its calls, and end with the answer after the last call", () => {
        const plan = planTurn(
            turn(
                [
                    user("fix it"),
                    text("I will read the file. Then edit it.", 2000),
                    tool("Read", { target: "a.go" }, 3000),
                    text("Now the edit.", 4000),
                    edit,
                    tool("Bash", { target: "go test" }, 6000),
                    text("Done. The tests pass.", 9000),
                ],
                { ended: true, end: 9500 }
            ),
            false
        );
        expect(kinds(plan.blocks)).toEqual(["message", "work", "answer"]);
        const [block] = work(plan.blocks);
        expect(block.source).toBe("narration");
        expect(block.steps.map((s) => s.title)).toEqual(["I will read the file", "Now the edit"]);
        expect(block.steps.map((s) => s.status)).toEqual(["done", "done"]);
        expect(block.steps[1]).toMatchObject({ added: 3, removed: 1 });
        expect(block.steps[0].items).toHaveLength(2);
        expect(block.steps[1].items.map((i) => i.kind)).toEqual(["text", "tool", "tool"]);
        // No plan, no total and no steps to come.
        expect(block.total).toBeUndefined();
        expect(block.steps.some((s) => s.status === "todo")).toBe(false);
        expect(block.done).toBe(2);
        expect(stepCount(plan.blocks)).toEqual({ done: 2, total: undefined, count: 2 });
        expect(block.steps[0]).toMatchObject({ start: 2000, end: 4000 });
        expect(block.ms).toBe(9000 - 2000);
        const answer = plan.blocks[2];
        expect(answer.kind === "answer" && answer.items.map((i) => i.text)).toEqual(["Done. The tests pass."]);
        expect(plan.idle).toBe(false);
    });

    // #3097: two calls in one message of the agent, a command and a question, each with its own result and answer.
    it("make each call of one message of the agent a step of its own", () => {
        const ls = item("tool", {
            msgid: "msg_1",
            tool: { name: "Bash", family: "command", target: "ls", done: true, result: "main.go" },
        });
        const ask = item("tool", {
            msgid: "msg_1",
            tool: {
                name: "AskUserQuestion",
                family: "question",
                done: true,
                asked: [{ question: "Which file do I open?", answer: "main.go", answered: true }],
            },
        });
        const plan = planTurn(
            turn([user("go"), text("I list them first."), ls, ask, text("I open main.go.")], { ended: true }),
            false
        );
        const [block] = work(plan.blocks);
        expect(block.steps).toHaveLength(2);
        expect(block.steps[0].title).toBe("I list them first");
        expect(block.steps[0].items).toEqual([expect.objectContaining({ kind: "text" }), ls]);
        expect(block.steps[1].titleTool).toBe(ask);
        expect(block.steps[1].items).toEqual([ask]);
        // Calls of messages of their own, one after the other, stay the step the agent's words named.
        const read = item("tool", {
            msgid: "msg_2",
            tool: { name: "Read", family: "read", target: "a.go", done: true },
        });
        const edit = item("tool", {
            msgid: "msg_3",
            tool: { name: "Edit", family: "edit", target: "a.go", done: true },
        });
        const apart = planTurn(
            turn([user("go"), text("I fix it."), read, edit, text("Done.")], { ended: true }),
            false
        );
        expect(work(apart.blocks)[0].steps).toHaveLength(1);
    });

    it("keep a call of one message that has not ended as being done, while the next one asks", () => {
        const long = item("tool", {
            msgid: "msg_4",
            tool: { name: "Bash", family: "command", target: "go test", done: false },
        });
        const ask = item("tool", {
            msgid: "msg_4",
            tool: { name: "AskUserQuestion", family: "question", done: false },
        });
        const plan = planTurn(turn([user("go"), long, ask]), true);
        expect(work(plan.blocks)[0].steps.map((s) => s.status)).toEqual(["doing", "doing"]);
    });

    // Point 9 of the review of #3102: a call of an earlier message with no result is not "being done" in a live turn.
    it("keep only the calls of the last message as being done", () => {
        const earlier = item("tool", {
            msgid: "msg_5",
            tool: { name: "Read", family: "read", target: "a.go", done: false },
        });
        const now = item("tool", {
            msgid: "msg_6",
            tool: { name: "Bash", family: "command", target: "ls", done: true },
        });
        const plan = planTurn(turn([user("go"), text("I read it."), earlier, text("Now the list."), now]), true);
        expect(work(plan.blocks)[0].steps.map((s) => s.status)).toEqual(["done", "doing"]);
    });

    it("name a step by its call when the agent said nothing before it", () => {
        const read = tool("Read", { target: "a.go" });
        const plan = planTurn(turn([user("go"), read, text("Done.")], { ended: true }), false);
        const [block] = work(plan.blocks);
        expect(block.steps).toHaveLength(1);
        expect(block.steps[0].title).toBe("");
        expect(block.steps[0].titleTool).toBe(read);
    });

    it("make the text of a turn with no call its answer, with no step", () => {
        const plan = planTurn(turn([user("hi"), text("Hello.")], { ended: true }), false);
        expect(kinds(plan.blocks)).toEqual(["message", "answer"]);
        const open = planTurn(turn([user("hi"), text("Hello, I")]), true);
        expect(kinds(open.blocks)).toEqual(["message", "answer"]);
        expect(open.idle).toBe(true);
    });

    it("keep the step in progress where the answer will be written while the turn goes on", () => {
        const items = [
            user("go"),
            text("Reading first.", 2000),
            tool("Read", {}, 3000),
            text("Now I change the code.", 4000),
        ];
        const plan = planTurn(turn(items), true);
        expect(kinds(plan.blocks)).toEqual(["message", "work"]);
        const [block] = work(plan.blocks);
        expect(block.steps.map((s) => [s.title, s.status])).toEqual([
            ["Reading first", "done"],
            ["Now I change the code", "doing"],
        ]);
        expect(block.steps[1].start).toBe(4000);
        expect(block.steps[1].end).toBeUndefined();
        expect(block.ms).toBeUndefined();
        expect(plan.idle).toBe(false);
        // The same text is the answer once the turn is over.
        const over = planTurn(turn(items, { ended: true }), false);
        expect(kinds(over.blocks)).toEqual(["message", "work", "answer"]);
    });

    it("keep a running call in the step in progress", () => {
        const plan = planTurn(turn([user("go"), text("Testing."), tool("Bash", { done: false })]), true);
        const [block] = work(plan.blocks);
        expect(block.steps).toHaveLength(1);
        expect(block.steps[0].status).toBe("doing");
    });

    it("say the agent works when nothing in the turn says what it does", () => {
        expect(planTurn(turn([user("go")]), true).idle).toBe(true);
        expect(planTurn(turn([user("go")], { ended: true }), false).idle).toBe(false);
    });

    it("leave the word to the step in progress when a message waits under it (#3159)", () => {
        const plan = planTurn(
            turn([user("go"), text("Testing."), tool("Bash", { done: false }), item("queued", { text: "and also" })]),
            true
        );
        expect(kinds(plan.blocks)).toEqual(["message", "work", "message"]);
        expect(work(plan.blocks)[0].steps[0].status).toBe("doing");
        expect(plan.idle).toBe(false);
    });

    it("end the work above a message the agent took, and say it works under that message (#3159)", () => {
        const plan = planTurn(turn([user("go"), text("Testing."), tool("Bash"), user("and also the total")]), true);
        expect(kinds(plan.blocks)).toEqual(["message", "work", "message"]);
        expect(work(plan.blocks)[0].steps.map((s) => s.status)).toEqual(["done"]);
        expect(plan.idle).toBe(true);
    });

    it("stop the last step of an interrupted turn", () => {
        const plan = planTurn(
            turn([user("go"), text("Testing."), tool("Bash")], { ended: true, interrupted: true }),
            false
        );
        expect(work(plan.blocks)[0].steps[0].status).toBe("stopped");
    });

    it("split at a message the developer typed while the agent worked", () => {
        const plan = planTurn(
            turn([
                user("go"),
                text("First."),
                tool("Read"),
                item("queued", { text: "and also" }),
                text("Then."),
                tool("Bash"),
            ]),
            true
        );
        expect(kinds(plan.blocks)).toEqual(["message", "work", "message", "work"]);
        const works = work(plan.blocks);
        expect(works[0].steps[0].status).toBe("done");
        expect(works[1].steps[0].status).toBe("doing");
    });

    it("leave a compaction, a clear and what the terminal shows where they stand", () => {
        const plan = planTurn(
            turn([item("compact"), item("unknown", { count: 2 }), item("clear")], { ended: true }),
            false
        );
        expect(kinds(plan.blocks)).toEqual(["note", "note", "note"]);
    });
});

describe("steps read from the agent's plan", () => {
    const todo = (a: string, b: string, c: string): [string, string][] => [
        ["Read the code", a],
        ["Rename the greeting", b],
        ["Add a test", c],
    ];
    const build = (ended: boolean, upTo = 4) => {
        const read = tool("Read", { target: "a.go" });
        const edit = tool("Edit", { added: 3, removed: 1, path: "a.go" });
        const planTool = tool("TodoWrite");
        const items = [
            user("rename it"),
            text("I will do this in three steps."),
            planTool,
            plan(2000, ...todo("in_progress", "pending", "pending")),
            read,
            tool("TodoWrite"),
            plan(5000, ...todo("completed", "in_progress", "pending")),
            edit,
            tool("TodoWrite"),
            plan(8000, ...todo("completed", "completed", "in_progress")),
            tool("Bash", { target: "go test" }),
            tool("TodoWrite"),
            plan(13000, ...todo("completed", "completed", "completed")),
            text("Renamed it."),
        ].slice(0, upTo === 4 ? undefined : upTo);
        return planTurn(turn(items, { ended, start: 1000 }), !ended);
    };

    it("make a step of each task, in the plan's words, with the state of its last snapshot", () => {
        const [block] = work(build(true).blocks);
        expect(block.source).toBe("plan");
        expect(block.steps.map((s) => [s.title, s.status])).toEqual([
            ["Read the code", "done"],
            ["Rename the greeting", "done"],
            ["Add a test", "done"],
        ]);
        expect(block.done).toBe(3);
        expect(block.total).toBe(3);
        expect(stepCount(build(true).blocks)).toEqual({ done: 3, total: 3, count: 3 });
    });

    it("give a step the work done while it was the one in progress, and the calls that keep the plan to none", () => {
        const [block] = work(build(true).blocks);
        // What came before the first snapshot and the calls of the first step are the first step's.
        expect(block.steps[0].items.map((i) => i.kind)).toEqual(["text", "tool"]);
        expect(block.steps[0].items.some((i) => i.tool?.name === "TodoWrite")).toBe(false);
        expect(block.steps[1].items.map((i) => i.tool?.name)).toEqual(["Edit"]);
        expect(block.steps[1]).toMatchObject({ added: 3, removed: 1 });
        expect(block.steps[2].items.map((i) => i.tool?.name)).toEqual(["Bash"]);
    });

    // FR-CONV-004: Codex keeps its plan with update_plan, which the session also records as a plan: its call is no work of a step.
    it("keep the plan of another agent's plan tool out of the steps too", () => {
        const items = [
            user("rename it"),
            tool("update_plan"),
            plan(2000, ...todo("in_progress", "pending", "pending")),
            tool("exec_command", { target: "go test" }),
            tool("update_plan"),
            plan(5000, ...todo("completed", "in_progress", "pending")),
            text("Renamed it."),
        ];
        const [block] = work(planTurn(turn(items, { ended: true, start: 1000 }), false).blocks);
        expect(block.source).toBe("plan");
        const names = block.steps.flatMap((s) => s.items.map((i) => i.tool?.name));
        expect(names).toEqual(["exec_command"]);
    });

    it("time a step by the snapshots that began and ended it", () => {
        const [block] = work(build(true).blocks);
        expect(block.steps.map((s) => [s.start, s.end])).toEqual([
            [2000, 5000],
            [5000, 8000],
            [8000, 13000],
        ]);
    });

    it("show the steps to come, the one in progress and the ones done while the turn goes on", () => {
        const live = build(false, 7);
        const [block] = work(live.blocks);
        expect(block.steps.map((s) => s.status)).toEqual(["done", "doing", "todo"]);
        expect(block.done).toBe(1);
        expect(block.total).toBe(3);
        expect(block.steps[2].start).toBeUndefined();
        expect(block.steps[2].end).toBeUndefined();
        expect(live.idle).toBe(false);
    });

    it("count steps not done as left, in a turn that ended before them", () => {
        const items = [
            user("go"),
            plan(2000, ["A", "completed"], ["B", "in_progress"], ["C", "pending"]),
            tool("Read"),
        ];
        const [block] = work(planTurn(turn(items, { ended: true }), false).blocks);
        expect(block.steps.map((s) => s.status)).toEqual(["done", "left", "left"]);
        const stopped = work(planTurn(turn(items, { ended: true, interrupted: true }), false).blocks)[0];
        expect(stopped.steps.map((s) => s.status)).toEqual(["done", "stopped", "left"]);
    });

    it("fold what comes after the first two of more than four steps to come", () => {
        const many: [string, string][] = [
            ["Now", "in_progress"],
            ...["a", "b", "c", "d", "e"].map((x): [string, string] => [x, "pending"]),
        ];
        const [block] = work(planTurn(turn([user("go"), plan(2000, ...many), tool("Read")]), true).blocks);
        const { listed, folded } = splitToCome(block.steps);
        expect(listed.map((s) => s.title)).toEqual(["Now", "a", "b"]);
        expect(folded.map((s) => s.title)).toEqual(["c", "d", "e"]);
        // Four are listed whole.
        const four = splitToCome(block.steps.slice(0, 5));
        expect(four.folded).toHaveLength(0);
        expect(four.listed).toHaveLength(5);
    });

    it("ignore an empty snapshot", () => {
        const plan0 = item("plan", { plan: [] });
        const plan = planTurn(turn([user("go"), plan0, text("Hello.")], { ended: true }), false);
        expect(kinds(plan.blocks)).toEqual(["message", "answer"]);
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

describe("the steps of a plan whose snapshots hold the steps the turn changed", () => {
    it("tell a step by its text and not by its place, so the same step is the same wherever a snapshot lists it", () => {
        const items = [
            user("go"),
            plan(2000, ["B", "in_progress"]),
            tool("Read"),
            plan(5000, ["B", "completed"], ["D", "in_progress"]),
            tool("Edit", { added: 2 }),
            plan(8000, ["A", "in_progress"], ["B", "completed"], ["D", "completed"]),
            tool("Bash"),
        ];
        const [block] = work(planTurn(turn(items), true).blocks);
        expect(block.steps.map((s) => [s.title, s.status, s.key])).toEqual([
            ["A", "doing", "plan:0:A"],
            ["B", "done", "plan:0:B"],
            ["D", "done", "plan:0:D"],
        ]);
        expect(block.steps[1]).toMatchObject({ start: 2000, end: 5000 });
        expect(block.steps[2]).toMatchObject({ start: 5000, end: 8000 });
        expect(block.steps[0].start).toBe(8000);
        expect(block.steps[1].items.map((i) => i.tool?.name)).toEqual(["Read"]);
        expect(block.steps[2].items.map((i) => i.tool?.name)).toEqual(["Edit"]);
        expect(block.steps[0].items.map((i) => i.tool?.name)).toEqual(["Bash"]);
    });

    it("give two steps of the same text a key each, and keep a step's key when a step is added before it", () => {
        const first = work(
            planTurn(turn([user("go"), plan(2000, ["Same", "completed"], ["Same", "pending"])]), true).blocks
        )[0];
        expect(first.steps.map((s) => s.key)).toEqual(["plan:0:Same", "plan:1:Same"]);
        const before = work(planTurn(turn([user("go"), plan(2000, ["Last", "pending"])]), true).blocks)[0];
        const after = work(
            planTurn(
                turn([
                    user("go"),
                    plan(2000, ["Last", "pending"]),
                    plan(3000, ["New", "pending"], ["Last", "pending"]),
                ]),
                true
            ).blocks
        )[0];
        expect(after.steps.find((s) => s.title === "Last").key).toBe(before.steps[0].key);
    });
});

describe("what a turn's plan keeps of the one drawn before it", () => {
    const items = () => [
        user("go"),
        plan(2000, ["A", "completed"], ["B", "in_progress"], ["C", "pending"]),
        tool("Read"),
        text("Done reading."),
    ];

    it("is the same plan when nothing changed, and the same blocks and steps for what did not change", () => {
        const base = items();
        const held = planTurn(turn(base), true);
        expect(reusePlan(planTurn(turn(base), true), held)).toBe(held);
        // One more call, for the step in progress: the other steps are the same objects, and the one that changed is new.
        const next = reusePlan(planTurn(turn([...base, tool("Edit", { added: 1 })]), true), held);
        expect(next).not.toBe(held);
        expect(next.blocks[0]).toBe(held.blocks[0]);
        const [before] = work(held.blocks);
        const [after] = work(next.blocks);
        expect(after.steps[0]).toBe(before.steps[0]);
        expect(after.steps[2]).toBe(before.steps[2]);
        expect(after.steps[1]).not.toBe(before.steps[1]);
        expect(after.steps[1].items).toHaveLength(before.steps[1].items.length + 1);
    });

    it("is the new plan when a step's status or time changed, and when there is nothing before it", () => {
        const base = items();
        const held = planTurn(turn(base), true);
        const ended = reusePlan(planTurn(turn(base, { ended: true }), false), held);
        const [before] = work(held.blocks);
        const [after] = work(ended.blocks);
        expect(after.steps[1]).not.toBe(before.steps[1]);
        expect(after.steps[1].status).toBe("left");
        const fresh = planTurn(turn(base), true);
        expect(reusePlan(fresh, undefined)).toBe(fresh);
    });

    it("plans a turn as it is held once, whoever asks", () => {
        const t = turn(items());
        expect(plannedTurn(t, true)).toBe(plannedTurn(t, true));
        expect(plannedTurn(t, false)).not.toBe(plannedTurn(t, true));
        expect(plannedTurn(t, false).blocks.length).toBeGreaterThan(0);
    });
});

describe("the detail of a step read from what the agent says", () => {
    it("shows what a text says beyond its title, which the line of the step already says", () => {
        expect(restAfterTitle("I read the file first. Then I change it.", "I read the file first")).toBe(
            "Then I change it."
        );
        expect(restAfterTitle("Now the edit.", "Now the edit")).toBe("");
        expect(restAfterTitle("Now the tests:\n\n```\ngo test\n```", "Now the tests")).toBe("```\ngo test\n```");
        expect(restAfterTitle("**Done.** Now the tests pass", "Done")).toBe("Now the tests pass");
        expect(restAfterTitle("Looking at it. **Next** is the parser.\nMore.", "Looking at it")).toBe(
            "**Next** is the parser.\nMore."
        );
        expect(restAfterTitle("- `hello.go` first", "hello.go first")).toBe("");
        expect(
            restAfterTitle(
                "## Looking at [the parser](https://example.com/p) now. Then more",
                "Looking at the parser now"
            )
        ).toBe("Then more");
    });

    it("keeps the text whole when its title is not the start of it", () => {
        const long = `${"word ".repeat(40)}end. After`;
        expect(restAfterTitle(long, titleOf(long))).toBeNull();
        expect(restAfterTitle("```go\nx\n```\nafter", "after")).toBeNull();
        expect(restAfterTitle("Hello there. More", "Something else")).toBeNull();
        expect(restAfterTitle("Hello", "")).toBeNull();
    });

    const narrated = (say: string) => {
        const read = tool("Read", { target: "a.go" });
        const [block] = work(
            planTurn(turn([user("go"), text(say, 2000), read, text("Then the answer.")], { ended: true }), false).blocks
        );
        return block.steps[0];
    };

    it("leaves out of the unfolded step the first text that is only its title, and shortens one that says more", () => {
        const only = narrated("Reading the file.");
        expect(only.items).toHaveLength(2);
        expect(detailOf(only).map((i) => i.kind)).toEqual(["tool"]);
        const more = narrated("Reading the file. It is short.");
        const detail = detailOf(more);
        expect(detail.map((i) => i.kind)).toEqual(["text", "tool"]);
        expect(detail[0].text).toBe("It is short.");
        expect(detail[0].key).toBe(more.items[0].key);
        // The text itself is not changed, and what is left of it is the same object while it does not change.
        expect(more.items[0].text).toBe("Reading the file. It is short.");
        expect(detailOf(more)[0]).toBe(detail[0]);
    });

    it("does not touch the items of a step of the agent's plan, whose title is the plan's own words", () => {
        const items = [
            user("go"),
            plan(2000, ["Read the code", "in_progress"]),
            text("Read the code. Then more.", 2500),
        ];
        const [block] = work(planTurn(turn(items), true).blocks);
        expect(detailOf(block.steps[0])).toBe(block.steps[0].items);
    });
});
