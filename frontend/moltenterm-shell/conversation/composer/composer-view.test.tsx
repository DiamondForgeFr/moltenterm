// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What the message field draws (FR-CONV-003, #3070, #3159), in its states: empty, with a text, with images in the text, with
// the agent at work (the stop control stays in view), with messages on their way or not seen, with a refusal and the way out
// of it, and with the line that stands in the field's place when the agent asks for something in its terminal. The tests run
// in a plain Node environment, on invented models and a store of their own.

import { globalStore } from "@/app/store/jotaiStore";
import { atom, PrimitiveAtom, Provider } from "jotai";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import type { AgentScreen } from "../../agent-screen/agent-screen";
import type { PermitRequest } from "../../companion/companion-permit-model";
import { I18nModel, t } from "../../i18n/i18n";
import { ConversationState, emptyConversation } from "../conversation-model";
import { MarkPreview } from "../image-mark";
import type { LiveView } from "../live/live-model";
import type { DraftImage, PickerState } from "./composer-attach";
import { pickedWords } from "./composer-field";
import { PickerRows } from "./composer-lists";
import { markOf, marksOf } from "./composer-marks";
import { ComposerDeps, ComposerFacts, ComposerModel, NoFacts, NoGate } from "./composer-model";
import { MaxImages } from "./composer-types";
import { ComposerView } from "./composer-view";
import type { OutboxItem } from "./outbox";

const Idle: ComposerFacts = { agent: "claude", name: "Jules", working: false, waiting: false, run: "claude|1|1" };
let sequence = 0;

