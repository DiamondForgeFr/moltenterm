// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The rules of the conversation view (FR-CONV-002, #3069): how a window folds wavesrv's answers into what it holds, which
// rows it draws, and which addresses it may open.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
    askedLines,
    ConversationCloseCommand,
    ConversationCommand,
    ConversationEarlierCommand,
    ConversationEvent,
    conversationRows,
    ConversationState,
    ConversationView,
    ConvItem,
    ConvSubagent,
    ConvToolCall,
    ConvTurn,
    EarlierHeld,
    emptyConversation,
    foldConversation,
    FollowThresholdPx,
    isNearEnd,
    linkUrl,
    NoEarlier,
    sessionTitle,
    toolState,
    visibleSubagents,
    waitingQuestions,
} from "./conversation-model";

const item = (key: string, rev: number, extra: Partial<ConvItem> = {}): ConvItem => ({
    key,
    rev,
    kind: "text",
    text: key,
    ...extra,
});

// A turn as wavesrv sends it: the items that changed, and every item key.
const turn = (
    key: string,
    rev: number,
    items: ConvItem[],
    keys?: string[],
    extra: Partial<ConvTurn> = {}
): ConvTurn => ({
    key,
    rev,
    items,
    itemkeys: keys ?? items.map((i) => i.key),
    ...extra,
});

const view = (
    rev: number,
    turns: ConvTurn[],
    keys: string[],
    extra: Partial<ConversationView> = {}
): ConversationView => ({
    blockid: "b1",
    status: "ready",
    rev,
    turns,
    keys,
    ...extra,
});

function fold(state: ConversationState, v: ConversationView, fresh = false): ConversationState {
    const folded = foldConversation(state, v, fresh);
    expect(folded.reset).toBe(false);
    return folded.state;
}

const firstAnswer = () =>
    view(
        10,
        [
            turn("o0", 4, [item("o0", 1, { kind: "user" }), item("o50", 4)]),
            turn("o200", 10, [item("o200", 9, { kind: "user" }), item("o260", 10, { kind: "tool", text: "" })]),
        ],
        ["o0", "o200"]
    );

