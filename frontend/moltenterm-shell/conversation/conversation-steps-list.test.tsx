// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The three states of a turn's list of steps (#3184): folded into its count, the last five under a line that counts the ones
// before them, or all of them. What shows is a pure function of the steps and of what is unfolded; what stays in place on
// screen is chosen here from positions that are given, and was measured in a browser on the preview server, a unit run having
// no layout.

import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { I18nModel } from "../i18n/i18n";
import { ConversationEnvContext } from "./conversation-env";
import { allFoldOf, listFoldOf, makeFoldStore, setFoldIn, stepFoldOf } from "./conversation-folds";
import type { ConvItem, ConvToolCall, ConvTurn } from "./conversation-model";
import { StepView, WorkView } from "./conversation-step";
import {
    LastShown,
    plannedTurn,
    reusePlan,
    Step,
    stepMs,
    stepsBefore,
    StepStatus,
    sumOfSteps,
    TurnPlan,
    WorkBlock,
} from "./conversation-steps";
import {
    blocksIn,
    firstToHold,
    inView,
    ListHold,
    Spot,
    spotsIn,
    spotToHold,
    TurnSection,
    WorkSection,
} from "./conversation-steps-hold";

afterEach(async () => {
    vi.unstubAllGlobals();
    I18nModel.getInstance().setLanguageSetting("en");
    await I18nModel.getInstance().whenReady();
});

const call = (key: string, tool: Partial<ConvToolCall> = {}): ConvItem => ({
    key,
    rev: 1,
    kind: "tool",
    tool: { name: "Bash", family: "command", done: true, ...tool },
});
const stepOf = (n: number, status: StepStatus = "done", extra: Partial<Step> = {}): Step => ({
    key: `s${n}`,
    title: "",
    status,
    start: n * 1000,
    end: status === "done" ? n * 1000 + 1000 : undefined,
    added: 0,
    removed: 0,
    items: [call(`c${n}`, { target: `part ${n}` })],
    ...extra,
});
const done = (count: number) => Array.from({ length: count }, (_, i) => stepOf(i + 1));
const numbers = (steps: Step[]) => steps.map((step) => Number(step.key.slice(1)));
const none = () => false;
const only =
    (...keys: string[]) =>
    (step: Step) =>
        keys.includes(step.key);

describe("the steps before the last ones", () => {
    it("are all but the last five", () => {
        expect(LastShown).toBe(5);
        expect(numbers(stepsBefore(done(30), none))).toEqual(numbers(done(25)));
        expect(numbers(stepsBefore(done(7), none))).toEqual([1, 2]);
    });

    it("are none up to six steps: the line would take the room of the one step it hides", () => {
        for (let count = 0; count <= 6; count++) {
            expect(stepsBefore(done(count), none), `${count} steps`).toEqual([]);
        }
    });

    it("leave the step in progress among the five, and take the oldest as a new one comes", () => {
        const live = (count: number) => [...done(count - 1), stepOf(count, "doing")];
        expect(numbers(stepsBefore(live(12), none))).toEqual([1, 2, 3, 4, 5, 6, 7]);
        expect(numbers(stepsBefore(live(13), none))).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    });

    it("never hide a step in progress, however many came after it (the calls of one message run together)", () => {
        const steps = done(12);
        steps[3] = stepOf(4, "doing");
        expect(numbers(stepsBefore(steps, none))).toEqual([1, 2, 3]);
    });

    it("stop at the first step whose detail is unfolded, until it is folded", () => {
        expect(numbers(stepsBefore(done(30), only("s10", "s20")))).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
        expect(numbers(stepsBefore(done(30), only("s28")))).toHaveLength(25);
        expect(stepsBefore(done(30), only("s2")), "one step alone is not hidden").toEqual([]);
        expect(stepsBefore(done(30), none)).toHaveLength(25);
    });

    it("count the steps done and in progress of a plan, never the ones to come or left", () => {
        const plan = [...done(7), stepOf(8, "doing"), stepOf(9, "todo"), stepOf(10, "todo")];
        expect(numbers(stepsBefore(plan, none))).toEqual([1, 2, 3]);
        expect(stepsBefore([...done(6), stepOf(7, "todo"), stepOf(8, "todo"), stepOf(9, "todo")], none)).toEqual([]);
        expect(numbers(stepsBefore([...done(8), stepOf(9, "left"), stepOf(10, "left")], none))).toEqual([1, 2, 3]);
        // A step to come that stands among the done ones is not one of those before.
        const mixed = [stepOf(1), stepOf(2, "todo"), ...done(9).slice(2)];
        expect(numbers(stepsBefore(mixed, none))).toEqual([1, 3, 4]);
    });
});

