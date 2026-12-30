// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// A panel that runs an agent (FR-CONV-001, #3068, #3159) on invented sessions: the real bar (the agent's name, its model and
// effort, its state, the switch, the buttons), the real layer over the terminal's stage, the real conversation view with its
// message field, and the line that says why the terminal is shown. The terminal itself is a stand-in with invented lines
// (the real one needs wavesrv), in the element and the stage the app's own terminal view draws, so its size is the one the
// app gives it.
// ?scene=<name> shows one frame alone: terminal, conversation, waiting, idle, permission, error, unusual, codex, long,
// searching, unsupported or remote. ?w=N sets the width (default 760; under 460 the switch shows its icons only), ?h=N the
// height, ?beside=1 stands a plain panel next to it, to compare their backgrounds, ?theme=light, ?lang=fr.
// ?ground=light gives the light theme a light terminal, instead of the dark one of the default terminal theme.
// The switch works here, and pours once the conversation has shown (FR-CONV-008, #3171); choosing Conversation in a scene that
// cannot show it keeps the terminal in front and says why. The model opens its menu with invented choices, which type nothing: there is no backend, and nothing is saved.

import { registerBlockComponentModel, unregisterBlockComponentModel } from "@/app/store/global";
import { globalStore } from "@/app/store/jotaiStore";
import { atom, type PrimitiveAtom, Provider } from "jotai";
import { type CSSProperties, useEffect, useRef, useState } from "react";
import "../../app/block/block.scss";
import "../../app/view/term/term.scss";
import type { AgentStateInfo } from "../../moltenterm-shell/agent-state-model";
import { AgentStates } from "../../moltenterm-shell/agent-state-store";
import type { AgentInputInfo } from "../../moltenterm-shell/command-panel/agent-commands";
import { AgentInputs } from "../../moltenterm-shell/command-panel/agent-input-store";
import type { PermitRequest } from "../../moltenterm-shell/companion/companion-permit-model";
import { factsOf, setComposerDeps } from "../../moltenterm-shell/conversation/composer/composer-window";
import { ConversationHostView } from "../../moltenterm-shell/conversation/conversation-host";
import {
    ConversationLayerView,
    TermStageView,
    useLookChanges,
} from "../../moltenterm-shell/conversation/conversation-layer";
import {
    ConversationState,
    ConvItem,
    ConvToolCall,
    ConvTurn,
    emptyConversation,
} from "../../moltenterm-shell/conversation/conversation-model";
import { focusConversation } from "../../moltenterm-shell/conversation/look-focus";
import { Availability, Look, LookReason, refusalOf } from "../../moltenterm-shell/conversation/look-model";
import { groundLook, leavingLook } from "../../moltenterm-shell/conversation/look-pour";
import { PourCanvas, PourGroundView } from "../../moltenterm-shell/conversation/look-pour-view";
import { LookStore, windowLookSources } from "../../moltenterm-shell/conversation/look-store";
import { useLook } from "../../moltenterm-shell/conversation/look-switch";
import { AgentBarEnd } from "../../moltenterm-shell/header/agent-bar";
import { termGround } from "../../moltenterm-shell/header/agent-ground";
import {
    agentErrorPill,
    pickHeaderPill,
    termContextParts,
    waitingPill,
} from "../../moltenterm-shell/header/header-model";
import {
    MoltenHeaderLead,
    type MoltenHeaderState,
    MoltenHeaderWorking,
} from "../../moltenterm-shell/header/panel-header";
import { I18nModel } from "../../moltenterm-shell/i18n/i18n";
import "../../moltenterm-shell/molten-button.css";
import "../../moltenterm-shell/moltenterm-shell.css";
import { ciVerdictView } from "../../moltenterm-shell/status-bar-model";
import "../../moltenterm-shell/suite/button.css";
import { makeMockNodeModel } from "../mock/mock-node-model";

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
const Height = Number(query.get("h")) || 520;
const Only = query.get("scene");
const Beside = query.get("beside") === "1";

// The scenes start a minute and a half ago, so the clocks of what is still going on read as they would at work.
const T0 = Date.now() - 90_000;
const sec = (n: number) => T0 + n * 1000;

let nextKey = 0;
function item(kind: ConvItem["kind"], extra: Partial<ConvItem> = {}): ConvItem {
    nextKey += 1;
    return { key: `o${nextKey * 100}`, rev: nextKey, kind, ...extra };
}
const tool = (at: number, call: Partial<ConvToolCall> & Pick<ConvToolCall, "name" | "family">) =>
    item("tool", { at: sec(at), tool: { done: true, ...call } });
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
    context: { percent: 38 },
    turns,
});