describe("folding wavesrv's answers into what the window holds", () => {
    it("holds the turns of a first answer, whole", () => {
        const state = fold(emptyConversation(), firstAnswer());
        expect(state.status).toBe("ready");
        expect(state.rev).toBe(10);
        expect(state.turns.map((t) => [t.key, t.items.map((i) => i.key)])).toEqual([
            ["o0", ["o0", "o50"]],
            ["o200", ["o200", "o260"]],
        ]);
        expect(state.turns[0].itemkeys).toBeUndefined();
    });

    it("puts a changed item into its turn and keeps the objects of everything that did not change", () => {
        const first = fold(emptyConversation(), firstAnswer());
        const delta = view(
            12,
            [
                turn(
                    "o200",
                    12,
                    [item("o260", 12, { kind: "tool", tool: { name: "Read", family: "read", done: true } })],
                    ["o200", "o260"]
                ),
            ],
            ["o0", "o200"]
        );
        const next = fold(first, delta);
        expect(next.rev).toBe(12);
        expect(next.turns[0]).toBe(first.turns[0]);
        expect(next.turns[1].items[0]).toBe(first.turns[1].items[0]);
        expect(next.turns[1].items[1].tool.done).toBe(true);
        expect(next.turns[1].items[1]).not.toBe(first.turns[1].items[1]);
    });

    it("appends an item and a turn that are new, and takes the turn's new marks", () => {
        const first = fold(emptyConversation(), firstAnswer());
        const delta = view(
            14,
            [
                turn("o200", 13, [item("o300", 13)], ["o200", "o260", "o300"], { ended: true, interrupted: true }),
                turn("o400", 14, [item("o400", 14, { kind: "user" })]),
            ],
            ["o0", "o200", "o400"]
        );
        const next = fold(first, delta);
        expect(next.turns.map((t) => t.items.map((i) => i.key))).toEqual([
            ["o0", "o50"],
            ["o200", "o260", "o300"],
            ["o400"],
        ]);
        expect(next.turns[1]).toMatchObject({ ended: true, interrupted: true });
    });

    it("drops the turns wavesrv no longer lists, and says earlier ones exist", () => {
        const first = fold(emptyConversation(), firstAnswer());
        const next = fold(first, view(11, [], ["o200"], { earlier: true }));
        expect(next.turns.map((t) => t.key)).toEqual(["o200"]);
        expect(next.earlier).toBe(true);
        expect(next.turns[0]).toBe(first.turns[1]);
    });

    it("asks again from the start when an answer names a turn or an item the window never received", () => {
        const first = fold(emptyConversation(), firstAnswer());
        expect(foldConversation(first, view(11, [], ["o0", "o200", "o999"])).reset).toBe(true);
        const unknownItem = view(11, [turn("o0", 11, [item("o70", 11)], ["o0", "o50", "o60", "o70"])], ["o0", "o200"]);
        const folded = foldConversation(first, unknownItem);
        expect(folded.reset).toBe(true);
        expect(folded.state).toBe(first);
    });

    it("asks again from the start when the revision went back, and replaces what it holds with a fresh answer", () => {
        const first = fold(emptyConversation(), firstAnswer());
        expect(foldConversation(first, view(3, [], ["o0", "o200"])).reset).toBe(true);
        const whole = view(3, [turn("o0", 3, [item("o0", 1, { kind: "user" })])], ["o0"]);
        const next = fold(first, whole, true);
        expect(next.rev).toBe(3);
        expect(next.turns.map((t) => t.key)).toEqual(["o0"]);
    });

    it("keeps the same state when a lease's renewal brings nothing new", () => {
        const first = fold(emptyConversation(), firstAnswer());
        const same = foldConversation(first, view(10, [], ["o0", "o200"]));
        expect(same.state).toBe(first);
        expect(same.reset).toBe(false);
        // The session, the end of the agent and the earlier turns count as news.
        expect(foldConversation(first, view(10, [], ["o0", "o200"], { ended: true })).state).not.toBe(first);
        expect(foldConversation(first, view(10, [], ["o0", "o200"], { earlier: true })).state).not.toBe(first);
        expect(foldConversation(first, view(10, [], ["o0", "o200"], { session: { title: "Fix it" } })).state).not.toBe(
            first
        );
    });

    it("keeps what it shows while wavesrv has not looked yet, and shows nothing before", () => {
        const first = fold(emptyConversation(), firstAnswer());
        const loading: ConversationView = { blockid: "b1", status: "loading", rev: 0 };
        expect(foldConversation(first, loading).state).toBe(first);
        const none = foldConversation(emptyConversation(), loading).state;
        expect(none.status).toBe("loading");
        expect(none.turns).toEqual([]);
    });

    it("replaces the conversation with the reason there is none", () => {
        const first = fold(emptyConversation(), firstAnswer());
        const reason: ConversationView = {
            blockid: "b1",
            status: "reason",
            rev: 0,
            message: "No agent runs in this terminal.",
            messagetext: { code: "conversation.noagent" },
        };
        const next = fold(first, reason);
        expect(next).toMatchObject({ status: "reason", message: "No agent runs in this terminal.", turns: [] });
        expect(next.messagetext).toEqual({ code: "conversation.noagent" });
    });

    it("takes a turn that carries its items without their keys as it is", () => {
        const plain: ConvTurn = { key: "o0", rev: 1, items: [item("o0", 1)] };
        const next = fold(emptyConversation(), view(1, [plain], ["o0"]));
        expect(next.turns[0].items.map((i) => i.key)).toEqual(["o0"]);
    });

    it("does not change the state it was given", () => {
        const first = fold(emptyConversation(), firstAnswer());
        const before = JSON.stringify(first);
        fold(first, view(12, [turn("o200", 12, [item("o300", 12)], ["o200", "o300"])], ["o0", "o200"]));
        expect(JSON.stringify(first)).toBe(before);
    });
});

