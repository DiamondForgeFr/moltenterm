// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
    armKeysScript,
    awaitKeysScript,
    captureParams,
    captureTargetSize,
    CdpAllowedMethods,
    cdpMethodAllowed,
    disarmKeysScript,
    downloadHost,
    expectedSignature,
    flattenBitmapOnWhite,
    guestKeyEvents,
    holdsPage,
    inputHostMatches,
    insertTextParams,
    insertTextScript,
    InspectElementSource,
    InspectFocusedScript,
    inspectFocusedScript,
    inspectParams,
    inspectPointScript,
    isClipboardChord,
    isMoltenOperation,
    isSyntheticInputMethod,
    isTakeoverKey,
    isTakeoverMouse,
    KeyFenceMs,
    nativeKeySignature,
    nativeMouseSignature,
    navigateParams,
    NeverDebuggerMethods,
    OpInsertText,
    pageSignature,
    pageTextParams,
    pageTextScript,
    redirectLeavesHost,
    sanitizeEmulationParams,
    sanitizeInputParams,
    sensitiveFrameSource,
    setFieldParams,
    SetFieldSource,
    slimAxTree,
    SyntheticInputExpiryMs,
    SyntheticInputLedger,
    validRegistration,
    webviewKey,
} from "./moltenterm-browseragent-policy";

describe("DevTools allow-list (DS-BRW-012)", () => {
    it("allows the page, accessibility, DOM, input and emulation methods the tools use", () => {
        for (const method of [
            "Page.getNavigationHistory",
            "Page.getLayoutMetrics",
            "Accessibility.getFullAXTree",
            "DOM.getBoxModel",
            "Input.dispatchMouseEvent",
            "Emulation.setDeviceMetricsOverride",
        ]) {
            expect(cdpMethodAllowed(method)).toBe(true);
        }
    });

    it("never allows credentials, storage, targets, interception or raw passthrough", () => {
        for (const method of [
            "Network.getCookies",
            "Network.getAllCookies",
            "Network.setCookie",
            "Network.getResponseBody",
            "Storage.getCookies",
            "Storage.clearDataForOrigin",
            "IndexedDB.requestData",
            "DOMStorage.getDOMStorageItems",
            "CacheStorage.requestEntries",
            "Target.createTarget",
            "Target.attachToTarget",
            "Browser.close",
            "Fetch.enable",
            "Runtime.evaluate",
            "Runtime.callFunctionOn",
            "DOM.setFileInputFiles",
            // #2956: Chromium commits them to the window's focused widget, a terminal of the tab view included.
            "Input.insertText",
            "Input.imeSetComposition",
            "Page.navigate ",
            "page.navigate",
            "",
            null,
            undefined,
            42,
        ]) {
            expect(cdpMethodAllowed(method)).toBe(false);
        }
    });

    // #663: the allow-list is exactly what wavesrv sends, read from the Go sources (MoltenTerm's own Molten.*
    // operations aside), so a method no tool uses can never be called.
    it("matches the DevTools methods pkg/molten/browseragent sends", () => {
        const dir = path.join(__dirname, "..", "pkg", "molten", "browseragent");
        const used = new Set<string>();
        for (const name of fs.readdirSync(dir)) {
            if (!name.endsWith(".go") || name.endsWith("_test.go")) {
                continue;
            }
            const code = fs
                .readFileSync(path.join(dir, name), "utf8")
                .split("\n")
                .filter((line) => !line.trim().startsWith("//"))
                .join("\n");
            for (const match of code.matchAll(/"([A-Z][A-Za-z]*\.[a-z][A-Za-z]*)"/g)) {
                if (!match[1].startsWith("Molten.")) {
                    used.add(match[1]);
                }
            }
        }
        expect(used.size).toBeGreaterThan(0);
        expect([...CdpAllowedMethods].sort()).toEqual([...used].sort());
    });

    it("tells the agent's own input from the user's", () => {
        expect(isSyntheticInputMethod("Input.dispatchKeyEvent")).toBe(true);
        expect(isSyntheticInputMethod("Page.navigate")).toBe(false);
        expect(isTakeoverKey({ type: "keyDown" })).toBe(true);
        expect(isTakeoverKey({ type: "keyUp" })).toBe(false);
        expect(isTakeoverMouse({ type: "mouseDown" })).toBe(true);
        expect(isTakeoverMouse({ type: "mouseMove" })).toBe(false);
        expect(isTakeoverMouse({ type: "mouseWheel" })).toBe(false);
    });

    it("accepts only well-formed webview registrations", () => {
        expect(validRegistration("block", "tab", 12)).toBe(true);
        expect(validRegistration("", "tab", 12)).toBe(false);
        expect(validRegistration("block", "x".repeat(201), 12)).toBe(false);
        expect(validRegistration("block", "tab", 1.5)).toBe(false);
        expect(validRegistration("block", "tab", -1)).toBe(false);
        expect(validRegistration({}, "tab", 3)).toBe(false);
        expect(webviewKey("b", "t")).toBe("b/t");
    });

    it("counts any loaded document but a blank one as a page to keep (#375)", () => {
        expect(holdsPage("https://odoo.example/web#action=1")).toBe(true);
        expect(holdsPage("http://localhost:8069/")).toBe(true);
        expect(holdsPage("file:///tmp/page.html")).toBe(true);
        expect(holdsPage("about:blank")).toBe(false);
        expect(holdsPage("")).toBe(false);
        expect(holdsPage(undefined)).toBe(false);
    });
});

