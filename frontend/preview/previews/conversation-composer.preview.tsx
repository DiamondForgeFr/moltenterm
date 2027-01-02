// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The whole conversation of a terminal with its message field (FR-CONV-003, #3070, joined with the steps of #3069) on invented
// sessions: the real conversation host, with its list, the agent's state line under it and the real field under that, in the
// states of the validated mockup of #3067: at rest, the agent at work with several steps and the stop control, a message
// being sent, sent (its record in the conversation), refused with its reason, not seen in the session, a text with several
// lines, and the line that stands in the field's place when the agent asks for something in its terminal. The agent's
// questions and permission requests (step 5a) take the field's place: one question, two with the way back, several
// choices, the developer's own words, a permission request, one always asked with its second step (#3221), one longer than its
// box, one shown cut, one sent back to the terminal and one that came too late; and, once answered, the question and its answer in the conversation at their place in the turn (one, two, and one
// declined), read from the call's own result. The images, the files and the commands of a message (step 5b, #3159): images as
// marks in the text (one being kept, one enlarged), in a message on its way and in a recorded one, an image the agent's
// terminal did not take, the lists of an @ and of a slash (alone, and inside a message, where it only adds), and the context in
// the foot. The agents an @ names (#842), with the names of the mockup: all of them, those a word finds, none, not known yet, and
// their marks in the text, in a message on its way, and once the agent left or shares its name. There is no backend: the agents,
// the gate's request, the messages on their way and the invented images, files and commands are set by hand, and nothing is
// typed anywhere.
// ?frame=<name>[,<name>] shows these frames alone, ?lang=fr the French, ?theme=light the light theme, ?width=N the width (360 for the
// narrow one) and ?height=N the height.

import { globalStore } from "@/app/store/jotaiStore";
import { stringToBase64 } from "@/util/util";
import { atom, PrimitiveAtom, Provider } from "jotai";
import { useCallback, useEffect, useState } from "react";
import { AgentStateInfo } from "../../moltenterm-shell/agent-state-model";
import { AgentStates } from "../../moltenterm-shell/agent-state-store";
import type { PermitPick, PermitRequest } from "../../moltenterm-shell/companion/companion-permit-model";
import { permitKey } from "../../moltenterm-shell/companion/companion-permit-steps";
import { measureAgentLabel } from "../../moltenterm-shell/conversation/composer/agent-mark";
import type { MentionAgent, MentionAgents } from "../../moltenterm-shell/conversation/composer/composer-agents";
import { crew, person } from "../../moltenterm-shell/conversation/composer/composer-agents-fixture";
import type { AttachDeps, DraftImage, PickerState } from "../../moltenterm-shell/conversation/composer/composer-attach";
import { ImageSlot, markOf } from "../../moltenterm-shell/conversation/composer/composer-marks";
import {
    ComposerDeps,
    ComposerModel,
    ComposerNotice,
    PendingMessage,
} from "../../moltenterm-shell/conversation/composer/composer-model";
import { composerOf, factsOf, setComposerDeps } from "../../moltenterm-shell/conversation/composer/composer-window";
import type { OutboxItem } from "../../moltenterm-shell/conversation/composer/outbox";
import type { SharedView } from "../../moltenterm-shell/conversation/composer/shared-draft";
import { ConversationHostView } from "../../moltenterm-shell/conversation/conversation-host";
import {
    ConvAsked,
    ConversationState,
    ConvItem,
    ConvToolCall,
    ConvTurn,
    EarlierHeld,
    emptyConversation,
    NoEarlier,
} from "../../moltenterm-shell/conversation/conversation-model";
import { I18nModel } from "../../moltenterm-shell/i18n/i18n";

import "../../moltenterm-shell/molten-button.css";
import "../../moltenterm-shell/moltenterm-shell.css";
import "../../moltenterm-shell/suite/button.css";

const query = new URLSearchParams(globalThis.location?.search);
if (query.get("theme") === "light") {
    globalThis.document?.documentElement.classList.add("mt-light", "df-light");
}
const language = query.get("lang");
if (language) {
    I18nModel.getInstance().setLanguageSetting(language);
}
const say = (en: string, fr: string) => (language === "fr" ? fr : en);
const same = (text: string) => say(text, text);

const Width = Number(query.get("width")) || 760;
const Height = Number(query.get("height")) || 560;
const Only = query.get("frame")?.split(",");

// The frames start a minute ago, so the clocks of what is still going on read seconds, as they would at work.
const T0 = Date.now() - 60_000;
const sec = (n: number) => T0 + n * 1000;

let nextKey = 0;
function item(kind: ConvItem["kind"], extra: Partial<ConvItem> = {}): ConvItem {
    nextKey += 1;
    return { key: `o${nextKey * 100}`, rev: nextKey, kind, ...extra };
}
const user = (text: string, at: number) => item("user", { text, at: sec(at) });
const said = (text: string, at: number) => item("text", { text, at: sec(at) });
const tool = (at: number, call: Partial<ConvToolCall> & Pick<ConvToolCall, "name" | "family">) =>
    item("tool", { at: sec(at), tool: { done: true, ...call } });
const plan = (at: number, steps: [string, string][]) =>
    item("plan", { at: sec(at), plan: steps.map(([text, status]) => ({ text, status })) });
const turn = (items: ConvItem[], extra: Partial<ConvTurn> = {}): ConvTurn => ({
    key: items[0].key,
    rev: items[items.length - 1].rev,
    start: sec(0),
    items,
    ...extra,
});
const ready = (turns: ConvTurn[]): ConversationState => ({
    ...emptyConversation("ready"),
    rev: 100,
    session: { title: say("Fix the cart total", "Corriger le total du panier"), format: "claude" },
    turns,
});

const question = () =>
    user(
        say(
            "The cart total is wrong with a promo code. Can you fix it and add a test?",
            "Le total du panier est faux avec un code promo. Tu peux corriger et ajouter un test ?"
        ),
        0
    );
const reply = () =>
    said(
        say(
            "The total now applies the promo code last, so the cart, the payment and the invoice show the same amount. A test covers a promo code with free shipping.",
            "Le total applique maintenant le code promo en dernier : le panier, le paiement et la facture affichent le même montant. Un test couvre un code promo avec livraison offerte."
        ),
        30
    );

const followUp = say(
    "Also check that the invoice shows the same total.\nThen run the whole test suite.\n\nTell me what you find.",
    "Vérifie aussi que la facture affiche le même total.\nPuis lance toute la suite de tests.\n\nDis-moi ce que tu trouves."
);
const shortFollowUp = say("Also check the invoice.", "Vérifie aussi la facture.");