describe("what the line says of them", () => {
    it("is the sum of what their own lines say: lines, and times", () => {
        const steps = [
            stepOf(1, "done", { added: 12, removed: 4, start: 1000, end: 5000 }),
            // A gap of a minute between two steps is on no step's line, so it is not in the sum.
            stepOf(2, "done", { added: 3, start: 65_000, end: 66_000 }),
            stepOf(3, "done", { start: undefined }),
            stepOf(4, "done", { start: 9000, end: 8000 }),
        ];
        expect(steps.map(stepMs)).toEqual([4000, 1000, 0, 0]);
        expect(sumOfSteps(steps)).toEqual({ added: 15, removed: 4, failures: 0, questions: 0, ms: 5000 });
        expect(stepMs(stepOf(5, "doing", { end: 99_000 }))).toBe(0);
    });

    it("counts each call that failed, and a step that was stopped, but no question the developer declined", () => {
        const failed = stepOf(1, "done", {
            items: [call("a", { error: true }), call("b", { error: true }), call("c")],
        });
        const stopped = stepOf(2, "stopped", { items: [call("d", { done: false })] });
        const stoppedOnFailure = stepOf(3, "stopped", { items: [call("e", { error: true })] });
        const declined = stepOf(4, "done", {
            items: [call("f", { family: "question", error: true, asked: [{ question: "Which?" }] })],
        });
        expect(sumOfSteps([failed]).failures).toBe(2);
        expect(sumOfSteps([stopped]).failures).toBe(1);
        expect(sumOfSteps([stoppedOnFailure]).failures).toBe(1);
        expect(sumOfSteps([declined])).toMatchObject({ failures: 0, questions: 1 });
    });
});

const Block: WorkBlock = {
    kind: "work",
    key: "w",
    source: "calls",
    listed: true,
    steps: [
        stepOf(1, "done", { added: 12, removed: 4 }),
        stepOf(2, "done", { items: [call("c2", { error: true })] }),
        stepOf(3, "done", {
            items: [
                call("c3", {
                    name: "AskUserQuestion",
                    family: "question",
                    asked: [
                        { question: "Which file?", answer: "main.go", answered: true },
                        { question: "Which test?", answer: "All", answered: true },
                    ],
                }),
            ],
        }),
        ...done(30).slice(3),
    ],
};

function draw(folds: Record<string, boolean> = {}, block = Block, open = false): string {
    return renderToStaticMarkup(
        <ConversationEnvContext.Provider value={{ folds: makeFoldStore(folds) }}>
            <WorkView block={block} open={open} />
        </ConversationEnvContext.Provider>
    );
}
const shownIn = (html: string) => (html.match(/data-testid="conversation-step"/g) ?? []).length;
const lineOf = (html: string) =>
    /<button[^>]*data-testid="conversation-before-toggle"[\s\S]*?<\/button>/.exec(html)?.[0] ?? "";
const headOf = (html: string) =>
    /<button[^>]*data-testid="conversation-work-toggle"[\s\S]*?<\/button>/.exec(html)?.[0] ?? "";
const wordsOf = (html: string) =>
    html
        .replace(/<[^>]*>/g, "")
        .replace(/\s+/g, " ")
        .trim();

