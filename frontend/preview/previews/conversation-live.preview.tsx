// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The agent's live screen in the message field's place (FR-CONV-011, #3221): the real stage, layer, conversation and field over
// a real xterm terminal, on which invented agent screens are drawn. Nothing runs behind it: what the keys say is written under
// the panel (data-testid "live-typed"), and Enter or Escape bring the agent's prompt back.
// ?screen=menu, signin, trust, tall, plain (a screen of no known kind), wide or prompt; ?w=N and ?h=N the panel; ?theme=light;
// ?late=1 reads the session a moment after the conversation comes in front; ?lang=fr; ?ground=light gives the light theme a light terminal. The buttons under the panel change the screen.

import { registerBlockComponentModel, unregisterBlockComponentModel } from "@/app/store/global";
import { globalStore } from "@/app/store/jotaiStore";
import { Terminal } from "@xterm/xterm";
import { atom, type PrimitiveAtom, Provider, useAtomValue } from "jotai";
import { useEffect, useMemo, useRef, useState } from "react";
import "../../app/block/block.scss";
import "../../app/view/term/term.scss";
import "../../app/view/term/xterm.css";
import { type ComposerFacts, NoGate } from "../../moltenterm-shell/conversation/composer/composer-model";
import { composerOf, setComposerDeps } from "../../moltenterm-shell/conversation/composer/composer-window";
import { ConversationHostView } from "../../moltenterm-shell/conversation/conversation-host";
import {
    ConversationLayerView,
    TermStageView,
    useLookChanges,
    useTermKeyboard,
} from "../../moltenterm-shell/conversation/conversation-layer";
import { type ConversationState, emptyConversation } from "../../moltenterm-shell/conversation/conversation-model";
import { holdLiveTerm, liveShownAtom } from "../../moltenterm-shell/conversation/live/live-term";
import { focusConversation } from "../../moltenterm-shell/conversation/look-focus";
import { type Look, runKey } from "../../moltenterm-shell/conversation/look-model";
import { leavingLook } from "../../moltenterm-shell/conversation/look-pour";
import { PourCanvas, PourGround } from "../../moltenterm-shell/conversation/look-pour-view";
import { LookStore, windowLookSources } from "../../moltenterm-shell/conversation/look-store";
import { LookSwitch, useLook } from "../../moltenterm-shell/conversation/look-switch";
import { I18nModel } from "../../moltenterm-shell/i18n/i18n";
import "../../moltenterm-shell/molten-button.css";
import "../../moltenterm-shell/moltenterm-shell.css";
import { MoltenButton } from "../../moltenterm-shell/suite/button";
import "../../moltenterm-shell/suite/button.css";

const query = new URLSearchParams(globalThis.location?.search);
const Light = query.get("theme") === "light";
const LightGround = Light && query.get("ground") === "light";
if (Light) {
    globalThis.document?.documentElement.classList.add("mt-light", "df-light");
}
const language = query.get("lang");
if (language) {
    I18nModel.getInstance().setLanguageSetting(language);
}
const say = (en: string, fr: string) => (language === "fr" ? fr : en);
const Width = Number(query.get("w")) || 900;
const Late = query.get("late") === "1";
const Height = Number(query.get("h")) || 640;
const BlockId = "preview-live";

const Dim = "\x1b[2m";
const On = "\x1b[38;5;214m";
const Off = "\x1b[0m";

type Draw = (cols: number) => string[];
const rule = (cols: number) => `${Dim}${"─".repeat(cols)}${Off}`;
const past: Draw = () => [
    "> Is the cart total right with a promo code?",
    "",
    "⏺ Yes: the promo code is applied last now.",
    "",
];
const Screens: Record<string, Draw> = {
    prompt: (cols) => [...past(cols), rule(cols), "❯ ", rule(cols), `${Dim}  ? for shortcuts${Off}`],
    menu: (cols) => [
        ...past(cols),
        rule(cols),
        "  Select model",
        "",
        `${On}❯ 1. Default (recommended)   Opus 5.6${Off}`,
        "  2. Sonnet                  Everyday tasks",
        "  3. Haiku                   Quick answers",
        "",
        `${Dim}  Enter to confirm · Esc to cancel${Off}`,
    ],
    signin: (cols) => [
        rule(cols),
        "  Select login method:",
        "",
        `${On}❯ 1. Account with a subscription${Off}`,
        "  2. Account billed by use",
        "",
        `${Dim}  Esc to cancel${Off}`,
    ],
    trust: (cols) => [
        rule(cols),
        "  Accessing workspace:",
        "",
        "  /work/demo-shop",
        "",
        "  Quick safety check: is this a project you trust?",
        "",
        `${On}❯ 1. Yes, I trust this folder${Off}`,
        "  2. No, exit",
        "",
        `${Dim}  Enter to confirm · Esc to cancel${Off}`,
    ],
    tall: (cols) => [
        rule(cols),
        "  Settings",
        "",
        `${On}❯ Setting 1                  on${Off}`,
        ...Array.from({ length: 22 }, (_, n) => `  Setting ${n + 2}`.padEnd(29) + "off"),
        "",
        `${Dim}  Enter to select · Esc to close${Off}`,
    ],
    wide: (cols) => [
        rule(cols),
        "  Differences",
        "",
        `${On}❯ src/cart/total.ts${Off}`.padEnd(Math.max(40, cols - 4)) + "+2 -3",
        "",
        `${Dim}  ↑/↓ to navigate · Esc to close${Off}`,
    ],
    // A menu with two levels: Escape leaves its search box, and the menu stays, a little narrower.
    search: (cols) => [
        rule(cols),
        "  Settings  Config",
        "",
        "  ⌕ Search settings...",
        "  Auto-compact        true",
        "",
        `${Dim}  Type to filter · Esc to close${Off}`,
    ],
    levels: (cols) => [
        rule(cols),
        "  Settings  Config",
        "",
        `${On}❯ Auto-compact     true${Off}`,
        "  Tips             true",
        "",
        `${Dim}  Esc to close${Off}`,
    ],
    plain: (cols) => [
        ...past(cols),
        "  The agent wrote this screen in a way nothing here knows.",
        "",
        "  Press y to go on.",
    ],
};