describe("MoltenTerm operations (FR-BRW-009)", () => {
    it("are not DevTools methods and keep Runtime off the allow-list", () => {
        expect(isMoltenOperation("Molten.navigate")).toBe(true);
        expect(isMoltenOperation("Molten.pageText")).toBe(true);
        expect(isMoltenOperation("Molten.capture")).toBe(true);
        expect(isMoltenOperation("Molten.evaluate")).toBe(false);
        expect(isMoltenOperation("Runtime.evaluate")).toBe(false);
        expect(cdpMethodAllowed("Molten.navigate")).toBe(false);
        expect(cdpMethodAllowed("Runtime.evaluate")).toBe(false);
    });

    it("navigate loads http and https pages only", () => {
        expect(navigateParams({ url: "https://example.com/a?b=1", timeoutms: 5000 })).toEqual({
            url: "https://example.com/a?b=1",
            timeoutMs: 5000,
        });
        expect(navigateParams({ url: "http://localhost:3000" })?.timeoutMs).toBe(30000);
        expect(navigateParams({ history: { index: 2, expect: "https://x.example/a" } })).toEqual({
            history: { index: 2, expect: "https://x.example/a" },
            timeoutMs: 30000,
        });
        expect(navigateParams({ history: { index: 0, expect: "about:blank" } })?.history.index).toBe(0);
        expect(navigateParams({ history: { index: -1, expect: "https://x.example" } })).toBe(null);
        expect(navigateParams({ history: { index: 1.5, expect: "https://x.example" } })).toBe(null);
        expect(navigateParams({ history: { index: 1, expect: "file:///etc/passwd" } })).toBe(null);
        expect(navigateParams({ history: { index: 1, expect: "https://x.example" }, url: "https://x.example" })).toBe(
            null
        );
        expect(navigateParams({ url: "https://x.example", timeoutms: 999999 })?.timeoutMs).toBe(30000);
        for (const url of [
            "file:///etc/passwd",
            "javascript:alert(1)",
            "data:text/html,x",
            "about:blank",
            "chrome://settings",
            "devtools://devtools",
            "https://user:pw@example.com",
            "not a url",
            "https://" + "a".repeat(9000) + ".com",
            42,
        ]) {
            expect(navigateParams({ url })).toBe(null);
        }
    });

    it("sends only what the reading tools use of the accessibility tree", () => {
        const slim = slimAxTree({
            nodes: [
                {
                    nodeId: "1",
                    ignored: false,
                    ignoredReasons: [{ name: "x" }],
                    role: { type: "role", value: "button" },
                    name: { type: "computedString", value: "Go", sources: [{ type: "contents" }] },
                    properties: [
                        { name: "focusable", value: { type: "booleanOrUndefined", value: true } },
                        { name: "disabled", value: { type: "boolean", value: true } },
                    ],
                    childIds: ["2"],
                    backendDOMNodeId: 7,
                    frameId: "F",
                },
            ],
        });
        expect(slim).toEqual({
            nodes: [
                {
                    nodeId: "1",
                    ignored: false,
                    role: { value: "button" },
                    name: { value: "Go" },
                    properties: [{ name: "disabled", value: { value: true } }],
                    childIds: ["2"],
                    backendDOMNodeId: 7,
                },
            ],
        });
        expect(slimAxTree(null)).toEqual({ nodes: [] });
    });

    it("stops a redirect that leaves the host", () => {
        expect(redirectLeavesHost("https://a.example/x", "https://a.example/y")).toBe(false);
        expect(redirectLeavesHost("https://a.example/x", "https://b.example/y")).toBe(true);
        expect(redirectLeavesHost("http://127.0.0.1:3000/", "http://127.0.0.1:4000/")).toBe(true);
        expect(redirectLeavesHost("https://a.example/", "not a url")).toBe(true);
    });

    it("page text takes a bounded size and its script is fixed", () => {
        expect(pageTextParams({ maxchars: 50000 })).toEqual({ maxChars: 50000 });
        expect(pageTextParams({ maxchars: 1e12 })).toEqual({ maxChars: 2000000 });
        expect(pageTextParams({ maxchars: "50000" })).toBe(null);
        expect(pageTextParams({ maxchars: 0 })).toBe(null);
        const script = pageTextScript(123.9);
        expect(script).toContain("slice(0, 123)");
        expect(script).toContain("innerText");
        expect(script).not.toContain("value");
    });

    it("capture checks its region, size and format", () => {
        expect(captureParams({ format: "gif" })).toBe(null);
        expect(captureParams({ format: "jpeg" })).toEqual({
            maxSide: 1568,
            scale: 1,
            format: "jpeg",
            quality: 80,
            maxBytes: 1 << 20,
        });
        expect(captureParams({ format: "png", clip: { x: 10, y: 20, width: 100, height: 50 } })?.clip).toEqual({
            x: 10,
            y: 20,
            width: 100,
            height: 50,
        });
        expect(captureParams({ format: "png", clip: { x: -1, y: 0, width: 10, height: 10 } })).toBe(null);
        expect(captureParams({ format: "png", clip: { x: 0, y: 0, width: 0, height: 10 } })).toBe(null);
        expect(captureParams({ format: "png", clip: { x: 0, y: 0, width: NaN, height: 10 } })).toBe(null);
        expect(captureParams({ format: "jpeg", scale: 5, quality: 1000, maxside: 1e9 })).toMatchObject({
            scale: 1,
            quality: 100,
            maxSide: 4096,
        });
    });

    it("draws a transparent page over white", () => {
        const bitmap = new Uint8Array([0, 0, 0, 0, 10, 20, 30, 255, 50, 50, 50, 128]);
        flattenBitmapOnWhite(bitmap);
        expect([...bitmap]).toEqual([255, 255, 255, 255, 10, 20, 30, 255, 177, 177, 177, 255]);
    });

    it("scales a capture to the long side, never up", () => {
        expect(captureTargetSize(2560, 1600, 1568, 1)).toEqual({ width: 1568, height: 980 });
        expect(captureTargetSize(800, 600, 1568, 1)).toEqual({ width: 800, height: 600 });
        expect(captureTargetSize(800, 600, 1568, 0.5)).toEqual({ width: 400, height: 300 });
        expect(captureTargetSize(0, 0, 1568, 1)).toEqual({ width: 0, height: 0 });
    });
});

