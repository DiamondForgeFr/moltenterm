// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What the window keeps and says of the requests of a conversation (FR-CONV-007, #3166): the names it shares with wavesrv, the
// requests that follow their turns, where a request stands, and a sentence for every kind in both languages.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { I18nModel, t, tCount } from "../i18n/i18n";
import { makeEarlierPager } from "./conversation-earlier";
import { ConversationState, ConvTurn, emptyConversation, foldConversation } from "./conversation-model";
import {
    ConversationPictureCommand,
    ConversationRequestCommand,
    ConvRequest,
    ConvRequests,
    keepRequests,
    lastOwnWords,
    makeRequestReader,
    RequestKeptDays,
    requestKindOf,
    RequestKinds,
    RequestLeftKinds,
    RequestMarkKinds,
    RequestOutcomeStates,
    requestsByKey,
    requestsOfTurns,
    standingOf,
} from "./request-model";
import {
    fileNote,
    leftText,
    linesText,
    markTip,
    requestAsk,
    requestHappened,
    requestSentence,
    RequestWords,
    senderDetail,
} from "./request-text";

const words: RequestWords = { t, tCount };

const request = (extra: Partial<ConvRequest> = {}): ConvRequest => ({ id: "r1", kind: "plain", at: 1000, ...extra });
const entry = (key: string, extra: Partial<ConvRequests> = {}): ConvRequests => ({
    key,
    requests: [request({ id: `r-${key}` })],
    ...extra,
});
const turn = (key: string, at = 0, kind: "user" | "text" = "user"): ConvTurn => ({
    key,
    rev: 1,
    ended: true,
    items: [{ key, rev: 1, kind, text: "hello", at }],
});

describe("the names shared with wavesrv", () => {
    const go = (file: string) => readFileSync(join(__dirname, "../../../pkg/molten", file), "utf8");
    // The values of the Go constants whose name starts with a prefix.
    const constants = (source: string, prefix: string) =>
        [...source.matchAll(new RegExp(`^\\s*${prefix}\\w+\\s*= "(\\w+)"`, "gm"))].map((match) => match[1]);

    it("are the two commands of agentcompanion.go", () => {
        const source = go("agentcompanion.go");
        expect(source).toContain(`ConversationRequestCommand = "${ConversationRequestCommand}"`);
        expect(source).toContain(`ConversationPictureCommand = "${ConversationPictureCommand}"`);
    });

    it("are the kinds, the marks, what is left and the outcomes of agentrequest, all of them", () => {
        const source = go("agentrequest/request.go");
        expect(constants(source, "Kind").sort()).toEqual([...RequestKinds].sort());
        expect(constants(source, "Mark").sort()).toEqual([...RequestMarkKinds].sort());
        expect(constants(source, "Left").sort()).toEqual([...RequestLeftKinds].sort());
        expect(constants(go("agentrequest/files.go"), "Outcome").sort()).toEqual([...RequestOutcomeStates].sort());
    });

    it("are how long a whole request is kept", () => {
        expect(go("agentrequest/store.go")).toMatch(
            new RegExp(`\\bRetention = ${RequestKeptDays} \\* 24 \\* time\\.Hour`)
        );
    });
});

