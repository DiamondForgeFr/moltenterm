// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The conversation of a Codex session (FR-CONV-004, #3071) on an invented session: the same host, list and field as Claude Code's
// (conversation-composer.preview.tsx), with what the Codex adapter gives it: its own tools (exec_command, apply_patch, the plan
// of update_plan, request_user_input), its model and the share of its context window from its transcript. Five frames: the agent
// at work, a turn finished, a permission request held for the view (counting down from the 12 s of Codex's hook), a question
// of Codex's own (which only its terminal can answer: the field gives way to the question as the record holds it, whole, and the
// line that says where to answer), and the field in the state it stays in for Codex: read-only, with
// its words and the way to the terminal, because every check of the write path has no source of truth for Codex's terminal yet.
// There is no backend: the agent's state and the gate's request are set by hand, and nothing is typed anywhere.
// ?frame=<name> shows one frame alone, ?lang=fr the French, ?theme=light the light theme, ?width=N the width (360 for the
// narrow one) and ?height=N the height.

import { globalStore } from "@/app/store/jotaiStore";
import { atom, Provider } from "jotai";
import { AgentStateInfo } from "../../moltenterm-shell/agent-state-model";
import { AgentStates } from "../../moltenterm-shell/agent-state-store";
import type { PermitRequest } from "../../moltenterm-shell/companion/companion-permit-model";
import { ComposerDeps } from "../../moltenterm-shell/conversation/composer/composer-model";
import { composerOf, factsOf, setComposerDeps } from "../../moltenterm-shell/conversation/composer/composer-window";
import { ConversationHostView } from "../../moltenterm-shell/conversation/conversation-host";
import {
    ConversationState,
    ConvItem,
    ConvToolCall,
    ConvTurn,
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

const Width = Number(query.get("width")) || 760;
const Height = Number(query.get("height")) || 560;
const Only = query.get("frame");

const CodexHookBudgetMs = 12_000;

const T0 = Date.now() - 60_000;
const sec = (n: number) => T0 + n * 1000;

let nextKey = 0;
function item(kind: ConvItem["kind"], extra: Partial<ConvItem> = {}): ConvItem {
    nextKey += 1;
    return { key: `c${nextKey * 100}`, rev: nextKey, kind, ...extra };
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
const ready = (turns: ConvTurn[], percent = 41): ConversationState => ({
    ...emptyConversation("ready"),
    rev: 100,
    session: { title: say("Fix the cart total", "Corriger le total du panier"), format: "codex" },
    context: { percent },
    turns,
});

const ask = () =>
    user(
        say(
            "The cart total is wrong with a promo code. Can you fix it and add a test?",
            "Le total du panier est faux avec un code promo. Tu peux corriger et ajouter un test ?"
        ),
        0
    );

const steps = (): [string, string][] => [
    [say("Find where the total is computed", "Trouver où le total est calculé"), "completed"],
    [say("Apply the promo code after the shipping", "Appliquer le code promo après la livraison"), "completed"],
    [
        say("Add a test for a promo code with free shipping", "Ajouter un test pour un code promo avec livraison"),
        "in_progress",
    ],
    [say("Run the whole suite", "Lancer toute la suite"), "pending"],
];

const atWork = ready([
    turn([
        ask(),
        plan(2, steps()),
        tool(5, { name: "exec_command", family: "command", target: "rg applyPromo src/cart" }),
        tool(21, { name: "apply_patch", family: "edit", target: "src/cart/total.ts", added: 2, removed: 3 }),
        tool(34, { name: "apply_patch", family: "edit", target: "src/cart/total.test.ts", added: 12 }),
        tool(40, { name: "exec_command", family: "command", target: "npm test -- cart", done: false }),
    ]),
]);

const finished = ready([
    turn(
        [
            ask(),
            said(
                say("I'll start with how the total is computed.", "Je commence par voir comment le total est calculé."),
                2
            ),
            tool(4, { name: "exec_command", family: "command", target: "rg applyPromo src/cart" }),
            tool(20, { name: "apply_patch", family: "edit", target: "src/cart/total.ts", added: 2, removed: 3 }),
            tool(34, { name: "exec_command", family: "command", target: "npm test -- cart" }),
            said(
                say(
                    "The total now applies the promo code last, so the cart, the payment and the invoice show the same amount. A test covers a promo code with free shipping.",
                    "Le total applique maintenant le code promo en dernier : le panier, le paiement et la facture affichent le même montant. Un test couvre un code promo avec livraison offerte."
                ),
                50
            ),
        ],
        { ended: true, end: sec(51) }
    ),
]);

const waitsForYou = ready([
    turn([
        ask(),
        said(say("The change is in. I'll run the tests.", "La modification est faite. Je lance les tests."), 4),
        tool(20, { name: "apply_patch", family: "edit", target: "src/cart/total.ts", added: 2, removed: 3 }),
        tool(32, { name: "exec_command", family: "command", target: "npm test -- cart", done: false, approval: true }),
    ]),
]);

const question = say(
    "Can a promo code also give free shipping, or is the free shipping threshold checked on the total before the code is taken off?",
    "Un code promo peut-il aussi offrir la livraison, ou le seuil de livraison offerte se vérifie-t-il sur le total avant que le code soit déduit ?"
);
// What the adapter gives for the question tool: the questions of the call as the record holds them, and no target.
const asksYou = ready([
    turn([
        ask(),
        said(say("I need to know one thing before I go on.", "J'ai besoin d'un renseignement avant de continuer."), 4),
        tool(20, { name: "apply_patch", family: "edit", target: "src/cart/total.ts", added: 2, removed: 3 }),
        tool(30, {
            name: "request_user_input",
            family: "question",
            asked: [{ question }],
            done: false,
            approval: true,
        }),
    ]),
]);

type AgentWord = "idle" | "working" | "waiting";
type Frame = {
    name: string;
    state: ConversationState;
    agent: AgentWord;
    ask?: string;
    request?: (blockId: string) => PermitRequest;
};

const permission = (blockId: string): PermitRequest => ({
    id: `perm-${blockId}`,
    blockid: blockId,
    tool: "Bash",
    toolinput: { command: "npm test -- cart" },
    cwd: "/work/demo-shop",
    at: Date.now(),
    state: "held",
    // Codex's hook may wait 12 s for an answer (its trust fixes the budget), so the card counts down from there: the limit is
    // the request's own, which the gate computes from the hook's budget.
    deadline: Date.now() + CodexHookBudgetMs,
});

const frames: Frame[] = [
    { name: "work", state: atWork, agent: "working" },
    { name: "done", state: finished, agent: "idle" },
    {
        name: "permission",
        state: waitsForYou,
        agent: "waiting",
        ask: "Allow npm test -- cart?",
        request: permission,
    },
    { name: "question", state: asksYou, agent: "waiting", ask: question },
    { name: "field", state: ready(finished.turns, 38), agent: "idle" },
];

const blockOf = (frame: Frame) => `preview-codex-${frame.name}`;
const infoOf = (frame: Frame): AgentStateInfo => ({
    blockid: blockOf(frame),
    version: 1,
    agent: "codex",
    agentname: "Codex",
    firstname: "Jules",
    state: frame.agent,
    since: sec(36),
    started: sec(-120),
    hooked: true,
    message: frame.ask,
    modelname: "gpt-5.5",
});

const shown = frames.filter((frame) => !Only || Only === frame.name);

globalStore.set(AgentStates.getInstance().dataAtom, {
    states: Object.fromEntries(shown.map((frame) => [blockOf(frame), infoOf(frame)])),
    versions: Object.fromEntries(shown.map((frame) => [blockOf(frame), 1])),
});

// Nothing is typed anywhere here: the calls never answer. The field's facts are the real ones, which the compatibility matrix
// gives for Codex: its terminal takes nothing from here.
setComposerDeps((blockId): ComposerDeps => {
    const frame = frames.find((f) => blockOf(f) === blockId);
    const request = atom(frame.request?.(blockId) ?? (null as PermitRequest));
    if (frame.request != null) {
        // A real request goes back to the terminal after its 12 s; the page keeps asking, so the frame stays on the card.
        globalThis.setInterval(() => globalStore.set(request, frame.request(blockId)), CodexHookBudgetMs - 2_000);
    }
    return {
        facts: atom(factsOf(infoOf(frame))),
        send: () => new Promise(() => {}),
        interrupt: () => new Promise(() => {}),
        now: () => Date.now(),
        after: () => () => {},
        gotoTerminal: () => {},
        request,
        answer: () => new Promise(() => {}),
        watch: () => () => {},
    };
});

const seeded = new Set<string>();

function Frame({ frame }: { frame: Frame }) {
    const blockId = blockOf(frame);
    if (!seeded.has(blockId)) {
        seeded.add(blockId);
        composerOf(blockId);
    }
    return (
        <div className="flex flex-col gap-1">
            <div className="text-11 text-muted">{frame.name}</div>
            <div
                className="relative flex flex-col overflow-hidden rounded-6 border border-border bg-surface-1"
                style={{ width: Width, height: Height }}
                data-testid={`codex-frame-${frame.name}`}
            >
                <ConversationHostView blockId={blockId} state={frame.state} earlier={NoEarlier} />
            </div>
        </div>
    );
}

export function ConversationCodexPreview() {
    return (
        <Provider store={globalStore}>
            <div className="flex flex-col gap-6 p-4" data-testid="conversation-codex-preview">
                {shown.map((frame) => (
                    <Frame key={frame.name} frame={frame} />
                ))}
            </div>
        </Provider>
    );
}