describe("the list of steps", () => {
    it("shows the last five by default, under a line that says what the ones before did", () => {
        const html = draw();
        // The steps say what they did: their count alone is over them.
        expect(wordsOf(headOf(html))).toBe("30 steps");
        expect(shownIn(html)).toBe(5);
        expect(html).toContain("part 26");
        expect(html).not.toContain("part 25<");
        const line = lineOf(html);
        expect(line).toContain('aria-expanded="false"');
        // The name of the control: what it counts, then what it does.
        expect(wordsOf(line)).toBe("25 steps before +12−4 1 failure 2 questions 25 s Show all the steps");
        // The line is the first of the list, before the steps.
        expect(html.indexOf("conversation-before-toggle")).toBeLessThan(
            html.indexOf('data-testid="conversation-step"')
        );
    });

    it("says nothing of what the steps before did not do", () => {
        const plain = { ...Block, steps: done(7).map((step) => ({ ...step, end: step.start })) };
        expect(wordsOf(lineOf(draw({}, plain)))).toBe("2 steps before Show all the steps");
    });

    it("shows every step once asked, under the same line, which goes back", () => {
        const html = draw({ [allFoldOf("w")]: true });
        expect(html).toContain("30 steps");
        expect(shownIn(html)).toBe(30);
        const line = lineOf(html);
        expect(line).toContain('aria-expanded="true"');
        expect(wordsOf(line)).toBe("Show only the last 5");
        expect(shownIn(draw({ [allFoldOf("w")]: false }))).toBe(5);
    });

    it("offers the way back from all the steps when one of them is unfolded", () => {
        const html = draw({ [allFoldOf("w")]: true, [stepFoldOf("w", "s1")]: true });
        expect(shownIn(html)).toBe(30);
        expect(wordsOf(lineOf(html))).toBe("Show only the last 5");
    });

    it("folds into its count, also from a fold kept before the list had three states, and opens in the state it had", () => {
        for (const all of [{}, { [allFoldOf("w")]: true }]) {
            const html = draw({ ...all, "w:list": false });
            expect(listFoldOf("w")).toBe("w:list");
            expect(html).toContain("30 steps");
            expect(shownIn(html)).toBe(0);
            expect(lineOf(html)).toBe("");
        }
        expect(shownIn(draw({ "w:list": true }))).toBe(5);
        expect(shownIn(draw({ "w:list": true, [allFoldOf("w")]: true }))).toBe(30);
    });

    it("is one line once the agent has spoken after it, with what its steps did and the questions they asked (#3220)", () => {
        const over = { ...Block, listed: false };
        const html = draw({}, over);
        expect(shownIn(html)).toBe(0);
        expect(headOf(html)).toContain('aria-expanded="false"');
        expect(wordsOf(headOf(html))).toBe("30 steps +12−4 1 failure 30 s");
        // A question and its answer are never behind a fold (AC-12 of #3097).
        expect(html.match(/data-testid="conversation-asked-line"/g)).toHaveLength(2);
        expect(html.match(/Which file\?/g)).toHaveLength(1);
        // The developer's choice wins, both ways.
        expect(shownIn(draw({ "w:list": true }, over))).toBe(5);
        expect(shownIn(draw({ "w:list": false }))).toBe(0);
        // A plan says what is done of it, and no sum: its work is in the groups.
        const plan: WorkBlock = { ...over, source: "plan", steps: done(3), done: 3, total: 3 };
        expect(wordsOf(headOf(draw({}, plan)))).toBe("Plan: 3 of 3 steps done");
    });

    it("stays listed once the developer opened something in it, whatever the agent says then (#3220)", () => {
        const over = { ...Block, listed: false };
        for (const key of [stepFoldOf("w", "s28"), allFoldOf("w")]) {
            const folds = makeFoldStore();
            setFoldIn(folds, "w", key, true);
            expect(shownIn(draw(folds.all(), over)), key).toBeGreaterThan(0);
        }
        // Folding a detail does not open the list it is in.
        const folds = makeFoldStore();
        setFoldIn(folds, "w", stepFoldOf("w", "s28"), false);
        expect(shownIn(draw(folds.all(), over))).toBe(0);
    });

    it("keeps a step whose detail is unfolded in view, with those after it", () => {
        const html = draw({ [stepFoldOf("w", "s20")]: true });
        expect(shownIn(html)).toBe(11);
        expect(wordsOf(lineOf(html))).toContain("19 steps before");
        expect(html).toContain('data-testid="conversation-step-detail"');
    });

    it("shows six steps whole, with no line", () => {
        const html = draw({}, { ...Block, steps: done(6) });
        expect(shownIn(html)).toBe(6);
        expect(lineOf(html)).toBe("");
        expect(lineOf(draw({ [allFoldOf("w")]: true }, { ...Block, steps: done(6) }))).toBe("");
    });

    it("counts a plan's steps done out of its total, and leaves the steps to come their own rule", () => {
        const steps = [...done(7), stepOf(8, "doing"), ...[9, 10, 11, 12, 13].map((n) => stepOf(n, "todo"))];
        const html = draw({}, { ...Block, source: "plan", steps, done: 7, total: 13 }, true);
        expect(html).toContain("7 of 13 steps done");
        expect(wordsOf(lineOf(html))).toContain("3 steps before");
        // Four done, the one in progress and the first two to come; the three others are folded under their own line.
        expect(shownIn(html)).toBe(7);
        expect(html).toContain('data-status="doing"');
        expect(html).toContain("3 more to come");
    });

    it("speaks French", async () => {
        I18nModel.getInstance().setLanguageSetting("fr");
        await I18nModel.getInstance().whenReady();
        expect(wordsOf(lineOf(draw()))).toBe(
            "25 étapes avant +12−4 1 échec 2 questions 25\u00a0s Montrer toutes les étapes".replace(/\s+/g, " ")
        );
        expect(wordsOf(lineOf(draw({ [allFoldOf("w")]: true })))).toBe("Ne montrer que les 5 dernières");
    });
});

