// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What the agent says among the steps of its work (#3220) on invented data, in the four cases of its validated mockup: "ask" a
// question answered before, between and after the calls, "live" a turn at work, "long" a long piece of work, "plan" an agent
// that keeps a plan. "big" is a long conversation, to measure the cost of one more record. The button over a frame brings the
// next record of its turn, then ends the turn.
// ?frame=<name> shows one frame alone, ?records=N starts with the first N records of the turn, ?lang=fr the French,
// ?theme=light the light theme, ?width=N the width (430 for the narrow panel) and ?height=N the height.

import { useState } from "react";
import { AgentStateInfo } from "../../moltenterm-shell/agent-state-model";
import {
    ConversationState,
    ConvItem,
    ConvToolCall,
    ConvTurn,
    emptyConversation,
} from "../../moltenterm-shell/conversation/conversation-model";
import { ConversationView } from "../../moltenterm-shell/conversation/conversation-view";
import { I18nModel } from "../../moltenterm-shell/i18n/i18n";
import { MoltenButton } from "../../moltenterm-shell/suite/button";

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

const Width = Number(query.get("width")) || 1000;
const Height = Number(query.get("height")) || 790;
const Only = query.get("frame");
const Records = Number(query.get("records")) || 0;

type PlanStep = [string, "pending" | "in_progress" | "completed"];
type Did = { secs: number; text?: string; plan?: PlanStep[]; call?: Partial<ConvToolCall> };

const command = (target: string, secs: number, extra: Partial<ConvToolCall> = {}): Did => ({
    secs,
    call: { name: "Bash", family: "command", target, input: JSON.stringify({ command: target }), ...extra },
});
const failed = (target: string, secs: number): Did => command(target, secs, { error: true, result: "1 failed" });
const read = (target: string): Did => ({ secs: 1, call: { name: "Read", family: "read", target } });
const edit = (target: string, added: number, removed: number): Did => ({
    secs: 1,
    call: { name: "Edit", family: "edit", target, added, removed },
});
const says = (en: string, fr: string): Did => ({ secs: 0, text: say(en, fr) });

const Ask: Did[] = [
    says(
        "Good question. The address is kept for the session only, not for the account: as soon as you close the page, it is lost.\n\nI check in the code that this is the only cause.",
        "Bonne question. L'adresse est gardée pour la session seulement, pas pour le compte : dès que tu fermes la page, elle est perdue.\n\nJe vérifie dans le code que c'est bien la seule cause."
    ),
    command('grep -rn "address" src/cart', 1),
    read("src/cart/address.ts"),
    read("src/account/store.ts"),
    says(
        "Confirmed. There is a second case too: if you change the country, the address is cleared on purpose.",
        "C'est confirmé. Il y a aussi un deuxième cas : si tu changes de pays, l'adresse est effacée exprès."
    ),
    command("git log --oneline src/cart/address.ts", 1),
    command("npm test -- address", 8),
    says(
        "**To sum up:** the address is never saved in your account. I can keep it from one order to the next, and clear it only if the country changes.\n\nDo you want me to do it?",
        "**En résumé :** l'adresse n'est jamais enregistrée dans ton compte. Je peux la garder d'une commande à l'autre, et ne l'effacer que si le pays change.\n\nTu veux que je le fasse ?"
    ),
];

const Live: Did[] = [
    says(
        "Yes, stacked discounts are handled, but in the wrong order: the percentage comes before the fixed amount. It is surely the same cause.",
        "Oui, les remises cumulées sont gérées, mais dans le mauvais ordre : le pourcentage passe avant le montant fixe. C'est sûrement la même cause."
    ),
    read("src/cart/total.ts"),
    read("src/cart/total.test.ts"),
    failed("npm test -- cart", 9),
    says(
        "I have reproduced the error: 20 € off then 10 % gives 72 € instead of 70 €. I fix the order and add a test.",
        "J'ai reproduit l'erreur : 20 € de remise puis 10 % donnent 72 € au lieu de 70 €. Je corrige l'ordre et j'ajoute un test."
    ),
    edit("src/cart/total.ts", 12, 4),
    edit("src/cart/total.test.ts", 31, 2),
    command("npm test -- cart", 4),
];

