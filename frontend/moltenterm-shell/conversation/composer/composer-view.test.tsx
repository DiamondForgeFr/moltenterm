// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What the message field draws (FR-CONV-003, #3070), in its states: empty, with a text, with the agent at work (the round
// control stops it), with messages on their way or not seen, with a refusal and the way out of it, and with the line that
// stands in the field's place when the agent asks for something in its terminal. The tests run in a plain Node
// environment, on invented models and a store of their own.

import { globalStore } from "@/app/store/jotaiStore";
import { atom, PrimitiveAtom, Provider } from "jotai";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import { I18nModel } from "../../i18n/i18n";
import { ConversationState, emptyConversation } from "../conversation-model";
import type { PickerState } from "./composer-attach";
import { PickerRows } from "./composer-lists";
import { ComposerDeps, ComposerFacts, ComposerModel, NoFacts, NoGate } from "./composer-model";
import { ComposerView } from "./composer-view";

const Idle: ComposerFacts = { agent: "claude", name: "Jules", working: false, waiting: false, run: "claude|1|1" };
let sequence = 0;

function makeModel(initial: Partial<ComposerFacts> = {}) {
    sequence += 1;
    const facts = atom({ ...Idle, ...initial }) as PrimitiveAtom<ComposerFacts>;
    const deps: ComposerDeps = {
        facts,
        send: () => new Promise(() => {}),
        interrupt: () => new Promise(() => {}),
        now: () => 1000,
        after: () => () => {},
        gotoTerminal: () => {},
        ...NoGate,
    };
    return { model: new ComposerModel(`view-block-${sequence}`, deps), facts };
}

function draw(model: ComposerModel): string {
    return renderToStaticMarkup(
        <Provider store={globalStore}>
            <ComposerView model={model} state={emptyConversation("ready")} />
        </Provider>
    );
}

afterEach(async () => {
    I18nModel.getInstance().setLanguageSetting("en");
    await I18nModel.getInstance().whenReady();
});

function notice(model: ComposerModel, patch: Record<string, unknown>) {
    globalStore.set(model.noticeAtom, {
        id: 1,
        reason: "refused",
        message: "Refused.",
        offer: "",
        typed: false,
        pasted: false,
        ...patch,
    } as never);
}

describe("the field", () => {
    it("draws nothing when no agent runs", () => {
        const { model } = makeModel({ ...NoFacts });
        expect(draw(model)).toBe("");
    });

    it("is named for the agent, with the words of the mockup, and has nothing to send yet", () => {
        const { model } = makeModel();
        const html = draw(model);
        expect(html).toContain('data-testid="composer-field"');
        expect(html).toContain('aria-label="Message to Jules"');
        expect(html).toContain('placeholder="Ask Jules something"');
        expect(html).toContain('data-conv-input=""');
        expect(html).toContain('data-testid="composer-send"');
        expect(html).toContain("data-hidden");
        expect(html).toContain("disabled");
        expect(html).not.toContain('data-testid="composer-stop"');
    });

    it("keeps the text being written", () => {
        const { model } = makeModel();
        model.edit("Add a test\nfor the cart");
        const html = draw(model);
        expect(html).toContain("Add a test\nfor the cart</textarea>");
        expect(html).not.toContain("data-hidden");
        expect(html).toContain('aria-label="Send"');
    });

    it("speaks of adding a detail while the agent works, and its round control stops it", () => {
        const { model } = makeModel({ working: true });
        const html = draw(model);
        expect(html).toContain('placeholder="Add a detail, Jules will read it"');
        expect(html).toContain('data-testid="composer-stop"');
        expect(html).toContain('aria-label="Stop Jules"');
        expect(html).not.toContain('data-testid="composer-send"');
    });

    // #3097: stopping the agent sends the messages it queued, which the real trials found; the stop says so before it is pressed.
    it("says that stopping sends the messages waiting for the agent", () => {
        const { model } = makeModel({ working: true });
        const state: ConversationState = {
            ...emptyConversation("ready"),
            turns: [
                {
                    key: "o0",
                    rev: 1,
                    items: [
                        { key: "o0", rev: 1, kind: "user", text: "Write the parser" },
                        { key: "o1", rev: 1, kind: "queued", text: "and add a test" },
                    ],
                },
            ],
        };
        const html = renderToStaticMarkup(
            <Provider store={globalStore}>
                <ComposerView model={model} state={state} />
            </Provider>
        );
        expect(html).toContain('aria-label="Stop Jules: the messages waiting for it are sent at once"');
    });

    it("turns the round control into send as soon as there is a text, even while the agent works", () => {
        const { model } = makeModel({ working: true });
        model.edit("one more detail");
        const html = draw(model);
        expect(html).toContain('data-testid="composer-send"');
        expect(html).not.toContain('data-testid="composer-stop"');
    });

    it("draws no native title, and no word that names the machine", () => {
        const { model } = makeModel({ working: true });
        notice(model, { reason: "working", offer: "interrupt", typed: true });
        globalStore.set(model.pendingAtom, [
            { id: "m1", text: "hello", norm: "hello", phase: "unseen", sentAt: 1, run: Idle.run, kind: "" },
        ]);
        const html = draw(model);
        expect(html).not.toMatch(/ title=/);
        expect(html).not.toMatch(/\b(Mac|macOS|Finder|Windows|Linux)\b/);
    });
});

