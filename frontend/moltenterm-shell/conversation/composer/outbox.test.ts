// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The messages that wait for the agent, as the fields of the windows on one terminal show them (#3212): a message is always in
// one place, the field, the messages that wait or the session, whatever call is lost. The fields are the real ones, on a wavesrv
// of the test that does what the real one does (pkg/molten/termupdate/outbox.go, whose own tests hold what it types and when).

import { globalStore } from "@/app/store/jotaiStore";
import { atom, PrimitiveAtom } from "jotai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ConvItem, emptyConversation } from "../conversation-model";
import { AttachDeps, NoAttach } from "./composer-attach";
import { ImageSlot, marksOf, textToSend } from "./composer-marks";
import { ComposerDeps, ComposerFacts, ComposerModel, LateMs, NoGate } from "./composer-model";
import { OutboxAsk, OutboxItem, OutboxRead, OutMessage, outWords, withoutWaiting } from "./outbox";
import { sameText, SharedEdit, SharedText, SharedView, TellAfterMs } from "./shared-draft";

const Facts: ComposerFacts = { agent: "claude", name: "Jules", working: false, waiting: false, run: "claude|1|1" };

async function flush() {
    for (let i = 0; i < 60; i++) {
        await Promise.resolve();
    }
}

type Fate = "" | "nocall" | "noanswer";

class Desk {
    draft: SharedText = { text: "" };
    outbox: OutboxItem[] = [];
    read: OutboxRead[] = [];
    rev = 100;
    fates: Fate[] = [];
    refuses = "";
    unkept = false;
    asks: OutboxAsk[] = [];
    gate: Promise<void> = Promise.resolve();
    private seen = new Set<string>();
    private clients = new Map<string, { seq: number; now: SharedText }>();
    private listeners = new Set<(rev: number) => void>();

    follow = (heard: (rev: number) => void) => {
        this.listeners.add(heard);
        return () => void this.listeners.delete(heard);
    };

    tell() {
        this.rev++;
        this.listeners.forEach((heard) => heard(this.rev));
    }

    private edit(e: SharedEdit) {
        const client = this.clients.get(e.client) ?? { seq: 0, now: { text: "" } };
        if (e.seq <= client.seq) {
            return;
        }
        const was = client.seq > e.heard ? client.now : e.was;
        this.clients.set(e.client, { seq: e.seq, now: e.now });
        if (sameText(was, e.now)) {
            return;
        }
        const added = was.text !== "" && e.now.text.startsWith(was.text);
        if (sameText(was, this.draft)) {
            this.draft = e.now;
        } else if (added) {
            this.draft = { ...this.draft, text: this.draft.text + e.now.text.slice(was.text.length).trimStart() };
        } else {
            this.draft = before(e.now, this.draft);
        }
        this.tell();
    }

    ask = async (edit: SharedEdit, _shows: unknown, _retry?: string, out?: OutboxAsk): Promise<SharedView> => {
        const fate = this.fates.shift() ?? "";
        await this.gate;
        if (fate === "nocall") {
            throw new Error("the call was lost");
        }
        if (edit != null) {
            this.edit(edit);
        }
        const refused = out == null ? undefined : this.asked(edit, out);
        const view = {
            ...this.draft,
            rev: this.rev,
            outbox: this.outbox,
            read: this.read,
            refused,
            unkept: this.unkept,
        };
        await Promise.resolve();
        if (fate === "noanswer") {
            throw new Error("the answer was lost");
        }
        return view;
    };

    private asked(edit: SharedEdit, out: OutboxAsk): SharedView["refused"] {
        this.asks.push(out);
        if (out.send != null && !this.seen.has(out.send.id)) {
            if (this.refuses !== "") {
                return { reason: this.refuses, message: "Refused." };
            }
            this.seen.add(out.send.id);
            this.outbox = [...this.outbox, { id: out.send.id, ...edit.now, at: 1, phase: "waiting" }];
            this.draft = { text: "" };
            this.tell();
        }
        if (out.cancel != null) {
            this.cancel(out.cancel);
        }
        if (out.resend != null) {
            this.change(out.resend, { phase: "waiting", reason: undefined });
        }
    }

    cancel(id: string) {
        const item = this.outbox.find((one) => one.id === id);
        if (item == null) {
            this.read = this.read.map((one) => (one.id === id ? { ...one, late: true } : one));
        } else {
            this.outbox = this.outbox.filter((one) => one !== item);
            this.draft = before(item, this.draft);
        }
        this.tell();
    }

    change(id: string, patch: Partial<OutboxItem>) {
        this.outbox = this.outbox.map((one) => (one.id === id ? { ...one, ...patch } : one));
        this.tell();
    }

