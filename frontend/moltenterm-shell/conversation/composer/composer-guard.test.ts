// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Only a key or a click of the writer sends a message, stops the agent, or answers a question or a permission request of the
// agent (FR-CONV-003, AC-6, AC-14, #3070): the model's sendFromField, sendFromFieldAfterClearing and stopFromField, and the card's
// pickFromCard, confirmFromCard, backFromCard, declineFromCard and decideFromCard, are called from the handlers of the views of the
// field's place and from nowhere else, so that no effect, subscription, timer, promise or event of the session can type into a
// terminal, press a key in an agent, approve a command or answer a question. The guard reads every source of the window: a call
// outside the views fails, so does a call in them that is not directly in a handler (a function named on..., or an inline
// function that is the value of an event attribute), and so does a handler that is called instead of handed to an element, or
// used anywhere but as an attribute's value. The cards of a question and of a permission take the keyboard only when the
// developer gives it (a click, a Tab): a focus() in them is in a handler too. The scan runs while the file is collected (no tree
// is read inside a test).

import { readdirSync, readFileSync } from "node:fs";
import { basename, join, relative, resolve } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const Root = resolve(__dirname, "../../../..");
const Guarded = new Set([
    "sendFromField",
    "sendFromFieldAfterClearing",
    "stopFromField",
    "pickFromCard",
    "confirmFromCard",
    "backFromCard",
    "declineFromCard",
    "decideFromCard",
]);
const ViewFile = "composer-view.tsx";
const ViewFiles = new Set([ViewFile, "composer-question.tsx", "composer-permission.tsx"]);
// The cards: what is drawn in the field's place for a request of the agent.
const CardFiles = new Set(["composer-question.tsx", "composer-permission.tsx"]);
const EventAttributes = new Set(["onClick", "onKeyDown", "onKeyUp", "onKeyPress", "onSubmit", "onPointerDown"]);
const HandlerName = /^on[A-Z]/;
const SourceFile = /\.[cm]?[jt]sx?$/;
const TestFile = /\.(test|spec)\.[cm]?[jt]sx?$/;
const MayCall = new RegExp([...Guarded, "focus"].join("|"));

function nameOfCall(call: ts.CallExpression): string {
    const callee = call.expression;
    if (ts.isIdentifier(callee)) {
        return callee.text;
    }
    return ts.isPropertyAccessExpression(callee) ? callee.name.text : "";
}

function enclosingFunction(node: ts.Node): ts.FunctionLikeDeclaration | undefined {
    for (let n = node.parent; n != null; n = n.parent) {
        if (
            ts.isArrowFunction(n) ||
            ts.isFunctionExpression(n) ||
            ts.isFunctionDeclaration(n) ||
            ts.isMethodDeclaration(n)
        ) {
            return n;
        }
    }
    return undefined;
}

// A function the window calls only through an event: the initializer of a const named on..., or the value of an event
// attribute written in place.
function isHandler(fn: ts.FunctionLikeDeclaration): boolean {
    const parent = fn.parent;
    if (ts.isVariableDeclaration(parent) && ts.isIdentifier(parent.name)) {
        return HandlerName.test(parent.name.text);
    }
    if (ts.isJsxExpression(parent) && ts.isJsxAttribute(parent.parent)) {
        return EventAttributes.has(parent.parent.name.getText());
    }
    return false;
}

function handlerNamesOf(sf: ts.SourceFile): Set<string> {
    const names = new Set<string>();
    const walk = (node: ts.Node) => {
        if (
            ts.isVariableDeclaration(node) &&
            ts.isIdentifier(node.name) &&
            HandlerName.test(node.name.text) &&
            node.initializer != null &&
            (ts.isArrowFunction(node.initializer) || ts.isFunctionExpression(node.initializer))
        ) {
            names.add(node.name.text);
        }
        ts.forEachChild(node, walk);
    };
    walk(sf);
    return names;
}