describe("a step that arrives", () => {
    it("leaves the steps already drawn as they are, and the memoised rows with them", () => {
        // The same objects from one turn to the next, as the store keeps them.
        const calls = [1, 2, 3, 4, 5, 6, 7, 8, 9].map((n): ConvItem => ({ ...call(`c${n}`), at: n * 1000 }));
        const asked: ConvItem = { key: "u", rev: 1, kind: "user", at: 1, text: "Go" };
        const turn = (count: number): ConvTurn => ({
            key: "u",
            rev: count,
            start: 1000,
            items: [asked, ...calls.slice(0, count)],
        });
        const stepsOf = (plan: TurnPlan) => plan.blocks.flatMap((block) => (block.kind === "work" ? block.steps : []));
        const held = plannedTurn(turn(8), true);
        const next = reusePlan(plannedTurn(turn(9), true), held);
        expect(stepsOf(held)).toHaveLength(8);
        expect(stepsOf(next)).toHaveLength(9);
        // The eighth was in progress and is done now: it is the one row to draw again, with the new one.
        stepsOf(held)
            .slice(0, 7)
            .forEach((step, i) => expect(stepsOf(next)[i], step.key).toBe(step));
        expect(StepView).toHaveProperty("$$typeof", Symbol.for("react.memo"));
    });
});

// A unit run draws no list: what the view does with the step it holds is read from its source, and was measured in a browser.
const View = readFileSync(join(resolve(__dirname), "conversation-view.tsx"), "utf8").replace(/\s+/g, " ");
const partOf = (from: string, to: string) => {
    const start = View.indexOf(from);
    return start < 0 ? "" : View.slice(start, View.indexOf(to, start));
};

describe("the list that holds a step", () => {
    it("does not let the virtualizer move it a second time, nor while the list follows its end", () => {
        const adjusts = partOf("virtualizer.shouldAdjustScrollPositionOnItemSizeChange =", "const listHold");
        expect(adjusts).toMatch(
            /if \(following\.current \|\| \(holder != null && Number\(holder\.dataset\.index\) === row\.index\)\) \{ return false; \}/
        );
    });

    it("gives no box while it follows its end, and makes room before it scrolls", () => {
        const hold = partOf("const listHold", "const setFollowing");
        expect(hold).toContain("box: () => (following.current ? null :");
        expect(hold.indexOf("makeRoom(rowOf(spot.el))")).toBeGreaterThan(0);
        expect(hold.indexOf("makeRoom(rowOf(spot.el))")).toBeLessThan(hold.indexOf("holdStep()"));
    });

    it("puts the step back after every draw, and lets go of it when the developer scrolls or comes back to the end", () => {
        expect(partOf("holdStep(); if (el == null || !folding.current", "useLayoutEffect(")).toMatch(/\} \}\); $/);
        expect(partOf("const release = () => {", "};")).toContain("letGo();");
        expect(partOf("const setFollowing =", "onFollowing?.(next)")).toContain("letGo();");
    });
});

type Fake = { row: string; top: number; isConnected: boolean };
const Box = { top: 100, bottom: 500 };

// A work section whose rows stand where they are told: what the hold reads of the page, and no more.
function pageOf(...rows: Fake[]): Element {
    const els = rows.map((row) => ({
        ...row,
        getBoundingClientRect: () => ({ top: row.top, bottom: row.top + 34 }),
        querySelector: () => ({ focus: () => focused.push(row.row) }),
    }));
    const kind = (selector: string) =>
        selector.includes(":not(") ? "step" : selector.includes("before") ? "before" : "count";
    const find = (selector: string) => els.filter((el) => el.isConnected && el.row.startsWith(kind(selector)));
    return {
        querySelectorAll: find,
        querySelector: (selector: string) => find(selector)[0] ?? null,
        contains: (el: unknown) => els.includes(el as (typeof els)[number]),
        els,
    } as unknown as Element;
}
let focused: string[] = [];
const row = (name: string, top: number): Fake => ({ row: name, top, isConnected: true });
const nameOf = (spot: Spot) => (spot.el as unknown as Fake).row;
const elsOf = (page: Element) => (page as unknown as { els: Fake[] }).els;

