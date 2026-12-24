// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The conversation of an agent's session (FR-CONV-002, #3069) on invented data, in the states of the validated mockup of
// #3067 that this step builds: an agent at work, a long finished turn with its text, a call that waits for permission, a
// message the agent has not taken yet, a session that holds nothing yet, and the reasons there is no conversation. The
// frames hold the real view. ?lang=fr shows them in French, ?theme=light in the light theme, ?width=N sets their width
// (360 for the narrow one) and ?frame=<name> shows one frame alone, ?frame=dialog the dialog that hosts the view.

import { useState } from "react";
import { ConversationDialogView } from "../../moltenterm-shell/conversation/conversation-dialog";
import {
    ConversationState,
    ConvItem,
    ConvToolCall,
    ConvTurn,
    emptyConversation,
} from "../../moltenterm-shell/conversation/conversation-model";
import { ConversationView } from "../../moltenterm-shell/conversation/conversation-view";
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
const french = language === "fr";
const say = (en: string, fr: string) => (french ? fr : en);

const Width = Number(query.get("width")) || 1180;
const Height = Number(query.get("height")) || 640;
const Only = query.get("frame");

let nextKey = 0;
function item(kind: ConvItem["kind"], extra: Partial<ConvItem> = {}): ConvItem {
    nextKey += 1;
    return { key: `o${nextKey * 100}`, rev: nextKey, kind, ...extra };
}
const user = (text: string, extra: Partial<ConvItem> = {}) => item("user", { text, ...extra });
const text = (value: string) => item("text", { text: value });
const tool = (call: Partial<ConvToolCall> & Pick<ConvToolCall, "name" | "family">) =>
    item("tool", { tool: { done: true, ...call } });
const turn = (items: ConvItem[], extra: Partial<ConvTurn> = {}): ConvTurn => ({
    key: items[0].key,
    rev: items[items.length - 1].rev,
    items,
    ...extra,
});
const ready = (turns: ConvTurn[], extra: Partial<ConversationState> = {}): ConversationState => ({
    ...emptyConversation("ready"),
    rev: 100,
    session: { title: say("Fix the cart total", "Corriger le total du panier"), format: "claude" },
    turns,
    ...extra,
});

const question = user(
    say(
        "The cart total is wrong with a promo code. Can you fix it and add a test?",
        "Le total du panier est faux avec un code promo. Tu peux corriger et ajouter un test ?"
    )
);

const atWork: ConversationState = ready([
    turn([
        question,
        text(say("I'll start with how the total is computed.", "Je commence par voir comment le total est calculé.")),
        tool({ name: "Read", family: "read", target: "src/cart/total.ts" }),
        tool({ name: "Grep", family: "search", target: "applyPromo" }),
        text(
            say(
                "The promo code is applied before the shipping is added, so the total ignores it. I'll apply it last.",
                "Le code promo est appliqué avant l'ajout de la livraison, donc le total l'ignore. Je l'applique en dernier."
            )
        ),
        tool({ name: "Edit", family: "edit", target: "src/cart/total.ts", added: 2, removed: 3 }),
        tool({ name: "Edit", family: "edit", target: "src/cart/total.test.ts", added: 12 }),
        tool({ name: "Bash", family: "command", target: "npm test -- cart", done: false }),
    ]),
]);

const waitsForYou: ConversationState = ready([
    turn([
        question,
        tool({ name: "Read", family: "read", target: "src/cart/total.ts" }),
        tool({ name: "Edit", family: "edit", target: "src/cart/total.ts", added: 2, removed: 3 }),
        tool({ name: "Bash", family: "command", target: "npm test -- cart", done: false, approval: true }),
    ]),
]);