const atRest = ready([
    turn(
        [
            question(),
            said(
                say("I'll start with how the total is computed.", "Je commence par voir comment le total est calculé."),
                2
            ),
            tool(4, { name: "Read", family: "read", target: "src/cart/total.ts" }),
            tool(20, { name: "Edit", family: "edit", target: "src/cart/total.ts", added: 2, removed: 3 }),
            reply(),
        ],
        { ended: true, end: sec(31) }
    ),
]);

const atWork = ready([
    turn([
        question(),
        plan(2, [
            ["Find where the total is computed", "completed"],
            ["Apply the promo code after the shipping", "completed"],
            ["Add a test for a promo code with free shipping", "in_progress"],
            ["Check the invoice and the payment", "pending"],
            ["Update the checkout page", "pending"],
            ["Run the whole suite", "pending"],
            ["Update the changelog", "pending"],
            ["Open the pull request", "pending"],
        ]),
        tool(5, { name: "Read", family: "read", target: "src/cart/total.ts" }),
        tool(9, { name: "Grep", family: "search", target: "applyPromo" }),
        tool(21, { name: "Edit", family: "edit", target: "src/cart/total.ts", added: 2, removed: 3 }),
        tool(34, { name: "Write", family: "edit", target: "src/cart/total.test.ts", added: 12 }),
        tool(40, { name: "Bash", family: "command", target: "npm test -- cart", done: false }),
    ]),
]);

const withSentMessage = ready([
    turn([question(), reply()], { ended: true, end: sec(31) }),
    turn([user(shortFollowUp, 44), said(say("Looking at the invoice now.", "Je regarde la facture."), 46)], {
        start: sec(44),
    }),
]);

const waitsForYou = ready([
    turn([
        question(),
        said(say("The change is in. I'll run the tests.", "La modification est faite. Je lance les tests."), 4),
        tool(6, { name: "Read", family: "read", target: "src/cart/total.ts" }),
        tool(20, { name: "Edit", family: "edit", target: "src/cart/total.ts", added: 2, removed: 3 }),
        tool(32, { name: "Bash", family: "command", target: "npm test -- cart", done: false, approval: true }),
    ]),
]);

const asksYou = (target: string, input?: string) =>
    ready([
        turn([
            question(),
            said(
                say("I need to know one thing before I go on.", "J'ai besoin d'un renseignement avant de continuer."),
                4
            ),
            tool(6, { name: "Read", family: "read", target: "src/cart/total.ts" }),
            tool(20, { name: "Edit", family: "edit", target: "src/cart/total.ts", added: 2, removed: 3 }),
            tool(30, { name: "AskUserQuestion", family: "question", target, input, done: false, approval: true }),
        ]),
    ]);

const askTarget = say("Can a promo code also give free shipping?", "Un code promo peut-il aussi offrir la livraison ?");
const askedQuestion = asksYou(askTarget);

// A question the developer answered, as the transcript records it: the call's own result holds the questions and the answers,
// and they are drawn at their place in the turn, between what the agent did before and what it said after.
const afterAsking = (target: string, asked: ConvAsked[], error = false) =>
    ready([
        turn([
            question(),
            said(
                say("I need to know one thing before I go on.", "J'ai besoin d'un renseignement avant de continuer."),
                4
            ),
            tool(6, { name: "Read", family: "read", target: "src/cart/total.ts" }),
            tool(30, { name: "AskUserQuestion", family: "question", target, asked, error: error || undefined }),
            said(
                error
                    ? say("Understood, I'll go on without it.", "Compris, je continue sans cette réponse.")
                    : say("Thanks, I go on with that.", "Merci, je continue avec cela."),
                34
            ),
            tool(38, { name: "Edit", family: "edit", target: "src/cart/total.ts", added: 2, removed: 3 }),
        ]),
    ]);
const answeredLines = (): ConvAsked[] => [
    { question: askTarget, answer: say("Yes, for some codes", "Oui, pour certains codes"), answered: true },
];
const answeredTwoLines = (): ConvAsked[] => [
    ...answeredLines(),
    {
        question: say("Which cases do I test too?", "Quels cas dois-je aussi tester ?"),
        answer: say("An expired code, Two codes in a row", "Un code expiré, Deux codes à la suite"),
        answered: true,
    },
];
const declinedLines = (): ConvAsked[] => [{ question: askTarget }];
const askedPermission = waitsForYou;

const InAnHour = 3_600_000;

const shipping = (): PermitRequest["questions"][number] => ({
    question: say("Can a promo code also give free shipping?", "Un code promo peut-il aussi offrir la livraison ?"),
    header: say("Shipping", "Livraison"),
    options: [
        {
            label: say("No, never", "Non, jamais"),
            description: say("The discount applies to items only.", "La remise ne porte que sur les articles."),
        },
        {
            label: say("Yes, for some codes", "Oui, pour certains codes"),
            description: say("I add an option to the promo code.", "J'ajoute une option au code promo."),
        },
    ],
});

const cases = (): PermitRequest["questions"][number] => ({
    question: say("Which cases do I test too?", "Quels cas dois-je aussi tester ?"),
    header: say("Tests", "Tests"),
    multiselect: true,
    options: [
        {
            label: say("An expired code", "Un code expiré"),
            description: say("Refused with a message.", "Refusé avec un message."),
        },
        {
            label: say("An empty cart", "Un panier vide"),
            description: say("No discount, no error.", "Aucune remise, aucune erreur."),
        },
        {
            label: say("Two codes in a row", "Deux codes à la suite"),
            description: say("Only the last one counts.", "Seul le dernier compte."),
        },
    ],
});

const askedOf = (
    blockId: string,
    questions: PermitRequest["questions"],
    extra: Partial<PermitRequest> = {}
): PermitRequest => ({
    id: `ask-${blockId}`,
    blockid: blockId,
    tool: "AskUserQuestion",
    at: Date.now(),
    state: "held",
    kind: "question",
    deadline: Date.now() + InAnHour,
    questions,
    ...extra,
});

const permissionOf = (blockId: string, extra: Partial<PermitRequest> = {}): PermitRequest => ({
    id: `perm-${blockId}`,
    blockid: blockId,
    tool: "Bash",
    toolinput: { command: "npm test -- cart" },
    cwd: "/work/demo-shop",
    at: Date.now(),
    state: "held",
    deadline: Date.now() + 112_000,
    ...extra,
});

const earlierTurns: ConvTurn[] = [
    turn(
        [
            user(say("Where is the shipping computed?", "Où est calculée la livraison ?"), -400),
            said(
                say("In `shippingFor`, in `src/cart/shipping.ts`.", "Dans `shippingFor`, dans `src/cart/shipping.ts`."),
                -396
            ),
        ],
        { ended: true, start: sec(-400), end: sec(-395) }
    ),
];
const earlierHeld: EarlierHeld = { ...NoEarlier, turns: earlierTurns, more: true };

