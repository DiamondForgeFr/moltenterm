// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Naming a running agent in a message (FR-CONT-020, FR-CONV-003, #842), on the real view and the real model with a text field
// that behaves as a browser's (composer-field-fixture.ts): the list an "@" opens, the mark the chosen agent becomes, what the
// keyboard and the clipboard do with it, and what leaves with the message when the agent changed its name, left, or shares its
// name. Invented agents (composer-agents-fixture.ts); every wait is on what is expected, never on time.

import { globalStore } from "@/app/store/jotaiStore";
import { atom, PrimitiveAtom } from "jotai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fillDraft } from "../conversation-draft";
import type { MentionAgent, MentionAgents } from "./composer-agents";
import { crew, Everyone, Ines, Jules, Manon, Marius, person, Zoe } from "./composer-agents-fixture";
import { entryKey, NoAttach, visibleOf } from "./composer-attach";
import { FieldText } from "./composer-field";
import { openField } from "./composer-field-fixture";
import { agentMarksOf, isAgentMark, MarkLength } from "./composer-marks";
import { type ComposerDeps, type ComposerFacts, ComposerModel, NoGate } from "./composer-model";
import type { ConversationSendRequest, ConversationSendResult, FilesResult } from "./composer-types";

vi.mock("react", async (original) => (await import("../../component-fixture")).withHooks(await original<object>()));
vi.mock("jotai", async (original) => (await import("../../component-fixture")).withAtoms(await original<object>()));

const Idle: ComposerFacts = { agent: "claude", name: "Jules", working: false, waiting: false, run: "claude|1|1" };
const Files: FilesResult = { result: "ok", files: [{ path: "src/", isdir: true }, { path: "src/manifest.ts" }] };

let sequence = 0;
let open: { close: () => void }[] = [];

function writing(agents: MentionAgents = Everyone, files: () => Promise<FilesResult> = async () => Files) {
    sequence += 1;
    const agentsAtom = atom(agents) as PrimitiveAtom<MentionAgents>;
    const sent: ConversationSendRequest[] = [];
    const answers: ((result: ConversationSendResult) => void)[] = [];
    const deps: ComposerDeps = {
        facts: atom(Idle) as PrimitiveAtom<ComposerFacts>,
        send: (req) => {
            sent.push(req);
            return new Promise((resolve) => answers.push(resolve));
        },
        interrupt: () => new Promise(() => {}),
        now: () => 1000,
        after: () => () => {},
        gotoTerminal: () => {},
        ...NoGate,
        attach: { ...NoAttach, agents: agentsAtom, measure: (label) => label.length * 9, listFiles: files },
    };
    const model = new ComposerModel(`mention-block-${sequence}`, deps);
    const field = openField(model);
    open.push(field);
    const picker = () => globalStore.get(model.attach.pickerAtom);
    const rows = () =>
        visibleOf(picker()).map((entry) => ("path" in entry ? entry.path : (entry as MentionAgent).name));
    return {
        ...field,
        model,
        sent,
        answers,
        picker,
        rows,
        highlighted: () => rows()[picker().index],
        ready: () => vi.waitFor(() => expect(picker()?.status).toBe("ready")),
        now: (...present: MentionAgent[]) => globalStore.set(agentsAtom, crew(...present)),
        know: (next: MentionAgents) => globalStore.set(agentsAtom, next),
        texts: () => sent.map((req) => req.text),
        notice: () => globalStore.get(model.noticeAtom),
        pending: () => globalStore.get(model.pendingAtom),
        picked: () => field.view.one((element) => element.type === FieldText).props.picked,
        anyway: () => {
            field.view.one((element) => element.props.onSendAnyway != null).props.onSendAnyway();
        },
    };
}

// "Ask Zoé", with the agent chosen in the list and the caret after the space that follows its mark.
function asking(agents?: MentionAgents) {
    const w = writing(agents);
    w.type("Ask @zo");
    w.press("Enter");
    const [mark] = agentMarksOf(w.model.text());
    expect(w.model.text()).toBe(`Ask ${mark} `);
    return { ...w, mark };
}

beforeEach(() => {
    vi.stubGlobal("document", {
        visibilityState: "visible",
        documentElement: null,
        hasFocus: () => true,
        addEventListener: () => {},
        removeEventListener: () => {},
    });
});

afterEach(() => {
    open.forEach((field) => field.close());
    open = [];
    vi.unstubAllGlobals();
});