const done: ConversationState = ready(
    [
        turn(
            [
                question,
                tool({ name: "Read", family: "read", target: "src/cart/total.ts" }),
                tool({ name: "Edit", family: "edit", target: "src/cart/total.ts", added: 2, removed: 3 }),
                tool({ name: "Bash", family: "command", target: "npm test -- cart" }),
                text(
                    say(
                        "The total now applies the promo code last, so the cart, the payment and the invoice show the same amount.\n\n" +
                            "- the fix is in `src/cart/total.ts`\n" +
                            "- a test covers a promo code with free shipping\n\n" +
                            "```ts\nexport function total(cart: Cart) {\n  return applyPromo(cart.subtotal + cart.shipping, cart.promo);\n}\n```\n\n" +
                            "The notes are in [the pricing guide](https://example.invalid/docs/pricing). One thing is left for you: apply the database update before going live.",
                        "Le total applique maintenant le code promo en dernier : le panier, le paiement et la facture affichent le même montant.\n\n" +
                            "- la correction est dans `src/cart/total.ts`\n" +
                            "- un test couvre un code promo avec livraison offerte\n\n" +
                            "```ts\nexport function total(cart: Cart) {\n  return applyPromo(cart.subtotal + cart.shipping, cart.promo);\n}\n```\n\n" +
                            "Les notes sont dans [le guide des prix](https://example.invalid/docs/pricing). Il reste une chose pour vous : appliquer la mise à jour de la base avant la mise en ligne."
                    )
                ),
            ],
            { ended: true }
        ),
        turn(
            [
                user(say("Thanks. Anything about the invoice?", "Merci. Et la facture ?")),
                item("unknown", { text: "system future", count: 1 }),
                text(
                    say(
                        "The invoice reads the same total, nothing to change.",
                        "La facture lit le même total, rien à changer."
                    )
                ),
            ],
            { ended: true }
        ),
        turn(
            [
                user(say("Now rename the helper.", "Maintenant renomme la fonction.")),
                tool({ name: "Edit", family: "edit", target: "src/cart/total.ts", added: 1, removed: 1, error: true }),
            ],
            {
                ended: true,
                interrupted: true,
            }
        ),
    ],
    { earlier: true }
);

const withQueue: ConversationState = ready([
    turn([
        question,
        text(say("Reading the tests first.", "Je lis d'abord les tests.")),
        tool({ name: "Read", family: "read", target: "src/cart/total.test.ts" }),
        tool({ name: "Bash", family: "command", target: "npm test -- cart", done: false }),
        item("queued", { text: say("Also add a case with two codes.", "Ajoute aussi un cas avec deux codes.") }),
    ]),
]);

const compacted: ConversationState = ready(
    [
        turn([question, text(say("The fix is in.", "La correction est faite.")), item("compact")], { ended: true }),
        turn([user(say("Continue with the invoice.", "Continue avec la facture.")), text(say("On it.", "J'y vais."))]),
    ],
    { ended: true }
);

const frames: { name: string; state: ConversationState }[] = [
    { name: "work", state: atWork },
    { name: "permission", state: waitsForYou },
    { name: "done", state: done },
    { name: "queued", state: withQueue },
    { name: "compacted", state: compacted },
    { name: "empty", state: ready([]) },
    { name: "loading", state: emptyConversation() },
    {
        name: "reason",
        state: {
            ...emptyConversation("reason"),
            message: "MoltenTerm has not found this agent's session yet.",
            messagetext: { code: "conversation.searching" },
        },
    },
    {
        name: "unsupported",
        state: {
            ...emptyConversation("reason"),
            message: "This version of the agent writes a session MoltenTerm cannot read (Claude Code 9.9).",
            messagetext: { code: "conversation.unsupported", vars: { format: "Claude Code 9.9" } },
        },
    },
];

function Frame({ name, state }: { name: string; state: ConversationState }) {
    return (
        <div className="flex flex-col gap-1">
            <div className="text-11 text-muted">{name}</div>
            <div
                className="flex overflow-hidden rounded-6 border border-border bg-surface-1"
                style={{ width: Width, height: Height }}
                data-testid={`conversation-frame-${name}`}
            >
                <ConversationView state={state} onLink={(url) => console.log("open", url)} />
            </div>
        </div>
    );
}

function DialogFrameDemo() {
    const [open, setOpen] = useState(true);
    return open ? <ConversationDialogView state={atWork} onClose={() => setOpen(false)} /> : null;
}

export function ConversationPreview() {
    if (Only === "dialog") {
        return <DialogFrameDemo />;
    }
    return (
        <div className="flex flex-col gap-6 p-4" data-testid="conversation-preview">
            {frames
                .filter((frame) => !Only || Only === frame.name)
                .map((frame) => (
                    <Frame key={frame.name} name={frame.name} state={frame.state} />
                ))}
        </div>
    );
}