describe("the requests a window holds", () => {
    it("stay the same object while wavesrv sends the same ones", () => {
        const held = [entry("o1")];
        expect(keepRequests(held, [entry("o1")])).toBe(held);
        expect(keepRequests(undefined, undefined)).toBeUndefined();
        expect(keepRequests(held, undefined)).toBeUndefined();
        const done = [{ key: "o1", requests: [request({ id: "r-o1", outcome: { state: "done", text: "ok" } })] }];
        expect(keepRequests(held, done)).toBe(done);
    });

    it("are folded with the turns, and an outcome alone is a change", () => {
        const view = { blockid: "b1", status: "ready" as const, rev: 4, turns: [turn("o1")], keys: ["o1"] };
        const first = foldConversation(emptyConversation(), { ...view, requests: [entry("o1")] }).state;
        expect(first.requests).toEqual([entry("o1")]);
        const renewed = { ...view, turns: undefined };
        expect(foldConversation(first, { ...renewed, requests: [entry("o1")] }).state).toBe(first);
        const done = [{ key: "o1", requests: [request({ outcome: { state: "done" } })] }];
        const next = foldConversation(first, { ...renewed, requests: done }).state;
        expect(next.requests).toBe(done);
        expect(next.turns[0]).toBe(first.turns[0]);
    });

    it("are those of the messages the turns hold", () => {
        const list = [entry("o1"), entry("o9")];
        expect(requestsOfTurns(list, [turn("o1"), turn("o2")])).toEqual([entry("o1")]);
        expect(requestsOfTurns(list, [turn("o2")])).toBeUndefined();
        expect(requestsOfTurns(undefined, [turn("o1")])).toBeUndefined();
    });

    it("are said last by the turns wavesrv keeps", () => {
        const late = entry("o1", { rest: "and more" });
        const byKey = requestsByKey([entry("o1"), entry("o0")], [late]);
        expect(byKey.get("o1")).toBe(late);
        expect([...byKey.keys()]).toEqual(["o1", "o0"]);
        expect(requestsByKey(undefined, undefined).size).toBe(0);
    });
});

describe("the requests of earlier turns", () => {
    const ready = (turns: ConvTurn[], requests?: ConvRequests[]): ConversationState => ({
        ...emptyConversation("ready"),
        turns,
        requests,
        earlier: true,
    });

    it("come with their page, and only those of its turns", async () => {
        const pager = makeEarlierPager({
            blockId: "b1",
            viewId: "v1",
            oldest: () => "o9",
            deps: {
                call: async () => ({
                    blockid: "b1",
                    turns: [turn("o3"), turn("o4")],
                    requests: [entry("o4"), entry("o77")],
                    earlier: false,
                }),
            },
        });
        await pager.load();
        expect(pager.get().turns.map((held) => held.key)).toEqual(["o3", "o4"]);
        expect(pager.get().requests).toEqual([entry("o4")]);
    });

    it("follow the turns that leave wavesrv's window", () => {
        const pager = makeEarlierPager({
            blockId: "b1",
            viewId: "v1",
            oldest: () => "o1",
            deps: { call: async () => null },
        });
        const before = ready([turn("o1"), turn("o2"), turn("o3")], [entry("o1"), entry("o3")]);
        pager.follow(before, ready([turn("o3")], [entry("o3")]));
        expect(pager.get().requests).toEqual([entry("o1")]);
        pager.follow(ready([turn("o3"), turn("o4")], [entry("o3")]), ready([turn("o4")]));
        expect(pager.get().requests).toEqual([entry("o1"), entry("o3")]);
        // Another session: nothing of the first one stays.
        pager.follow(ready([turn("o4")]), ready([turn("p1")]));
        expect(pager.get().requests).toBeUndefined();
    });
});