    // The agent read the first message that waits.
    takes(at: number, patch: Partial<OutboxRead> = {}) {
        const [first, ...rest] = this.outbox;
        this.outbox = rest;
        this.read = [...this.read, { id: first.id, sentat: at, ...patch }];
        this.tell();
    }
}

function before(first: SharedText, then: SharedText): SharedText {
    if (then.text === "") {
        return { text: first.text, images: first.images };
    }
    return { text: `${first.text}\n${then.text}`, images: [...(first.images ?? []), ...(then.images ?? [])] };
}

let blocks = 0;

function openWindow(desk: Desk, attach: Partial<AttachDeps> = {}) {
    blocks++;
    const facts = atom(Facts) as PrimitiveAtom<ComposerFacts>;
    const timers = new Set<{ ms: number; run: () => void }>();
    const deps: ComposerDeps = {
        facts,
        interrupt: async () => ({ result: "sent" }),
        now: () => 1000,
        after: (ms, run) => {
            const timer = { ms, run };
            timers.add(timer);
            return () => void timers.delete(timer);
        },
        gotoTerminal: () => {},
        ...NoGate,
        attach: { ...NoAttach, ...attach },
        draft: { ask: desk.ask, follow: desk.follow },
    };
    const model = new ComposerModel(`outbox-${blocks}`, deps);
    const out = () => globalStore.get(model.outAtom);
    return {
        model,
        out,
        waits: () => out().map((one) => one.item.text.trim()),
        field: () => textToSend(model.text(), (mark) => model.attach.wordsOfAgent(mark)),
        pending: () => globalStore.get(model.pendingAtom),
        notice: () => globalStore.get(model.shownNoticeAtom),
        late: () => globalStore.get(model.lateAtom),
        facts: (patch: Partial<ComposerFacts>) => globalStore.set(facts, { ...globalStore.get(facts), ...patch }),
        write: (text: string) => {
            model.edit(text);
            model.sendFromField();
        },
        // The timers of at most ms, run until none is left.
        pass: async (ms = TellAfterMs * 15) => {
            await flush();
            for (let round = 0; round < 10; round++) {
                for (const timer of [...timers].filter((one) => one.ms <= ms)) {
                    timers.delete(timer);
                    timer.run();
                    await flush();
                }
            }
        },
    };
}

function session(...items: Partial<ConvItem>[]) {
    const all = items.map((item, i) => ({ key: `e${i}`, rev: i, kind: "user", text: "", at: 0, ...item }) as ConvItem);
    return { ...emptyConversation("ready"), turns: [{ key: "t", rev: 1, items: all }] };
}

beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubGlobal("URL", { createObjectURL: () => "blob:picture", revokeObjectURL: () => {} });
});

afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

