// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import {
    GateEventTypes,
    gateArmedSeq,
    GateHello,
    InputReport,
    installWebviewInputGate,
    isGateHello,
    WebviewGateChannel,
    WebviewInputChannel,
    WebviewInputGate,
} from "./moltenterm-webview-input-gate";

const event = (type: string, extra: Record<string, unknown> = {}) => ({
    type,
    isTrusted: true,
    preventDefault: vi.fn(),
    stopImmediatePropagation: vi.fn(),
    ...extra,
});

// A typed word and a few clicks: the press and key down are the only events that ask.
const typeAndClick = (gate: WebviewInputGate, keys = 100, clicks = 20) => {
    const events: ReturnType<typeof event>[] = [];
    for (let i = 0; i < keys; i++) {
        const key = { key: "a", code: "KeyA" };
        for (const type of ["keydown", "keypress", "keyup"]) {
            events.push(event(type, key));
        }
    }
    for (let i = 0; i < clicks; i++) {
        const point = { button: 0, clientX: 30 + i, clientY: 40 };
        for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup", "click"]) {
            events.push(event(type, point));
        }
    }
    return events.map((e) => gate.handle(e));
};

// What the preload hands the gate: ipcRenderer and the window, observed.
const makeFakes = () => {
    const log: string[] = [];
    const listeners = new Map<string, ((event: unknown, ...args: unknown[]) => void)[]>();
    const syncs: { channel: string; report: any }[] = [];
    const sends: { channel: string; report: any }[] = [];
    const domListeners = new Map<string, ((event: any) => void)[]>();
    const ipc = {
        answer: true as unknown,
        send: (channel: string, ...args: unknown[]) => {
            log.push(`send ${channel}`);
            sends.push({ channel, report: args[0] });
        },
        sendSync: (channel: string, ...args: unknown[]) => {
            syncs.push({ channel, report: args[0] });
            if (ipc.answer instanceof Error) {
                throw ipc.answer;
            }
            return ipc.answer;
        },
        on: (channel: string, listener: (event: unknown, ...args: unknown[]) => void) => {
            log.push(`on ${channel}`);
            listeners.set(channel, [...(listeners.get(channel) ?? []), listener]);
        },
    };
    const target = (kind: string) => ({
        addEventListener: (type: string, listener: (event: any) => void) => {
            log.push(`${kind} ${type}`);
            domListeners.set(`${kind}:${type}`, [...(domListeners.get(`${kind}:${type}`) ?? []), listener]);
        },
    });
    return {
        ipc,
        win: target("win"),
        doc: target("doc"),
        log,
        syncs,
        sends,
        // emain tells the page, with the number of its message.
        tell: (controlled: unknown, seq?: unknown) => {
            for (const listener of listeners.get(WebviewGateChannel) ?? []) {
                listener({}, controlled, seq);
            }
        },
        // The page's own input reaches the window's listeners, the capture ones first.
        dispatch: <T extends { type: string }>(e: T): T => {
            for (const listener of domListeners.get(`win:${e.type}`) ?? []) {
                listener(e);
            }
            return e;
        },
        parsed: () => {
            for (const listener of domListeners.get("doc:DOMContentLoaded") ?? []) {
                listener({});
            }
        },
    };
};

