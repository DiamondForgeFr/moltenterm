// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What the message field's place draws when the agent asks (FR-CONV-003, #3070, AC-3, AC-4, AC-12, AC-13, AC-14): its question,
// one at a time, or its permission request, in the place of the field, with the text being written kept for when the field
// comes back. The tests run in a plain Node environment on invented models and a fake wavesrv.

import { globalStore } from "@/app/store/jotaiStore";
import { atom, PrimitiveAtom, Provider } from "jotai";
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PermitRequest } from "../../companion/companion-permit-model";
import { I18nModel } from "../../i18n/i18n";
import { emptyConversation } from "../conversation-model";
import { Freshness, Gesture, SettleMs } from "./composer-fresh";
import { ComposerDeps, ComposerFacts, ComposerModel } from "./composer-model";
import { ComposerView } from "./composer-view";

const Idle: ComposerFacts = { agent: "claude", name: "Jules", working: false, waiting: false, run: "claude|1|1" };
let sequence = 0;

const fresh = new Freshness();
fresh.draw(0);
const gesture = (): Gesture => fresh.acceptKey(SettleMs, false);

const question = (extra: Partial<PermitRequest> = {}): PermitRequest => ({
    id: "r1",
    blockid: "",
    tool: "AskUserQuestion",
    at: 1,
    state: "held",
    kind: "question",
    deadline: Date.now() + 3_600_000,
    questions: [
        {
            question: "Can a promo code also give free shipping?",
            header: "Shipping",
            options: [
                { label: "No, never", description: "The discount applies to items only." },
                { label: "Yes, for some codes", description: "I add an option to the promo code." },
            ],
        },
        {
            question: "Which cases do I test too?",
            multiselect: true,
            options: [{ label: "An expired code" }, { label: "An empty cart" }, { label: "Two codes in a row" }],
        },
    ],
    ...extra,
});

const permission = (extra: Partial<PermitRequest> = {}): PermitRequest => ({
    id: "p1",
    blockid: "",
    tool: "Bash",
    toolinput: { command: "npm test -- cart" },
    cwd: "/work/demo-shop",
    at: 1,
    state: "held",
    deadline: Date.now() + 3_600_000,
    ...extra,
});