describe("where a request stands", () => {
    const running = { state: "running" } as const;
    const waiting = { state: "waiting", reason: "Which key?" } as const;

    it("is the agent's own line first", () => {
        const done = request({ outcome: { state: "done", text: "Tests pass." } });
        expect(standingOf(done, true, running, 5)).toEqual({ state: "done", text: "Tests pass." });
        expect(standingOf(done, false, null, 5)).toEqual({ state: "done", text: "Tests pass." });
        const needs = request({ outcome: { state: "needsyou", text: "A key is missing." } });
        expect(standingOf(needs, false, null, 5)).toEqual({ state: "waiting", text: "A key is missing." });
    });

    it("is what the agent does now, in the turn that goes on only", () => {
        expect(standingOf(request(), true, running, 5)).toEqual({ state: "running", since: 5 });
        expect(standingOf(request(), true, waiting, 5)).toEqual({ state: "waiting", text: "Which key?" });
        expect(standingOf(request(), false, running, 5)).toBeNull();
        expect(standingOf(request(), true, null, 5)).toBeNull();
        expect(standingOf(request({ outcome: { state: "later" } }), false, null, 5)).toBeNull();
    });

    it("no longer says the agent needs the developer once they wrote to it", () => {
        const needs = request({ outcome: { state: "needsyou", text: "A key is missing." } });
        expect(standingOf(needs, false, null, 5, 4)?.state).toBe("waiting");
        expect(standingOf(needs, false, null, 5, 6)).toBeNull();
        expect(standingOf(request({ outcome: { state: "done" } }), false, null, 5, 6)?.state).toBe("done");
    });

    it("reads the developer's own last words, not the requests", () => {
        const turns = [turn("o1", 10), turn("o2", 20), turn("o3", 30), turn("o4", 40, "text")];
        expect(lastOwnWords(turns, new Map([["o3", entry("o3")]]))).toBe(20);
        expect(lastOwnWords(turns, new Map([["o3", entry("o3", { rest: "and this" })]]))).toBe(30);
        expect(lastOwnWords([turn("o1", 10)], new Map([["o1", entry("o1")]]))).toBe(0);
    });
});

describe("reading a request", () => {
    it("asks for one request of the view's conversation, and tells one no longer kept", async () => {
        const calls: unknown[] = [];
        const answers: unknown[] = [{ request: { line: "typed" } }, {}, { mime: "image/png", data: "AA" }];
        const reader = makeRequestReader("b1", "v1", async (command, data) => {
            calls.push([command, data]);
            return answers.shift();
        });
        expect(await reader.whole("r1")).toEqual({ line: "typed" });
        expect(await reader.whole("r1")).toBeNull();
        expect(await reader.picture("r1", 2)).toEqual({ mime: "image/png", data: "AA" });
        expect(calls).toEqual([
            [ConversationRequestCommand, { blockid: "b1", viewid: "v1", id: "r1" }],
            [ConversationRequestCommand, { blockid: "b1", viewid: "v1", id: "r1" }],
            [ConversationPictureCommand, { blockid: "b1", viewid: "v1", id: "r1", n: 2 }],
        ]);
    });
});

// Every parameter a kind may carry, as wavesrv sends them: text.
const AllParams = {
    text: "Tell me when a code is refused.",
    count: "3",
    page: "Your cart",
    pr: "51",
    round: "2",
    merged: "52",
    fix: "49",
    base: "develop",
    branch: "fix/51-code-promo",
    ticket: "48",
    target: "rc-1.2.0",
    version: "v1.2.0",
    step: "build",
    job: "tests",
    project: "demo-shop",
    command: "npm ci",
    mod: "quiet-tabs",
    to: "Malo",
    from: "Jules",
};

describe.each(["en", "fr"])("the words of a request in %s", (language) => {
    beforeAll(async () => {
        I18nModel.getInstance().setLanguageSetting(language);
        await I18nModel.getInstance().whenReady();
        return async () => {
            I18nModel.getInstance().setLanguageSetting("en");
            await I18nModel.getInstance().whenReady();
        };
    });

    const whole = (text: string, about: string) => {
        expect(text, about).not.toMatch(/conversation\.request|\{\w+\}|undefined/);
        expect(text.trim(), about).not.toBe("");
    };

    it("are a whole sentence for every kind, with its parameters, one of them, or none", () => {
        for (const kind of RequestKinds) {
            whole(requestSentence(words, request({ kind, params: AllParams })), kind);
            whole(requestSentence(words, request({ kind, params: { ...AllParams, count: "1", lead: "yes" } })), kind);
            whole(requestSentence(words, request({ kind })), `${kind} without parameters`);
            for (const name of Object.keys(AllParams)) {
                const one = { [name]: AllParams[name as keyof typeof AllParams] };
                whole(requestSentence(words, request({ kind, params: one })), `${kind} with ${name} alone`);
            }
        }
    });

    it("say what is asked and what happened without a missing word", () => {
        for (const kind of RequestKinds) {
            for (const params of [AllParams, { ...AllParams, command: "" }, { ...AllParams, lead: "yes" }, {}]) {
                for (const text of [
                    requestAsk(words, request({ kind, params })),
                    requestHappened(words, request({ kind, params })),
                ]) {
                    if (text !== "") {
                        whole(text, kind);
                    }
                }
            }
        }
    });

    it("say what is left, the lines of a file and the page that was looked at", () => {
        for (const kind of RequestLeftKinds) {
            whole(leftText(words, { kind, name: "Tests" }), kind);
        }
        whole(leftText(words, { kind: "checks" }), "a check without a name");
        whole(linesText(words, "12-30"), "a range");
        whole(linesText(words, "12"), "a line");
        whole(markTip(words, { kind: "page", label: "Cart", branch: "fix/51" }, "pagecomments"), "a page");
    });
});

