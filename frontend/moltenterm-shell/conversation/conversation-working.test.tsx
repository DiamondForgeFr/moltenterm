// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The conversation says once that the agent works (#3070, #3159, the state of #3069). The turn says it itself, in the place the
// answer will be written: its step in progress carries the loader and its time, and a turn with no such step has a line of its
// own. The strip under the list said it again with the agent's own clock: two lines, two times, for one fact. It leaves the
// line to the turn while the end of the list is in view, and keeps it when nothing in view says it (the steps folded in one
// line, the step pushed out of the box) or when it says something else (the background work, what the agent waits for, why it
// stopped); scrolled up, the control that goes back to the end says it. The list draws no row in a unit run (no layout), so
// the turn and the strip are drawn here as the view draws them, one after the other, and what the list measures is given.

import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import postcss from "postcss";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import type { AgentStateInfo } from "../agent-state-model";
import { ConversationEnvContext } from "./conversation-env";
import { listFoldOf, makeFoldStore } from "./conversation-folds";
import type { Folds } from "./conversation-kept";
import { agentWorks, lineShown, LiveStrip, turnSaysWorking, turnWaits, type TurnInView } from "./conversation-live";
import { ConversationState, ConvItem, ConvToolCall, ConvTurn, emptyConversation } from "./conversation-model";
import { plannedTurn, WorkBlock } from "./conversation-steps";
import { TurnView } from "./conversation-turn";
import { ConversationView } from "./conversation-view";

const item = (key: string, kind: ConvItem["kind"], extra: Partial<ConvItem> = {}): ConvItem => ({
    key,
    rev: 1,
    kind,
    ...extra,
});
const turnOf = (items: ConvItem[], extra: Partial<ConvTurn> = {}): ConvTurn => ({
    key: "o0",
    rev: 1,
    start: 1000,
    items,
    ...extra,
});
const agent = (extra: Partial<AgentStateInfo>): AgentStateInfo => ({ blockid: "b1", version: 1, ...extra });
const call = (extra: Partial<ConvToolCall> = {}): ConvToolCall => ({ name: "Bash", family: "command", ...extra });

const textOnly = () =>
    turnOf([
        item("o0", "user", { text: "Check the invoice" }),
        item("o1", "text", { text: "Looking at it now.", at: 2000 }),
    ]);
const inAStep = () =>
    turnOf([
        item("o0", "user", { text: "Check the invoice" }),
        item("o1", "tool", { at: 3000, tool: call({ target: "npm test", done: false }) }),
    ]);
const withQueued = () =>
    turnOf([...inAStep().items, item("o2", "queued", { text: "and the total of the cart", at: 4000 })]);

const InView: TurnInView = { listed: () => true, stepShown: true };
const workKeyOf = (turn: ConvTurn) =>
    plannedTurn(turn, true).blocks.flatMap((block) => (block.kind === "work" ? [block.key] : []))[0];

// What the view puts on screen for the last turn and the strip under it: the turn as the list draws it, the strip with what the
// view tells it (the view's own function, as the view calls it).
function screen(
    turn: ConvTurn,
    info: AgentStateInfo,
    options: { up?: boolean; asking?: boolean; folded?: boolean; stepShown?: boolean } = {}
): string {
    const open = !turn.ended && agentWorks(info);
    const folds = makeFoldStore(options.folded ? { [listFoldOf(workKeyOf(turn))]: false } : {});
    const inView = {
        listed: (block: WorkBlock) => folds.get(listFoldOf(block.key)) ?? block.listed,
        stepShown: options.stepShown ?? true,
    };
    const list = renderToStaticMarkup(
        <ConversationEnvContext.Provider value={{ folds }}>
            <TurnView turn={turn} open={open} waits={open && turnWaits(info, options.asking)} />
        </ConversationEnvContext.Provider>
    );
    const strip = renderToStaticMarkup(
        <LiveStrip
            agent={info}
            asking={options.asking}
            inTurn={turnSaysWorking(turn, false, info, inView)}
            scrolledUp={options.up === true}
            onEnd={() => {}}
        />
    );
    return list + strip;
}