describe("the page's input gate (#971: taking over is explicit)", () => {
    it("holds back the user's whole click and leaves the agent's through", () => {
        const agentPoint = { x: 10, y: 20 };
        const asked: InputReport[] = [];
        const gate = new WebviewInputGate((report) => {
            asked.push(report);
            return report.type === "mousedown" && report.x === agentPoint.x && report.y === agentPoint.y;
        });
        const user = ["pointerdown", "mousedown", "pointerup", "mouseup", "click"].map((type) =>
            event(type, { button: 0, clientX: 300, clientY: 40 })
        );
        expect(user.map((e) => gate.handle(e))).toEqual([true, true, true, true, true]);
        expect(user[0].preventDefault).toHaveBeenCalled();
        expect(user[4].stopImmediatePropagation).toHaveBeenCalled();
        const agent = ["pointerdown", "mousedown", "mouseup", "click"].map((type) =>
            event(type, { button: 0, clientX: 10, clientY: 20 })
        );
        expect(agent.map((e) => gate.handle(e))).toEqual([false, false, false, false]);
        expect(asked).toEqual([
            { type: "mousedown", button: 0, x: 300, y: 40 },
            { type: "mousedown", button: 0, x: 10, y: 20 },
        ]);
    });

    it("holds back the user's key with its keypress and keyup, and only that key", () => {
        const gate = new WebviewInputGate((report) => report.type === "keydown" && report.key === "Enter");
        expect(gate.handle(event("keydown", { key: "a", code: "KeyA" }))).toBe(true);
        expect(gate.handle(event("keypress", { key: "a", code: "KeyA" }))).toBe(true);
        expect(gate.handle(event("keydown", { key: "Enter", code: "Enter" }))).toBe(false);
        expect(gate.handle(event("keyup", { key: "a", code: "KeyA" }))).toBe(true);
        expect(gate.handle(event("keyup", { key: "a", code: "KeyA" }))).toBe(false);
        expect(gate.handle(event("keyup", { key: "Enter", code: "Enter" }))).toBe(false);
    });

    it("lets everything through when the page takes all input, and ignores the page's own synthetic events", () => {
        const ask = vi.fn(() => true);
        const gate = new WebviewInputGate(ask);
        for (const type of ["pointerdown", "mousedown", "mouseup", "click", "keydown", "keypress", "keyup"]) {
            expect(gate.handle(event(type, { key: "a", code: "KeyA" }))).toBe(false);
        }
        expect(gate.handle({ ...event("pointerdown"), isTrusted: false })).toBe(false);
        expect(ask).toHaveBeenCalledTimes(2);
    });
});

describe("the page's input gate asks only while an agent controls the page (#2852)", () => {
    it("asks, as it always did, until emain has said whether an agent controls the page", () => {
        const ask = vi.fn(() => false);
        const gate = new WebviewInputGate(ask);
        expect(gate.control).toBe("unknown");
        expect(gate.handle(event("pointerdown", { button: 0, clientX: 1, clientY: 2 }))).toBe(true);
        expect(gate.handle(event("keydown", { key: "a", code: "KeyA" }))).toBe(true);
        expect(ask).toHaveBeenCalledTimes(2);
        for (const unreadable of [undefined, null, "false", 0, 1, {}]) {
            gate.setControl(false);
            expect(gate.control).toBe("free");
            gate.setControl(unreadable);
            expect(gate.control).toBe("unknown");
        }
    });

    it("makes no call for a page no agent controls, however much the user types and clicks", () => {
        const ask = vi.fn(() => false);
        const gate = new WebviewInputGate(ask);
        gate.setControl(false);
        const held = typeAndClick(gate);
        expect(held.some(Boolean)).toBe(false);
        expect(ask).not.toHaveBeenCalled();
        expect(gate.heldKeys.size).toBe(0);
        expect(gate.gestureHeld).toBe(false);
    });

    // The number the ticket measures: calls to emain for 100 typed keys and 20 clicks.
    it("goes from one call per key down and press to none, and back to one while an agent controls the page", () => {
        const callsFor = (control?: boolean) => {
            const ask = vi.fn(() => true);
            const gate = new WebviewInputGate(ask);
            if (control != null) {
                gate.setControl(control);
            }
            typeAndClick(gate);
            return ask.mock.calls.length;
        };
        expect(callsFor()).toBe(120);
        expect(callsFor(false)).toBe(0);
        expect(callsFor(true)).toBe(120);
    });

    it("sees an agent's take before the next event, and holds back the user's press and key from then on", () => {
        const ask = vi.fn((report: InputReport) => report.type === "keydown" && report.key === "Enter");
        const gate = new WebviewInputGate(ask);
        gate.setControl(false);
        expect(gate.handle(event("keydown", { key: "a", code: "KeyA" }))).toBe(false);
        expect(ask).not.toHaveBeenCalled();
        gate.setControl(true);
        const press = event("pointerdown", { button: 0, clientX: 300, clientY: 40 });
        expect(gate.handle(press)).toBe(true);
        expect(press.preventDefault).toHaveBeenCalled();
        expect(ask).toHaveBeenLastCalledWith({ type: "mousedown", button: 0, x: 300, y: 40 });
        expect(gate.handle(event("click", { button: 0, clientX: 300, clientY: 40 }))).toBe(true);
        expect(gate.handle(event("keydown", { key: "a", code: "KeyA" }))).toBe(true);
        expect(gate.handle(event("keydown", { key: "Enter", code: "Enter" }))).toBe(false);
        expect(ask).toHaveBeenCalledTimes(3);
    });

    it("sees the release before the next event, and asks no more", () => {
        const ask = vi.fn(() => false);
        const gate = new WebviewInputGate(ask);
        gate.setControl(true);
        expect(gate.handle(event("keydown", { key: "a", code: "KeyA" }))).toBe(true);
        gate.setControl(false);
        const press = event("pointerdown", { button: 0, clientX: 5, clientY: 5 });
        expect(gate.handle(press)).toBe(false);
        expect(gate.handle(event("keydown", { key: "b", code: "KeyB" }))).toBe(false);
        expect(press.preventDefault).not.toHaveBeenCalled();
        expect(ask).toHaveBeenCalledTimes(1);
    });

    it("finishes a gesture it held back when control ends, and a key it held back with its release", () => {
        const gate = new WebviewInputGate(() => false);
        gate.setControl(true);
        expect(gate.handle(event("pointerdown", { button: 0, clientX: 5, clientY: 5 }))).toBe(true);
        expect(gate.handle(event("keydown", { key: "a", code: "KeyA" }))).toBe(true);
        gate.setControl(false);
        expect(gate.handle(event("mouseup", { button: 0 }))).toBe(true);
        expect(gate.handle(event("click", { button: 0 }))).toBe(true);
        expect(gate.handle(event("keypress", { key: "a", code: "KeyA" }))).toBe(true);
        expect(gate.handle(event("keyup", { key: "a", code: "KeyA" }))).toBe(true);
        expect(gate.handle(event("pointerdown", { button: 0, clientX: 5, clientY: 5 }))).toBe(false);
        expect(gate.handle(event("click", { button: 0 }))).toBe(false);
    });

    it("lets a press the user began before the take finish as it began", () => {
        const ask = vi.fn(() => false);
        const gate = new WebviewInputGate(ask);
        gate.setControl(false);
        expect(gate.handle(event("pointerdown", { button: 0, clientX: 5, clientY: 5 }))).toBe(false);
        gate.setControl(true);
        expect(gate.handle(event("mouseup", { button: 0 }))).toBe(false);
        expect(gate.handle(event("click", { button: 0 }))).toBe(false);
        expect(ask).not.toHaveBeenCalled();
    });

    it("recognises the hello and nothing else", () => {
        expect(isGateHello(GateHello)).toBe(true);
        expect(isGateHello({ type: "mousedown", button: 0, x: 1, y: 1 })).toBe(false);
        expect(isGateHello({ type: "keydown", key: "a", code: "KeyA" })).toBe(false);
        for (const other of [null, undefined, "gate", 1, {}]) {
            expect(isGateHello(other)).toBe(false);
        }
    });
});