describe("the words of a request", () => {
    it("are the sentence of its kind", () => {
        const say = (kind: string, params?: Record<string, string>) =>
            requestSentence(words, request({ kind, params }));
        expect(say("pagecomments", { count: "3", page: "Your cart" })).toBe("Handle your 3 comments on “Your cart”.");
        expect(say("pagecomments", { count: "1", page: "Your cart" })).toBe("Handle your comment on “Your cart”.");
        expect(say("prresume", { pr: "51" })).toBe("Pick up pull request #51 and finish it.");
        expect(say("rebase", { pr: "51", merged: "52" })).toBe(
            "Bring the branch up to date: pull request #52 is merged."
        );
        expect(say("tab")).toBe("Look at the page you share.");
    });

    it("are an agent's or the developer's own, as they wrote them", () => {
        const text = "Compare <b>the three</b> pages, {count} times.";
        expect(requestSentence(words, request({ kind: "agent", params: { text } }))).toBe(text);
        expect(requestSentence(words, request({ kind: "question", params: { pr: "51", text } }))).toContain(text);
        expect(requestAsk(words, request({ kind: "agent", params: { text } }))).toBe("");
    });

    it("are the plain ones for a kind this version does not know", () => {
        const later = request({ kind: "somethingnew", params: { pr: "51" } });
        expect(requestKindOf(later)).toBe("plain");
        expect(requestSentence(words, later)).toBe("Handle this request.");
        expect(leftText(words, { kind: "somethingnew", name: "Licence" })).toBe("Licence");
    });

    it("tell the lines of a file, or what the sender wrote of them", () => {
        expect(linesText(words, "12-30")).toBe("lines 12 to 30");
        expect(linesText(words, "12")).toBe("line 12");
        expect(linesText(words, "the first half")).toBe("the first half");
        expect(linesText(words, undefined)).toBe("");
        expect(fileNote(words, { name: "a.ts", lines: "3", note: "the total" })).toBe("line 3, the total");
        expect(fileNote(words, { name: "a.ts" })).toBe("");
    });

    it("name the tool and the project of another agent, as far as they are known", () => {
        expect(senderDetail(request({ from: { agentname: "Some CLI", project: "demo-docs" } }))).toBe(
            "Some CLI · demo-docs"
        );
        expect(senderDetail(request({ from: { project: "demo-docs" } }))).toBe("demo-docs");
        expect(senderDetail(request())).toBe("");
    });

    it("give a mark the title it came with", () => {
        expect(markTip(words, { kind: "pr", label: "#51", title: "The promo code" }, "prresume")).toBe(
            "The promo code"
        );
        expect(markTip(words, { kind: "page", label: "Cart", title: "http://localhost" }, "tab")).toBe(
            "http://localhost"
        );
        expect(markTip(words, { kind: "file", label: "a.ts", title: "3-9" }, "agent")).toBe("lines 3 to 9");
        expect(markTip(words, { kind: "ticket", label: "#48" }, "prresume")).toBe("");
        expect(markTip(words, { kind: "page", label: "Cart", branch: "fix/51" }, "pagecomments")).toContain("fix/51");
    });
});