// A long session whose earlier turns are read a page at a time, as the real host does: scrolling to its top reads three more.
function pastTurn(n: number): ConvTurn {
    const at = -1000 - n * 60;
    return turn(
        [
            user(say(`Question ${n} about the cart`, `Question ${n} sur le panier`), at),
            said(
                say(
                    `Answer ${n}: the total reads the same lines as the invoice, so nothing else changes.`,
                    `Réponse ${n} : le total lit les mêmes lignes que la facture, rien d'autre ne change.`
                ),
                at + 5
            ),
        ],
        { ended: true, start: sec(at), end: sec(at + 6) }
    );
}
const longState = ready([...Array.from({ length: 12 }, (_, i) => pastTurn(20 - i)), ...atRest.turns]);
const olderPool = Array.from({ length: 9 }, (_, i) => pastTurn(40 - i));
const pagedEarlier = (pool: ConvTurn[], held: number): EarlierHeld => ({
    ...NoEarlier,
    turns: pool.slice(pool.length - Math.min(held, pool.length)),
    more: held < pool.length,
    terminal: held >= pool.length,
});
const longEarlier = (held: number): EarlierHeld => pagedEarlier(olderPool, held);

// Turns of every size, whose height a list cannot guess: one line, paragraphs that wrap differently at each width, steps
// and a code block. The earlier turns of the list are read a page at a time from a pool of them.
const Sentences = [
    "The total is computed in one place, `totalOf`, which adds the lines and then takes the shipping off.",
    "The promo code was applied before the shipping, so a code that offers the shipping came out negative.",
    "The invoice reads the same lines through `invoiceLines`, which is why it showed the right amount all along.",
    "Nothing else in the cart reads the code, so the change stays in these two files.",
    "A test now covers a code with free shipping, a code on an empty cart and two codes at once.",
];
const paragraph = (from: number, count: number) =>
    Array.from({ length: count }, (_, i) => Sentences[(from + i) % Sentences.length]).join(" ");
function variedTurn(n: number): ConvTurn {
    const at = -3000 - n * 90;
    const asked = user(
        same(`Question ${n}${n % 3 === 1 ? ":\nwhere is it,\nand who reads it?" : " about the cart"}`),
        at
    );
    const kind = n % 5;
    const items =
        kind === 0
            ? [asked, said(same(`Answer ${n}: nothing changes.`), at + 4)]
            : kind === 1
              ? [asked, said(same(`${paragraph(n, 3)}\n\n${paragraph(n + 1, 2)}\n\n${paragraph(n + 2, 4)}`), at + 5)]
              : kind === 2
                ? [
                      asked,
                      plan(at + 2, [
                          ["Find where it is computed", "completed"],
                          ["Apply the change", "completed"],
                          ["Add a test", "completed"],
                          ["Run the suite", "completed"],
                      ]),
                      tool(at + 6, { name: "Read", family: "read", target: "src/cart/total.ts" }),
                      tool(at + 9, { name: "Edit", family: "edit", target: "src/cart/total.ts", added: 4, removed: 1 }),
                      said(same(paragraph(n, 2)), at + 20),
                  ]
                : kind === 3
                  ? [
                        asked,
                        tool(at + 3, { name: "Grep", family: "search", target: "totalOf" }),
                        said(same(paragraph(n, 5)), at + 8),
                        tool(at + 12, {
                            name: "Edit",
                            family: "edit",
                            target: "src/cart/total.ts",
                            added: 6,
                            removed: 2,
                        }),
                        said(same(paragraph(n + 3, 3)), at + 18),
                    ]
                  : [
                        asked,
                        said(
                            same(
                                `${paragraph(n, 1)}\n\n\`\`\`ts\nexport function totalOf(lines: Line[], code?: Promo) {\n    const sum = lines.reduce((acc, l) => acc + l.price * l.qty, 0);\n    return applyPromo(sum + shippingFor(lines), code);\n}\n\`\`\`\n\n- the cart reads it\n- the payment reads it\n- the invoice reads it`
                            ),
                            at + 6
                        ),
                    ];
    return turn(items, { ended: true, start: sec(at), end: sec(at + 22) });
}
const variedPool = Array.from({ length: 12 }, (_, i) => variedTurn(60 - i));
const variedState = ready([...Array.from({ length: 6 }, (_, i) => variedTurn(30 - i)), ...atRest.turns]);

type AgentWord = "idle" | "working" | "waiting";

const agentOf = (blockId: string, state: AgentWord, message?: string, model?: string): AgentStateInfo => ({
    blockid: blockId,
    version: 1,
    agent: "claude",
    agentname: "Claude Code",
    firstname: "Jules",
    state,
    since: sec(36),
    started: sec(-120),
    hooked: true,
    message,
    modelname: model,
});

// Invented pictures: a flat ground, a disc and a bar, each in its own hue, so that thumbnails read as different images.
const art = (ground: string, disc: string, bar: string): string =>
    `data:image/svg+xml;utf8,${encodeURIComponent(
        `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="240" viewBox="0 0 264 198"><rect width="264" height="198" fill="${ground}"/><circle cx="92" cy="78" r="42" fill="${disc}"/><rect x="40" y="136" width="184" height="26" rx="8" fill="${bar}"/></svg>`
    )}`;
const Arts = [
    art("#2b3a4a", "#e9b45a", "#8fb3d9"),
    art("#3d2f45", "#7fd1b0", "#d98fb3"),
    art("#33402b", "#e8e0a0", "#9ad98f"),
];
const draftImage = (n: number): DraftImage => ({
    mark: markOf(n - 1),
    id: `preview-img-${n}`,
    mime: "image/png",
    bytes: 184_320 + n * 4096,
    width: 1280,
    height: 960,
    url: Arts[(n - 1) % Arts.length],
});

const inventedImage = async (n: number) => ({
    mime: "image/svg+xml",
    data: stringToBase64(decodeURIComponent(Arts[(n - 1) % Arts.length].split(",").slice(1).join(","))),
});

// What the agent's own list holds, invented: the project's files with a folder, one with a space in its name (which cannot be
// mentioned) and one that is a link; the commands the developer has, with a menu and a plugin skill.
const Files = [
    { path: "src/cart/total.ts" },
    { path: "src/cart/total.test.ts" },
    { path: "src/cart/", isdir: true },
    { path: "src/cart/promo codes.md", reason: "name" },
    { path: "src/shared", reason: "link" },
    { path: "docs/shipping.md" },
];
const Commands = (): PickerState["commands"] => [
    { name: "/clear", source: "builtin" },
    { name: "/compact", source: "builtin" },
    { name: "/model", source: "builtin", opens: "menu" },
    {
        name: "/deploy",
        source: "command",
        scope: "project",
        description: say("Ship the current build to the staging area", "Envoyer le build courant en préproduction"),
    },
    {
        name: "/notes",
        source: "command",
        scope: "user",
        description: say("Write today's notes to the journal", "Écrire les notes du jour dans le journal"),
    },
    {
        name: "/design:critique",
        source: "skill",
        plugin: "design",
        description: say("Critique a design and list what to change", "Critiquer une maquette et lister quoi changer"),
    },
];