describe("input sanitising (FR-BRW-010)", () => {
    it("rebuilds mouse events from known fields and refuses anything else", () => {
        expect(
            sanitizeInputParams("Input.dispatchMouseEvent", {
                type: "mousePressed",
                x: 10,
                y: 20,
                button: "left",
                buttons: 1,
                clickCount: 2,
                modifiers: 8,
                pointerType: "pen",
            })
        ).toEqual({ type: "mousePressed", x: 10, y: 20, button: "left", buttons: 1, clickCount: 2, modifiers: 8 });
        expect(
            sanitizeInputParams("Input.dispatchMouseEvent", { type: "mouseWheel", x: 1, y: 1, deltaY: 300 })
        ).toMatchObject({ deltaX: 0, deltaY: 300 });
        for (const bad of [
            { type: "mouseDragStart", x: 1, y: 1 },
            { type: "mousePressed", x: Number.NaN, y: 1 },
            { type: "mousePressed", x: 1, y: 1, button: "back" },
            { type: "mousePressed", x: 1, y: 1, clickCount: 9 },
            { type: "mousePressed", x: 1, y: 1, modifiers: 99 },
            { type: "mouseWheel", x: 1, y: 1, deltaY: 1e9 },
        ]) {
            expect(sanitizeInputParams("Input.dispatchMouseEvent", bad)).toBeNull();
        }
    });

    it("keeps editing commands to selection and undo, never the clipboard", () => {
        const out = sanitizeInputParams("Input.dispatchKeyEvent", {
            type: "rawKeyDown",
            key: "a",
            code: "KeyA",
            windowsVirtualKeyCode: 65,
            modifiers: 4,
            commands: ["selectAll", "paste", "copy", "cut", "undo"],
        });
        expect(out.commands).toEqual(["selectAll", "undo"]);
        expect(
            sanitizeInputParams("Input.dispatchKeyEvent", { type: "keyDown", key: "v", commands: ["paste"] }).commands
        ).toBeUndefined();
        expect(sanitizeInputParams("Input.dispatchKeyEvent", { type: "keyDown", key: "x".repeat(40) })).toBeNull();
        expect(
            sanitizeInputParams("Input.dispatchKeyEvent", { type: "keyDown", key: "a", text: "far too long" })
        ).toBeNull();
        // #2956: text is no input event any more: it goes through Molten.insertText.
        expect(sanitizeInputParams("Input.insertText", { text: "hello" })).toBeNull();
        expect(insertTextParams({ text: "hello", moltenhost: "example.com" })).toEqual({
            text: "hello",
            host: "example.com",
        });
        expect(insertTextParams({ text: "x".repeat(10001), moltenhost: "example.com" })).toBeNull();
        expect(insertTextParams({ text: "" })).toBeNull();
        expect(insertTextParams({ text: 42 })).toBeNull();
        expect(sanitizeInputParams("Input.dispatchTouchEvent", { type: "touchStart" })).toBeNull();
    });

    it("bounds the emulated viewport and never emulates a mobile device", () => {
        expect(sanitizeEmulationParams({ width: 390, height: 844, deviceScaleFactor: 3, mobile: true })).toEqual({
            width: 390,
            height: 844,
            deviceScaleFactor: 0,
            mobile: false,
        });
        expect(sanitizeEmulationParams({ width: 50, height: 844 })).toBeNull();
        expect(sanitizeEmulationParams({ width: 390.5, height: 844 })).toBeNull();
        expect(sanitizeEmulationParams({ width: 5000, height: 844 })).toBeNull();
    });
});

