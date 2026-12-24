// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The look of a terminal that runs an agent (FR-CONV-001, #3068) on invented sessions: the real switch in the header, the
// real layer over the terminal's stage, the real conversation view and the line that says why the terminal is shown. The
// terminal itself is a stand-in with invented lines (the real one needs wavesrv), in the element and the stage the app's own
// terminal view draws, so its size is the one the app gives it.
// ?scene=<name> shows one frame alone: terminal, conversation, waiting, long, searching, unsupported or remote. ?w=N sets the
// width (default 760; 360 shows the narrow header with icons only), ?h=N the height, ?theme=light, ?lang=fr.
// The switch works here: choosing Conversation in a scene that cannot show it keeps the terminal in front and says why.
// Nothing is saved: there is no backend.

import { useState } from "react";
import "../../app/block/block.scss";
import "../../app/view/term/term.scss";
import { ConversationHostView } from "../../moltenterm-shell/conversation/conversation-host";
import { ConversationLayerView, TermStageView } from "../../moltenterm-shell/conversation/conversation-layer";
import {
    ConversationState,
    ConvItem,
    ConvToolCall,
    ConvTurn,
    emptyConversation,
} from "../../moltenterm-shell/conversation/conversation-model";
import { Availability, Look, LookReason, lookState, refusalOf } from "../../moltenterm-shell/conversation/look-model";
import { LookIconsOnlyPx, LookSwitchView } from "../../moltenterm-shell/conversation/look-switch";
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

const Width = Number(query.get("w")) || 760;
const Height = Number(query.get("h")) || 420;
const Only = query.get("scene");

let nextKey = 0;
function item(kind: ConvItem["kind"], extra: Partial<ConvItem> = {}): ConvItem {
    nextKey += 1;
    return { key: `o${nextKey * 100}`, rev: nextKey, kind, ...extra };
}
const tool = (call: Partial<ConvToolCall> & Pick<ConvToolCall, "name" | "family">) =>
    item("tool", { tool: { done: true, ...call } });
const turn = (items: ConvItem[]): ConvTurn => ({ key: items[0].key, rev: items[items.length - 1].rev, items });
const ready = (turns: ConvTurn[]): ConversationState => ({
    ...emptyConversation("ready"),
    rev: 100,
    session: { title: say("Fix the cart total", "Corriger le total du panier"), format: "claude" },
    turns,
});

const question = item("user", {
    text: say(
        "The cart total is wrong with a promo code. Can you fix it and add a test?",
        "Le total du panier est faux avec un code promo. Tu peux corriger et ajouter un test ?"
    ),
});

const atWork = ready([
    turn([
        question,
        item("text", {
            text: say(
                "The promo code is applied before the shipping is added, so the total ignores it. I'll apply it last.",
                "Le code promo est appliqué avant l'ajout de la livraison, donc le total l'ignore. Je l'applique en dernier."
            ),
        }),
        tool({ name: "Edit", family: "edit", target: "src/cart/total.ts", added: 2, removed: 3 }),
        tool({ name: "Edit", family: "edit", target: "src/cart/total.test.ts", added: 12 }),
        tool({ name: "Bash", family: "command", target: "npm test -- cart", done: false }),
    ]),
]);

const waitsForYou = ready([
    turn([
        question,
        tool({ name: "Read", family: "read", target: "src/cart/total.ts" }),
        tool({ name: "Edit", family: "edit", target: "src/cart/total.ts", added: 2, removed: 3 }),
        tool({ name: "Bash", family: "command", target: "npm test -- cart", done: false, approval: true }),
    ]),
]);

// A long session, to scroll in: the place the developer was at must come back with the conversation.
const longSession = ready(
    Array.from({ length: 24 }, (_, n) =>
        turn([
            item("user", {
                text: say(
                    `Question ${n + 1}: what does step ${n + 1} do?`,
                    `Question ${n + 1} : que fait l'étape ${n + 1} ?`
                ),
            }),
            item("text", {
                text: say(
                    `Step ${n + 1} reads the cart, applies the promo code and writes the total back. It is the same for every currency, and the rounding happens last.`,
                    `L'étape ${n + 1} lit le panier, applique le code promo et réécrit le total. C'est la même pour toutes les devises, et l'arrondi se fait en dernier.`
                ),
            }),
        ])
    )
);

const Available: Availability = { blockid: "preview", status: "available" };
const Searching: Availability = {
    blockid: "preview",
    status: "searching",
    message: "MoltenTerm has not found this agent's session yet.",
    messagetext: { code: "conversation.searching" },
    choose: true,
};
const Unsupported: LookReason = refusalOf(
    "This version of the agent writes a session MoltenTerm cannot read (Claude Code 9.9).",
    { code: "conversation.unsupported", vars: { format: "Claude Code 9.9" } }
);

