// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Only a key or a click of the writer sends a message or stops the agent (FR-CONV-003, AC-6, #3070): the model's sendFromField,
// sendFromFieldAfterClearing and stopFromField are called from the message field's handlers and from nowhere else, so that no effect,
// subscription, timer, promise or event of the session can type into a terminal or press a key in an agent. The guard reads
// every source of the window: a call outside composer-view.tsx fails, so does a call in it that is not directly in a handler
// (a function named on..., or an inline function that is the value of an event attribute), and so does a handler that is
// called instead of handed to an element, or used anywhere but as an attribute's value. The scan runs while the file is
// collected (no tree is read inside a test).

import { readdirSync, readFileSync } from "node:fs";
import { basename, join, relative, resolve } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const Root = resolve(__dirname, "../../../..");
const Guarded = new Set(["sendFromField", "sendFromFieldAfterClearing", "stopFromField"]);
const ViewFile = "composer-view.tsx";
const EventAttributes = new Set(["onClick", "onKeyDown", "onKeyUp", "onKeyPress", "onSubmit", "onPointerDown"]);
const HandlerName = /^on[A-Z]/;
const SourceFile = /\.[cm]?[jt]sx?$/;
const TestFile = /\.(test|spec)\.[cm]?[jt]sx?$/;
const MayCall = new RegExp([...Guarded].join("|"));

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
    const inView = basename(file) === ViewFile;
    const handlers = inView ? handlerNamesOf(sf) : new Set<string>();
    const found: string[] = [];
    const where = (node: ts.Node) => `${file}:${sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1}`;
    const walk = (node: ts.Node) => {
        if (ts.isCallExpression(node)) {
            const name = nameOfCall(node);
            if (Guarded.has(name)) {
                if (!inView) {
                    found.push(`${where(node)}: ${name} is called outside ${ViewFile}`);
                } else {
                    const fn = enclosingFunction(node);
                    if (fn == null || !isHandler(fn)) {
                        found.push(`${where(node)}: ${name} is called outside a key or click handler`);
                    }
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

const Violations: string[] = [];
let Scanned = 0;
let ViewScanned = false;
for (const file of sourcesOf(join(Root, "frontend"))) {
    const source = readFileSync(file, "utf8");
    if (!MayCall.test(source)) {
        continue;
    }
    Scanned++;
    ViewScanned = ViewScanned || basename(file) === ViewFile;
    Violations.push(...violationsOf(relative(Root, file), source));
}

describe("what sends a message or stops the agent", () => {
    it("is a key or a click handler of the field, and nothing else", () => {
        expect(Violations).toEqual([]);
    });

    it("reads the view that sends, so that an empty scan cannot pass", () => {
        expect(ViewScanned).toBe(true);
        expect(Scanned).toBeGreaterThan(1);
    });
});

describe("the guard itself", () => {
    const view = (body: string) => violationsOf(`x/${ViewFile}`, body);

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
});
