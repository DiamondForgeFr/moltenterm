// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Where the message field (FR-CONV-003, #3070) meets the steps of the conversation view (FR-CONV-002, #3069): one draft store
// whoever writes it and whether or not the field is on screen, what each of folds, earlier turns and draft keeps across an
// unmount, a switch to the terminal and a new run, a message echoed from the live turns, the view that goes to the end when a
// message is sent and never when earlier turns load, and one state line, never two. The tests run in a plain Node
// environment, on invented sessions, the real host over a fake wavesrv; what the source files must hold is read from the
// source while the file is collected.

import { globalStore } from "@/app/store/jotaiStore";
import { atom, PrimitiveAtom, Provider } from "jotai";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AgentStateInfo, EmptyAgentStates } from "../agent-state-model";
import { AgentStates } from "../agent-state-store";
import { I18nModel } from "../i18n/i18n";
import { ComposerDeps, ComposerFacts, ComposerModel, NoGate } from "./composer/composer-model";
import { markOf } from "./composer/composer-marks";
import { MaxMessageChars } from "./composer/composer-types";
import { composerOf, resetComposers, setComposerDeps, windowComposerDeps } from "./composer/composer-window";
import { fillDraft, hasDraftField, holdDraftField, sentCountOf } from "./conversation-draft";
import { listFoldOf } from "./conversation-folds";
import { ConversationHostView } from "./conversation-host";
import { draftOf, forgetKept, keep, keptOf } from "./conversation-kept";
import { ConversationState, ConvItem, EarlierHeld, emptyConversation, NoEarlier } from "./conversation-model";
import { sentPicture } from "./sent-pictures";

vi.mock("@/app/store/global", async () => {
    const unset = (await import("jotai")).atom(null);
    return {
        getBlockMetaKeyAtom: vi.fn(),
        getSettingsKeyAtom: () => unset,
        getBlockComponentModel: vi.fn(),
        openLink: vi.fn(),
    };
});
vi.mock("@/app/store/wos", () => ({ makeORef: (type: string, id: string) => `${type}:${id}` }));
vi.mock("@/app/store/wps", () => ({ waveEventSubscribeSingle: vi.fn() }));
vi.mock("@/app/store/wshclientapi", () => ({ RpcApi: { SetMetaCommand: vi.fn() } }));
vi.mock("@/app/store/wshrpcutil", () => ({ TabRpcClient: { wshRpcCall: vi.fn() } }));
vi.mock("./composer/composer-wire", () => ({ sendConversationMessage: vi.fn(), interruptAgent: vi.fn() }));
vi.mock("../agent-state-store", async () => {
    const { atom } = await import("jotai");
    const { EmptyAgentStates } = await import("../agent-state-model");
    const dataAtom = atom(EmptyAgentStates);
    return { AgentStates: { getInstance: () => ({ dataAtom, blockAtom: () => atom(null) }) } };
});

const Root = resolve(__dirname, "../../..");
const Idle: ComposerFacts = { agent: "claude", name: "Jules", working: false, waiting: false, run: "claude|1|1" };
let sequence = 0;

type Sent = Parameters<ComposerDeps["send"]>[0];

function makeFixture(initial: Partial<ComposerFacts> = {}) {
    sequence += 1;
    const blockId = `join-block-${sequence}`;
    const facts = atom({ ...Idle, ...initial }) as PrimitiveAtom<ComposerFacts>;
    const sent: Sent[] = [];
    const clock = 100000;
    const deps: ComposerDeps = {
        facts,
        send: (req) => {
            sent.push(req);
            return Promise.resolve({ result: "sent", message: "Sent.", submitted: true, sentat: clock });
        },
        interrupt: () => new Promise(() => {}),
        now: () => clock,
        after: () => () => {},
        gotoTerminal: () => {},
        ...NoGate,
    };
    const model = new ComposerModel(blockId, deps);
    return {
        blockId,
        deps,
        model,
        sent,
        facts,
        setFacts: (patch: Partial<ComposerFacts>) => globalStore.set(facts, { ...globalStore.get(facts), ...patch }),
        now: () => clock,
        draft: () => globalStore.get(model.draftAtom),
        notice: () => globalStore.get(model.shownNoticeAtom),
    };
}

async function flush() {
    for (let i = 0; i < 12; i++) {
        await Promise.resolve();
    }
}

let itemSequence = 0;
function said(kind: ConvItem["kind"], text: string, at: number): ConvItem {
    itemSequence += 1;
    return { key: `j${itemSequence}`, rev: itemSequence, kind, text, at };
}