describe("the messages on their way", () => {
    it("shows a message that is being typed as sending, with the dominoes", () => {
        const { model } = makeModel();
        globalStore.set(model.pendingAtom, [
            {
                id: "m1",
                text: "Add a test\nfor the cart",
                norm: "",
                phase: "sending",
                sentAt: 0,
                run: Idle.run,
                kind: "",
            },
        ]);
        const html = draw(model);
        expect(html).toContain('data-testid="composer-sent"');
        expect(html).toContain('data-phase="sending"');
        expect(html).toContain("Add a test\nfor the cart");
        expect(html).toContain("Sending…");
        expect(html).toContain("df-domino-loader");
        expect(html).not.toContain("composer-sent-goto");
    });

    it("draws no waiting domino of its own while the conversation's state line draws one", () => {
        const { model } = makeModel({ working: true, lineLoads: true });
        globalStore.set(model.pendingAtom, [
            { id: "m1", text: "hello", norm: "hello", phase: "waiting", sentAt: 1, run: Idle.run, kind: "" },
        ]);
        const html = draw(model);
        expect(html).toContain('data-phase="waiting"');
        expect(html).toContain("Sending…");
        expect(html).not.toContain("df-domino-loader");
    });

    it("says a message was not seen, with the way to the terminal, and gives the text back nowhere", () => {
        const { model } = makeModel();
        globalStore.set(model.pendingAtom, [
            { id: "m1", text: "Add a test", norm: "", phase: "unseen", sentAt: 5, run: Idle.run, kind: "" },
        ]);
        const html = draw(model);
        expect(html).toContain('data-phase="unseen"');
        expect(html).toContain("Not seen in the session: look in the terminal.");
        expect(html).toContain('data-testid="composer-sent-goto"');
        expect(html).toContain("Go to the terminal");
        expect(html).toContain('data-testid="composer-sent-close"');
        expect(html).toContain('aria-label="Close"');
        expect(html).toMatch(/<textarea[^>]*><\/textarea>/);
    });
});

describe("a refusal", () => {
    it("says the reason in words, with the text kept in the field", () => {
        const { model } = makeModel();
        model.edit("hello");
        notice(model, {
            reason: "humandraft",
            message: "Text is waiting in Claude Code's terminal prompt: send or clear it there. Nothing was typed.",
            messagetext: { code: "termupdate.conversation.humandraft", vars: { agent: "Claude Code" } },
            offer: "goto",
        });
        const html = draw(model);
        expect(html).toContain('role="alert"');
        expect(html).toContain('data-reason="humandraft"');
        expect(html).toContain("Text is waiting in Claude Code&#x27;s terminal prompt: send or clear it there.");
        expect(html).toContain('data-testid="composer-notice-goto"');
        expect(html).not.toContain("composer-clear");
        expect(html).toContain("hello</textarea>");
    });

    it("offers to clear the terminal's prompt only for the prompt it cannot see into", () => {
        const { model } = makeModel();
        notice(model, { reason: "unknownprompt", offer: "clear" });
        const html = draw(model);
        expect(html).toContain('data-testid="composer-clear"');
        expect(html).toContain("Clear the terminal&#x27;s prompt and send");
    });

    it("offers to stop the agent that works, by name", () => {
        const { model } = makeModel({ working: true });
        notice(model, { reason: "working", offer: "interrupt" });
        const html = draw(model);
        expect(html).toContain('data-testid="composer-notice-stop"');
        expect(html).toContain("Stop Jules");
    });

    it("says that the text also waits in the agent's prompt when it was typed and not sent", () => {
        const { model } = makeModel();
        notice(model, { reason: "requestpending", typed: true, offer: "goto" });
        const html = draw(model);
        expect(html).toContain('data-testid="composer-notice-typed"');
        expect(html).toContain("Jules&#x27;s prompt, but not sent");
    });

    it("says that the images, not the text, wait in the prompt when the refusal came before the text, and what sending again does", () => {
        const { model } = makeModel();
        notice(model, { reason: "requestpending", pasted: true, offer: "goto" });
        const html = draw(model);
        expect(html).toContain('data-testid="composer-notice-pasted"');
        expect(html).not.toContain('data-testid="composer-notice-typed"');
        expect(html).toContain(
            "MoltenTerm had already pasted the images: they are in Jules&#x27;s prompt, and the text was not typed."
        );
        expect(html).toContain("sending again asks you to confirm clearing it.");
        expect(html).not.toContain("Sending again replaces it");
    });

    it("says that the images and the text wait in the prompt when Enter was refused, and what sending again does", () => {
        const { model } = makeModel();
        notice(model, { reason: "requestpending", typed: true, pasted: true, offer: "goto" });
        const html = draw(model);
        expect(html).toContain('data-testid="composer-notice-pasted"');
        expect(html).not.toContain('data-testid="composer-notice-typed"');
        expect(html).toContain(
            "MoltenTerm had already pasted the images and typed the text: they are in Jules&#x27;s prompt, but not sent."
        );
        expect(html).toContain("sending again asks you to confirm clearing it.");
        expect(html).not.toContain("Sending again replaces it");
    });

    it("says that sending again replaces the text only when it is the text alone that waits", () => {
        const { model } = makeModel();
        notice(model, { reason: "requestpending", typed: true, offer: "goto" });
        const html = draw(model);
        expect(html).toContain("The text is also in Jules&#x27;s prompt, but not sent. Sending again replaces it.");
        expect(html).not.toContain("composer-notice-pasted");
        expect(html).not.toContain("confirm clearing it");
    });

    it.each([
        ["missingleft", "did not take the image", "MoltenTerm cannot tell what its paste left"],
        ["missingkept", "did not take the image", "What MoltenTerm pasted stays in Claude Code&#x27;s prompt"],
        ["slowleft", "did not take all the images in time", "MoltenTerm cannot tell what its paste left"],
        [
            "slowkept",
            "did not take all the images in time",
            "What MoltenTerm pasted stays in Claude Code&#x27;s prompt",
        ],
    ])(
        "says in its own words, with no line of the window's, what %s leaves and what sending again does",
        (code, why, what) => {
            const { model } = makeModel();
            notice(model, {
                reason: "imagemissing",
                offer: "goto",
                messagetext: { code: `termupdate.conversation.image.${code}`, vars: { agent: "Claude Code" } },
            });
            const html = draw(model);
            expect(html).toContain(`Claude Code ${why}, so nothing was sent.`);
            expect(html).toContain(what);
            expect(html).toContain("its text was not typed.");
            expect(html).toContain("Until the prompt is cleared there, sending again asks you to confirm clearing it.");
            expect(html).not.toContain("composer-notice-typed");
            expect(html).not.toContain("composer-notice-pasted");
            expect(html).not.toContain("also in");
            expect(html).not.toContain("Sending again replaces it");
        }
    );

    it("uses the window's own words for what no server sentence says", () => {
        const { model } = makeModel({ working: true });
        notice(model, { reason: "unreachable", message: "x", localKey: "conversation.composer.unreachable" });
        expect(draw(model)).toContain("MoltenTerm could not reach the terminal.");
    });

    it("can be closed", () => {
        const { model } = makeModel();
        notice(model, { reason: "working" });
        expect(draw(model)).toContain('data-testid="composer-notice-close"');
    });
});

