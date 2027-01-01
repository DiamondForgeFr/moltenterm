// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The agents at work of a conversation (#3211) on invented data, in the states of the validated mockup: the real conversation
// host with its message field, whose foot holds the agents element beside Context, and next to it the companion's own Agents
// block on the same agents. A click on the element asks the block beside it, as the app asks the companion it opened. There is no
// backend: nothing is typed anywhere, and no failure is kept as seen.
// ?frame=<name> shows one frame alone, ?lang=fr the French, ?theme=light the light theme, ?width=N the conversation's width (400
// for the narrow one), ?height=N its height, and ?block=0 leaves the companion's block out.

import { globalStore } from "@/app/store/jotaiStore";
import { atom, PrimitiveAtom, Provider } from "jotai";
import { useEffect, useRef, useState } from "react";
import type { AgentStateInfo } from "../../moltenterm-shell/agent-state-model";
import { AgentStates } from "../../moltenterm-shell/agent-state-store";
import { requestBlock } from "../../moltenterm-shell/companion/companion-block-request";
import type { CompanionSubagent, CompanionView } from "../../moltenterm-shell/companion/companion-model";
import { CompanionWork } from "../../moltenterm-shell/companion/companion-work";
import type { MentionAgents } from "../../moltenterm-shell/conversation/composer/composer-agents";
import { crew } from "../../moltenterm-shell/conversation/composer/composer-agents-fixture";
import type { ComposerDeps } from "../../moltenterm-shell/conversation/composer/composer-model";
import { factsOf, setComposerDeps } from "../../moltenterm-shell/conversation/composer/composer-window";
import { ConversationHostView } from "../../moltenterm-shell/conversation/conversation-host";
import {
    ConversationState,
    ConvItem,
    ConvTurn,
    emptyConversation,
} from "../../moltenterm-shell/conversation/conversation-model";
import { I18nModel } from "../../moltenterm-shell/i18n/i18n";

import "../../moltenterm-shell/companion/companion-dashboard.css";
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

const Width = Number(query.get("width")) || 600;
const Height = Number(query.get("height")) || 400;
const Only = query.get("frame");
const ShowsBlock = query.get("block") !== "0";

const Now = Date.now();
const Min = 60_000;
const sec = (n: number) => Now - Min + n * 1000;

let nextKey = 0;
function item(kind: ConvItem["kind"], extra: Partial<ConvItem>): ConvItem {
    nextKey += 1;
    return { key: `o${nextKey * 100}`, rev: nextKey, kind, ...extra };
}

// One step, in progress while the agent works, done with its answer once it ended.
function conversation(subagents: CompanionSubagent[], atWork: boolean): ConversationState {
    const items = [
        item("user", {
            at: sec(0),
            text: say(
                "The cart total is wrong with a promo code. Can you fix it and add a test?",
                "Le total du panier est faux avec un code promo. Tu peux corriger et ajouter un test ?"
            ),
        }),
        item("text", {
            at: sec(2),
            text: say(
                "I'll start with how the total is computed.",
                "Je commence par voir comment le total est calculé."
            ),
        }),
        item("tool", {
            at: sec(4),
            tool: { done: true, name: "Edit", family: "edit", target: "src/cart/total.ts", added: 2, removed: 3 },
        }),
    ];
    if (atWork) {
        items.push(
            item("tool", {
                at: sec(9),
                tool: { done: false, name: "Bash", family: "command", target: "npm test -- cart" },
            })
        );
    } else {
        items.push(
            item("text", {
                at: sec(30),
                text: say(
                    "The total now applies the promo code last: the cart, the payment and the invoice show the same amount.",
                    "Le total applique maintenant le code promo en dernier : le panier, le paiement et la facture affichent le même montant."
                ),
            })
        );
    }
    const turn: ConvTurn = {
        key: items[0].key,
        rev: items[items.length - 1].rev,
        start: sec(0),
        items,
        ...(atWork ? {} : { ended: true, end: sec(31) }),
    };
    return {
        ...emptyConversation("ready"),
        rev: 100,
        session: { title: say("Fix the cart total", "Corriger le total du panier"), format: "claude" },
        turns: [turn],
        context: { percent: 72 },
        subagents,
    };
}

