// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What the agents of an "@" look like and say (FR-CONT-020, FR-CONV-003, #842): their rows in the list, their marks in the text,
// what a screen reader hears, and the words of a message that could not name them. Drawn in a plain Node environment, on
// invented agents (composer-agents-fixture.ts).

import { globalStore } from "@/app/store/jotaiStore";
import { atom, Provider } from "jotai";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import { I18nModel, t } from "../../i18n/i18n";
import { emptyConversation } from "../conversation-model";
import { AgentMark, AgentPreview, pickedAgentWords } from "./agent-mark";
import type { Mention, MentionAgents, MentionFate } from "./composer-agents";
import { crew, Everyone, Ines, Jules, Manon, Marius, person, Zoe } from "./composer-agents-fixture";
import { NoAttach, type PickerState } from "./composer-attach";
import { FieldText } from "./composer-field";
import { PickerRows } from "./composer-lists";
import { agentMarkOf, markOf } from "./composer-marks";
import { ComposerModel, NoGate } from "./composer-model";
import type { MentionFile } from "./composer-types";
import { ComposerView } from "./composer-view";

const draw = (element: ReactElement) => renderToStaticMarkup(<Provider store={globalStore}>{element}</Provider>);
const words = (html: string) => html.replace(/<[^>]*>/g, "").replace(/&#x27;/g, "'");

afterEach(async () => {
    I18nModel.getInstance().setLanguageSetting("en");
    await I18nModel.getInstance().whenReady();
});

async function inFrench() {
    I18nModel.getInstance().setLanguageSetting("fr");
    await I18nModel.getInstance().whenReady();
}

function list(agents: MentionAgents, query = "", patch: Partial<PickerState> = {}) {
    const picker: PickerState = {
        kind: "files",
        token: { kind: "files", from: 0, to: query.length + 1, query },
        status: "ready",
        agents,
        files: [],
        commands: [],
        truncated: false,
        index: 0,
        ...patch,
    };
    return draw(<PickerRows picker={picker} listId="list1" onChoose={() => {}} onPoint={() => {}} />);
}

const rowsOf = (html: string) => html.split('role="option"').slice(1);
const Src: MentionFile = { path: "src/", isdir: true };

describe("the agents in the list", () => {
    it("stand under their workspace, the writer's own first and said to be theirs, then the files", () => {
        const html = list(Everyone, "", { files: [Src] });
        expect(html.match(/role="group" aria-label="([^"]*)"/g)).toEqual([
            'role="group" aria-label="Agents of Docs, your workspace"',
            'role="group" aria-label="Agents of Demo shop"',
            'role="group" aria-label="Project files"',
        ]);
        expect(rowsOf(html)).toHaveLength(5);
        const heads = html.match(/mt-composer-list-place" style="--mt-agent-place:[^"]*"/g);
        expect(heads).toHaveLength(2);
        expect(heads[0]).not.toBe(heads[1]);
        expect(words(html)).not.toContain("Jules");
    });

    it("say the tool, what the agent does and its state in words", () => {
        const rows = rowsOf(list(Everyone)).map(words);
        expect(rows[0]).toContain("Bellows, wants to run the tests");
        expect(rows[0]).toContain(t("agent.state.waiting"));
        expect(rows[2]).toContain("Anvil, fixing the cart");
    });

    it("show the logo of the tool, and the generic one for a tool that has none", () => {
        expect(list(crew({ ...Zoe, agent: "claude" }))).toContain('data-mark="claude"');
        expect(list(crew(Zoe))).not.toContain("data-mark=");
        expect(list(crew(Zoe))).toMatch(/class="mt-composer-option-logo"[^>]*><svg/);
    });

    it("say that a state is not known, and draw it as no state at all", () => {
        const [known, unknown] = [Zoe, Manon].map((agent) => rowsOf(list(crew(agent)))[0]);
        expect(unknown).toContain("state not known");
        expect(unknown).toContain('data-state=""');
        expect(known).toContain('data-state="working"');
        expect(known).not.toContain("state not known");
        // Its row says its tool alone: nothing is made up of what it does.
        expect(words(unknown)).toContain("Anvil");
        expect(words(unknown)).not.toContain("Anvil,");
    });

    it("tell the typed letters apart, accents included, and the project when it is what was typed", () => {
        expect(list(Everyone, "zoe")).toContain('<span class="mt-composer-option-match">Zoé</span>');
        const byProject = rowsOf(list(Everyone, "shop"))[0];
        expect(byProject).toContain('demo-<span class="mt-composer-option-match">shop</span>');
        expect(words(rowsOf(list(Everyone, "zo"))[0])).not.toContain("demo-shop");
    });

    it("have the highlight and the ids the keyboard and a screen reader follow", () => {
        const html = list(Everyone, "", { index: 2 });
        expect(html).toMatch(/id="list1-2"[^>]*aria-selected="true"/);
        expect(html.match(/aria-selected="true"/g)).toHaveLength(1);
        expect(html).not.toContain('aria-disabled="true"');
    });

    it("keep those of a workspace the window cannot name together, under words that say so", () => {
        const lost = person("Lou", { workspaceid: "", workspace: "", colour: "", own: false });
        const html = list(crew(Marius, lost));
        expect(html).toContain('aria-label="Agents of Other workspaces"');
        expect(html).toContain('<span class="mt-composer-list-place"></span>');
    });

    it("wait with the domino while who runs is not known, and never say there is nobody then", () => {
        const html = list({ known: false, agents: [] });
        expect(html).toContain("df-domino-loader");
        expect(html).not.toContain("composer-list-empty");
        expect(list(Everyone, "", { status: "loading" })).toContain("df-domino-loader");
        expect(rowsOf(list(Everyone, "", { status: "loading" }))).toHaveLength(4);
    });

    it("say when nothing has the name that was typed, and when there is nobody to name", async () => {
        expect(words(list(Everyone, "xyz"))).toBe("No agent or file for “xyz”");
        expect(words(list(crew(Jules)))).toBe("There is no other agent and no file to name.");
        await inFrench();
        expect(words(list(Everyone, "xyz"))).toMatch(/^Aucun agent ni fichier pour «\sxyz\s»$/);
    });
});