// The agents of the mockup, in three workspaces, the writer's own first. Nora's state is one MoltenTerm does not know.
const Shop = { workspaceid: "ws-shop", workspace: say("Shop", "Boutique"), colour: "#ff7a1a", own: true };
const Tools = { workspaceid: "ws-tools", workspace: say("Tools", "Outils"), colour: "#6b9bff", own: false };
const Lab = { workspaceid: "ws-lab", workspace: say("Lab", "Labo"), colour: "#45c08a", own: false };
const Claude = { agent: "claude", tool: "Claude Code" };
const Codex = { agent: "codex", tool: "Codex" };
const Lina = person("Lina", {
    ...Shop,
    ...Claude,
    project: "demo-shop",
    doing: say("adding the card payment", "ajoute le paiement par carte"),
    state: "working",
});
const Crew: MentionAgent[] = [
    Lina,
    person("Marco", {
        ...Shop,
        ...Codex,
        project: "demo-shop",
        doing: say("writing the tests of the invoice", "écrit les tests de la facture"),
        state: "waiting",
    }),
    person("Iris", {
        ...Shop,
        ...Claude,
        project: "demo-shop",
        doing: say("fixed the tax of the invoice", "a corrigé le calcul de la TVA"),
        state: "done",
    }),
    person("Malo", {
        ...Tools,
        ...Claude,
        project: "handbook",
        doing: say("tidying the documentation", "range la documentation"),
        state: "working",
    }),
    person("Nora", { ...Tools, agent: "kimi", tool: "Kimi", project: "handbook", state: "" }),
    person("Maëlle", {
        ...Lab,
        ...Claude,
        project: "search-lab",
        doing: say("compared two search engines", "a comparé deux moteurs de recherche"),
        state: "done",
    }),
    person("Samir", { ...Lab, ...Codex, project: "search-lab" }),
];

// The calls of the real window answered by invented data, so that the lists, the images and the agents can be tried in the page.
function previewAttach(agents: PrimitiveAtom<MentionAgents>): AttachDeps {
    let count = 0;
    return {
        agents,
        measure: measureAgentLabel,
        stage: async () => {
            count += 1;
            return {
                result: "staged",
                id: `preview-new-${count}`,
                mime: "image/png",
                bytes: 52_000,
                width: 640,
                height: 480,
            };
        },
        drop: async () => {},
        readImage: async (id) => inventedImage(Number(id.split("-").at(-1))),
        listFiles: async (query) => ({
            result: "ok",
            files: Files.filter((f) => f.path.toLowerCase().includes(query.toLowerCase())),
        }),
        listCommands: async () => ({ result: "ok", commands: Commands() }),
        capturePage: async () => ({ reason: "nopage" }),
    };
}

const listOf = (kind: "files" | "slash", text: string, patch: Partial<PickerState> = {}): PickerState => {
    const from = kind === "files" ? text.lastIndexOf("@") : 0;
    return {
        kind,
        token: { kind, from, to: text.length, query: text.slice(from + 1) },
        status: "ready",
        files: kind === "files" ? Files : [],
        commands: kind === "slash" ? Commands() : [],
        truncated: false,
        index: 0,
        ...patch,
    };
};

// A text whose last word is being written after an "@", with the list it opens.
function namingIn(text: string, patch: Partial<PickerState> = {}): Frame["setup"] {
    return (m) => {
        m.edit(text);
        const query = text.slice(text.lastIndexOf("@") + 1);
        const files = Files.filter((f) => f.path.includes(query));
        globalStore.set(m.attach.pickerAtom, listOf("files", text, { agents: crew(...Crew), files, ...patch }));
    };
}

// A text written part by part, where "@Lina" is the agent the writer chose in the list.
function write(m: ComposerModel, ...parts: string[]) {
    for (const part of parts) {
        m.edit(m.text() + part);
        if (part.startsWith("@")) {
            globalStore.set(m.attach.pickerAtom, listOf("files", m.text(), { agents: crew(...Crew), files: [] }));
            m.attach.chooseFromPicker(0);
        }
    }
    m.attach.clearCaret();
}

const askLina = (m: ComposerModel) =>
    write(
        m,
        say("Ask ", "Demande à "),
        "@Lina",
        say("what is left of the payment, then tell ", "ce qui reste du paiement, puis préviens "),
        "@Maëlle",
        say("and close the ticket.", "et ferme le ticket.")
    );

// The notice of a message that names an agent whose name reaches nobody, or not only it.
const namingNotice = (fate: "gone" | "shared", message: string): ComposerNotice => ({
    id: 1,
    reason: `agent${fate}`,
    message,
    localKey: `conversation.composer.${fate === "gone" ? "agentGone" : "agentShared"}`,
    localVars: { name: "Lina" },
    offer: "anyway",
    typed: false,
    pasted: false,
});

type Frame = {
    name: string;
    state: ConversationState;
    // The agents that run, as the window knows them: those of the mockup unless the frame says others.
    agents?: MentionAgents;
    agent?: AgentWord;
    ask?: string;
    // The model the agent says it runs, as its header words it.
    model?: string;
    // What the gate holds for the terminal, as the window reads it.
    request?: (blockId: string) => PermitRequest;
    earlier?: EarlierHeld;
    // The earlier turns come three at a time, as the list asks for them, from this pool (the oldest last read first).
    pageable?: boolean;
    pool?: ConvTurn[];
    setup?: (model: ComposerModel, run: string) => void;
    // The draft of the terminal, as wavesrv gives it (#3197).
    draft?: SharedView;
};

// Where the developer stands in the questions of the request the frame holds: the step is set as the card would have left it,
// since no gesture is made in this page (the card's methods that answer take the proof of one, which only a window makes).
function stepTo(model: ComposerModel, index: number, picks: PermitPick[]) {
    const held = globalStore.get(model.deps.request);
    globalStore.set(model.card.stepAtom, { id: held.id, index, picks, sent: false });
}
const nothing: PermitPick = { choices: [], text: "" };

// The second step of a request that is always asked (#3221), opened as wavesrv's word opens it.
function openRiskOf(model: ComposerModel) {
    const of = permitKey(globalStore.get(model.deps.request));
    globalStore.set(model.card.permit.progressAtom, { of, seen: {}, word: "preview", sending: false });
}
const sensitive = (b: string) =>
    permissionOf(b, {
        toolinput: { command: "git push --force origin main" },
        deadline: Date.now() + InAnHour,
        confirm: true,
        risks: [{ code: "keepawake.risk.forcepush", vars: { branch: "main" } }],
        reason: "git push --force to main",
    });
