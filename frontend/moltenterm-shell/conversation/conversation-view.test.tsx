// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What the conversation view draws (FR-CONV-002, #3069), from the states of a session: a reason where there is no
// conversation, never an empty list, and each turn as the developer reads it (steps, answer, copy, images, state), in both
// languages. The tests run in a plain Node environment, so the virtualised list draws its frame here and its turns are drawn
// one by one, as the list does; what the developer unfolded is given to the turn through the folds' store.

import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentStateInfo } from "../agent-state-model";
import type { CompanionImage } from "../companion/companion-tips-model";
import { I18nModel } from "../i18n/i18n";
import { ConversationEnv, ConversationEnvContext } from "./conversation-env";
import { makeFoldStore } from "./conversation-folds";
import { ConversationImages, MessageText, RecordedMark } from "./conversation-images";
import { LiveStrip, questionWaiting } from "./conversation-live";
import {
    ConversationState,
    ConvImage,
    ConvItem,
    ConvSubagent,
    ConvToolCall,
    ConvTurn,
    emptyConversation,
} from "./conversation-model";
import { ToolHeader } from "./conversation-parts";
import { planTurn, WorkBlock } from "./conversation-steps";
import { EarlierLine, TurnView } from "./conversation-turn";
import { ConversationView } from "./conversation-view";
import { forgetSentPictures, holdSentPicture } from "./sent-pictures";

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
const turnOf = (items: ConvItem[], extra: Partial<ConvTurn> = {}): ConvTurn => ({
    key: "o0",
    rev: 1,
    start: 1000,
    items,
    ...extra,
});

// A turn drawn the way the list draws it. folds: what the developer already unfolded or folded.
function draw(
    turn: ConvTurn,
    options: { open?: boolean; folds?: Record<string, boolean>; env?: Partial<ConversationEnv> } = {}
): string {
    const env: ConversationEnv = { folds: makeFoldStore(options.folds ?? {}), ...options.env };
    return renderToStaticMarkup(
        <ConversationEnvContext.Provider value={env}>
            <TurnView turn={turn} open={options.open === true} />
        </ConversationEnvContext.Provider>
    );
}

// The key under which a turn's work folds, as the list gives it.
function workKey(turn: ConvTurn, open = false): string {
    const block = planTurn(turn, open).blocks.find((b): b is WorkBlock => b.kind === "work");
    return block.key;
}

const bash = (key: string, extra: Partial<ConvToolCall> = {}) =>
    item(key, "tool", { tool: call({ done: true, ...extra }) });

const worked = (extra: Partial<ConvTurn> = {}) =>
    turnOf(
        [
            item("o0", "user", { text: "Rename the greeting" }),
            item("o1", "text", { text: "I read the file first. Then I change it.", at: 2000 }),
            item("o2", "tool", {
                at: 3000,
                tool: call({ name: "Read", family: "read", target: "src/secret-name.go", done: true }),
            }),
            item("o3", "text", { text: "Now the edit.", at: 4000 }),
            item("o4", "tool", {
                at: 5000,
                tool: call({
                    name: "Edit",
                    family: "edit",
                    target: "src/secret-name.go",
                    added: 3,
                    removed: 1,
                    done: true,
                    edits: [
                        {
                            path: "src/secret-name.go",
                            kind: "update",
                            added: 3,
                            removed: 1,
                            diff: "@@ -1,2 +1,4 @@\n package main\n-func greet() {}\n+func hello() {}\n+\n+var _ = hello\n",
                        },
                    ],
                }),
            }),
            item("o5", "tool", {
                at: 6000,
                tool: call({
                    target: "go test ./...",
                    input: '{"command":"go test ./...","description":"Run the tests"}',
                    result: "ok  example/pkg 0.2s",
                    done: true,
                }),
            }),
            item("o6", "text", { text: "Renamed it. **All tests pass.**", at: 9000 }),
        ],
        { ended: true, end: 9500, ...extra }
    );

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
        expect(html).not.toContain("conversation-starts");
        const stopped = renderToStaticMarkup(<ConversationView state={ready([], { ended: true })} />);
        expect(stopped).toContain("No message yet");
    });

    it("offers a few starting points to an empty session, only where a message field takes them", async () => {
        const html = renderToStaticMarkup(<ConversationView state={ready([])} onStart={() => {}} />);
        expect(html).toContain('data-testid="conversation-starts"');
        expect(html).not.toContain('data-testid="conversation-empty"');
        expect(html.match(/data-testid="conversation-start-/g)).toHaveLength(4);
        expect(html).toContain("Nothing is sent until you send it.");
        await inFrench();
        const french = renderToStaticMarkup(<ConversationView state={ready([])} onStart={() => {}} />);
        expect(french).toContain("Commencer par un message");
        expect(french).toContain("Rien n&#x27;est envoyé");
        // A session that has messages offers none.
        const full = renderToStaticMarkup(
            <ConversationView state={ready([turnOf([item("o0", "user", { text: "hi" })])])} onStart={() => {}} />
        );
        expect(full).not.toContain("conversation-starts");
    });

    it("draws the list of a conversation as a log, with no control in it", () => {
        const html = renderToStaticMarkup(
            <ConversationView state={ready([turnOf([item("o0", "user", { text: "hello" })])])} />
        );
        expect(html).toContain('data-testid="conversation-list"');
        expect(html).toContain('role="log"');
        expect(html).toContain('aria-label="Conversation"');
        expect(html).not.toMatch(/<(button|input|textarea|select)/);
    });
});