describe("the rows of the list", () => {
    const tool = (extra: Partial<ConvToolCall> = {}): ConvItem =>
        item("t", 1, { kind: "tool", tool: { name: "Bash", family: "command", ...extra } });

    it("lists a row per turn, with what the session adds around them", () => {
        const state: ConversationState = {
            ...emptyConversation("ready"),
            earlier: true,
            ended: true,
            turns: [
                { key: "o0", rev: 1, items: [item("a", 1, { kind: "user" }), item("b", 1)], interrupted: true },
                { key: "o9", rev: 2, items: [item("c", 2, { kind: "user" })] },
            ],
        };
        expect(conversationRows(state).map((r) => [r.key, r.kind, r.earlier])).toEqual([
            ["earlier", "earlier", "more"],
            ["o0", "turn", undefined],
            ["o9", "turn", undefined],
            ["ended", "ended", undefined],
        ]);
    });

    it("never draws a row for an empty conversation, not even for an agent that has stopped", () => {
        expect(conversationRows({ ...emptyConversation("ready"), ended: true })).toEqual([]);
    });

    it("holds only the last turn open, and only while its session goes on", () => {
        const turns: ConvTurn[] = [
            { key: "o0", rev: 1, items: [tool()] },
            { key: "o9", rev: 2, items: [tool()] },
            { key: "o20", rev: 3, ended: true, items: [tool()] },
        ];
        const open = (state: Partial<ConversationState>, held: ConvTurn[] = turns) =>
            conversationRows({ ...emptyConversation("ready"), turns: held, ...state }).map((r) => r.open === true);
        expect(open({})).toEqual([false, false, false]);
        expect(open({}, turns.slice(0, 2))).toEqual([false, true]);
        // The last row is the line that says the agent has stopped.
        expect(open({ ended: true }, turns.slice(0, 2))).toEqual([false, false, false]);
    });

    it("puts the turns read before the window first, under the line that offers the ones before them", () => {
        const earlierTurns: ConvTurn[] = [
            { key: "o-20", rev: 1, ended: true, items: [item("x", 1, { kind: "user" })] },
            { key: "o-10", rev: 1, ended: true, items: [item("y", 1, { kind: "user" })] },
        ];
        const state: ConversationState = {
            ...emptyConversation("ready"),
            earlier: true,
            turns: [{ key: "o0", rev: 2, items: [item("a", 2, { kind: "user" })] }],
        };
        const held = (extra: Partial<EarlierHeld>): EarlierHeld => ({ ...NoEarlier, turns: earlierTurns, ...extra });
        const rows = (earlier: EarlierHeld) =>
            conversationRows(state, earlier).map((r) => [r.key, r.earlier ?? r.kind]);
        expect(rows(held({ more: true }))).toEqual([
            ["earlier", "more"],
            ["o-20", "turn"],
            ["o-10", "turn"],
            ["o0", "turn"],
        ]);
        expect(rows(held({ more: true, loading: true }))[0]).toEqual(["earlier", "loading"]);
        expect(rows(held({ terminal: true }))[0]).toEqual(["earlier", "terminal"]);
        // Everything is read: no line.
        expect(rows(held({}))[0]).toEqual(["o-20", "turn"]);
        // A turn the window also holds is drawn once.
        const both: ConversationState = { ...state, turns: [earlierTurns[1], ...state.turns] };
        expect(conversationRows(both, held({})).map((r) => r.key)).toEqual(["o-20", "o-10", "o0"]);
    });

    it("says what a call is waiting for only while its turn is open, the last of a session whose agent runs", () => {
        const waiting = tool({ approval: true });
        expect(toolState(waiting.tool, true)).toBe("waiting");
        expect(toolState(tool().tool, true)).toBe("pending");
        expect(toolState(tool({ done: true }).tool, true)).toBe("done");
        expect(toolState(tool({ error: true, done: true }).tool, true)).toBe("failed");
        // No evidence the call still runs: its turn ended, or the agent stopped.
        expect(toolState(tool().tool, false)).toBe("unknown");
        expect(toolState(waiting.tool, false)).toBe("unknown");
        expect(toolState(undefined, true)).toBe("unknown");
    });
});

describe("the sub-agents of the window", () => {
    const sub = { id: "s1", description: "Review", state: "running" };
    const answer = (subagents: ConversationView["subagents"]) => view(11, [], ["o0", "o200"], { subagents });

    it("come with the answer, and keep their object while they do not change", () => {
        const first = fold(emptyConversation(), firstAnswer());
        const withSub = fold(first, answer([sub]));
        expect(withSub.subagents).toEqual([sub]);
        const again = fold(withSub, view(12, [], ["o0", "o200"], { subagents: [{ ...sub }] }));
        expect(again.subagents).toBe(withSub.subagents);
        expect(
            fold(again, view(13, [], ["o0", "o200"], { subagents: [{ ...sub, state: "done" }] })).subagents[0].state
        ).toBe("done");
        expect(fold(again, view(14, [], ["o0", "o200"])).subagents).toEqual([]);
    });
});

describe("what names the session", () => {
    it("is the agent's own name, then the first prompt, then the first command", () => {
        expect(sessionTitle({ name: "Cart fix", title: "Fix the cart", command: "/review" })).toBe("Cart fix");
        expect(sessionTitle({ title: "Fix the cart", command: "/review" })).toBe("Fix the cart");
        expect(sessionTitle({ command: "/review" })).toBe("/review");
        expect(sessionTitle({ title: "  " })).toBe("");
        expect(sessionTitle(undefined)).toBe("");
    });
});