const longScript = [
    "set -euo pipefail",
    "psql shop <<'SQL'",
    "BEGIN;",
    ...Array.from(
        { length: 28 },
        (_, i) => `UPDATE orders SET total = subtotal - discount WHERE batch = ${i + 1} AND status = 'open';`
    ),
    "COMMIT;",
    "SQL",
    "npm run report -- --month 2026-12",
].join("\n");

const withContext = (state: ConversationState, percent: number): ConversationState => ({
    ...state,
    context: { percent },
});
const marked = say(
    `The total is wrong here ${markOf(0)} and not on the invoice ${markOf(1)}. Can you look?`,
    `Le total est faux ici ${markOf(0)} et pas sur la facture ${markOf(1)}. Tu peux regarder ?`
);
// The same message as the session records it: its text without a mark, and each image's place in it.
const [beforeFirst, afterFirst, afterSecond] = marked.split(/[\u{10F000}\u{10F001}]/u);
const recordedWithImages = ready([
    turn(
        [
            item("user", {
                text: beforeFirst + afterFirst + afterSecond,
                at: sec(0),
                images: [
                    { n: 1, pos: beforeFirst.length },
                    { n: 2, pos: beforeFirst.length + afterFirst.length },
                ],
            }),
            reply(),
        ],
        { ended: true, end: sec(31) }
    ),
]);

const onItsWay = (run: string, phase: PendingMessage["phase"], text: string): PendingMessage => ({
    id: `p-${phase}`,
    text,
    norm: text,
    phase,
    sentAt: phase === "sending" ? 0 : sec(44),
    run,
    kind: "",
});

// The messages that wait for the agent (#3212), as wavesrv says them. The first one has the two images of the mockup.
const waits = (first: Partial<OutboxItem>, second?: Partial<OutboxItem>): SharedView => ({
    text: "",
    rev: 1,
    outbox: [
        {
            id: "w1",
            text: say(
                `The total is still wrong here ${ImageSlot} and not on the invoice ${ImageSlot}. Can you look?`,
                `Le total est encore faux ici ${ImageSlot} et pas sur la facture ${ImageSlot}. Tu peux regarder ?`
            ),
            images: [{ id: "preview-img-1" }, { id: "preview-img-2" }],
            at: sec(40),
            phase: "waiting",
            ...first,
        },
        ...(second == null
            ? []
            : [
                  {
                      id: "w2",
                      text: say(
                          "Also add a case with two promo codes in a row.",
                          "Ajoute aussi un cas avec deux codes promo à la suite."
                      ),
                      at: sec(42),
                      phase: "waiting" as const,
                      ...second,
                  },
              ]),
    ],
});