const question = () =>
    item("user", {
        at: sec(0),
        text: say(
            "The cart total is wrong with a promo code. Can you fix it and add a test?",
            "Le total du panier est faux avec un code promo. Tu peux corriger et ajouter un test ?"
        ),
    });
const firstWords = () =>
    item("text", {
        at: sec(4),
        text: say(
            "The promo code is applied before the shipping is added, so the total ignores it. I'll apply it last.",
            "Le code promo est appliqué avant l'ajout de la livraison, donc le total l'ignore. Je l'applique en dernier."
        ),
    });
const edits = () => [
    tool(20, { name: "Edit", family: "edit", target: "src/cart/total.ts", added: 2, removed: 3 }),
    tool(34, { name: "Edit", family: "edit", target: "src/cart/total.test.ts", added: 12 }),
];

const atWork = () =>
    ready([
        turn([
            question(),
            firstWords(),
            ...edits(),
            tool(60, { name: "Bash", family: "command", target: "npm test -- cart", done: false }),
        ]),
    ]);

const waitsForYou = () =>
    ready([
        turn([
            question(),
            firstWords(),
            ...edits(),
            tool(60, { name: "Bash", family: "command", target: "npm test -- cart", done: false, approval: true }),
        ]),
    ]);

const atRest = () =>
    ready([
        turn(
            [
                question(),
                firstWords(),
                ...edits(),
                item("text", {
                    at: sec(70),
                    text: say(
                        "The total now applies the promo code last, so the cart, the payment and the invoice show the same amount. A test covers a promo code with free shipping.",
                        "Le total applique maintenant le code promo en dernier : le panier, le paiement et la facture affichent le même montant. Un test couvre un code promo avec livraison offerte."
                    ),
                }),
            ],
            { ended: true, end: sec(71) }
        ),
    ]);

// A long session, to scroll in: the place the developer was at must come back with the conversation.
const longSession = () =>
    ready(
        Array.from({ length: 24 }, (_, n) =>
            turn(
                [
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
                ],
                { ended: true }
            )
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
    availability?: Availability;
    refusal?: LookReason;
    connection?: string;
    conversation: () => ConversationState;
    agent?: Partial<AgentStateInfo>;
    bar?: Partial<MoltenHeaderState>;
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
    deadline: Date.now() + 112_000,
});
const Ask = "Claude needs your permission to use Bash";