describe("the addresses a link may open", () => {
    it("are http and https with a host, and nothing else", () => {
        expect(linkUrl("https://example.invalid/guide?a=1#top")).toBe("https://example.invalid/guide?a=1#top");
        expect(linkUrl("http://example.invalid")).toBe("http://example.invalid/");
        expect(linkUrl("  HTTPS://Example.invalid/A ")).toBe("https://example.invalid/A");
        for (const refused of [
            "",
            null,
            undefined,
            "javascript:alert(1)",
            "JavaScript:alert(1)",
            "data:text/html,<b>x</b>",
            "file:///etc/hosts",
            "vbscript:x",
            "molten://open?x=1",
            "ftp://example.invalid/x",
            "//example.invalid/x",
            "/relative/path",
            "example.invalid",
            "https://",
            "http:///nohost",
            "https:example.invalid",
            "\nhttps://example.invalid\nx",
        ]) {
            expect(linkUrl(refused as string), String(refused)).toBe("");
        }
    });
});

describe("following the end of the list", () => {
    it("follows while the developer is within a few pixels of the end, and not once they scrolled up", () => {
        expect(isNearEnd(1000, 600, 400)).toBe(true);
        expect(isNearEnd(1000, 600 - FollowThresholdPx, 400)).toBe(true);
        expect(isNearEnd(1000, 600 - FollowThresholdPx - 1, 400)).toBe(false);
        expect(isNearEnd(1000, 0, 400)).toBe(false);
        expect(isNearEnd(300, 0, 400)).toBe(true);
    });
});

// The window's names are wavesrv's: a drift between them would be mute, so the Go sources are read.
describe("the lines a finished question leaves in the conversation (AC-12)", () => {
    const ask = (extra: Partial<ConvToolCall> = {}): ConvToolCall => ({
        name: "AskUserQuestion",
        family: "question",
        done: true,
        asked: [
            { question: "First?", answer: "Yes", answered: true },
            { question: "Second?", answer: "No, never", answered: true },
        ],
        ...extra,
    });

    it("gives each question with the answer the transcript records", () => {
        expect(askedLines(ask())).toEqual([
            { question: "First?", answer: "Yes", notAnswered: false },
            { question: "Second?", answer: "No, never", notAnswered: false },
        ]);
    });

    it("says a declined question was not answered, whatever its record holds", () => {
        const declined = ask({ error: true, asked: [{ question: "First?" }, { question: "Second?" }] });
        expect(askedLines(declined).map((line) => line.notAnswered)).toEqual([true, true]);
        const held = ask({ error: true });
        expect(askedLines(held).map((line) => line.notAnswered)).toEqual([false, false]);
    });

    it("says the question left out of an answered call was not answered", () => {
        const partly = ask({ asked: [{ question: "First?", answer: "Yes", answered: true }, { question: "Second?" }] });
        expect(askedLines(partly).map((line) => line.notAnswered)).toEqual([false, true]);
    });

    it("shows the questions alone when the call ended and the record gave no answer, and nothing while it waits", () => {
        const none = ask({ asked: [{ question: "First?" }] });
        expect(askedLines(none)).toEqual([{ question: "First?", answer: "", notAnswered: false }]);
        expect(askedLines(ask({ done: false }))).toBeNull();
        expect(askedLines(ask({ asked: [] }))).toBeNull();
        expect(askedLines(ask({ asked: undefined }))).toBeNull();
        expect(askedLines({ name: "Bash", family: "command", done: true, asked: [{ question: "x" }] })).toBeNull();
        expect(askedLines(null)).toBeNull();
    });
});