const frames: Frame[] = [
    { name: "outbox-one", state: atWork, agent: "working", draft: waits({ reason: "working" }) },
    { name: "outbox-held", state: atWork, agent: "working", draft: waits({ phase: "entered", reason: "held" }, {}) },
    {
        name: "outbox-permission",
        state: askedPermission,
        agent: "waiting",
        ask: "Allow npm test -- cart?",
        draft: waits({ reason: "requestpending" }, {}),
        request: (b) => permissionOf(b),
    },
    {
        name: "outbox-stuck",
        state: atWork,
        agent: "working",
        draft: waits({ reason: "notforeground", stuck: true }, {}),
    },
    {
        name: "outbox-asks",
        state: atRest,
        draft: waits({ phase: "asking", reason: "otherrun", act: "send" }),
    },
    {
        name: "outbox-anyway",
        state: atRest,
        draft: waits({ phase: "asking", reason: "unknownprompt", act: "anyway" }, {}),
    },
    { name: "outbox-cancelling", state: atWork, agent: "working", draft: waits({ cancelling: true }) },
    {
        name: "outbox-late",
        state: atWork,
        agent: "working",
        draft: { text: "", rev: 1, outbox: [] },
        setup: (m) => globalStore.set(m.lateAtom, true),
    },
    { name: "rest", state: atRest },
    { name: "rest-lines", state: atRest, setup: (m) => m.edit(followUp) },
    {
        name: "sending",
        state: atRest,
        setup: (m, run) => globalStore.set(m.pendingAtom, [onItsWay(run, "sending", followUp)]),
    },
    { name: "sent", state: withSentMessage, agent: "working" },
    {
        name: "refused",
        state: atRest,
        setup: (m) => {
            m.edit(shortFollowUp);
            globalStore.set(m.noticeAtom, {
                id: 1,
                reason: "humandraft",
                message: "Text is waiting in Claude Code's terminal prompt: send or clear it there. Nothing was typed.",
                messagetext: { code: "termupdate.conversation.humandraft", vars: { agent: "Claude Code" } },
                offer: "goto",
                typed: false,
                pasted: false,
            });
        },
    },
    // The one draft of the terminal (#3197): what does not follow, and why; what a message left behind; an image pasted in the
    // agent's terminal, which has no picture here.
    { name: "draft-unread", state: atRest, draft: { text: "", rev: 1, behind: "unread" } },
    { name: "draft-older", state: atRest, draft: { text: "", rev: 1, behind: "older" } },
    { name: "draft-waiting", state: atRest, draft: { text: shortFollowUp, rev: 1, behind: "waiting" } },
    { name: "draft-unsent", state: atRest, draft: { text: shortFollowUp, rev: 1, behind: "unsent" } },
    {
        name: "draft-brought",
        state: atRest,
        draft: { text: followUp, rev: 1 },
        setup: (m) =>
            globalStore.set(m.noticeAtom, {
                id: 1,
                reason: "brought",
                message: "",
                localKey: "conversation.composer.draftBrought",
                localVars: { name: globalStore.get(m.deps.facts).name },
                offer: "",
                typed: false,
                pasted: false,
            }),
    },
    {
        name: "sent-differs",
        state: atRest,
        draft: { text: shortFollowUp, rev: 1 },
        setup: (m) =>
            globalStore.set(m.noticeAtom, {
                id: 1,
                reason: "differs",
                message: "",
                localKey: "conversation.composer.sentDiffers",
                localVars: { name: globalStore.get(m.deps.facts).name },
                offer: "again",
                typed: false,
                pasted: false,
            }),
    },
    {
        name: "draft-terminal-image",
        state: atRest,
        draft: {
            text: say(
                `The total is wrong ${ImageSlot} on this page.`,
                `Le total est faux ${ImageSlot} sur cette page.`
            ),
            images: [{ n: 1 }],
            rev: 1,
        },
    },
    {
        name: "clear",
        state: atRest,
        setup: (m) => {
            m.edit(shortFollowUp);
            globalStore.set(m.noticeAtom, {
                id: 1,
                reason: "unknownprompt",
                message: "Claude Code's prompt may hold text MoltenTerm did not see: nothing was typed.",
                messagetext: { code: "termupdate.line.unknownprompt", vars: { agent: "Claude Code" } },
                offer: "clear",
                typed: false,
                pasted: false,
            });
        },
    },
    {
        name: "unseen",
        state: atRest,
        setup: (m, run) => globalStore.set(m.pendingAtom, [onItsWay(run, "unseen", shortFollowUp)]),
    },
    { name: "working", state: atWork, agent: "working" },
    {
        name: "working-text",
        state: atWork,
        agent: "working",
        setup: (m) => m.edit(say("Also add a case with two codes.", "Ajoute aussi un cas avec deux codes.")),
    },
    {
        name: "working-sent",
        state: atWork,
        agent: "working",
        setup: (m, run) =>
            globalStore.set(m.pendingAtom, [
                onItsWay(
                    run,
                    "waiting",
                    say("Also add a case with two codes.", "Ajoute aussi un cas avec deux codes.")
                ),
            ]),
    },
    {
        name: "waiting",
        state: waitsForYou,
        agent: "waiting",
        ask: "Allow npm test -- cart?",
        setup: (m) => m.edit(shortFollowUp),
    },
    {
        name: "menu",
        state: atRest,
        setup: (m, run) => globalStore.set(m.menuAtom, run),
    },
    {
        name: "question",
        state: askedQuestion,
        agent: "waiting",
        ask: askTarget,
        request: (b) => askedOf(b, [shipping(), cases()]),
        setup: (m) => m.edit(shortFollowUp),
    },
    {
        name: "question-single",
        state: askedQuestion,
        agent: "waiting",
        ask: askTarget,
        request: (b) => askedOf(b, [shipping()]),
    },
    {
        name: "question-two",
        state: askedQuestion,
        agent: "waiting",
        ask: askTarget,
        request: (b) => askedOf(b, [shipping(), cases()]),
        setup: (m) => stepTo(m, 1, [{ choices: [1], text: "" }, nothing]),
    },
    {
        name: "question-multi",
        state: askedQuestion,
        agent: "waiting",
        ask: askTarget,
        request: (b) => askedOf(b, [shipping(), cases()]),
        setup: (m) =>
            stepTo(m, 1, [
                { choices: [1], text: "" },
                { choices: [0, 2], text: "" },
            ]),
    },
    {
        name: "question-own",
        state: askedQuestion,
        agent: "waiting",
        ask: askTarget,
        request: (b) => askedOf(b, [shipping(), cases()]),
        setup: (m) =>
            stepTo(m, 0, [
                { choices: [], text: say("Only for the codes that say so", "Seulement pour les codes qui le disent") },
                nothing,
            ]),
    },
    {
        name: "question-cut",
        state: askedQuestion,
        agent: "waiting",
        ask: askTarget,
        request: (b) => askedOf(b, [{ ...shipping(), question: "x".repeat(600) }]),
    },
    {
        name: "question-late",
        state: askedQuestion,
        agent: "waiting",
        ask: askTarget,
        request: (b) => askedOf(b, [shipping()], { deadline: Date.now() - 5000 }),
    },
    { name: "answered", state: afterAsking(askTarget, answeredLines()), agent: "working" },
    { name: "answered-two", state: afterAsking(askTarget, answeredTwoLines()), agent: "working" },
    { name: "declined", state: afterAsking(askTarget, declinedLines(), true), agent: "working" },
    {
        name: "permission",
        state: askedPermission,
        agent: "waiting",
        ask: "Allow npm test -- cart?",
        request: (b) => permissionOf(b),
        setup: (m) => m.edit(shortFollowUp),
    },
    {
        name: "permission-sensitive",
        state: askedPermission,
        agent: "waiting",
        ask: "Allow git push --force?",
        request: sensitive,
    },
    {
        name: "permission-sensitive-risk",
        state: askedPermission,
        agent: "waiting",
        ask: "Allow git push --force?",
        request: sensitive,
        setup: openRiskOf,
    },
    {
        name: "permission-long",
        state: askedPermission,
        agent: "waiting",
        ask: "Allow a script?",
        request: (b) => permissionOf(b, { toolinput: { command: longScript }, deadline: Date.now() + InAnHour }),
    },
    {
        // #3205: all that a command's options change, and one MoltenTerm does not know.
        name: "permission-options",
        state: askedPermission,
        agent: "waiting",
        ask: "Allow docker compose up?",
        request: (b) =>
            permissionOf(b, {
                toolinput: {
                    command: "docker compose up --build demo-shop",
                    dangerouslyDisableSandbox: true,
                    run_in_background: true,
                    network_scope: "all",
                },
                sandbox: "outside",
                automatic: true,
            }),
    },
    {
        // #3205: Codex says it itself, or only gives its reason.
        name: "permission-codex-escalated",
        state: askedPermission,
        agent: "waiting",
        ask: "Allow docker compose up?",
        request: (b) =>
            permissionOf(b, {
                agent: "codex",
                toolinput: {
                    command: "docker compose up --build demo-shop",
                    sandbox_permissions: "require_escalated",
                    description: "Do you want to let me start the shop's containers?",
                },
                sandbox: "outside",
            }),
    },
    {
        name: "permission-codex-network",
        state: askedPermission,
        agent: "waiting",
        ask: "Allow npm install?",
        request: (b) =>
            permissionOf(b, {
                agent: "codex",
                toolinput: { command: "npm install", description: "network-access https://registry.example.test:443" },
                sandbox: "maybe",
                automatic: true,
            }),
    },
    {
        // #3217: a change of an agent's own settings, which no automatic mode approves.
        name: "permission-settings",
        state: askedPermission,
        agent: "waiting",
        ask: "Allow a change of .claude/settings.json?",
        request: (b) =>
            permissionOf(b, {
                tool: "Edit",
                toolinput: {
                    file_path: ".claude/settings.json",
                    old_string: '"deny": ["Bash"]',
                    new_string: '"deny": []',
                },
                reason: "may change an agent's own protections: .claude/settings.json",
                reasontext: { code: "keepawake.deny.protection", vars: { detail: ".claude/settings.json" } },
                automatic: true,
            }),
    },
    {
        name: "permission-unknown-tool",
        state: askedPermission,
        agent: "waiting",
        ask: "Allow a tool?",
        request: (b) =>
            permissionOf(b, {
                tool: "mcp__build-box__run",
                toolinput: { command: "npm test -- cart" },
                reason: "may run a command with a tool MoltenTerm does not know: mcp__build-box__run",
                reasontext: { code: "keepawake.deny.unknowntool", vars: { tool: "mcp__build-box__run" } },
            }),
    },
    {
        name: "permission-option-long",
        state: askedPermission,
        agent: "waiting",
        ask: "Allow npm test?",
        request: (b) =>
            permissionOf(b, {
                agent: "codex",
                toolinput: {
                    command: "npm test -- cart",
                    description: Array.from({ length: 30 }, (_, i) => `Line ${i + 1} of the reason`).join("\n"),
                    network_scope: Array.from(
                        { length: 30 },
                        (_, i) => `host-${i + 1}.example.test, an allowed address`
                    ),
                },
                sandbox: "maybe",
            }),
    },
    {
        name: "permission-cut",
        state: askedPermission,
        agent: "waiting",
        ask: "Allow npm test -- cart?",
        request: (b) =>
            permissionOf(b, {
                toolinput: { command: `npm test -- cart ${"--reporter=verbose ".repeat(40)}` },
                clipped: true,
            }),
    },
    {
        name: "permission-terminal",
        state: askedPermission,
        agent: "waiting",
        ask: "Allow git push --force?",
        request: (b) =>
            permissionOf(b, {
                toolinput: { command: "git push --force origin main" },
                state: "terminal",
                deadline: undefined,
                reason: say("it rewrites the shared history", "elle réécrit l'historique partagé"),
            }),
    },
    {
        name: "permission-late",
        state: askedPermission,
        agent: "waiting",
        ask: "Allow npm test -- cart?",
        request: (b) => permissionOf(b, { deadline: Date.now() - 5000 }),
    },
    {
        name: "images",
        state: withContext(atRest, 38),
        model: "Opus 5.6",
        setup: (m) => {
            m.attach.restoreImages([draftImage(1), draftImage(2)]);
            m.edit(marked);
        },
    },
    {
        name: "images-staging",
        state: withContext(atRest, 38),
        model: "Opus 5.6",
        setup: (m) => {
            m.attach.restoreImages([draftImage(1), { ...draftImage(2), id: "", url: "" }]);
            m.edit(marked);
        },
    },
    { name: "image-recorded", state: withContext(recordedWithImages, 38), model: "Opus 5.6" },
    {
        name: "image-open",
        state: withContext(atRest, 38),
        model: "Opus 5.6",
        setup: (m) => {
            m.attach.restoreImages([draftImage(1), draftImage(2)]);
            m.edit(marked);
            globalStore.set(m.attach.viewerAtom, draftImage(1).mark);
        },
    },
    {
        name: "image-sent",
        state: atRest,
        setup: (m, run) =>
            globalStore.set(m.pendingAtom, [
                { ...onItsWay(run, "waiting", marked), images: [draftImage(1), draftImage(2)] },
            ]),
    },
    {
        name: "image-sending",
        state: atRest,
        setup: (m, run) =>
            globalStore.set(m.pendingAtom, [
                { ...onItsWay(run, "sending", marked), images: [draftImage(1), draftImage(2)] },
            ]),
    },
    {
        name: "image-page",
        state: withContext(atRest, 38),
        model: "Opus 5.6",
        setup: (m) => {
            m.attach.restoreImages([{ ...draftImage(1), page: "Staging dashboard" }, draftImage(2)]);
            m.edit(marked);
            globalStore.set(m.attach.viewerAtom, draftImage(1).mark);
        },
    },
    {
        name: "image-left",
        state: withContext(atRest, 38),
        model: "Opus 5.6",
        setup: (m) => {
            m.attach.restoreImages([draftImage(1), draftImage(2)]);
            m.edit(marked);
            globalStore.set(m.noticeAtom, {
                id: 1,
                reason: "imagemissing",
                message:
                    "Claude Code did not take the image, so nothing was sent. MoltenTerm cannot tell what its paste left in Claude Code's prompt, so it pressed nothing: look at the terminal and clear the prompt there. Your message and its images are still here, and its text was not typed. Until the prompt is cleared there, sending again asks you to confirm clearing it.",
                messagetext: { code: "termupdate.conversation.image.missingleft", vars: { agent: "Claude Code" } },
                offer: "goto",
                typed: false,
                pasted: false,
            });
        },
    },
    {
        name: "image-pasted",
        state: withContext(atRest, 38),
        model: "Opus 5.6",
        setup: (m) => {
            m.attach.restoreImages([draftImage(1), draftImage(2)]);
            m.edit(marked);
            globalStore.set(m.noticeAtom, {
                id: 1,
                reason: "requestpending",
                message:
                    "Claude Code may be asking for permission in its terminal: answer it there first. Enter was not pressed.",
                messagetext: { code: "termupdate.conversation.requestpending", vars: { agent: "Claude Code" } },
                offer: "goto",
                typed: false,
                pasted: true,
            });
        },
    },
    {
        name: "image-pasted-text",
        state: withContext(atRest, 38),
        model: "Opus 5.6",
        setup: (m) => {
            m.attach.restoreImages([draftImage(1), draftImage(2)]);
            m.edit(marked);
            globalStore.set(m.noticeAtom, {
                id: 1,
                reason: "requestpending",
                message:
                    "Claude Code may be asking for permission in its terminal: answer it there first. Enter was not pressed.",
                messagetext: { code: "termupdate.conversation.requestpending", vars: { agent: "Claude Code" } },
                offer: "goto",
                typed: true,
                pasted: true,
            });
        },
    },
    {
        name: "image-missed",
        state: withContext(atRest, 38),
        model: "Opus 5.6",
        setup: (m) => {
            m.attach.restoreImages([draftImage(1), draftImage(2)]);
            m.edit(marked);
            globalStore.set(m.noticeAtom, {
                id: 1,
                reason: "imagemissing",
                message:
                    "Claude Code did not take the image, so nothing was sent. MoltenTerm emptied the prompt again: your message and its images are still here.",
                messagetext: { code: "termupdate.conversation.image.missing", vars: { agent: "Claude Code" } },
                offer: "goto",
                typed: false,
                pasted: false,
            });
        },
    },
    {
        name: "files",
        state: withContext(atRest, 38),
        model: "Opus 5.6",
        setup: (m) => {
            const text = say("Look at @src/", "Regarde @src/");
            m.edit(text);
            globalStore.set(m.attach.pickerAtom, listOf("files", text, { index: 1 }));
        },
    },
    {
        name: "files-loading",
        state: atRest,
        setup: (m) => {
            const text = say("Look at @sr", "Regarde @sr");
            m.edit(text);
            globalStore.set(m.attach.pickerAtom, listOf("files", text, { status: "loading", files: [] }));
        },
    },
    {
        name: "slash",
        state: withContext(atRest, 38),
        model: "Opus 5.6",
        setup: (m) => {
            m.edit("/");
            globalStore.set(m.attach.pickerAtom, listOf("slash", "/", { index: 3 }));
        },
    },
    {
        name: "slash-inside",
        state: withContext(atRest, 38),
        setup: (m) => {
            const text = say("The total is wrong /", "Le total est faux /");
            m.edit(text);
            const at = text.length;
            globalStore.set(
                m.attach.pickerAtom,
                listOf("slash", text, {
                    token: { kind: "slash", from: at - 1, to: at, query: "" },
                    commands: [],
                })
            );
        },
    },
    { name: "agents", state: withContext(atRest, 38), setup: namingIn(say("Ask @", "Demande à @")) },
    {
        name: "agents-ma",
        state: withContext(atRest, 38),
        setup: namingIn(say("Ask @ma", "Demande à @ma"), { files: [{ path: "src/mail/receipt.ts" }] }),
    },
    { name: "agents-project", state: withContext(atRest, 38), setup: namingIn(say("Ask @hand", "Demande à @hand")) },
    { name: "agents-none", state: withContext(atRest, 38), setup: namingIn(say("Ask @xyz", "Demande à @xyz")) },
    {
        name: "agents-unknown",
        state: withContext(atRest, 38),
        agents: { known: false, agents: [] },
        setup: namingIn(say("Ask @ma", "Demande à @ma"), { agents: { known: false, agents: [] }, files: [] }),
    },
    { name: "agent-marks", state: withContext(atRest, 38), setup: askLina },
    {
        name: "agent-image",
        state: withContext(atRest, 38),
        setup: (m) => {
            m.attach.restoreImages([draftImage(1)]);
            write(
                m,
                say(`The total is wrong here ${markOf(0)}: ask `, `Le total est faux ici ${markOf(0)} : vois avec `)
            );
            write(m, "@Marco");
        },
    },
    {
        name: "agent-gone",
        state: withContext(atRest, 38),
        agents: crew(...Crew.slice(1)),
        setup: (m) => {
            askLina(m);
            globalStore.set(m.noticeAtom, namingNotice("gone", "This agent is no longer running."));
        },
    },
    {
        name: "agent-shared",
        state: withContext(atRest, 38),
        agents: crew(...Crew, { ...Lina, blockid: "block-other", listed: false }),
        setup: (m) => {
            askLina(m);
            globalStore.set(m.noticeAtom, namingNotice("shared", "Several agents have this name."));
        },
    },
    {
        name: "agent-sent",
        state: atRest,
        setup: (m, run) => {
            askLina(m);
            const mentions = m.attach.mentions();
            globalStore.set(m.pendingAtom, [{ ...onItsWay(run, "waiting", m.text()), mentions }]);
            m.edit("");
        },
    },
    { name: "context", state: withContext(atRest, 38) },
    { name: "context-high", state: withContext(atRest, 92) },
    { name: "earlier", state: atRest, earlier: earlierHeld },
    { name: "empty", state: ready([]) },
    { name: "long", state: longState, earlier: longEarlier(3), pageable: true },
    {
        name: "varied",
        state: variedState,
        earlier: pagedEarlier(variedPool, 3),
        pageable: true,
        pool: variedPool,
    },
];