function makeModel(initial: Partial<ComposerFacts> = {}) {
    sequence += 1;
    const blockId = `cards-block-${sequence}`;
    const facts = atom({ ...Idle, ...initial }) as PrimitiveAtom<ComposerFacts>;
    const request = atom(null as PermitRequest) as PrimitiveAtom<PermitRequest>;
    const send = vi.fn(() => new Promise(() => {}));
    const answer = vi.fn(() => Promise.resolve({ status: "answered" as const }));
    const deps: ComposerDeps = {
        facts,
        send: send as never,
        interrupt: () => new Promise(() => {}),
        now: () => Date.now(),
        after: () => () => {},
        gotoTerminal: () => {},
        request,
        answer,
        watch: () => () => {},
    };
    const model = new ComposerModel(blockId, deps);
    const ask = (r: PermitRequest) => globalStore.set(request, r == null ? null : { ...r, blockid: blockId });
    return { model, facts, ask, send, answer, blockId };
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

describe("a question of the agent", () => {
    it("takes the place of the field, with its count, its choices numbered, and a row for the developer's own words", () => {
        const { model, ask } = makeModel();
        ask(question());
        const html = draw(model);
        expect(html).toContain('data-testid="composer-question"');
        expect(html).not.toContain('data-testid="composer-field"');
        expect(html).not.toContain('data-testid="composer-send"');
        expect(html).toContain("Question 1 of 2");
        expect(html).toContain("Can a promo code also give free shipping?");
        expect(html).toContain('data-testid="composer-question-header"');
        expect(html).toContain("Shipping");
        expect(html).toContain("No, never");
        expect(html).toContain("The discount applies to items only.");
        expect(html).toContain('aria-keyshortcuts="1"');
        expect(html).toContain('aria-keyshortcuts="2"');
        expect(html).toContain('data-testid="composer-question-own"');
        expect(html).toContain('placeholder="Another answer"');
        expect(html).toContain('aria-label="Question from Jules"');
    });

    it("offers not to answer and to answer in the terminal, and no way back at the first question", () => {
        const { model, ask } = makeModel();
        ask(question());
        const html = draw(model);
        expect(html).toContain('data-testid="composer-question-decline"');
        expect(html).toContain("Don&#x27;t answer");
        expect(html).toContain('data-testid="composer-question-terminal"');
        expect(html).toContain("Answer in the terminal");
        expect(html).not.toContain('data-testid="composer-question-back"');
        expect(html).not.toContain('data-testid="composer-question-confirm"');
    });

    it("shows the second question with the way back, the choices to tick and the Answer", () => {
        const { model, ask } = makeModel();
        const request = question();
        ask(request);
        model.card.pickFromCard({ ...request, blockid: model.blockId }, 0, 1, gesture());
        const html = draw(model);
        expect(html).toContain("Question 2 of 2, several answers possible");
        expect(html).toContain("Which cases do I test too?");
        expect(html).toContain('role="checkbox"');
        expect(html).toContain('aria-checked="false"');
        expect(html).toContain('data-testid="composer-question-back"');
        expect(html).toContain("Previous question");
        expect(html).toContain('data-testid="composer-question-confirm"');
        expect(html).toContain(">Answer<");
    });

    it("shows what was picked, and goes back to what was picked before", () => {
        const { model, ask } = makeModel();
        const request = { ...question(), blockid: model.blockId };
        ask(request);
        model.card.pickFromCard(request, 0, 1, gesture());
        model.card.pickFromCard(request, 1, 2, gesture());
        let html = draw(model);
        expect(html).toContain('aria-checked="true"');
        model.card.backFromCard(request, gesture());
        html = draw(model);
        expect(html).toContain("Question 1 of 2");
        expect(html).toMatch(/mt-selected[^>]*data-testid="composer-question-choice-1"/);
    });

    it("keeps the text being written, and gives the field back with it when the question is gone", () => {
        const { model, ask } = makeModel();
        model.edit("Also check the invoice");
        ask(question());
        const html = draw(model);
        expect(html).not.toContain("Also check the invoice");
        ask(null);
        const back = draw(model);
        expect(back).toContain("Also check the invoice</textarea>");
        expect(back).not.toContain('data-testid="composer-question"');
    });

    it("writes nothing and sends nothing while it is there", () => {
        const { model, ask, send } = makeModel();
        model.edit("hello");
        ask(question());
        model.sendFromField();
        expect(send).not.toHaveBeenCalled();
        expect(globalStore.get(model.slotAtom)).toBe("question");
    });

    it("is there while the agent's state still says it works, since the gate decides what it waits on", () => {
        const { model, ask } = makeModel({ working: true });
        ask(question());
        expect(globalStore.get(model.slotAtom)).toBe("question");
    });

    it("keeps the agent's short header for assistive technology only, and draws no tag for it", () => {
        const { model, ask } = makeModel();
        ask(question());
        const html = draw(model);
        expect(html).toMatch(/<span class="sr-only" data-testid="composer-question-header">Shipping<\/span>/);
        expect(html).not.toContain("mt-tag");
        expect(html).not.toContain("df-tag");
    });

    it("leaves no header when the agent gave none", () => {
        const { model, ask } = makeModel();
        ask(
            question({
                questions: [{ question: "Which?", options: [{ label: "a" }, { label: "b" }] }],
            })
        );
        expect(draw(model)).not.toContain('data-testid="composer-question-header"');
    });

    it("starts the developer's own words where the labels of the choices start, with and without tick boxes", () => {
        const { model, ask } = makeModel();
        ask(question());
        const single = draw(model);
        expect(single).not.toContain("mt-ask-check-gap");
        expect(single).not.toContain('class="mt-ask-check"');
        ask(
            question({
                questions: [{ question: "Which cases?", multiselect: true, options: [{ label: "a" }, { label: "b" }] }],
            })
        );
        const many = draw(model);
        expect(many.match(/class="mt-ask-check"/g)).toHaveLength(2);
        expect(many.match(/class="mt-ask-check-gap"/g)).toHaveLength(1);
        // The gap stands in the own-words row at the place of the tick box, between the number and the field.
        expect(many).toMatch(
            /data-testid="composer-question-own"[^>]*><span class="mt-ask-num"[^>]*>3<\/span><span class="mt-ask-check-gap" aria-hidden="true"><\/span>/
        );
    });

    it("gives the gap the width of a tick box, and the words field no padding of its own", () => {
        const css = readFileSync(new URL("./composer-ask.css", import.meta.url), "utf8");
        const rule = (selector: string) =>
            new RegExp(`${selector.replace(/[.]/g, "\\.")}\\s*\\{([^}]*)\\}`).exec(css)?.[1] ?? "";
        const size = (body: string, prop: string) => new RegExp(`${prop}:\\s*([0-9]+)px`).exec(body)?.[1];
        expect(size(rule(".mt-ask-check-gap"), "width")).toBe(size(rule(".mt-ask-check"), "width"));
        expect(rule(".mt-ask-words.df-input")).toMatch(/padding-inline:\s*0;/);
    });

    it("shows hidden characters as marks, in the question, the choices and the header", () => {
        const { model, ask } = makeModel();
        const hidden = "\u202E";
        ask(
            question({
                questions: [
                    {
                        question: `Delete txt${hidden}fdp.exe?`,
                        header: `He${hidden}ad`,
                        options: [{ label: `Yes${hidden}` }, { label: "No", description: `Not${hidden} now` }],
                    },
                ],
            })
        );
        const html = draw(model);
        expect(html).not.toContain(hidden);
        expect(html).toContain("Delete txt&lt;U+202E&gt;fdp.exe?");
        expect(html).toContain("He&lt;U+202E&gt;ad");
        expect(html).toContain("Yes&lt;U+202E&gt;");
        expect(html).toContain("Not&lt;U+202E&gt; now");
    });

    it("shows agent text as text: markup in it is never drawn", () => {
        const { model, ask } = makeModel();
        ask(
            question({
                questions: [
                    { question: "<img src=x onerror=alert(1)>?", options: [{ label: "<b>a</b>" }, { label: "b" }] },
                ],
            })
        );
        const html = draw(model);
        expect(html).not.toContain("<img");
        expect(html).not.toContain("<b>a</b>");
        expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;?");
    });

    it("is never answered when it is cut: it points to the terminal instead", () => {
        const { model, ask } = makeModel();
        ask(question({ questions: [{ question: "q".repeat(481), options: [{ label: "a" }, { label: "b" }] }] }));
        const html = draw(model);
        expect(html).not.toContain('data-testid="composer-question"');
        expect(html).toContain('data-why="cut"');
        expect(html).toContain("too long to show in full here");
        expect(html).toContain('data-testid="composer-shown-goto"');
    });

    it("says that it went back to the terminal once its time to answer here has passed", () => {
        const { model, ask } = makeModel();
        ask(question({ deadline: Date.now() - 1000 }));
        const html = draw(model);
        expect(html).toContain('data-why="expired"');
        expect(html).not.toContain('data-testid="composer-question"');
        expect(html).toContain("the time to answer here has passed");
    });

    it("says how long is left only in its last seconds", () => {
        const { model, ask } = makeModel();
        ask(question({ deadline: Date.now() + 15_000 }));
        expect(draw(model)).toContain('data-testid="composer-question-left"');
        ask(question({ deadline: Date.now() + 3_600_000 }));
        expect(draw(model)).not.toContain('data-testid="composer-question-left"');
    });

    it("reads in French", async () => {
        I18nModel.getInstance().setLanguageSetting("fr");
        await I18nModel.getInstance().whenReady();
        const { model, ask } = makeModel();
        ask(question());
        const html = draw(model);
        expect(html).toContain("Question 1 sur 2");
        expect(html).toContain("Ne pas répondre");
        expect(html).toContain("Répondre dans le terminal");
        expect(html).toContain('placeholder="Une autre réponse"');
        expect(html).toContain('aria-label="Question de Jules"');
    });

    it("draws no native title, and no word that names the machine", () => {
        const { model, ask } = makeModel();
        ask(question());
        const html = draw(model);
        expect(html).not.toMatch(/ title=/);
        expect(html).not.toMatch(/\b(Mac|macOS|Finder|Windows|Linux)\b/);
    });
});

describe("a permission request of the agent", () => {
    it("takes the place of the field, with the exact command, the three answers and the time left", () => {
        const { model, ask } = makeModel();
        model.edit("a draft");
        ask(permission({ deadline: Date.now() + 5 * 60_000 }));
        const html = draw(model);
        expect(html).toContain('data-testid="composer-permission"');
        expect(html).not.toContain('data-testid="composer-field"');
        expect(html).toContain("Jules wants to run a command");
        expect(html).toContain("npm test -- cart");
        expect(html).toContain("Tool: Bash · folder: demo-shop");
        expect(html).toContain('data-testid="companion-permit-allow"');
        expect(html).toContain('data-testid="companion-permit-deny"');
        expect(html).toContain('data-testid="companion-permit-terminal"');
        expect(html).toContain('data-testid="companion-permit-countdown"');
        expect(html).not.toContain("a draft");
        expect(globalStore.get(model.slotAtom)).toBe("permission");
    });

    it("counts down to the limit the request itself carries, which is the agent's own hook budget and no constant of the card", () => {
        vi.useFakeTimers({ toFake: ["Date"] });
        try {
            vi.setSystemTime(new Date("2026-12-25T10:00:00Z"));
            const { model, ask } = makeModel({ agent: "codex", name: "Codex", run: "codex|1|1", readonly: true });
            const budgets: [number, string][] = [
                [12_000, "0:12"],
                [127_000, "2:07"],
                [45_000, "0:45"],
            ];
            for (const [budget, shown] of budgets) {
                ask(permission({ deadline: Date.now() + budget }));
                const html = draw(model);
                expect(html, `a budget of ${budget} ms`).toContain(`Goes back to the terminal in ${shown}`);
            }
            ask(permission({ deadline: undefined }));
            expect(draw(model)).not.toContain('data-testid="companion-permit-countdown"');
        } finally {
            vi.useRealTimers();
        }
    });

    it("shows the command with its hidden characters as marks, so that the developer reads what runs", () => {
        const { model, ask } = makeModel();
        ask(permission({ toolinput: { command: "cat note\u202Efdp.txt" }, cwd: "/work/de\u200Bmo" }));
        const html = draw(model);
        expect(html).not.toContain("\u202E");
        expect(html).not.toContain("\u200B");
        expect(html).toContain("cat note&lt;U+202E&gt;fdp.txt");
        expect(html).toContain("de&lt;U+200B&gt;mo");
    });

    it("offers no Allow when the request is shown cut, and says so", () => {
        const { model, ask } = makeModel();
        ask(permission({ clipped: true }));
        const html = draw(model);
        expect(html).not.toContain('data-testid="companion-permit-allow"');
        expect(html).toContain('data-testid="companion-permit-deny"');
        expect(html).toContain('data-testid="companion-permit-clipped"');
    });

    it("is read-only, with the way to the terminal, when the gate keeps it for the terminal while the agent waits", () => {
        const { model, ask } = makeModel({ waiting: true });
        ask(permission({ state: "terminal", deadline: undefined, reason: "forcepush" }));
        const html = draw(model);
        expect(html).toContain('data-testid="composer-permission"');
        expect(html).toContain('data-testid="companion-permit-denylist"');
        expect(html).toContain('data-testid="companion-permission-terminal"');
        expect(html).not.toContain('data-testid="companion-permit-allow"');
        expect(html).not.toContain('data-testid="companion-permit-deny"');
        expect(globalStore.get(model.slotAtom)).toBe("permission");
    });

    it("takes the field's place for a request that came while no window showed the terminal, and once its time is over (#3203)", () => {
        const { model, ask } = makeModel({ waiting: true });
        ask(permission({ at: Date.now() - 8 * 3_600_000, deadline: Date.now() + 4 * 3_600_000 }));
        const held = draw(model);
        expect(globalStore.get(model.slotAtom)).toBe("permission");
        expect(held).toContain('data-testid="companion-permit-allow"');
        expect(held).toContain('data-testid="companion-permit-deny"');
        expect(held).not.toContain("companion-permit-countdown");
        expect(held).not.toContain('data-testid="composer-field"');
        ask(
            permission({
                state: "terminal",
                expired: true,
                deadline: undefined,
                reason: "MoltenTerm kept this request for as long as the agent lets it",
            })
        );
        const over = draw(model);
        expect(over).toContain("Only the terminal can answer it now.");
        expect(over).not.toContain('data-testid="companion-permit-allow"');
        expect(over).not.toContain('data-testid="composer-field"');
    });

    it("does not hold the field for a request the gate keeps while the agent does not wait", () => {
        const { model, ask } = makeModel({ waiting: false });
        ask(permission({ state: "terminal", deadline: undefined }));
        expect(globalStore.get(model.slotAtom)).toBe("");
        expect(draw(model)).toContain('data-testid="composer-field"');
    });

    it("says that it went back to the terminal once its time to answer here has passed, and offers no Allow", () => {
        const { model, ask } = makeModel();
        ask(permission({ deadline: Date.now() - 1000 }));
        const html = draw(model);
        expect(html).toContain('data-why="expired"');
        expect(html).not.toContain('data-testid="companion-permit-allow"');
    });

    it("is an agent's question that the gate keeps for the terminal, with the reason and the way there", () => {
        const { model, ask } = makeModel({ waiting: true });
        ask({
            ...permission({ tool: "AskUserQuestion", toolinput: undefined }),
            state: "terminal",
            deadline: undefined,
            reason: "a question MoltenTerm cannot show in full",
        });
        const html = draw(model);
        expect(html).toContain('data-testid="companion-permit-denylist"');
        expect(html).not.toContain('data-testid="composer-question"');
    });

    it("is read-only for a question sent back to the terminal too: no answer, no Allow, only the way there", () => {
        const { model, ask } = makeModel({ waiting: true });
        ask({ ...question(), state: "terminal", deadline: undefined, questions: undefined, reason: "" });
        const html = draw(model);
        expect(html).toContain('data-testid="composer-permission"');
        expect(html).not.toContain('data-testid="composer-question"');
        expect(html).not.toContain('data-testid="companion-permit-allow"');
        expect(html).not.toContain('data-testid="companion-permit-deny"');
        expect(html).toContain('data-testid="companion-permission-terminal"');
    });

    it("binds no key, takes no focus by itself and has no tab stop of its own: it can be given the keyboard, by the view", () => {
        const source = readFileSync(new URL("./composer-permission.tsx", import.meta.url), "utf8");
        expect(source).not.toMatch(/onKey|keydown|keyup|key ===|\.key\b|\.focus\(|autoFocus/i);
        expect(source.match(/tabIndex=\{[^}]*\}/g)).toEqual(["tabIndex={-1}"]);
    });

    it("reads in French", async () => {
        I18nModel.getInstance().setLanguageSetting("fr");
        await I18nModel.getInstance().whenReady();
        const { model, ask } = makeModel();
        ask(permission());
        const html = draw(model);
        expect(html).toContain("Autoriser");
        expect(html).toContain("Refuser");
        expect(html).toContain("Répondre dans le terminal");
        expect(html).toContain('aria-label="Demande d&#x27;autorisation de Jules"');
    });
});

describe("what is answered by what is on screen", () => {
    it("never takes the keyboard by itself: no autofocus, and a focus only in a handler of the card", () => {
        const source = readFileSync(new URL("./composer-question.tsx", import.meta.url), "utf8");
        expect(source).not.toMatch(/autoFocus/);
        const { model, ask } = makeModel();
        ask(question());
        expect(draw(model)).not.toMatch(/autofocus/i);
    });

    it("asks the card's key rule whether a key is typed in the row of the developer's own words", () => {
        const source = readFileSync(new URL("./composer-question.tsx", import.meta.url), "utf8");
        expect(source).toContain('const inWords = (e.target as HTMLElement).tagName === "INPUT";');
        expect(source).toMatch(/cardKeyIntent\(\{[^}]*\binWords,/);
        expect(source).toMatch(/inWords \? fresh\.acceptKey\([^)]*\) : fresh\.acceptShortcut\(/);
    });

    it("gives the key rule the physical key and Shift, and tells the keyboard's clock the key", () => {
        const source = readFileSync(new URL("./composer-question.tsx", import.meta.url), "utf8");
        expect(source).toMatch(/cardKeyIntent\(\{[^}]*\bcode: e\.code,[^}]*\bshiftKey: e\.shiftKey,/);
        const fresh = readFileSync(new URL("./composer-fresh.ts", import.meta.url), "utf8");
        expect(fresh).toContain("clock.keyDown(e.timeStamp, e.key)");
    });
});
