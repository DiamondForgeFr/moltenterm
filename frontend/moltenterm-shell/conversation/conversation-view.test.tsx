// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What the conversation view draws (FR-CONV-002, #3069), from the states of a session: a reason where there is no
// conversation, never an empty list, and each row as the developer reads it, in both languages. The tests run in a plain
// Node environment, so the virtualised list draws its frame here and its rows are drawn one by one, as the list does.

import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import { I18nModel } from "../i18n/i18n";
import {
    conversationRows,
    ConversationState,
    ConvItem,
    ConvToolCall,
    ConvTurn,
    emptyConversation,
} from "./conversation-model";
import { ConversationRowView, ConversationView } from "./conversation-view";

afterEach(async () => {
    I18nModel.getInstance().setLanguageSetting("en");
    await I18nModel.getInstance().whenReady();
});

async function inFrench() {
    I18nModel.getInstance().setLanguageSetting("fr");
    await I18nModel.getInstance().whenReady();
}

const item = (key: string, kind: ConvItem["kind"], extra: Partial<ConvItem> = {}): ConvItem => ({
    key,
    rev: 1,
    kind,
    ...extra,
});
const call = (extra: Partial<ConvToolCall> = {}): ConvToolCall => ({ name: "Bash", family: "command", ...extra });
const ready = (turns: ConvTurn[], extra: Partial<ConversationState> = {}): ConversationState => ({
    ...emptyConversation("ready"),
    turns,
    ...extra,
});

function rows(state: ConversationState): string {
    return conversationRows(state)
        .map((row) => renderToStaticMarkup(<ConversationRowView kind={row.kind} item={row.item} tool={row.tool} />))
        .join("\n");
}

describe("the states the view stands in", () => {
    it("reads the session while wavesrv has not looked yet", () => {
        const html = renderToStaticMarkup(<ConversationView state={emptyConversation()} />);
        expect(html).toContain('data-status="loading"');
        expect(html).toContain('data-testid="conversation-loading"');
        expect(html).toContain("Reading the session…");
        expect(html).not.toContain("conversation-list");
    });

    it("says why there is no conversation, in the interface language, instead of an empty list", async () => {
        const state: ConversationState = {
            ...emptyConversation("reason"),
            message: "The conversation view is not available for gemini yet.",
            messagetext: { code: "conversation.agent", vars: { agent: "Gemini" } },
        };
        const html = renderToStaticMarkup(<ConversationView state={state} />);
        expect(html).toContain('data-testid="conversation-reason"');
        expect(html).toContain("No conversation to show");
        expect(html).toContain("The conversation view is not available for Gemini yet.");
        expect(html).not.toContain("conversation-list");
        await inFrench();
        const french = renderToStaticMarkup(<ConversationView state={state} />);
        expect(french).toContain("Aucune conversation à afficher");
        expect(french).toContain("La vue conversation n&#x27;est pas encore disponible pour Gemini.");
    });

    it("shows the English the server sent when its code is not one the window knows", () => {
        const state: ConversationState = {
            ...emptyConversation("reason"),
            message: "A reason from a newer wavesrv.",
            messagetext: { code: "conversation.fromthefuture" },
        };
        expect(renderToStaticMarkup(<ConversationView state={state} />)).toContain("A reason from a newer wavesrv.");
    });

    it("says there is no message yet for a session that is readable and has none", () => {
        const html = renderToStaticMarkup(<ConversationView state={ready([])} />);
        expect(html).toContain('data-testid="conversation-empty"');
        expect(html).toContain("No message yet");
        expect(html).not.toContain("conversation-list");
        const stopped = renderToStaticMarkup(<ConversationView state={ready([], { ended: true })} />);
        expect(stopped).toContain("No message yet");
    });

    it("draws the list of a conversation as a log, with no control in it", () => {
        const html = renderToStaticMarkup(
            <ConversationView state={ready([{ key: "o0", rev: 1, items: [item("o0", "user", { text: "hello" })] }])} />
        );
        expect(html).toContain('data-testid="conversation-list"');
        expect(html).toContain('role="log"');
        expect(html).toContain('aria-label="Conversation"');
        expect(html).not.toMatch(/<(button|input|textarea|select)/);
    });
});