describe("the messages", () => {
    it("draws the developer's message as the text they wrote, never as markup, with a way to copy it", () => {
        const html = draw(turnOf([item("o0", "user", { text: "Fix <b>the</b> cart\n  and `keep` **this**" })]));
        expect(html).toContain('aria-label="Your message"');
        expect(html).toContain("Fix &lt;b&gt;the&lt;/b&gt; cart\n  and `keep` **this**");
        expect(html).not.toContain("<b>");
        expect(html).toContain('aria-label="Copy this message"');
    });

    it("notes a message that was cut, and a message the agent has not taken yet", () => {
        const html = draw(
            turnOf([item("o0", "user", { text: "long", cut: true }), item("o9", "queued", { text: "and then" })])
        );
        expect(html).toContain("Shortened here. The whole text is in the terminal.");
        expect(html).toContain('aria-label="Your message, waiting for the agent"');
        expect(html).toContain("Waiting for the agent");
        expect(html).toContain("data-queued");
    });

    it("draws the agent's text as Markdown, as the answer once the work is over, with a way to copy it", () => {
        const html = draw(turnOf([item("o1", "text", { text: "It is **done**: see `a.go`." })], { ended: true }));
        expect(html).toContain('aria-label="The agent&#x27;s reply"');
        expect(html).toContain("<strong>done</strong>");
        expect(html).toContain("<code>a.go</code>");
        expect(html).toContain('data-testid="conversation-answer"');
        expect(html).toContain('aria-label="Copy this text"');
        expect(html).toContain('aria-label="Copy the answer"');
    });
});

describe("the images of a message (AC-6)", () => {
    const text = (html: string) => html.replace(/<button[\s\S]*?<\/button>/g, "|").replace(/<[^>]*>/g, "");

    it("draws a picture at its place, never the placeholder or a link", () => {
        const found = { mime: "image/png", data: "AAAA" };
        const html = renderToStaticMarkup(<RecordedMark n={2} found={found} />);
        expect(html).toContain('<img src="data:image/png;base64,AAAA"');
        expect(html).toMatch(/<button[^>]*aria-label="Image 2"/);
        expect(html).toContain(">2</span>");
        expect(html).not.toContain("[Image");
        expect(html).not.toContain("<a ");
        // The keyboard reaches it as the pointer does, and it opens no preview on its own.
        expect(html).not.toContain("tabindex");
        expect(html).not.toContain("image-mark-preview");
    });

    it("says an image is being read, and says when it cannot be read", () => {
        const waiting = renderToStaticMarkup(<RecordedMark n={1} found={undefined} />);
        expect(waiting).toContain("df-domino-loader");
        expect(waiting).toContain('aria-busy="true"');
        const gone = renderToStaticMarkup(<RecordedMark n={1} found={null} />);
        expect(gone).toContain('aria-label="Image 1 could not be read"');
        expect(gone).toContain('data-tip="Image 1 could not be read"');
        expect(gone).not.toContain("<img");
    });

    it("says an image was not read for now apart from one that is gone (#3209)", () => {
        const unread = renderToStaticMarkup(<RecordedMark n={1} found={null} unread />);
        expect(unread).toContain('data-tip="Image 1 was not read for now: click to try again"');
        expect(unread).toContain("lucide-rotate-cw");
        expect(unread).not.toContain("could not be read");
        expect(unread).not.toContain("df-domino-loader");
    });

    it("draws an image this window sent from its first frame, and never for the same number of another message (#3209)", () => {
        const read = vi.fn(async () => null as CompanionImage);
        const shows = (blockId: string, at: number) =>
            renderToStaticMarkup(
                <ConversationImages blockId={blockId} loadImage={read}>
                    <MessageText text="see" images={[{ n: 1, at }]} />
                </ConversationImages>
            );
        holdSentPicture("sent-block", 1, 500, { mime: "image/png", data: "AAAA" });
        expect(shows("sent-block", 500)).toContain('<img src="data:image/png;base64,AAAA"');
        expect(shows("sent-block", 500)).not.toContain("df-domino-loader");
        for (const other of [shows("sent-block", 501), shows("other-block", 500)]) {
            expect(other).not.toContain("<img");
            expect(other).toContain("df-domino-loader");
        }
        expect(read).not.toHaveBeenCalled();
        forgetSentPictures("sent-block");
        expect(shows("sent-block", 500)).not.toContain("<img");
    });

    it("never asks for an image with no usable number, and says it cannot be read", () => {
        const html = renderToStaticMarkup(<MessageText text="" images={[{ n: 0 }, { n: -3 }]} at={10} />);
        expect(html.match(/aria-label="Image 0 could not be read"/g)).toHaveLength(2);
        expect(html).not.toContain("<img");
    });

    // #3159: the developer writes "look [picture] and [picture]"; the record keeps the place of each.
    it("draws each image where the developer put it in the text, in the order of their places", () => {
        const html = renderToStaticMarkup(
            <MessageText
                text={"Compare  with \nand say"}
                images={[
                    { n: 5, pos: 14 },
                    { n: 4, pos: 8 },
                ]}
            />
        );
        expect(text(html)).toBe("Compare | with |\nand say");
        expect(html.match(/data-n="(\d)"/g)).toEqual(['data-n="4"', 'data-n="5"']);
    });

    it("parts an image from the words it opens or closes, and keeps the text as it is without one", () => {
        const draws = (words: string, images: ConvImage[]) =>
            text(renderToStaticMarkup(<MessageText text={words} images={images} />));
        expect(draws("see", [{ n: 1, pos: 0 }])).toBe("| see");
        expect(draws("see", [{ n: 1, pos: 3 }])).toBe("see |");
        expect(draws("", [{ n: 1 }, { n: 2 }])).toBe("||");
        expect(draws(" see ", [])).toBe(" see ");
        // A record written before the places were kept, and one whose place is past the end of a text that was cut.
        expect(draws("see", [{ n: 1 }])).toBe("| see");
        expect(draws("see", [{ n: 1, pos: 90 }])).toBe("see |");
    });

    it("draws the images in the bubble of their message, one of images alone too", () => {
        const html = draw(
            turnOf([
                item("o0", "user", { text: "", images: [{ n: 1, at: 5 }] }),
                item("o1", "user", { text: "see", images: [{ n: 2, pos: 3 }] }),
            ])
        );
        expect(html.match(/data-testid="image-mark"/g)).toHaveLength(2);
        expect(html.match(/class="mt-conv-me-text"/g)).toHaveLength(2);
        expect(html).not.toContain("[Image");
        expect(html).not.toContain("shown in the terminal");
    });
});