// A command that has not finished. Its step says the agent works, and the line under the list leaves it there, but for a
// list of steps the developer folded in one line (conversation-working.test.tsx).
function runningCall(at: number): ConvItem {
    itemSequence += 1;
    return {
        key: `j${itemSequence}`,
        rev: itemSequence,
        kind: "tool",
        at,
        tool: { name: "Bash", family: "command", target: "npm test", done: false },
    };
}

function conversation(...items: ConvItem[]): ConversationState {
    return { ...emptyConversation("ready"), rev: 5, turns: [{ key: "t1", rev: 1, start: 1, items }] };
}

const FixtureBlocks: string[] = [];
function fixture(initial: Partial<ComposerFacts> = {}) {
    const f = makeFixture(initial);
    FixtureBlocks.push(f.blockId);
    return f;
}

beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(async () => {
    vi.restoreAllMocks();
    for (const blockId of FixtureBlocks.splice(0)) {
        forgetKept(blockId);
    }
    resetComposers();
    setComposerDeps(windowComposerDeps);
    globalStore.set(AgentStates.getInstance().dataAtom, EmptyAgentStates);
    I18nModel.getInstance().setLanguageSetting("en");
    await I18nModel.getInstance().whenReady();
});

describe("one draft store", () => {
    it("is the window's kept draft: the field writes it, and what is written from outside shows in the field", () => {
        const f = fixture();
        f.model.edit("Add a test for the cart");
        expect(keptOf(f.blockId).draft).toBe("Add a test for the cart");
        expect(f.draft()).toBe("Add a test for the cart");
        keep(f.blockId, { draft: "Explain how this project is organised" });
        expect(f.draft()).toBe("Explain how this project is organised");
        expect(new ComposerModel(f.blockId, f.deps).draftAtom).not.toBe(f.model.draftAtom);
        expect(globalStore.get(new ComposerModel(f.blockId, f.deps).draftAtom)).toBe(
            "Explain how this project is organised"
        );
    });

    it("has no copy of its own to write to in the field's model", () => {
        const f = fixture();
        expect("write" in f.model.draftAtom).toBe(false);
    });

    it("takes a hand-off while the field is on screen: the field is told, shows it, sends nothing, and forgets the refusal", () => {
        const f = fixture();
        globalStore.set(f.model.noticeAtom, {
            id: 1,
            reason: "humandraft",
            message: "Text is waiting in the terminal's prompt.",
            offer: "goto",
            typed: false,
            pasted: false,
        });
        f.model.edit("an older text");
        globalStore.set(f.model.noticeAtom, {
            id: 2,
            reason: "humandraft",
            message: "Text is waiting in the terminal's prompt.",
            offer: "goto",
            typed: false,
            pasted: false,
        });
        const told: string[] = [];
        const release = holdDraftField(f.blockId, (text) => told.push(text));
        expect(fillDraft(f.blockId, "Explain how this project is organised")).toBe(true);
        expect(told).toEqual(["Explain how this project is organised"]);
        expect(f.draft()).toBe("Explain how this project is organised");
        expect(f.notice()).toBeNull();
        expect(f.sent).toEqual([]);
        expect(sentCountOf(f.blockId)).toBe(0);
        release();
    });

    it("takes a hand-off while no field is on screen, and the field shows it when it comes back", () => {
        const f = fixture();
        f.model.edit("an older text");
        expect(hasDraftField(f.blockId)).toBe(false);
        expect(fillDraft(f.blockId, "Explain how this project is organised")).toBe(false);
        expect(f.draft()).toBe("Explain how this project is organised");
        const told: string[] = [];
        const release = holdDraftField(f.blockId, (text) => told.push(text));
        expect(told).toEqual([]);
        expect(f.draft()).toBe("Explain how this project is organised");
        release();
    });

    it("takes a hand-off for a terminal whose field was never made, which finds it when it is", () => {
        const blockId = `join-fresh-${++sequence}`;
        FixtureBlocks.push(blockId);
        expect(fillDraft(blockId, "Explain this")).toBe(false);
        const model = new ComposerModel(blockId, makeFixture().deps);
        expect(globalStore.get(model.draftAtom)).toBe("Explain this");
        expect(draftOf(blockId)).toBe("Explain this");
    });

    it("is drawn by the host's field from what a hand-off left while the field was not there", () => {
        const f = fixture();
        setComposerDeps(() => f.deps);
        fillDraft(f.blockId, "Explain how this project is organised");
        const html = renderToStaticMarkup(
            <Provider store={globalStore}>
                <ConversationHostView blockId={f.blockId} state={conversation(said("user", "Hello", 1))} />
            </Provider>
        );
        expect(html).toContain('data-testid="composer-field"');
        expect(html).toContain("Explain how this project is organised</textarea>");
    });
});

