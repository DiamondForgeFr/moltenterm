// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Only a key or a click of the writer sends a message, stops the agent, or answers a question or a permission request of the
// agent (FR-CONV-003, AC-6, AC-14, #3070, #842): the model's sendFromField, sendFromFieldAnyway, sendFromFieldAfterClearing,
// sendAgainFromField and stopFromField, and the card's pickFromCard, confirmFromCard, backFromCard, declineFromCard, decideFromCard,
// openRiskFromCard and leaveRiskFromCard, are called from the handlers of the views of the
// field's place and from nowhere else, so that no effect, subscription, timer, promise or event of the session can type into a
// terminal, press a key in an agent, approve a command or answer a question. The same holds for what the field adds to a message
// (AC-7 to AC-9): addImagesFromGesture (a paste, a drop, a chosen file), capturePageFromGesture and
// followCaretFromGesture (the keys and the caret of the writer) are the only entries that keep an image, take a picture of a page
// or read the project's files and the agent's commands for a list; they are called from handlers of the views alone, and the
// calls to wavesrv they lead to are made by the model through the window's deps, and by nothing else. The guard reads every
// source of the window: a call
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
    "sendFromFieldAnyway",
    "sendFromFieldAfterClearing",
    "sendAgainFromField",
    "sendFromOutbox",
    "cancelFromOutbox",
    "stopFromField",
    "pickFromCard",
    "confirmFromCard",
    "backFromCard",
    "declineFromCard",
    "decideFromCard",
    "openRiskFromCard",
    "leaveRiskFromCard",
    "addImagesFromGesture",
    "capturePageFromGesture",
    "followCaretFromGesture",
    "closeFromScreen",
]);
const ViewFile = "composer-view.tsx";
// live-view.tsx: the agent's live screen, whose close control presses Escape in it (#3221).
const ViewFiles = new Set([ViewFile, "composer-question.tsx", "composer-permission.tsx", "live-view.tsx"]);
// The cards: what is drawn in the field's place for a request of the agent.
const CardFiles = new Set(["composer-question.tsx", "composer-permission.tsx"]);
const EventAttributes = new Set([
    "onClick",
    "onKeyDown",
    "onKeyUp",
    "onKeyPress",
    "onSubmit",
    "onPointerDown",
    "onPaste",
    "onDrop",
    "onChange",
    "onSelect",
]);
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
// So does the opening of a risk, and the way back from it.
const CardAnswerNames = new Set(["onAnswer", "onOpenRisk", "onBack"]);
export function answerCallsOf(file: string, source: string): string[] {
    const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const found: string[] = [];
    const walk = (node: ts.Node) => {
        if (
            ts.isCallExpression(node) &&
            ts.isIdentifier(node.expression) &&
            CardAnswerNames.has(node.expression.text)
        ) {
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
                    `${file}:${sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1}: ${node.expression.text} is called outside a click`
                );
            }
        }
        ts.forEachChild(node, walk);
    };
    walk(sf);
    return found;
}