const blockOf = (frame: Frame) => `preview-composer-${frame.name}`;
const infoOf = (frame: Frame) => agentOf(blockOf(frame), frame.agent ?? "idle", frame.ask, frame.model);

const shown = frames.filter((frame) => !Only || Only.includes(frame.name));

// The agents of the frames, in the map the host reads: set before anything is drawn.
globalStore.set(AgentStates.getInstance().dataAtom, {
    states: Object.fromEntries(shown.map((frame) => [blockOf(frame), infoOf(frame)])),
    versions: Object.fromEntries(shown.map((frame) => [blockOf(frame), 1])),
});

// Nothing is typed anywhere here: the calls never answer, and a click on a control does what the real one would ask of
// the window, which has no terminal in this page. The request the gate holds is the frame's, set once.
setComposerDeps((blockId): ComposerDeps => {
    const frame = frames.find((f) => blockOf(f) === blockId);
    return {
        facts: atom(factsOf(infoOf(frame))),
        ...(frame.draft?.outbox == null ? { send: () => new Promise(() => {}) } : {}),
        interrupt: () => new Promise(() => {}),
        now: () => Date.now(),
        after: () => () => {},
        gotoTerminal: () => {},
        restart: { offered: atom(true), ask: () => {} },
        request: atom(frame.request?.(blockId) ?? (null as PermitRequest)),
        answer: () => new Promise(() => {}),
        confirm: async () => ({ status: "opened", word: "preview", risks: frame.request?.(blockId)?.risks }),
        watch: () => () => {},
        attach: previewAttach(atom(frame.agents ?? crew(...Crew)) as PrimitiveAtom<MentionAgents>),
        draft: frame.draft == null ? undefined : { ask: async () => frame.draft, follow: () => () => {} },
    };
});