describe("what each of the folds, the earlier turns and the draft keeps", () => {
    const earlier: EarlierHeld = { ...NoEarlier, turns: [{ key: "old", rev: 1, items: [] }], more: true };

    it("is still there after the field is gone from the screen, the view's memory is written and a new run begins", () => {
        const f = fixture();
        keep(f.blockId, { folds: { "turn/step": true }, earlier });
        f.model.edit("Add a test for the cart");
        const release = holdDraftField(f.blockId, () => {});
        release();
        keep(f.blockId, { anchor: { following: false, key: "t1", offset: 4 }, sizes: { t1: 120 } });
        f.setFacts({ run: "claude|2|1", started: 2 });
        f.model.observe(conversation(said("user", "Hello", 1)));
        const held = keptOf(f.blockId);
        expect(held.draft).toBe("Add a test for the cart");
        expect(held.folds).toEqual({ "turn/step": true });
        expect(held.earlier).toBe(earlier);
        expect(held.anchor).toEqual({ following: false, key: "t1", offset: 4 });
        expect(f.draft()).toBe("Add a test for the cart");
    });

    it("keeps the draft when a message is refused and the text comes back, beside the rest", async () => {
        const f = fixture();
        keep(f.blockId, { folds: { a: true }, earlier });
        const refusing: ComposerDeps = {
            ...f.deps,
            send: () => Promise.resolve({ result: "refused", reason: "working", message: "Refused." }),
        };
        const model = new ComposerModel(f.blockId, refusing);
        model.edit("one more detail");
        model.sendFromField();
        await flush();
        expect(globalStore.get(model.draftAtom)).toBe("one more detail");
        expect(keptOf(f.blockId).draft).toBe("one more detail");
        expect(keptOf(f.blockId).folds).toEqual({ a: true });
        expect(keptOf(f.blockId).earlier).toBe(earlier);
        model.dispose();
    });

    it("is forgotten only when the terminal's block closes", () => {
        const f = fixture();
        keep(f.blockId, { folds: { a: true }, earlier });
        f.model.edit("text");
        forgetKept(f.blockId);
        expect(keptOf(f.blockId)).toBeNull();
        expect(draftOf(f.blockId)).toBe("");
    });
});

describe("the message that was sent", () => {
    async function sentMessage() {
        const f = fixture();
        f.model.edit("Check the invoice too");
        f.model.sendFromField();
        await flush();
        expect(globalStore.get(f.model.pendingAtom)).toHaveLength(1);
        return f;
    }

    it("is sent once its record shows in the live turns, however many turns earlier ones were read", async () => {
        const f = await sentMessage();
        const state = conversation(said("user", "Fix the cart total", f.now() - 5000));
        f.model.observe(state);
        expect(globalStore.get(f.model.pendingAtom)).toHaveLength(1);
        f.model.observe({
            ...state,
            turns: [
                ...state.turns,
                { key: "t2", rev: 2, start: f.now(), items: [said("user", "Check the invoice too", f.now() + 100)] },
            ],
        });
        expect(globalStore.get(f.model.pendingAtom)).toHaveLength(0);
    });

    it("is not stood for by an older message with the same words, such as one a page of earlier turns holds", async () => {
        const f = await sentMessage();
        f.model.observe(conversation(said("user", "Check the invoice too", f.now() - 600000)));
        expect(globalStore.get(f.model.pendingAtom)).toHaveLength(1);
    });
});

describe("the pictures of the message that was sent (#3209)", () => {
    it("are its record's as the host draws it, before any effect runs", () => {
        const f = fixture();
        setComposerDeps(() => f.deps);
        const images = [{ mark: markOf(0), id: "img1", mime: "image/png", bytes: 3, url: "blob:x", data: "AAAA" }];
        globalStore.set(composerOf(f.blockId).pendingAtom, [
            {
                id: "m1",
                text: "see",
                norm: "see",
                phase: "waiting",
                sentAt: 50,
                run: Idle.run,
                kind: "",
                images,
                numbers: [3],
            },
        ]);
        const state = conversation({ ...said("user", "see [Image #3]", 60), images: [{ n: 3 }] });
        renderToStaticMarkup(
            <Provider store={globalStore}>
                <ConversationHostView blockId={f.blockId} state={state} />
            </Provider>
        );
        expect(sentPicture(f.blockId, 3, 60)).toEqual({ mime: "image/png", data: "AAAA" });
    });
});