export function violationsOf(file: string, source: string): string[] {
    const sf = ts.createSourceFile(
        file,
        source,
        ts.ScriptTarget.Latest,
        true,
        /\.[cm]?tsx$/.test(file) ? ts.ScriptKind.TSX : ts.ScriptKind.TS
    );
    const inView = ViewFiles.has(basename(file));
    const inCard = CardFiles.has(basename(file));
    const handlers = inView ? handlerNamesOf(sf) : new Set<string>();
    const found: string[] = [];
    const where = (node: ts.Node) => `${file}:${sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1}`;
    const walk = (node: ts.Node) => {
        if (ts.isCallExpression(node)) {
            const name = nameOfCall(node);
            if (Guarded.has(name)) {
                if (!inView) {
                    found.push(`${where(node)}: ${name} is called outside the views of the field's place`);
                } else {
                    const fn = enclosingFunction(node);
                    if (fn == null || !isHandler(fn)) {
                        found.push(`${where(node)}: ${name} is called outside a key or click handler`);
                    }
                }
            }
            if (inCard && name === "focus") {
                const fn = enclosingFunction(node);
                if (fn == null || !isHandler(fn)) {
                    found.push(`${where(node)}: a card takes the keyboard only in a key or click handler`);
                }
            }
            if (inView && ts.isIdentifier(node.expression) && HandlerName.test(node.expression.text)) {
                found.push(`${where(node)}: ${node.expression.text} is called, not handed to an element`);
            }
        }
        if (
            inView &&
            ts.isIdentifier(node) &&
            handlers.has(node.text) &&
            !(ts.isVariableDeclaration(node.parent) && node.parent.name === node) &&
            !(ts.isJsxAttribute(node.parent) && node.parent.name === node) &&
            !(ts.isJsxExpression(node.parent) && ts.isJsxAttribute(node.parent.parent))
        ) {
            found.push(`${where(node)}: the handler ${node.text} is used other than as the value of an attribute`);
        }
        ts.forEachChild(node, walk);
    };
    walk(sf);
    return found;
}

function sourcesOf(dir: string): string[] {
    return (readdirSync(dir, { recursive: true, encoding: "utf8" }) as string[])
        .filter((f) => SourceFile.test(f) && !TestFile.test(f))
        .map((f) => join(dir, f));
}

// The proof of a fresh gesture (composer-fresh.ts) is made by that file alone: a Gesture made anywhere else is a card that skips
// the rule that keeps what was meant for the field from answering it.
const GestureMaker = /\bas\s+(?:unknown\s+as\s+)?Gesture\b|<Gesture>\s*\{/;
export function gestureMakersOf(files: Record<string, string>): string[] {
    return Object.entries(files)
        .filter(([, source]) => GestureMaker.test(source))
        .map(([file]) => file);
}

// The companion's permission card hands every answer to its caller from a click on the control it belongs to, and from nowhere
// else: an effect that answers, or a key handler that allows, would approve without the gesture the conversation's card relies on.
export function answerCallsOf(file: string, source: string): string[] {
    const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const found: string[] = [];
    const walk = (node: ts.Node) => {
        if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "onAnswer") {
            const fn = enclosingFunction(node);
            const parent = fn?.parent;
            const inClick =
                fn != null &&
                parent != null &&
                ts.isJsxExpression(parent) &&
                ts.isJsxAttribute(parent.parent) &&
                parent.parent.name.getText() === "onClick";
            if (!inClick) {
                found.push(
                    `${file}:${sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1}: onAnswer is called outside a click`
                );
            }
        }
        ts.forEachChild(node, walk);
    };
    walk(sf);
    return found;
}

const Violations: string[] = [];
const ViewsScanned = new Set<string>();
const Sources: Record<string, string> = {};
let Scanned = 0;
for (const file of sourcesOf(join(Root, "frontend"))) {
    const source = readFileSync(file, "utf8");
    if (/\bGesture\b/.test(source)) {
        Sources[relative(Root, file)] = source;
    }
    if (!MayCall.test(source)) {
        continue;
    }
    Scanned++;
    if (ViewFiles.has(basename(file))) {
        ViewsScanned.add(basename(file));
    }
    Violations.push(...violationsOf(relative(Root, file), source));
}
const PermissionCard = "frontend/moltenterm-shell/companion/companion-permission.tsx";
const CardAnswers = answerCallsOf(PermissionCard, readFileSync(join(Root, PermissionCard), "utf8"));

describe("what sends a message, stops the agent or answers the agent", () => {
    it("is a key or a click handler of the field's place, and nothing else", () => {
        expect(Violations).toEqual([]);
    });

    it("reads the views that send and answer, so that an empty scan cannot pass", () => {
        expect([...ViewsScanned].sort()).toEqual([...ViewFiles].sort());
        expect(Scanned).toBeGreaterThan(1);
    });

    it("has its proof of a fresh gesture made by composer-fresh.ts alone", () => {
        expect(Object.keys(Sources).length).toBeGreaterThan(1);
        expect(gestureMakersOf(Sources)).toEqual(["frontend/moltenterm-shell/conversation/composer/composer-fresh.ts"]);
    });

    it("has the companion's permission card answer from a click on its control and nowhere else", () => {
        expect(CardAnswers).toEqual([]);
    });
});