describe("the field gives way", () => {
    it("shows the terminal for a question, a permission or a menu of the agent, and keeps the text", () => {
        const { model } = makeModel({ waiting: true });
        model.edit("my draft");
        const html = draw(model);
        expect(html).toContain('data-testid="composer-shown"');
        expect(html).toContain('data-why="waiting"');
        expect(html).toContain("Shown in the terminal");
        expect(html).toContain("Answer it in the terminal: the field comes back once you have.");
        expect(html).not.toContain("Jules is asking");
        expect(html).toContain("Your text is kept.");
        expect(html).toContain('data-testid="composer-shown-goto"');
        expect(html).not.toContain("<textarea");
        expect(html).not.toContain('data-testid="composer-back"');
    });

    it("does not say the text is kept when there is none", () => {
        const { model } = makeModel({ waiting: true });
        expect(draw(model)).not.toContain("Your text is kept.");
    });

    it("lets the writer come back from a menu", () => {
        const { model, facts } = makeModel();
        globalStore.set(model.menuAtom, globalStore.get(facts).run);
        const html = draw(model);
        expect(html).toContain('data-why="menu"');
        expect(html).toContain('data-testid="composer-back"');
        expect(html).toContain("Write a message");
    });

    it("says that what is written here does not reach the session when it never shows", () => {
        const { model, facts } = makeModel();
        globalStore.set(model.offAtom, globalStore.get(facts).run);
        const html = draw(model);
        expect(html).toContain('data-why="off"');
        expect(html).toContain("does not reach Jules&#x27;s session");
    });
});