describe("sending a message brings the newest turn into view", () => {
    it("counts the messages that leave the field, one by one, and nothing else", async () => {
        const f = fixture();
        expect(sentCountOf(f.blockId)).toBe(0);
        f.model.sendFromField();
        await flush();
        expect(sentCountOf(f.blockId)).toBe(0);
        f.model.edit("one");
        f.model.sendFromField();
        await flush();
        expect(sentCountOf(f.blockId)).toBe(1);
        f.model.edit("two");
        fillDraft(f.blockId, "three");
        f.model.dismissNotice();
        expect(sentCountOf(f.blockId)).toBe(1);
        f.model.sendFromField();
        await flush();
        expect(sentCountOf(f.blockId)).toBe(2);
    });

    it("counts none for a message the field refuses to send", async () => {
        const f = fixture({ waiting: true });
        f.model.edit("one");
        f.model.sendFromField();
        await flush();
        expect(sentCountOf(f.blockId)).toBe(0);
        expect(f.sent).toEqual([]);
        const g = fixture();
        g.model.edit("x".repeat(MaxMessageChars + 1));
        g.model.sendFromField();
        await flush();
        expect(sentCountOf(g.blockId)).toBe(0);
    });
});

function sourcesOf(dir: string): string[] {
    return (readdirSync(dir, { recursive: true, encoding: "utf8" }) as string[])
        .filter((f) => /\.[cm]?[jt]sx?$/.test(f) && !/\.(test|spec)\.[cm]?[jt]sx?$/.test(f))
        .map((f) => join(dir, f));
}

function parse(file: string, source: string): ts.SourceFile {
    return ts.createSourceFile(
        file,
        source,
        ts.ScriptTarget.Latest,
        true,
        /\.[cm]?tsx$/.test(file) ? ts.ScriptKind.TSX : ts.ScriptKind.TS
    );
}

function callsOf(sf: ts.SourceFile, name: string): ts.CallExpression[] {
    const found: ts.CallExpression[] = [];
    const walk = (node: ts.Node) => {
        if (ts.isCallExpression(node)) {
            const callee = node.expression;
            const called = ts.isIdentifier(callee)
                ? callee.text
                : ts.isPropertyAccessExpression(callee)
                  ? callee.name.text
                  : "";
            if (called === name) {
                found.push(node);
            }
        }
        ts.forEachChild(node, walk);
    };
    walk(sf);
    return found;
}

// The scans run while the file is collected: a whole tree read inside a test would pay for the machine's load.
const Callers = new Map<string, string[]>();
for (const name of ["forgetKept", "noteSent", "watchDraft"]) {
    Callers.set(name, []);
}
for (const file of sourcesOf(join(Root, "frontend"))) {
    const source = readFileSync(file, "utf8");
    if (!/forgetKept|noteSent|watchDraft/.test(source)) {
        continue;
    }
    const sf = parse(file, source);
    for (const [name, files] of Callers) {
        if (callsOf(sf, name).length > 0) {
            files.push(relative(Root, file));
        }
    }
}

const ViewSource = readFileSync(join(Root, "frontend/moltenterm-shell/conversation/conversation-view.tsx"), "utf8");
const ViewFile = parse("conversation-view.tsx", ViewSource);
const HostSource = readFileSync(join(Root, "frontend/moltenterm-shell/conversation/conversation-host.tsx"), "utf8");
const HostFile = parse("conversation-host.tsx", HostSource);

// The effects of the view that bring the list to its end, by what they depend on.
const ToEndEffects: string[] = [];
for (const hook of [...callsOf(ViewFile, "useEffect"), ...callsOf(ViewFile, "useLayoutEffect")]) {
    if (/toEnd\.current\(\)/.test(hook.arguments[0].getText(ViewFile))) {
        ToEndEffects.push(hook.arguments[1]?.getText(ViewFile) ?? "");
    }
}

function elementsOf(sf: ts.SourceFile, tag: string): ts.JsxSelfClosingElement[] {
    const found: ts.JsxSelfClosingElement[] = [];
    const walk = (node: ts.Node) => {
        if (ts.isJsxSelfClosingElement(node) && node.tagName.getText(sf) === tag) {
            found.push(node);
        }
        ts.forEachChild(node, walk);
    };
    walk(sf);
    return found;
}

