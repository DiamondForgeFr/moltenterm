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
import { emptyConversation } from "../conversation-model";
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

describe("in French", () => {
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
});