describe("the field of an agent whose terminal takes nothing from here (FR-CONV-004)", () => {
    const Codex: Partial<ComposerFacts> = { agent: "codex", name: "Codex", run: "codex|1|1", readonly: true, answers: true };

    it("says where to write, with the way to the terminal, and draws no field, no send and no stop", () => {
        const { model } = makeModel(Codex);
        const html = draw(model);
        expect(html).toContain('data-testid="composer-readonly"');
        expect(html).toContain("Written in the terminal");
        expect(html).toContain("Writing to Codex from here is not available yet: write in its terminal.");
        expect(html).toContain('data-testid="composer-readonly-goto"');
        expect(html).toContain("Go to the terminal");
        expect(html).not.toContain("<textarea");
        expect(html).not.toContain('data-testid="composer-field"');
        expect(html).not.toContain('data-testid="composer-send"');
        expect(html).not.toContain('data-testid="composer-stop"');
        expect(html).not.toContain('data-testid="composer-add"');
    });

    it("keeps the model and the share of the context the session says in its foot", () => {
        const { model } = makeModel({ ...Codex, model: "gpt-5.5" });
        const html = drawWith(model, { ...emptyConversation("ready"), context: { percent: 42 } });
        expect(html).toContain("gpt-5.5");
        expect(html).toContain('data-testid="composer-context"');
        expect(html).toContain('data-percent="42"');
        expect(html).toContain('data-testid="composer-model"');
    });

    it("says the same while the agent works, and gives way to the line of the terminal while it asks", () => {
        const working = makeModel({ ...Codex, working: true });
        expect(draw(working.model)).toContain('data-testid="composer-readonly"');
        expect(draw(working.model)).not.toContain('data-testid="composer-stop"');
        const asking = makeModel({ ...Codex, waiting: true });
        const html = draw(asking.model);
        expect(html).toContain('data-why="waiting"');
        expect(html).not.toContain('data-testid="composer-readonly"');
    });

    it("is not the field of an agent the view writes to", () => {
        const { model } = makeModel();
        const html = draw(model);
        expect(html).not.toContain('data-testid="composer-readonly"');
        expect(html).toContain('data-testid="composer-field"');
    });

    it("never promises the field comes back while the agent asks: nothing is written here, the conversation goes on", () => {
        const { model } = makeModel({ ...Codex, waiting: true });
        model.edit("a draft of the writer");
        const html = draw(model);
        expect(html).toContain('data-why="waiting"');
        expect(html).toContain("Answer it in the terminal: this conversation goes on once you have.");
        expect(html).not.toContain("the field comes back");
        expect(html).not.toContain("Your text is kept.");
        expect(html).not.toContain('data-testid="composer-back"');
        expect(html).toContain('data-testid="composer-shown-goto"');
    });

    it("offers no way back to a field there is none of, even for a menu the terminal shows", () => {
        const { model, facts } = makeModel(Codex);
        globalStore.set(model.menuAtom, globalStore.get(facts).run);
        const html = draw(model);
        expect(html).toContain('data-why="menu"');
        expect(html).toContain("Use it in the terminal: this conversation goes on from there.");
        expect(html).not.toContain("come back to write");
        expect(html).not.toContain('data-testid="composer-back"');
    });

    it("keeps the promise of the field for an agent the view writes to", () => {
        const { model } = makeModel({ waiting: true });
        expect(draw(model)).toContain("Answer it in the terminal: the field comes back once you have.");
    });

    it("says it in French, with the space before the colon", async () => {
        const { model } = makeModel({ ...Codex, waiting: true });
        I18nModel.getInstance().setLanguageSetting("fr");
        await I18nModel.getInstance().whenReady();
        const html = draw(model);
        expect(html).toContain("Répondez dans le terminal\u00a0: la conversation reprend dès que c&#x27;est fait.");
        expect(html).not.toContain("le champ revient");
    });

    describe("the question it waits on", () => {
        const Asking = (...questions: string[]): ConversationState =>
            Shown({
                turns: [
                    {
                        key: "t1",
                        rev: 1,
                        items: [
                            {
                                key: "i1",
                                rev: 1,
                                kind: "tool",
                                tool: {
                                    name: "request_user_input",
                                    family: "question",
                                    approval: true,
                                    asked: questions.map((question) => ({ question })),
                                },
                            },
                        ],
                    },
                ],
            });

        it("draws the whole text of each question the record holds, above the way to the terminal", () => {
            const { model } = makeModel({ ...Codex, waiting: true });
            const whole = "Which of the two themes should the settings page follow when the system theme changes?";
            const html = drawWith(model, Asking(whole, "Keep the old layout for the narrow window?"));
            expect(html).toContain('data-testid="composer-shown-questions"');
            expect(html).toContain(whole);
            expect(html).toContain("Keep the old layout for the narrow window?");
            expect(html.indexOf(whole)).toBeLessThan(html.indexOf('data-testid="composer-shown-goto"'));
        });

        it("draws nothing of it when the record holds no question", () => {
            const { model } = makeModel({ ...Codex, waiting: true });
            expect(draw(model)).not.toContain('data-testid="composer-shown-questions"');
        });

        it("draws nothing of it once the question has its answer, or for a turn that is over", () => {
            const { model } = makeModel({ ...Codex, waiting: true });
            const answered = Asking("Which theme?");
            answered.turns[0].items[0].tool.done = true;
            expect(drawWith(model, answered)).not.toContain('data-testid="composer-shown-questions"');
            const ended = Asking("Which theme?");
            ended.turns[0].ended = true;
            expect(drawWith(model, ended)).not.toContain('data-testid="composer-shown-questions"');
        });

        // #3104, the real trial: Codex's state may still say it waits once its question is answered in the terminal.
        it("shows the session's own box, not the way to the terminal, once the last call's question has its answer", () => {
            const { model } = makeModel({ ...Codex, waiting: true });
            const answered = Asking("Which theme?");
            answered.turns[0].items[0].tool.done = true;
            const html = drawWith(model, answered);
            expect(html).not.toContain('data-testid="composer-shown"');
            expect(html).toContain("Written in the terminal");
            const after = Asking("Which theme?");
            after.turns[0].items[0].tool.done = true;
            after.turns[0].items.push({
                key: "i2",
                rev: 1,
                kind: "tool",
                tool: { name: "exec", family: "command", target: "rm demo.txt" },
            });
            expect(drawWith(model, after)).toContain('data-testid="composer-shown"');
        });

        it("keeps the way to the terminal for the plan's dialog, after a turn that ended on an answered question", () => {
            const { model } = makeModel({ ...Codex, waiting: true });
            const ended = Asking("Which theme?");
            ended.turns[0].items[0].tool.done = true;
            ended.turns[0].ended = true;
            expect(drawWith(model, ended)).toContain('data-testid="composer-shown"');
        });

        it("keeps the way to the terminal after an answered question while a sub-agent may be the one asking", () => {
            const { model } = makeModel({ ...Codex, waiting: true });
            const answered = Asking("Which theme?");
            answered.turns[0].items[0].tool.done = true;
            answered.subagents = [{ id: "sub-1", state: "working" }];
            expect(drawWith(model, answered)).toContain('data-testid="composer-shown"');
            answered.subagents = [{ id: "sub-1", state: "done" }];
            expect(drawWith(model, answered)).not.toContain('data-testid="composer-shown"');
        });

        it("keeps the way to the terminal for an agent the view neither writes to nor answers, its question answered", () => {
            const { model } = makeModel({ ...Codex, agent: "kimi", name: "Kimi", run: "kimi|1|1", answers: false, waiting: true });
            const answered = Asking("Which theme?");
            answered.turns[0].items[0].tool.done = true;
            expect(drawWith(model, answered)).toContain('data-testid="composer-shown"');
        });

        it("is left out for an agent the view writes to: its card is the question", () => {
            const { model } = makeModel({ waiting: true });
            expect(drawWith(model, Asking("Which theme?"))).not.toContain('data-testid="composer-shown-questions"');
        });

        it("draws a question as text, never as markup", () => {
            const { model } = makeModel({ ...Codex, waiting: true });
            const html = drawWith(model, Asking("<img src=x onerror=alert(1)> which one?"));
            expect(html).not.toContain("<img");
            expect(html).toContain("&lt;img src=x onerror=alert(1)&gt; which one?");
        });
    });

    it("draws no native title and no word that names the machine, and is worded in French", async () => {
        const { model } = makeModel(Codex);
        expect(draw(model)).not.toMatch(/ title=/);
        expect(draw(model)).not.toMatch(/\b(Mac|macOS|Finder|Windows|Linux)\b/);
        I18nModel.getInstance().setLanguageSetting("fr");
        await I18nModel.getInstance().whenReady();
        const html = draw(model);
        expect(html).toContain("À écrire dans le terminal");
        expect(html).toContain("Écrire à Codex d&#x27;ici n&#x27;est pas encore possible");
        expect(html).toContain("Aller au terminal");
    });
});

