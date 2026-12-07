// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The page side of "taking over is explicit" (#971, FR-BRW-008): in a page an agent drives, the user's click or key
// never reaches the page. emain holds back what its native observers see (before-mouse-event, before-input-event);
// this gate, run by the panel page's preload (emain/preload-webview.ts) before any listener of the page, covers the
// input those observers do not see. For each press or key down it asks emain, synchronously, whether the input is the
// agent's own (claimed by sequence, emain/moltenterm-browseragent-policy.ts); a user's press is held back with the rest of
// its gesture (mousedown, mouseup, click…), a user's key with its keypress and keyup. Wheel and moves stay free.
//
// The question is asked only while an agent controls the page (#2852): a synchronous call blocks the page until emain
// answers, and emain answers `true` to every page no agent drives. emain tells the gate when that changes, and answers
// the gate's hello with the state it holds. Until it has told the gate, the gate does not know: it asks, as it always did.
// When the gate learns that an agent controls the page it says so back (the acknowledgement), and emain sends the
// agent's first input only after that: an input the agent dispatched to a gate that does not ask yet would leave an
// entry no question ever claims, which a later input of the user's could then match.

// The press and key reports emain matches against what the agent dispatched: a button and a point, or a key, never the
// text of a field.
export type InputReport =
    | { type: "mousedown"; button: number; x: number; y: number }
    | { type: "keydown"; key: string; code: string };

// Answers whether the input may reach the page: true for the agent's own input and for a page under no agent's control.
export type InputAsk = (report: InputReport) => boolean;

// preload to emain: the press and key reports (synchronous), the hello and the acknowledgement (asynchronous).
export const WebviewInputChannel = "moltenterm-webview-input";
// emain to preload: whether an agent controls the page, as a boolean, and the number of the message. Only emain sends
// it, to the page's main frame.
export const WebviewGateChannel = "moltenterm-webview-gate";

export const GateHello = { type: "gate" } as const;

export function isGateHello(report: unknown): boolean {
    return (report as { type?: unknown } | null)?.type === GateHello.type;
}

// The number of the message of emain's that told the gate an agent controls the page, when the report is that
// acknowledgement, and null for anything else.
export function gateArmedSeq(report: unknown): number {
    const armed = report as { type?: unknown; seq?: unknown } | null;
    return armed?.type === "armed" && Number.isSafeInteger(armed.seq) ? (armed.seq as number) : null;
}

// "unknown": emain has not said yet, which asks like "agent". "free": no agent controls the page, so nothing is asked.
export type GateControl = "unknown" | "free" | "agent";

type GateEvent = {
    type: string;
    isTrusted: boolean;
    button?: number;
    clientX?: number;
    clientY?: number;
    key?: string;
    code?: string;
    preventDefault: () => void;
    stopImmediatePropagation: () => void;
};

// The events of a press the user made, held back once the press is.
const GestureEvents = new Set(["mousedown", "mouseup", "pointerup", "click", "dblclick", "auxclick", "contextmenu"]);

export const GateEventTypes = ["pointerdown", "keydown", "keypress", "keyup", ...GestureEvents];

export class WebviewInputGate {
    ask: InputAsk;
    control: GateControl = "unknown";
    // The current press is the user's and is held back, until the next press.
    gestureHeld = false;
    // Keys whose key down was held back, by code: their keypress and keyup are held back too.
    heldKeys = new Set<string>();

    constructor(ask: InputAsk) {
        this.ask = ask;
    }

    // Anything but a boolean is not emain's word: the gate goes back to asking.
    setControl(controlled: unknown): void {
        this.control = controlled === true ? "agent" : controlled === false ? "free" : "unknown";
    }

    allowed(report: InputReport): boolean {
        return this.control === "free" || this.ask(report);
    }