describe("the list an @ opens", () => {
    it("has the agents at once, workspace by workspace, and the project's files after them once they are read", async () => {
        let answer: (result: FilesResult) => void = null;
        const w = writing(Everyone, () => new Promise((resolve) => (answer = resolve)));
        w.type("@");
        expect(w.picker().status).toBe("loading");
        expect(w.rows()).toEqual(["Marius", "Inès", "Zoé", "Manon"]);
        answer(Files);
        await w.ready();
        expect(w.rows()).toEqual(["Marius", "Inès", "Zoé", "Manon", "src/", "src/manifest.ts"]);
        expect(w.rows()).not.toContain("Jules");
    });

    it("keeps to what is typed, on the agent whose name starts with it", async () => {
        const w = writing();
        w.type("@man");
        await w.ready();
        expect(w.rows()).toEqual(["Manon", "src/manifest.ts"]);
        w.press("Backspace");
        expect(w.rows()).toEqual(["Marius", "Manon", "src/manifest.ts"]);
        expect(w.highlighted()).toBe("Marius");
    });

    it("finds by its project the agents that say no such name", () => {
        const w = writing();
        w.type("@shop");
        expect(w.rows()).toEqual(["Zoé", "Manon"]);
    });

    it("puts the files first for what is written as a place in the project", async () => {
        const w = writing(crew(person("Lou", { project: "site.v2" }), Jules));
        w.type("@.");
        await w.ready();
        expect(w.rows()).toEqual(["src/manifest.ts", "Lou"]);
        expect(w.highlighted()).toBe("src/manifest.ts");
    });

    it("shows who starts, stops and changes state while it is open, and keeps the highlight on who the writer went to", async () => {
        const w = writing();
        w.type("@");
        await w.ready();
        w.press("ArrowDown");
        w.press("ArrowDown");
        expect(w.highlighted()).toBe("Zoé");
        w.now(Marius, person("Tom"), Ines, Jules, { ...Zoe, state: "waiting", doing: "wants to push" }, Manon);
        expect(w.rows().slice(0, 5)).toEqual(["Marius", "Tom", "Inès", "Zoé", "Manon"]);
        expect(w.highlighted()).toBe("Zoé");
        expect(visibleOf(w.picker())[w.picker().index]).toMatchObject({ state: "waiting", doing: "wants to push" });
        // Who left cannot be highlighted: the list is back on its first row, not on whoever took the place.
        w.now(Marius, Ines, Jules, Manon);
        expect(w.highlighted()).toBe("Marius");
    });

    it("follows nobody once it is closed", () => {
        const w = writing();
        w.type("@");
        w.press("Escape");
        w.now(Marius);
        expect(w.picker()).toBeNull();
    });

    it("still offers the agents when the files cannot be read", async () => {
        const w = writing(Everyone, async () => ({ result: "refused", reason: "outside", message: "Not there." }));
        w.type("@zo");
        await vi.waitFor(() => expect(w.picker().status).toBe("refused"));
        expect(w.rows()).toEqual(["Zoé"]);
        w.press("Tab");
        expect(agentMarksOf(w.model.text())).toHaveLength(1);
    });

    it("tells apart an agent and a file of the same name", () => {
        expect(entryKey(Zoe)).not.toBe(entryKey({ path: Zoe.blockid }));
    });
});

