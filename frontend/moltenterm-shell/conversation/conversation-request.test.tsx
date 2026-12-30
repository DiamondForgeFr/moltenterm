// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// How a request the developer did not type is drawn (FR-CONV-007, #3166): who asks, what, with what and where it stands, its
// whole form in place, and above all what is not one, which stays the developer's message. Like the view's other tests they
// draw one frame in a plain Node environment: what was unfolded is given through the folds' store.

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import type { AgentStateInfo } from "../agent-state-model";
import { I18nModel } from "../i18n/i18n";
import { ConversationEnvContext } from "./conversation-env";
import { makeFoldStore } from "./conversation-folds";
import { ConversationState, ConvItem, ConvTurn, emptyConversation, NoEarlier } from "./conversation-model";
import { DetailOf, Read } from "./conversation-request-detail";
import { TurnView } from "./conversation-turn";
import { RequestsProvider, requestStand } from "./request-context";
import type { ConvRequest, ConvRequests } from "./request-model";

afterEach(async () => {
    I18nModel.getInstance().setLanguageSetting("en");
    await I18nModel.getInstance().whenReady();
});

/** The view's own files, without their comment lines. */
const Sources = readdirSync(__dirname)
    .filter((file) => /\.tsx?$/.test(file) && !/\.test\./.test(file))
    .map((file) => ({ file, code: readFileSync(join(__dirname, file), "utf8").replace(/^\s*\/\/.*$/gm, "") }));

const Line = "[From MoltenTerm] Resume PR #51: finish it. Full brief: /private/moltenterm/handoffs/a1/brief.md";

const message = (text = Line, extra: Partial<ConvItem> = {}): ConvItem => ({
    key: "o1",
    rev: 1,
    kind: "user",
    text,
    at: 1000,
    ...extra,
});

const pull: ConvRequest = {
    id: "r1",
    kind: "prresume",
    params: { pr: "51" },
    click: true,
    to: "Jules",
    at: 1000,
    marks: [
        { kind: "pr", label: "#51", title: "The promo code" },
        { kind: "ticket", label: "#48" },
    ],
};

const comments: ConvRequest = {
    id: "r2",
    kind: "pagecomments",
    params: { count: "2", page: "Your cart" },
    click: true,
    to: "Jules",
    at: 1000,
    marks: [
        { kind: "image", n: 1, title: "The total is wrong" },
        { kind: "image", n: 2, title: "This button moves" },
        { kind: "page", label: "Your cart", branch: "fix/51" },
    ],
};

const fromAgent: ConvRequest = {
    id: "r3",
    kind: "agent",
    params: { text: "Tell me when a promo code is refused." },
    from: { name: "Malo", agent: "somecli", agentname: "Some CLI", project: "demo-docs" },
    reply: true,
    to: "Jules",
    at: 1000,
    marks: [{ kind: "file", label: "docs/promo.md", title: "12-30" }],
};

const agentOf = (state: AgentStateInfo["state"], extra: Partial<AgentStateInfo> = {}): AgentStateInfo => ({
    blockid: "b1",
    version: 1,
    state,
    since: 1000,
    ...extra,
});

type Options = {
    requests?: ConvRequests[];
    open?: boolean;
    waits?: boolean;
    agent?: AgentStateInfo;
    folds?: Record<string, boolean>;
    turns?: ConvTurn[];
};

function draw(items: ConvItem[], options: Options = {}): string {
    const turn: ConvTurn = { key: items[0].key, rev: 1, start: 1000, items, ended: !options.open };
    const state: ConversationState = {
        ...emptyConversation("ready"),
        turns: options.turns ?? [turn],
        requests: options.requests,
    };
    return renderToStaticMarkup(
        <ConversationEnvContext.Provider value={{ folds: makeFoldStore(options.folds ?? {}) }}>
            <RequestsProvider state={state} earlier={NoEarlier} agent={options.agent} asking={false}>
                <TurnView turn={turn} open={options.open === true} waits={options.waits} />
            </RequestsProvider>
        </ConversationEnvContext.Provider>
    );
}

const asOne = (request: ConvRequest, options: Options = {}, text = Line) =>
    draw([message(text)], { ...options, requests: [{ key: "o1", requests: [request] }] });

