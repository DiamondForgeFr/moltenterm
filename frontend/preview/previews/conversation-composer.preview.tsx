// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The message field of a terminal's conversation (FR-CONV-003, #3070) on invented sessions: the real conversation host with
// the real field under it, in the states of the validated mockup of #3067 that this step builds: empty, several lines,
// sending, sent (its record in the conversation), refused with its reason, not seen in the session, the agent at work with the
// stop control, and the line that stands in the field's place when the agent asks for something in its terminal. There is no
// backend: the agent's facts and the messages on their way are set by hand, and nothing is typed anywhere.
// ?frame=<name> shows one frame alone, ?lang=fr the French, ?theme=light the light theme, ?width=N the width (360 for the narrow
// one) and ?height=N the height.

import { globalStore } from "@/app/store/jotaiStore";
import { atom, PrimitiveAtom, Provider } from "jotai";
import {
    ComposerFacts,
    ComposerModel,
    NoFacts,
    PendingMessage,
} from "../../moltenterm-shell/conversation/composer/composer-model";
import { composerOf, setComposerDeps } from "../../moltenterm-shell/conversation/composer/composer-window";
import { ConversationHostView } from "../../moltenterm-shell/conversation/conversation-host";
import {
    ConversationState,
    ConvItem,
    ConvToolCall,
    ConvTurn,
    emptyConversation,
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

const Width = Number(query.get("width")) || 760;
const Height = Number(query.get("height")) || 520;
const Only = query.get("frame");

let nextKey = 0;
function item(kind: ConvItem["kind"], extra: Partial<ConvItem> = {}): ConvItem {
    nextKey += 1;
    return { key: `o${nextKey * 100}`, rev: nextKey, kind, ...extra };
}
const tool = (call: Partial<ConvToolCall> & Pick<ConvToolCall, "name" | "family">) =>
    item("tool", { tool: { done: true, ...call } });
const turn = (items: ConvItem[], extra: Partial<ConvTurn> = {}): ConvTurn => ({
    key: items[0].key,
    rev: items[items.length - 1].rev,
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
    item("user", {
        text: say(
            "The cart total is wrong with a promo code. Can you fix it and add a test?",
            "Le total du panier est faux avec un code promo. Tu peux corriger et ajouter un test ?"
        ),
    });
const reply = () =>
    item("text", {
        text: say(
            "The total now applies the promo code last, so the cart, the payment and the invoice show the same amount. A test covers a promo code with free shipping.",
            "Le total applique maintenant le code promo en dernier : le panier, le paiement et la facture affichent le même montant. Un test couvre un code promo avec livraison offerte."
        ),
    });

const followUp = say(
    "Also check that the invoice shows the same total.\nThen run the whole test suite.\n\nTell me what you find.",
    "Vérifie aussi que la facture affiche le même total.\nPuis lance toute la suite de tests.\n\nDis-moi ce que tu trouves."
);
const shortFollowUp = say("Also check the invoice.", "Vérifie aussi la facture.");

const atRest = ready([
    turn([question(), tool({ name: "Read", family: "read", target: "src/cart/total.ts" }), reply()], { ended: true }),
]);
const atWork = ready([
    turn([
        question(),
        item("text", {
            text: say(
                "I'll start with how the total is computed.",
                "Je commence par voir comment le total est calculé."
            ),
        }),
        tool({ name: "Read", family: "read", target: "src/cart/total.ts" }),
        tool({ name: "Edit", family: "edit", target: "src/cart/total.ts", added: 2, removed: 3 }),
        tool({ name: "Bash", family: "command", target: "npm test -- cart", done: false }),
    ]),
]);
const withSentMessage = ready([
    turn([question(), reply()], { ended: true }),
    turn([
        item("user", { text: shortFollowUp, at: 1 }),
        item("text", { text: say("Looking at the invoice now.", "Je regarde la facture.") }),
    ]),
]);

const Claude: ComposerFacts = { agent: "claude", name: "Jules", working: false, waiting: false, run: "claude|1|1" };

type Frame = {
    name: string;
    state: ConversationState;
    facts?: Partial<ComposerFacts>;
    setup?: (model: ComposerModel) => void;
};

const onItsWay = (phase: PendingMessage["phase"], text: string): PendingMessage => ({
    id: `p-${phase}`,
    text,
    norm: text,
    phase,
    sentAt: phase === "sending" ? 0 : 1,
    run: Claude.run,
    kind: "",
});

const frames: Frame[] = [
    { name: "empty", state: atRest },
    { name: "lines", state: atRest, setup: (m) => m.edit(followUp) },
    {
        name: "sending",
        state: atRest,
        setup: (m) => globalStore.set(m.pendingAtom, [onItsWay("sending", followUp)]),
    },
    { name: "sent", state: withSentMessage },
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
            });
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
            });
        },
    },
    {
        name: "unseen",
        state: atRest,
        setup: (m) => globalStore.set(m.pendingAtom, [onItsWay("unseen", shortFollowUp)]),
    },
    { name: "working", state: atWork, facts: { working: true } },
    {
        name: "working-text",
        state: atWork,
        facts: { working: true },
        setup: (m) => m.edit(say("Also add a case with two codes.", "Ajoute aussi un cas avec deux codes.")),
    },
    {
        name: "shown",
        state: ready([
            turn([
                question(),
                tool({ name: "Bash", family: "command", target: "npm test -- cart", done: false, approval: true }),
            ]),
        ]),
        facts: { waiting: true },
        setup: (m) => m.edit(shortFollowUp),
    },
    {
        name: "menu",
        state: atRest,
        setup: (m) => globalStore.set(m.menuAtom, Claude.run),
    },
];

const factAtoms = new Map<string, PrimitiveAtom<ComposerFacts>>();

// Nothing is typed anywhere here: the calls never answer, and a click on a control does what the real one would ask of
// the window, which has no terminal in this page.
setComposerDeps((blockId) => ({
    facts: factAtoms.get(blockId) ?? atom(NoFacts),
    send: () => new Promise(() => {}),
    interrupt: () => new Promise(() => {}),
    now: () => Date.now(),
    after: () => () => {},
    gotoTerminal: () => {},
}));

function Frame({ frame }: { frame: Frame }) {
    const blockId = `preview-composer-${frame.name}`;
    if (!factAtoms.has(blockId)) {
        factAtoms.set(blockId, atom({ ...Claude, ...frame.facts }) as PrimitiveAtom<ComposerFacts>);
        frame.setup?.(composerOf(blockId));
    }
    return (
        <div className="flex flex-col gap-1">
            <div className="text-11 text-muted">{frame.name}</div>
            <div
                className="flex flex-col overflow-hidden rounded-6 border border-border bg-surface-1"
                style={{ width: Width, height: Height }}
                data-testid={`composer-frame-${frame.name}`}
            >
                <ConversationHostView blockId={blockId} state={frame.state} />
            </div>
        </div>
    );
}

export function ConversationComposerPreview() {
    return (
        <Provider store={globalStore}>
            <div className="flex flex-col gap-6 p-4" data-testid="conversation-composer-preview">
                {frames
                    .filter((frame) => !Only || Only === frame.name)
                    .map((frame) => (
                        <Frame key={frame.name} frame={frame} />
                    ))}
            </div>
        </Provider>
    );
}
