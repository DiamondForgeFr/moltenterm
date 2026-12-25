// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// An open turn that holds only text says "Working" once (#3070, the state of #3069). The turn says it itself, in the place the
// answer will be written, and the strip under the list said it again with the agent's own clock: two lines, two times, for one
// fact. The strip leaves the line to the turn while the end of the list is in view (a turn that goes on and holds nothing that
// says what the agent does, an agent that works and not in the background); scrolled up, the turn's line is out of view and the
// control that goes back to the end says it. The list draws no row in a unit run (no layout), so the turn and the strip are
// drawn here as the view draws them, one after the other, and the view's hand-over is read from its source.

import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import type { AgentStateInfo } from "../agent-state-model";
import { ConversationEnvContext } from "./conversation-env";
import { makeFoldStore } from "./conversation-folds";
import { agentWorks, LiveStrip, turnSaysWorking, turnWaits } from "./conversation-live";
import { ConvItem, ConvSubagent, ConvToolCall, ConvTurn } from "./conversation-model";
import { TurnView } from "./conversation-turn";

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

// What the view puts on screen for the last turn and the strip under it: the turn as the list draws it, the strip with what the
// view tells it (the view's own function, as the view calls it).
function screen(
    turn: ConvTurn,
    info: AgentStateInfo,
    options: { up?: boolean; subs?: ConvSubagent[]; asking?: boolean } = {}
): string {
    const open = !turn.ended && agentWorks(info);
    const list = renderToStaticMarkup(
        <ConversationEnvContext.Provider value={{ folds: makeFoldStore({}) }}>
            <TurnView turn={turn} open={open} waits={open && turnWaits(info, options.asking)} />
        </ConversationEnvContext.Provider>
    );
    const strip = renderToStaticMarkup(
        <LiveStrip
            agent={info}
            subagents={options.subs}
            asking={options.asking}
            inTurn={turnSaysWorking(turn, false, info)}
            scrolledUp={options.up === true}
            onEnd={() => {}}
        />
    );
    return list + strip;
}

const says = (html: string) => (html.match(/>Working</g) ?? []).length;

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
const InTurn = find(
    (node): node is ts.VariableDeclaration =>
        ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === "inTurn"
).map((declaration) => declaration.initializer?.getText(View) ?? "");
const ListWaits = find(
    (node): node is ts.JsxSelfClosingElement =>
        ts.isJsxSelfClosingElement(node) && node.tagName.getText(View) === "ConversationList"
).flatMap((list) =>
    list.attributes.properties
        .filter(ts.isJsxAttribute)
        .filter((p) => p.name.getText(View) === "waits")
        .map((p) => p.initializer?.getText(View) ?? "")
);

describe("an open turn that holds only text says Working once (#3070)", () => {
    const working = agent({ state: "working", since: 5000 });

    it("says it once, in the turn, where the answer will be written, and the strip leaves it there", () => {
        const html = screen(textOnly(), working);
        expect(html).toContain('data-testid="conversation-working"');
        expect(html).not.toContain('data-testid="conversation-state"');
        expect(says(html)).toBe(1);
    });

    it("says it once, in the strip, when the turn holds a step in progress that says what the agent does", () => {
        const html = screen(inAStep(), working);
        expect(html).not.toContain('data-testid="conversation-working"');
        expect(html).toContain('data-testid="conversation-state"');
        expect(says(html)).toBe(1);
    });

    it("keeps the control that goes back to the end, with the state, once the developer scrolled up", () => {
        const html = screen(textOnly(), working, { up: true });
        expect(html).toContain('data-testid="conversation-pill"');
        expect(html).toContain("Working");
    });

    it("keeps the sub-agents in the strip while the state line is left to the turn", () => {
        const subs: ConvSubagent[] = [{ id: "s1", description: "Review the diff", state: "running", started: 1000 }];
        const html = screen(textOnly(), working, { subs });
        expect(html).toContain("Review the diff");
        expect(html).not.toContain('data-testid="conversation-state"');
        expect(html).toContain('data-testid="conversation-working"');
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

    it("draws no empty strip when the turn says it and no sub-agent runs", () => {
        const strip = renderToStaticMarkup(<LiveStrip agent={working} inTurn scrolledUp={false} onEnd={() => {}} />);
        expect(strip).toBe("");
    });

    it("leaves the strip its line whenever the turn does not say the agent works", () => {
        const turn = textOnly();
        expect(turnSaysWorking(turn, false, working)).toBe(true);
        expect(turnSaysWorking(inAStep(), false, working), "a step in progress says it").toBe(false);
        expect(turnSaysWorking(turn, false, agent({ state: "waiting" })), "waiting for the developer").toBe(false);
        expect(
            turnSaysWorking(turn, false, agent({ state: "working", background: true })),
            "work in the background"
        ).toBe(false);
        expect(turnSaysWorking(turn, false, agent({ state: "idle" })), "idle").toBe(false);
        expect(turnSaysWorking(turn, false, undefined), "no agent state").toBe(false);
        expect(turnSaysWorking({ ...turn, ended: true }, false, working), "a turn that ended").toBe(false);
        expect(turnSaysWorking(turn, true, working), "a session that ended").toBe(false);
        expect(turnSaysWorking(undefined, false, working), "no turn").toBe(false);
    });

    it("has the view hand the strip what the turn says, from the last turn and the state of the agent", () => {
        expect(Strips).toHaveLength(1);
        expect(StripProps[0].inTurn).toBe("{inTurn}");
        expect(InTurn).toHaveLength(1);
        expect(InTurn[0]).toMatch(/turnSaysWorking\(lastTurn, state\.ended, agent\)/);
    });
});