describe("the mark of the agent the writer chose", () => {
    it("takes the place of the word, with a space to go on with, and leaves as the agent's name", () => {
        const w = asking();
        expect(isAgentMark(w.mark)).toBe(true);
        expect(w.picker()).toBeNull();
        w.type("about the cart");
        w.press("Enter");
        expect(w.texts()).toEqual(["Ask @Zoé about the cart"]);
        expect(w.model.text()).toBe("");
        // The message on its way still shows who it names.
        expect(w.pending()[0]).toMatchObject({ text: `Ask ${w.mark} about the cart`, mentions: [{ agent: Zoe }] });
    });

    it("is chosen with a click too, and in the middle of a text", () => {
        const w = writing();
        w.type("Ask  about it");
        w.caretAt(4);
        w.type("@");
        w.choose(w.rows().indexOf("Marius"));
        w.caretAt(w.model.text().length);
        w.press("Enter");
        expect(w.texts()).toEqual(["Ask @Marius about it"]);
    });

    it("goes as one character", () => {
        const w = asking();
        w.press("Backspace");
        expect(w.model.text()).toBe(`Ask ${w.mark}`);
        w.press("Backspace");
        expect(w.model.text()).toBe("Ask ");
        expect(w.model.attach.mentions()).toEqual([]);
        w.press("Enter");
        expect(w.texts()).toEqual(["Ask"]);
    });

    it("comes back with an undo, for the same agent, and is not left selected for the next letter to take", () => {
        const w = asking();
        const text = w.model.text();
        w.caretAt(4, 4 + MarkLength);
        w.press("Backspace");
        w.undo(text, 4, 4 + MarkLength);
        w.type("! ");
        expect(w.model.text()).toBe(`Ask ${w.mark}!  `);
        expect(w.model.attach.mentions()).toMatchObject([{ fate: "here", agent: { name: "Zoé" } }]);
    });

    it("is where the arrows stop, from either side", () => {
        const w = asking();
        w.press("ArrowLeft");
        expect(w.picked()).toBeNull();
        w.press("ArrowLeft");
        expect(w.selected()).toBe(w.mark);
        expect(w.picked()).toMatchObject({ mark: w.mark, from: 4 });
        w.press("ArrowLeft");
        expect(w.picked()).toBeNull();
        expect(w.selected()).toBe("");
        expect(w.el.selectionStart).toBe(4);
        w.press("ArrowRight");
        expect(w.selected()).toBe(w.mark);
        w.press("Delete");
        expect(w.model.text()).toBe("Ask  ");
    });

    it("stays when a letter or composed words come while the arrows are on it, and Enter sends the message", () => {
        for (const write of ["type", "compose", "insert"] as const) {
            const w = asking();
            w.press("ArrowLeft");
            w.press("ArrowLeft");
            w[write]("x");
            expect(agentMarksOf(w.model.text()), write).toEqual([w.mark]);
        }
        const w = asking();
        w.press("ArrowLeft");
        w.press("ArrowLeft");
        w.press("Enter");
        expect(w.texts()).toEqual(["Ask @Zoé "]);
    });

    it("is not chosen by the Enter that ends a composition", () => {
        const w = writing();
        w.type("@zo");
        w.press("Enter", { composing: true });
        expect(agentMarksOf(w.model.text())).toEqual([]);
        expect(w.sent).toEqual([]);
    });

    it("is copied as the name elsewhere, and as the agent in this field", () => {
        const w = asking();
        w.caretAt(0, w.model.text().length);
        const copied = w.copy();
        expect(copied["text/plain"]).toBe("Ask @Zoé ");
        w.cut();
        expect(w.model.text()).toBe("");
        w.paste({ copied });
        expect(w.model.text()).toBe(`Ask ${w.mark} `);
        w.paste({ copied });
        w.press("Enter");
        expect(w.texts()).toEqual(["Ask @Zoé Ask @Zoé "]);
    });

    it("takes no part in the count of the images, and is no image to open", () => {
        const w = asking();
        expect(w.model.attach.images()).toEqual([]);
        w.press("ArrowLeft");
        w.press("ArrowLeft");
        expect(globalStore.get(w.model.attach.viewerAtom)).toBe("");
    });

    it("puts the caret after it when it is clicked", () => {
        const w = asking();
        w.view.one((element) => element.type === FieldText).props.onPlaceCaret(4 + MarkLength);
        expect(w.el.selectionStart).toBe(4 + MarkLength);
    });

    it("waits in the draft while the field is not on the screen", () => {
        const w = asking();
        w.close();
        open = [];
        const back = openField(w.model);
        open.push(back);
        expect(w.model.text()).toBe(`Ask ${w.mark} `);
        back.press("Enter");
        expect(w.texts()).toEqual(["Ask @Zoé "]);
    });

    it("comes back with a message wavesrv refused", async () => {
        const w = asking();
        w.type("now");
        w.press("Enter");
        expect(w.model.text()).toBe("");
        w.answers[0]({ result: "refused", reason: "working", message: "Claude Code is working." });
        await vi.waitFor(() => expect(w.model.text()).toBe(`Ask ${w.mark} now`));
        expect(w.model.attach.mentions()).toMatchObject([{ fate: "here", agent: { name: "Zoé" } }]);
    });

    it("goes with the text it was in when another text is given to the field", () => {
        const w = asking();
        fillDraft(w.model.blockId, "Write the release notes");
        expect(w.model.text()).toBe("Write the release notes");
        expect(w.model.attach.mentions()).toEqual([]);
    });
});