const seeded = new Set<string>();

function HostOf({ frame, blockId }: { frame: Frame; blockId: string }) {
    const [earlier, setEarlier] = useState(frame.earlier);
    const onLoadEarlier = useCallback(() => {
        setEarlier((held) => (held.more ? pagedEarlier(frame.pool ?? olderPool, held.turns.length + 3) : held));
    }, [frame.pool]);
    return (
        <ConversationHostView
            blockId={blockId}
            state={frame.state}
            earlier={earlier}
            onLoadEarlier={frame.pageable ? onLoadEarlier : undefined}
            loadImage={inventedImage}
        />
    );
}

function Frame({ frame }: { frame: Frame }) {
    const blockId = blockOf(frame);
    if (!seeded.has(blockId)) {
        seeded.add(blockId);
        frame.setup?.(composerOf(blockId), factsOf(infoOf(frame)).run);
    }
    return (
        <div className="flex flex-col gap-1">
            <div className="text-11 text-muted">{frame.name}</div>
            <div
                className="relative flex flex-col overflow-hidden rounded-6 border border-border bg-surface-1"
                style={{ width: Width, height: Height }}
                data-testid={`composer-frame-${frame.name}`}
            >
                <HostOf frame={frame} blockId={blockId} />
            </div>
        </div>
    );
}

export function ConversationComposerPreview() {
    // The mark of an agent is made as wide as its name is drawn: in the app's font, which the page has to have first.
    const [fonts, setFonts] = useState(false);
    useEffect(() => {
        void document.fonts.ready.then(() => setFonts(true));
    }, []);
    if (!fonts) {
        return null;
    }
    return (
        <Provider store={globalStore}>
            <div className="flex flex-col gap-6 p-4" data-testid="conversation-composer-preview">
                {shown.map((frame) => (
                    <Frame key={frame.name} frame={frame} />
                ))}
            </div>
        </Provider>
    );
}