describe("a message that is sent", () => {
    it("leaves the field at once, whatever the agent does, and waits in its order", async () => {
        const desk = new Desk();
        const w = openWindow(desk);
        await flush();
        w.facts({ working: true });
        w.write("first");
        expect([w.field(), w.waits()]).toEqual(["", ["first"]]);
        await flush();
        w.write("second");
        await w.pass();
        expect(w.waits()).toEqual(["first", "second"]);
        expect(desk.outbox.map((one) => one.text)).toEqual(["first", "second"]);
        expect(w.notice()).toBeNull();
    });

    it("says that a cancel is not kept on a full disk, after a refusal that said it too", async () => {
        const desk = new Desk();
        const w = openWindow(desk);
        w.write("first");
        await w.pass();
        desk.unkept = true;
        desk.refuses = "notkept";
        w.write("second");
        await w.pass();
        expect(w.notice()).toMatchObject({ reason: "notkept" });
        w.model.edit("");
        w.model.cancelFromOutbox(desk.outbox[0].id);
        await w.pass();
        expect(w.field()).toBe("first");
        expect(w.notice()).toMatchObject({ reason: "unkept" });
    });

    it("has the list of background agents read on the screen while it waits for it", async () => {
        const desk = new Desk();
        const w = openWindow(desk);
        const read = () => globalStore.get(w.model.live.host.outbox);
        await flush();
        expect(read()).toBe("");
        w.write("first");
        await w.pass();
        expect(read()).toBe("waits");
        desk.change(desk.outbox[0].id, { reason: "agentlist" });
        await w.pass();
        expect(read()).toBe("held");
        desk.takes(5);
        await w.pass();
        expect(read()).toBe("");
    });

    it("has no limit of its own", async () => {
        const desk = new Desk();
        const w = openWindow(desk);
        await flush();
        w.write("a".repeat(20000));
        await flush();
        expect(desk.outbox[0].text).toHaveLength(20000);
    });

    it("waits for the one before to be taken in, then goes by itself", async () => {
        const desk = new Desk();
        const w = openWindow(desk);
        await flush();
        let open: () => void;
        desk.gate = new Promise((resolve) => (open = resolve));
        w.write("first");
        w.write("second");
        expect(w.field()).toBe("second");
        open();
        await w.pass();
        expect(desk.outbox.map((one) => one.text)).toEqual(["first", "second"]);
        expect(w.field()).toBe("");
    });

    it("is not sent by an Enter of before when the text changed since", async () => {
        const desk = new Desk();
        const w = openWindow(desk);
        await flush();
        let open: () => void;
        desk.gate = new Promise((resolve) => (open = resolve));
        w.write("first");
        w.write("second");
        w.model.edit("second, not done");
        open();
        await w.pass();
        expect(desk.outbox.map((one) => one.text)).toEqual(["first"]);
        expect(w.field()).toBe("second, not done");
    });

    it("comes back with the reason when it cannot be sent as it is", async () => {
        const desk = new Desk();
        const w = openWindow(desk);
        await flush();
        desk.refuses = "outboxfull";
        w.write("one too many");
        await w.pass();
        expect([w.waits(), w.field(), w.notice()?.reason]).toEqual([[], "one too many", "outboxfull"]);
    });

    it.each(["nocall", "noanswer"] as Fate[])("is in one place when its call is lost: %s", async (fate) => {
        const desk = new Desk();
        const w = openWindow(desk);
        await flush();
        desk.fates = [fate];
        w.write("once");
        await w.pass();
        const places = [...w.waits(), w.field()].filter((text) => text !== "");
        expect(places).toEqual(["once"]);
        expect(desk.outbox).toHaveLength(fate === "nocall" ? 0 : 1);
    });

    it("is the same in two windows, and is sent once", async () => {
        const desk = new Desk();
        const [one, two] = [openWindow(desk), openWindow(desk)];
        await flush();
        one.write("from one");
        await one.pass();
        await two.pass();
        expect([one.waits(), two.waits()]).toEqual([["from one"], ["from one"]]);
        two.model.cancelFromOutbox(two.out()[0].item.id);
        await two.pass();
        await one.pass();
        expect([one.waits(), two.waits()]).toEqual([[], []]);
        expect([one.field(), two.field()]).toEqual(["from one", "from one"]);
    });
});

describe("a message that is cancelled", () => {
    const readImage = vi.fn(async () => ({ mime: "image/png", data: "AAAA" }));
    const picture: Partial<AttachDeps> = {
        stage: async () => ({ result: "staged", id: "aa", mime: "image/png", bytes: 8, width: 2, height: 2 }),
        readImage,
    };

    async function withImage(desk: Desk) {
        const w = openWindow(desk, picture);
        await flush();
        w.model.attach.addImagesFromGesture([new Blob([new Uint8Array([137, 80, 78, 71])], { type: "image/png" })]);
        await vi.waitFor(() => expect(w.model.attach.keeping() || w.model.attach.images().length === 0).toBe(false));
        w.model.edit(`look ${marksOf(w.model.text())[0]}`);
        w.model.sendFromField();
        await w.pass();
        return w;
    }

    it("comes back before what the field holds, with its image", async () => {
        const desk = new Desk();
        readImage.mockClear();
        const w = await withImage(desk);
        expect(desk.outbox[0]).toMatchObject({ text: `look ${ImageSlot}`, images: [{ id: "aa" }] });
        w.model.edit("written since");
        await w.pass();
        w.model.cancelFromOutbox(w.out()[0].item.id);
        expect(w.out()[0].item.cancelling).toBe(true);
        await w.pass();
        expect(w.out()).toEqual([]);
        expect(w.field()).toBe(`look ${ImageSlot}\nwritten since`);
        expect(w.model.attach.images().map((image) => image.id)).toEqual(["aa"]);
        // The picture this window has, not one that is read again.
        expect(w.model.attach.images()[0].url).toBe("blob:picture");
        expect(readImage).not.toHaveBeenCalled();
    });

    it("shows its image in a window that did not write it", async () => {
        const desk = new Desk();
        await withImage(desk);
        const other = openWindow(desk, picture);
        await other.pass();
        expect(other.out()[0].images).toMatchObject([{ id: "aa", url: "blob:picture" }]);
        expect(other.model.attach.images()).toEqual([]);
    });

    it.each(["nocall", "noanswer"] as Fate[])("is asked again when the call is lost: %s", async (fate) => {
        const desk = new Desk();
        const w = openWindow(desk);
        await flush();
        w.write("take me back");
        await w.pass();
        desk.fates = [fate];
        w.model.cancelFromOutbox(w.out()[0].item.id);
        await w.pass();
        expect([w.waits(), w.field()]).toEqual([[], "take me back"]);
    });

    it("says for a moment that it is too late once the agent read it", async () => {
        const desk = new Desk();
        const w = openWindow(desk);
        await flush();
        w.write("too late");
        await w.pass();
        const { id } = w.out()[0].item;
        let open: () => void;
        desk.gate = new Promise((resolve) => (open = resolve));
        w.model.cancelFromOutbox(id);
        desk.takes(2000);
        open();
        await w.pass();
        expect([w.field(), w.waits(), w.late()]).toEqual(["", [], true]);
        await w.pass(LateMs);
        expect(w.late()).toBe(false);
    });

    it("is never sent twice by a lost answer to a question", async () => {
        const desk = new Desk();
        const w = openWindow(desk);
        await flush();
        w.write("one");
        await w.pass();
        const { id } = w.out()[0].item;
        desk.change(id, { phase: "asking", reason: "otherrun", way: "asks", act: "send" });
        await w.pass();
        desk.fates = ["nocall"];
        w.model.sendFromOutbox(id);
        await w.pass();
        expect(desk.asks.filter((ask) => ask.resend != null)).toEqual([]);
        expect(w.out()[0].item.phase).toBe("asking");
    });
});