describe("the rows", () => {
    it("draws the developer's message as the text they wrote, never as markup", () => {
        const html = rows(
            ready([
                {
                    key: "o0",
                    rev: 1,
                    items: [item("o0", "user", { text: "Fix <b>the</b> cart\n  and `keep` **this**" })],
                },
            ])
        );
        expect(html).toContain('aria-label="Your message"');
        expect(html).toContain("Fix &lt;b&gt;the&lt;/b&gt; cart\n  and `keep` **this**");
        expect(html).not.toContain("<b>");
    });

    it("notes a message that was cut, and a message the agent has not taken yet", () => {
        const html = rows(
            ready([
                {
                    key: "o0",
                    rev: 1,
                    items: [
                        item("o0", "user", { text: "long", cut: true }),
                        item("o9", "queued", { text: "and then" }),
                    ],
                },
            ])
        );
        expect(html).toContain("Shortened here. The whole text is in the terminal.");
        expect(html).toContain('aria-label="Your message, waiting for the agent"');
        expect(html).toContain("Waiting for the agent");
        expect(html).toContain("data-queued");
    });

    it("draws the agent's text as Markdown", () => {
        const html = rows(
            ready([{ key: "o0", rev: 1, items: [item("o1", "text", { text: "It is **done**: see `a.go`." })] }])
        );
        expect(html).toContain('aria-label="The agent&#x27;s reply"');
        expect(html).toContain("<strong>done</strong>");
        expect(html).toContain("<code>a.go</code>");
    });

    it("draws a call as a flat row with its family, its target and what it changed", () => {
        const html = rows(
            ready([
                {
                    key: "o0",
                    rev: 1,
                    ended: true,
                    items: [
                        item("o1", "tool", {
                            tool: call({
                                name: "Edit",
                                family: "edit",
                                target: "src/cart.go",
                                added: 12,
                                removed: 3,
                                done: true,
                            }),
                        }),
                        item("o2", "tool", {
                            tool: call({ name: "Bash", family: "command", target: "go test ./...", done: true }),
                        }),
                        item("o3", "tool", { tool: call({ name: "TodoWrite", family: "other", done: true }) }),
                    ],
                },
            ])
        );
        expect(html).toContain('data-family="edit"');
        expect(html).toMatch(/mt-conv-tool-name">Edit</);
        expect(html).toContain("src/cart.go");
        expect(html).toContain('mt-conv-tool-added">+12');
        expect(html).toContain('mt-conv-tool-removed">−3');
        expect(html).toMatch(/mt-conv-tool-name">Run</);
        expect(html).toContain("go test ./...");
        // A tool that has no family of its own says its own name.
        expect(html).toMatch(/mt-conv-tool-name">TodoWrite</);
        expect(html).not.toContain("Waiting for the result");
    });

    it("says what a call waits for only while the transcript says it does", () => {
        const open = (
            extra: Partial<ConvToolCall>,
            state: Partial<ConversationState> = {},
            turn: Partial<ConvTurn> = {}
        ) => rows(ready([{ key: "o0", rev: 1, items: [item("o1", "tool", { tool: call(extra) })], ...turn }], state));
        expect(open({})).toContain("Waiting for the result");
        expect(open({ approval: true })).toContain("Waiting for your permission");
        expect(open({ error: true, done: true })).toContain("Failed");
        expect(open({ toolarge: true, done: true })).toContain("Output too large to show");
        // No evidence the call still runs: the agent stopped, or the turn went on.
        expect(open({}, { ended: true })).not.toContain("Waiting for the result");
        expect(open({}, {}, { ended: true })).not.toContain("Waiting for the result");
        expect(open({ approval: true }, { ended: true })).not.toContain("Waiting for your permission");
    });

    it("shows what the view cannot read as shown in the terminal, with how many records it stands for", () => {
        const html = rows(
            ready([
                {
                    key: "o0",
                    rev: 1,
                    items: [
                        item("o1", "unknown", { text: "system future", count: 1 }),
                        item("o2", "unknown", { text: "record", count: 3 }),
                    ],
                },
            ])
        );
        expect(html).toContain("Shown in the terminal");
        expect(html).toContain("Shown in the terminal (3)");
        expect(html).not.toContain("system future");
    });

    it("says an image is shown in the terminal until the view draws it, for a turn that opens with one", () => {
        const html = rows(
            ready([
                {
                    key: "o0",
                    rev: 1,
                    items: [item("o1", "image", { count: 1 }), item("o2", "image", { count: 2 })],
                },
            ])
        );
        expect(html).toContain("An image is shown in the terminal");
        expect(html).toContain("2 images are shown in the terminal");
        expect(html.match(/data-testid="conversation-image"/g)).toHaveLength(2);
        expect(html).not.toContain("<img");
    });

    it("draws a compaction, an interruption, earlier messages and the end of the agent", () => {
        const html = rows(
            ready([{ key: "o0", rev: 1, interrupted: true, items: [item("o1", "compact")] }], {
                earlier: true,
                ended: true,
            })
        );
        expect(html).toContain("Conversation compacted here");
        expect(html).toContain('role="separator"');
        expect(html).toContain("Interrupted");
        expect(html).toContain("Earlier messages are shown in the terminal.");
        expect(html).toContain("The agent has stopped. This is its last session.");
    });

    it("speaks French, with no key left bare", async () => {
        await inFrench();
        const html = rows(
            ready(
                [
                    {
                        key: "o0",
                        rev: 1,
                        interrupted: true,
                        items: [
                            item("o1", "user", { text: "Salut", cut: true }),
                            item("o2", "queued", { text: "Ensuite" }),
                            item("o3", "tool", {
                                tool: call({ family: "read", target: "a.go", error: true, done: true }),
                            }),
                            item("o4", "tool", { tool: call({ family: "search", approval: true }) }),
                            item("o5", "tool", { tool: call({ family: "web", toolarge: true, done: true }) }),
                            item("o6", "tool", { tool: call({ family: "agent" }) }),
                            item("o7", "unknown", { count: 2 }),
                            item("o8", "compact"),
                            item("o9", "image", { count: 1 }),
                            item("o10", "image", { count: 3 }),
                        ],
                    },
                ],
                { earlier: true }
            )
        );
        const stopped = rows(
            ready([{ key: "o0", rev: 1, items: [item("o1", "user", { text: "Salut" })] }], { ended: true })
        );
        for (const text of [
            "Votre message",
            "Raccourci ici.",
            "En attente de l&#x27;agent",
            "Lecture",
            "Échec",
            "Recherche",
            "Web",
            "En attente de votre autorisation",
            "Sortie trop volumineuse pour être affichée",
            "En attente du résultat",
            "Affiché dans le terminal (2)",
            "Une image s&#x27;affiche dans le terminal",
            "3 images s&#x27;affichent dans le terminal",
            "Conversation compactée ici",
            "Interrompu",
            "Les messages plus anciens s&#x27;affichent dans le terminal.",
        ]) {
            expect(html, text).toContain(text);
        }
        expect(stopped).toContain("L&#x27;agent s&#x27;est arrêté.");
        expect(html + stopped).not.toMatch(/conversation\.[a-zA-Z.]+/);
    });
});