describe("a message that ends with an agent", () => {
    it("closes the mention with a space, whatever punctuation follows it, and no other message ends with one", () => {
        for (const [end, text] of [
            ["", "Ask @Zoé "],
            ["\n", "Ask @Zoé "],
            ["now  ", "Ask @Zoé now"],
        ]) {
            const w = asking();
            w.insert(end);
            w.press("Enter");
            expect(w.texts(), JSON.stringify(end)).toEqual([text]);
        }
    });
});

describe("an agent that is no longer what the writer chose", () => {
    it("is called by the name it has when the message leaves", () => {
        const w = asking();
        w.type("now");
        w.now(Marius, Jules, { ...Zoe, name: "Lina" });
        w.press("Enter");
        expect(w.texts()).toEqual(["Ask @Lina now"]);
        expect(w.pending()[0].mentions).toMatchObject([{ agent: { name: "Lina" } }]);
        // What left keeps the name it left with.
        w.now(Marius, Jules, { ...Zoe, name: "Nora" });
        expect(w.pending()[0].mentions).toMatchObject([{ agent: { name: "Lina" } }]);
    });

    it("left: nothing is typed, the text stays, and the writer is told who it was", () => {
        const w = asking();
        w.type("now");
        w.now(Marius, Jules);
        expect(w.model.attach.mentions()).toMatchObject([{ fate: "gone" }]);
        w.press("Enter");
        expect(w.sent).toEqual([]);
        expect(w.model.text()).toBe(`Ask ${w.mark} now`);
        expect(w.notice()).toMatchObject({
            reason: "agentgone",
            localKey: "conversation.composer.agentGone",
            localVars: { name: "Zoé" },
            offer: "anyway",
        });
    });

    it("left, and the message goes all the same when the writer says so", () => {
        const w = asking();
        w.type("now");
        w.now(Marius, Jules);
        // Nothing was asked yet: there is nothing to send anyway.
        w.model.sendFromFieldAnyway();
        expect(w.sent).toEqual([]);
        w.press("Enter");
        w.anyway();
        expect(w.texts()).toEqual(["Ask @Zoé now"]);
    });

    it("has a name another agent took, or has too: no mention leaves without a word of it", () => {
        const w = asking();
        const other = person("Zoé", { blockid: "block-other" });
        w.now(Jules, other);
        w.press("Enter");
        expect(w.notice().reason).toBe("agenttaken");
        w.now(Jules, other, Zoe);
        w.press("Enter");
        expect(w.notice().reason).toBe("agentshared");
        expect(w.sent).toEqual([]);
        w.now(Jules, Zoe);
        w.press("Enter");
        expect(w.texts()).toEqual(["Ask @Zoé "]);
    });

    it("is told for each agent in turn: what the writer said of one is not said of another", () => {
        const w = writing();
        w.type("@zo");
        w.press("Enter");
        w.type("and @mar");
        w.press("Enter");
        w.type("too");
        w.now(Jules);
        w.press("Enter");
        expect(w.notice().localVars).toEqual({ name: "Zoé" });
        w.anyway();
        expect(w.sent).toEqual([]);
        expect(w.notice().localVars).toEqual({ name: "Marius" });
        w.anyway();
        expect(w.texts()).toEqual(["@Zoé and @Marius too"]);
    });

    it("is told again once the text changed, and not again for the text a refusal gave back", async () => {
        const w = asking();
        w.type("now");
        w.now(Jules);
        w.press("Enter");
        w.anyway();
        w.answers[0]({ result: "refused", reason: "working", message: "Claude Code is working." });
        await vi.waitFor(() => expect(w.model.text()).toBe(`Ask ${w.mark} now`));
        w.press("Enter");
        expect(w.sent).toHaveLength(2);
        w.answers[1]({ result: "refused", reason: "working", message: "Claude Code is working." });
        await vi.waitFor(() => expect(w.model.text()).toBe(`Ask ${w.mark} now`));
        w.caretAt(w.model.text().length);
        w.type("!");
        w.press("Enter");
        expect(w.sent).toHaveLength(2);
        expect(w.notice().reason).toBe("agentgone");
    });

    it("is not held against the message while the window does not know who runs", () => {
        const w = asking();
        w.know({ known: false, agents: [] });
        w.press("Enter");
        expect(w.texts()).toEqual(["Ask @Zoé "]);
    });
});