describe("the steps of the agent's work (AC-2, AC-9)", () => {
    it("lists every step with its time and lines, the detail folded, and the whole list in one line that counts them", () => {
        const html = draw(worked());
        expect(html).toContain('data-testid="conversation-work"');
        expect(html).toContain("2 steps");
        expect(html).toContain("I read the file first");
        expect(html).toContain("Now the edit");
        expect(html.match(/data-testid="conversation-step"/g)).toHaveLength(2);
        expect(html).toContain('data-testid="conversation-step-lines"');
        expect(html).toContain("+3");
        expect(html).toContain("−1");
        // A step that ended says how long it took.
        expect(html).toContain('mt-conv-time">2 s');
        expect(html).toContain("<ol");
        // The detail is folded: nothing of the calls shows, and the whole list stays unfolded.
        expect(html).not.toContain("conversation-step-detail");
        expect(html).not.toContain("src/secret-name.go");
        expect(html).not.toContain("go test");
        expect(html).toContain('aria-expanded="false"');
        expect(html).toContain('aria-expanded="true"');
    });

    it("unfolds a step to what the agent said, the files it read, the diffs and the commands with their results", () => {
        const turn = worked();
        const key = workKey(turn);
        const html = draw(turn, { folds: { [`${key}/step:o3`]: true } });
        expect(html).toContain('data-testid="conversation-step-detail"');
        expect(html).toContain("src/secret-name.go");
        expect(html).toContain('data-testid="conversation-diff"');
        expect(html).toContain('data-kind="add"');
        expect(html).toContain('data-kind="del"');
        expect(html).toContain("func hello() {}");
        expect(html).toContain('aria-label="Copy the new code"');
        expect(html).toContain('data-testid="conversation-command"');
        expect(html).toContain("go test ./...");
        expect(html).toContain("ok  example/pkg 0.2s");
        expect(html).toContain('aria-label="Copy the command"');
        // The other step stays folded.
        expect(html.match(/data-testid="conversation-step-detail"/g)).toHaveLength(1);
    });

    it("says a step's first sentence once: its title is not the first line of its unfolded text again", () => {
        const turn = worked();
        const key = workKey(turn);
        // "Now the edit." is only the title of its step: no text is drawn under it.
        const only = draw(turn, { folds: { [`${key}/step:o3`]: true } });
        expect(only.match(/Now the edit/g)).toHaveLength(1);
        // The only text copy control left is the answer's own.
        expect(only.match(/data-testid="conversation-copy-text"/g)).toHaveLength(1);
        // "I read the file first. Then I change it.": the title says the first sentence, the detail the rest.
        const more = draw(turn, { folds: { [`${key}/step:o1`]: true } });
        expect(more.match(/I read the file first/g)).toHaveLength(1);
        expect(more).toContain("Then I change it.");
        expect(more.match(/data-testid="conversation-copy-text"/g)).toHaveLength(2);
    });

    it("has no control to unfold a step that has nothing to say beyond its title", () => {
        const turn = turnOf(
            [item("o0", "user", { text: "go" }), item("o1", "text", { text: "Looking around.", at: 2000 })],
            {}
        );
        const html = draw(turn, { open: true });
        expect(html).toContain("Looking around");
        expect(html).not.toContain('data-testid="conversation-step-toggle"');
    });

    it("shows a command in its own block only when the line of the call does not say it whole", () => {
        const draws = (extra: Partial<ConvToolCall>, texts: Partial<ConvItem> = {}) => {
            const turn = turnOf(
                [
                    item("o0", "user", { text: "go" }),
                    item("o1", "text", { text: "Running it.", at: 2000 }),
                    item("o2", "tool", { at: 3000, tool: call({ done: true, ...extra }), ...texts }),
                    item("o3", "text", { text: "Done.", at: 4000 }),
                ],
                { ended: true }
            );
            return draw(turn, { folds: { [`${workKey(turn)}/step:o1`]: true } });
        };
        // A short command on one line, whole in the line, with no output: the line is all there is, and it carries the copy.
        const short = draws({ target: "go vet ./...", input: '{"command":"go vet ./..."}' });
        expect(short.match(/>go vet \.\/\.\.\.</g)).toHaveLength(1);
        expect(short).not.toContain("mt-conv-code");
        expect(short).toContain('aria-label="Copy the command"');
        // With an output the command is still said once, by the line, which keeps the copy: the output is the one block.
        const output = draws({ target: "go vet ./...", input: '{"command":"go vet ./..."}', result: "ok" });
        expect(output.match(/>go vet \.\/\.\.\.</g)).toHaveLength(1);
        expect(output.match(/mt-conv-code/g)).toHaveLength(1);
        expect(output).toContain('data-testid="conversation-result"');
        expect(output).toContain('aria-label="Copy the command"');
        // With several lines, or cut: the block says more.
        const several = draws({ target: "echo a", input: '{"command":"echo a\\necho b"}' });
        expect(several).toContain("mt-conv-code");
        expect(several).toContain("echo b");
        const cut = draws({ target: "echo a", input: '{"command":"echo a', inputcut: true });
        expect(cut).toContain("mt-conv-code");
    });

    it("marks the hidden characters of a command it draws, as its copy does", () => {
        const turn = turnOf(
            [
                item("o0", "user", { text: "go" }),
                item("o1", "text", { text: "Running it.", at: 2000 }),
                item("o2", "tool", {
                    at: 3000,
                    tool: call({
                        done: true,
                        target: "rm report<U+202E>fdp",
                        input: '{"command":"rm report\u202Efdp\\necho ok"}',
                    }),
                }),
                item("o3", "text", { text: "Done.", at: 4000 }),
            ],
            { ended: true }
        );
        const html = draw(turn, { folds: { [`${workKey(turn)}/step:o1`]: true } });
        expect(html).toContain("rm report&lt;U+202E&gt;fdp");
        expect(html).not.toContain("\u202E");
    });

    it("folds the whole list into its one line, which keeps counting the steps", () => {
        const turn = worked();
        const html = draw(turn, { folds: { [`${workKey(turn)}:list`]: false } });
        expect(html).toContain("2 steps");
        expect(html).not.toContain('data-testid="conversation-step"');
        expect(html).toContain('aria-expanded="false"');
    });

    it("leaves a long diff's marks out of the text and draws them instead", () => {
        const turn = worked();
        const html = draw(turn, { folds: { [`${workKey(turn)}/step:o3`]: true } });
        const lines = [...html.matchAll(/mt-conv-diff-line" data-kind="(\w+)">([^<]*)</g)].map((m) => [m[1], m[2]]);
        expect(lines).toEqual([
            ["hunk", "@@ -1,2 +1,4 @@"],
            ["ctx", "package main"],
            ["del", "func greet() {}"],
            ["add", "func hello() {}"],
            ["add", " "],
            ["add", "var _ = hello"],
        ]);
    });

    it("makes a step of each task of the agent's plan, in its words, with the count of what is done", () => {
        const plan = (at: number, ...todos: [string, string][]) =>
            item(`p${at}`, "plan", { at, plan: todos.map(([text, status]) => ({ text, status })) });
        const turn = turnOf(
            [
                item("o0", "user", { text: "go" }),
                plan(2000, ["Read the code", "completed"], ["Rename", "in_progress"], ["Add a test", "pending"]),
                item("o2", "tool", { at: 2500, tool: call({ name: "Edit", family: "edit", done: true, added: 4 }) }),
            ],
            {}
        );
        const html = draw(turn, { open: true });
        expect(html).toContain("1 of 3 steps done");
        expect(html).toContain("Read the code");
        expect(html).toContain("Rename");
        expect(html).toContain("Add a test");
        // One step on the rail for each task: a done ring, the loader of the one in progress, a ring still to come.
        expect(html.match(/data-testid="conversation-step"/g)).toHaveLength(3);
        expect(html.match(/mt-conv-ring" data-done=""/g)).toHaveLength(1);
        expect(html.match(/mt-conv-ring"( role)/g)).toHaveLength(1);
        expect(html).toContain('data-status="doing"');
        expect(html).toContain('data-status="todo"');
        expect(html).toContain("df-domino-loader");
        expect(html).toContain("+4");
    });

    it("gives a done step of the plan the time it took, and none when two steps ended in the same instant", () => {
        const turn = turnOf(
            [
                item("o0", "user", { text: "go" }),
                item("p1", "plan", {
                    at: 4000,
                    plan: [
                        { text: "First", status: "completed" },
                        { text: "Second", status: "completed" },
                        { text: "Third", status: "in_progress" },
                    ],
                }),
            ],
            { start: 1000 }
        );
        const html = draw(turn, { open: true });
        expect(html.match(/mt-conv-time">3 s/g)).toHaveLength(1);
        expect(html).not.toContain("0 s<");
    });

    it("shows the first two of more than four steps to come, and folds the others under a line that counts them", () => {
        const todos: [string, string][] = [
            ["Now", "in_progress"],
            ...["a", "b", "c", "d", "e"].map((x): [string, string] => [`Later ${x}`, "pending"]),
        ];
        const turn = turnOf([
            item("o0", "user", { text: "go" }),
            item("p1", "plan", { at: 2000, plan: todos.map(([text, status]) => ({ text, status })) }),
        ]);
        const html = draw(turn, { open: true });
        expect(html).toContain("Later a");
        expect(html).toContain("Later b");
        expect(html).not.toContain("Later c");
        expect(html).toContain("3 more to come");
        expect(html).toContain('data-testid="conversation-come-toggle"');
        const key = workKey(turn, true);
        const opened = draw(turn, { open: true, folds: { [`${key}:come`]: true } });
        expect(opened).toContain("Later c");
        expect(opened).toContain("Later e");
    });

    it("keeps no step to come and no total when the steps are read from what the agent says", () => {
        const html = draw(worked());
        expect(html).not.toContain('data-status="todo"');
        expect(html).not.toContain(" of 2 steps");
    });

    it("puts the step in progress where the answer will be written, with a loader and its time", () => {
        const turn = turnOf(
            [
                item("o0", "user", { text: "go" }),
                item("o1", "text", { text: "Reading first.", at: 2000 }),
                item("o2", "tool", { at: 3000, tool: call({ name: "Read", family: "read", done: true }) }),
                item("o3", "text", { text: "Now I change the code.", at: 4000 }),
                item("o4", "tool", { at: 5000, tool: call({ name: "Edit", family: "edit" }) }),
            ],
            {}
        );
        const html = draw(turn, { open: true });
        expect(html).toContain('data-status="doing"');
        expect(html).toContain("df-domino-loader");
        expect(html).toContain("Now I change the code");
        expect(html).not.toContain('data-testid="conversation-answer"');
        expect(html).not.toContain("conversation-answerbar");
    });

    it("says what a step in progress waits for", () => {
        const waiting = (extra: Partial<ConvToolCall>) =>
            draw(
                turnOf([
                    item("o0", "user", { text: "go" }),
                    item("o1", "text", { text: "Deleting.", at: 2000 }),
                    item("o2", "tool", { at: 3000, tool: call(extra) }),
                ]),
                { open: true }
            );
        expect(waiting({ approval: true })).toContain("Waiting for your permission");
        expect(waiting({ name: "AskUserQuestion", family: "question" })).toContain("Waiting for your answer");
        expect(waiting({})).not.toContain("Waiting for your");
    });

    it("says a question waits for the developer's answer, never for their permission, in the step and in the call's line", () => {
        const waiting = (extra: Partial<ConvToolCall>) =>
            draw(
                turnOf([
                    item("o0", "user", { text: "go" }),
                    item("o1", "text", { text: "Asking.", at: 2000 }),
                    item("o2", "tool", { at: 3000, tool: call(extra) }),
                ]),
                { open: true }
            );
        const question = { name: "AskUserQuestion", family: "question" as const, approval: true };
        const html = waiting(question);
        expect(html).toContain('data-testid="conversation-step-waiting"');
        expect(html).toContain("Waiting for your answer");
        expect(html).not.toContain("Waiting for your permission");
        expect(waiting({ ...question, approval: false })).toContain("Waiting for your answer");
        expect(waiting({ name: "Bash", family: "command", approval: true })).not.toContain("Waiting for your answer");
        const header = renderToStaticMarkup(<ToolHeader item={item("o2", "tool", { tool: call(question) })} open />);
        expect(header).toContain("Waiting for your answer");
        expect(header).not.toContain("Waiting for your permission");
        const bash = renderToStaticMarkup(
            <ToolHeader item={item("o2", "tool", { tool: call({ approval: true }) })} open />
        );
        expect(bash).toContain("Waiting for your permission");
    });

    it("keeps each question and its answer in the step where it was asked, from the transcript's own record", () => {
        const asked = (extra: Partial<ConvToolCall>) =>
            draw(
                turnOf([
                    item("o0", "user", { text: "Fix the total" }),
                    item("o1", "text", { text: "I need two answers.", at: 2000 }),
                    item("o2", "tool", {
                        at: 3000,
                        tool: call({ name: "AskUserQuestion", family: "question", done: true, ...extra }),
                    }),
                    item("o3", "text", { text: "Done.", at: 9000 }),
                ])
            );
        const answered = asked({
            asked: [
                { question: "Can a promo code offer delivery?", answer: "No, never", answered: true },
                { question: "Which cases do I test?", answer: "An expired code, Two codes in a row", answered: true },
            ],
        });
        expect(answered.match(/data-testid="conversation-asked-line"/g)).toHaveLength(2);
        expect(answered).toContain('aria-label="Questions and answers"');
        expect(answered).toMatch(
            /Can a promo code offer delivery\?<\/span> <strong[^>]*data-testid="conversation-asked-answer"[^>]*>No, never<\/strong>/
        );
        expect(answered).toContain("An expired code, Two codes in a row</strong>");
        // The step is folded, and the lines are still there.
        expect(answered).not.toContain('data-testid="conversation-step-detail"');
        const declined = asked({
            error: true,
            asked: [{ question: "Can a promo code offer delivery?" }, { question: "Which cases do I test?" }],
        });
        expect(declined.match(/data-testid="conversation-asked-none"/g)).toHaveLength(2);
        expect(declined).toContain("Not answered");
        expect(declined).not.toContain("<strong");
        expect(declined).not.toContain("Failed");
        const partly = asked({
            asked: [{ question: "First?", answer: "Yes", answered: true }, { question: "Second?" }],
        });
        expect(partly.match(/data-testid="conversation-asked-none"/g)).toHaveLength(1);
    });

    it("draws the lines of a call that ended with no answer recorded as its questions alone, never as declined", () => {
        const html = draw(
            turnOf([
                item("o0", "user", { text: "go" }),
                item("o1", "text", { text: "Asking.", at: 2000 }),
                item("o2", "tool", {
                    at: 3000,
                    tool: call({
                        name: "AskUserQuestion",
                        family: "question",
                        done: true,
                        asked: [{ question: "Which?" }],
                    }),
                }),
                item("o3", "text", { text: "Done.", at: 9000 }),
            ])
        );
        expect(html).toContain("Which?");
        expect(html).not.toContain("Not answered");
    });

    it("draws no line while the question waits, nor for a call that is not a question", () => {
        const html = draw(
            turnOf([
                item("o0", "user", { text: "go" }),
                item("o1", "text", { text: "Asking.", at: 2000 }),
                item("o2", "tool", {
                    at: 3000,
                    tool: call({ name: "AskUserQuestion", family: "question", asked: [{ question: "Which?" }] }),
                }),
            ]),
            { open: true }
        );
        expect(html).not.toContain("conversation-asked");
        expect(
            draw(turnOf([item("o0", "user", { text: "go" }), bash("o1", { asked: [{ question: "Which?" }] })]))
        ).not.toContain("conversation-asked");
    });

    it("reads the lines in French", async () => {
        await inFrench();
        const html = draw(
            turnOf([
                item("o0", "user", { text: "go" }),
                item("o1", "text", { text: "Je demande.", at: 2000 }),
                item("o2", "tool", {
                    at: 3000,
                    tool: call({
                        name: "AskUserQuestion",
                        family: "question",
                        done: true,
                        error: true,
                        asked: [{ question: "Lequel ?" }],
                    }),
                }),
                item("o3", "text", { text: "Fini.", at: 9000 }),
            ])
        );
        expect(html).toContain("Lequel ?");
        expect(html).toContain("Sans réponse");
        expect(html).toContain('aria-label="Questions et réponses"');
    });

    it("says the agent works when nothing in the turn says what it does", () => {
        const html = draw(turnOf([item("o0", "user", { text: "go" })]), { open: true });
        expect(html).toContain('data-testid="conversation-working"');
        expect(draw(turnOf([item("o0", "user", { text: "go" })], { ended: true }))).not.toContain(
            "conversation-working"
        );
    });

    it("stops the step the agent was on when its turn was interrupted", () => {
        const html = draw(
            turnOf(
                [
                    item("o0", "user", { text: "go" }),
                    item("o1", "text", { text: "Testing." }),
                    bash("o2", { done: false }),
                ],
                {
                    ended: true,
                    interrupted: true,
                }
            )
        );
        expect(html).toContain('data-status="stopped"');
        expect(html).toContain("Interrupted");
    });
});

describe("the answer, and what it changed (AC-7)", () => {
    it("has one control for the changes with the lines added and removed, and no list of files", () => {
        const review = (turn: ConvTurn) => draw(turn, { env: { onReview: () => {} } });
        const html = review(worked());
        expect(html).toContain('data-testid="conversation-review"');
        expect(html).toContain("Review the changes");
        expect(html).toMatch(/conversation-review[\s\S]*\+3[\s\S]*−1/);
        expect(html).not.toContain("src/secret-name.go");
        // No change, no control; and none while the agent works.
        expect(
            review(
                turnOf([item("o0", "user", { text: "hi" }), item("o1", "text", { text: "Hello." })], { ended: true })
            )
        ).not.toContain("conversation-review");
        expect(draw(worked(), { open: true, env: { onReview: () => {} } })).not.toContain("conversation-review");
        // Without a place to open them, the control is not drawn.
        expect(draw(worked())).not.toContain("conversation-review");
    });

    it("keeps no tool that is a plan's own machinery in the steps", () => {
        const turn = turnOf(
            [
                item("o0", "user", { text: "go" }),
                item("p1", "plan", { at: 2000, plan: [{ text: "Only step", status: "in_progress" }] }),
                item("o2", "tool", { at: 2100, tool: call({ name: "TodoWrite", family: "other", done: true }) }),
            ],
            {}
        );
        const key = workKey(turn, true);
        const html = draw(turn, { open: true, folds: { [`${key}/plan:0`]: true } });
        expect(html).not.toContain("TodoWrite");
    });
});

describe("what the view leaves to the terminal (AC-4)", () => {
    it("shows what it cannot read as shown in the terminal, with how many records it stands for", () => {
        const html = draw(
            turnOf([
                item("o1", "unknown", { text: "system future", count: 1 }),
                item("o2", "unknown", { text: "record", count: 3 }),
            ])
        );
        expect(html).toContain("Shown in the terminal");
        expect(html).toContain("Shown in the terminal (3)");
        expect(html).not.toContain("system future");
        expect(html).not.toContain("conversation-show-terminal");
    });

    it("gives the control that goes to the terminal where the view has one", () => {
        const html = draw(turnOf([item("o1", "unknown", { count: 1 })]), { env: { onShowTerminal: () => {} } });
        expect(html).toContain('data-testid="conversation-show-terminal"');
        expect(html).toContain("Go to the terminal");
    });

    it("gives the line of the earlier messages left to the terminal the same control that goes there", () => {
        const line = (env: Partial<ConversationEnv>) =>
            renderToStaticMarkup(
                <ConversationEnvContext.Provider value={{ folds: makeFoldStore(), ...env }}>
                    <EarlierLine mode="terminal" />
                </ConversationEnvContext.Provider>
            );
        const there = line({ onShowTerminal: () => {} });
        expect(there).toContain("Earlier messages are shown in the terminal");
        expect(there).toContain('data-testid="conversation-earlier-terminal"');
        expect(there).toContain("Go to the terminal");
        expect(line({})).not.toContain("conversation-earlier-terminal");
    });

    it("draws a compaction and a clear as dividers, and the end of the agent and earlier messages as lines", () => {
        const html = draw(turnOf([item("o1", "compact"), item("o2", "clear")]));
        expect(html).toContain("Conversation compacted here");
        expect(html).toContain("Conversation cleared here");
        expect(html.match(/role="separator"/g)).toHaveLength(2);
    });
});

describe("the state of the agent (AC-3, AC-10)", () => {
    const agent = (extra: Partial<AgentStateInfo>): AgentStateInfo => ({ blockid: "b1", version: 1, ...extra });
    const strip = (info: AgentStateInfo, extra: { subs?: ConvSubagent[]; up?: boolean; step?: string } = {}) =>
        renderToStaticMarkup(
            <LiveStrip
                agent={info}
                subagents={extra.subs}
                step={extra.step}
                scrolledUp={extra.up === true}
                onEnd={() => {}}
            />
        );

    it("says it works and for how long, waits for the developer, is idle, or is stopped", () => {
        expect(strip(agent({ state: "working", since: 1000 }))).toMatch(/Working<[\s\S]*mt-conv-time/);
        const waiting = strip(agent({ state: "waiting", message: "Allow rm -rf build?" }));
        expect(waiting).toContain("Waiting for you");
        expect(waiting).toContain("Allow rm -rf build?");
        expect(strip(agent({ state: "idle" }))).toContain("Idle");
        expect(strip(agent({ state: "done" }))).toContain("Done");
        const stopped = strip(agent({ state: "error", message: "Usage limit reached. Resets at 18:00." }));
        expect(stopped).toContain("Stopped");
        expect(stopped).toContain("Usage limit reached. Resets at 18:00.");
    });

    // #3158: what runs in the background is what wavesrv says (subagentsInfo, pkg/molten/attention/subagents.go).
    describe("background work", () => {
        const text = (code: string, vars?: Record<string, string>) => ({ code: `agentState.${code}`, vars });
        const cases: { name: string; info: Partial<AgentStateInfo>; en: string; fr: string }[] = [
            {
                name: "one command with a description",
                info: {
                    message: "In the background: Run the tests",
                    messagetext: text("backgroundCommandNamed", { description: "Run the tests" }),
                },
                en: "In the background: Run the tests",
                fr: "En arrière-plan\u00a0: Run the tests",
            },
            {
                name: "one command without a description",
                info: { message: "1 background command running", messagetext: text("backgroundCommand") },
                en: "1 background command running",
                fr: "1 commande en arrière-plan en cours",
            },
            {
                name: "several commands",
                info: {
                    message: "2 background commands running",
                    messagetext: text("backgroundCommands", { count: "2" }),
                },
                en: "2 background commands running",
                fr: "2 commandes en arrière-plan en cours",
            },
            {
                name: "one sub-agent",
                info: { subagents: 1, message: "1 sub-agent at work", messagetext: text("subagent") },
                en: "1 sub-agent at work",
                fr: "1 sous-agent au travail",
            },
            {
                name: "several sub-agents",
                info: {
                    subagents: 3,
                    message: "3 sub-agents at work",
                    messagetext: text("subagents", { count: "3" }),
                },
                en: "3 sub-agents at work",
                fr: "3 sous-agents au travail",
            },
            {
                name: "sub-agents and commands",
                info: {
                    subagents: 1,
                    message: "3 background tasks running",
                    messagetext: text("backgroundTasks", { count: "3" }),
                },
                en: "3 background tasks running",
                fr: "3 tâches en arrière-plan en cours",
            },
            {
                name: "no words from wavesrv",
                info: {},
                en: "Working in the background",
                fr: "Travail en arrière-plan",
            },
        ];
        const lineOf = (info: Partial<AgentStateInfo>, up = false) =>
            /class="mt-conv-state-text[^"]*">([^<]*)</.exec(
                strip(agent({ state: "working", background: true, since: 1000, ...info }), { up })
            )?.[1];

        it.each(cases)("says what runs, in both languages: $name", async ({ info, en, fr }) => {
            expect(lineOf(info)).toBe(en);
            expect(lineOf(info, true)).toBe(en);
            await inFrench();
            expect(lineOf(info)).toBe(fr);
        });

        it("keeps a long description on one line, cut at its end", () => {
            const long = "Run every test of the project ".repeat(20).trim();
            const html = strip(
                agent({
                    state: "working",
                    background: true,
                    message: `In the background: ${long}`,
                    messagetext: text("backgroundCommandNamed", { description: long }),
                })
            );
            expect(html).toMatch(/class="mt-conv-state-text min-w-0 truncate">In the background: Run every/);
        });

        it("leaves the agent's own turn its own word", () => {
            expect(strip(agent({ state: "working", message: "Running npm test" }))).toMatch(
                /class="mt-conv-state-text">Working</
            );
        });
    });

    it("says a question waits for an answer in the words of the app, not the agent's own about a permission (AC-12)", () => {
        const own = agent({ state: "waiting", message: "Claude needs your permission to use AskUserQuestion" });
        const html = renderToStaticMarkup(<LiveStrip agent={own} answer scrolledUp={false} onEnd={() => {}} />);
        expect(html).toContain("Waiting for your answer");
        expect(html).not.toContain("permission");
        const permission = renderToStaticMarkup(<LiveStrip agent={own} scrolledUp={false} onEnd={() => {}} />);
        expect(permission).toContain("Waiting for you<");
        expect(permission).toContain("needs your permission");
    });

    it("finds the question the agent waits for in the last open turn only", () => {
        const waiting = (extra: Partial<ConvToolCall>, turn: Partial<ConvTurn> = {}) =>
            turnOf([item("o0", "user", { text: "go" }), item("o1", "tool", { tool: call(extra) })], turn);
        const ask = { name: "AskUserQuestion", family: "question" as const };
        expect(questionWaiting(waiting(ask), false)).toBe(true);
        expect(questionWaiting(waiting({ ...ask, done: true }), false)).toBe(false);
        expect(questionWaiting(waiting({ ...ask, error: true }), false)).toBe(false);
        expect(questionWaiting(waiting(ask, { ended: true }), false)).toBe(false);
        expect(questionWaiting(waiting(ask), true)).toBe(false);
        expect(questionWaiting(waiting({}), false)).toBe(false);
        expect(questionWaiting(null, false)).toBe(false);
        expect(questionWaiting(turnOf([]), false)).toBe(false);
    });

    it("leaves the line to the card that holds the question or the request, and keeps the sub-agents (point 7)", () => {
        const own = agent({ state: "waiting", message: "Allow rm -rf build?", since: 1000 });
        const subs: ConvSubagent[] = [{ id: "s1", description: "Review the diff", state: "running", started: 1000 }];
        const strip = (props: { asking?: boolean; up?: boolean; subs?: ConvSubagent[]; answer?: boolean }) =>
            renderToStaticMarkup(
                <LiveStrip
                    agent={own}
                    subagents={props.subs}
                    asking={props.asking}
                    answer={props.answer}
                    step="Deleting the build"
                    scrolledUp={props.up === true}
                    onEnd={() => {}}
                />
            );
        expect(strip({})).toContain("Allow rm -rf build?");
        expect(strip({ asking: true })).toBe("");
        const withSubs = strip({ asking: true, subs });
        expect(withSubs).not.toContain('data-testid="conversation-state"');
        expect(withSubs).not.toContain("Allow rm -rf build?");
        expect(withSubs).not.toContain("Waiting for you");
        expect(withSubs).toContain('data-testid="conversation-subagent"');
        const up = strip({ asking: true, up: true });
        expect(up).toContain('data-testid="conversation-pill"');
        expect(up).toContain("Deleting the build");
        expect(up).not.toContain("Allow rm -rf build?");
        expect(strip({ asking: true, answer: true, up: true })).toContain("Waiting for your answer");
    });

    it("draws nothing when the agent's state is not known and no sub-agent runs", () => {
        expect(strip(agent({}))).toBe("");
        expect(renderToStaticMarkup(<LiveStrip scrolledUp={false} onEnd={() => {}} />)).toBe("");
    });

    it("lists the sub-agents one line each with their state", () => {
        const subs: ConvSubagent[] = [
            { id: "s1", description: "Review the diff", state: "running", started: 1000 },
            { id: "s2", description: "Run the suite", state: "running", waiting: true, started: 1000 },
            { id: "s3", description: "Search the logs", state: "done", started: 1000, ended: 43000 },
            { id: "s4", kind: "general-purpose", state: "failed" },
        ];
        const html = strip(agent({ state: "working", since: 1000 }), { subs });
        expect(html.match(/data-testid="conversation-subagent"/g)).toHaveLength(4);
        expect(html).toContain("Review the diff");
        expect(html).toContain("Waiting for its background work");
        expect(html).toContain("Search the logs");
        expect(html).toContain("42 s");
        expect(html).toContain("general-purpose");
        expect(html).toContain("Failed");
    });

    it("keeps the state in view as a control that goes back to the end, with the step, once scrolled up", () => {
        const html = strip(agent({ state: "working", since: 1000 }), { up: true, step: "Now I change the code" });
        expect(html).toContain('data-testid="conversation-pill"');
        expect(html).toContain('aria-label="Back to the end"');
        expect(html).toContain("Now I change the code");
        expect(html).toContain("Working");
        expect(html).not.toContain('data-testid="conversation-state"');
        const there = strip(agent({ state: "working", since: 1000 }), { step: "Now I change the code" });
        expect(there).not.toContain("conversation-pill");
        expect(there).not.toContain("Now I change the code");
    });

    it("lists no sub-agent that finished before the turn on screen began, and keeps the others", () => {
        const subs: ConvSubagent[] = [
            { id: "old", description: "Finished long ago", state: "done", started: 1000, ended: 5000 },
            { id: "now", description: "Finished in this turn", state: "done", started: 9000, ended: 12000 },
            { id: "run", description: "Still at work", state: "running", started: 1000 },
            { id: "bad", description: "Failed earlier", state: "failed", started: 1000, ended: 2000 },
            { id: "quiet", description: "Gone quiet", state: "quiet", started: 1000 },
        ];
        const html = renderToStaticMarkup(
            <ConversationView
                state={ready([turnOf([item("o0", "user", { text: "go" })], { start: 8000 })], { subagents: subs })}
                agent={agent({ state: "working", since: 8000 })}
            />
        );
        expect(html).not.toContain("Finished long ago");
        for (const name of ["Finished in this turn", "Still at work", "Failed earlier", "Gone quiet"]) {
            expect(html, name).toContain(name);
        }
        // Where the turn does not say when it began, all of them stay.
        const unknown = renderToStaticMarkup(
            <ConversationView
                state={ready([turnOf([item("o0", "user", { text: "go" })], { start: undefined })], { subagents: subs })}
                agent={agent({ state: "working", since: 8000 })}
            />
        );
        expect(unknown).toContain("Finished long ago");
    });

    it("sits under the list of a conversation, whose last turn goes on only while the agent works", () => {
        const state = ready([turnOf([item("o0", "user", { text: "go" }), bash("o1", { done: false })])]);
        const html = renderToStaticMarkup(
            <ConversationView state={state} agent={agent({ state: "waiting", since: 1000 })} />
        );
        expect(html).toContain('data-testid="conversation-strip"');
        // A stopped agent leaves no strip to a session that has ended.
        const ended = renderToStaticMarkup(
            <ConversationView state={{ ...state, ended: true }} agent={agent({ state: "idle" })} />
        );
        expect(ended).not.toContain("conversation-strip");
    });
});

describe("the look of the working marks", () => {
    // Read while the file is collected: a stylesheet read has no timeout there.
    const css = readFileSync(new URL("./conversation.css", import.meta.url), "utf8");

    it("draws the dominoes of the view in the running amber of the validated mockup, not in the text colour", () => {
        expect(css).toMatch(/\.mt-conv \.df-domino-loader\s*\{[^}]*color:\s*var\(--mt-state-running\)/);
    });

    // The rail is drawn over each step's box, from its top to its bottom. A margin at the end of a step collapses out of
    // that box, so the line would stop where the detail ends and start again at the next mark: the air under a detail is
    // padding. jsdom has no layout, so this reads the cause in the stylesheet.
    const declaration = (selector: string, property: string): string => {
        const rule = css.match(new RegExp(`(?:^|\\n)${selector.replace(/[.:]/g, "\\$&")}\\s*\\{([^}]*)\\}`))?.[1] ?? "";
        return rule.match(new RegExp(`(?:^|[\\s;])${property}:\\s*([^;]+);`))?.[1].trim() ?? "";
    };
    const bottomOf = (shorthand: string): string => {
        const parts = shorthand.split(/\s+/);
        return parts.length < 3 ? parts[0] : parts[2];
    };

    it("keeps the air under a step's detail inside the step's box, where the rail runs", () => {
        expect(declaration(".mt-conv-step::before", "top")).toBe("0");
        expect(declaration(".mt-conv-step::before", "bottom")).toBe("0");
        expect(bottomOf(declaration(".mt-conv-detail", "margin"))).toBe("0");
        expect(declaration(".mt-conv-detail", "margin-bottom")).toBe("");
        expect(bottomOf(declaration(".mt-conv-detail", "padding"))).not.toBe("0");
        expect(bottomOf(declaration(".mt-conv-detail", "padding"))).not.toBe("");
    });
});

describe("the languages", () => {
    it("speaks French, with no key left bare", async () => {
        await inFrench();
        const turn = worked();
        const key = workKey(turn);
        const html = draw(turn, {
            folds: { [`${key}/step:o1`]: true, [`${key}/step:o3`]: true },
            env: { onReview: () => {} },
        });
        const more = draw(
            turnOf([
                item("p1", "plan", {
                    at: 2000,
                    plan: ["Now", "a", "b", "c", "d", "e"].map((text, i) => ({
                        text,
                        status: i === 0 ? "in_progress" : "pending",
                    })),
                }),
                item("o2", "unknown", { count: 2 }),
                item("o3", "clear"),
                item("o4", "compact"),
            ]),
            { open: true, env: { onShowTerminal: () => {} } }
        );
        const strip = renderToStaticMarkup(
            <LiveStrip
                agent={{ blockid: "b", version: 1, state: "waiting", since: 1 }}
                subagents={[{ id: "s", description: "Revue", state: "running", waiting: true }]}
                step="Étape"
                scrolledUp
                onEnd={() => {}}
            />
        );
        const images = renderToStaticMarkup(<RecordedMark n={1} found={null} />);
        for (const text of [
            "2 étapes",
            "Copier ce message",
            "Copier le nouveau code",
            "Copier la commande",
            "Copier la réponse",
            "Examiner les modifications",
            "Commande",
            "Modification",
            "Lecture",
            "3 autres à venir",
            "0 étape faite sur 6",
            "Aller au terminal",
            "Conversation effacée ici",
            "Conversation compactée ici",
            "En attente de vous",
            "Attend ses tâches en arrière-plan",
            "Revenir à la fin",
            "L&#x27;image 1 n&#x27;a pas pu être lue",
        ]) {
            expect(html + more + strip + images, text).toContain(text);
        }
        expect(html + more + strip + images).not.toMatch(/conversation\.[a-zA-Z.]+/);
    });
});