function agentOn(
    ticket: number,
    title: string,
    kind: string,
    minutes: number,
    more: Partial<CompanionSubagent> = {}
): CompanionSubagent {
    return {
        id: `sub-${ticket}`,
        agentid: `agent-${ticket}`,
        description: `#${ticket} ${title}`,
        kind,
        model: "claude-opus-5-6",
        background: true,
        state: "running",
        started: Now - minutes * Min,
        ...more,
    };
}

const Payment = agentOn(214, say("Payment by card", "Paiement par carte"), "sf-build", 18);
const Invoice = agentOn(209, say("Tests of the invoice", "Tests de la facture"), "sf-build", 26, {
    waiting: true,
    jobs: [{ kind: "vitest", since: Now - 4 * Min }],
});
const Mockup = agentOn(221, say("Mockup of the cart on a phone", "Maquette du panier sur mobile"), "sf-plan", 7);
const Study = agentOn(226, say("Study: three search engines", "Étude : trois moteurs de recherche"), "sf-plan", 3);
const Pickup = agentOn(217, say("Delivery to a pick-up point", "Livraison en point relais"), "sf-build", 12);
const Rounding = agentOn(203, say("Rounding of the prices", "Arrondi des prix"), "sf-fix", 30, {
    state: "failed",
    ended: Now - 2 * Min,
});
const Export = agentOn(198, say("Export of the orders", "Export des commandes"), "sf-build", 50, {
    state: "done",
    ended: Now - 9 * Min,
});
const Wishes = agentOn(201, say("Shared wish lists", "Listes d'envies partagées"), "sf-build", 70, {
    state: "stopped",
    ended: Now - 31 * Min,
});

const AtWork = [Payment, Invoice, Mockup, Study];
const Ended = [Rounding, Export, Wishes];
const Dozen = [
    ...AtWork,
    Pickup,
    ...Array.from({ length: 7 }, (_, i) =>
        agentOn(230 + i, say(`Page ${i + 1} of the catalogue`, `Page ${i + 1} du catalogue`), "sf-edit", 2 + i)
    ),
];

type Frame = {
    name: string;
    subagents: CompanionSubagent[];
    // The sub-agents that asked the developer.
    asking?: CompanionSubagent[];
    // The main agent at work, its turn over with agents still running, or at rest.
    agent?: "working" | "background" | "idle";
};

const frames: Frame[] = [
    { name: "none", subagents: [] },
    { name: "one", subagents: [Payment] },
    { name: "work", subagents: AtWork },
    { name: "asking", subagents: [...AtWork, Pickup, Export, Wishes], asking: [Pickup] },
    { name: "failed", subagents: [...AtWork, ...Ended] },
    { name: "failed-only", subagents: [Rounding], agent: "idle" },
    { name: "both", subagents: [...AtWork, Pickup, ...Ended], asking: [Pickup] },
    { name: "dozen", subagents: [...Dozen, Rounding], asking: [Pickup] },
    { name: "background", subagents: AtWork, agent: "background" },
    { name: "finished", subagents: [Export, Wishes], agent: "idle" },
];

const blockOf = (frame: Frame) => `preview-agents-${frame.name}`;

function infoOf(frame: Frame): AgentStateInfo {
    const running = frame.subagents.filter((sub) => sub.state === "running").length;
    return {
        blockid: blockOf(frame),
        version: 1,
        agent: "claude",
        agentname: "Claude Code",
        firstname: "Jules",
        state: frame.agent === "idle" ? "idle" : "working",
        background: frame.agent === "background" || undefined,
        since: frame.agent === "background" ? Now - 27_000 : sec(0),
        started: Now - 3 * 60 * Min,
        hooked: true,
        subagents: running || undefined,
        asking: frame.asking?.map((sub) => sub.agentid),
        message: frame.agent === "background" ? `${running} sub-agents at work` : undefined,
        messagetext:
            frame.agent === "background"
                ? { code: "agentState.subagents", vars: { count: String(running) } }
                : undefined,
    };
}