const Entry = 'data-testid="conversation-request"';
const Bubble = 'data-testid="conversation-user"';

describe("what is a request (AC-4)", () => {
    it("is only what wavesrv says is one: the same text without a record is the developer's message", () => {
        const html = draw([message()]);
        expect(html).not.toContain(Entry);
        expect(html).toContain(Bubble);
        expect(html).toContain("[From MoltenTerm] Resume PR #51");
    });

    it("is one message, not the next one with the same words", () => {
        const html = draw([message(), message(Line, { key: "o2" })], { requests: [{ key: "o1", requests: [pull] }] });
        expect(html.split(Entry)).toHaveLength(2);
        expect(html.split(Bubble)).toHaveLength(2);
        expect(html.indexOf(Entry)).toBeLessThan(html.indexOf(Bubble));
    });

    it("is never a message that waits in the agent's queue, nor the agent's own text", () => {
        for (const kind of ["queued", "text"] as const) {
            expect(asOne(pull), "the message itself").toContain(Entry);
            const html = draw([message(Line, { kind })], { requests: [{ key: "o1", requests: [pull] }] });
            expect(html, kind).not.toContain(Entry);
        }
    });

    it("keeps what the developer wrote after the line, and their images, as their message", () => {
        const rest = draw([message(`${Line} and check the invoice`)], {
            requests: [{ key: "o1", requests: [pull], rest: "and check the invoice" }],
        });
        expect(rest).toContain(Entry);
        expect(rest).toMatch(new RegExp(`${Bubble}[^>]*>and check the invoice<`));
        const image = draw([message(Line, { images: [{ n: 1 }] })], { requests: [{ key: "o1", requests: [pull] }] });
        expect(image).toContain(Entry);
        expect(image.split('data-testid="image-mark"')).toHaveLength(2);
        expect(image).not.toContain("conversation-copy-message");
    });

    it("keeps an image where the developer put it in the words they wrote after the line (#3159)", () => {
        const own = "the total here is wrong";
        const text = `${Line} ${own}`;
        const pos = text.length - " is wrong".length;
        const html = draw([message(text, { images: [{ n: 1, pos }] })], {
            requests: [{ key: "o1", requests: [pull], rest: own }],
        });
        const bubble = html.slice(html.indexOf(Bubble));
        expect(bubble).toMatch(/>the total here<button[^>]*data-testid="image-mark".*<\/button> is wrong</);
    });

    it("draws each request of a message that holds several", () => {
        const html = draw([message()], { requests: [{ key: "o1", requests: [pull, { ...comments, id: "r9" }] }] });
        expect(html.split(Entry)).toHaveLength(3);
        expect(html).not.toContain(Bubble);
    });

    // The decision is wavesrv's (pkg/molten/agentrequest/match.go): no file that carries the requests to the entry, the
    // turn that draws an entry or a bubble first among them, may read a message's words for it.
    it("is decided nowhere in the window's code", () => {
        const files = Sources.filter((s) => /request-(?:model|context)"|useRequestsOf/.test(s.code)).map((s) => s.file);
        expect(files).toEqual(
            expect.arrayContaining([
                "conversation-turn.tsx",
                "conversation-request.tsx",
                "conversation-request-detail.tsx",
            ])
        );
        for (const { file, code } of Sources.filter((s) => files.includes(s.file) || s.file.startsWith("request-"))) {
            expect(code, file).not.toMatch(
                /\[From|From MoltenTerm|startsWith|\.text\b(?!s)[^\n]*(?:match|test|includes|indexOf)/
            );
        }
    });
});

describe("the entry (AC-1)", () => {
    it("says who asks, whether a click asked for it, when, and what, without the line or a path of MoltenTerm", () => {
        const html = asOne(pull);
        expect(html).toContain('aria-label="Request from MoltenTerm"');
        expect(html).toContain("<b>MoltenTerm</b>");
        expect(html).toContain("at your request");
        expect(html).toContain("<time");
        expect(html).toContain("Pick up pull request #51 and finish it.");
        expect(html).not.toContain("/private/moltenterm");
        expect(html).not.toContain("[From MoltenTerm]");
        expect(asOne({ ...pull, click: false })).toContain("without a click from you");
    });

    it("says the same in French", async () => {
        I18nModel.getInstance().setLanguageSetting("fr");
        await I18nModel.getInstance().whenReady();
        const html = asOne(pull);
        expect(html).toContain("à votre demande");
        expect(html).toContain("Reprendre la pull request #51 et la finir.");
        expect(html).toContain("Voir la demande");
    });

    it("names another agent, its tool and its project, and keeps its own words", () => {
        const html = asOne(fromAgent);
        expect(html).toContain('aria-label="Request from Malo"');
        expect(html).toContain("Some CLI · demo-docs");
        expect(html).toContain("Tell me when a promo code is refused.");
        expect(html).toContain("answer expected");
        expect(html).not.toContain("at your request");
    });

    it("shows the words of another agent as text, never as markup", () => {
        const html = asOne({ ...fromAgent, params: { text: "<img src=x onerror=alert(1)> **now**" } });
        expect(html).toContain("&lt;img src=x onerror=alert(1)&gt; **now**");
        expect(html).not.toContain("<img src=x");
    });

    it("marks what comes with it, each with what it is", () => {
        const marks = asOne(pull);
        expect(marks).toContain('data-kind="pr" data-tip="The promo code"');
        expect(marks).toContain("#48");
        const page = asOne(comments);
        expect(page).toContain('data-kind="page" data-tip="The page you were looking at, on the branch fix/51"');
        expect(page.match(/mt-conv-req-n">\d</g)).toHaveLength(2);
        expect(asOne(fromAgent)).toContain("@docs/promo.md");
        expect(asOne(fromAgent)).toContain('data-tip="lines 12 to 30"');
    });

    it("cuts a long sentence at three lines until it is unfolded, and says the keyboard which it is", () => {
        const folded = asOne(fromAgent);
        expect(folded).toContain('class="mt-conv-req-says mt-conv-req-cut"');
        expect(folded).toMatch(/<button type="button"[^>]*aria-expanded="false"[^>]*>See the request/);
        expect(folded).not.toContain('data-testid="request-detail"');
        const shown = asOne(fromAgent, { folds: { "request:r3": true } });
        expect(shown).toContain('class="mt-conv-req-says"');
        const detail = /aria-expanded="true" aria-controls="([^"]+)"/.exec(shown);
        expect(shown).toContain(`id="${detail?.[1]}" data-testid="request-detail"`);
        const css = readFileSync(join(__dirname, "conversation-request.css"), "utf8");
        expect(css).toMatch(/\.mt-conv-req-cut \{[^}]*-webkit-line-clamp: 3;/);
    });
});

describe("where it stands (AC-2)", () => {
    it("says the agent's own outcome", () => {
        const done = asOne({ ...pull, outcome: { state: "done", text: "The tests pass." } });
        expect(done).toContain('data-state="done"');
        expect(done).toContain("<b>Done.</b> The tests pass.");
        const needs = asOne({ ...pull, outcome: { state: "needsyou", text: "A key is missing." } });
        expect(needs).toContain("<b>It needs you.</b> A key is missing.");
    });

    it("says nothing when nothing tells", () => {
        expect(asOne(pull)).not.toContain('data-testid="request-standing"');
        expect(asOne(pull, { open: true })).not.toContain('data-testid="request-standing"');
        expect(asOne(pull, { open: true, agent: agentOf("idle") })).not.toContain('data-testid="request-standing"');
        const background = agentOf("working", { background: true });
        expect(asOne(pull, { open: true, agent: background })).not.toContain('data-testid="request-standing"');
    });

    it("says the agent is on it and since when, once: the turn does not say it works a second time", () => {
        const html = asOne(pull, { open: true, agent: agentOf("working") });
        expect(html).toContain('data-state="running"');
        expect(html).toContain("<b>Jules is on it,</b>");
        expect(html).toContain("mt-conv-time");
        expect(html).not.toContain('data-testid="conversation-working"');
        // A message of the developer's still has the turn say it.
        expect(draw([message()], { open: true, agent: agentOf("working") })).toContain(
            'data-testid="conversation-working"'
        );
    });

    it("says the agent waits for the developer, with what it asked", () => {
        const agent = agentOf("waiting", { message: "Allow npm test?" });
        const html = asOne(pull, { open: true, waits: true, agent });
        expect(html).toContain("<b>It needs you.</b> Allow npm test?");
    });

    it("takes the reason from the question asked, and leaves it to the card when one asks", () => {
        const asking: ConvTurn = {
            key: "o1",
            rev: 1,
            items: [
                {
                    key: "o2",
                    rev: 1,
                    kind: "tool",
                    tool: { name: "Ask", family: "question", asked: [{ question: "Which key?" }] },
                },
            ],
        };
        const state = { ...emptyConversation("ready"), turns: [asking] };
        const waiting = agentOf("waiting", { message: "It asks for permission" });
        expect(requestStand(state, waiting, false)).toEqual({ state: "waiting", reason: "Which key?" });
        const none = emptyConversation("ready");
        expect(requestStand(none, waiting, false)).toEqual({ state: "waiting", reason: "It asks for permission" });
        expect(requestStand(none, agentOf("working", { message: "x" }), true)).toEqual({
            state: "waiting",
            reason: "",
        });
    });
});

describe("the whole request (AC-3, AC-6)", () => {
    const detail = (request: ConvRequest, read: Read, folds: Record<string, boolean> = {}) =>
        renderToStaticMarkup(
            <ConversationEnvContext.Provider value={{ folds: makeFoldStore(folds) }}>
                <DetailOf request={request} message={Line} read={read} />
            </ConversationEnvContext.Provider>
        );
    const Raw = { "request:r1:raw": true, "request:r3:raw": true };

    it("says what is left, what is asked, and the raw text at the end, folded", () => {
        const read: Read = {
            state: "ready",
            whole: {
                left: [{ kind: "checks", name: "Tests" }, { kind: "draft" }],
                line: "the typed line",
                brief: "# Brief",
            },
        };
        const html = detail(pull, read);
        const order = ["What is left", "The check Tests fails.", "still a draft", "What is asked", "Raw text"];
        const places = order.map((text) => html.indexOf(text));
        expect(places).toEqual([...places].sort((a, b) => a - b));
        expect(places[0]).toBeGreaterThanOrEqual(0);
        expect(html).not.toContain("the typed line");
        const raw = detail(pull, read, Raw);
        expect(raw).toContain("the typed line\n\n# Brief</pre>");
    });

    it("lists the comments with their numbers, and what another agent said and sent", () => {
        const page = detail(comments, {
            state: "ready",
            whole: {
                comments: [
                    { n: 1, text: "The total is wrong", element: ".total" },
                    { n: 2, text: "It moves" },
                ],
            },
        });
        expect(page.match(/data-testid="request-comment"/g)).toHaveLength(2);
        expect(page).toContain("The total is wrong<small>.total</small>");
        const agent = detail(fromAgent, {
            state: "ready",
            whole: { context: "The page is being rewritten.", files: [{ name: "docs/promo.md", lines: "12-30" }] },
        });
        expect(agent).toContain("The page is being rewritten.");
        expect(agent).toContain("File attached");
        expect(agent).toContain("lines 12 to 30");
        expect(agent).toContain("Jules answers Malo, not you.");
        // The sentence of the entry is what it asks: it is not said twice.
        expect(agent).not.toContain("What is asked");
    });

    it("falls back on what the transcript holds when wavesrv kept no line", () => {
        expect(detail(pull, { state: "ready", whole: {} }, Raw)).toContain("[From MoltenTerm] Resume PR #51");
    });

    it("says a request is no longer kept, and still gives what the agent received", () => {
        const html = detail({ ...pull, gone: true }, { state: "gone" }, Raw);
        expect(html).toContain("no longer kept: MoltenTerm keeps it for 30 days");
        expect(html).toContain("[From MoltenTerm] Resume PR #51");
        expect(html).not.toContain("What is asked");
        expect(detail(pull, { state: "failed" })).toContain("could not be read");
        expect(detail(pull, { state: "loading" })).toContain("Reading the request…");
    });

    it("draws the pictures of a request no longer kept as numbers that open nothing", () => {
        const html = asOne({ ...comments, gone: true });
        expect(html.match(/data-kind="count"/g)).toHaveLength(2);
        expect(html).not.toContain('data-testid="request-picture"');
        expect(html).toContain('data-tip="The total is wrong"');
    });
});