function drawWith(model: ComposerModel, state: ConversationState): string {
    return renderToStaticMarkup(
        <Provider store={globalStore}>
            <ComposerView model={model} state={state} />
        </Provider>
    );
}

const Shown = (patch: Partial<ConversationState> = {}): ConversationState => ({
    ...emptyConversation("ready"),
    ...patch,
});

function thumbnails(model: ComposerModel, count: number) {
    model.attach.restoreImages(
        Array.from({ length: count }, (_, i) => ({
            id: `img${i + 1}`,
            mime: "image/png",
            bytes: 2048,
            width: 4,
            height: 3,
            url: `blob:invented-${i + 1}`,
        }))
    );
}

describe("the foot of the field: the plus, the model and the context (AC-7, AC-10)", () => {
    it("draws the plus that adds to the message, and the hidden choice of image files", () => {
        const { model } = makeModel();
        const html = draw(model);
        expect(html).toContain('data-testid="composer-add"');
        expect(html).toContain('aria-label="Add to the message"');
        expect(html).toContain('aria-haspopup="menu"');
        expect(html).toContain('data-testid="composer-image-input"');
        expect(html).toContain('accept="image/*"');
        expect(html).toContain("multiple");
        expect(html).not.toContain('role="menu"');
    });

    it("draws no model and no context when the agent gave neither: nothing is guessed", () => {
        const { model } = makeModel();
        const html = draw(model);
        expect(html).not.toContain('data-testid="composer-model"');
        expect(html).not.toContain('data-testid="composer-context"');
    });

    it("draws the model the agent says it runs, as a control that opens the terminal, never as a menu of its own", () => {
        const { model } = makeModel({ model: "Opus 5.6" });
        const html = draw(model);
        expect(html).toContain('data-testid="composer-model"');
        expect(html).toContain(">Opus 5.6<");
        expect(html).toContain("Model: Opus 5.6. Opens the terminal, where you change it.");
        expect(html).toContain('data-tip="Opus 5.6: change it in the terminal"');
        expect(html).not.toContain('aria-haspopup="listbox"');
    });

    it("falls back on the model the session names, and draws none when neither does", () => {
        const { model } = makeModel();
        const html = drawWith(model, Shown({ session: { model: "claude-opus-5-6" } }));
        expect(html).toContain(">claude-opus-5-6<");
        expect(drawWith(makeModel().model, Shown({ session: {} }))).not.toContain("composer-model");
    });

    it("draws the share of the context the agent says the session uses, in a tone that warns as it fills", () => {
        const { model } = makeModel();
        const tone = (percent: number) =>
            /data-testid="composer-context"[^>]*/.exec(drawWith(model, Shown({ context: { percent } })))?.[0] ?? "";
        expect(drawWith(model, Shown({ context: { percent: 38 } }))).toContain(">38 %<");
        expect(drawWith(model, Shown({ context: { percent: 38 } }))).toContain("Context used: 38 %");
        const html = (percent: number) => drawWith(model, Shown({ context: { percent } }));
        expect(html(38)).toContain('data-tone="neutral"');
        expect(html(80)).toContain('data-tone="warning"');
        expect(html(95)).toContain('data-tone="danger"');
        expect(tone(38)).toContain('data-percent="38"');
    });

    it("draws no gauge without a share, or with one that is no share", () => {
        const { model } = makeModel();
        expect(drawWith(model, Shown())).not.toContain("composer-context");
        expect(drawWith(model, Shown({ context: { percent: -1 } }))).not.toContain("composer-context");
        expect(drawWith(model, Shown({ context: { percent: 120 } }))).not.toContain("composer-context");
    });
});