const Mark = agentMarkOf(40, 0);
const mention = (agent = Zoe, fate: MentionFate = "here"): Mention => ({ mark: Mark, agent, fate });

function field(text: string, over: { mentions?: Mention[]; picked?: { mark: string; from: number } } = {}) {
    const picked = over.picked == null ? null : { ...over.picked, to: 0, back: 0 };
    return draw(
        <FieldText
            fieldRef={null}
            text={text}
            images={[]}
            mentions={over.mentions ?? [mention()]}
            picked={picked}
            onOpenImage={() => {}}
            onPlaceCaret={() => {}}
            onChange={() => {}}
        />
    );
}

describe("the mark of an agent in the text", () => {
    it("is the logo and the name over the colour of the workspace, on the blank of the field's own character", () => {
        const html = field(`Ask ${Mark} now`, { mentions: [mention({ ...Zoe, agent: "claude" })] });
        expect(html).toContain('data-mark="claude"');
        expect(html).toContain(`<div class="mt-composer-marks" aria-hidden="true"`);
        expect(html).toMatch(new RegExp(`Ask <span><span class="mt-composer-slot">${Mark}<span class="mt-agent-mark"`));
        expect(html).toMatch(/data-testid="agent-mark"/);
        expect(html).toContain("--mt-agent-place:");
        expect(words(html)).toContain("@Zoé");
        // It opens nothing: it is no button, and Tab does not stop on it.
        expect(html).not.toContain("<button");
    });

    it("may stand twice, and only the one the arrows are on is picked", () => {
        const text = `${Mark} or ${Mark}`;
        const html = field(text, { picked: { mark: Mark, from: text.lastIndexOf(Mark) } });
        const [first, second] = html.split('class="mt-agent-mark"').slice(1);
        expect(first).not.toContain("data-picked");
        expect(second).toContain("data-picked");
    });

    it("is said when the arrows stop on it: who it is, its tool, its state, its workspace, and how it goes", () => {
        const html = field(Mark, { picked: { mark: Mark, from: 0 } });
        const said = /role="status" data-testid="composer-picked">([^<]*)</.exec(html)[1];
        expect(said).toBe(
            `@Zoé. Anvil, ${t("agent.state.working")}, in Demo shop. Delete takes it out of the message.`
        );
        expect(field(Mark)).toContain('data-testid="composer-picked"></span>');
    });

    it("says it when the agent left, or when its name is another's too", async () => {
        const said = (fate: MentionFate) => pickedAgentWords(t, mention(Zoe, fate));
        expect(said("gone")).toContain("No longer running");
        expect(said("taken")).toContain("another agent is called Zoé now");
        expect(said("shared")).toContain("Another agent is called Zoé too");
        expect(field(Mark, { mentions: [mention(Zoe, "gone")] })).toContain('data-fate="gone"');
        expect(field(Mark)).not.toContain("data-fate");
        await inFrench();
        expect(said("gone")).toContain("Ne tourne plus");
    });

    it("draws nothing for a mark nobody stands behind", () => {
        expect(field(`a${Mark}`, { mentions: [] })).not.toContain("mt-composer-slot");
    });
});