describe("what stays in place when the list grows or shrinks", () => {
    it("is looked for in what is in view: the steps, then the line that counts the others, then the count", () => {
        const page = pageOf(
            row("count", 90),
            row("before", 124),
            row("step 1", 158),
            row("step 2", 499),
            row("step 3", 500),
            row("step 0", 60)
        );
        expect(spotsIn(page, Box).map((spot) => [nameOf(spot), spot.top])).toEqual([
            ["step 1", 58],
            ["step 2", 399],
            ["before", 24],
            ["count", -10],
        ]);
    });

    it("is the first step in view the change left, where it was", () => {
        const page = pageOf(row("before", 124), row("step 1", 158), row("step 2", 192), row("step 3", 226));
        const spots = spotsIn(page, Box);
        elsOf(page)[1].isConnected = false;
        const spot = spotToHold(spots, page);
        expect([nameOf(spot), spot.top]).toEqual(["step 2", 92]);
    });

    it("is the line that was pressed when every step in view goes away", () => {
        const page = pageOf(row("before", 124), row("step 1", 158));
        const spots = spotsIn(page, Box);
        elsOf(page)[1].isConnected = false;
        expect(nameOf(spotToHold(spots, page))).toBe("before");
    });

    it("is the new line, in the place of the first step that went away, when nothing in view is left", () => {
        const page = pageOf(row("before", 900), row("step 1", 158), row("step 2", 192));
        const spots = spotsIn(page, Box);
        elsOf(page)[1].isConnected = false;
        elsOf(page)[2].isConnected = false;
        const spot = spotToHold(spots, page);
        expect([nameOf(spot), spot.top]).toEqual(["before", 58]);
    });

    it("is nothing when nothing of the work is in view", () => {
        const page = pageOf(row("step 1", -400), row("step 2", 900));
        expect(spotToHold(spotsIn(page, Box), page)).toBeNull();
    });
});

describe("the section of the steps, as the page changes", () => {
    function sectionOver(page: Element, box: typeof Box | null) {
        const held: Spot[] = [];
        const followed: Element[] = [];
        const hold: ListHold = {
            box: () => box,
            hold: (spot) => held.push(spot),
            follow: (work) => followed.push(work),
        };
        const section = new WorkSection({ source: "calls", children: null });
        section.context = hold;
        section.work = { current: page as HTMLElement };
        return { section, held, followed };
    }

    it("holds a step where it was before the change, while the developer reads", () => {
        vi.stubGlobal("document", { activeElement: null });
        const page = pageOf(row("step 1", 158), row("step 2", 192));
        const { section, held, followed } = sectionOver(page, Box);
        const before = section.getSnapshotBeforeUpdate();
        elsOf(page)[0].isConnected = false;
        section.componentDidUpdate(null, null, before);
        expect(held.map((spot) => [nameOf(spot), spot.top])).toEqual([["step 2", 92]]);
        expect(followed).toEqual([]);
    });

    it("holds nothing while the list follows its end, which it goes to at once", () => {
        vi.stubGlobal("document", { activeElement: null });
        const page = pageOf(row("step 1", 158));
        const { section, held, followed } = sectionOver(page, null);
        section.componentDidUpdate(null, null, section.getSnapshotBeforeUpdate());
        expect(held).toEqual([]);
        expect(followed).toEqual([page]);
    });

    it("hands the keyboard to the line when the step that had it goes away, and leaves it alone otherwise", () => {
        focused = [];
        const page = pageOf(row("before", 124), row("step 1", 158), row("step 2", 192));
        const { section } = sectionOver(page, Box);
        vi.stubGlobal("document", { activeElement: elsOf(page)[1] });
        section.componentDidUpdate(null, null, section.getSnapshotBeforeUpdate());
        expect(focused).toEqual([]);
        const before = section.getSnapshotBeforeUpdate();
        elsOf(page)[1].isConnected = false;
        section.componentDidUpdate(null, null, before);
        expect(focused).toEqual(["before"]);
    });
});