// The commands that carry an image's bytes, drop a copy, list the agent's folder and its commands, or change the terminal's draft
// are called through the window's deps by the model and by nothing else: the wire functions only from the window's own file, and
// the deps of the attachments only from their model, which its gestures and the shared draft lead to.
const WireCall =
    /\b(stageConversationImage|readConversationImage|dropConversationImages|listConversationFiles|listConversationCommands|askConversationDraft|followConversationDraft)\s*\(/;
const WireFiles = new Set(["composer-wire.ts", "composer-window.ts"]);
export function wireCallsOf(files: Record<string, string>): string[] {
    return Object.entries(files)
        .filter(([file, source]) => !WireFiles.has(basename(file)) && WireCall.test(source))
        .map(([file]) => file);
}

const DepsCall = /\.\s*(stage|readImage|listFiles|listCommands|capturePage)(\?\.)?\s*\(/;
const DepsFile = "composer-attach.ts";
export function depsCallsOf(files: Record<string, string>): string[] {
    return Object.entries(files)
        .filter(([file, source]) => basename(file) !== DepsFile && DepsCall.test(source))
        .map(([file]) => file);
}

// The agent's live screen (#3221) is answered by the developer's own keys: nothing of the conversation writes to the terminal
// under it, but the Escape of its close control, in its model.
const TerminalWrite =
    /\bterminal\s*\.\s*(write|writeln)\s*\(|\.\s*(input|paste|triggerDataEvent|sendDataHandler|sendDataToController)\s*\(/;
const LiveModelFile = "live-model.ts";
export function terminalWritesOf(files: Record<string, string>): string[] {
    return Object.entries(files).flatMap(([file, source]) =>
        source
            .split("\n")
            .filter((line) => TerminalWrite.test(line))
            .filter((line) => basename(file) !== LiveModelFile || !line.includes(".input(EscapeKey, true)"))
            // Nothing is written: it says when the terminal drew what came before.
            .filter((line) => basename(file) !== "live-term.ts" || !line.includes('terminal.write("", () =>'))
            .map((line) => `${file}: ${line.trim()}`)
    );
}

// A drop from another application is a gesture, and what it carries as an address is never fetched: the field reads the files
// of a drop and takes no other way to the network than the window's own calls to wavesrv.
const NetworkCall =
    /\b(fetch|XMLHttpRequest|sendBeacon|EventSource|WebSocket)\b\s*[(.]|\bnew\s+(Image|XMLHttpRequest|EventSource|WebSocket)\b/;
export function networkCallsOf(files: Record<string, string>): string[] {
    return Object.entries(files)
        .filter(([, source]) => NetworkCall.test(source))
        .map(([file]) => file);
}

const Violations: string[] = [];
const ViewsScanned = new Set<string>();
const NetworkSources: Record<string, string> = {};
const Sources: Record<string, string> = {};
const WireSources: Record<string, string> = {};
const DepsSources: Record<string, string> = {};
const LiveSources: Record<string, string> = {};
let Scanned = 0;
for (const file of sourcesOf(join(Root, "frontend"))) {
    const source = readFileSync(file, "utf8");
    if (/\bGesture\b/.test(source)) {
        Sources[relative(Root, file)] = source;
    }
    if (WireCall.test(source) || basename(file) === "composer-wire.ts") {
        WireSources[relative(Root, file)] = source;
    }
    if (file.includes(`${join("moltenterm-shell", "conversation")}`) && !file.endsWith("composer-window.ts")) {
        DepsSources[relative(Root, file)] = source;
    }
    if (file.includes(join("moltenterm-shell", "conversation", "composer"))) {
        NetworkSources[relative(Root, file)] = source;
    }
    if (/\bliveTermAtom\b|\bLiveTerm\b/.test(source) && file.includes("moltenterm-shell")) {
        LiveSources[relative(Root, file)] = source;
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

    it("has the calls to wavesrv for the images, the files and the commands made by the window's own file alone", () => {
        expect(Object.keys(WireSources).some((f) => f.endsWith("composer-wire.ts"))).toBe(true);
        expect(Object.keys(WireSources).some((f) => f.endsWith("composer-window.ts"))).toBe(true);
        expect(wireCallsOf(WireSources)).toEqual([]);
    });

    it("has the model of the attachments alone call the window's deps that stage, list or capture", () => {
        expect(Object.keys(DepsSources).some((f) => f.endsWith(DepsFile))).toBe(true);
        expect(depsCallsOf(DepsSources)).toEqual([]);
    });

    it("fetches nothing: a dropped address is never loaded, and no field of the composer reaches the network itself", () => {
        expect(Object.keys(NetworkSources).some((f) => f.endsWith("composer-view.tsx"))).toBe(true);
        expect(Object.keys(NetworkSources).some((f) => f.endsWith("composer-attach.ts"))).toBe(true);
        expect(networkCallsOf(NetworkSources)).toEqual([]);
    });
});

describe("what types in the agent's live screen", () => {
    it("is the developer's own keys, and the Escape of its close control", () => {
        expect(Object.keys(LiveSources).some((f) => f.endsWith(LiveModelFile))).toBe(true);
        expect(Object.keys(LiveSources).some((f) => f.endsWith("live-view.tsx"))).toBe(true);
        expect(terminalWritesOf(LiveSources)).toEqual([]);
    });

    it("is found anywhere else, and for any other key", () => {
        expect(
            terminalWritesOf({
                "a/live-model.ts": 'term.terminal.input(EscapeKey, true);\nterm.terminal.input("\\r", true);',
                "a/live-view.tsx": "term.terminal.paste(draft);",
                "a/live-term.ts": 'term.terminal.write("x", () => {});\nterm.terminal.write("", () => {});',
            })
        ).toHaveLength(3);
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

    it("accepts the entries that keep an image or read a list in a paste, a drop, a change, a selection or a click", () => {
        expect(
            view(`
                function V({ model }) {
                    const onPaste = (e) => { model.attach.addImagesFromGesture(files(e)); };
                    const onChange = (e) => { model.attach.followCaretFromGesture(e.target.value, 3); };
                    return <div onDrop={(e) => model.attach.addImagesFromGesture(files(e))}
                        onClick={() => model.attach.followCaretFromGesture("@", 1)}>
                        <textarea onPaste={onPaste} onChange={onChange} onSelect={() => model.attach.followCaretFromGesture("", 0)} />
                        <button onClick={() => { void model.attach.capturePageFromGesture(); }} />
                    </div>;
                }`)
        ).toEqual([]);
    });

    it("refuses an image kept, a page captured or a list read from an effect, a timer or a promise", () => {
        expect(
            view(`
                function V({ model, files }) {
                    useEffect(() => { model.attach.addImagesFromGesture(files); }, [files]);
                    useEffect(() => { void model.attach.capturePageFromGesture(); }, []);
                    const onPaste = () => { setTimeout(() => void model.attach.capturePageFromGesture(), 10); };
                    const onDrop = () => { fetch("x").then(() => model.attach.followCaretFromGesture("@", 1)); };
                    return <div onPaste={onPaste} onDrop={onDrop} />;
                }`)
        ).toHaveLength(4);
    });

    it("refuses those entries from any other file, and from a function that is not a handler", () => {
        expect(
            violationsOf("x/other.tsx", `function f(m, files) { m.attach.addImagesFromGesture(files); }`)
        ).toHaveLength(1);
        expect(violationsOf("x/composer-attach.ts", `function f(m) { m.capturePageFromGesture(); }`)).toHaveLength(1);
        expect(
            view(`
                function V({ model }) {
                    const later = () => model.attach.capturePageFromGesture();
                    return <div onClick={later} />;
                }`)
        ).toHaveLength(1);
    });

    it("finds a call to the wire functions of the images and lists from anywhere but the window's file", () => {
        expect(
            wireCallsOf({
                "a/composer-window.ts": "const x = stageConversationImage(b, d);",
                "a/composer-wire.ts": "export async function listConversationFiles(b, q, p) {}",
                "a/composer-view.tsx": "const r = await listConversationCommands(blockId);",
                "a/other.ts": "dropConversationImages(b, ids)",
                "a/draft.ts": "void askConversationDraft(b, edit, null);",
                "a/quiet.ts": "const unrelated = 1;",
            })
        ).toEqual(["a/composer-view.tsx", "a/other.ts", "a/draft.ts"]);
    });

    it("finds a call to the deps that stage, list or capture from anywhere but the model of the attachments", () => {
        expect(
            depsCallsOf({
                "a/composer-attach.ts": "await this.host.deps.stage(data);",
                "a/composer-model.ts": "const r = await this.deps.attach.listFiles(q);",
                "a/composer-view.tsx": "await deps.capturePage();",
                "a/composer-field.tsx": "await deps.readImage?.(id);",
                "a/quiet.ts": "const unrelated = 1;",
            })
        ).toEqual(["a/composer-model.ts", "a/composer-view.tsx", "a/composer-field.tsx"]);
    });

    it("finds a call that reaches the network, and leaves a word that only looks like one", () => {
        expect(
            networkCallsOf({
                "a/composer-view.tsx": "const r = await fetch(e.dataTransfer.getData('text/uri-list'));",
                "a/composer-attach.ts": "const x = new Image(); x.src = url;",
                "a/composer-wire.ts": "const s = new WebSocket(url);",
                "a/quiet.ts": "const fetched = 1; const prefetchable = fetchedAt;",
            })
        ).toEqual(["a/composer-view.tsx", "a/composer-attach.ts", "a/composer-wire.ts"]);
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
                    useEffect(() => { onOpenRisk(); }, []);
                    return <div onKeyDown={() => onAnswer("allow")}><button onClick={() => onAnswer("deny")} /></div>;
                }`
            )
        ).toHaveLength(3);
    });
});