describe("takeover by sequence (FR-BRW-008 AC7, FR-BRW-010)", () => {
    const mouse = (x: number, y: number, button = "left") => ({ kind: "mouse" as const, button, x, y });
    const key = (k: string, code = "") => ({ kind: "key" as const, key: k, code });

    it("claims each dispatched input once per observer, oldest first", () => {
        const ledger = new SyntheticInputLedger();
        const a = ledger.expect(1, mouse(10, 10), 0);
        const b = ledger.expect(1, mouse(10, 10), 1);
        expect(b).toBeGreaterThan(a);
        expect(ledger.claim(1, "native", mouse(10, 10), 5)).toBe(true);
        expect(ledger.claim(1, "native", mouse(10, 10), 5)).toBe(true);
        expect(ledger.claim(1, "native", mouse(10, 10), 5)).toBe(false);
        expect(ledger.claim(1, "page", mouse(11, 9), 6)).toBe(true);
        expect(ledger.pending(1, 7)).toBe(1);
        expect(ledger.claim(1, "page", mouse(10, 10), 7)).toBe(true);
        expect(ledger.pending(1, 8)).toBe(0);
    });

    it("never takes input that does not match: another point, button, key, tab or kind", () => {
        const ledger = new SyntheticInputLedger();
        ledger.expect(1, mouse(10, 10), 0);
        ledger.expect(1, key("a", "KeyA"), 0);
        expect(ledger.claim(1, "native", mouse(40, 10), 1)).toBe(false);
        expect(ledger.claim(1, "native", mouse(10, 10, "right"), 1)).toBe(false);
        expect(ledger.claim(2, "native", mouse(10, 10), 1)).toBe(false);
        expect(ledger.claim(1, "native", key("b", "KeyB"), 1)).toBe(false);
        expect(ledger.claim(1, "native", key("a", "KeyQ"), 1)).toBe(false);
        expect(ledger.claim(1, "native", key("a", ""), 1)).toBe(true);
    });

    it("matches native points scaled by the page zoom", () => {
        const ledger = new SyntheticInputLedger();
        ledger.expect(1, mouse(100, 50), 0);
        expect(ledger.claim(1, "native", mouse(150, 75), 1, 1.5)).toBe(true);
    });

    it("forgets entries after the expiry, and a forgotten tab", () => {
        const ledger = new SyntheticInputLedger();
        ledger.expect(1, mouse(10, 10), 0);
        expect(ledger.claim(1, "native", mouse(10, 10), SyntheticInputExpiryMs)).toBe(false);
        ledger.expect(1, mouse(10, 10), 0);
        ledger.forget(1);
        expect(ledger.claim(1, "native", mouse(10, 10), 1)).toBe(false);
    });

    it("expects presses and key downs only", () => {
        expect(
            expectedSignature("Input.dispatchMouseEvent", { type: "mousePressed", button: "left", x: 1, y: 2 })
        ).toEqual(mouse(1, 2));
        expect(expectedSignature("Input.dispatchMouseEvent", { type: "mouseMoved", x: 1, y: 2 })).toBeNull();
        expect(expectedSignature("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "w", code: "KeyW" })).toEqual(
            key("w", "KeyW")
        );
        expect(expectedSignature("Input.dispatchKeyEvent", { type: "keyUp", key: "w" })).toBeNull();
        expect(expectedSignature("Input.insertText", { text: "x" })).toBeNull();
    });

    it("reads the observers' events, and a report it cannot read is nobody's", () => {
        expect(nativeMouseSignature({ type: "mouseDown", button: "left", x: 3, y: 4 })).toEqual(mouse(3, 4));
        expect(nativeKeySignature({ type: "keyDown", key: "Enter", code: "Enter" })).toEqual(key("Enter", "Enter"));
        expect(pageSignature({ type: "mousedown", button: 2, x: 3, y: 4 })).toEqual(mouse(3, 4, "right"));
        expect(pageSignature({ type: "keydown", key: "a", code: "KeyA" })).toEqual(key("a", "KeyA"));
        expect(pageSignature({ type: "mousedown" })).toBeNull();
        expect(pageSignature(null)).toBeNull();
    });
});

describe("Molten.inspect and Molten.setField (FR-BRW-010)", () => {
    it("are MoltenTerm operations, with bounded parameters", () => {
        expect(isMoltenOperation("Molten.inspect")).toBe(true);
        expect(isMoltenOperation("Molten.setField")).toBe(true);
        expect(inspectParams({ focused: true })).toEqual({ focused: true });
        expect(inspectParams({ backendnodeid: 12 })).toEqual({ backendNodeId: 12 });
        expect(inspectParams({ x: 10, y: 20 })).toEqual({ point: { x: 10, y: 20 } });
        expect(inspectParams({ x: -1, y: 20 })).toBeNull();
        expect(inspectParams({ code: "alert(1)" })).toBeNull();
        expect(setFieldParams({ backendnodeid: 3, value: true })).toEqual({ backendNodeId: 3, value: true });
        expect(setFieldParams({ backendnodeid: 3, value: { x: 1 } })).toBeNull();
        expect(setFieldParams({ backendnodeid: 0, value: "a" })).toBeNull();
        expect(setFieldParams({ backendnodeid: 3, value: "x".repeat(10001) })).toBeNull();
    });

    it("run fixed functions that parse and never read a field's value for the label", () => {
        expect(() => new Function(`return (${InspectElementSource});`)).not.toThrow();
        expect(() => new Function(`return ${InspectFocusedScript};`)).not.toThrow();
        expect(() => new Function(`return ${inspectFocusedScript(true)};`)).not.toThrow();
        expect(inspectFocusedScript(true)).toContain("(el, true)");
        expect(inspectParams({ focused: true, lean: true })).toEqual({ focused: true, lean: true });
        // Types come from the element's own window: a same-origin frame's field is another realm's.
        expect(InspectElementSource).not.toMatch(/instanceof/);
        expect(() => new Function(`return ${inspectPointScript(1, 2)};`)).not.toThrow();
        expect(() => new Function(`return (${SetFieldSource});`)).not.toThrow();
        expect(inspectPointScript(Number.NaN, 2)).toContain("elementFromPoint(NaN, 2)");
        expect(InspectElementSource).not.toMatch(/control\.value|target\.value|\.value\b(?!\s*=)/);
    });

    it("marks only payment and sign-in frame sources as sensitive", () => {
        for (const [title, source] of [
            ["Payment", ""],
            ["", "https://login.example.com"],
            ["", "https://example.com/sign-in"],
            ["", "https://example.com/checkout"],
            ["", "https://example.com/authentication"],
        ]) {
            expect(sensitiveFrameSource(title, source), `${title} ${source}`).toBe(true);
        }
        for (const [title, source] of [
            ["Video player", ""],
            ["Captcha", ""],
            ["", "https://example.com/author"],
            ["", "https://example.com/oauth"],
        ]) {
            expect(sensitiveFrameSource(title, source), `${title} ${source}`).toBe(false);
        }
    });

    it("marks a frame as sensitive from its source or a sensitive main document", () => {
        const inspect = new Function(`return (${InspectElementSource});`)();
        const frame = (doc: any) => ({
            nodeType: 1,
            tagName: "IFRAME",
            ownerDocument: doc,
            getAttribute: () => "",
            getBoundingClientRect: () => ({ x: 0, y: 0, width: 100, height: 100 }),
        });
        const documentWith = (password: boolean) => {
            const field = {
                nodeType: 1,
                tagName: "INPUT",
                getAttribute: (name: string) => (name === "type" ? "password" : ""),
            };
            return {
                defaultView: { getComputedStyle: () => ({}) },
                querySelectorAll: (selector: string) => {
                    if (selector === "input[type=password]") {
                        return password ? [field] : [];
                    }
                    if (selector === "input, textarea") {
                        return password ? [field] : [];
                    }
                    return [];
                },
            };
        };
        expect(inspect(frame(documentWith(true)), false).framesensitive).toBe(true);
        expect(inspect(frame(documentWith(false)), false).framesensitive).toBe(false);
    });

    it("names a download's host only", () => {
        expect(downloadHost("https://Files.Example.com:8443/a.zip?token=SECRET")).toBe("files.example.com:8443");
        expect(downloadHost("blob:https://app.example.com/1234-5678")).toBe("app.example.com");
        expect(downloadHost("data:text/plain,hi")).toBe("");
    });
});

describe("input guards (FR-BRW-010 review)", () => {
    it("refuses copy, cut and paste shortcuts on every system", () => {
        expect(isClipboardChord("v", "KeyV", 2)).toBe(true);
        expect(isClipboardChord("c", "KeyC", 4)).toBe(true);
        expect(isClipboardChord("V", "KeyV", 2 | 8)).toBe(true);
        expect(isClipboardChord("Insert", "Insert", 8)).toBe(true);
        expect(isClipboardChord("Insert", "Insert", 2)).toBe(true);
        expect(isClipboardChord("Delete", "Delete", 8)).toBe(true);
        expect(isClipboardChord("Paste", "", 0)).toBe(true);
        expect(isClipboardChord("a", "KeyA", 4)).toBe(false);
        expect(isClipboardChord("v", "KeyV", 0)).toBe(false);
        expect(isClipboardChord("Delete", "Delete", 0)).toBe(false);
        expect(
            sanitizeInputParams("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "x", code: "KeyX", modifiers: 2 })
        ).toBeNull();
        expect(
            sanitizeInputParams("Input.dispatchMouseEvent", { type: "mousePressed", x: 1, y: 1, button: "middle" })
        ).toBeNull();
    });

    it("matches the page's host exactly", () => {
        expect(inputHostMatches("https://Example.com:8443/a?q=1", "example.com:8443")).toBe(true);
        expect(inputHostMatches("https://example.com/", "example.com")).toBe(true);
        expect(inputHostMatches("https://evil.example/", "example.com")).toBe(false);
        expect(inputHostMatches("about:blank", "example.com")).toBe(false);
        expect(inputHostMatches("https://example.com/", "")).toBe(false);
        expect(inputHostMatches("https://example.com/", undefined)).toBe(false);
    });
});

// #2956: Chromium commits DevTools' Input.insertText and Input.dispatchKeyEvent to the window's focused widget, not to
// the page whose debugger runs them. With the user's focus in a terminal of the tab view (#971 gives it back after each
// agent click), an agent's text, Enter included, reached that terminal. Text is committed in the page itself and keys go
// to the page's own widget instead.
describe("text and keys reach the page only (#2956)", () => {
    // Read while the file is collected, which has no timeout (AGENTS.md, "Whole-tree scans in vitest").
    const emainSources = fs
        .readdirSync(__dirname)
        .filter((name) => name.endsWith(".ts") && !name.endsWith(".test.ts"))
        .map((name) => [name, fs.readFileSync(path.join(__dirname, name), "utf8")] as const);

    it("never sends text or keys through a page's debugger, from any of emain's files", () => {
        for (const method of NeverDebuggerMethods) {
            expect(method.startsWith("Input.")).toBe(true);
        }
        expect(cdpMethodAllowed("Input.insertText")).toBe(false);
        expect(emainSources.length).toBeGreaterThan(10);
        // No call names them anywhere but the policy, which only lists them: a wrapper (send("Input.insertText", …)) is
        // caught as well as a direct debugger call.
        for (const [name, code] of emainSources) {
            if (name === "moltenterm-browseragent-policy.ts") {
                continue;
            }
            for (const method of NeverDebuggerMethods) {
                expect(code, `${name} calls something with ${method}`).not.toMatch(
                    new RegExp(`\\(\\s*["'\`]${method.replace(".", "\\.")}["'\`]`)
                );
            }
        }
        const policy = emainSources.find(([name]) => name === "moltenterm-browseragent-policy.ts")[1];
        for (const method of NeverDebuggerMethods) {
            expect(policy).not.toMatch(new RegExp(`sendCommand\\(\\s*["'\`]${method.replace(".", "\\.")}`));
        }
        // The agent's calls reach the debugger through one function only, the one that refuses text and keys.
        const agent = fs.readFileSync(path.join(__dirname, "moltenterm-browseragent.ts"), "utf8");
        expect(agent.match(/debugger\.sendCommand\(method, params\)/g)).toHaveLength(1);
        expect(agent).toMatch(
            /NeverDebuggerMethods\.has\(method\)[\s\S]{0,120}debugger\.sendCommand\(method, params\)/
        );
        expect(agent).not.toMatch(/debugger\.sendCommand\(data\.method/);
    });

    it("is a MoltenTerm operation, as Molten.inspect is", () => {
        expect(isMoltenOperation(OpInsertText)).toBe(true);
        const go = fs.readFileSync(path.join(__dirname, "..", "pkg", "molten", "browseragent", "input.go"), "utf8");
        expect(go).toContain(`opInsertText = "${OpInsertText}"`);
        expect(go).toContain('focusInFrameMarker = "molten:focus-in-frame"');
    });

    // What Electron 45's sendInputEvent made of each key in a webview whose embedder kept the focus (the probe of #2956):
    // the page and before-input-event saw these keys, which the takeover ledger must match.
    it("names each key as Electron does, and expects the key the page then sees", () => {
        const press = (key: string, code: string, extra: any = {}) =>
            guestKeyEvents({ type: "rawKeyDown", key, code, windowsVirtualKeyCode: 0, modifiers: 0, ...extra });
        const cases: [string, string, any, string, string[], string][] = [
            ["Enter", "Enter", {}, "Enter", [], "Enter"],
            ["ArrowUp", "ArrowUp", {}, "Up", [], "ArrowUp"],
            ["ArrowLeft", "ArrowLeft", { modifiers: 8 }, "Left", ["shift"], "ArrowLeft"],
            [" ", "Space", {}, "Space", [], " "],
            ["F5", "F5", {}, "F5", [], "F5"],
            ["a", "KeyA", {}, "a", [], "a"],
            ["a", "KeyA", { modifiers: 4 }, "a", ["meta"], "a"],
            ["A", "KeyA", {}, "A", ["shift"], "A"],
            ["A", "KeyA", { modifiers: 8 }, "A", ["shift"], "A"],
            ["0", "Digit0", { modifiers: 8 }, "0", ["shift"], ")"],
            ["-", "Minus", {}, "-", [], "-"],
            ["!", "", {}, "!", [], "!"],
            ["é", "", {}, "é", [], ""],
            ["w", "KeyW", { modifiers: 2 | 1 }, "w", ["alt", "control"], "w"],
        ];
        for (const [key, code, extra, keyCode, modifiers, seen] of cases) {
            const out = press(key, code, extra);
            expect(out.events, key).toEqual([{ type: "keyDown", keyCode, modifiers }]);
            expect(out.signature, key).toEqual({ kind: "key", key: seen, code: seen === "" ? "" : code });
        }
        expect(guestKeyEvents({ type: "rawKeyDown", key: "Unidentified", code: "" })).toBeNull();
        expect(guestKeyEvents({ type: "rawKeyDown", key: "\n", code: "" })).toBeNull();
        expect(guestKeyEvents({ type: "rawKeyDown", key: "", code: "" })).toBeNull();
    });

    it("types a character with a char event only when the key types one", () => {
        expect(
            guestKeyEvents({ type: "keyDown", key: "x", code: "KeyX", text: "x", modifiers: 0 }).events.map(
                (e) => e.type
            )
        ).toEqual(["keyDown", "char"]);
        expect(
            guestKeyEvents({ type: "keyDown", key: "Enter", code: "Enter", text: "\r", modifiers: 0 }).events
        ).toEqual([
            { type: "keyDown", keyCode: "Enter", modifiers: [] },
            { type: "char", keyCode: "Enter", modifiers: [] },
        ]);
        // A key that types nothing never sends a char: Electron would type the key's name ("PageUp").
        expect(guestKeyEvents({ type: "rawKeyDown", key: "PageUp", code: "PageUp" }).events).toEqual([
            { type: "keyDown", keyCode: "PageUp", modifiers: [] },
        ]);
        expect(guestKeyEvents({ type: "keyDown", key: "PageUp", code: "PageUp" }).events).toHaveLength(1);
        expect(guestKeyEvents({ type: "char", key: "PageUp", code: "PageUp" })).toBeNull();
        const up = guestKeyEvents({ type: "keyUp", key: "x", code: "KeyX" });
        expect(up.events).toEqual([{ type: "keyUp", keyCode: "x", modifiers: [] }]);
        expect(up.signature).toBeNull();
        expect(guestKeyEvents({ type: "mouseDown", key: "x" })).toBeNull();
    });

    type Fake = Record<string, any>;
    const InputEventClass = class {
        type: string;
        constructor(type: string, init: any) {
            this.type = type;
            Object.assign(this, init);
        }
    };

    // A page with one focused element: execCommand records what it was asked, dispatchEvent whether the page cancelled.
    const pageWith = (make: (doc: Fake) => Fake, cancel = false) => {
        const doc: Fake = { body: { tagName: "BODY" }, documentElement: { tagName: "HTML" } };
        doc.defaultView = { InputEvent: InputEventClass };
        doc.execCommand = vi.fn(() => true);
        const el = make(doc);
        el.ownerDocument ??= doc;
        el.dispatchEvent ??= vi.fn(() => !cancel);
        doc.activeElement = el;
        return { doc, el };
    };
    const insert = (doc: Fake, text: string) =>
        new Function("document", "window", `return ${insertTextScript(text)};`)(doc, doc.defaultView);

    it("commits the text into the page's focused field, after a beforeinput the page can cancel", () => {
        const zone = 'www 3600 IN CNAME example.com.\n_dmarc 3600 IN TXT "v=DMARC1; p=none"';
        const { doc, el } = pageWith(() => ({ tagName: "TEXTAREA" }));
        expect(insert(doc, zone)).toEqual({ ok: true });
        expect(el.dispatchEvent).toHaveBeenCalledWith(
            expect.objectContaining({ type: "beforeinput", inputType: "insertText", data: zone, cancelable: true })
        );
        expect(doc.execCommand).toHaveBeenCalledWith("insertText", false, zone);

        const cancelled = pageWith(() => ({ tagName: "DIV", isContentEditable: true }), true);
        cancelled.doc.getSelection = () => ({ rangeCount: 1, anchorNode: "caret" });
        cancelled.el.getRootNode = () => cancelled.doc;
        cancelled.el.contains = (n: unknown) => n === "caret";
        expect(insert(cancelled.doc, "x")).toEqual({ ok: true });
        expect(cancelled.doc.execCommand).not.toHaveBeenCalled();
    });

    it("passes the text as a value: what it holds never runs", () => {
        const { doc } = pageWith(() => ({ tagName: "INPUT", type: "text" }));
        const planted = '"); globalThis.__planted = 1; (" `${1}`</script>';
        expect(insert(doc, planted)).toEqual({ ok: true });
        expect(doc.execCommand).toHaveBeenCalledWith("insertText", false, planted);
        expect((globalThis as any).__planted).toBeUndefined();
    });

    it("types nothing where the page cannot take it, and says why", () => {
        const body = pageWith((doc) => doc.body);
        expect(insert(body.doc, "x")).toEqual({ ok: false, error: "nofield" });
        const button = pageWith(() => ({ tagName: "BUTTON" }));
        expect(insert(button.doc, "x")).toEqual({ ok: false, error: "nofield" });
        const checkbox = pageWith(() => ({ tagName: "INPUT", type: "checkbox" }));
        expect(insert(checkbox.doc, "x")).toEqual({ ok: false, error: "nofield" });
        const readonly = pageWith(() => ({ tagName: "INPUT", type: "text", readOnly: true }));
        expect(insert(readonly.doc, "x")).toEqual({ ok: false, error: "rejected" });
        const frame = pageWith(() => ({
            tagName: "IFRAME",
            get contentDocument(): any {
                throw new Error("cross-origin");
            },
        }));
        expect(insert(frame.doc, "x")).toEqual({ ok: false, error: "frame" });
        // An editing host whose caret is elsewhere would put the text elsewhere in the page.
        const elsewhere = pageWith(() => ({ tagName: "DIV", isContentEditable: true }));
        elsewhere.doc.getSelection = () => ({ rangeCount: 1, anchorNode: "another field" });
        elsewhere.el.getRootNode = () => elsewhere.doc;
        elsewhere.el.contains = () => false;
        expect(insert(elsewhere.doc, "x")).toEqual({ ok: false, error: "nofield" });
        for (const page of [body, button, checkbox, readonly, frame, elsewhere]) {
            expect(page.doc.execCommand).not.toHaveBeenCalled();
        }
        const refused = pageWith(() => ({ tagName: "TEXTAREA" }));
        refused.doc.execCommand = vi.fn(() => false);
        expect(insert(refused.doc, "x")).toEqual({ ok: false, error: "rejected" });
    });

    it("follows the focus into a same-origin frame and an open shadow root", () => {
        const inner = pageWith(() => ({ tagName: "TEXTAREA" }));
        const shadowField = {
            tagName: "INPUT",
            type: "search",
            ownerDocument: inner.doc,
            dispatchEvent: vi.fn(() => true),
        };
        inner.doc.activeElement = { tagName: "X-SEARCH", shadowRoot: { activeElement: shadowField } };
        const outer = pageWith(() => ({ tagName: "IFRAME", contentDocument: inner.doc }));
        expect(insert(outer.doc, "query")).toEqual({ ok: true });
        expect(inner.doc.execCommand).toHaveBeenCalledWith("insertText", false, "query");
        expect(outer.doc.execCommand).not.toHaveBeenCalled();
    });

    // A window of the fake page: listeners by type, and the key events MoltenTerm's fence sees.
    const fakeWindow = (doc: Fake) => {
        const listeners: Record<string, ((e: any) => void)[]> = {};
        return {
            document: doc,
            frames: [] as any[],
            addEventListener: (type: string, fn: (e: any) => void) => (listeners[type] ??= []).push(fn),
            fire: (type: string, e: any) => (listeners[type] ?? []).forEach((fn) => fn(e)),
            listeners,
        };
    };

    it("tells when the page has handled a key release, and runs a key down's editing commands unless prevented", async () => {
        const { doc } = pageWith(() => ({ tagName: "TEXTAREA" }));
        const win = fakeWindow(doc);
        const world: Fake = {};
        const run = (code: string) =>
            new Function("document", "window", "globalThis", `return ${code};`)(doc, win, world);
        expect(armKeysScript(["selectAll", "paste", "copy"])).not.toMatch(/paste|copy/);
        const armed = run(armKeysScript(["selectAll"]));
        expect(armed).toEqual({ released: 0, frame: false });
        const waiting = run(awaitKeysScript(armed.released));
        const down = { target: { ownerDocument: doc }, defaultPrevented: false, isTrusted: true };
        win.fire("keydown", down);
        win.fire("keyup", { isTrusted: true });
        await expect(waiting).resolves.toBe(true);
        expect(doc.execCommand).toHaveBeenCalledWith("selectAll");

        // Armed again: the same listeners count, once; a prevented key down runs no command.
        const again = run(armKeysScript(["undo"]));
        expect(again.released).toBe(1);
        expect(win.listeners.keyup).toHaveLength(1);
        win.fire("keydown", { target: { ownerDocument: doc }, defaultPrevented: true, isTrusted: true });
        win.fire("keyup", { isTrusted: true });
        expect(doc.execCommand).not.toHaveBeenCalledWith("undo");
    });

    it("counts only the keys the browser delivers: the page's own events neither release the fence nor run commands", () => {
        const { doc } = pageWith(() => ({ tagName: "TEXTAREA" }));
        const win = fakeWindow(doc);
        const world: Fake = {};
        const run = (code: string) =>
            new Function("document", "window", "globalThis", `return ${code};`)(doc, win, world);
        run(armKeysScript(["selectAll"]));
        win.fire("keydown", { target: { ownerDocument: doc }, defaultPrevented: false, isTrusted: false });
        win.fire("keyup", { isTrusted: false });
        expect(world.__moltentermKeys.released).toBe(0);
        expect(doc.execCommand).not.toHaveBeenCalled();
        // The browser's own key, after the page's, still finds its commands.
        win.fire("keydown", { target: { ownerDocument: doc }, defaultPrevented: false, isTrusted: true });
        win.fire("keyup", { isTrusted: true });
        expect(world.__moltentermKeys.released).toBe(1);
        expect(doc.execCommand).toHaveBeenCalledWith("selectAll");
    });

    it("never runs an agent's editing commands on the user's key: a refused arming is taken back, and one never taken lapses", () => {
        vi.useFakeTimers();
        try {
            const { doc } = pageWith(() => ({ tagName: "TEXTAREA" }));
            const win = fakeWindow(doc);
            const world: Fake = {};
            const run = (code: string) =>
                new Function("document", "window", "globalThis", `return ${code};`)(doc, win, world);
            const userKey = () => {
                win.fire("keydown", { target: { ownerDocument: doc }, defaultPrevented: false, isTrusted: true });
                win.fire("keyup", { isTrusted: true });
            };

            run(armKeysScript(["undo"], 7));
            run(disarmKeysScript(7));
            userKey();
            expect(doc.execCommand).not.toHaveBeenCalled();

            // A disarm of an earlier arming leaves a later one alone.
            run(armKeysScript(["selectAll"], 9));
            run(disarmKeysScript(8));
            userKey();
            expect(doc.execCommand).toHaveBeenCalledWith("selectAll");
            doc.execCommand.mockClear();

            // The user's key down took the commands before the disarm came: its key up runs nothing.
            run(armKeysScript(["undo"], 10));
            win.fire("keydown", { target: { ownerDocument: doc }, defaultPrevented: false, isTrusted: true });
            run(disarmKeysScript(10));
            win.fire("keyup", { isTrusted: true });
            expect(doc.execCommand).not.toHaveBeenCalled();

            // Commands no key took lapse with the fence's time.
            run(armKeysScript(["undo"], 11));
            vi.advanceTimersByTime(KeyFenceMs + 1);
            userKey();
            expect(doc.execCommand).not.toHaveBeenCalled();

            // The agent's cmd+z key down went out, the user took over before its release, and the release's own arming
            // was refused and disarmed: the user's next key down forgets the agent's, so its release runs no undo.
            const down = () =>
                win.fire("keydown", { target: { ownerDocument: doc }, defaultPrevented: false, isTrusted: true });
            run(armKeysScript(["undo"], 12));
            down();
            run(armKeysScript([], 13));
            run(disarmKeysScript(13));
            userKey();
            expect(doc.execCommand).not.toHaveBeenCalled();

            // Nor does a release that comes after the fence's time.
            run(armKeysScript(["undo"], 14));
            down();
            vi.advanceTimersByTime(KeyFenceMs + 1);
            win.fire("keyup", { isTrusted: true });
            expect(doc.execCommand).not.toHaveBeenCalled();
        } finally {
            vi.useRealTimers();
        }
    });

    it("types nothing when the page's beforeinput moved the focus to another field", () => {
        const { doc, el } = pageWith(() => ({ tagName: "TEXTAREA" }));
        const other = { tagName: "INPUT", type: "text", ownerDocument: doc };
        el.dispatchEvent = vi.fn(() => {
            doc.activeElement = other;
            return true;
        });
        expect(insert(doc, "secret")).toEqual({ ok: false, error: "rejected" });
        expect(doc.execCommand).not.toHaveBeenCalled();
    });

    it("gives up waiting after the fence's time, and says the focus is in a frame of another site", async () => {
        vi.useFakeTimers();
        try {
            const frame = pageWith(() => ({
                tagName: "IFRAME",
                get contentDocument(): any {
                    throw new Error("cross-origin");
                },
            }));
            const win = fakeWindow(frame.doc);
            const world: Fake = {};
            const run = (code: string) =>
                new Function("document", "window", "globalThis", "setTimeout", "clearTimeout", `return ${code};`)(
                    frame.doc,
                    win,
                    world,
                    setTimeout,
                    clearTimeout
                );
            expect(run(armKeysScript([]))).toEqual({ released: 0, frame: true });
            const waiting = run(awaitKeysScript(0));
            vi.advanceTimersByTime(KeyFenceMs);
            await expect(waiting).resolves.toBe(false);
        } finally {
            vi.useRealTimers();
        }
    });
});