describe("what a mark shows of its agent", () => {
    const preview = (agent = Zoe, fate: MentionFate = "here") =>
        words(draw(<AgentPreview mention={mention(agent, fate)} />));

    it("is its name, what it does, its tool, its state and its workspace", () => {
        expect(preview()).toContain(`ZoéFixing the cartAnvil, ${t("agent.state.working")}, in Demo shop`);
        expect(preview(Manon)).toContain("ManonAnvil, state not known, in Demo shop");
        expect(preview({ ...Ines, workspace: "" })).toContain(`Anvil, ${t("agent.state.done")}`);
        expect(preview({ ...Ines, workspace: "" })).not.toContain(", in ");
    });

    it("says nothing of what an agent that left was doing", () => {
        expect(preview(Zoe, "gone")).toContain("ZoéNo longer running");
        expect(preview(Zoe, "gone")).not.toContain("Fixing the cart");
    });
});

let sequence = 0;
function composer(agents: MentionAgents) {
    sequence += 1;
    return new ComposerModel(`agents-view-${sequence}`, {
        facts: atom({ agent: "claude", name: "Jules", working: false, waiting: false, run: "claude|1|1" }),
        send: () => new Promise(() => {}),
        interrupt: () => new Promise(() => {}),
        now: () => 1000,
        after: () => () => {},
        gotoTerminal: () => {},
        ...NoGate,
        attach: { ...NoAttach, agents: atom(agents) },
    });
}

const view = (model: ComposerModel) => draw(<ComposerView model={model} state={emptyConversation("ready")} />);

// A draft that names Zoé and holds the words after her.
function naming(agents: MentionAgents, after: string) {
    const model = composer(agents);
    model.edit("@zo");
    model.attach.followCaretFromGesture("@zo", 3);
    model.attach.chooseFromPicker();
    model.edit(`${model.text()}${after}`);
    return model;
}

describe("the field that names an agent", () => {
    it("says its lists in its placeholder, and follows the agents' list while the files are read", () => {
        const model = composer(Everyone);
        expect(view(model)).toContain('placeholder="Write to Jules. @ for an agent or a file, / for a command"');
        model.edit("@");
        model.attach.followCaretFromGesture("@", 1);
        expect(globalStore.get(model.attach.pickerAtom).status).toBe("loading");
        expect(view(model)).toMatch(/aria-activedescendant="[^"]+-0"/);
    });

    it("draws the agent in the message on its way too, under the name it left with", () => {
        const model = naming(Everyone, "now");
        model.sendFromField();
        const html = view(model);
        const bubble = html.slice(html.indexOf('class="mt-composer-sent-text"'), html.indexOf("mt-composer-sent-note"));
        expect(bubble).toContain('data-testid="agent-mark"');
        expect(words(bubble)).toContain("@Zoé");
    });

    it("says that the agent was given other words, and offers to send the message again", async () => {
        const model = composer(Everyone);
        globalStore.set(model.noticeAtom, {
            id: 1,
            reason: "differs",
            message: "",
            localKey: "conversation.composer.sentDiffers",
            localVars: { name: "Jules" },
            offer: "again",
            typed: false,
            pasted: false,
        });
        expect(words(view(model))).toContain("Jules did not receive your last message as you wrote it");
        expect(view(model)).toContain('data-testid="composer-again"');
        await inFrench();
        expect(words(view(model))).toContain("Jules n'a pas reçu votre dernier message tel que vous l'avez écrit");
        expect(view(model)).toContain("Renvoyer");
    });

    it("says why nothing was sent and offers to send it all the same, and no other refusal does", async () => {
        const other = person("Zoé", { blockid: "block-other", listed: false });
        const model = naming(crew(Zoe, other), "now");
        model.sendFromField();
        const html = view(model);
        expect(html).toContain('data-reason="agentshared"');
        expect(words(html)).toContain(
            "Several agents are called Zoé, and this message does not say which one. Nothing was sent."
        );
        expect(html).toContain('data-testid="composer-anyway"');
        await inFrench();
        expect(words(view(model))).toContain("Plusieurs agents s'appellent Zoé");
        expect(view(model)).toContain("Envoyer quand même");
        globalStore.set(model.noticeAtom, { ...globalStore.get(model.noticeAtom), offer: "goto" });
        expect(view(model)).not.toContain("composer-anyway");
    });

    it("draws an agent with no image, and an image with no agent, each as itself", () => {
        const model = naming(Everyone, "now");
        model.attach.restoreImages([
            { mark: markOf(0), id: "img1", mime: "image/png", bytes: 1, url: "blob:invented" },
        ]);
        model.edit(`${model.text()} ${markOf(0)}`);
        const html = view(model);
        expect(html.match(/data-testid="agent-mark"/g)).toHaveLength(1);
        expect(html.match(/data-testid="image-mark"/g)).toHaveLength(1);
        // The agent is no image: the first image is number 1.
        expect(html).toContain('aria-label="Image 1"');
    });
});

describe("an agent's mark by itself", () => {
    it("is drawn with no colour of its own for a workspace that has none", () => {
        expect(draw(<AgentMark mention={mention(Zoe)} />)).toContain("--mt-agent-place");
        expect(draw(<AgentMark mention={mention({ ...Zoe, colour: "" })} />)).not.toContain("--mt-agent-place");
    });
});
