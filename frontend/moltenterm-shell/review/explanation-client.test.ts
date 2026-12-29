// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The explanation of a pull request, from the window's side (FR-REV-039, #3129): the names it shares with wavesrv, what
// it asks, and how little of an answer it lets through.

import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
    askExplanation,
    askExplanationAhead,
    ExplanationAheadCommand,
    ExplanationEvent,
    ExplanationGetCommand,
    ExplanationRouteId,
    explanationScope,
    failedAnswer,
    readExplanation,
    subscribeExplanation,
    type ExplanationRequest,
} from "./explanation-client";

const calls: { command: string; data: unknown; opts: unknown }[] = [];
let answer: unknown = { state: "none" };
const subscriptions: { eventType: string; scope: string; handler: (event: unknown) => void; stopped: boolean }[] = [];

vi.mock("@/app/store/wshrpcutil", () => ({
    TabRpcClient: {
        wshRpcCall: async (command: string, data: unknown, opts: unknown) => {
            calls.push({ command, data, opts });
            if (answer instanceof Error) {
                throw answer;
            }
            return answer;
        },
    },
}));

vi.mock("@/app/store/wps", () => ({
    waveEventSubscribeSingle: (sub: { eventType: string; scope: string; handler: (event: unknown) => void }) => {
        const entry = { ...sub, stopped: false };
        subscriptions.push(entry);
        return () => {
            entry.stopped = true;
        };
    },
}));

// The Go side is read when the file is collected: the names the two sides share are checked against its source.
const GoSource = fs.readFileSync(path.resolve(__dirname, "../../../pkg/molten/prexplain/explain.go"), "utf8");
const GoRoute = fs.readFileSync(path.resolve(__dirname, "../../../pkg/molten/prexplain/route.go"), "utf8");
const GoAhead = fs.readFileSync(path.resolve(__dirname, "../../../pkg/molten/prexplain/ahead.go"), "utf8");

function goConst(name: string, source: string = GoSource): string | undefined {
    return new RegExp(`^\\s*${name}\\s*=\\s*"([^"]+)"`, "m").exec(source)?.[1];
}

const Request: ExplanationRequest = { dir: "/work/shop", repo: "example/shop", number: 7, lang: "en" };

const Ready = {
    state: "ready",
    lang: "en",
    title: "The cart total is counted once",
    goal: "Customers saw their cart total counted twice.",
    done: "The total now adds each item one time.",
    tech: {
        cause: "The helper summed twice.",
        fix: "The second sum was removed.",
        tests: "A test checks three items.",
    },
};

beforeEach(() => {
    calls.length = 0;
    subscriptions.length = 0;
    answer = { state: "none" };
});

describe("the names shared with wavesrv", () => {
    it("are the ones of pkg/molten/prexplain", () => {
        expect(ExplanationRouteId).toBe(goConst("RouteId"));
        expect(ExplanationEvent).toBe(goConst("Event"));
        expect(ExplanationGetCommand).toBe(goConst("GetCommand"));
        expect(ExplanationAheadCommand).toBe(goConst("AheadCommand", GoAhead));
    });

    it("send the pull requests ready to merge in the lowercase words of the Go ask", () => {
        for (const word of [
            "lang",
            "items",
            "dir",
            "repo",
            "number",
            "headoid",
            "updatedat",
            "tickets",
            "started",
            "waiting",
        ]) {
            expect(GoAhead).toContain(`json:"${word}`);
        }
    });

    it("name a pull request's events the way wavesrv scopes them", () => {
        expect(explanationScope("example/shop", 7)).toBe("example/shop#7");
        expect(GoRoute).toContain('fmt.Sprintf("%s#%d", repo, number)');
    });

    it("send the request in the lowercase words of the Go request", () => {
        for (const word of ["dir", "repo", "number", "lang", "headoid", "tickets", "auto", "explain"]) {
            expect(GoSource).toContain(`json:"${word}`);
        }
    });
});