describe("the guard itself", () => {
    const view = (body: string) => violationsOf(`x/${ViewFile}`, body);
    const card = (body: string) => violationsOf("x/composer-question.tsx", body);

    it("accepts a handler handed to an element, and an event attribute written in place", () => {
        expect(
            view(`
                function V({ model }) {
                    const onSendClick = () => { model.sendFromField(); };
                    return <div><button onClick={onSendClick} /><button onClick={() => model.stopFromField()} /></div>;
                }`)
        ).toEqual([]);
    });

    it("refuses a send in an effect", () => {
        expect(
            view(`
                function V({ model }) {
                    useEffect(() => { model.sendFromField(); }, []);
                    return <div />;
                }`)
        ).toHaveLength(1);
    });

    it("refuses a send in a timer or a promise inside a handler", () => {
        expect(
            view(`
                function V({ model }) {
                    const onSendClick = () => { setTimeout(() => model.sendFromField(), 10); };
                    const onStopClick = () => { fetch("x").then(() => model.stopFromField()); };
                    return <div onClick={onSendClick} onKeyDown={onStopClick} />;
                }`)
        ).toHaveLength(2);
    });

    it("refuses a send in a function that is not a handler", () => {
        expect(
            view(`
                function V({ model }) {
                    const retry = () => model.sendFromFieldAfterClearing();
                    return <div onClick={retry} />;
                }`)
        ).toHaveLength(1);
    });

    it("refuses a handler that is called, or used as anything but an attribute's value", () => {
        expect(
            view(`
                function V({ model }) {
                    const onSendClick = () => model.sendFromField();
                    useEffect(onSendClick, []);
                    onSendClick();
                    return <div onClick={onSendClick} />;
                }`)
        ).toHaveLength(3);
    });

    it("refuses a send from any other file", () => {
        expect(violationsOf("x/other.ts", `const onClick = () => composerOf("b").sendFromField();`)).toHaveLength(1);
        expect(violationsOf("x/other.tsx", `function f(m) { m.stopFromField(); }`)).toHaveLength(1);
    });

    it("accepts an answer in a click handler of a card, written in the attribute or named", () => {
        expect(
            card(`
                function Q({ model, request }) {
                    const onKeyDown = (e) => { model.card.declineFromCard(request, g); };
                    return <div onKeyDown={onKeyDown}><button onClick={() => model.card.pickFromCard(request, 0, 1, g)} /></div>;
                }`)
        ).toEqual([]);
    });

    it("refuses an answer, an approval or a decline from an effect, a timer or a function that is not a handler", () => {
        expect(
            card(`
                function Q({ model, request }) {
                    useEffect(() => { model.card.decideFromCard(request, "allow", g); }, []);
                    const later = () => model.card.declineFromCard(request, g);
                    const onPick = () => { setTimeout(() => model.card.pickFromCard(request, 0, 0, g), 10); };
                    return <div onClick={later} onKeyDown={onPick} />;
                }`)
        ).toHaveLength(3);
    });

    it("refuses an answer of a card from any other file", () => {
        expect(
            violationsOf("x/other.tsx", `function f(m, r, g) { m.card.decideFromCard(r, "allow", g); }`)
        ).toHaveLength(1);
        expect(violationsOf("x/composer-card.ts", `function f(m, r, g) { m.confirmFromCard(r, g); }`)).toHaveLength(1);
    });

    it("refuses a card that takes the keyboard outside a key or click handler", () => {
        expect(
            card(`
                function Q({ root }) {
                    useEffect(() => { root.current.focus(); }, []);
                    const onKeyDown = () => { root.current.focus(); };
                    return <div onKeyDown={onKeyDown} />;
                }`)
        ).toHaveLength(1);
        expect(
            violationsOf(
                "x/composer-view.tsx",
                `function V({ el }) { useEffect(() => { el.focus(); }, []); return null; }`
            )
        ).toEqual([]);
    });

    it("finds a proof of a gesture made anywhere but where it is judged", () => {
        expect(
            gestureMakersOf({ "a.ts": "const g = {} as unknown as Gesture;", "b.ts": "const g = {} as Gesture;" })
        ).toEqual(["a.ts", "b.ts"]);
        expect(gestureMakersOf({ "c.ts": "function f(g: Gesture) { return g; }" })).toEqual([]);
    });

    it("finds an approval of the companion's card that is not a click", () => {
        expect(
            answerCallsOf(
                "x/card.tsx",
                `function C({ onAnswer }) {
                    useEffect(() => { onAnswer("allow"); }, []);
                    return <div onKeyDown={() => onAnswer("allow")}><button onClick={() => onAnswer("deny")} /></div>;
                }`
            )
        ).toHaveLength(2);
    });
});