const Scenes: Scene[] = [
    { name: "terminal", title: "Terminal in front", chosen: "terminal", conversation: atWork },
    {
        name: "conversation",
        title: "Conversation in front, the agent at work",
        chosen: "conversation",
        conversation: atWork,
    },
    {
        name: "waiting",
        title: "Terminal in front, a call waits for permission",
        chosen: "terminal",
        conversation: waitsForYou,
        agent: { state: "waiting", message: Ask },
    },
    {
        name: "permission",
        title: "Conversation in front, a call waits for permission",
        chosen: "conversation",
        conversation: waitsForYou,
        agent: { state: "waiting", message: Ask },
        request: permission,
    },
    {
        name: "idle",
        title: "The agent at rest",
        chosen: "conversation",
        conversation: atRest,
        agent: { state: "idle" },
    },
    {
        name: "error",
        title: "The agent stopped on an error",
        chosen: "conversation",
        conversation: atRest,
        agent: { state: "error", message: "API Error: 529 overloaded" },
    },
    {
        name: "unusual",
        title: "Another computer and a check that failed (another account: ?preview=agent-accounts&surface=header)",
        chosen: "terminal",
        conversation: atWork,
        connection: "dev@build-box",
        bar: {
            remoteConnection: "dev@build-box",
            remoteTitle: say("Connected to dev@build-box", "Connecté à dev@build-box"),
            context: termContextParts({
                folder: "/work/demo-shop",
                projectName: "demo-shop",
                projectTitle: "demo-shop",
                branch: "fix/42-cart-total",
                branchTitle: "fix/42-cart-total",
                marker: null,
                sha: "3f9c2a1d5e7b8c04a6f1d2e3b4c5d6e7f8091a2b",
                ahead: 0,
                dirty: false,
                ci: ciVerdictView("failure"),
                pr: undefined,
            }),
        },
    },
    {
        name: "codex",
        title: "An agent whose model has a list of its own",
        chosen: "terminal",
        conversation: atRest,
        agent: {
            agent: "codex",
            agentname: "Codex",
            firstname: "Ada",
            state: "idle",
            modelname: "gpt-5.6",
            effort: "",
        },
    },
    {
        name: "long",
        title: "A long session, to scroll in",
        chosen: "conversation",
        conversation: longSession,
        agent: { state: "idle" },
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
        refusal: Unsupported,
        conversation: atWork,
    },
    {
        name: "remote",
        title: "A remote terminal",
        chosen: "conversation",
        connection: "dev@build-box",
        conversation: atWork,
        bar: { remoteConnection: "dev@build-box", remoteTitle: "dev@build-box" },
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

const shown = Scenes.filter((scene) => Only == null || Only === scene.name);
const blockOf = (scene: Scene) => `preview-look-${scene.name}`;
const sceneOf = (blockId: string) => Scenes.find((scene) => blockOf(scene) === blockId);
const agentOf = (scene: Scene): AgentStateInfo => ({
    blockid: blockOf(scene),
    version: 1,
    agent: "claude",
    agentname: "Claude Code",
    firstname: "Jules",
    state: "working",
    since: sec(4),
    started: sec(-120),
    hooked: true,
    model: "claude-opus-5-6",
    modelname: "Opus 5.6",
    effort: "high",
    ...scene.agent,
});

globalStore.set(AgentStates.getInstance().dataAtom, {
    states: Object.fromEntries(shown.map((scene) => [blockOf(scene), agentOf(scene)])),
    versions: Object.fromEntries(shown.map((scene) => [blockOf(scene), 1])),
});

const choicesOf = (scene: Scene): AgentInputInfo =>
    agentOf(scene).agent === "claude"
        ? {
              blockid: blockOf(scene),
              agent: "claude",
              effort: "high",
              efforts: ["low", "medium", "high", "xhigh"],
              models: [
                  { id: "opus", label: "Opus (latest)" },
                  { id: "sonnet", label: "Sonnet (latest)" },
                  { id: "haiku", label: "Haiku (latest)" },
              ],
          }
        : { blockid: blockOf(scene), agent: "codex" };
// Nothing answers here: the choices are these, for as long as the page is open.
AgentInputs.getInstance().refresh = async () => {};
for (const scene of shown) {
    AgentInputs.getInstance().infos.set(blockOf(scene), { info: choicesOf(scene), at: Date.now() + 86_400_000 });
}

const chosenAtoms = new Map<string, PrimitiveAtom<Look>>(
    shown.map((scene) => [blockOf(scene), atom(scene.chosen) as PrimitiveAtom<Look>])
);
const looks = LookStore.getInstance();
looks.sources = {
    ...windowLookSources,
    previewAtom: atom(true),
    openAsAtom: atom([] as string[]),
    chosenAtom: (blockId) => chosenAtoms.get(blockId),
    connectionAtom: (blockId) => atom(sceneOf(blockId).connection ?? ""),
    forget: undefined,
};
looks.deps = {
    call: async (_command, data) => {
        const blockId = (data as { blockid: string }).blockid;
        return { ...(sceneOf(blockId).availability ?? Available), blockid: blockId };
    },
    subscribe: () => () => {},
    // The look comes back a moment later, as it does from wavesrv.
    write: async (blockId, look) => {
        await Promise.resolve();
        globalStore.set(chosenAtoms.get(blockId), look);
    },
    subscribeClose: () => () => {},
};

setComposerDeps((blockId) => ({
    facts: atom(factsOf(agentOf(sceneOf(blockId)))),
    send: () => new Promise(() => {}),
    interrupt: () => new Promise(() => {}),
    now: () => Date.now(),
    after: () => () => {},
    gotoTerminal: () => {},
    request: atom(sceneOf(blockId).request?.(blockId) ?? (null as PermitRequest)),
    answer: () => new Promise(() => {}),
    watch: () => () => {},
    attach: {
        stage: () => new Promise(() => {}),
        drop: async () => {},
        listFiles: async () => ({ result: "ok", files: [] }),
        listCommands: async () => ({ result: "ok", commands: [] }),
        capturePage: async () => ({ reason: "nopage" }),
    },
}));

function barOf(scene: Scene): MoltenHeaderState {
    const agent = agentOf(scene);
    return {
        blockId: blockOf(scene),
        title: agent.firstname,
        lockedFor: "",
        lockedName: "",
        local: scene.connection == null,
        remoteConnection: "",
        remoteTitle: "",
        context: [],
        agentBar: true,
        agent,
        project: "demo-shop",
        branch: "fix/42-cart-total",
        pill: pickHeaderPill([waitingPill(agent), agentErrorPill(agent)]),
        working: agent.state === "working",
        termHeader: true,
        preview: false,
        openConnection: () => {},
        ...scene.bar,
    };
}

const LightTerminal = query.get("theme") === "light" && query.get("ground") === "light";
const DarkTerminal = query.get("theme") === "light" && !LightTerminal;
const TermBackground = { bg: LightTerminal ? "var(--mt-surface-1)" : "var(--mt-surface-term)" } as MetaType;
const TerminalGround = { ...termGround(TermBackground, true, "terminal"), dark: DarkTerminal };

function SceneFrame({ scene }: { scene: Scene }) {
    const blockId = blockOf(scene);
    const [node] = useState(() => makeMockNodeModel({ nodeId: blockId, blockId, numLeafs: 2 }));
    const [conversation] = useState(scene.conversation);
    const state = useLook(blockId);
    const header = barOf(scene);
    useEffect(() => {
        if (scene.refusal != null) {
            looks.refuse(blockId, scene.refusal);
        }
    }, [scene, blockId]);
    const { pour } = useLookChanges(blockId, state.displayed);
    const typed = useRef<HTMLTextAreaElement>(null);
    useEffect(() => {
        const giveFocus = () => {
            if (!focusConversation(blockId)) {
                typed.current?.focus();
            }
            return true;
        };
        registerBlockComponentModel(blockId, { viewModel: { giveFocus } } as unknown as BlockComponentModel);
        return () => unregisterBlockComponentModel(blockId);
    }, [blockId]);
    const ground = termGround(TermBackground, true, groundLook(state.displayed, pour));
    return (
        <div className="flex flex-col gap-1.5">
            <div className="text-12 text-secondary">{scene.title}</div>
            <div className="flex gap-1.5">
                <div
                    className="block block-frame-default block-focused"
                    style={{ width: Width, height: Height }}
                    data-blockid={blockId}
                    data-mt-agent-state={header.agent.state}
                    data-testid={`look-scene-${scene.name}`}
                >
                    <div className="block-mask" />
                    <div className="block-frame-default-inner">
                        <div className="block-frame-default-header" data-role="block-header" data-mt-agent-bar="true">
                            <MoltenHeaderLead
                                state={header}
                                iconElem={null}
                                iconName=""
                                iconColor=""
                                manageConnection={true}
                                localHostName=""
                                connBtnRef={{ current: null }}
                                preIcon={null}
                            />
                            <div className="block-frame-textelems-wrapper" />
                            <AgentBarEnd blockId={blockId} nodeModel={node} />
                            <MoltenHeaderWorking state={header} />
                        </div>
                        <div className="block-frame-default-body flex min-h-0 grow flex-col">
                            <div
                                className="view-term term-mode-term"
                                style={ground.style}
                                data-mt-term-ground={ground.style != null || undefined}
                                data-mt-dark-surface={(ground.style != null && DarkTerminal) || undefined}
                                data-testid="look-term-view"
                            >
                                <TermStageView
                                    covered={state.displayed === "conversation"}
                                    pour={pour}
                                    ground={
                                        <PourGroundView
                                            ground={TerminalGround}
                                            leaving={leavingLook(pour) === "terminal"}
                                        />
                                    }
                                    canvas={<PourCanvas blockId={blockId} pour={pour} />}
                                    className="font-mono text-12 text-secondary"
                                    testId="look-term-element"
                                    terminal={
                                        <div
                                            className="flex grow flex-col text-secondary"
                                            // Its lines have the terminal's own colours, whatever the panel stands on.
                                            data-mt-dark-surface={DarkTerminal || undefined}
                                            onClick={() => typed.current?.focus()}
                                        >
                                            <textarea
                                                ref={typed}
                                                className="absolute size-px opacity-0"
                                                aria-label={say("Terminal input", "Saisie du terminal")}
                                                data-testid="look-term-input"
                                            />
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
                                        leaving={leavingLook(pour) === "conversation"}
                                        blockId={blockId}
                                        banner={state.banner}
                                        onRefuse={(reason) => looks.refuse(blockId, reason)}
                                        onChoose={() => console.log("choose the session")}
                                        onRetry={() => looks.retry(blockId)}
                                        onDismiss={() => looks.dismissBanner(blockId)}
                                    >
                                        <ConversationHostView blockId={blockId} state={conversation} />
                                    </ConversationLayerView>
                                </TermStageView>
                            </div>
                        </div>
                    </div>
                </div>
                {Beside ? <PlainPanel /> : null}
            </div>
        </div>
    );
}

// A panel without an agent, as the frame draws one: what the conversation's background is compared with.
function PlainPanel() {
    return (
        <div
            className="block block-frame-default"
            style={{ width: 260, height: Height } as CSSProperties}
            data-testid="look-beside"
        >
            <div className="block-mask" />
            <div className="block-frame-default-inner">
                <div className="block-frame-default-header" data-role="block-header">
                    <div className="block-frame-text">{say("Files", "Fichiers")}</div>
                </div>
                <div className="block-frame-default-body p-3 text-13 text-secondary">src/cart</div>
            </div>
        </div>
    );
}

export function TerminalLookPreview() {
    return (
        <Provider store={globalStore}>
            <div className="flex flex-col gap-6 p-6" data-testid="terminal-look-preview">
                {shown.map((scene) => (
                    <SceneFrame key={scene.name} scene={scene} />
                ))}
            </div>
        </Provider>
    );
}