const says = (html: string) => (html.match(/>Working</g) ?? []).length;
const loaders = (html: string) => (html.match(/class="df-domino-loader/g) ?? []).length;

const Styles = postcss.parse(readFileSync(join(resolve(__dirname), "conversation.css"), "utf8"));
function ruleValue(selector: string, prop: string): string {
    const values: string[] = [];
    Styles.walkRules((rule) => {
        if (rule.parent?.type === "root" && rule.selector === selector) {
            rule.walkDecls(prop, (decl) => {
                values.push(decl.value);
            });
        }
    });
    return values.join(" / ");
}

const ViewPath = join(resolve(__dirname), "conversation-view.tsx");
const View = ts.createSourceFile(
    ViewPath,
    readFileSync(ViewPath, "utf8"),
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX
);
function find<T extends ts.Node>(keep: (node: ts.Node) => node is T): T[] {
    const found: T[] = [];
    const walk = (node: ts.Node) => {
        if (keep(node)) {
            found.push(node);
        }
        ts.forEachChild(node, walk);
    };
    walk(View);
    return found;
}
// Read while the file is collected: collection has no timeout (#2274).
const Strips = find(
    (node): node is ts.JsxSelfClosingElement =>
        ts.isJsxSelfClosingElement(node) && node.tagName.getText(View) === "LiveStrip"
);
const StripProps = Strips.map((strip) =>
    Object.fromEntries(
        strip.attributes.properties
            .filter(ts.isJsxAttribute)
            .map((p) => [p.name.getText(View), p.initializer?.getText(View)])
    )
);
const declared = (name: string) =>
    find(
        (node): node is ts.VariableDeclaration =>
            ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === name
    ).map((declaration) => declaration.initializer?.getText(View) ?? "");
const InTurn = declared("inTurn");
const SaysWorking = declared("saysWorking");
const listProp = (name: string) =>
    find(
        (node): node is ts.JsxSelfClosingElement =>
            ts.isJsxSelfClosingElement(node) && node.tagName.getText(View) === "ConversationList"
    ).flatMap((list) =>
        list.attributes.properties
            .filter(ts.isJsxAttribute)
            .filter((p) => p.name.getText(View) === name)
            .map((p) => p.initializer?.getText(View) ?? "")
    );
const ListWaits = listProp("waits");
const StepShown = listProp("onStepShown");

const working = agent({ state: "working", since: 5000 });

describe("the conversation says once that the agent works (#3070, #3159)", () => {
    it("says it in the turn, where the answer will be written, while no step is in progress", () => {
        const html = screen(textOnly(), working);
        expect(html).toContain('data-testid="conversation-working"');
        expect(html).not.toContain('data-testid="conversation-strip"');
        expect(says(html)).toBe(1);
        expect(loaders(html)).toBe(1);
    });

    it("leaves it to the step in progress, which carries the loader and its time, with no strip under the list", () => {
        const html = screen(inAStep(), working);
        expect(html).toMatch(/data-status="doing"[\s\S]*df-domino-loader[\s\S]*class="mt-conv-time"/);
        expect(html).not.toContain('data-testid="conversation-working"');
        expect(html).not.toContain('data-testid="conversation-strip"');
        expect(says(html)).toBe(0);
        expect(loaders(html)).toBe(1);
    });

    it("leaves it to the step in progress when a message waits for the agent under it", () => {
        const html = screen(withQueued(), working);
        expect(html).toContain('data-testid="conversation-queued"');
        expect(html).not.toContain('data-testid="conversation-working"');
        expect(html).not.toContain('data-testid="conversation-strip"');
        expect(loaders(html)).toBe(1);
    });

    // #3220: the plan stands under the groups of calls, and the step the agent is on shows in both.
    it("leaves it to the step of its plan while the agent speaks, and to both while it calls, never in words", () => {
        const withPlan = (...more: ConvItem[]) =>
            turnOf([
                item("o0", "user", { text: "Check the invoice" }),
                item("p1", "plan", { at: 2000, plan: [{ text: "Read the cart", status: "in_progress" }] }),
                item("o1", "text", { text: "I read the cart.", at: 3000 }),
                ...more,
            ]);
        const speaks = screen(withPlan(), working);
        expect(speaks).toMatch(/data-source="plan"[\s\S]*df-domino-loader[\s\S]*class="mt-conv-time"/);
        expect([says(speaks), loaders(speaks)]).toEqual([0, 1]);
        const calls = screen(withPlan(item("o2", "tool", { at: 4000, tool: call({ done: false }) })), working);
        expect([says(calls), loaders(calls)]).toEqual([0, 2]);
        expect(speaks + calls).not.toContain('data-testid="conversation-strip"');
        // Its one call waits for a permission: the plan does not say the agent works over it.
        const waits = withPlan(item("o2", "tool", { at: 4000, tool: call({ approval: true }) }));
        expect(loaders(screen(waits, agent({ state: "waiting", since: 5000 })))).toBe(0);
        expect(turnSaysWorking(waits, false, working, InView)).toBe(false);
    });

    it("says it in the strip when the steps are folded in one line", () => {
        const html = screen(inAStep(), working, { folded: true });
        expect(html).not.toContain('data-status="doing"');
        expect(html).toContain('data-testid="conversation-state"');
        expect(says(html)).toBe(1);
        expect(loaders(html)).toBe(1);
    });

    it("says it in the strip when what is under the step in progress pushes its line out of the list's box", () => {
        const html = screen(withQueued(), working, { stepShown: false });
        expect(html).toContain('data-testid="conversation-state"');
        expect(says(html)).toBe(1);
    });

    it("says it in the strip when the step in progress has no time to show", () => {
        const undated = turnOf([
            item("o0", "user", { text: "Check the invoice" }),
            item("o1", "tool", { tool: call({ target: "npm test", done: false }) }),
        ]);
        expect(screen(undated, working)).toContain('data-testid="conversation-state"');
    });

    it("keeps the control that goes back to the end, with the state, once the developer scrolled up", () => {
        for (const turn of [textOnly(), inAStep()]) {
            const html = screen(turn, working, { up: true });
            expect(html).toContain('data-testid="conversation-pill"');
            expect(html).toContain("Working");
        }
    });

    it("keeps the strip for the background work, which is another thing than the step", () => {
        const html = screen(inAStep(), agent({ state: "working", background: true, since: 5000 }));
        expect(html).toContain('data-testid="conversation-state"');
        expect(html).toContain("Working in the background");
    });

    it("keeps the strip for an agent that waits for the developer or was stopped, over a step in progress", () => {
        const waiting = screen(inAStep(), agent({ state: "waiting", message: "Allow npm test?", since: 5000 }));
        expect(waiting).toContain('data-testid="conversation-state"');
        expect(waiting).toContain("Waiting for you");
        expect(waiting).toContain("Allow npm test?");
        const stopped = screen(inAStep(), agent({ state: "error", message: "Usage limit reached." }));
        expect(stopped).toContain('data-testid="conversation-state"');
        expect(stopped).toContain("Usage limit reached.");
    });

    // #3104: Codex's state outlives its turn: a sub-agent's dialog just answered still works, the plan's dialog waits.
    it("says it once, in the strip, for a Codex whose turn ended while its state still works or waits", () => {
        for (const turn of [textOnly(), inAStep()]) {
            const ended = { ...turn, ended: true };
            const html = screen(ended, agent({ agent: "codex", state: "working", since: 5000 }));
            expect(says(html)).toBe(1);
            expect(loaders(html)).toBe(1);
            expect(html).toContain('data-testid="conversation-state"');
            const plan = agent({ agent: "codex", state: "waiting", message: "Implement this plan?", since: 5000 });
            const waiting = screen(ended, plan);
            expect(says(waiting) + loaders(waiting)).toBe(0);
            expect(waiting).toContain("Implement this plan?");
        }
    });

    // Point 13 of the review of #3102: a question waits in the terminal and its call is not written yet. Only the agent's state
    // is true: the turn does not say "Working" under "Waiting for you".
    it("says nothing of work in the turn while the agent waits for the developer", () => {
        const html = screen(textOnly(), agent({ state: "waiting", since: 5000 }));
        expect(html).not.toContain('data-testid="conversation-working"');
        expect(says(html)).toBe(0);
        expect(html).toContain("Waiting for you");
        expect(ListWaits, "the view tells the list the agent waits").toEqual(["{turnWaits(agent, asking)}"]);
    });

    // G of the third round of #3097: MoltenTerm holds the question or the request, so the agent's state says it works, and the
    // card of it is open in the field's place. The turn does not say "Working" while the card waits for the developer.
    it("says nothing of work in the turn while a card of the agent's question or request is open", () => {
        const html = screen(textOnly(), working, { asking: true });
        expect(html).not.toContain('data-testid="conversation-working"');
        expect(says(html)).toBe(0);
        expect(turnWaits(working, false)).toBe(false);
        expect(turnWaits(working, true)).toBe(true);
        expect(turnWaits(agent({ state: "waiting" }), false)).toBe(true);
    });

    it("draws no empty strip when the turn says it: no gap is left where the line was", () => {
        const strip = renderToStaticMarkup(<LiveStrip agent={working} inTurn scrolledUp={false} onEnd={() => {}} />);
        expect(strip).toBe("");
    });

    it("leaves the strip its line whenever the turn does not say the agent works", () => {
        for (const turn of [textOnly(), inAStep()]) {
            expect(turnSaysWorking(turn, false, working, InView)).toBe(true);
            expect(turnSaysWorking(turn, false, agent({ state: "waiting" }), InView), "waiting").toBe(false);
            const background = agent({ state: "working", background: true });
            expect(turnSaysWorking(turn, false, background, InView), "work in the background").toBe(false);
            expect(turnSaysWorking(turn, false, agent({ state: "idle" }), InView), "idle").toBe(false);
            expect(turnSaysWorking(turn, false, undefined, InView), "no agent state").toBe(false);
            expect(turnSaysWorking({ ...turn, ended: true }, false, working, InView), "a turn that ended").toBe(false);
            expect(turnSaysWorking(turn, true, working, InView), "a session that ended").toBe(false);
        }
        expect(turnSaysWorking(undefined, false, working, InView), "no turn").toBe(false);
        // A step that waits for the developer's permission says that, with no loader.
        const permission = turnOf([
            item("o0", "user", { text: "go" }),
            item("o1", "tool", { at: 3000, tool: call({ target: "rm -rf build", approval: true, done: false }) }),
        ]);
        expect(turnSaysWorking(permission, false, working, InView)).toBe(false);
        // The line the turn draws at its end is in view with the end, whatever is measured of the steps.
        expect(turnSaysWorking(textOnly(), false, working, { ...InView, stepShown: false })).toBe(true);
    });

    it("has the view drop the strip's line for a step in progress, and bring it back when its list is folded", () => {
        const state: ConversationState = { ...emptyConversation("ready"), turns: [inAStep()] };
        const view = (folds: Folds) =>
            renderToStaticMarkup(
                <ConversationView
                    state={state}
                    agent={working}
                    memory={{ anchor: { following: true }, sizes: {}, folds }}
                />
            );
        expect(view({})).not.toContain("conversation-strip");
        expect(view({ [listFoldOf(workKeyOf(inAStep()))]: false })).toContain('data-testid="conversation-state"');
    });

    it("has the view hand the strip what the turn says, from the last turn, the folds and what the list measured", () => {
        expect(Strips).toHaveLength(1);
        expect(StripProps[0].inTurn).toBe("{inTurn}");
        expect(InTurn).toEqual(["useSyncExternalStore(folds.subscribe, saysWorking, saysWorking)"]);
        expect(SaysWorking).toHaveLength(1);
        expect(SaysWorking[0]).toMatch(/turnSaysWorking\(lastTurn, state\.ended, agent, \{/);
        expect(StepShown).toEqual(["{setStepShown}"]);
    });
});

describe("the line of the step in progress is in view", () => {
    const box = { top: 100, bottom: 500 };

    it("only when it is whole in the list's box, one of them being enough", () => {
        expect(lineShown([{ top: 300, bottom: 334 }], box)).toBe(true);
        expect(lineShown([{ top: 99.4, bottom: 133.4 }], box), "a rounded edge").toBe(true);
        expect(lineShown([{ top: 80, bottom: 114 }], box), "cut by the top").toBe(false);
        expect(lineShown([{ top: -400, bottom: -366 }], box), "far above").toBe(false);
        expect(
            lineShown(
                [
                    { top: 40, bottom: 74 },
                    { top: 300, bottom: 334 },
                ],
                box
            )
        ).toBe(true);
    });

    it("says nothing against it when no such line is drawn: the plan of the turn says whether there is one", () => {
        expect(lineShown([], box)).toBe(true);
    });
});

describe("one place takes over from the other without a jump (#3159)", () => {
    const px = (value: string) => value.split(/\s+/).map((part) => (part.endsWith("px") ? parseFloat(part) : NaN));

    it("gives the turn's own line the height of the strip's, so that what is above it does not move", () => {
        const strip = px(ruleValue(".mt-conv-strip", "padding"));
        const inStrip = px(ruleValue(".mt-conv-state", "min-height"))[0] + strip[0] + strip[2];
        const inTurn = px(ruleValue(".mt-conv-working", "min-height"))[0] + px(ruleValue(".mt-conv-turn", "gap"))[0];
        expect(inStrip).toBe(42);
        expect(inTurn).toBe(inStrip);
    });

    it("cuts the words of a long command in the step's line, never its time", () => {
        expect(ruleValue(".mt-conv-step-title", "min-width")).toBe("0");
        expect(ruleValue(".mt-conv-step-title", "overflow")).toBe("hidden");
        expect(ruleValue(".mt-conv-step-title", "text-overflow")).toBe("ellipsis");
        expect(ruleValue(".mt-conv-step-title", "white-space")).toBe("nowrap");
        expect(ruleValue(".mt-conv-step-meta", "flex")).toBe("none");
        expect(ruleValue(".mt-conv-time", "white-space")).toBe("nowrap");
        const command = "cd packages/checkout && npm run build && npm test -- --run src/cart ".repeat(6);
        const html = screen(
            turnOf([
                item("o0", "user", { text: "go" }),
                item("o1", "tool", { at: 3000, tool: call({ target: command, done: false }) }),
            ]),
            working
        );
        const line = html.slice(html.indexOf('class="mt-conv-step-line"'));
        expect(line).toMatch(
            /class="mt-conv-step-title">[\s\S]*<\/span><span class="mt-conv-step-meta">.*mt-conv-time/
        );
    });
});