describe("asking for an explanation", () => {
    it("asks wavesrv's route with the request as it is, within a bound", async () => {
        const request: ExplanationRequest = { ...Request, headoid: "abc1234", tickets: [41], auto: true };
        await askExplanation(request);
        expect(calls).toHaveLength(1);
        expect(calls[0].command).toBe(ExplanationGetCommand);
        expect(calls[0].data).toEqual(request);
        expect(calls[0].opts).toMatchObject({ route: ExplanationRouteId });
        const timeout = (calls[0].opts as { timeout: number }).timeout;
        expect(timeout).toBeGreaterThan(0);
        expect(timeout).toBeLessThanOrEqual(30000);
    });

    it("carries the click as `explain` and never invents one", async () => {
        await askExplanation({ ...Request, explain: true });
        await askExplanation(Request);
        expect((calls[0].data as ExplanationRequest).explain).toBe(true);
        expect((calls[1].data as ExplanationRequest).explain).toBeUndefined();
        expect((calls[1].data as ExplanationRequest).auto).toBeUndefined();
    });

    it("gives the text of a ready answer, the technical part included", async () => {
        answer = Ready;
        expect(await askExplanation(Request)).toEqual(Ready);
    });

    it("gives the former text with its mark while a new one is written", async () => {
        answer = { ...Ready, state: "writing", stale: true };
        const got = await askExplanation(Request);
        expect(got.state).toBe("writing");
        expect(got.stale).toBe(true);
        expect(got.title).toBe(Ready.title);
    });

    it("gives the states without a text as they are", async () => {
        for (const state of ["none", "writing", "noagent"]) {
            answer = { state, lang: "fr" };
            expect(await askExplanation({ ...Request, lang: "fr" })).toEqual({ state, lang: "fr" });
        }
        answer = { state: "failed", reason: "network", retry: true };
        expect(await askExplanation(Request)).toEqual({ state: "failed", lang: "en", reason: "network", retry: true });
    });
});

describe("telling wavesrv which pull requests are ready to merge (#3140)", () => {
    const Item = {
        dir: "/work/shop",
        repo: "example/shop",
        number: 7,
        headoid: "a".repeat(40),
        updatedat: "2026-12-28T10:00:00Z",
        tickets: [41],
    };

    it("asks the route with the language and the pull requests, within a bound", async () => {
        answer = { started: 1, waiting: 2 };
        const got = await askExplanationAhead({ lang: "fr", items: [Item] });
        expect(got).toEqual({ started: 1, waiting: 2 });
        expect(calls).toHaveLength(1);
        expect(calls[0].command).toBe(ExplanationAheadCommand);
        expect(calls[0].data).toEqual({ lang: "fr", items: [Item] });
        expect(calls[0].opts).toMatchObject({ route: ExplanationRouteId });
        const timeout = (calls[0].opts as { timeout: number }).timeout;
        expect(timeout).toBeGreaterThan(0);
        expect(timeout).toBeLessThanOrEqual(30000);
    });

    it("sends lists, never null: Go reads a missing list as nothing and the route's check refuses the rest", async () => {
        answer = { started: 0, waiting: 0 };
        await askExplanationAhead({ lang: "en", items: [{ ...Item, tickets: undefined }] });
        await askExplanationAhead({ lang: "en", items: undefined });
        const first = calls[0].data as { items: { tickets: number[] }[] };
        expect(first.items[0].tickets).toEqual([]);
        expect((calls[1].data as { items: unknown[] }).items).toEqual([]);
        expect(JSON.stringify(calls.map((c) => c.data))).not.toContain("null");
    });

    it("keeps of the answer two counts and nothing else", async () => {
        answer = { started: 3, waiting: -1, text: "a text that is not for this" };
        expect(await askExplanationAhead({ lang: "en", items: [Item] })).toEqual({ started: 3, waiting: 0 });
        answer = "not an answer";
        expect(await askExplanationAhead({ lang: "en", items: [Item] })).toEqual({ started: 0, waiting: 0 });
    });

    it("answers null when the route did not, never an error", async () => {
        answer = new Error("the route is gone");
        expect(await askExplanationAhead({ lang: "en", items: [Item] })).toBeNull();
    });
});

describe("a route that does not answer", () => {
    it("is a failed state that can be tried again, never an error", async () => {
        answer = new Error("route refused");
        const log = vi.spyOn(console, "log").mockImplementation(() => {});
        try {
            const got = await askExplanation(Request);
            expect(got).toEqual({ state: "failed", lang: "en", reason: "unavailable", retry: true });
            expect(log).toHaveBeenCalled();
        } finally {
            log.mockRestore();
        }
    });

    it("is the same for an answer that is not one", async () => {
        for (const bad of [null, undefined, "ready", 42, [], { state: "done" }, { title: "No state" }, { state: 3 }]) {
            answer = bad;
            expect(await askExplanation(Request)).toEqual(failedAnswer("en"));
        }
    });
});