    // handle returns whether it held the event back.
    handle(event: GateEvent): boolean {
        if (!event.isTrusted) {
            return false;
        }
        if (event.type === "pointerdown") {
            this.gestureHeld = !this.allowed({
                type: "mousedown",
                button: event.button ?? 0,
                x: event.clientX ?? -1,
                y: event.clientY ?? -1,
            });
            return this.holdIf(event, this.gestureHeld);
        }
        if (GestureEvents.has(event.type)) {
            return this.holdIf(event, this.gestureHeld);
        }
        const code = String(event.code ?? "") || String(event.key ?? "");
        if (event.type === "keydown") {
            const held = !this.allowed({
                type: "keydown",
                key: String(event.key ?? ""),
                code: String(event.code ?? ""),
            });
            if (held) {
                this.heldKeys.add(code);
            } else {
                this.heldKeys.delete(code);
            }
            return this.holdIf(event, held);
        }
        if (event.type === "keypress") {
            return this.holdIf(event, this.heldKeys.has(code));
        }
        if (event.type === "keyup") {
            const held = this.heldKeys.delete(code);
            return this.holdIf(event, held);
        }
        return false;
    }

    holdIf(event: GateEvent, hold: boolean): boolean {
        if (!hold) {
            return false;
        }
        event.preventDefault();
        event.stopImmediatePropagation();
        return true;
    }
}

// What the preload hands the gate: the parts of ipcRenderer and of the window it uses.
export type GateIpc = {
    send: (channel: string, ...args: unknown[]) => void;
    sendSync: (channel: string, ...args: unknown[]) => unknown;
    on: (channel: string, listener: (event: unknown, ...args: unknown[]) => void) => unknown;
};
export type GateTarget = {
    addEventListener: (type: string, listener: (event: any) => void, capture?: boolean) => void;
};

// Fails closed (#2868): only emain's explicit `true` lets the input through. A refused call (the guest guard answers
// `null` to a frame or host it does not authorise), no answer and a call that throws all hold the input back; the
// question is only asked while an agent controls the page or the gate has not been told, so a free page is unaffected.
// An answer that is not a boolean is told to `unreadable` with what it was, never with the input: a guard that refuses
// the page (its host no longer passes the app's check) would otherwise hold every key and press without a trace.
export function askEmain(
    ipc: Pick<GateIpc, "sendSync">,
    report: InputReport,
    unreadable: (what: string) => void = () => {}
): boolean {
    let answer: unknown;
    try {
        answer = ipc.sendSync(WebviewInputChannel, report);
    } catch {
        unreadable("the call threw");
        return false;
    }
    if (typeof answer !== "boolean") {
        unreadable(answer === null ? "null" : typeof answer);
    }
    return answer === true;
}

// Once per document, so a held page does not flood its console.
export function unreadableAnswerLog(log: (message: string) => void): (what: string) => void {
    let told = false;
    return (what) => {
        if (told) {
            return;
        }
        told = true;
        log(`moltenterm input gate: emain's answer was not a boolean (${what}); the page's input is held back`);
    };
}

// The listener of the state is set before the hello is sent, so the answer cannot arrive unheard. The hello is sent
// again once the document is parsed if nothing came back: emain drops a hello that reaches it while the page's frame is
// not yet the one it knows, and the gate keeps asking until it has been told. A document the browser restores from its
// back-forward cache runs neither its preload nor its DOMContentLoaded again and may have missed what emain said while
// it was stored, so a restored one forgets what it knew and says hello again; the page cannot make that happen, only
// the browser's own `pageshow` counts.
export function installWebviewInputGate(
    ipc: GateIpc,
    win: GateTarget,
    doc: GateTarget,
    log: (message: string) => void = (message) => console.warn(message)
): WebviewInputGate {
    const unreadable = unreadableAnswerLog(log);
    const gate = new WebviewInputGate((report) => askEmain(ipc, report, unreadable));
    ipc.on(WebviewGateChannel, (_event, controlled, seq) => {
        gate.setControl(controlled);
        if (gate.control === "agent" && Number.isSafeInteger(seq)) {
            ipc.send(WebviewInputChannel, { type: "armed", seq });
        }
    });
    for (const type of GateEventTypes) {
        win.addEventListener(type, (event) => gate.handle(event), true);
    }
    ipc.send(WebviewInputChannel, GateHello);
    doc.addEventListener("DOMContentLoaded", () => {
        if (gate.control === "unknown") {
            ipc.send(WebviewInputChannel, GateHello);
        }
    });
    win.addEventListener("pageshow", (event: { isTrusted: boolean; persisted?: boolean }) => {
        if (!event.isTrusted || event.persisted !== true) {
            return;
        }
        gate.setControl(null);
        ipc.send(WebviewInputChannel, GateHello);
    });
    return gate;
}