describe("the images of the message (AC-7)", () => {
    it("draws a thumbnail for each image, enlarged by a click and taken out by its own control, numbered", () => {
        const { model } = makeModel();
        thumbnails(model, 2);
        const html = draw(model);
        expect(html).toContain('data-testid="composer-images"');
        expect(html.match(/data-testid="composer-image-open"/g)).toHaveLength(2);
        expect(html).toContain('aria-label="Enlarge image 1"');
        expect(html).toContain('aria-label="Remove image 2"');
        expect(html).toContain('src="blob:invented-1"');
        expect(html.indexOf('data-testid="composer-images"')).toBeLessThan(
            html.indexOf('data-testid="composer-field"')
        );
    });

    it("draws no row of images for a message with none", () => {
        expect(draw(makeModel().model)).not.toContain("composer-images");
    });

    it("draws a tile with the domino for an image that is still being kept", () => {
        const { model } = makeModel();
        globalStore.set(model.attach.stagingAtom, [{ key: "s1" }]);
        const html = draw(model);
        expect(html).toContain('data-testid="composer-image-staging"');
        expect(html).toContain("df-domino-loader");
        expect(html).toContain("Preparing the image");
    });

    it("lets an image alone be sent, and holds the send while one is being kept", () => {
        const { model } = makeModel();
        thumbnails(model, 1);
        expect(draw(model)).not.toContain("data-hidden");
        globalStore.set(model.attach.stagingAtom, [{ key: "s1" }]);
        expect(draw(model)).toMatch(/data-testid="composer-send"/);
        expect(globalStore.get(model.controlAtom)).toEqual({ kind: "send", disabled: true });
    });

    it("shows the images of a message on its way with it, and no empty bubble for a message of images alone", () => {
        const { model } = makeModel();
        thumbnails(model, 1);
        const images = model.attach.takeImages();
        globalStore.set(model.pendingAtom, [
            { id: "m1", text: "", norm: "", phase: "waiting", sentAt: 1, run: Idle.run, kind: "", images },
        ]);
        const html = draw(model);
        expect(html).toContain('data-testid="composer-sent-images"');
        expect(html).toContain('alt="Image 1 of the message"');
        expect(html).not.toContain("mt-composer-sent-text");
    });

    it("shows that the images of a message still being typed are on their way, and only then", () => {
        const { model } = makeModel();
        thumbnails(model, 2);
        const images = model.attach.takeImages();
        const base = { id: "m1", text: "Look", norm: "look", sentAt: 0, run: Idle.run, kind: "" as const, images };
        globalStore.set(model.pendingAtom, [{ ...base, phase: "sending" as const }]);
        const sending = draw(model);
        expect(sending.match(/data-testid="composer-sent-image"/g)).toHaveLength(2);
        expect(sending.match(/data-waiting=""/g)).toHaveLength(2);
        expect(sending.match(/class="df-domino-loader"[^>]*aria-label="The agent is taking the image"/g)).toHaveLength(
            2
        );
        globalStore.set(model.pendingAtom, [{ ...base, phase: "waiting" as const, sentAt: 1 }]);
        const waiting = draw(model);
        expect(waiting).toContain('data-testid="composer-sent-image"');
        expect(waiting).not.toContain("data-waiting");
        expect(waiting).not.toContain("The agent is taking the image");
    });

    it("names the page an image is the picture of, in its thumbnail's label and tip, and says nothing for another image", () => {
        const { model } = makeModel();
        thumbnails(model, 2);
        const [first, second] = model.attach.images();
        globalStore.set(model.attach.imagesAtom, [{ ...first, page: "Staging dashboard" }, second]);
        const html = draw(model);
        expect(html).toContain('aria-label="Enlarge image 1, the page Staging dashboard"');
        expect(html).toContain('data-tip="Enlarge image 1, the page Staging dashboard"');
        expect(html).toContain('aria-label="Enlarge image 2"');
    });

    it("draws the share of the context as bare text with its ring, never in a frame", () => {
        const { model } = makeModel();
        for (const percent of [38, 80, 95]) {
            const html = drawWith(model, Shown({ context: { percent } }));
            const chip = /<span[^>]*data-testid="composer-context"[^>]*>/.exec(html)?.[0] ?? "";
            expect(chip).not.toBe("");
            expect(chip).not.toContain("df-tag");
            expect(html).not.toContain("df-tag");
            expect(chip).toContain('class="mt-composer-context"');
        }
    });

    it("draws the drop hint nowhere until a file is dragged over, and no native title or machine name anywhere", () => {
        const { model } = makeModel({ model: "Opus 5.6" });
        thumbnails(model, 1);
        const html = drawWith(model, Shown({ context: { percent: 50 } }));
        expect(html).not.toContain("composer-drop");
        expect(html).not.toMatch(/ title=/);
        expect(html).not.toMatch(/\b(Mac|macOS|Finder|Windows|Linux)\b/);
    });
});