type Scene = {
    name: string;
    title: string;
    chosen: Look;
    availability: Availability;
    refusal?: LookReason;
    remote?: boolean;
    conversation: ConversationState;
};

const Scenes: Scene[] = [
    { name: "terminal", title: "Terminal in front", chosen: "terminal", availability: Available, conversation: atWork },
    {
        name: "conversation",
        title: "Conversation in front, the agent at work",
        chosen: "conversation",
        availability: Available,
        conversation: atWork,
    },
    {
        name: "waiting",
        title: "Conversation in front, a call waits for permission",
        chosen: "conversation",
        availability: Available,
        conversation: waitsForYou,
    },
    {
        name: "long",
        title: "A long session, to scroll in",
        chosen: "conversation",
        availability: Available,
        conversation: longSession,
    },
    {
        name: "searching",
        title: "Conversation chosen, the session is not found",
        chosen: "conversation",
        availability: Searching,
        conversation: atWork,
    },
    {
        name: "unsupported",
        title: "Conversation chosen, the session's format is not read",
        chosen: "conversation",
        availability: Available,
        refusal: Unsupported,
        conversation: atWork,
    },
    {
        name: "remote",
        title: "A remote terminal",
        chosen: "conversation",
        availability: Available,
        remote: true,
        conversation: atWork,
    },
];

const TerminalLines = [
    "● Read(src/cart/total.ts)",
    "● Edit(src/cart/total.ts)",
    "  ⎿ Updated src/cart/total.ts with 2 additions and 3 removals",
    "● Edit(src/cart/total.test.ts)",
    "  ⎿ Updated src/cart/total.test.ts with 12 additions",
    "✻ Running npm test -- cart…",
    "",
    "> ",
];

function SceneFrame({ scene }: { scene: Scene }) {
    const [chosen, setChosen] = useState<Look>(scene.chosen);
    const [refusal, setRefusal] = useState<LookReason>(scene.refusal ?? null);
    const [closed, setClosed] = useState(false);
    const state = lookState({
        preview: true,
        agent: "claude",
        remote: scene.remote === true,
        wanted: chosen,
        availability: scene.availability,
        refusal,
    });
    const iconsOnly = Width < LookIconsOnlyPx;
    const covered = state.displayed === "conversation";
    return (
        <div className="flex flex-col gap-1.5">
            <div className="text-12 text-secondary">{scene.title}</div>
            <div
                className="block block-frame-default block-focused"
                style={{ width: Width, height: Height }}
                data-testid={`look-scene-${scene.name}`}
            >
                <div className="block-frame-default-inner">
                    <div className="block-frame-default-header" data-role="block-header">
                        <div className="block-frame-view-icon">
                            <i className="fa fa-solid fa-terminal" />
                        </div>
                        <div className="block-frame-text">{iconsOnly ? "Ada" : "Ada · shop-web"}</div>
                        <div className="grow" />
                        <div className="block-frame-end-icons">
                            <LookSwitchView
                                state={state}
                                onChoose={(look) => {
                                    setChosen(look);
                                    setClosed(false);
                                }}
                                iconsOnly={iconsOnly}
                            />
                            {["sliders", "xmark"].map((icon) => (
                                <div key={icon} className="wave-iconbutton">
                                    <i className={`fa fa-solid fa-${icon} text-secondary`} />
                                </div>
                            ))}
                        </div>
                    </div>
                    <div className="block-frame-default-body flex min-h-0 grow flex-col">
                        <div className="view-term term-mode-term" data-testid="look-term-view">
                            <TermStageView
                                covered={covered}
                                className="font-mono text-12 text-secondary"
                                testId="look-term-element"
                                terminal={
                                    <div className="flex flex-col">
                                        {TerminalLines.map((line, i) => (
                                            <div key={i} className="whitespace-pre">
                                                {line}
                                            </div>
                                        ))}
                                    </div>
                                }
                            >
                                <ConversationLayerView
                                    displayed={state.displayed}
                                    showing={true}
                                    blockId="preview"
                                    banner={closed ? null : state.banner}
                                    onRefuse={setRefusal}
                                    onChoose={() => console.log("choose the session")}
                                    onRetry={() => {
                                        setRefusal(null);
                                        setClosed(false);
                                    }}
                                    onDismiss={() => setClosed(true)}
                                >
                                    <ConversationHostView
                                        blockId={`preview-${scene.name}`}
                                        state={scene.conversation}
                                    />
                                </ConversationLayerView>
                            </TermStageView>
                        </div>
                    </div>
                </div>
            </div>
        </div>
    );
}

export function TerminalLookPreview() {
    return (
        <div className="flex flex-col gap-6 p-6" data-testid="terminal-look-preview">
            {Scenes.filter((scene) => Only == null || Only === scene.name).map((scene) => (
                <SceneFrame key={scene.name} scene={scene} />
            ))}
        </div>
    );
}