describe("the question an agent waits on, as the record holds it", () => {
    const waiting = (extra: Partial<ConvToolCall> = {}, turn: Partial<ConvTurn> = {}): ConversationState => ({
        ...emptyConversation("ready"),
        turns: [
            {
                key: "t1",
                rev: 1,
                ...turn,
                items: [
                    { key: "i0", rev: 1, kind: "text", text: "One thing first." },
                    {
                        key: "i1",
                        rev: 2,
                        kind: "tool",
                        tool: {
                            name: "request_user_input",
                            family: "question",
                            approval: true,
                            asked: [{ question: "Which theme?" }, { question: "Keep the layout?" }],
                            ...extra,
                        },
                    },
                ],
            },
        ],
    });

    it("gives every question of the call that waits, in order", () => {
        expect(waitingQuestions(waiting())).toEqual(["Which theme?", "Keep the layout?"]);
    });

    it("gives nothing once the call has its result, when the turn is over, or when the call asks nothing", () => {
        expect(waitingQuestions(waiting({ done: true }))).toEqual([]);
        expect(waitingQuestions(waiting({}, { ended: true }))).toEqual([]);
        expect(waitingQuestions(waiting({ asked: [] }))).toEqual([]);
        expect(waitingQuestions(waiting({ asked: undefined }))).toEqual([]);
        expect(waitingQuestions(waiting({ family: "command" }))).toEqual([]);
        expect(waitingQuestions(emptyConversation("ready"))).toEqual([]);
        expect(waitingQuestions(null)).toEqual([]);
    });

    it("reads the last turn only", () => {
        const state = waiting();
        state.turns = [
            { ...waiting({ asked: [{ question: "An old one?" }] }).turns[0], key: "t0", ended: true },
            ...state.turns,
        ];
        expect(waitingQuestions(state)).toEqual(["Which theme?", "Keep the layout?"]);
    });
});

describe("the names shared with wavesrv", () => {
    const go = (file: string) => readFileSync(join(__dirname, "../../../pkg/molten", file), "utf8");

    it("are the commands and the event of agentcompanion.go", () => {
        const source = go("agentcompanion.go");
        expect(source).toMatch(new RegExp(`\\bConversationCommand\\s+= "${ConversationCommand}"`));
        expect(source).toMatch(new RegExp(`\\bConversationCloseCommand\\s+= "${ConversationCloseCommand}"`));
        expect(source).toMatch(new RegExp(`\\bConversationEarlierCommand\\s+= "${ConversationEarlierCommand}"`));
        expect(source).toMatch(new RegExp(`\\bConversationEvent\\s+= "${ConversationEvent}"`));
    });

    it("are the kinds, the families and the statuses of timeline.go and conversation.go", () => {
        const timeline = go("companion/timeline.go");
        for (const kind of ["user", "text", "tool", "compact", "clear", "plan", "queued", "unknown"]) {
            expect(timeline, kind).toMatch(new RegExp(`Conv\\w+\\s+= "${kind}"`));
        }
        for (const family of ["read", "edit", "command", "search", "web", "agent", "question", "other"]) {
            expect(timeline, family).toMatch(new RegExp(`ConvFamily\\w+\\s+= "${family}"`));
        }
        const conversation = go("companion/conversation.go");
        for (const status of ["loading", "ready", "reason"]) {
            expect(conversation, status).toMatch(new RegExp(`ConvStatus\\w+\\s+= "${status}"`));
        }
    });

    it("are the fields a call carries for the files it changed", () => {
        const timeline = go("companion/timeline.go");
        for (const field of ["edits", "files", "added", "removed"]) {
            expect(timeline, field).toContain(`json:"${field},omitempty"`);
        }
    });
});

describe("the sub-agents the strip lists", () => {
    const subs: ConvSubagent[] = [
        { id: "a", state: "done", started: 1000, ended: 5000 },
        { id: "b", state: "done", started: 1000, ended: 9000 },
        { id: "c", state: "done", started: 9500 },
        { id: "d", state: "running", started: 1000 },
        { id: "e", state: "failed", started: 1000, ended: 2000 },
        { id: "f", state: "stopped", started: 1000, ended: 2000 },
        { id: "g", state: "quiet", started: 1000 },
    ];
    const turnAt = (start?: number): ConvTurn => ({ key: "o0", rev: 1, start });

    it("drop the ones that finished before the last turn began, and keep every other", () => {
        expect(visibleSubagents(subs, turnAt(8000)).map((s) => s.id)).toEqual(["b", "c", "d", "e", "f", "g"]);
        expect(visibleSubagents(subs, turnAt(10000)).map((s) => s.id)).toEqual(["d", "e", "f", "g"]);
    });

    it("take the start of a finished one for its end when the end is not known", () => {
        const noEnd: ConvSubagent[] = [{ id: "x", state: "done", started: 1000 }];
        expect(visibleSubagents(noEnd, turnAt(8000))).toEqual([]);
        expect(visibleSubagents([{ id: "y", state: "done" }], turnAt(8000))).toHaveLength(1);
    });

    it("are all kept where the turn does not say when it began, and are the same list when none leaves", () => {
        expect(visibleSubagents(subs, turnAt(undefined))).toBe(subs);
        expect(visibleSubagents(subs, undefined)).toBe(subs);
        expect(visibleSubagents(subs, turnAt(1))).toBe(subs);
        expect(visibleSubagents(undefined, turnAt(1))).toBeUndefined();
    });
});