describe("the lists of files and commands (AC-9)", () => {
    const render = (picker: PickerState) =>
        renderToStaticMarkup(
            <Provider store={globalStore}>
                <PickerRows picker={picker} listId="list1" onChoose={() => {}} onPoint={() => {}} />
            </Provider>
        );
    const base: PickerState = {
        kind: "files",
        token: { kind: "files", from: 0, to: 1, query: "" },
        status: "ready",
        files: [],
        commands: [],
        truncated: false,
        index: 0,
    };

    it("draws the files with their folder in a lighter tone, the folder's slash kept, and the highlighted one marked", () => {
        const html = render({
            ...base,
            files: [{ path: "src/app.ts" }, { path: "src/lib/", isdir: true }],
            index: 1,
        });
        expect(html.match(/role="option"/g)).toHaveLength(2);
        expect(html).toContain('id="list1-1"');
        expect(html).toMatch(/id="list1-1"[^>]*aria-selected="true"/);
        expect(html).toMatch(/id="list1-0"[^>]*aria-selected="false"/);
        expect(html).toContain(
            '<span class="mt-composer-option-dir">src/</span><span class="mt-composer-option-name">app.ts</span>'
        );
        expect(html).toContain('<span class="mt-composer-option-name">lib/</span>');
    });

    it("shows a file the agent cannot take in a mention disabled, with the reason, and a link with its own", () => {
        const html = render({
            ...base,
            files: [
                { path: "my file.txt", reason: "name" },
                { path: "shortcut", reason: "link" },
            ],
        });
        expect(html.match(/aria-disabled="true"/g)).toHaveLength(2);
        expect(html).toContain("Its name has characters the agent cannot take in a mention.");
        expect(html).toContain("A link: it is not followed out of the project.");
    });

    it("says more files match when wavesrv cut the list", () => {
        expect(render({ ...base, files: [{ path: "a" }], truncated: true })).toContain("type more of the name");
        expect(render({ ...base, files: [{ path: "a" }] })).not.toContain("composer-list-more");
    });

    it("says it is being read with the domino, says nothing matches, and says why a list was refused", () => {
        expect(render({ ...base, status: "loading" })).toContain("df-domino-loader");
        expect(render({ ...base, token: { ...base.token, query: "zz" } })).toContain("Nothing matches what you typed.");
        const refused = render({
            ...base,
            status: "refused",
            problem: { message: "That folder is outside the project." },
        });
        expect(refused).toContain("That folder is outside the project.");
        expect(render({ ...base, status: "refused" })).toContain("The list could not be read.");
    });

    it("draws the commands with their name, the menu tag, the scope and the description", () => {
        const html = render({
            ...base,
            kind: "slash",
            token: { kind: "slash", from: 0, to: 1, query: "" },
            commands: [
                { name: "/model", source: "builtin", opens: "menu" },
                { name: "/deploy", source: "command", scope: "project", description: "Ship the build" },
                { name: "/design:critique", source: "skill", plugin: "design", description: "Critique a design" },
                { name: "/notes", source: "command", scope: "user" },
            ],
        });
        expect(html.match(/role="option"/g)).toHaveLength(4);
        expect(html).toContain(">/model<");
        expect(html).toContain(">Menu<");
        expect(html).toContain(">Project<");
        expect(html).toContain(">Yours<");
        expect(html).toContain(">design<");
        expect(html).toContain("Ship the build");
    });
});