describe("a message the agent read", () => {
    it("is in the session, and stands as sent until it is there", async () => {
        const desk = new Desk();
        const w = openWindow(desk);
        await flush();
        w.write("read me");
        await w.pass();
        desk.takes(2000);
        await w.pass();
        expect([w.waits(), w.pending().map((p) => p.text)]).toEqual([[], ["read me"]]);
        w.model.observe(session({ text: "read me", at: 2000 + 3600_000 }));
        expect(w.pending()).toEqual([]);
        expect(w.notice()).toBeNull();
    });

    it("is never shown twice when the session showed it first", async () => {
        const desk = new Desk();
        const w = openWindow(desk);
        await flush();
        w.write("read me");
        await w.pass();
        desk.change(desk.outbox[0].id, { phase: "entered", enteredat: 2000 });
        await w.pass();
        const shows = session({ text: "read me", at: 2100 });
        expect(w.model.outboxIn(shows, w.out())).toEqual([]);
        w.model.observe(shows);
        desk.takes(2000);
        await w.pass();
        expect([w.waits(), w.pending()]).toEqual([[], []]);
    });
});

describe("the conversation above the messages that wait", () => {
    const out = (patch: Partial<OutboxItem>): OutMessage[] => [
        {
            item: { id: "a", text: "hello", at: 1, phase: "entered", enteredat: 1000, ...patch },
            text: "hello",
            images: [],
            run: "",
        },
    ];

    it("leaves out the one the agent holds, which waits under it, and nothing else", () => {
        const state = session({ kind: "text", text: "working" }, { kind: "queued", text: "hello", at: 1100 });
        expect(withoutWaiting(state, out({})).turns[0].items.map((item) => item.kind)).toEqual(["text"]);
        expect(withoutWaiting(state, [])).toBe(state);
        expect(withoutWaiting(state, out({ phase: "waiting", enteredat: 0 }))).toBe(state);
        const read = session({ text: "hello", at: 1100 });
        expect(withoutWaiting(read, out({}))).toBe(read);
    });
});

describe("the words under a message", () => {
    const t = (key: string) => key.replace("conversation.outbox.", "");
    const words = (patch: Partial<OutboxItem>, first = true) =>
        outWords(t, { id: "a", text: "x", at: 1, phase: "waiting", ...patch }, first, "Jules");

    it.each([
        ["its turn is next", {}, true, { tag: "waiting", why: "", act: "", cancels: true }],
        ["others are before it", { reason: "humandraft" }, false, { tag: "then", why: "", act: "", cancels: true }],
        ["a reason", { reason: "working" }, true, { tag: "reason.working", why: "", act: "", cancels: true }],
        [
            "a reason that lasts",
            { reason: "busy", stuck: true },
            true,
            { tag: "notYet", why: "reason.busy", act: "", cancels: true },
        ],
        [
            "a question",
            { phase: "asking", reason: "otherrun", act: "send" },
            false,
            { tag: "notSent", why: "reason.otherrun", act: "send", cancels: true },
        ],
        ["cancelled", { cancelling: true }, true, { tag: "", why: "", act: "", cancels: false }],
    ] as [string, Partial<OutboxItem>, boolean, object][])("say %s", (_name, patch, first, want) => {
        expect(words(patch, first)).toEqual(want);
    });
});