describe("who brings the list to its end, and who drops the kept memory", () => {
    it("is the field's send alone that moves the signal", () => {
        expect(Callers.get("noteSent")).toEqual(["frontend/moltenterm-shell/conversation/composer/composer-model.ts"]);
    });

    it("is the block closing alone that forgets what a terminal's conversation kept", () => {
        expect(Callers.get("forgetKept")).toEqual(["frontend/moltenterm-shell/conversation/look-store.ts"]);
    });

    it("is the field's model alone that watches the draft", () => {
        expect(Callers.get("watchDraft")).toEqual([
            "frontend/moltenterm-shell/conversation/composer/composer-model.ts",
        ]);
    });

    it("is the signal of a sent message that brings the list to its end, and no effect of the earlier turns", () => {
        expect(ToEndEffects).toEqual(["[toEndSignal]"]);
    });

    it("gives the field the live conversation and not the earlier turns, which only the list shows", () => {
        const composers = elementsOf(HostFile, "ConversationComposer");
        expect(composers).toHaveLength(1);
        const attributes = composers[0].attributes.properties.map((p) => p.getText(HostFile));
        expect(attributes).toContain("state={state}");
        expect(attributes.join(" ")).not.toContain("earlier");
    });
});

describe("one state line", () => {
    const agent = (state: AgentStateInfo["state"], blockId: string): AgentStateInfo => ({
        blockid: blockId,
        version: 1,
        agent: "claude",
        agentname: "Claude Code",
        firstname: "Jules",
        state,
        since: 1,
        started: 1,
    });

    // The host over a terminal whose agent is in this state, with a message of the writer waiting to show in the session. The
    // steps are folded in one line, so that the line under the list is the one that says the state.
    function drawHost(
        f: ReturnType<typeof fixture>,
        state: AgentStateInfo["state"],
        waitingFor?: string,
        folded = true
    ) {
        setComposerDeps(() => f.deps);
        globalStore.set(AgentStates.getInstance().dataAtom, {
            states: { [f.blockId]: agent(state, f.blockId) },
            versions: { [f.blockId]: 1 },
        });
        if (waitingFor != null) {
            globalStore.set(composerOf(f.blockId).pendingAtom, [
                {
                    id: "m1",
                    text: waitingFor,
                    norm: waitingFor,
                    phase: "waiting",
                    sentAt: 1,
                    run: Idle.run,
                    kind: "",
                },
            ]);
        }
        const running = runningCall(2);
        if (folded) {
            keep(f.blockId, { folds: { [listFoldOf(`work:${running.key}`)]: false } });
        }
        return renderToStaticMarkup(
            <Provider store={globalStore}>
                <ConversationHostView blockId={f.blockId} state={conversation(said("user", "Hello", 1), running)} />
            </Provider>
        );
    }

    const loaders = (html: string) => html.split("df-domino-loader").length - 1;

    it("is the agent's, under the list, while a message waits to show: the field draws no waiting domino of its own", () => {
        const f = fixture({ working: true, lineLoads: true });
        const html = drawHost(f, "working", "Check the invoice too");
        expect(html).toContain('data-testid="conversation-state"');
        expect(html).toContain('data-testid="composer-sent"');
        expect(loaders(html)).toBe(1);
        const field = html.slice(html.indexOf('data-testid="conversation-composer"'));
        expect(loaders(field)).toBe(0);
    });

    // #3159: the step in progress has the loader, in the list (which draws no row in a unit run); nothing under it has another.
    it("is left to the step in progress while the steps are listed, with no other loader under the list", () => {
        const f = fixture({ working: true, lineLoads: true });
        const html = drawHost(f, "working", "Check the invoice too", false);
        expect(html).not.toContain('data-testid="conversation-strip"');
        expect(html).toContain('data-testid="composer-sent"');
        expect(loaders(html)).toBe(0);
    });

    it("is the message's own note while the agent's line draws none", () => {
        const f = fixture();
        const html = drawHost(f, "idle", "Check the invoice too");
        expect(html).toContain('data-testid="composer-sent"');
        expect(loaders(html)).toBe(1);
        const field = html.slice(html.indexOf('data-testid="conversation-composer"'));
        expect(loaders(field)).toBe(1);
    });

    it("leaves the stop control to the field, and the words of the agent's state to the line under the list", () => {
        const f = fixture({ working: true, lineLoads: true });
        const html = drawHost(f, "working");
        const at = html.indexOf('data-testid="conversation-composer"');
        expect(at).toBeGreaterThan(0);
        expect(html.slice(0, at)).toContain("Working");
        expect(html.slice(0, at)).not.toContain("composer-stop");
        const field = html.slice(at);
        expect(field).toContain('data-testid="composer-stop"');
        expect(field).not.toMatch(/Working|Waiting for you|Idle|Stopped/);
    });
});
