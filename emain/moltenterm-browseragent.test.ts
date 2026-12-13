// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { createHmac } from "node:crypto";
import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PageNoAnswerError, SiteChangedError } from "./moltenterm-browseragent-policy";
import { GateHello, WebviewGateChannel, WebviewInputChannel } from "./moltenterm-webview-input-gate";

const Mocks = vi.hoisted(() => ({
    fromId: vi.fn(),
    on: vi.fn(),
    popupOpener: vi.fn(),
    isPrivate: vi.fn(),
    converted: [] as ((blockId: string) => void)[],
}));
vi.mock("electron", () => ({ webContents: { fromId: Mocks.fromId }, ipcMain: { on: Mocks.on } }));
vi.mock("./authkey", () => ({ AuthKey: "test-auth-key" }));
vi.mock("./moltenterm-popups", () => ({ popupOpenerIdOf: Mocks.popupOpener }));
vi.mock("./moltenterm-private-sessions", () => ({
    isPrivateContents: Mocks.isPrivate,
    onBlockConverted: (listener: (blockId: string) => void) => Mocks.converted.push(listener),
}));

const Token = createHmac("sha256", "test-auth-key").update("molten:browseragent").digest("hex");

describe("browser agent takeover and input", () => {
    let agent: typeof import("./moltenterm-browseragent");
    let wc: EventEmitter & Record<string, any>;
    let session: EventEmitter;
    const ev = () => ({ preventDefault: vi.fn() });
    const held = () => host.send.mock.calls.filter(([channel]: any[]) => channel === agent.UserInputHeldChannel).length;
    let ask: ReturnType<
        typeof vi.fn<
            (
                blockId: string,
                browserTabId: string,
                host: string
            ) => Promise<boolean | { allow: boolean; agentname?: string }>
        >
    >;
    let input: (event: any, payload?: any) => any;
    let attached: boolean;
    let host: Record<string, any>;
    let contents: Map<number, any>;
    let register: (event: any, ...args: any[]) => void;
    // The page's preload answers a message that says an agent controls it, as emain/preload-webview.ts does (#2852).
    let preloadAcks: boolean;
    // What the page's isolated world answers: key releases it handled, whether its focus is in a frame of another site,
    // and the texts committed in it.
    let pageFocus: { released: number; frame: boolean; inserted: string[] };

    beforeEach(async () => {
        preloadAcks = true;
        vi.resetModules();
        vi.useFakeTimers();
        vi.setSystemTime(new Date("2026-10-07T12:00:00Z"));
        Mocks.on.mockReset();
        Mocks.popupOpener.mockReset();
        Mocks.popupOpener.mockReturnValue(null);
        Mocks.isPrivate.mockReset();
        Mocks.isPrivate.mockReturnValue(false);
        Mocks.converted.length = 0;
        contents = new Map();
        attached = false;
        session = new EventEmitter();
        pageFocus = { released: 0, frame: false, inserted: [] };
        host = {
            id: 1,
            mainFrame: { url: "file:///fixture/index.html" },
            isDestroyed: () => false,
            send: vi.fn(),
            sendInputEvent: vi.fn(),
            executeJavaScriptInIsolatedWorld: vi.fn(),
        };
        wc = Object.assign(new EventEmitter(), {
            id: 42,
            hostWebContents: host,
            mainFrame: { url: "https://example.com/login" },
            session,
            isDestroyed: () => false,
            getType: () => "webview",
            isDevToolsOpened: () => false,
            getZoomFactor: () => 1,
            getURL: () => "https://example.com/login",
            setBackgroundThrottling: vi.fn(),
            setIgnoreMenuShortcuts: vi.fn(),
            downloadURL: vi.fn(),
            // The page's own widget (#2956): a key release reaches the page's fence.
            sendInputEvent: vi.fn((event: any) => {
                if (event.type === "keyUp") {
                    pageFocus.released++;
                }
            }),
            // MoltenTerm's isolated world in the page: the key fence and Molten.insertText's function.
            executeJavaScriptInIsolatedWorld: vi.fn(async (_world: number, scripts: { code: string }[]) => {
                const code = scripts[0].code;
                if (code.includes("__moltentermKeys ||")) {
                    return { released: pageFocus.released, frame: pageFocus.frame };
                }
                if (code.startsWith("new Promise")) {
                    return true;
                }
                if (code.includes('execCommand("insertText"')) {
                    pageFocus.inserted.push(code);
                    return { ok: true };
                }
                return {};
            }),
            send: vi.fn((channel: string, controlled: boolean, seq: number) => {
                if (preloadAcks && channel === WebviewGateChannel && controlled === true) {
                    input({ sender: wc }, { type: "armed", seq });
                }
            }),
            debugger: {
                isAttached: () => attached,
                attach: vi.fn(() => {
                    attached = true;
                }),
                detach: vi.fn(() => {
                    attached = false;
                }),
                sendCommand: vi.fn(async () => ({})),
            },
        });
        contents.set(wc.id, wc);
        Mocks.fromId.mockImplementation((id: number) => contents.get(id) ?? null);
        agent = await import("./moltenterm-browseragent");
        const { configurePrivilegedIpc } = await import("./moltenterm-privileged-ipc");
        configurePrivilegedIpc((event) => event.sender === (host as any) && event.senderFrame === host.mainFrame);
        ask = vi.fn(async () => true);
        agent.initMoltentermBrowserAgent(ask);
        register = Mocks.on.mock.calls.find(([channel]) => channel === agent.WebviewRegisteredChannel)[1];
        const inputHandler = Mocks.on.mock.calls.find(([channel]) => channel === WebviewInputChannel)[1];
        input = (event, payload) => {
            const sent = { ...event, senderFrame: event.sender.mainFrame };
            inputHandler(sent, payload);
            return sent;
        };
        register({ sender: host, senderFrame: host.mainFrame }, "panel", "agent-tab", wc.id);
        agent.setBrowserAgentControl({ blockid: "panel", browsertabid: "agent-tab", controlled: true, token: Token });
    });

    const addPage = (id: number): EventEmitter & Record<string, any> => {
        const page = Object.assign(new EventEmitter(), {
            id,
            hostWebContents: host,
            session,
            isDestroyed: () => false,
            getType: () => "webview",
            setBackgroundThrottling: vi.fn(),
            setIgnoreMenuShortcuts: vi.fn(),
            downloadURL: vi.fn(),
            send: vi.fn(),
            debugger: { isAttached: () => false },
        });
        contents.set(id, page);
        return page;
    };

    const registerPage = (
        blockId: string,
        browserTabId: string,
        page: EventEmitter & Record<string, any>,
        downloadOpener?: { blockId: string; browserTabId: string }
    ) => {
        register(
            { sender: host, senderFrame: host.mainFrame },
            blockId,
            browserTabId,
            page.id,
            "wave-tab",
            "workspace",
            downloadOpener
        );
    };

    const startDownload = (source: EventEmitter & Record<string, any>, url = "https://files.example.com/child.zip") => {
        const event = { preventDefault: vi.fn() };
        const item = { getURL: () => url };
        session.emit("will-download", event, item, source);
        return { event, item, url };
    };

    afterEach(() => vi.useRealTimers());

    const call = (method = "Page.getNavigationHistory", params?: any) => ({
        blockid: "panel",
        browsertabid: "agent-tab",
        method,
        params,
        token: Token,
    });
    const press = (x: number, y: number) =>
        call("Input.dispatchMouseEvent", {
            type: "mousePressed",
            x,
            y,
            button: "left",
            buttons: 1,
            clickCount: 1,
            moltenhost: "example.com",
        });

    // #2310 (FR-BRW-022 AC9, DS-BRW-012): the developer's tools and the agent's debugger are separate clients of the page.
    it("keeps driving a tab whose developer tools are open, and leaves them open when control ends", async () => {
        wc.isDevToolsOpened = vi.fn(() => true);
        wc.closeDevTools = vi.fn();
        const tree = await agent.runBrowserAgentCdp(call("Accessibility.getFullAXTree", {}));
        expect(tree).toBeDefined();
        await agent.runBrowserAgentCdp(press(100, 200));
        expect(wc.debugger.attach).toHaveBeenCalledTimes(1);
        expect(wc.debugger.sendCommand).toHaveBeenCalledWith(
            "Input.dispatchMouseEvent",
            expect.objectContaining({ type: "mousePressed", x: 100, y: 200 })
        );
        agent.setBrowserAgentControl({ blockid: "panel", browsertabid: "agent-tab", controlled: false, token: Token });
        await vi.advanceTimersByTimeAsync(0);
        expect(wc.debugger.detach).toHaveBeenCalled();
        expect(wc.closeDevTools).not.toHaveBeenCalled();
    });

    // #2848: a page with background throttling off reports document.visibilityState "visible" and keeps running whether
    // or not anyone can see it, which is what taking a page under control is for. It is the one page this does for: the
    // tab view that hosts it stays throttled, hidden when it is parked, so everything of the app that pauses on
    // visibilityState (the terminals, the activity model) still pauses there.
    describe("a page under control and the page visibility (#2848)", () => {
        it("runs unthrottled while an agent controls it, and only that page", () => {
            expect(wc.setBackgroundThrottling.mock.calls).toEqual([[false]]);
            expect(host.setBackgroundThrottling).toBeUndefined();
        });

        it("keeps its throttling off across the reloads of its webview, which register it again", () => {
            for (let i = 0; i < 3; i++) {
                register({ sender: host, senderFrame: host.mainFrame }, "panel", "agent-tab", wc.id);
            }
            expect(wc.setBackgroundThrottling.mock.calls).toEqual([[false]]);
        });

        it("is throttled again when control ends, which hides its page again if its tab is hidden, and only once", () => {
            agent.setBrowserAgentControl({
                blockid: "panel",
                browsertabid: "agent-tab",
                controlled: false,
                token: Token,
            });
            expect(wc.setBackgroundThrottling.mock.calls).toEqual([[false], [true]]);
            agent.setBrowserAgentControl({
                blockid: "panel",
                browsertabid: "agent-tab",
                controlled: false,
                token: Token,
            });
            expect(wc.setBackgroundThrottling.mock.calls).toEqual([[false], [true]]);
        });

        it("is throttled again when its tab moves to another page, which takes the control", () => {
            const next = addPage(43);
            registerPage("panel", "agent-tab", next);
            expect(wc.setBackgroundThrottling.mock.calls).toEqual([[false], [true]]);
            expect(next.setBackgroundThrottling.mock.calls).toEqual([[false]]);
        });

        it("touches no page that has gone: control ending after its destruction asks nothing of it", () => {
            wc.isDestroyed = () => true;
            agent.setBrowserAgentControl({
                blockid: "panel",
                browsertabid: "agent-tab",
                controlled: false,
                token: Token,
            });
            expect(wc.setBackgroundThrottling.mock.calls).toEqual([[false]]);
        });

        it("is not given the control, nor unthrottled, when the panel is private and the developer has not agreed", () => {
            Mocks.isPrivate.mockReturnValue(true);
            const page = addPage(44);
            registerPage("panel", "private-tab", page);
            agent.setBrowserAgentControl({
                blockid: "panel",
                browsertabid: "private-tab",
                controlled: true,
                token: Token,
            });
            expect(page.setBackgroundThrottling).not.toHaveBeenCalled();
        });
    });

    // #2482 (FR-BRW-024 AC7): a navigation held as a lookalike domain is a refusal only the developer can lift.
    it("marks the agent's navigation while it loads and reports a held one as a lookalike refusal", async () => {
        const lookalike = await import("./moltenterm-lookalike-agent");
        const marks: string[] = [];
        let held = true;
        lookalike.setAgentNavigationHooks({
            begin: (id) => marks.push(`begin ${id}`),
            end: (id) => marks.push(`end ${id}`),
            wasHeld: () => held,
        });
        wc.loadURL = vi.fn(async () => {});
        const refused = await agent.runBrowserAgentCdp(
            call("Molten.navigate", { url: "https://paypa1.com/", timeoutms: 1000 })
        );
        expect(wc.loadURL).toHaveBeenCalledWith("https://paypa1.com/");
        expect(refused).toMatchObject({ error: lookalike.LookalikeRefusalCode });
        expect(marks).toEqual([`begin ${wc.id}`, `end ${wc.id}`]);
        held = false;
        marks.length = 0;
        wc.getTitle = vi.fn(() => "Example");
        const loaded = await agent.runBrowserAgentCdp(
            call("Molten.navigate", { url: "https://example.com/", timeoutms: 1000 })
        );
        expect(loaded).toMatchObject({ error: "" });
        expect(marks).toEqual([`begin ${wc.id}`, `end ${wc.id}`]);
    });

    // #2726: a page behind HTTP authentication waits for the developer's sign-in, which an agent can neither see nor give.
    it("settles the agent's navigation as waiting for the developer when its tab asks for a sign-in", async () => {
        const httpAuth = await import("./moltenterm-http-auth-agent");
        wc.loadURL = vi.fn(() => new Promise<void>(() => {}));
        const pending = agent.runBrowserAgentCdp(
            call("Molten.navigate", { url: "https://intranet.exemple.dev/", timeoutms: 30000 })
        );
        await vi.advanceTimersByTimeAsync(0);
        expect(wc.loadURL).toHaveBeenCalledWith("https://intranet.exemple.dev/");
        // The navigation is the agent's while it loads: the HTTP auth module keeps its refusals and cancels across it.
        expect(httpAuth.isAgentNavigating(wc.id)).toBe(true);
        httpAuth.noteHttpAuthAsked(wc.id + 100);
        httpAuth.noteHttpAuthAsked(wc.id);
        // Not the timeout: the clock stayed where it was.
        await expect(pending).resolves.toMatchObject({ status: 0, error: httpAuth.SignInWaitingCode });
        expect(httpAuth.isAgentNavigating(wc.id)).toBe(false);
        expect(httpAuth.SignInWaitingCode).toBe("ERR_SIGNIN_WAITING");
    });

    it("answers what the agent may know of a sign-in with a flag and a host, never a credential", async () => {
        const httpAuth = await import("./moltenterm-http-auth-agent");
        expect(await agent.runBrowserAgentCdp(call("Molten.httpAuthState"))).toEqual({ waiting: false, host: "" });
        httpAuth.setHttpAuthProbe(() => ({
            waiting: true,
            host: "intranet.exemple.dev",
            user: "camille.martin",
            password: "pw-2726",
        }));
        const state = await agent.runBrowserAgentCdp(call("Molten.httpAuthState"));
        expect(state).toEqual({ waiting: true, host: "intranet.exemple.dev" });
        expect(JSON.stringify(state)).not.toContain("pw-2726");
        expect(JSON.stringify(state)).not.toContain("camille");
        httpAuth.setHttpAuthProbe(() => ({ waiting: false, host: "" }));
    });

    // #971: taking over is explicit; the user's click or key never reaches the page and never stops the agent.
    it("holds back the user's click and key, tells the window, and keeps the agent driving", async () => {
        const click = { preventDefault: vi.fn() };
        wc.emit("before-mouse-event", click, { type: "mouseDown", button: "left", x: 5, y: 5 });
        const key = { preventDefault: vi.fn() };
        wc.emit("before-input-event", key, { type: "keyDown", key: "a", code: "KeyA" });
        expect(click.preventDefault).toHaveBeenCalled();
        expect(key.preventDefault).toHaveBeenCalled();
        expect(held()).toBe(2);
        expect(host.send).toHaveBeenLastCalledWith(agent.UserInputHeldChannel, wc.id);
        await agent.runBrowserAgentCdp(call());
        expect(wc.debugger.sendCommand).toHaveBeenCalledWith("Page.getNavigationHistory", {});
    });

    it("answers the page's gate: the user's press is held back, the agent's goes through, other pages take all", async () => {
        const user = input({ sender: wc }, { type: "mousedown", button: 0, x: 300, y: 40 });
        expect(user.returnValue).toBe(false);
        expect(held()).toBe(1);
        wc.debugger.sendCommand.mockImplementation(async () => ({}));
        await agent.runBrowserAgentCdp(press(100, 200));
        const own = input({ sender: wc }, { type: "mousedown", button: 0, x: 100, y: 200 });
        expect(own.returnValue).toBe(true);
        agent.setBrowserAgentControl({ blockid: "panel", browsertabid: "agent-tab", controlled: false, token: Token });
        const free = input({ sender: wc }, { type: "keydown", key: "a", code: "KeyA" });
        expect(free.returnValue).toBe(true);
        expect(held()).toBe(1);
    });

    it("leaves scrolling, moves, key releases and the page's own frames free", () => {
        for (const [channel, data] of [
            ["before-mouse-event", { type: "mouseWheel", x: 5, y: 5, deltaY: 40 }],
            ["before-mouse-event", { type: "mouseMove", x: 5, y: 5 }],
            ["before-mouse-event", { type: "mouseUp", button: "left", x: 5, y: 5 }],
            ["before-input-event", { type: "keyUp", key: "a", code: "KeyA" }],
        ] as const) {
            const event = { preventDefault: vi.fn() };
            wc.emit(channel, event, data);
            expect(event.preventDefault).not.toHaveBeenCalled();
        }
        expect(held()).toBe(0);
    });

    it("lets the user's input through once control ends (Take over, Stop)", () => {
        agent.setBrowserAgentControl({ blockid: "panel", browsertabid: "agent-tab", controlled: false, token: Token });
        const click = { preventDefault: vi.fn() };
        wc.emit("before-mouse-event", click, { type: "mouseDown", button: "left", x: 5, y: 5 });
        expect(click.preventDefault).not.toHaveBeenCalled();
        expect(held()).toBe(0);
    });

    it("claims the agent's own press on both observers, once each", async () => {
        wc.debugger.sendCommand.mockImplementation(async (method: string) => {
            if (method.startsWith("Input.")) {
                wc.emit("before-mouse-event", ev(), { type: "mouseDown", button: "left", x: 100, y: 200 });
            }
            return {};
        });
        await agent.runBrowserAgentCdp(press(100, 200));
        input({ sender: wc }, { type: "mousedown", button: 0, x: 100, y: 200 });
        expect(held()).toBe(0);
        // The same click again is the user's: each dispatched press covers one press per observer.
        input({ sender: wc }, { type: "mousedown", button: 0, x: 100, y: 200 });
        expect(held()).toBe(1);
    });

    it("tells the window around the agent's press, so the page does not take the keyboard focus (#971)", async () => {
        wc.debugger.sendCommand.mockImplementation(async (method: string, params: any) => {
            if (method === "Input.dispatchMouseEvent" && params?.type === "mousePressed") {
                expect(host.send).toHaveBeenLastCalledWith(agent.AgentPressChannel, wc.id, true);
            }
            return {};
        });
        await agent.runBrowserAgentCdp(press(100, 200));
        expect(host.send).toHaveBeenCalledTimes(1);
        vi.advanceTimersByTime(1000);
        expect(host.send).toHaveBeenLastCalledWith(agent.AgentPressChannel, wc.id, false);
        await agent.runBrowserAgentCdp(
            call("Input.dispatchMouseEvent", { type: "mouseMoved", x: 1, y: 1, moltenhost: "example.com" })
        );
        vi.advanceTimersByTime(1000);
        expect(host.send).toHaveBeenCalledTimes(2);
        expect(wc.debugger.sendCommand).toHaveBeenCalledWith("Emulation.setFocusEmulationEnabled", { enabled: true });
    });

    it("tells the user's click from the agent's while the agent is acting, with no time window", async () => {
        wc.debugger.sendCommand.mockImplementation(async (method: string) => {
            if (method.startsWith("Input.")) {
                wc.emit("before-mouse-event", ev(), { type: "mouseDown", button: "left", x: 600, y: 40 });
            }
            return {};
        });
        await agent.runBrowserAgentCdp(press(100, 200));
        expect(held()).toBe(1);
    });

    it("treats a preload report it cannot read as the user's", async () => {
        await agent.runBrowserAgentCdp(press(100, 200));
        input({ sender: wc }, { type: "mousedown" });
        expect(held()).toBe(1);
    });

    it("forgets an unclaimed entry after 2 s, so it never covers later input", async () => {
        await agent.runBrowserAgentCdp(press(100, 200));
        vi.advanceTimersByTime(2001);
        wc.emit("before-mouse-event", ev(), { type: "mouseDown", button: "left", x: 100, y: 200 });
        expect(held()).toBe(1);
    });

    it("keeps the agent's keys away from MoltenTerm's shortcuts, for every listener of the event", async () => {
        const event = { type: "keyDown", key: "w", code: "KeyW", meta: true };
        wc.sendInputEvent.mockImplementation((sent: any) => {
            if (sent.type === "keyDown") {
                wc.emit("before-input-event", ev(), event);
            }
        });
        await agent.runBrowserAgentCdp(
            call("Input.dispatchKeyEvent", {
                type: "rawKeyDown",
                key: "w",
                code: "KeyW",
                windowsVirtualKeyCode: 87,
                modifiers: 4,
                moltenhost: "example.com",
            })
        );
        expect(held()).toBe(0);
        expect(agent.isAgentInput(wc.id, event as any)).toBe(true);
        const usersOwn = { type: "keyDown", key: "w", code: "KeyW", meta: true };
        expect(agent.isAgentInput(wc.id, usersOwn as any)).toBe(false);
    });

    it("sanitises input: clipboard commands and shortcuts are dropped, unknown events refused", async () => {
        await agent.runBrowserAgentCdp(
            call("Input.dispatchKeyEvent", {
                type: "rawKeyDown",
                key: "a",
                code: "KeyA",
                modifiers: 4,
                commands: ["paste", "selectAll"],
                autoRepeat: true,
                moltenhost: "example.com",
            })
        );
        expect(wc.sendInputEvent.mock.calls).toEqual([[{ type: "keyDown", keyCode: "a", modifiers: ["meta"] }]]);
        // The editing commands run in the page, through MoltenTerm's key fence: selection and undo only.
        const armed = wc.executeJavaScriptInIsolatedWorld.mock.calls.at(-1)[1][0].code;
        expect(armed).toContain('["selectAll"]');
        expect(armed).not.toContain("paste");
        const calls = wc.debugger.sendCommand.mock.calls.length + wc.sendInputEvent.mock.calls.length;
        await expect(
            agent.runBrowserAgentCdp(
                call("Input.dispatchKeyEvent", {
                    type: "rawKeyDown",
                    key: "v",
                    code: "KeyV",
                    modifiers: 2,
                    moltenhost: "example.com",
                })
            )
        ).rejects.toThrow("bad input parameters");
        await expect(
            agent.runBrowserAgentCdp(
                call("Input.dispatchMouseEvent", { type: "mouseDragStart", x: 1, y: 1, moltenhost: "example.com" })
            )
        ).rejects.toThrow("bad input parameters");
        expect(wc.debugger.sendCommand.mock.calls.length + wc.sendInputEvent.mock.calls.length).toBe(calls);
    });

    it("refuses input once the tab shows another site than the action was planned on", async () => {
        await expect(
            agent.runBrowserAgentCdp(call("Molten.insertText", { text: "secret", moltenhost: "other.example" }))
        ).rejects.toThrow("molten:site-changed");
        await expect(agent.runBrowserAgentCdp(call("Molten.insertText", { text: "secret" }))).rejects.toThrow(
            "molten:site-changed"
        );
        await expect(
            agent.runBrowserAgentCdp(
                call("Input.dispatchKeyEvent", {
                    type: "rawKeyDown",
                    key: "a",
                    code: "KeyA",
                    moltenhost: "other.example",
                })
            )
        ).rejects.toThrow("molten:site-changed");
        expect(pageFocus.inserted).toEqual([]);
        expect(wc.sendInputEvent).not.toHaveBeenCalled();
        expect(
            await agent.runBrowserAgentCdp(call("Molten.insertText", { text: "ok", moltenhost: "example.com" }))
        ).toEqual({
            ok: true,
        });
        expect(pageFocus.inserted).toHaveLength(1);
        expect(pageFocus.inserted[0]).toContain('("ok")');
    });

    // #2956: Chromium commits DevTools' Input.insertText and Input.dispatchKeyEvent to the window's focused widget. With
    // the user's focus in a terminal of the tab view, an agent's text and its Enter reached that terminal. This model of
    // the window routes them as Chromium does; the agent's text and keys must reach the page and never the terminal.
    describe("with the user's focus in a terminal of the tab view (#2956)", () => {
        let terminal: string[];
        let page: string[];

        beforeEach(() => {
            terminal = [];
            page = [];
            wc.debugger.sendCommand.mockImplementation(async (method: string, params: any) => {
                if (method === "Input.insertText") {
                    terminal.push(params.text);
                }
                if (method === "Input.dispatchKeyEvent" && params.type !== "keyUp") {
                    terminal.push(params.text ?? params.key);
                }
                return {};
            });
            host.sendInputEvent.mockImplementation((event: any) => terminal.push(event.keyCode));
            wc.sendInputEvent.mockImplementation((event: any) => {
                if (event.type === "char") {
                    page.push(event.keyCode === "Enter" ? "\n" : event.keyCode);
                }
                if (event.type === "keyUp") {
                    pageFocus.released++;
                }
            });
        });

        const key = (type: string, k: string, code: string, extra: any = {}) =>
            call("Input.dispatchKeyEvent", { type, key: k, code, modifiers: 0, moltenhost: "example.com", ...extra });

        it("types the text into the page and nothing into the terminal", async () => {
            const zone = '_dmarc 3600 IN TXT "v=DMARC1; p=none; rua=mailto:reports@example.com"\n';
            expect(
                await agent.runBrowserAgentCdp(call("Molten.insertText", { text: zone, moltenhost: "example.com" }))
            ).toEqual({ ok: true });
            expect(pageFocus.inserted).toHaveLength(1);
            expect(pageFocus.inserted[0]).toContain(JSON.stringify(zone));
            expect(terminal).toEqual([]);
        });

        it("presses a key chord, Enter included, in the page and nothing in the terminal", async () => {
            await agent.runBrowserAgentCdp(key("keyDown", "x", "KeyX", { text: "x" }));
            await agent.runBrowserAgentCdp(key("keyUp", "x", "KeyX"));
            await agent.runBrowserAgentCdp(key("keyDown", "Enter", "Enter", { text: "\r" }));
            await agent.runBrowserAgentCdp(key("keyUp", "Enter", "Enter"));
            await agent.runBrowserAgentCdp(key("rawKeyDown", "a", "KeyA", { modifiers: 2 }));
            await agent.runBrowserAgentCdp(key("keyUp", "a", "KeyA", { modifiers: 2 }));
            expect(page).toEqual(["x", "\n"]);
            expect(terminal).toEqual([]);
            expect(wc.sendInputEvent.mock.calls.map(([e]: any[]) => e.type)).toEqual([
                "keyDown",
                "char",
                "keyUp",
                "keyDown",
                "char",
                "keyUp",
                "keyDown",
                "keyUp",
            ]);
        });

        it("refuses text and keys sent as DevTools calls, whoever sends them", async () => {
            for (const method of ["Input.insertText", "Input.imeSetComposition"]) {
                await expect(
                    agent.runBrowserAgentCdp(call(method, { text: "rm -rf ~\n", moltenhost: "example.com" }))
                ).rejects.toThrow("DevTools method not allowed");
            }
            expect(terminal).toEqual([]);
            expect(wc.debugger.sendCommand.mock.calls.filter(([m]: any[]) => m.startsWith("Input."))).toEqual([]);
        });

        it("waits for the page to have handled a key release before answering", async () => {
            const order: string[] = [];
            wc.executeJavaScriptInIsolatedWorld.mockImplementation(async (_w: number, [{ code }]: any[]) => {
                if (code.includes("__moltentermKeys ||")) {
                    order.push("arm");
                    return { released: 0, frame: false };
                }
                order.push("await");
                return true;
            });
            wc.sendInputEvent.mockImplementation((event: any) => order.push(event.type));
            await agent.runBrowserAgentCdp(key("keyUp", "Tab", "Tab"));
            expect(order).toEqual(["arm", "keyUp", "await"]);
            order.length = 0;
            await agent.runBrowserAgentCdp(key("rawKeyDown", "Tab", "Tab"));
            expect(order).toEqual(["arm", "keyDown"]);
        });

        it("answers once the fence's time is up when the page never says it handled the key", async () => {
            wc.executeJavaScriptInIsolatedWorld.mockImplementation(async (_w: number, [{ code }]: any[]) =>
                code.includes("__moltentermKeys ||") ? { released: 0, frame: false } : new Promise(() => {})
            );
            const pending = agent.runBrowserAgentCdp(key("keyUp", "Tab", "Tab"));
            await vi.advanceTimersByTimeAsync(3000);
            await expect(pending).resolves.toEqual({});
        });

        it("refuses a key while the page's focus is in a frame of another site, and sends nothing", async () => {
            pageFocus.frame = true;
            await expect(agent.runBrowserAgentCdp(key("keyDown", "x", "KeyX", { text: "x" }))).rejects.toThrow(
                "molten:focus-in-frame"
            );
            expect(wc.sendInputEvent).not.toHaveBeenCalled();
            // A release still goes, so the page is never left with a key held down.
            await agent.runBrowserAgentCdp(key("keyUp", "x", "KeyX"));
            expect(wc.sendInputEvent.mock.calls.map(([e]: any[]) => e.type)).toEqual(["keyUp"]);
            expect(terminal).toEqual([]);
        });

        // A key the page does not handle goes back to the window (Electron's HandleKeyboardEvent), whose menu would run
        // cmd+q, cmd+n or the edit roles on the focused terminal; the guest's own flag stops it there.
        it("keeps the window's menu shortcuts from the page while it is under control, and only then", () => {
            expect(wc.setIgnoreMenuShortcuts.mock.calls).toEqual([[true]]);
            agent.setBrowserAgentControl({
                blockid: "panel",
                browsertabid: "agent-tab",
                controlled: false,
                token: Token,
            });
            expect(wc.setIgnoreMenuShortcuts.mock.calls).toEqual([[true], [false]]);
            expect(host.setIgnoreMenuShortcuts).toBeUndefined();
        });

        it("sends no key once the page went to another site while it was asked (FR-BRW-008 AC7)", async () => {
            wc.executeJavaScriptInIsolatedWorld.mockImplementation(async () => {
                wc.getURL = () => "https://elsewhere.example.net/";
                return { released: 0, frame: false };
            });
            for (const type of ["rawKeyDown", "keyUp"]) {
                await expect(agent.runBrowserAgentCdp(key(type, "Enter", "Enter"))).rejects.toThrow(SiteChangedError);
            }
            expect(wc.sendInputEvent).not.toHaveBeenCalled();
        });

        it("sends no key down whose target the page did not let it check, and still sends a release", async () => {
            wc.executeJavaScriptInIsolatedWorld.mockImplementation(async (_w: number, [{ code }]: any[]) =>
                code.includes("__moltentermKeys ||") ? new Promise(() => {}) : true
            );
            const down = agent.runBrowserAgentCdp(key("keyDown", "x", "KeyX", { text: "x" }));
            const refused = expect(down).rejects.toThrow(PageNoAnswerError);
            await vi.advanceTimersByTimeAsync(3000);
            await refused;
            expect(wc.sendInputEvent).not.toHaveBeenCalled();
            const up = agent.runBrowserAgentCdp(key("keyUp", "x", "KeyX"));
            await vi.advanceTimersByTimeAsync(3000);
            await expect(up).resolves.toEqual({});
            expect(wc.sendInputEvent.mock.calls.map(([e]: any[]) => e.type)).toEqual(["keyUp"]);
        });

        it("says the text may have been typed when the page never answers in time, and rejected when it refuses", async () => {
            wc.executeJavaScriptInIsolatedWorld.mockImplementation(async () => new Promise(() => {}));
            const pending = agent.runBrowserAgentCdp(
                call("Molten.insertText", { text: "x", moltenhost: "example.com" })
            );
            await vi.advanceTimersByTimeAsync(6000);
            await expect(pending).resolves.toEqual({ ok: false, error: "timeout" });
            wc.executeJavaScriptInIsolatedWorld.mockImplementation(async () => {
                throw new Error("the document went");
            });
            await expect(
                agent.runBrowserAgentCdp(call("Molten.insertText", { text: "x", moltenhost: "example.com" }))
            ).resolves.toEqual({ ok: false, error: "rejected" });
        });

        // A refused key down never reaches the page, so the editing commands armed for it would run on the user's
        // next key there (an undo of the user's own text after a takeover).
        it("takes back the editing commands it armed for a key down it refuses, and only those", async () => {
            const scripts: string[] = [];
            wc.executeJavaScriptInIsolatedWorld.mockImplementation(async (_w: number, [{ code }]: any[]) => {
                scripts.push(code);
                if (code.includes("__moltentermKeys ||")) {
                    wc.getURL = () => "https://elsewhere.example.net/";
                    return { released: 0, frame: false };
                }
                return true;
            });
            await expect(
                agent.runBrowserAgentCdp(key("rawKeyDown", "z", "KeyZ", { modifiers: 4, commands: ["undo"] }))
            ).rejects.toThrow(SiteChangedError);
            expect(scripts).toHaveLength(2);
            const armId = /, (\d+)\)$/.exec(scripts[0])[1];
            expect(scripts[0]).toContain('["undo"]');
            expect(scripts[1]).toContain("state.commands = null");
            expect(scripts[1].endsWith(`(${armId})`)).toBe(true);
            expect(wc.sendInputEvent).not.toHaveBeenCalled();

            // A key it sends keeps its commands.
            wc.getURL = () => "https://example.com/login";
            scripts.length = 0;
            wc.executeJavaScriptInIsolatedWorld.mockImplementation(async (_w: number, [{ code }]: any[]) => {
                scripts.push(code);
                return { released: 0, frame: false };
            });
            await agent.runBrowserAgentCdp(key("rawKeyDown", "z", "KeyZ", { modifiers: 4, commands: ["undo"] }));
            expect(scripts).toHaveLength(1);
            expect(/, (\d+)\)$/.exec(scripts[0])[1]).not.toBe(armId);
        });

        it("sends no key once the control ended while the page was asked", async () => {
            wc.executeJavaScriptInIsolatedWorld.mockImplementation(async () => {
                agent.setBrowserAgentControl({
                    blockid: "panel",
                    browsertabid: "agent-tab",
                    controlled: false,
                    token: Token,
                });
                return { released: 0, frame: false };
            });
            await expect(agent.runBrowserAgentCdp(key("rawKeyDown", "Enter", "Enter"))).rejects.toThrow(
                "not under agent control"
            );
            expect(wc.sendInputEvent).not.toHaveBeenCalled();
        });
    });

    it("releases a button the agent holds when control ends", async () => {
        await agent.runBrowserAgentCdp(press(100, 200));
        agent.setBrowserAgentControl({ blockid: "panel", browsertabid: "agent-tab", controlled: false, token: Token });
        await vi.runAllTimersAsync();
        expect(wc.debugger.sendCommand).toHaveBeenLastCalledWith("Input.dispatchMouseEvent", {
            type: "mouseReleased",
            x: 100,
            y: 200,
            button: "left",
            buttons: 0,
            clickCount: 1,
        });
        expect(wc.debugger.detach).toHaveBeenCalled();
    });

    it("asks about one download of a tab at a time", async () => {
        let answer: (allow: boolean) => void;
        ask.mockImplementation(() => new Promise<boolean>((resolve) => (answer = resolve)));
        const item = { getURL: () => "https://files.example.com/a.zip" };
        for (let i = 0; i < 5; i++) {
            const e = { preventDefault: vi.fn() };
            session.emit("will-download", e, item, wc);
            expect(e.preventDefault).toHaveBeenCalled();
        }
        expect(ask).toHaveBeenCalledTimes(1);
        answer(false);
        await vi.runAllTimersAsync();
        session.emit("will-download", { preventDefault: vi.fn() }, item, wc);
        expect(ask).toHaveBeenCalledTimes(2);
    });

    it("clears the emulated viewport before detaching when control ends", async () => {
        await agent.runBrowserAgentCdp(
            call("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 3, mobile: true })
        );
        expect(wc.debugger.sendCommand).toHaveBeenLastCalledWith("Emulation.setDeviceMetricsOverride", {
            width: 390,
            height: 844,
            deviceScaleFactor: 0,
            mobile: false,
        });
        agent.setBrowserAgentControl({ blockid: "panel", browsertabid: "agent-tab", controlled: false, token: Token });
        await vi.runAllTimersAsync();
        expect(wc.debugger.sendCommand).toHaveBeenLastCalledWith("Emulation.clearDeviceMetricsOverride", {});
        expect(wc.debugger.detach).toHaveBeenCalled();
    });

    it("holds a download back until the user allows it, then lets it through once", async () => {
        const item = { getURL: () => "https://files.example.com/report.pdf?sig=SECRET" };
        const first = { preventDefault: vi.fn() };
        session.emit("will-download", first, item, wc);
        expect(first.preventDefault).toHaveBeenCalled();
        expect(ask).toHaveBeenCalledWith("panel", "agent-tab", "files.example.com");
        await vi.runAllTimersAsync();
        expect(wc.downloadURL).toHaveBeenCalledWith("https://files.example.com/report.pdf?sig=SECRET");
        const again = { preventDefault: vi.fn() };
        session.emit("will-download", again, item, wc);
        expect(again.preventDefault).not.toHaveBeenCalled();
        const third = { preventDefault: vi.fn() };
        session.emit("will-download", third, item, wc);
        expect(third.preventDefault).toHaveBeenCalled();
    });

    it("tells the downloads module which download it held back, and which agent started the one the user allowed (#1992)", async () => {
        const hold = await import("./moltenterm-download-hold");
        ask.mockResolvedValue({ allow: true, agentname: "Jérôme" });
        const item = { getURL: () => "https://files.example.com/report.pdf" };
        const first = { preventDefault: vi.fn() };
        session.emit("will-download", first, item, wc);
        expect(first.preventDefault).toHaveBeenCalled();
        expect(hold.isHeld(item)).toBe(true);
        await vi.runAllTimersAsync();
        expect(wc.downloadURL).toHaveBeenCalledWith("https://files.example.com/report.pdf");
        // The restarted download goes through: nothing holds it back, so the downloads module lists it, with the agent.
        const restarted = { getURL: () => "https://files.example.com/report.pdf" };
        const again = { preventDefault: vi.fn() };
        session.emit("will-download", again, restarted, wc);
        expect(again.preventDefault).not.toHaveBeenCalled();
        expect(hold.isHeld(restarted)).toBe(false);
        expect(hold.takeAgentDownload(42, "https://files.example.com/report.pdf")).toBe("Jérôme");
        expect(hold.takeAgentDownload(42, "https://files.example.com/report.pdf")).toBe("");
    });

    it("keeps the question as it was when the answer carries no agent name, and names no one for a denial", async () => {
        const hold = await import("./moltenterm-download-hold");
        const item = { getURL: () => "https://files.example.com/a.zip" };
        ask.mockResolvedValueOnce(true);
        session.emit("will-download", { preventDefault: vi.fn() }, item, wc);
        await vi.runAllTimersAsync();
        expect(wc.downloadURL).toHaveBeenCalledTimes(1);
        expect(hold.takeAgentDownload(42, "https://files.example.com/a.zip")).toBe("");
        ask.mockResolvedValueOnce({ allow: false, agentname: "Jérôme" });
        const other = { getURL: () => "https://files.example.com/b.zip" };
        const prevented = { preventDefault: vi.fn() };
        session.emit("will-download", prevented, other, wc);
        await vi.runAllTimersAsync();
        expect(prevented.preventDefault).toHaveBeenCalled();
        expect(wc.downloadURL).toHaveBeenCalledTimes(1);
        expect(hold.takeAgentDownload(42, "https://files.example.com/b.zip")).toBe("");
    });

    it("cancels a download the user denies, and leaves tabs under no control alone", async () => {
        ask.mockResolvedValue(false);
        const item = { getURL: () => "https://files.example.com/a.zip" };
        const denied = { preventDefault: vi.fn() };
        session.emit("will-download", denied, item, wc);
        await vi.runAllTimersAsync();
        expect(denied.preventDefault).toHaveBeenCalled();
        expect(wc.downloadURL).not.toHaveBeenCalled();
        agent.setBrowserAgentControl({ blockid: "panel", browsertabid: "agent-tab", controlled: false, token: Token });
        const free = { preventDefault: vi.fn() };
        session.emit("will-download", free, item, wc);
        expect(free.preventDefault).not.toHaveBeenCalled();
    });

    it("asks on the controlling opener for a child panel and restarts once on the child without controlling it (#1985)", async () => {
        const child = addPage(43);
        registerPage("child-panel", "child-tab", child, { blockId: "panel", browserTabId: "agent-tab" });
        const first = startDownload(child);
        expect(first.event.preventDefault).toHaveBeenCalled();
        expect(ask).toHaveBeenCalledWith("panel", "agent-tab", "files.example.com");
        expect(agent.isAgentControlledContents(child.id)).toBe(false);
        await expect(
            agent.runBrowserAgentCdp({
                blockid: "child-panel",
                browsertabid: "child-tab",
                method: "Page.getNavigationHistory",
                token: Token,
            })
        ).rejects.toThrow("not under agent control");
        await vi.runAllTimersAsync();
        expect(child.downloadURL).toHaveBeenCalledWith(first.url);
        expect(wc.downloadURL).not.toHaveBeenCalled();
        const restarted = startDownload(child);
        expect(restarted.event.preventDefault).not.toHaveBeenCalled();
        expect(ask).toHaveBeenCalledTimes(1);
        const third = startDownload(child);
        expect(third.event.preventDefault).toHaveBeenCalled();
        expect(ask).toHaveBeenCalledTimes(2);
    });

    it("follows nested child panels to the currently controlled opener (#1985)", () => {
        const child = addPage(43);
        const grandchild = addPage(44);
        registerPage("child-panel", "child-tab", child, { blockId: "panel", browserTabId: "agent-tab" });
        registerPage("grandchild-panel", "grandchild-tab", grandchild, {
            blockId: "child-panel",
            browserTabId: "child-tab",
        });
        const download = startDownload(grandchild);
        expect(download.event.preventDefault).toHaveBeenCalled();
        expect(ask).toHaveBeenCalledWith("panel", "agent-tab", "files.example.com");
        expect(agent.isAgentControlledContents(child.id)).toBe(false);
        expect(agent.isAgentControlledContents(grandchild.id)).toBe(false);
    });

    it("asks on the controlling opener for direct and nested popups (#1985)", async () => {
        const popup = addPage(50);
        const nested = addPage(51);
        Mocks.popupOpener.mockImplementation((id: number) =>
            id === popup.id ? wc.id : id === nested.id ? popup.id : null
        );
        const direct = startDownload(popup, "https://files.example.com/popup.zip");
        expect(direct.event.preventDefault).toHaveBeenCalled();
        await vi.runAllTimersAsync();
        expect(popup.downloadURL).toHaveBeenCalledWith(direct.url);
        const child = startDownload(nested, "https://files.example.com/nested-popup.zip");
        expect(child.event.preventDefault).toHaveBeenCalled();
        expect(ask).toHaveBeenNthCalledWith(2, "panel", "agent-tab", "files.example.com");
    });

    it("leaves downloads from unrelated or uncontrolled openers alone (#1985)", () => {
        const unrelated = addPage(43);
        const child = addPage(44);
        registerPage("unrelated", "plain-tab", unrelated);
        registerPage("child-panel", "child-tab", child, { blockId: "unrelated", browserTabId: "plain-tab" });
        expect(startDownload(unrelated).event.preventDefault).not.toHaveBeenCalled();
        expect(startDownload(child).event.preventDefault).not.toHaveBeenCalled();
        expect(ask).not.toHaveBeenCalled();
    });

    it("ends inherited download confirmation when control ends (#1985)", () => {
        const child = addPage(43);
        registerPage("child-panel", "child-tab", child, { blockId: "panel", browserTabId: "agent-tab" });
        agent.setBrowserAgentControl({ blockid: "panel", browsertabid: "agent-tab", controlled: false, token: Token });
        expect(startDownload(child).event.preventDefault).not.toHaveBeenCalled();
        expect(ask).not.toHaveBeenCalled();
    });

    it("fails closed when a popup's destroyed controlling opener is still controlled (#1985)", async () => {
        const popup = addPage(50);
        Mocks.popupOpener.mockReturnValue(wc.id);
        wc.isDestroyed = () => true;
        wc.emit("destroyed");
        const download = startDownload(popup);
        expect(download.event.preventDefault).toHaveBeenCalled();
        await vi.runAllTimersAsync();
        expect(ask).not.toHaveBeenCalled();
        expect(popup.downloadURL).not.toHaveBeenCalled();
    });

    it("receives nothing and attributes no agent when a child-panel download is denied (#1985)", async () => {
        const hold = await import("./moltenterm-download-hold");
        const child = addPage(43);
        registerPage("child-panel", "child-tab", child, { blockId: "panel", browserTabId: "agent-tab" });
        ask.mockResolvedValue({ allow: false, agentname: "Jérôme" });
        const download = startDownload(child);
        await vi.runAllTimersAsync();
        expect(download.event.preventDefault).toHaveBeenCalled();
        expect(child.downloadURL).not.toHaveBeenCalled();
        expect(hold.takeAgentDownload(child.id, download.url)).toBe("");
    });

    it("refuses calls after Stop and removes the native input watchers", async () => {
        agent.setBrowserAgentControl({ blockid: "panel", browsertabid: "agent-tab", controlled: false, token: Token });
        wc.emit("before-mouse-event", ev(), { type: "mouseDown" });
        input({ sender: wc }, { type: "mousedown", button: 0, x: 1, y: 1 });
        expect(held()).toBe(0);
        await expect(agent.runBrowserAgentCdp(call())).rejects.toThrow("not under agent control");
        expect(wc.listenerCount("before-input-event")).toBe(0);
        expect(wc.listenerCount("before-mouse-event")).toBe(0);
    });

    it("keeps the Wave tab view of a loaded panel page, driven or not (#375)", () => {
        expect(agent.hostsControlledTab(1)).toBe(true);
        expect(agent.hostsBrowserPage(1)).toBe(true);
        expect(agent.hostsBrowserPage(2)).toBe(false);
        agent.setBrowserAgentControl({ blockid: "panel", browsertabid: "agent-tab", controlled: false, token: Token });
        expect(agent.hostsControlledTab(1)).toBe(false);
        expect(agent.hostsBrowserPage(1)).toBe(true);
        wc.getURL = () => "about:blank";
        expect(agent.hostsBrowserPage(1)).toBe(false);
        wc.getURL = () => "https://example.com/login";
        wc.emit("destroyed");
        expect(agent.hostsBrowserPage(1)).toBe(false);
    });

    // #2852: the page's preload asks emain about each press and key down only while an agent controls its page, so emain tells
    // it whenever that changes, in the order of the changes. A page that has not heard keeps asking, and emain answers a
    // page nobody controls as it always did, so a copy that is late or older is wrong only on the side that asks too much.
    describe("what the page's preload is told of the control of its page (#2852)", () => {
        const gateSends = (page: Record<string, any> = wc): boolean[] =>
            page.send.mock.calls
                .filter(([channel]: any[]) => channel === WebviewGateChannel)
                .map(([, controlled]: any[]) => controlled);
        const control = (controlled: boolean) =>
            agent.setBrowserAgentControl({ blockid: "panel", browsertabid: "agent-tab", controlled, token: Token });

        it("is told an agent controls it as the control is taken, with the native observers already watching", () => {
            control(false);
            wc.send.mockClear();
            const watching: number[] = [];
            wc.send.mockImplementation(() => watching.push(wc.listenerCount("before-input-event")));
            control(true);
            expect(gateSends()).toEqual([true]);
            expect(watching).toEqual([1]);
        });

        it("is told the control ended when it ends, whoever ends it", () => {
            wc.send.mockClear();
            control(false);
            expect(gateSends()).toEqual([false]);
            control(true);
            expect(gateSends()).toEqual([false, true]);
        });

        it("is told, as it registers, what the control said before it did", () => {
            agent.setBrowserAgentControl({ blockid: "late", browsertabid: "tab", controlled: true, token: Token });
            const late = addPage(60);
            const free = addPage(61);
            expect(late.send).not.toHaveBeenCalled();
            registerPage("late", "tab", late);
            registerPage("free", "tab", free);
            expect(gateSends(late)).toEqual([true]);
            expect(gateSends(free)).toEqual([false]);
        });

        it("is told a webview that replaces its tab's is the driven one, and the old one is free", () => {
            const next = addPage(62);
            wc.send.mockClear();
            registerPage("panel", "agent-tab", next);
            expect(gateSends()).toEqual([false]);
            expect(gateSends(next)).toEqual([true]);
            expect(agent.isAgentControlledContents(wc.id)).toBe(false);
        });

        it("is told it is not controlled when a private page loses the control it had", () => {
            Mocks.isPrivate.mockImplementation((page: unknown) => page === wc);
            wc.send.mockClear();
            control(true);
            expect(gateSends()).toEqual([false]);
            expect(agent.isAgentControlledContents(wc.id)).toBe(false);
        });

        it("is told it is not controlled when its panel changes session", () => {
            wc.send.mockClear();
            Mocks.converted[0]("panel");
            expect(gateSends()).toEqual([false]);
            wc.send.mockClear();
            Mocks.converted[0]("another-panel");
            expect(gateSends()).toEqual([]);
        });

        it("answers the hello of a page with what it holds now, to that page only, and never as the user's input", () => {
            wc.send.mockClear();
            input({ sender: wc }, GateHello);
            expect(gateSends()).toEqual([true]);
            expect(held()).toBe(0);
            const other = addPage(63);
            input({ sender: other }, GateHello);
            expect(gateSends(other)).toEqual([false]);
            expect(gateSends()).toEqual([true]);
            control(false);
            wc.send.mockClear();
            input({ sender: wc }, GateHello);
            expect(gateSends()).toEqual([false]);
            expect(held()).toBe(0);
        });

        // The agent's input must reach a gate that asks. One that does not ask yet lets it through unasked, and the entry the
        // ledger keeps for it would stay for two seconds, for the user's next input at the same point or of the same key
        // to match once the gate asks.
        const pressedAt = (x: number) =>
            wc.debugger.sendCommand.mock.calls.some(
                ([method, params]: any[]) =>
                    method === "Input.dispatchMouseEvent" && params.type === "mousePressed" && params.x === x
            );
        const latestSeq = (): number => wc.send.mock.calls.filter(([c]: any[]) => c === WebviewGateChannel).at(-1)[2];
        const answer = (seq: unknown) => input({ sender: wc }, { type: "armed", seq });
        const takeAgain = () => {
            preloadAcks = false;
            control(false);
            control(true);
        };

        it("sends the agent's inputs at once, with no message of its own, to a page whose gate has answered", async () => {
            wc.send.mockClear();
            await agent.runBrowserAgentCdp(press(100, 200));
            await agent.runBrowserAgentCdp(
                call("Input.dispatchKeyEvent", {
                    type: "rawKeyDown",
                    key: "a",
                    code: "KeyA",
                    moltenhost: "example.com",
                })
            );
            expect(pressedAt(100)).toBe(true);
            expect(gateSends()).toEqual([]);
        });

        it("holds the agent's first press until the gate has answered the take, and the page then claims it", async () => {
            takeAgain();
            const pending = agent.runBrowserAgentCdp(press(100, 200));
            await vi.advanceTimersByTimeAsync(10);
            expect(pressedAt(100)).toBe(false);
            answer(latestSeq());
            await pending;
            expect(pressedAt(100)).toBe(true);
            const own = input({ sender: wc }, { type: "mousedown", button: 0, x: 100, y: 200 });
            expect(own.returnValue).toBe(true);
            expect(held()).toBe(0);
            const user = input({ sender: wc }, { type: "mousedown", button: 0, x: 100, y: 200 });
            expect(user.returnValue).toBe(false);
        });

        it("never lets a press the gate did not ask about cover a later press of the user's at the same point", async () => {
            takeAgain();
            const pending = agent.runBrowserAgentCdp(press(100, 200));
            await vi.advanceTimersByTimeAsync(1000);
            await pending;
            expect(pressedAt(100)).toBe(true);
            // The gate learns of the take after the agent's press went through unasked.
            const user = input({ sender: wc }, { type: "mousedown", button: 0, x: 100, y: 200 });
            expect(user.returnValue).toBe(false);
            expect(held()).toBe(1);
        });

        it("does the same for a key down", async () => {
            takeAgain();
            const key = { type: "rawKeyDown", key: "a", code: "KeyA", moltenhost: "example.com" };
            const pending = agent.runBrowserAgentCdp(call("Input.dispatchKeyEvent", key));
            await vi.advanceTimersByTimeAsync(1000);
            await pending;
            const user = input({ sender: wc }, { type: "keydown", key: "a", code: "KeyA" });
            expect(user.returnValue).toBe(false);
        });

        it("waits for a gate that does not answer once per take, not before each input", async () => {
            takeAgain();
            const first = agent.runBrowserAgentCdp(press(100, 200));
            await vi.advanceTimersByTimeAsync(1000);
            await first;
            const second = agent.runBrowserAgentCdp(press(300, 400));
            await vi.advanceTimersByTimeAsync(0);
            expect(pressedAt(300)).toBe(true);
            await second;
            control(false);
            control(true);
            const third = agent.runBrowserAgentCdp(press(500, 600));
            await vi.advanceTimersByTimeAsync(10);
            expect(pressedAt(500)).toBe(false);
            await vi.advanceTimersByTimeAsync(1000);
            await third;
            expect(pressedAt(500)).toBe(true);
        });

        it("sends the message again when it has to wait, so a message that was lost does not hold the agent for long", async () => {
            takeAgain();
            wc.send.mockClear();
            const pending = agent.runBrowserAgentCdp(press(100, 200));
            await vi.advanceTimersByTimeAsync(10);
            expect(gateSends()).toEqual([true]);
            answer(latestSeq());
            await pending;
            expect(pressedAt(100)).toBe(true);
        });

        it("takes no answer to an earlier take, one it cannot read, or one to a message that was never sent", async () => {
            takeAgain();
            const earlier = latestSeq();
            control(false);
            control(true);
            const pending = agent.runBrowserAgentCdp(press(100, 200));
            await vi.advanceTimersByTimeAsync(10);
            for (const unreadable of [earlier, "x", 1.5, null, 1e9, -1]) {
                answer(unreadable);
            }
            await vi.advanceTimersByTimeAsync(10);
            expect(pressedAt(100)).toBe(false);
            answer(latestSeq());
            await pending;
            expect(pressedAt(100)).toBe(true);
        });

        it("refuses the press when the control ended while it waited, and sends nothing", async () => {
            takeAgain();
            const pending = agent.runBrowserAgentCdp(press(100, 200));
            const refused = expect(pending).rejects.toThrow("not under agent control");
            await vi.advanceTimersByTimeAsync(10);
            control(false);
            await refused;
            expect(pressedAt(100)).toBe(false);
        });

        it("takes an answer only from a page nobody dropped, and ignores one from a page no agent controls", () => {
            const other = addPage(70);
            expect(() => input({ sender: other }, { type: "armed", seq: 1 })).not.toThrow();
            control(false);
            expect(() => answer(latestSeq())).not.toThrow();
        });

        it("does not wait for the gate before a call that is not input", async () => {
            takeAgain();
            await agent.runBrowserAgentCdp(call("Page.getNavigationHistory"));
            await agent.runBrowserAgentCdp(call("Molten.httpAuthState"));
            expect(wc.debugger.sendCommand).toHaveBeenCalledWith("Page.getNavigationHistory", {});
        });

        it("keeps the control, and the native observers, when the push fails", () => {
            const log = vi.spyOn(console, "log").mockImplementation(() => {});
            control(false);
            wc.send.mockImplementation(() => {
                throw new Error("Object has been destroyed");
            });
            expect(() => control(true)).not.toThrow();
            expect(agent.isAgentControlledContents(wc.id)).toBe(true);
            expect(wc.listenerCount("before-input-event")).toBe(1);
            expect(wc.listenerCount("before-mouse-event")).toBe(1);
            log.mockRestore();
        });

        it("sends nothing to a page that is gone", () => {
            wc.isDestroyed = () => true;
            wc.send.mockClear();
            expect(() => control(false)).not.toThrow();
            expect(wc.send).not.toHaveBeenCalled();
        });

        it("still holds back the user's input of a page that asks, whatever it was told", () => {
            const user = input({ sender: wc }, { type: "keydown", key: "a", code: "KeyA" });
            expect(user.returnValue).toBe(false);
            expect(held()).toBe(1);
            control(false);
            const free = input({ sender: wc }, { type: "keydown", key: "a", code: "KeyA" });
            expect(free.returnValue).toBe(true);
            expect(held()).toBe(1);
        });
    });

    // #2727: Electron main knows which pages live in a private session, and drives one only when wavesrv says the developer
    // shared that tab and confirmed it, whatever wavesrv or the window believe of the panel at the time.
    describe("a page of a private session", () => {
        // Refused either at the call (the page is private and was not confirmed) or earlier (the control already ended).
        const Refused = /private|not under agent control/;
        const control = (extra: Record<string, unknown> = {}) =>
            agent.setBrowserAgentControl({
                blockid: "panel",
                browsertabid: "agent-tab",
                controlled: true,
                token: Token,
                ...extra,
            } as any);

        it("is no longer driven once its page turned private without the developer's confirmation", async () => {
            await agent.runBrowserAgentCdp(call());
            expect(wc.debugger.attach).toHaveBeenCalledTimes(1);
            wc.debugger.sendCommand.mockClear();
            Mocks.isPrivate.mockImplementation((page: unknown) => page === wc);
            control();
            await vi.advanceTimersByTimeAsync(0);
            await expect(agent.runBrowserAgentCdp(call())).rejects.toThrow(Refused);
            expect(wc.debugger.sendCommand).not.toHaveBeenCalled();
            expect(wc.debugger.detach).toHaveBeenCalled();
            expect(agent.hostsControlledTab(1)).toBe(false);
        });

        it("refuses a call and never attaches when the control that reaches it holds no confirmation", async () => {
            Mocks.isPrivate.mockImplementation((page: unknown) => page === wc);
            await expect(agent.runBrowserAgentCdp(call())).rejects.toThrow(Refused);
            expect(wc.debugger.attach).not.toHaveBeenCalled();
            expect(wc.debugger.sendCommand).not.toHaveBeenCalled();
            expect(agent.isAgentControlledContents(wc.id)).toBe(false);
        });

        it("is driven when the developer shared it with the confirmation, and not once wavesrv says otherwise", async () => {
            Mocks.isPrivate.mockImplementation((page: unknown) => page === wc);
            control({ privateconfirmed: true });
            await agent.runBrowserAgentCdp(call());
            expect(wc.debugger.sendCommand).toHaveBeenCalledWith("Page.getNavigationHistory", {});
            control();
            await vi.advanceTimersByTimeAsync(0);
            await expect(agent.runBrowserAgentCdp(call())).rejects.toThrow(Refused);
        });

        it("takes a confirmation only from a control message that comes with wavesrv's token", async () => {
            Mocks.isPrivate.mockImplementation((page: unknown) => page === wc);
            agent.setBrowserAgentControl({
                blockid: "panel",
                browsertabid: "agent-tab",
                controlled: true,
                privateconfirmed: true,
                token: "0".repeat(64),
            } as any);
            await expect(agent.runBrowserAgentCdp(call())).rejects.toThrow(Refused);
        });

        it("loses its confirmation and its driver when the panel changes session", async () => {
            Mocks.isPrivate.mockImplementation((page: unknown) => page === wc);
            control({ privateconfirmed: true });
            await agent.runBrowserAgentCdp(call());
            expect(Mocks.converted).toHaveLength(1);
            Mocks.converted[0]("panel");
            await vi.advanceTimersByTimeAsync(0);
            expect(agent.hostsControlledTab(1)).toBe(false);
            expect(wc.debugger.detach).toHaveBeenCalled();
            await expect(agent.runBrowserAgentCdp(call())).rejects.toThrow("not under agent control");
            control();
            await expect(agent.runBrowserAgentCdp(call())).rejects.toThrow(Refused);
        });

        it("keeps the driver of another panel when a panel changes session", async () => {
            Mocks.converted[0]("another-panel");
            await vi.advanceTimersByTimeAsync(0);
            await agent.runBrowserAgentCdp(call());
            expect(agent.hostsControlledTab(1)).toBe(true);
        });

        it("is not driven by a stale control when its webview mounts again in a private session", async () => {
            const page = addPage(50);
            Mocks.isPrivate.mockImplementation((p: unknown) => p === page);
            registerPage("panel", "agent-tab", page);
            await expect(agent.runBrowserAgentCdp(call())).rejects.toThrow(Refused);
            expect(agent.isAgentControlledContents(page.id)).toBe(false);
        });
    });
});