const shown = frames.filter((frame) => !Only || Only === frame.name);

globalStore.set(AgentStates.getInstance().dataAtom, {
    states: Object.fromEntries(shown.map((frame) => [blockOf(frame), infoOf(frame)])),
    versions: Object.fromEntries(shown.map((frame) => [blockOf(frame), 1])),
});

setComposerDeps((blockId): ComposerDeps => {
    const info = infoOf(frames.find((frame) => blockOf(frame) === blockId));
    return {
        facts: atom(factsOf(info)),
        send: () => new Promise(() => {}),
        interrupt: () => new Promise(() => {}),
        now: () => Date.now(),
        after: () => () => {},
        gotoTerminal: () => {},
        request: atom(null),
        answer: () => new Promise(() => {}),
        watch: () => () => {},
        atWork: { agent: atom(info), seen: atom(null), show: () => requestBlock(blockId, "agents") },
        attach: {
            agents: atom(crew()) as PrimitiveAtom<MentionAgents>,
            measure: () => 0,
            stage: async () => ({ result: "refused" }),
            drop: async () => {},
            listFiles: async () => ({ result: "ok", files: [] }),
            listCommands: async () => ({ result: "ok", commands: [] }),
            capturePage: async () => ({ reason: "nopage" }),
        },
    };
});

function BlockOf({ frame }: { frame: Frame }) {
    const flowRef = useRef<HTMLDivElement>(null);
    const view = {
        blockid: blockOf(frame),
        version: 1,
        status: "live",
        agent: "claude",
        agentname: "Claude Code",
        session: { path: "/work/sessions/s1.jsonl", started: Now - 60 * Min },
        subagents: frame.subagents,
    } as CompanionView;
    return (
        <div
            className="df-tile-room shrink-0 self-start overflow-y-auto rounded-6 border border-border py-6"
            style={{ width: 440, maxHeight: Height }}
            data-testid={`agents-block-${frame.name}`}
        >
            <div ref={flowRef}>
                <CompanionWork
                    view={view}
                    agentState={infoOf(frame)}
                    dir=""
                    now={Now}
                    showTasks={false}
                    flowRef={flowRef}
                    lead="Jules"
                />
            </div>
        </div>
    );
}

function FrameView({ frame }: { frame: Frame }) {
    const blockId = blockOf(frame);
    const [state] = useState(() => conversation(frame.subagents, (frame.agent ?? "working") === "working"));
    return (
        <div className="flex flex-col gap-1">
            <div className="text-11 text-muted">{frame.name}</div>
            <div className="flex gap-6">
                <div
                    className="relative flex shrink-0 flex-col overflow-hidden rounded-6 border border-border bg-surface-1"
                    style={{ width: Width, height: Height }}
                    data-testid={`agents-frame-${frame.name}`}
                >
                    <ConversationHostView blockId={blockId} state={state} />
                </div>
                {ShowsBlock ? <BlockOf frame={frame} /> : null}
            </div>
        </div>
    );
}

export function ConversationAgentsPreview() {
    const [fonts, setFonts] = useState(false);
    useEffect(() => {
        void document.fonts.ready.then(() => setFonts(true));
    }, []);
    if (!fonts) {
        return null;
    }
    return (
        <Provider store={globalStore}>
            <div className="flex flex-col gap-6 p-4" data-testid="conversation-agents-preview">
                {shown.map((frame) => (
                    <FrameView key={frame.name} frame={frame} />
                ))}
            </div>
        </Provider>
    );
}