const facts = atom({
    agent: "claude",
    name: "Jules",
    working: false,
    waiting: query.get("screen") === "plain",
    run: "claude|1",
}) as PrimitiveAtom<ComposerFacts>;

setComposerDeps(() => ({
    facts,
    send: async () => ({ result: "sent", message: "", kind: "menu" }),
    interrupt: () => new Promise(() => {}),
    now: () => Date.now(),
    after: (ms, run) => {
        const handle = setTimeout(run, ms);
        return () => clearTimeout(handle);
    },
    gotoTerminal: () => {},
    ...NoGate,
}));

const chosenAtom = atom("conversation") as PrimitiveAtom<Look>;
const looks = LookStore.getInstance();
looks.sources = {
    ...windowLookSources,
    previewAtom: atom(true),
    openAsAtom: atom([] as string[]),
    chosenAtom: () => chosenAtom,
    connectionAtom: () => atom(""),
    runKeyAtom: () => atom(runKey({ agent: "claude", started: 1, hooked: true })),
    activityAtom: () => atom(""),
    forget: undefined,
};
looks.deps = {
    call: async () => ({ blockid: BlockId, status: "available" }),
    subscribe: () => () => {},
    // The look comes back a moment later, as it does from wavesrv.
    write: async (_, look) => {
        await Promise.resolve();
        globalStore.set(chosenAtom, look);
    },
    subscribeClose: () => () => {},
};

const Started = Date.now() - 120_000;
const Conversation: ConversationState = {
    ...emptyConversation("ready"),
    rev: 1,
    session: { title: say("Fix the cart total", "Corriger le total du panier"), format: "claude" },
    context: { percent: 38 },
    turns: [
        {
            key: "o1",
            rev: 2,
            start: Started,
            end: Started + 60_000,
            ended: true,
            items: [
                {
                    key: "o1",
                    rev: 1,
                    kind: "user",
                    at: Started,
                    text: say(
                        "Is the cart total right with a promo code?",
                        "Le total du panier est-il juste avec un code promo ?"
                    ),
                },
                {
                    key: "o2",
                    rev: 2,
                    kind: "text",
                    at: Started + 50_000,
                    text: say(
                        "Yes: the promo code is applied last now, so the cart and the invoice show the same amount.",
                        "Oui : le code promo est maintenant appliqué en dernier, le panier et la facture affichent le même montant."
                    ),
                },
            ],
        },
    ],
};

// The conversation after the agent wrote n lines more.
function written(n: number): ConversationState {
    if (n === 0) {
        return Conversation;
    }
    const line = say("One more line of the answer, as it is written.", "Une ligne de plus dans la réponse, à mesure.");
    const [turn] = Conversation.turns;
    const text = Array.from({ length: n }, () => line).join("\n\n");
    const items = [...turn.items, { ...turn.items[1], key: "o3", rev: 2 + n, text }];
    return { ...Conversation, rev: 1 + n, turns: [{ ...turn, rev: 2 + n, items }] };
}

const TermBackground = { bg: LightGround ? "var(--mt-surface-1)" : "var(--mt-surface-term)" } as MetaType;
const typedAtom = atom("") as PrimitiveAtom<string>;

let drawn = "";

function drawScreen(terminal: Terminal, name: string) {
    drawn = name;
    const lines = (Screens[name] ?? Screens.prompt)(terminal.cols);
    terminal.write(`\x1b[2J\x1b[H${lines.join("\r\n")}`);
}