type FakeBlock = { kind: string; top: number; bottom: number; isConnected: boolean; rows?: Element };

// A turn whose blocks stand one under the other, as the page lays them out. reads: how many blocks were measured.
function turnPage(...blocks: [kind: string, height: number, rows?: Element][]) {
    let top = -2000;
    let reads = 0;
    const els = blocks.map(([kind, height, rows]): FakeBlock => {
        const block = { kind, top, bottom: top + height, isConnected: true, rows };
        top += height + 14;
        return Object.assign(block, {
            getAttribute: () => kind,
            getBoundingClientRect: () => {
                reads++;
                return { top: block.top, bottom: block.bottom };
            },
            querySelectorAll: (selector: string) => rows?.querySelectorAll(selector) ?? [],
            querySelector: (selector: string) => rows?.querySelector(selector) ?? null,
        });
    });
    return { turn: { children: els } as unknown as HTMLDivElement, els, reads: () => reads };
}
const asBlock = (spot: Spot) => spot.el as unknown as FakeBlock;

describe("a turn whose records come while the developer reads back in it (#3220)", () => {
    const texts = (count: number) => Array.from({ length: count }, (): [string, number] => ["text", 86]);

    it("holds the first thing they have in view: a text, or a step of the work that stands there", () => {
        const { turn, els } = turnPage(...texts(40));
        const first = els.findIndex((block) => block.bottom > Box.top);
        const spot = firstToHold(inView(turn, Box));
        expect(asBlock(spot)).toBe(els[first]);
        expect(spot.top).toBe(els[first].top - Box.top);
        const steps = pageOf(row("step 1", 20), row("step 2", 110), row("step 3", 144));
        const work = turnPage(["work", 2300, steps], ["text", 80]);
        expect(nameOf(firstToHold(inView(work.turn, Box)))).toBe("step 2");
    });

    it("holds the line of a group that folds, in the place of its first step, when it was all they had over the rest", () => {
        const steps = pageOf(row("count", 20), row("step 1", 120), row("step 2", 154));
        const { turn } = turnPage(["work", 2300, steps], ["working", 28]);
        const seen = inView(turn, Box);
        elsOf(steps)[1].isConnected = false;
        elsOf(steps)[2].isConnected = false;
        const spot = firstToHold(seen);
        expect([nameOf(spot), spot.top]).toEqual(["count", 20]);
    });

    it("goes to the next thing in view when the first one went away, and holds nothing when all did", () => {
        const { turn, els } = turnPage(...texts(40));
        const seen = inView(turn, Box);
        expect(seen.length).toBeGreaterThan(2);
        const inside = els.filter((block) => block.bottom > Box.top && block.top < Box.bottom);
        inside[0].isConnected = false;
        expect(asBlock(firstToHold(seen))).toBe(inside[1]);
        inside.forEach((block) => (block.isConnected = false));
        expect(firstToHold(seen)).toBeNull();
    });

    it("measures what is in view and not the whole turn, however long it is", () => {
        const long = turnPage(...texts(2000));
        // Far from both ends, where a search from either would measure a thousand of them.
        const deep = { top: Box.top + 98_000, bottom: Box.bottom + 98_000 };
        const found = blocksIn(long.turn, deep);
        expect(found.length).toBeGreaterThan(2);
        expect(found.map((el) => (el as unknown as FakeBlock).top)).toEqual(
            long.els.filter((block) => block.bottom > deep.top && block.top < deep.bottom).map((block) => block.top)
        );
        expect(long.reads()).toBeLessThan(40);
    });

    function sectionOver(turn: HTMLDivElement, box: typeof Box | null) {
        const held: Spot[] = [];
        const followed: Element[] = [];
        const section = new TurnSection({ open: true, children: null });
        section.context = { box: () => box, hold: (spot) => held.push(spot), follow: (el) => followed.push(el) };
        section.turn = { current: turn };
        section.componentDidUpdate(null, null, section.getSnapshotBeforeUpdate());
        return { held, followed };
    }

    it("is put back where it was after the change, and goes to its end when the developer is there", () => {
        const { turn, els } = turnPage(...texts(40));
        const reading = sectionOver(turn, Box);
        expect(reading.held.map(asBlock)).toEqual([els.find((block) => block.bottom > Box.top)]);
        expect(reading.followed).toEqual([]);
        const atEnd = sectionOver(turn, null);
        expect([atEnd.held, atEnd.followed]).toEqual([[], [turn]]);
    });
});