describe("in French", () => {
    it("words the plus, the model, the context and the lists", async () => {
        I18nModel.getInstance().setLanguageSetting("fr");
        await I18nModel.getInstance().whenReady();
        const { model } = makeModel({ model: "Opus 5.6" });
        thumbnails(model, 1);
        const html = drawWith(model, Shown({ context: { percent: 38 } }));
        expect(html).toContain('aria-label="Ajouter au message"');
        expect(html).toContain('aria-label="Agrandir l&#x27;image 1"');
        expect(html).toContain("Modèle\u00a0: Opus 5.6.");
        expect(html).toContain("Contexte utilisé\u00a0: 38\u00a0%");
        expect(html).toContain(">38\u00a0%<");
    });

    it("words the field, the control and the line that stands in its place", async () => {
        I18nModel.getInstance().setLanguageSetting("fr");
        await I18nModel.getInstance().whenReady();
        const idle = makeModel({ working: true });
        const html = draw(idle.model);
        expect(html).toContain('aria-label="Message à Jules"');
        expect(html).toContain('placeholder="Ajoutez une précision, Jules la lira"');
        expect(draw(makeModel().model)).toContain('placeholder="Demandez quelque chose à Jules"');
        expect(html).toContain('aria-label="Arrêter Jules"');
        const waiting = draw(makeModel({ waiting: true }).model);
        expect(waiting).toContain("Affiché dans le terminal");
        expect(waiting).toContain("Aller au terminal");
    });

    it("says that the images, not the text, wait in the prompt, and what sending again does", async () => {
        I18nModel.getInstance().setLanguageSetting("fr");
        await I18nModel.getInstance().whenReady();
        const { model } = makeModel();
        notice(model, { reason: "requestpending", pasted: true, offer: "goto" });
        const html = draw(model);
        expect(html).toContain('data-testid="composer-notice-pasted"');
        expect(html).toContain(
            "MoltenTerm avait déjà collé les images\u00a0: elles sont dans l&#x27;invite de Jules, et le texte n&#x27;a pas été tapé."
        );
        expect(html).toContain("un nouvel envoi vous demande de confirmer qu&#x27;on la vide.");
        expect(html).not.toContain("le remplace");
    });

    it("says that the images and the text wait in the prompt, and what sending again does", async () => {
        I18nModel.getInstance().setLanguageSetting("fr");
        await I18nModel.getInstance().whenReady();
        const { model } = makeModel();
        notice(model, { reason: "requestpending", typed: true, pasted: true, offer: "goto" });
        const html = draw(model);
        expect(html).toContain(
            "MoltenTerm avait déjà collé les images et tapé le texte\u00a0: ils sont dans l&#x27;invite de Jules, mais pas envoyés."
        );
        expect(html).toContain("un nouvel envoi vous demande de confirmer qu&#x27;on la vide.");
        expect(html).not.toContain("le remplace");
    });

    it("says that sending again replaces the text only when it is the text alone that waits", async () => {
        I18nModel.getInstance().setLanguageSetting("fr");
        await I18nModel.getInstance().whenReady();
        const { model } = makeModel();
        notice(model, { reason: "requestpending", typed: true, offer: "goto" });
        const html = draw(model);
        expect(html).toContain(
            "Le texte est aussi dans l&#x27;invite de Jules, mais n&#x27;est pas envoyé. Un nouvel envoi le remplace."
        );
        expect(html).not.toContain("composer-notice-pasted");
        expect(html).not.toContain("confirmer");
    });

    it.each([
        ["missingleft", "n&#x27;a pas pris l&#x27;image", "ne peut pas dire ce que son collage a laissé"],
        [
            "missingkept",
            "n&#x27;a pas pris l&#x27;image",
            "Ce que MoltenTerm a collé reste dans l&#x27;invite de Claude Code",
        ],
        ["slowleft", "n&#x27;a pas pris toutes les images à temps", "ne peut pas dire ce que son collage a laissé"],
        [
            "slowkept",
            "n&#x27;a pas pris toutes les images à temps",
            "Ce que MoltenTerm a collé reste dans l&#x27;invite de Claude Code",
        ],
    ])(
        "says in its own words, with no line of the window's, what %s leaves and what sending again does",
        async (code, why, what) => {
            I18nModel.getInstance().setLanguageSetting("fr");
            await I18nModel.getInstance().whenReady();
            const { model } = makeModel();
            notice(model, {
                reason: "imagemissing",
                offer: "goto",
                messagetext: { code: `termupdate.conversation.image.${code}`, vars: { agent: "Claude Code" } },
            });
            const html = draw(model);
            expect(html).toContain(`Claude Code ${why}, donc rien n&#x27;a été envoyé.`);
            expect(html).toContain(what);
            expect(html).toContain("son texte n&#x27;a pas été tapé.");
            expect(html).toContain(
                "Tant que l&#x27;invite n&#x27;est pas vidée là-bas, un nouvel envoi vous demande de confirmer qu&#x27;on la vide."
            );
            expect(html).not.toContain("composer-notice-typed");
            expect(html).not.toContain("composer-notice-pasted");
            expect(html).not.toContain("aussi dans");
            expect(html).not.toContain("le remplace");
        }
    );
});