export function ConversationLivePreview() {
    const element = useRef<HTMLDivElement>(null);
    const term = useRef<Terminal>(null);
    const [size, setSize] = useState("");
    const [lines, setLines] = useState(0);
    const live = useAtomValue(liveShownAtom(BlockId), { store: globalStore });
    const look = useLook(BlockId);
    const [read, setRead] = useState(!Late);
    const conversation = useMemo(() => (read ? written(lines) : emptyConversation("loading")), [read, lines]);
    useEffect(() => {
        if (!Late || look.displayed !== "conversation") {
            return;
        }
        const reads = setTimeout(() => setRead(true), 250);
        return () => {
            clearTimeout(reads);
            setRead(false);
        };
    }, [look.displayed]);
    const { pour } = useLookChanges(BlockId, look.displayed);
    const keyboard = useTermKeyboard(BlockId, element);
    const typed = useAtomValue(typedAtom, { store: globalStore });
    useEffect(() => {
        const terminal = new Terminal({
            fontFamily: "Hack",
            fontSize: 12,
            allowTransparency: true,
            theme: {
                background: "#00000000",
                foreground: LightGround ? "#33302c" : "#e9e3da",
                cursor: "#00000000",
            },
        });
        terminal.open(element.current);
        const cell = element.current.querySelector(".xterm-screen").getBoundingClientRect();
        const cols = Math.floor((element.current.clientWidth - 12) / (cell.width / terminal.cols));
        const rows = Math.floor(element.current.clientHeight / (cell.height / terminal.rows));
        terminal.resize(cols, rows);
        setSize(`${cols}x${rows}`);
        term.current = terminal;
        terminal.onResize((next) => setSize(`${next.cols}x${next.rows}`));
        terminal.onData((data) => {
            globalStore.set(typedAtom, globalStore.get(typedAtom) + JSON.stringify(data).slice(1, -1));
            if (data === "\x1b" || data === "\r") {
                drawScreen(terminal, drawn === "search" ? "levels" : "prompt");
            }
        });
        const letGo = holdLiveTerm(BlockId, { terminal, connectElem: element.current });
        const giveFocus = () => {
            if (!focusConversation(BlockId)) {
                terminal.focus();
            }
            return true;
        };
        registerBlockComponentModel(BlockId, {
            viewModel: { giveFocus, blockBg: atom(TermBackground) },
        } as unknown as BlockComponentModel);
        drawScreen(terminal, query.get("screen") ?? "menu");
        composerOf(BlockId).edit(say("And the shipping?", "Et la livraison ?"));
        return () => {
            letGo();
            unregisterBlockComponentModel(BlockId);
            terminal.dispose();
        };
    }, []);
    return (
        <Provider store={globalStore}>
            <div className="flex flex-col gap-3 p-4" data-testid="conversation-live-preview">
                <div
                    className="block block-frame-default block-focused"
                    style={{ width: Width, height: Height }}
                    data-testid="live-panel"
                >
                    <div className="block-mask" />
                    <div className="block-frame-default-inner">
                        <div className="block-frame-default-body flex min-h-0 grow flex-col">
                            <div className="view-term term-mode-term">
                                <TermStageView
                                    covered={look.displayed === "conversation"}
                                    live={live}
                                    pour={pour}
                                    ground={<PourGround blockId={BlockId} leaving={leavingLook(pour) === "terminal"} />}
                                    canvas={<PourCanvas blockId={BlockId} pour={pour} />}
                                    connectRef={element}
                                    keyboard={keyboard}
                                    testId="live-terminal"
                                >
                                    <ConversationLayerView
                                        displayed={look.displayed}
                                        showing={size !== ""}
                                        leaving={leavingLook(pour) === "conversation"}
                                        blockId={BlockId}
                                        banner={null}
                                        onRefuse={() => {}}
                                        onChoose={() => {}}
                                        onRetry={() => {}}
                                        onDismiss={() => {}}
                                    >
                                        <ConversationHostView blockId={BlockId} state={conversation} />
                                    </ConversationLayerView>
                                </TermStageView>
                            </div>
                        </div>
                    </div>
                </div>
                <div className="flex flex-wrap items-center gap-2 text-12 text-secondary">
                    <LookSwitch blockId={BlockId} />
                    {Object.keys(Screens).map((name) => (
                        <MoltenButton
                            key={name}
                            type="button"
                            variant="ghost"
                            size="sm"
                            // The keyboard stays where it is, as when the agent changes its own screen.
                            onMouseDown={(e) => e.preventDefault()}
                            onClick={() => drawScreen(term.current, name)}
                            data-testid={`draw-${name}`}
                        >
                            {name}
                        </MoltenButton>
                    ))}
                    <MoltenButton
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => setLines((n) => n + 1)}
                        data-testid="write-line"
                    >
                        write a line
                    </MoltenButton>
                    <MoltenButton
                        size="sm"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => {
                            setRead(false);
                            setTimeout(() => setRead(true), 200);
                        }}
                        data-testid="read-again"
                    >
                        Read the session again
                    </MoltenButton>
                    <span data-testid="live-size">{size}</span>
                    <span data-testid="live-typed">{typed}</span>
                </div>
            </div>
        </Provider>
    );
}