describe("the preload's wiring of the page's input gate (#2852)", () => {
    it("listens for emain's word before it says hello, and says hello before any input", () => {
        const fakes = makeFakes();
        installWebviewInputGate(fakes.ipc, fakes.win, fakes.doc);
        const listening = fakes.log.indexOf(`on ${WebviewGateChannel}`);
        const hello = fakes.log.indexOf(`send ${WebviewInputChannel}`);
        expect(listening).toBeGreaterThanOrEqual(0);
        expect(hello).toBeGreaterThan(listening);
        expect(fakes.sends).toEqual([{ channel: WebviewInputChannel, report: GateHello }]);
        for (const type of GateEventTypes) {
            expect(fakes.log).toContain(`win ${type}`);
        }
    });

    it("asks until emain answers, then makes no synchronous call while no agent controls the page", () => {
        const fakes = makeFakes();
        installWebviewInputGate(fakes.ipc, fakes.win, fakes.doc);
        fakes.dispatch(event("keydown", { key: "a", code: "KeyA" }));
        expect(fakes.syncs).toHaveLength(1);
        fakes.tell(false);
        fakes.syncs.length = 0;
        const events = [] as ReturnType<typeof event>[];
        for (let i = 0; i < 100; i++) {
            events.push(event("keydown", { key: "a", code: "KeyA" }), event("keyup", { key: "a", code: "KeyA" }));
            events.push(event("pointerdown", { button: 0, clientX: i, clientY: 3 }), event("click", { button: 0 }));
        }
        for (const e of events) {
            fakes.dispatch(e);
            expect(e.preventDefault).not.toHaveBeenCalled();
        }
        expect(fakes.syncs).toEqual([]);
    });

    it("asks, with the report emain matches, on each press and key down once an agent takes the page", () => {
        const fakes = makeFakes();
        installWebviewInputGate(fakes.ipc, fakes.win, fakes.doc);
        fakes.tell(false);
        fakes.tell(true);
        fakes.ipc.answer = false;
        const press = fakes.dispatch(event("pointerdown", { button: 0, clientX: 10, clientY: 20 }));
        const key = fakes.dispatch(event("keydown", { key: "a", code: "KeyA" }));
        expect(fakes.syncs).toEqual([
            { channel: WebviewInputChannel, report: { type: "mousedown", button: 0, x: 10, y: 20 } },
            { channel: WebviewInputChannel, report: { type: "keydown", key: "a", code: "KeyA" } },
        ]);
        expect(press.preventDefault).toHaveBeenCalled();
        expect(key.stopImmediatePropagation).toHaveBeenCalled();
        fakes.tell(false);
        fakes.dispatch(event("keydown", { key: "b", code: "KeyB" }));
        expect(fakes.syncs).toHaveLength(2);
    });

    it("keeps asking when the word is not a boolean, and ignores events the page made itself", () => {
        const fakes = makeFakes();
        installWebviewInputGate(fakes.ipc, fakes.win, fakes.doc);
        fakes.tell(false);
        fakes.tell("false");
        fakes.dispatch(event("keydown", { key: "a", code: "KeyA" }));
        expect(fakes.syncs).toHaveLength(1);
        fakes.tell(false);
        fakes.dispatch({ ...event("keydown", { key: "a", code: "KeyA" }), isTrusted: false });
        expect(fakes.syncs).toHaveLength(1);
    });

    it("says hello again once the document is parsed only if emain has not answered", () => {
        const silent = makeFakes();
        installWebviewInputGate(silent.ipc, silent.win, silent.doc);
        silent.parsed();
        expect(silent.sends).toHaveLength(2);
        const answered = makeFakes();
        installWebviewInputGate(answered.ipc, answered.win, answered.doc);
        answered.tell(false);
        answered.parsed();
        expect(answered.sends).toHaveLength(1);
    });

    it("answers a message that says an agent controls the page with its number, once it asks", () => {
        const fakes = makeFakes();
        const states: string[] = [];
        const installed: { gate?: WebviewInputGate } = {};
        const send = fakes.ipc.send;
        fakes.ipc.send = (channel: string, ...args: unknown[]) => {
            if ((args[0] as { type?: string })?.type === "armed") {
                states.push(installed.gate.control);
            }
            send(channel, ...args);
        };
        installed.gate = installWebviewInputGate(fakes.ipc, fakes.win, fakes.doc);
        fakes.sends.length = 0;
        fakes.tell(false, 5);
        fakes.tell(true);
        fakes.tell("true", 6);
        fakes.tell(true, 1.5);
        fakes.tell(true, "7");
        expect(fakes.sends).toEqual([]);
        fakes.tell(true, 8);
        expect(fakes.sends).toEqual([{ channel: WebviewInputChannel, report: { type: "armed", seq: 8 } }]);
        expect(states).toEqual(["agent"]);
        expect(gateArmedSeq({ type: "armed", seq: 8 })).toBe(8);
        for (const unreadable of [null, undefined, "armed", {}, { type: "armed" }, { type: "armed", seq: "8" }]) {
            expect(gateArmedSeq(unreadable)).toBeNull();
        }
        expect(gateArmedSeq({ type: "armed", seq: 1.5 })).toBeNull();
        expect(gateArmedSeq(GateHello)).toBeNull();
    });

    // A document restored from the back-forward cache runs neither its preload nor its DOMContentLoaded again.
    it("asks again and says hello again when the browser restores the document from its cache", () => {
        const fakes = makeFakes();
        installWebviewInputGate(fakes.ipc, fakes.win, fakes.doc);
        fakes.tell(false, 1);
        fakes.dispatch(event("keydown", { key: "a", code: "KeyA" }));
        expect(fakes.syncs).toHaveLength(0);
        fakes.dispatch({ type: "pageshow", isTrusted: true, persisted: true });
        expect(fakes.sends).toEqual([
            { channel: WebviewInputChannel, report: GateHello },
            { channel: WebviewInputChannel, report: GateHello },
        ]);
        fakes.dispatch(event("keydown", { key: "a", code: "KeyA" }));
        expect(fakes.syncs).toHaveLength(1);
    });

    it("keeps what it knows for a page shown for the first time, and for a pageshow the page made up", () => {
        const fakes = makeFakes();
        installWebviewInputGate(fakes.ipc, fakes.win, fakes.doc);
        fakes.tell(false, 1);
        fakes.dispatch({ type: "pageshow", isTrusted: true, persisted: false });
        fakes.dispatch({ type: "pageshow", isTrusted: false, persisted: true });
        fakes.dispatch(event("keydown", { key: "a", code: "KeyA" }));
        expect(fakes.syncs).toHaveLength(0);
        expect(fakes.sends).toHaveLength(1);
    });

    // A refused synchronous call is answered `null` by the guest guard (emain/moltenterm-privileged-ipc.ts).
    const NotAllowed: [string, unknown][] = [
        ["null (refused)", null],
        ["undefined (no answer)", undefined],
        ["a throw", new Error("ipc failed")],
        ["false (the user's input)", false],
        ["a truthy non-boolean", "true"],
        ["a number", 1],
        ["an object", {}],
    ];

    for (const [label, answer] of NotAllowed) {
        it(`holds the press and the key back when emain's answer is ${label}, while the page is controlled or unknown (#2868)`, () => {
            for (const control of [undefined, true]) {
                const fakes = makeFakes();
                const log = vi.fn();
                installWebviewInputGate(fakes.ipc, fakes.win, fakes.doc, log);
                if (control != null) {
                    fakes.tell(control, 1);
                }
                fakes.ipc.answer = answer;
                const press = fakes.dispatch(event("pointerdown", { button: 0, clientX: 10, clientY: 20 }));
                const click = fakes.dispatch(event("click", { button: 0, clientX: 10, clientY: 20 }));
                const key = fakes.dispatch(event("keydown", { key: "a", code: "KeyA" }));
                const keyup = fakes.dispatch(event("keyup", { key: "a", code: "KeyA" }));
                expect(fakes.syncs).toHaveLength(2);
                for (const e of [press, click, key, keyup]) {
                    expect(e.preventDefault).toHaveBeenCalled();
                    expect(e.stopImmediatePropagation).toHaveBeenCalled();
                }
                // `false` is emain's word for the user's input: nothing to tell. Anything else is told once, without
                // the input.
                if (answer === false) {
                    expect(log).not.toHaveBeenCalled();
                } else {
                    expect(log).toHaveBeenCalledTimes(1);
                    expect(log.mock.calls[0][0]).toContain("not a boolean");
                    expect(log.mock.calls[0][0]).not.toContain("KeyA");
                    expect(log.mock.calls[0][0]).not.toContain("ipc failed");
                }
            }
        });
    }

    it("lets the press and the key through on emain's explicit true (#2868)", () => {
        for (const control of [undefined, true]) {
            const fakes = makeFakes();
            installWebviewInputGate(fakes.ipc, fakes.win, fakes.doc);
            if (control != null) {
                fakes.tell(control, 1);
            }
            fakes.ipc.answer = true;
            const press = fakes.dispatch(event("pointerdown", { button: 0, clientX: 10, clientY: 20 }));
            const key = fakes.dispatch(event("keydown", { key: "a", code: "KeyA" }));
            expect(fakes.syncs).toHaveLength(2);
            expect(press.preventDefault).not.toHaveBeenCalled();
            expect(key.preventDefault).not.toHaveBeenCalled();
        }
    });

    it("leaves a page no agent controls alone, whatever a call would answer (#2868)", () => {
        for (const [, answer] of NotAllowed) {
            const fakes = makeFakes();
            const log = vi.fn();
            installWebviewInputGate(fakes.ipc, fakes.win, fakes.doc, log);
            fakes.tell(false, 1);
            fakes.ipc.answer = answer;
            const press = fakes.dispatch(event("pointerdown", { button: 0, clientX: 10, clientY: 20 }));
            const key = fakes.dispatch(event("keydown", { key: "a", code: "KeyA" }));
            expect(fakes.syncs).toEqual([]);
            expect(press.preventDefault).not.toHaveBeenCalled();
            expect(key.preventDefault).not.toHaveBeenCalled();
            expect(log).not.toHaveBeenCalled();
        }
    });

    it("is what the page preload installs, so no event of the page asks emain by another way", () => {
        const preload = readFileSync("emain/preload-webview.ts", "utf8");
        expect(preload).toContain("installWebviewInputGate(ipcRenderer, window, document);");
        expect(preload).not.toContain("sendSync");
        expect(preload).not.toContain("new WebviewInputGate(");
    });
});