function makeModel(initial: Partial<ComposerFacts> = {}, more: Partial<ComposerDeps> = {}) {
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
        ...more,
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

describe("the agent's live screen (#3221)", () => {
    const screen: AgentScreen = {
        kind: "asks",
        atPrompt: false,
        promptEmpty: false,
        top: 0,
        bottom: 3,
        topKnown: true,
        choice: 1,
        columns: 20,
        closes: "close",
        subject: "",
        list: null,
    };
    const open = (model: ComposerModel, patch: Partial<LiveView> = {}) =>
        globalStore.set(model.live.viewAtom, { state: "open", screen, since: 1, closes: true, ...patch });

    it("takes the field's place, says who waits once, and keeps the draft", () => {
        const { model } = makeModel({ waiting: true });
        model.edit("half a message");
        notice(model, {});
        open(model);
        const html = draw(model);
        expect(html).toContain('data-testid="live-screen"');
        expect(html).toContain("Jules is waiting for your choice");
        expect(html).toContain('aria-label="Jules&#x27;s screen"');
        expect(html).toContain('data-testid="live-close"');
        for (const gone of ["composer-field", "composer-shown", "composer-notice"]) {
            expect(html).not.toContain(`data-testid="${gone}"`);
        }
        globalStore.set(model.live.viewAtom, { state: "reads", screen: null, since: 0, closes: false });
        expect(draw(model)).toContain("half a message</textarea>");
    });

    it("names a sign-in and a trust, and has no close control where Escape is an answer", () => {
        const { model } = makeModel();
        open(model, { screen: { ...screen, subject: "signin" }, closes: false });
        expect(draw(model)).toContain("Jules needs to sign in");
        expect(draw(model)).not.toContain('data-testid="live-close"');
        open(model, { screen: { ...screen, subject: "trust" }, closes: false });
        expect(draw(model)).toContain("Jules asks whether you trust this folder");
    });

    it("is never there with a card", () => {
        const request = { id: "r", blockid: "b", tool: "Bash", toolinput: { command: "ls" }, at: 1, state: "held" };
        const { model } = makeModel({}, { request: atom({ ...request, deadline: 1e15 } as PermitRequest) });
        open(model);
        expect(globalStore.get(model.slotAtom)).toBe("permission");
        expect(draw(model)).not.toContain('data-testid="live-screen"');
    });

    it("leaves the field while the screen is read and asks nothing, whatever the agent's state says", () => {
        const { model } = makeModel({ waiting: true });
        expect(globalStore.get(model.slotAtom)).toBe("waiting");
        globalStore.set(model.live.viewAtom, { state: "reads", screen: null, since: 0, closes: false });
        expect(globalStore.get(model.slotAtom)).toBe("");
    });
});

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
        expect(html).toContain('placeholder="Write to Jules. @ for an agent or a file, / for a command"');
        expect(html).toContain('data-conv-input=""');
        expect(html).not.toContain('data-testid="composer-send"');
        expect(html).not.toContain('data-testid="composer-stop"');
    });

    it("keeps the text being written", () => {
        const { model } = makeModel();
        model.edit("Add a test\nfor the cart");
        const html = draw(model);
        expect(html).toContain("Add a test\nfor the cart</textarea>");
        expect(html).toContain('aria-label="Send"');
        expect(html).not.toContain('data-testid="composer-stop"');
    });

    it("speaks of adding a detail while the agent works, and its control stops it", () => {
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

    it("keeps the stop in view beside the send while the agent works and the field holds a text (#3159)", () => {
        const { model } = makeModel({ working: true });
        model.edit("one more detail");
        const html = draw(model);
        expect(html).toContain('aria-label="Add to its request"');
        expect(html).toContain('aria-label="Stop Jules"');
        expect(html.indexOf('data-testid="composer-stop"')).toBeLessThan(html.indexOf('data-testid="composer-send"'));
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

describe("the messages that wait (#3212)", () => {
    const wait = (model: ComposerModel, ...items: Partial<OutboxItem>[]) =>
        globalStore.set(
            model.outAtom,
            items.map((item, i) => ({
                item: { id: `w${i}`, text: `text ${i}`, at: 1, phase: "waiting", ...item } as OutboxItem,
                text: `text ${i}`,
                images: [],
                run: "",
            }))
        );

    it("stand above the field, each with where it is and the way to take it back", () => {
        const { model } = makeModel({ working: true });
        wait(model, { reason: "working" }, {});
        const html = draw(model);
        expect(html.match(/data-testid="composer-waiting"/g)).toHaveLength(2);
        expect(html.match(/data-testid="composer-waiting-cancel"/g)).toHaveLength(2);
        expect(html).toContain("Leaves once Jules has finished");
        expect(html).toContain("Then");
        expect(html).not.toContain("composer-waiting-send");
        expect(html.indexOf("composer-waiting")).toBeLessThan(html.indexOf("composer-field"));
    });

    it("offer to send only after a question, and never the way to the terminal", () => {
        const { model } = makeModel();
        wait(model, { phase: "asking", reason: "otherrun", act: "send", way: "asks" });
        const html = draw(model);
        expect(html).toContain('data-testid="composer-waiting-send"');
        expect(html).toContain("Jules restarted");
        expect(html).not.toContain("Go to terminal");
    });

    it("stay while a question is open, and when the agent runs no more", () => {
        const waiting = makeModel({ waiting: true }).model;
        wait(waiting, { reason: "waiting" });
        expect(draw(waiting)).toContain("After your answer");
        const gone = makeModel({ ...NoFacts }).model;
        wait(gone, { reason: "noagent", agentname: "Claude Code" });
        const html = draw(gone);
        expect(html).toContain("Claude Code is not running");
        expect(html).not.toContain("composer-field");
    });

    it("offer nothing more while one is taken back", () => {
        const { model } = makeModel();
        wait(model, { cancelling: true });
        const html = draw(model);
        expect(html).toContain("Taking it back…");
        expect(html).not.toContain("composer-waiting-cancel");
    });

    it("say nothing under a message the agent took", () => {
        const { model } = makeModel();
        globalStore.set(model.pendingAtom, [
            { id: "a", text: "read", norm: "read", phase: "waiting", sentAt: 1, run: "r", kind: "", taken: true },
        ]);
        const html = draw(model);
        expect(html).toContain('data-phase="taken"');
        expect(html).not.toContain("mt-composer-sent-note");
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

    it("offers to restart an agent that started before an update, by name, and no way to the terminal (#3240)", () => {
        const { model } = makeModel();
        notice(model, { reason: "draftolder", offer: "restart" });
        const html = draw(model);
        expect(html).toContain('data-testid="composer-notice-restart"');
        expect(html).toContain("Restart Jules");
        expect(html).not.toContain("composer-notice-goto");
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
    const Codex: Partial<ComposerFacts> = {
        agent: "codex",
        name: "Codex",
        run: "codex|1|1",
        readonly: true,
        answers: true,
    };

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

    it("keeps the share of the context the session says in its foot", () => {
        const { model } = makeModel(Codex);
        const html = drawWith(model, { ...emptyConversation("ready"), context: { percent: 42 } });
        expect(html).toContain('data-testid="composer-context"');
        expect(html).toContain('data-percent="42"');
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

        it("keeps the way to the terminal after an answered question while a sub-agent may be the one asking", () => {
            const { model } = makeModel({ ...Codex, waiting: true });
            const answered = Asking("Which theme?");
            answered.turns[0].items[0].tool.done = true;
            answered.subagents = [{ id: "sub-1", state: "working" }];
            expect(drawWith(model, answered)).toContain('data-testid="composer-shown"');
            answered.subagents = [{ id: "sub-1", state: "quiet" }];
            expect(drawWith(model, answered)).toContain('data-testid="composer-shown"');
            for (const finished of ["done", "failed", "stopped"]) {
                answered.subagents = [{ id: "sub-1", state: finished }];
                expect(drawWith(model, answered)).not.toContain('data-testid="composer-shown"');
            }
        });

        it("keeps the way to the terminal for an agent the view neither writes to nor answers, its question answered", () => {
            const { model } = makeModel({
                ...Codex,
                agent: "kimi",
                name: "Kimi",
                run: "kimi|1|1",
                answers: false,
                waiting: true,
            });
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

const Look = `Look ${markOf(0)} and ${markOf(1)}.`;

// A draft that holds invented images, each at its mark.
function withPictures(model: ComposerModel, text = Look, patch: Partial<DraftImage> = {}) {
    model.attach.restoreImages(
        marksOf(text).map((mark, i) => ({
            mark,
            id: `img${i + 1}`,
            mime: "image/png",
            bytes: 2048,
            width: 4,
            height: 3,
            url: `blob:invented-${i + 1}`,
            ...patch,
        }))
    );
    model.edit(text);
}

const fieldOf = (html: string) => /<textarea[^>]*>([^<]*)<\/textarea>/.exec(html)?.[1];
const marksDrawn = (html: string) => html.match(/<button[^>]*data-testid="image-mark"[^>]*>/g) ?? [];

describe("the foot of the field: the context at the left, the controls at the right (AC-10, #3159)", () => {
    it("draws no plus, no model and no microphone: only what works, and the hidden choice of image files", () => {
        const { model } = makeModel({ tool: "Claude Code" });
        const html = drawWith(model, Shown({ session: { model: "claude-opus-5-6" }, context: { percent: 38 } }));
        expect(html).toContain('data-testid="composer-image-input"');
        expect(html).toContain('accept="image/*"');
        expect(html).toContain("multiple");
        const foot = html.slice(html.indexOf('class="mt-composer-tools"'));
        expect(foot.match(/<button/g)).toHaveLength(1);
        expect(html).not.toContain("claude-opus-5-6");
        expect(html).not.toContain('aria-haspopup="menu"');
    });

    it("draws the share of the context as a button that says it opens the companion", () => {
        const { model } = makeModel();
        const html = drawWith(model, Shown({ context: { percent: 38 } }));
        const button = /<button[^>]*data-testid="composer-context"[^>]*>/.exec(html)?.[0] ?? "";
        expect(button).toContain('aria-label="Context used: 38 %. See what fills it."');
        expect(button).toContain('data-tip="How much of its context the agent uses. See what fills it."');
        expect(button).toContain('data-percent="38"');
        expect(html).toContain("Context </span>38 %</span>");
        expect(html.indexOf('data-testid="composer-context"')).toBeLessThan(html.indexOf("mt-composer-spacer"));
    });

    it("warns as the context fills, and draws nothing when the agent gave no share, or none that is one", () => {
        const { model } = makeModel();
        const html = (percent: number) => drawWith(model, Shown({ context: { percent } }));
        expect(html(38)).toContain('data-tone="neutral"');
        expect(html(80)).toContain('data-tone="warning"');
        expect(html(95)).toContain('data-tone="danger"');
        expect(draw(model)).not.toContain("composer-context");
        expect(html(-1)).not.toContain("composer-context");
        expect(html(120)).not.toContain("composer-context");
    });
});

describe("the images in the text (AC-7, #3159)", () => {
    it("holds one character for each in the field, and draws its picture and its number over it", () => {
        const { model } = makeModel();
        withPictures(model);
        const html = draw(model);
        expect(fieldOf(html)).toBe(Look);
        const marks = marksDrawn(html);
        expect(marks).toHaveLength(2);
        expect(marks[0]).toContain('aria-label="Image 1"');
        expect(marks[1]).toContain('data-n="2"');
        expect(html).toContain('src="blob:invented-1"');
        // The copy that carries the pictures holds the same text, unseen: the pictures stand where the characters are.
        const copy = html.slice(html.indexOf('data-testid="composer-marks"'));
        expect(copy.startsWith('data-testid="composer-marks">Look <span>')).toBe(true);
        expect(copy).toContain("</span> and <span>");
    });

    it("keeps the pictures out of the way of the keyboard and of what a screen reader reads: the field says them", () => {
        const { model } = makeModel();
        withPictures(model);
        const html = draw(model);
        expect(html).toContain('<div class="mt-composer-marks" aria-hidden="true"');
        for (const mark of marksDrawn(html)) {
            expect(mark).toContain('tabindex="-1"');
        }
        expect(html).toContain('<span class="sr-only" role="status" data-testid="composer-picked"></span>');
    });

    it("draws no copy of the text for a message with no image", () => {
        const { model } = makeModel();
        model.edit("just words");
        expect(draw(model)).not.toContain("composer-marks");
    });

    it("numbers the images by their place in the text, not by the order they came in", () => {
        const { model } = makeModel();
        withPictures(model);
        model.edit(`${markOf(1)} before ${markOf(0)}`);
        const html = draw(model);
        expect(html.indexOf("blob:invented-2")).toBeLessThan(html.indexOf("blob:invented-1"));
        expect(marksDrawn(html).map((mark) => /data-n="(\d)"/.exec(mark)[1])).toEqual(["1", "2"]);
    });

    it("draws the domino in the mark of an image that is still being kept, and holds the send", () => {
        const { model } = makeModel();
        withPictures(model, `Look ${markOf(0)}`, { id: "", url: "" });
        const html = draw(model);
        expect(marksDrawn(html)[0]).toContain('aria-busy="true"');
        expect(html).toContain("df-domino-loader");
        expect(html).toMatch(/<button[^>]*disabled=""[^>]*data-testid="composer-send"/);
    });

    it("lets an image alone be sent", () => {
        const { model } = makeModel();
        withPictures(model, markOf(0));
        expect(globalStore.get(model.controlAtom)).toEqual({ send: { disabled: false }, stop: null });
        expect(draw(model)).toContain('data-testid="composer-send"');
    });

    it("names the file or the page an image is the picture of", () => {
        const { model } = makeModel();
        withPictures(model, markOf(0), { page: "Staging dashboard" });
        expect(marksDrawn(draw(model))[0]).toContain('aria-label="Image 1, Staging dashboard"');
        const other = makeModel().model;
        withPictures(other, markOf(0), { name: "cart.png" });
        expect(marksDrawn(draw(other))[0]).toContain('aria-label="Image 1, cart.png"');
    });

    it("says a mark the arrows stopped on, and how it goes", () => {
        const image = { mark: markOf(0), id: "aa", mime: "image/png", bytes: 3, url: "blob:picture" };
        expect(pickedWords(t, 2, image)).toBe("Image 2. Enter shows it full size, Delete takes it out of the message.");
        expect(pickedWords(t, 2, { ...image, name: "cart.png" })).toBe(
            "Image 2, cart.png. Enter shows it full size, Delete takes it out of the message."
        );
        expect(pickedWords(t, 2, { ...image, refused: "imagemissing" })).toBe(
            "The agent did not take image 2. Enter tries again, Delete takes it out of the message."
        );
    });

    it("says on its mark why the agent did not take an image, and the way out", () => {
        const drawn = (refused: string) => {
            const { model } = makeModel();
            withPictures(model, markOf(0), { refused });
            return marksDrawn(draw(model))[0];
        };
        expect(drawn("imagemissing")).toContain(
            'data-tip="The agent did not take image 1. Click to try again, or take it out of the message."'
        );
        expect(drawn("imagemissing")).toContain("data-unread");
        // An image whose copy is gone is not to be tried again.
        expect(drawn("imagegone")).toContain(
            'data-tip="MoltenTerm no longer has image 1: take it out and add it again."'
        );
        expect(drawn("imageunsafe")).toContain("cannot give image 1 to the agent safely");
        expect(drawn("imagebase")).toContain("which images this session already holds");
        expect(drawn("")).not.toContain("data-unread");
    });

    it("says under a refusal how many images are too many, and nothing of it for a message that holds its number", () => {
        const { model } = makeModel();
        notice(model, { message: "Claude Code is working.", images: MaxImages + 2 });
        const html = draw(model);
        expect(html).toContain("Claude Code is working.");
        expect(html).toContain("The message holds 12 images, 10 at most: take 2 out, then send it.");
        notice(model, { reason: "imagetoomany", localKey: "conversation.composer.imageNotSent", images: 11 });
        const alone = draw(model);
        expect(alone).toContain(">Nothing was sent.</span>");
        expect(alone).toContain("take 1 out");
        notice(model, { images: MaxImages });
        expect(draw(model)).not.toContain("composer-notice-over");
        notice(model, {});
        expect(draw(model)).not.toContain("composer-notice-over");
    });

    it("says what shows the image full size: the key for the keyboard, the click for the pointer", async () => {
        const caption = (byKey: boolean) =>
            renderToStaticMarkup(<MarkPreview n={1} src="blob:invented-1" name="cart.png" byKey={byKey} />);
        expect(caption(true)).toContain("Enter: enlarge");
        expect(caption(false)).toContain("click: enlarge");
        I18nModel.getInstance().setLanguageSetting("fr");
        await I18nModel.getInstance().whenReady();
        expect(caption(true)).toContain("Entrée\u00a0: en grand");
    });

    it("draws the images of a message on its way at their place in its words, reached by the keyboard", () => {
        const { model } = makeModel();
        withPictures(model);
        const images = model.attach.takeImages();
        globalStore.set(model.pendingAtom, [
            { id: "m1", text: Look, norm: "", phase: "waiting", sentAt: 1, run: Idle.run, kind: "", images },
        ]);
        model.edit("");
        const html = draw(model);
        const bubble = html.slice(html.indexOf('class="mt-composer-sent-text"'), html.indexOf("mt-composer-sent-note"));
        expect(bubble).toContain('mt-composer-sent-text">Look <span>');
        expect(marksDrawn(bubble)).toHaveLength(2);
        expect(bubble).not.toContain("tabindex");
        // The private character is the field's alone: a bubble draws the picture in its place.
        expect(bubble).not.toContain(markOf(0));
    });

    it("draws the drop hint nowhere until a file is dragged over, and no native title or machine name anywhere", () => {
        const { model } = makeModel();
        withPictures(model);
        const html = drawWith(model, Shown({ context: { percent: 50 } }));
        expect(html).not.toContain("composer-drop");
        expect(html).not.toMatch(/ title=/);
        expect(html).not.toMatch(/\b(Mac|macOS|Finder|Windows|Linux)\b/);
    });
});

describe("the lists of files and of commands (AC-9)", () => {
    const render = (picker: PickerState, tool = "Claude Code") =>
        renderToStaticMarkup(
            <Provider store={globalStore}>
                <PickerRows picker={picker} listId="list1" tool={tool} onChoose={() => {}} onPoint={() => {}} />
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
    const words = (html: string) => html.replace(/<[^>]*>/g, "");

    it("draws the files with their whole path, the letters that were typed told apart, and the highlighted one", () => {
        const html = render({
            ...base,
            token: { kind: "files", from: 0, to: 4, query: "src" },
            files: [{ path: "src/app.ts" }, { path: "src/lib/", isdir: true }],
            index: 1,
        });
        expect(html.match(/role="option"/g)).toHaveLength(2);
        expect(html).toMatch(/id="list1-1"[^>]*aria-selected="true"/);
        expect(html).toMatch(/id="list1-0"[^>]*aria-selected="false"/);
        expect(html).toContain('<span class="mt-composer-option-match">src</span>/app.ts');
        expect(html).toMatch(/role="group" aria-label="Project files"/);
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
        expect(render({ ...base, token: { ...base.token, query: "zz" } })).toContain("No agent or file for “zz”");
        const refused = render({
            ...base,
            status: "refused",
            problem: { message: "That folder is outside the project." },
        });
        expect(refused).toContain("That folder is outside the project.");
        expect(render({ ...base, status: "refused" })).toContain("The list could not be read.");
    });

    const slash: PickerState = {
        ...base,
        kind: "slash",
        token: { kind: "slash", from: 0, to: 1, query: "" },
        commands: [
            { name: "/model", source: "builtin", opens: "menu" },
            { name: "/deploy", source: "command", scope: "project", description: "Ship the build" },
            { name: "/design:critique", source: "skill", plugin: "design", description: "Critique a design" },
            { name: "/notes", source: "command", scope: "user" },
        ],
    };

    it("puts what a slash adds first, then the agent's commands under its name", () => {
        const html = render(slash);
        expect(html.match(/role="option"/g)).toHaveLength(6);
        expect(html.match(/role="group" aria-label="([^"]*)"/g)).toEqual([
            'role="group" aria-label="Add"',
            'role="group" aria-label="Commands of Claude Code"',
        ]);
        expect(html.indexOf("Capture a page")).toBeLessThan(html.indexOf("/model"));
        expect(render(slash, "")).toContain('aria-label="Commands"');
    });

    it("draws the commands with their name, the menu tag, the scope and the description", () => {
        const text = words(render(slash));
        expect(text).toContain("/modelMenu");
        expect(text).toContain("/deployShip the buildProject");
        expect(text).toContain("/design:critiqueCritique a designdesign");
        expect(text).toContain("/notesYours");
    });

    it("keeps to what can be added inside a message, and never says that a command is missing there", () => {
        const html = render({ ...slash, commands: [], token: { kind: "slash", from: 9, to: 10, query: "" } });
        expect(html.match(/role="option"/g)).toHaveLength(2);
        expect(html).not.toContain("composer-list-empty");
    });

    it("says nothing matches when the word is no command and nothing that can be added", () => {
        const none = { ...slash, commands: [], token: { ...slash.token, query: "zz" } };
        expect(render(none)).toContain("Nothing matches what you typed.");
    });
});

describe("in French", () => {
    it("words the context, the images and the lists", async () => {
        I18nModel.getInstance().setLanguageSetting("fr");
        await I18nModel.getInstance().whenReady();
        const { model } = makeModel();
        withPictures(model);
        const html = drawWith(model, Shown({ context: { percent: 38 } }));
        expect(html).toContain('aria-label="Contexte utilisé\u00a0: 38\u00a0%. Voir ce qui le remplit."');
        expect(html).toContain("Contexte </span>38\u00a0%</span>");
        expect(html).toContain('aria-label="Image 1"');
    });

    it("words the field, the controls and the line that stands in its place", async () => {
        I18nModel.getInstance().setLanguageSetting("fr");
        await I18nModel.getInstance().whenReady();
        const working = makeModel({ working: true });
        working.model.edit("et la facture");
        const html = draw(working.model);
        expect(html).toContain('aria-label="Message à Jules"');
        expect(html).toContain('placeholder="Ajoutez une précision, Jules la lira"');
        expect(draw(makeModel().model)).toContain(
            'placeholder="Écrivez à Jules. @ pour un agent ou un fichier, / pour une commande"'
        );
        expect(html).toContain('aria-label="Arrêter Jules"');
        expect(html).toContain('aria-label="Ajouter à sa demande"');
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