const Long: Did[] = [
    says("Yes. I start by looking at what is missing.", "Oui. Je commence par regarder ce qui manque."),
    command("git status", 0),
    command("git fetch origin", 1),
    read("src/price/page.tsx"),
    read("src/price/page.css"),
    read("src/price.ts"),
    read("docs/prix.md"),
    command("npm run types", 11),
    command("npm run lint", 7),
    says(
        "Three things are missing: the display on a phone, the crossed-out price and the English texts.",
        "Il manque trois choses : l'affichage sur téléphone, le prix barré et les textes en anglais."
    ),
    edit("src/price/page.tsx", 48, 12),
    edit("src/price/page.css", 36, 3),
    edit("src/i18n/en.json", 9, 0),
    failed("npm test -- price", 9),
    edit("src/price.ts", 3, 1),
    command("npm test -- price", 8),
    command("npm run build", 21),
    says(
        "The page is complete. One thing to know: the crossed-out price shows only past a 5 % discount, as on the product page.",
        "La page est complète. Un point à savoir : le prix barré n'apparaît que si la remise dépasse 5 %, comme sur la page produit."
    ),
    command("git add src", 0),
    command("git commit -F message.txt", 2),
    command("git push origin feature/18-prix", 3),
    command("gh pr create --draft --body-file corps.md", 2),
    command("gh pr checks 21 --watch", 95),
    says(
        "It is ready. The pull request is open as a draft and every check is green.\n\n- Display on a phone\n- Crossed-out price from a 5 % discount\n- English texts",
        "C'est prêt. La PR est ouverte en brouillon et tous les contrôles sont verts.\n\n- Affichage sur téléphone\n- Prix barré à partir de 5 % de remise\n- Textes en anglais"
    ),
];

const Steps = () => [
    say("Read the screen of the orders", "Lire l'écran des commandes"),
    say("Write the export", "Écrire l'export"),
    say("Add the button", "Ajouter le bouton"),
    say("Test with 10,000 orders", "Tester avec 10 000 commandes"),
    say("Open the pull request", "Ouvrir la PR"),
];
const planAt = (done: number): Did => ({
    secs: 0,
    plan: Steps().map((text, i) => [text, i < done ? "completed" : i === done ? "in_progress" : "pending"]),
});

const Plan: Did[] = [
    says(
        "I do it in five steps. The export will take the columns shown on screen, with the dates in the local format.",
        "Je le fais en cinq étapes. L'export reprendra les colonnes affichées à l'écran, avec les dates au format français."
    ),
    planAt(0),
    read("src/orders/list.tsx"),
    read("src/orders/columns.ts"),
    planAt(1),
    says(
        "Careful: the “Customer” column holds commas. So I put the values in quotes.",
        "Attention : la colonne « Client » contient des virgules. Je mets donc les valeurs entre guillemets."
    ),
    edit("src/orders/export.ts", 64, 0),
    edit("src/orders/export.test.ts", 41, 0),
    command("npm test -- export", 6),
    planAt(2),
    edit("src/orders/list.tsx", 7, 1),
    command("npm run types", 5),
];

const Now = Date.now();

// The records of a turn that did these, the last of them just now: its call is the one being done unless the turn is over. The
// calls of one stretch of work are of one message of the agent, so that none is taken for a part of another.
function turnOf(key: string, ask: string, did: Did[], over: boolean): ConvTurn {
    const start = Now - did.reduce((sum, one) => sum + one.secs, 0) * 1000;
    let at = start;
    let message = 0;
    const items: ConvItem[] = [{ key: `${key}:me`, rev: 1, kind: "user", text: ask, at: start }];
    did.forEach((one, i) => {
        const record = { key: `${key}:${i}`, rev: i + 2, at };
        at += one.secs * 1000;
        if (one.text != null) {
            message++;
            items.push({ ...record, kind: "text", text: one.text });
        } else if (one.plan != null) {
            items.push({ ...record, kind: "plan", plan: one.plan.map(([text, status]) => ({ text, status })) });
        } else {
            const done = over || i < did.length - 1;
            const tool = { name: "Bash", family: "command" as const, ...one.call, done };
            items.push({ ...record, kind: "tool", msgid: `${key}:${message}`, tool });
        }
    });
    return { key, rev: items.length, start, end: over ? at : undefined, ended: over, items };
}