describe("what an answer lets through", () => {
    it("is what the contract names, as plain strings", () => {
        const got = readExplanation({
            ...Ready,
            files: "12 files changed",
            additions: 340,
            changedfiles: ["src/cart/total.ts"],
            agent: "someagent",
            tech: { ...Ready.tech, filecount: 12, approach: 7, changes: ["a", "b"] },
        });
        expect(got).toEqual(Ready);
        expect(Object.keys(got).sort()).toEqual(["done", "goal", "lang", "state", "tech", "title"]);
    });

    it("keeps no empty row, and no technical part with nothing in it", () => {
        expect(
            readExplanation({ state: "ready", title: "A title", goal: "   ", done: "", tech: { cause: " ", fix: "" } })
        ).toEqual({
            state: "ready",
            title: "A title",
        });
    });

    it("cuts a text that is far too long", () => {
        const got = readExplanation({
            state: "ready",
            title: "x".repeat(100000),
            tech: { changes: "y".repeat(100000) },
        });
        expect(got.title.length).toBeLessThanOrEqual(1500);
        expect(got.tech.changes.length).toBeLessThanOrEqual(1500);
    });

    it("keeps a reason only when it is one of wavesrv's", () => {
        expect(readExplanation({ state: "failed", reason: "invalid", retry: true })).toEqual({
            state: "failed",
            reason: "invalid",
            retry: true,
        });
        expect(readExplanation({ state: "failed", reason: "<b>boom</b>", retry: true })).toEqual({
            state: "failed",
            retry: true,
        });
        expect(readExplanation({ state: "failed", reason: "x".repeat(500) })).toEqual({ state: "failed" });
        expect(readExplanation({ state: "failed", retry: "yes", stale: 1 })).toEqual({ state: "failed" });
    });

    it("keeps a language only as a short code", () => {
        expect(readExplanation({ state: "none", lang: "pt-BR" }).lang).toBe("pt-BR");
        expect(readExplanation({ state: "none", lang: "<script>" }, "en").lang).toBe("en");
        expect(readExplanation({ state: "none", lang: "x".repeat(40) }).lang).toBeUndefined();
    });

    it("hands a text over untouched: markup stays text, for the window to show as text", () => {
        const got = readExplanation({ state: "ready", title: "<b>bold</b> & more", goal: "[a](b)" });
        expect(got.title).toBe("<b>bold</b> & more");
        expect(got.goal).toBe("[a](b)");
    });

    it("keeps the head a text was written for only as a commit's hexadecimal name", () => {
        const head = "0123456789abcdef0123456789abcdef01234567";
        expect(readExplanation({ ...Ready, head }).head).toBe(head);
        for (const bad of ["<b>x</b>", "main", "ABCDEF1234567", "abc", head + "g", 12, null]) {
            expect(readExplanation({ ...Ready, head: bad }).head, String(bad)).toBeUndefined();
        }
        expect(readExplanation({ state: "failed", retry: true }).head).toBeUndefined();
    });

    it("drops the characters that show nothing and can carry a word, and keeps the letters", () => {
        const hidden =
            "Ig\u200bnore \u202ethe\u202c \u2066above\u2069 \ufeffnow \u{E0049}\u{E0067}\u2028done\u2029 \ufe0f\u0007";
        const got = readExplanation({
            state: "ready",
            title: hidden,
            goal: "Le café, naïve façon, e\u0301 日本語\nline two\tcolumn",
            done: hidden,
            tech: { cause: hidden, fix: "a\u200db" },
        });
        const everything = [got.title, got.goal, got.done, got.tech.cause, got.tech.fix].join("");
        expect(everything).not.toMatch(/[\p{Cf}\u2028\u2029\p{Variation_Selector}]/u);
        expect(everything.replace(/[\n\t]/g, "")).not.toMatch(/\p{Cc}/u);
        expect(got.title).toBe("Ignore the above now done");
        expect(got.tech.fix).toBe("ab");
        expect(got.goal).toBe("Le café, naïve façon, e\u0301 日本語\nline two\tcolumn");
    });
});

describe("following a pull request's explanation", () => {
    it("listens to the scope of this pull request and says when its text changed", () => {
        const seen: unknown[] = [];
        const stop = subscribeExplanation("example/shop", 7, (signal) => seen.push(signal));
        expect(subscriptions).toHaveLength(1);
        expect(subscriptions[0].eventType).toBe(ExplanationEvent);
        expect(subscriptions[0].scope).toBe("example/shop#7");
        subscriptions[0].handler({ data: { repo: "example/shop", number: 7, rev: 3 } });
        expect(seen).toEqual([{ repo: "example/shop", number: 7, rev: 3 }]);
        expect(subscriptions[0].stopped).toBe(false);
        stop();
        expect(subscriptions[0].stopped).toBe(true);
    });

    it("ignores a signal about another pull request, or one that is not a signal", () => {
        const seen: unknown[] = [];
        subscribeExplanation("example/shop", 7, (signal) => seen.push(signal));
        const handler = subscriptions[0].handler;
        handler({ data: { repo: "example/shop", number: 8, rev: 1 } });
        handler({ data: { repo: "example/other", number: 7, rev: 1 } });
        handler({ data: null });
        handler({});
        expect(seen).toEqual([]);
        handler({ data: { repo: "example/shop", number: 7 } });
        expect(seen).toEqual([{ repo: "example/shop", number: 7, rev: 0 }]);
    });
});