const ready = (turns: ConvTurn[]): ConversationState => ({
    ...emptyConversation("ready"),
    rev: 100,
    session: { title: say("The shop", "La boutique"), format: "claude" },
    turns,
});

const BigTurns = 30;
const BigRecords = 400;
const repeated = (count: number): Did[] => Array.from({ length: count }, (_, i) => Long[i % Long.length]);
const bigBefore = Array.from({ length: BigTurns }, (_, i) =>
    turnOf(`big-${i}`, say("And the next page?", "Et la page suivante ?"), repeated(60), true)
);
// As many records as the timeline keeps of a turn.
const BigScript = repeated(1999);
const bigTurn = turnOf("big-last", say("Now all the rest.", "Maintenant tout le reste."), BigScript, true);

// As the store holds it: a record that comes leaves the objects of the ones before it alone.
function bigState(records: number): ConversationState {
    const items = bigTurn.items.slice(0, records + 1);
    return ready([...bigBefore, { ...bigTurn, rev: records, ended: false, end: undefined, items }]);
}

type FrameSpec = { name: string; ask?: string; did: Did[]; at: number; over?: boolean };

const frames: FrameSpec[] = [
    {
        name: "ask",
        ask: say(
            "Why does the cart ask me for the address again at each order?",
            "Pourquoi le panier me redemande l'adresse à chaque commande ?"
        ),
        did: Ask,
        at: Ask.length,
        over: true,
    },
    {
        name: "live",
        ask: say(
            "The cart total is wrong when there is a discount, can you fix it? And by the way, do we handle stacked discounts?",
            "Le total du panier est faux quand il y a une remise, tu peux corriger ? Et au passage, on gère les remises cumulées ?"
        ),
        did: [...Live, ...Ask.slice(-1)],
        at: Live.length,
    },
    {
        name: "long",
        ask: say(
            "Can you finish the page of the prices and open the pull request?",
            "Peux-tu finir la page des prix et ouvrir la PR ?"
        ),
        did: Long,
        at: Long.length,
        over: true,
    },
    {
        name: "plan",
        ask: say("Add the export of the orders as CSV.", "Ajoute l'export des commandes en CSV."),
        did: [...Plan, planAt(5), says("The export is there.", "L'export est en place.")],
        at: Plan.length,
    },
    { name: "big", did: BigScript, at: BigRecords },
];

function Frame({ spec }: { spec: FrameSpec }) {
    const [records, setRecords] = useState(Records > 0 ? Math.min(Records, spec.did.length) : spec.at);
    const [over, setOver] = useState(Records > 0 ? false : spec.over === true);
    const state =
        spec.name === "big"
            ? bigState(records)
            : ready([turnOf(spec.name, spec.ask, spec.did.slice(0, records), over)]);
    const agent: AgentStateInfo = {
        blockid: "preview-words",
        version: 1,
        state: over ? "idle" : "working",
        since: Now,
    };
    const next = () => (records < spec.did.length ? setRecords(records + 1) : setOver(true));
    return (
        <div className="flex flex-col gap-1">
            <div className="flex items-center gap-2 text-11 text-muted">
                {spec.name}
                <MoltenButton variant="secondary" size="sm" onClick={next} data-testid={`words-next-${spec.name}`}>
                    Next record
                </MoltenButton>
            </div>
            <div
                className="flex overflow-hidden rounded-6 border border-border bg-surface-1"
                style={{ width: Width, height: Height }}
                data-testid={`words-frame-${spec.name}`}
            >
                <ConversationView state={state} agent={agent} blockId="preview-words" />
            </div>
        </div>
    );
}

export function ConversationWordsPreview() {
    return (
        <div className="flex flex-col gap-6 p-4" data-testid="conversation-words-preview">
            {frames
                .filter((frame) => (Only ? Only === frame.name : frame.name !== "big"))
                .map((frame) => (
                    <Frame key={frame.name} spec={frame} />
                ))}
        </div>
    );
}
