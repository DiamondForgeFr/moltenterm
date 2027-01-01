// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The message field of a terminal's conversation as the window holds it (FR-CONV-003, #3070): what leaves the field and
// where it goes, what "sent" means, what a refusal gives back, and the three things that never happen: a message sent twice, a
// message sent later on its own, and the agent stopped by a stray key. The model runs on plain atoms and a fake wavesrv whose
// answers the test releases itself, and on a clock the test moves, so nothing here depends on how fast the machine is.

import { globalStore } from "@/app/store/jotaiStore";
import { atom, PrimitiveAtom } from "jotai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { keep, keptOf } from "../conversation-kept";
import { ConversationState, ConvItem, emptyConversation } from "../conversation-model";
import { sentPicture, watchSentPictures } from "../sent-pictures";
import { AttachDeps } from "./composer-attach";
import { ImageSlot, markOf, marksOf } from "./composer-marks";
import { ComposerDeps, ComposerFacts, ComposerModel, MissesToTurnOff, NoGate, UnseenAfterMs } from "./composer-model";
import {
    ConversationSendRequest,
    ConversationSendResult,
    MaxImages,
    MaxMessageChars,
    StopResult,
} from "./composer-types";

const Idle: ComposerFacts = { agent: "claude", name: "Jules", working: false, waiting: false, run: "claude|1|1" };
let sequence = 0;

type Call = { req: ConversationSendRequest; answer: (r: ConversationSendResult | Error) => void };
type Stop = { agent: string; answer: (r: StopResult | Error) => void };
type Timer = { ms: number; run: () => void; cancelled: boolean };

function makeFixture(initial: Partial<ComposerFacts> = {}, attach?: AttachDeps) {
    sequence += 1;
    const blockId = `composer-block-${sequence}`;
    const facts = atom({ ...Idle, ...initial }) as PrimitiveAtom<ComposerFacts>;
    const calls: Call[] = [];
    const stops: Stop[] = [];
    const timers: Timer[] = [];
    let clock = 100000;
    let visits = 0;
    let contexts = 0;
    const deps: ComposerDeps = {
        facts,
        send: (req) =>
            new Promise((resolve, reject) => {
                calls.push({ req, answer: (r) => (r instanceof Error ? reject(r) : resolve(r)) });
            }),
        interrupt: (agent) =>
            new Promise((resolve, reject) => {
                stops.push({ agent, answer: (r) => (r instanceof Error ? reject(r) : resolve(r)) });
            }),
        now: () => clock,
        after: (ms, run) => {
            const timer: Timer = { ms, run, cancelled: false };
            timers.push(timer);
            return () => {
                timer.cancelled = true;
            };
        },
        gotoTerminal: () => {
            visits++;
        },
        showContext: () => {
            contexts++;
        },
        ...NoGate,
        attach,
    };
    const model = new ComposerModel(blockId, deps);
    return {
        model,
        blockId,
        calls,
        stops,
        timers,
        visits: () => visits,
        contexts: () => contexts,
        setFacts: (patch: Partial<ComposerFacts>) => globalStore.set(facts, { ...globalStore.get(facts), ...patch }),
        advance: (ms: number) => {
            clock += ms;
        },
        now: () => clock,
        // The time passes: every timer that was not cancelled runs once.
        expireAll: () => {
            for (const timer of timers.splice(0)) {
                if (!timer.cancelled) {
                    timer.run();
                }
            }
        },
        draft: () => globalStore.get(model.draftAtom),
        pending: () => globalStore.get(model.pendingAtom),
        notice: () => globalStore.get(model.noticeAtom),
        shownNotice: () => globalStore.get(model.shownNoticeAtom),
        slot: () => globalStore.get(model.slotAtom),
        control: () => globalStore.get(model.controlAtom),
    };
}

// The fake wavesrv answers once the test lets the promise chain run.
async function flush() {
    for (let i = 0; i < 12; i++) {
        await Promise.resolve();
    }
}

const sentAt = (at: number): ConversationSendResult => ({
    result: "sent",
    message: "Sent to Claude Code.",
    submitted: true,
    sentat: at,
});

const refusal = (reason: string, extra: Partial<ConversationSendResult> = {}): ConversationSendResult => ({
    result: "refused",
    reason,
    message: `Refused: ${reason}.`,
    ...extra,
});

it("says again that the agent's prompt is back once a message was refused for a menu, and for nothing else", async () => {
    const f = makeFixture();
    const again = vi.spyOn(f.model.live.proof, "again");
    for (const reason of ["unknownprompt", "menuopen"]) {
        expect(again).not.toHaveBeenCalled();
        f.model.edit("hello");
        f.model.sendFromField();
        f.calls.at(-1).answer(refusal(reason));
        await flush();
    }
    expect(again).toHaveBeenCalledTimes(1);
    expect(f.draft()).toBe("hello");
});

// A call that fails is logged by the model, which these tests provoke on purpose.
beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
    vi.restoreAllMocks();
});

function conversation(...items: ConvItem[]): ConversationState {
    return { ...emptyConversation("ready"), turns: [{ key: "t1", rev: 1, items }] };
}

let itemSequence = 0;
function echo(kind: ConvItem["kind"], text: string, at: number): ConvItem {
    itemSequence += 1;
    return { key: `e${itemSequence}`, rev: itemSequence, kind, text, at };
}

describe("the text being written", () => {
    it("is kept in the window's memory, so that a new field of the same terminal finds it", () => {
        const f = makeFixture();
        f.model.edit("Add a test for the cart");
        expect(keptOf(f.blockId).draft).toBe("Add a test for the cart");
        const again = new ComposerModel(f.blockId, f.model.deps);
        expect(globalStore.get(again.draftAtom)).toBe("Add a test for the cart");
    });

    it("loses nothing while the agent asks for something in its terminal", () => {
        const f = makeFixture();
        f.model.edit("Add a test for the cart");
        f.setFacts({ waiting: true });
        expect(f.slot()).toBe("waiting");
        expect(f.draft()).toBe("Add a test for the cart");
        f.setFacts({ waiting: false });
        expect(f.slot()).toBe("");
        expect(f.draft()).toBe("Add a test for the cart");
    });
});

describe("sending a message", () => {
    it("takes the text out of the field and shows it as on its way, as wavesrv types it", async () => {
        const f = makeFixture();
        f.model.edit("  Add a test\nfor the cart  ");
        f.model.sendFromField();
        expect(f.calls).toHaveLength(1);
        expect(f.calls[0].req).toEqual({
            blockid: f.blockId,
            agent: "claude",
            text: "Add a test\nfor the cart",
            clearconfirmed: undefined,
        });
        expect(f.draft()).toBe("");
        expect(f.pending()).toHaveLength(1);
        expect(f.pending()[0]).toMatchObject({ phase: "sending", text: "Add a test\nfor the cart" });
        expect(f.control()).toEqual({ send: { disabled: true }, stop: null });
        f.calls[0].answer(sentAt(100500));
        await flush();
        expect(f.pending()[0]).toMatchObject({ phase: "waiting", sentAt: 100500 });
        expect(f.control()).toEqual({ send: null, stop: null });
    });

    it("sends nothing for an empty text, a text of spaces, no agent or a field that gave way", () => {
        const f = makeFixture();
        f.model.sendFromField();
        f.model.edit("   \n  ");
        f.model.sendFromField();
        expect(f.calls).toHaveLength(0);
        f.model.edit("hello");
        f.setFacts({ waiting: true });
        f.model.sendFromField();
        expect(f.calls).toHaveLength(0);
        f.setFacts({ waiting: false, agent: "", run: "" });
        f.model.sendFromField();
        expect(f.calls).toHaveLength(0);
    });

    it("never starts a second message while one is being typed", async () => {
        const f = makeFixture();
        f.model.edit("one");
        f.model.sendFromField();
        f.model.edit("two");
        f.model.sendFromField();
        f.model.sendFromField();
        expect(f.calls).toHaveLength(1);
        expect(f.draft()).toBe("two");
        f.calls[0].answer(sentAt(100500));
        await flush();
        f.model.sendFromField();
        expect(f.calls).toHaveLength(2);
    });

    it("refuses a text over the limit at once, without a call, and keeps it", () => {
        const f = makeFixture();
        f.model.edit("x".repeat(MaxMessageChars + 1));
        f.model.sendFromField();
        expect(f.calls).toHaveLength(0);
        expect(f.draft()).toHaveLength(MaxMessageChars + 1);
        expect(f.notice()).toMatchObject({
            reason: "toolong",
            messagetext: { code: "termupdate.conversation.toolong", vars: { max: String(MaxMessageChars) } },
        });
        f.model.edit("x".repeat(MaxMessageChars));
        f.model.sendFromField();
        expect(f.calls).toHaveLength(1);
    });

    it("counts a character as one, whatever it weighs", () => {
        const f = makeFixture();
        f.model.edit("😀".repeat(MaxMessageChars));
        f.model.sendFromField();
        expect(f.calls).toHaveLength(1);
    });
});

describe("a message is sent once the session shows it", () => {
    async function sentMessage(text = "Add a test for the cart", at = 100500) {
        const f = makeFixture();
        f.model.edit(text);
        f.model.sendFromField();
        f.calls[0].answer(sentAt(at));
        await flush();
        return f;
    }

    it("shows no echo as not sent yet, and a message of the developer after the key as sent", async () => {
        const f = await sentMessage();
        f.model.observe(conversation(echo("user", "Earlier message", 90000)));
        expect(f.pending()).toHaveLength(1);
        const seen = conversation(echo("user", "Add a test for the cart", 100520));
        f.model.observe(seen);
        expect(f.pending()).toHaveLength(0);
        expect(f.timers.every((t) => t.cancelled)).toBe(true);
    });

    it("takes the message the agent holds for its next turn as the sign that it was taken", async () => {
        const f = await sentMessage("also the invoice");
        f.model.observe(conversation(echo("queued", "also the invoice", 100510)));
        expect(f.pending()).toHaveLength(0);
    });

    it("finds the echo that arrived before wavesrv answered", async () => {
        const f = makeFixture();
        f.model.edit("go on");
        f.model.observe(conversation(echo("user", "go on", 100600)));
        f.model.sendFromField();
        f.model.observe(conversation(echo("user", "go on", 100600)));
        expect(f.pending()).toHaveLength(1);
        f.calls[0].answer(sentAt(100500));
        await flush();
        expect(f.pending()).toHaveLength(0);
    });

    it("says it was not seen once the time passed, keeps the text out of the field, and never sends it again", async () => {
        const f = await sentMessage();
        expect(f.timers.filter((t) => !t.cancelled).map((t) => t.ms)).toEqual([UnseenAfterMs]);
        f.expireAll();
        expect(f.pending()[0].phase).toBe("unseen");
        expect(f.draft()).toBe("");
        f.model.observe(conversation(echo("user", "Another message", 101000)));
        f.model.observe(conversation(echo("user", "Another message", 101000)));
        expect(f.calls).toHaveLength(1);
    });

    it("still shows as sent when its record arrives after it was given up on", async () => {
        const f = await sentMessage();
        f.expireAll();
        f.model.observe(conversation(echo("user", "Add a test for the cart", 100600)));
        expect(f.pending()).toHaveLength(0);
    });

    it("lets the writer close a message that was not seen", async () => {
        const f = await sentMessage();
        f.expireAll();
        f.model.dismissPending(f.pending()[0].id);
        expect(f.pending()).toHaveLength(0);
    });

    it("gives each of two identical messages its own record, and never one record to two", async () => {
        const f = makeFixture();
        f.model.edit("ok");
        f.model.sendFromField();
        f.calls[0].answer(sentAt(100500));
        await flush();
        f.model.edit("ok");
        f.model.sendFromField();
        f.calls[1].answer(sentAt(103000));
        await flush();
        const first = echo("user", "ok", 100520);
        f.model.observe(conversation(first));
        expect(f.pending()).toHaveLength(1);
        f.model.observe(conversation(first));
        expect(f.pending()).toHaveLength(1);
        f.model.observe(conversation(first, echo("queued", "ok", 103010)));
        expect(f.pending()).toHaveLength(0);
    });

    it("leaves a message it cannot date to the time: no echo, no guess", async () => {
        const f = await sentMessage();
        const undated: ConvItem = { key: "u1", rev: 1, kind: "user", text: "Add a test for the cart" };
        f.model.observe(conversation(undated));
        expect(f.pending()).toHaveLength(1);
    });

    it("uses the window's clock when wavesrv did not date the key", async () => {
        const f = makeFixture();
        f.model.edit("hello");
        f.model.sendFromField();
        f.calls[0].answer({ result: "sent", message: "Sent.", submitted: true });
        await flush();
        expect(f.pending()[0].sentAt).toBe(f.now());
    });
});

describe("a refusal gives the text back, with the reason", () => {
    it("before any key: the text returns to the field, with the reason in words", async () => {
        const f = makeFixture();
        f.model.edit("Add a test for the cart");
        f.model.sendFromField();
        f.calls[0].answer(
            refusal("humandraft", {
                offer: "goto",
                messagetext: { code: "termupdate.conversation.humandraft", vars: { agent: "Claude Code" } },
            })
        );
        await flush();
        expect(f.pending()).toHaveLength(0);
        expect(f.draft()).toBe("Add a test for the cart");
        expect(f.notice()).toMatchObject({
            reason: "humandraft",
            offer: "goto",
            typed: false,
            messagetext: { code: "termupdate.conversation.humandraft" },
        });
        expect(f.timers).toHaveLength(0);
    });

    it("after the text, before Enter: the text returns, and the notice says it also waits in the prompt", async () => {
        const f = makeFixture();
        f.model.edit("Add a test for the cart");
        f.model.sendFromField();
        f.calls[0].answer(refusal("requestpending", { typed: true, offer: "goto" }));
        await flush();
        expect(f.draft()).toBe("Add a test for the cart");
        expect(f.notice()).toMatchObject({ reason: "requestpending", typed: true, pasted: false, offer: "goto" });
        expect(f.pending()).toHaveLength(0);
    });

    it("carries what wavesrv says is left in the prompt, the images' paste apart from the text", async () => {
        for (const left of [
            { typed: false, pasted: true },
            { typed: true, pasted: true },
        ]) {
            const f = makeFixture();
            f.model.edit("Add a test for the cart");
            f.model.sendFromField();
            f.calls[0].answer(refusal("requestpending", { ...left, offer: "goto" }));
            await flush();
            expect(f.notice()).toMatchObject(left);
        }
    });

    it("sets neither when the refusal's own words say what is in the prompt", async () => {
        const f = makeFixture();
        f.model.edit("Add a test for the cart");
        f.model.sendFromField();
        f.calls[0].answer(
            refusal("imagemissing", {
                offer: "goto",
                messagetext: { code: "termupdate.conversation.image.missingleft", vars: { agent: "Claude Code" } },
            })
        );
        await flush();
        expect(f.draft()).toBe("Add a test for the cart");
        expect(f.notice()).toMatchObject({ reason: "imagemissing", typed: false, pasted: false, offer: "goto" });
    });

    it("puts the refused text before what the writer began meanwhile", async () => {
        const f = makeFixture();
        f.model.edit("first");
        f.model.sendFromField();
        f.model.edit("second");
        f.calls[0].answer(refusal("unsettled"));
        await flush();
        expect(f.draft()).toBe("first\nsecond");
    });

    it("forgets the notice as soon as the writer edits the text", async () => {
        const f = makeFixture();
        f.model.edit("hello");
        f.model.sendFromField();
        f.calls[0].answer(refusal("working", { offer: "interrupt" }));
        await flush();
        expect(f.notice()).not.toBeNull();
        f.model.edit("hello again");
        expect(f.notice()).toBeNull();
    });

    it("lets the writer close the notice", async () => {
        const f = makeFixture();
        f.model.edit("hello");
        f.model.sendFromField();
        f.calls[0].answer(refusal("working"));
        await flush();
        f.model.dismissNotice();
        expect(f.notice()).toBeNull();
        expect(f.draft()).toBe("hello");
    });

    it("sends again only for the writer's explicit gesture, with the same text and the confirmation", async () => {
        const f = makeFixture();
        f.model.edit("Add a test for the cart");
        f.model.sendFromField();
        f.calls[0].answer(refusal("unknownprompt", { offer: "clear" }));
        await flush();
        expect(f.notice()).toMatchObject({ offer: "clear" });
        expect(f.calls).toHaveLength(1);
        f.model.sendFromFieldAfterClearing();
        expect(f.calls).toHaveLength(2);
        expect(f.calls[1].req).toMatchObject({ text: "Add a test for the cart", clearconfirmed: true });
        f.calls[1].answer(sentAt(100700));
        await flush();
        expect(f.pending()[0]).toMatchObject({ phase: "waiting", sentAt: 100700 });
    });

    it("never asks to clear the prompt by itself", async () => {
        const f = makeFixture();
        f.model.edit("hello");
        f.model.sendFromField();
        f.calls[0].answer(refusal("unknownprompt", { offer: "clear" }));
        await flush();
        f.model.sendFromField();
        expect(f.calls[1].req.clearconfirmed).toBeUndefined();
    });

    // The review of #3088 (S2): the offer was made for one agent's prompt, at one moment.
    it("sends the start of the run the message was written for, so that another run is never typed into", () => {
        const f = makeFixture({ started: 1700000000000 });
        f.model.edit("hello");
        f.model.sendFromField();
        expect(f.calls[0].req.runstarted).toBe(1700000000000);
        const g = makeFixture();
        g.model.edit("hello");
        g.model.sendFromField();
        expect(g.calls[0].req.runstarted).toBeUndefined();
    });

    it("drops the offer to clear when the agent of the terminal is another one, and sends nothing for it", async () => {
        const f = makeFixture();
        f.model.edit("hello");
        f.model.sendFromField();
        f.calls[0].answer(refusal("unknownprompt", { offer: "clear" }));
        await flush();
        expect(f.shownNotice()).toMatchObject({ offer: "clear" });
        f.setFacts({ run: "claude|2|1", started: 2 });
        expect(f.shownNotice()).toBeNull();
        f.model.sendFromFieldAfterClearing();
        expect(f.calls).toHaveLength(1);
        expect(f.draft()).toBe("hello");
        expect(f.shownNotice()).toMatchObject({
            reason: "cleargone",
            localKey: "conversation.composer.clearGone",
            offer: "",
        });
    });

    it("sends nothing to clear when no offer to clear is shown", () => {
        const f = makeFixture();
        f.model.edit("hello");
        f.model.sendFromFieldAfterClearing();
        expect(f.calls).toHaveLength(0);
        expect(f.draft()).toBe("hello");
    });

    it("binds a refusal to the run its message was written for, even when the run changed while wavesrv answered", async () => {
        const f = makeFixture();
        f.model.edit("hello");
        f.model.sendFromField();
        f.setFacts({ run: "claude|2|1" });
        f.calls[0].answer(refusal("unknownprompt", { offer: "clear" }));
        await flush();
        expect(f.notice()).toMatchObject({ offer: "clear", run: "claude|1|1" });
        expect(f.shownNotice()).toBeNull();
        f.model.sendFromFieldAfterClearing();
        expect(f.calls).toHaveLength(1);
    });

    it("keeps the notice of a refusal while the agent is the same", async () => {
        const f = makeFixture();
        f.model.edit("hello");
        f.model.sendFromField();
        f.calls[0].answer(refusal("working", { offer: "interrupt" }));
        await flush();
        f.setFacts({ working: true });
        expect(f.shownNotice()).toMatchObject({ reason: "working" });
    });
});

describe("a call that failed leaves the message to be looked for, never sent again", () => {
    it("keeps it on its way, out of the field, and makes no second call", async () => {
        const f = makeFixture();
        f.model.edit("Add a test for the cart");
        f.model.sendFromField();
        f.calls[0].answer(new Error("timeout"));
        await flush();
        expect(f.pending()).toHaveLength(1);
        expect(f.pending()[0].phase).toBe("waiting");
        expect(f.draft()).toBe("");
        expect(f.notice()).toBeNull();
        f.expireAll();
        expect(f.pending()[0].phase).toBe("unseen");
        expect(f.calls).toHaveLength(1);
    });

    it("shows it as sent if its record turns up", async () => {
        const f = makeFixture();
        f.model.edit("hello there");
        f.model.sendFromField();
        f.calls[0].answer(new Error("timeout"));
        await flush();
        f.model.observe(conversation(echo("user", "hello there", f.now() + 50)));
        expect(f.pending()).toHaveLength(0);
    });
});

describe("slash commands and menus", () => {
    it("shows a command that opens a menu of the agent as shown in the terminal, and the field comes back on demand", async () => {
        const f = makeFixture();
        f.model.edit("/model");
        f.model.sendFromField();
        f.calls[0].answer({ ...sentAt(100500), kind: "menu" });
        await flush();
        expect(f.pending()).toHaveLength(0);
        expect(f.slot()).toBe("menu");
        expect(f.timers).toHaveLength(0);
        f.model.edit("later");
        f.model.sendFromField();
        expect(f.calls).toHaveLength(1);
        f.model.leaveMenu();
        expect(f.slot()).toBe("");
        expect(f.draft()).toBe("later");
    });

    // The agent draws the menu before wavesrv answers (#3221).
    it("tells the live screen of a command as soon as it leaves, until it is refused or its prompt is back", async () => {
        const f = makeFixture();
        const expected = () => globalStore.get(f.model.live.host.menu);
        f.model.edit("a message");
        f.model.sendFromField();
        expect(expected()).toBe(false);
        f.calls[0].answer(sentAt(100500));
        await flush();
        f.model.edit("/some-command");
        f.model.sendFromField();
        expect(expected()).toBe(true);
        f.model.live.host.forgetMenu();
        expect(expected()).toBe(true);
        f.calls[1].answer({ ...sentAt(100500), kind: "slash" });
        await flush();
        expect(expected()).toBe(true);
        f.model.live.host.forgetMenu();
        expect(expected()).toBe(false);
        f.model.edit("/model");
        f.model.sendFromField();
        f.calls[2].answer(refusal("menu"));
        await flush();
        expect(expected()).toBe(false);
    });

    it("sends nothing, and keeps the text, while the agent's screen is about to take the field's place", () => {
        const f = makeFixture();
        const holds = vi.spyOn(f.model.live, "holdsField").mockReturnValue(true);
        f.model.edit("hello");
        f.model.sendFromField();
        expect(f.calls).toHaveLength(0);
        expect(f.draft()).toBe("hello");
        holds.mockReturnValue(false);
        f.model.sendFromField();
        expect(f.calls).toHaveLength(1);
    });

    it("forgets a menu with the run that opened it", async () => {
        const f = makeFixture();
        f.model.edit("/model");
        f.model.sendFromField();
        f.calls[0].answer({ ...sentAt(100500), kind: "menu" });
        await flush();
        f.setFacts({ run: "claude|2|1" });
        expect(f.slot()).toBe("");
    });

    it("waits for the record of a slash command as for a message, without counting its absence against writing", async () => {
        const f = makeFixture();
        for (let i = 0; i < MissesToTurnOff + 1; i++) {
            f.model.edit(`/review ${i}`);
            f.model.sendFromField();
            f.calls[i].answer({ ...sentAt(100500 + i), kind: "slash" });
            await flush();
            f.expireAll();
        }
        expect(f.pending().every((p) => p.phase === "unseen")).toBe(true);
        expect(f.slot()).toBe("");
    });
});

describe("writing is turned off for a run whose messages never show", () => {
    async function unseenMessages(f: ReturnType<typeof makeFixture>, count: number) {
        for (let i = 0; i < count; i++) {
            f.model.edit(`message ${i}`);
            f.model.sendFromField();
            f.calls[f.calls.length - 1].answer(sentAt(100500 + i * 10));
            await flush();
            f.expireAll();
        }
    }

    it("turns the field into a line that says so after a few messages that never showed", async () => {
        const f = makeFixture();
        await unseenMessages(f, MissesToTurnOff - 1);
        expect(f.slot()).toBe("");
        await unseenMessages(f, 1);
        expect(f.slot()).toBe("off");
        f.model.edit("one more");
        f.model.sendFromField();
        expect(f.calls).toHaveLength(MissesToTurnOff);
        expect(f.draft()).toBe("one more");
    });

    it("is for that run only", async () => {
        const f = makeFixture();
        await unseenMessages(f, MissesToTurnOff);
        expect(f.slot()).toBe("off");
        f.setFacts({ run: "claude|2|1" });
        expect(f.slot()).toBe("");
    });

    it("ends as soon as one of the messages shows after all", async () => {
        const f = makeFixture();
        await unseenMessages(f, MissesToTurnOff);
        expect(f.slot()).toBe("off");
        f.model.observe(conversation(echo("user", "message 1", 100600)));
        expect(f.slot()).toBe("");
    });

    it("counts only the messages that never showed", async () => {
        const f = makeFixture();
        await unseenMessages(f, MissesToTurnOff - 1);
        f.model.edit("shows");
        f.model.sendFromField();
        f.calls[f.calls.length - 1].answer(sentAt(105000));
        await flush();
        f.model.observe(conversation(echo("user", "shows", 105010)));
        await unseenMessages(f, 1);
        expect(f.slot()).toBe("");
    });
});

// FR-CONV-004: Codex's session is read, but nothing is typed into its terminal from the view until each check of the write path has
// a source of truth for it. The field says so up front: it never sends, never stops, and never lets a text wait for a key.
describe("the field of an agent whose terminal takes nothing from here", () => {
    const Readonly: Partial<ComposerFacts> = { agent: "codex", name: "Codex", run: "codex|1|1", readonly: true };

    it("gives the place to a line that says where to write, whether the agent works or rests", () => {
        const f = makeFixture(Readonly);
        expect(f.slot()).toBe("readonly");
        f.setFacts({ working: true });
        expect(f.slot()).toBe("readonly");
    });

    it("says that the agent asks in its terminal while it does, then goes back to the line", () => {
        const f = makeFixture(Readonly);
        f.setFacts({ working: false, waiting: true });
        expect(f.slot()).toBe("waiting");
        f.setFacts({ waiting: false });
        expect(f.slot()).toBe("readonly");
    });

    it("has no control: nothing to send and nothing to stop", () => {
        const f = makeFixture({ ...Readonly, working: true });
        expect(f.control()).toEqual({ send: null, stop: null });
        f.model.edit("hello");
        expect(f.control()).toEqual({ send: null, stop: null });
    });

    it("sends nothing and stops nothing, by any gesture", () => {
        const f = makeFixture({ ...Readonly, working: true });
        f.model.edit("hello");
        f.model.sendFromField();
        f.model.sendFromFieldAfterClearing();
        f.model.stopFromField();
        expect(f.calls).toHaveLength(0);
        expect(f.stops).toHaveLength(0);
        expect(f.pending()).toEqual([]);
    });

    it("keeps the way to the terminal", () => {
        const f = makeFixture(Readonly);
        f.model.goToTerminal();
        expect(f.visits()).toBe(1);
        expect(f.calls).toHaveLength(0);
    });

    it("does not hide the field of an agent the view writes to", () => {
        const f = makeFixture({ readonly: false });
        expect(f.slot()).toBe("");
        expect(makeFixture().slot()).toBe("");
    });
});

describe("the controls: what sends and what stops", () => {
    it("keeps the stop as long as the agent works, beside the send while there is a text", () => {
        const f = makeFixture();
        expect(f.control()).toEqual({ send: null, stop: null });
        f.model.edit("hello");
        expect(f.control()).toEqual({ send: { disabled: false }, stop: null });
        f.model.edit("");
        f.setFacts({ working: true });
        expect(f.control()).toEqual({ send: null, stop: { disabled: false } });
        f.model.edit("one more detail");
        expect(f.control()).toEqual({ send: { disabled: false }, stop: { disabled: false } });
        f.model.edit("   ");
        expect(f.control()).toEqual({ send: null, stop: { disabled: false } });
    });

    it("stops the agent while a text is written, and keeps the text", () => {
        const f = makeFixture({ working: true });
        f.model.edit("one more detail");
        f.model.stopFromField();
        expect(f.stops).toHaveLength(1);
        expect(f.calls).toHaveLength(0);
        expect(f.draft()).toBe("one more detail");
    });

    it("never turns a double click on send into a stop: both hold while the message is typed", async () => {
        const f = makeFixture({ working: true });
        f.model.edit("hello");
        f.model.sendFromField();
        // The text has left the field and the send stays where it was: the stop does not take its place under the pointer.
        expect(f.control()).toEqual({ send: { disabled: true }, stop: { disabled: true } });
        f.model.stopFromField();
        expect(f.stops).toHaveLength(0);
        f.calls[0].answer(sentAt(100500));
        await flush();
        expect(f.control()).toEqual({ send: null, stop: { disabled: false } });
    });
});

describe("stopping the agent", () => {
    it("interrupts the agent it shows, once, and says nothing when it worked", async () => {
        const f = makeFixture({ working: true });
        f.model.stopFromField();
        f.model.stopFromField();
        expect(f.stops).toHaveLength(1);
        expect(f.stops[0].agent).toBe("claude");
        expect(f.control()).toEqual({ send: null, stop: { disabled: true } });
        f.stops[0].answer({ result: "sent", message: "Sent the interrupt key." });
        await flush();
        expect(f.notice()).toBeNull();
        expect(f.control()).toEqual({ send: null, stop: { disabled: false } });
    });

    it("sends nothing to an agent that does not work, or none", () => {
        const f = makeFixture();
        f.model.stopFromField();
        f.setFacts({ working: true, agent: "", run: "" });
        f.model.stopFromField();
        expect(f.stops).toHaveLength(0);
    });

    it("says why when wavesrv refuses, with the way to the terminal", async () => {
        const f = makeFixture({ working: true });
        f.model.stopFromField();
        f.stops[0].answer({
            result: "refused",
            reason: "waiting",
            offer: "goto",
            message: "Claude Code is waiting.",
            messagetext: { code: "termupdate.line.waiting", vars: { agent: "Claude Code" } },
        });
        await flush();
        expect(f.notice()).toMatchObject({ reason: "waiting", offer: "goto", typed: false });
    });

    it("says when wavesrv cannot be reached", async () => {
        const f = makeFixture({ working: true });
        f.model.stopFromField();
        f.stops[0].answer(new Error("closed"));
        await flush();
        expect(f.notice()).toMatchObject({ reason: "unreachable", localKey: "conversation.composer.unreachable" });
    });

    it("is never what Enter does: a send with nothing to send stops nothing", () => {
        const f = makeFixture({ working: true });
        f.model.sendFromField();
        f.model.sendFromFieldAfterClearing();
        expect(f.stops).toHaveLength(0);
        expect(f.calls).toHaveLength(0);
    });
});

describe("the way to the terminal", () => {
    it("goes through the window's look", () => {
        const f = makeFixture();
        f.model.goToTerminal();
        expect(f.visits()).toBe(1);
    });

    it("types nothing, so the model's control (AC-10) leaves a draft where it is and sends no key", () => {
        const f = makeFixture();
        f.model.edit("a draft");
        f.model.goToTerminal();
        expect(f.visits()).toBe(1);
        expect(f.calls).toHaveLength(0);
        expect(f.stops).toHaveLength(0);
        expect(keptOf(f.blockId)?.draft).toBe("a draft");
    });
});

describe("a field that goes with its terminal", () => {
    it("cancels what it waits for and writes nothing more", async () => {
        const f = makeFixture();
        f.model.edit("hello");
        f.model.sendFromField();
        f.calls[0].answer(sentAt(100500));
        await flush();
        f.model.dispose();
        expect(f.timers.every((t) => t.cancelled)).toBe(true);
        f.model.edit("after");
        expect(keptOf(f.blockId)?.draft).not.toBe("after");
    });
});

// A fake wavesrv for the images: it keeps a copy per image and says which ones were dropped.
function imageDeps() {
    let count = 0;
    const dropped: string[] = [];
    const attach: AttachDeps = {
        stage: async () => {
            count += 1;
            return { result: "staged", id: `img${count}`, mime: "image/png", bytes: 8, width: 2, height: 2 };
        },
        drop: async (ids) => {
            dropped.push(...ids);
        },
        listFiles: async () => ({ result: "ok", files: [] }),
        listCommands: async () => ({ result: "ok", commands: [] }),
        capturePage: async () => ({ reason: "nopage" }),
    };
    return { attach, dropped };
}

const pngBlob = () => new Blob([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])], { type: "image/png" });

async function withImages(count = 1, initial: Partial<ComposerFacts> = {}) {
    const images = imageDeps();
    const f = makeFixture(initial, images.attach);
    f.model.attach.addImagesFromGesture(Array.from({ length: count }, pngBlob));
    const kept = async (n: number) =>
        vi.waitFor(() => {
            expect(globalStore.get(f.model.attach.imagesAtom)).toHaveLength(n);
            expect(f.model.attach.keeping()).toBe(false);
        });
    await kept(count);
    return {
        ...f,
        kept,
        dropped: images.dropped,
        images: () => globalStore.get(f.model.attach.imagesAtom),
        marks: () => marksOf(f.draft()),
    };
}

describe("a message with images (AC-7, #3159)", () => {
    it("can be sent with images alone: wavesrv gets the ids, a slot for each, and no path", async () => {
        const f = await withImages(2);
        expect(f.control()).toEqual({ send: { disabled: false }, stop: null });
        f.model.sendFromField();
        expect(f.calls).toHaveLength(1);
        expect(f.calls[0].req).toMatchObject({
            blockid: f.blockId,
            agent: "claude",
            text: `${ImageSlot} ${ImageSlot}`,
            images: ["img1", "img2"],
        });
        expect(f.draft()).toBe("");
        expect(f.images()).toEqual([]);
        expect(f.pending()[0].images?.map((i) => i.id)).toEqual(["img1", "img2"]);
        expect(f.dropped).toEqual([]);
    });

    it("says where each image goes in the text, and names them in the order of the text", async () => {
        const f = await withImages(2);
        const [first, second] = f.marks();
        f.model.edit(`the cart ${second} is not the invoice ${first}, see?`);
        f.model.sendFromField();
        expect(f.calls[0].req).toMatchObject({
            text: `the cart ${ImageSlot} is not the invoice ${ImageSlot}, see?`,
            images: ["img2", "img1"],
        });
    });

    it("never takes a slot pasted from a document for an image", async () => {
        const f = await withImages();
        f.model.edit(`pasted${ImageSlot} text ${f.marks()[0]}`);
        f.model.sendFromField();
        expect(f.calls[0].req).toMatchObject({ text: `pasted text ${ImageSlot}`, images: ["img1"] });
    });

    it("sends no ids when it holds no image", () => {
        const f = makeFixture();
        f.model.edit("hello");
        f.model.sendFromField();
        expect(f.calls[0].req.images).toBeUndefined();
    });

    it("leaves an image out of the message once its mark is deleted, and takes its copy away with the message", async () => {
        const f = await withImages(2);
        const [first, second] = f.marks();
        f.model.edit(`only this ${second}`);
        f.model.sendFromField();
        expect(f.calls[0].req).toMatchObject({ text: `only this ${ImageSlot}`, images: ["img2"] });
        expect(f.dropped).toEqual(["img1"]);
        f.calls[0].answer(refusal("working"));
        await flush();
        f.model.edit(`${f.draft()} ${first}`);
        expect(f.draft()).toBe(`only this ${second} `);
    });

    it("waits for an image that is still being kept: nothing is sent without it", async () => {
        let release: (r: { result: "staged"; id: string; mime: string }) => void;
        const images = imageDeps();
        const slow: AttachDeps = {
            ...images.attach,
            stage: () => new Promise((resolve) => (release = resolve)),
        };
        const f = makeFixture({}, slow);
        f.model.edit("look at this ");
        f.model.attach.addImagesFromGesture([pngBlob()]);
        expect(f.control()).toEqual({ send: { disabled: true }, stop: null });
        f.model.sendFromField();
        expect(f.calls).toHaveLength(0);
        expect(f.shownNotice()).toMatchObject({
            reason: "imagekeeping",
            localKey: "conversation.composer.imageKeeping",
            offer: "",
        });
        await vi.waitFor(() => expect(release).toBeDefined());
        release({ result: "staged", id: "late1", mime: "image/png" });
        await vi.waitFor(() => expect(f.model.attach.keeping()).toBe(false));
        f.model.sendFromField();
        expect(f.calls[0].req).toMatchObject({ text: `look at this ${ImageSlot}`, images: ["late1"] });
    });

    it("gives the text back with its marks where they were when wavesrv refuses it, and drops no copy", async () => {
        const f = await withImages(2);
        const [first, second] = f.marks();
        const text = `compare ${first} with ${second} please`;
        f.model.edit(text);
        f.model.sendFromField();
        expect(f.pending()[0].text).toBe(text);
        f.calls[0].answer(refusal("working"));
        await flush();
        expect(f.draft()).toBe(text);
        expect(f.images().map((i) => i.id)).toEqual(["img1", "img2"]);
        expect(f.pending()).toHaveLength(0);
        expect(f.dropped).toEqual([]);
        // As it is, it can be sent again.
        f.model.sendFromField();
        expect(f.calls[1].req).toEqual(f.calls[0].req);
    });

    it("sends the same images, at the same places, once the writer chose to clear the prompt (#3194)", async () => {
        const f = await withImages(2);
        const [first, second] = f.marks();
        f.model.edit(`compare ${first} with ${second}`);
        f.model.sendFromField();
        f.calls[0].answer(refusal("unknownprompt", { offer: "clear" }));
        await flush();
        f.model.sendFromFieldAfterClearing();
        expect(f.calls[1].req).toEqual({ ...f.calls[0].req, clearconfirmed: true });
        expect(f.calls[1].req.images).toEqual(["img1", "img2"]);
        expect(f.dropped).toEqual([]);
    });

    it("puts the text given back, with its images, before what was written meanwhile", async () => {
        const f = await withImages();
        f.model.sendFromField();
        f.model.attach.addImagesFromGesture([pngBlob()]);
        await f.kept(1);
        const later = f.marks()[0];
        f.calls[0].answer(refusal("working"));
        await flush();
        expect(f.images().map((i) => i.id)).toEqual(["img1", "img2"]);
        expect(f.draft().endsWith(`\n${later} `)).toBe(true);
    });

    it("loses no image when a full message comes back over another one, says so, and sends once enough are out", async () => {
        const f = await withImages(MaxImages);
        f.model.sendFromField();
        f.model.attach.addImagesFromGesture([pngBlob()]);
        await f.kept(1);
        const [later] = f.marks();
        f.calls[0].answer(refusal("working"));
        await flush();
        expect(f.images()).toHaveLength(MaxImages + 1);
        expect(f.images()[0].id).toBe("img1");
        expect(f.marks().at(-1)).toBe(later);
        // Said with the refusal, which is what the writer reads first.
        expect(f.notice()).toMatchObject({ reason: "working", images: MaxImages + 1 });

        const whole = f.draft();
        f.model.sendFromField();
        expect(f.calls).toHaveLength(1);
        expect(f.draft()).toBe(whole);
        expect(f.notice()).toMatchObject({
            reason: "imagetoomany",
            localKey: "conversation.composer.imageNotSent",
            images: MaxImages + 1,
        });

        f.model.edit(whole.replace(f.marks()[0], ""));
        expect(f.notice()).toBeNull();
        f.model.sendFromField();
        expect(f.calls[1].req.images).toHaveLength(MaxImages);
        expect(f.dropped).toEqual(["img1"]);
    });

    it("knows a message in the session by what was sent, without the slot the writer pasted", async () => {
        const f = makeFixture();
        f.model.edit(`from a page${ImageSlot} see it`);
        f.model.sendFromField();
        expect(f.calls[0].req.text).toBe("from a page see it");
        f.calls[0].answer(sentAt(100500));
        await flush();
        f.model.observe(conversation(echo("user", "from a page see it", 100520)));
        expect(f.pending()).toHaveLength(0);
    });

    it("has nothing to send in a pasted slot alone", () => {
        const f = makeFixture();
        f.model.edit(` ${ImageSlot} `);
        expect(f.control()).toEqual({ send: null, stop: null });
        f.model.sendFromField();
        expect(f.calls).toHaveLength(0);
        expect(f.pending()).toHaveLength(0);
    });

    it("keeps the images when a text comes from outside, and takes no mark that means nothing", async () => {
        const f = await withImages();
        const [mark] = f.marks();
        keep(f.blockId, { draft: `a starting point${markOf(200)}` });
        expect(f.draft()).toBe(`a starting point ${mark}`);
        expect(f.images().map((i) => i.id)).toEqual(["img1"]);
        f.model.edit(`${f.draft()} and ${markOf(201)}`, 5);
        expect(f.draft()).toBe(`a starting point ${mark} and `);
    });

    it("drops the copies once the session shows the message, with the placeholders the agent wrote in it", async () => {
        const f = await withImages(2);
        const [first, second] = f.marks();
        f.model.edit(`describe ${first} and ${second}, please`);
        f.model.sendFromField();
        f.calls[0].answer(sentAt(100500));
        await flush();
        f.model.observe(conversation(echo("user", "describe [Image #1] and [Image #2], please", 100520)));
        expect(f.pending()).toHaveLength(0);
        expect(f.dropped.sort()).toEqual(["img1", "img2"]);
    });

    describe("hands its pictures to its record (#3209)", () => {
        // Two images whose bytes differ, in the order they were pasted.
        const sendTwo = async (swap = false) => {
            const f = await withImages(0);
            f.model.attach.addImagesFromGesture(["one", "two"].map((t) => new Blob([t], { type: "image/png" })));
            await f.kept(2);
            const [first, second] = f.marks();
            f.model.edit(swap ? `see ${second} and ${first}` : `see ${first} and ${second}`);
            f.model.sendFromField();
            const shown = (n: number, at: number) => {
                const data = sentPicture(f.blockId, n, at)?.data;
                return data ? Buffer.from(data, "base64").toString() : "";
            };
            return { ...f, shown };
        };
        const record = (at: number, numbers = [1, 2]): ConvItem => ({
            ...echo("user", `see [Image #${numbers[0]}] and [Image #${numbers[1]}]`, at),
            images: numbers.map((n) => ({ n })),
        });

        it("by the numbers wavesrv counted, before the view draws it, and tells who shows one once", async () => {
            const f = await sendTwo();
            f.calls[0].answer({ ...sentAt(100500), imagenumbers: [7, 8] });
            await flush();
            const told = vi.fn();
            const stop = watchSentPictures(told);
            const state = conversation(record(100520, [7, 8]));
            expect(f.model.handOver(state)).toBe(true);
            expect(told).not.toHaveBeenCalled();
            expect(f.pending()).toHaveLength(1);
            expect([f.shown(7, 100520), f.shown(8, 100520)]).toEqual(["one", "two"]);
            expect([f.shown(7, 100521), f.shown(1, 100520)]).toEqual(["", ""]);
            expect(f.model.handOver(state)).toBe(false);
            f.model.observe(state);
            expect(f.pending()).toHaveLength(0);
            expect(f.shown(7, 100520)).toBe("one");
            f.model.observe(conversation(record(100520, [7, 8]), { ...record(100900), at: 100900 }));
            stop();
        });

        it("in the order the images have in the text", async () => {
            const f = await sendTwo(true);
            f.calls[0].answer({ ...sentAt(100500), imagenumbers: [7, 8] });
            await flush();
            f.model.handOver(conversation(record(100520, [7, 8])));
            expect([f.shown(7, 100520), f.shown(8, 100520)]).toEqual(["two", "one"]);
        });

        it("when the record is there before wavesrv's answer, but never to one dated before the message left", async () => {
            const f = await sendTwo();
            expect(f.model.handOver(conversation(record(f.now() - 10)))).toBe(false);
            expect(f.model.handOver(conversation(record(f.now() + 300)))).toBe(true);
            expect(f.shown(2, f.now() + 300)).toBe("two");
        });

        it("to none whose images are not those that were counted", async () => {
            const f = await sendTwo();
            f.calls[0].answer({ ...sentAt(100500), imagenumbers: [7, 8] });
            await flush();
            expect(f.model.handOver(conversation(record(100520, [1, 2])))).toBe(false);
            expect(f.shown(1, 100520)).toBe("");
        });
    });

    it.each([
        ["the numbers counted", "user", [{ n: 2 }, { n: 1 }], ""],
        ["one image less", "user", [{ n: 1 }], "imageUnsure"],
        ["another number", "user", [{ n: 1 }, { n: 3 }], "imageUnsure"],
        ["no word of its images", "user", undefined, "imageUnsure"],
        ["one more, from the terminal", "user", [{ n: 1 }, { n: 2 }, { n: 3 }], "imageMore"],
        ["a message held for the next turn", "queued", undefined, ""],
    ] as const)(
        "says what the record tells of the images, by the numbers counted: %s (#3194)",
        async (_, kind, held, said) => {
            const f = await withImages(2);
            const [first, second] = f.marks();
            f.model.edit(`compare ${first} with ${second}`);
            f.model.sendFromField();
            f.calls[0].answer({ ...sentAt(100500), imagenumbers: [1, 2] });
            await flush();
            const record = { ...echo(kind, "compare [Image #1] with [Image #2]", 100520), images: held?.slice() };
            f.model.observe(conversation(record));
            expect(f.pending()).toHaveLength(0);
            expect(f.shownNotice()?.localKey ?? "").toBe(said && `conversation.composer.${said}`);
        }
    );

    it("finds a message of images alone by its placeholders, and not a message of the same words with no image", async () => {
        const f = await withImages();
        f.model.sendFromField();
        f.calls[0].answer(sentAt(100500));
        await flush();
        f.model.observe(conversation(echo("user", "", 100520)));
        expect(f.pending()).toHaveLength(1);
        f.model.observe(conversation(echo("user", "[Image #3]", 100530)));
        expect(f.pending()).toHaveLength(0);
        expect(f.dropped).toEqual(["img1"]);
    });

    it("does not take a message with no image for the one that holds them", async () => {
        const f = await withImages();
        f.model.edit(`describe this ${f.marks()[0]}`);
        f.model.sendFromField();
        f.calls[0].answer(sentAt(100500));
        await flush();
        f.model.observe(conversation(echo("user", "describe this", 100520)));
        expect(f.pending()).toHaveLength(1);
        expect(f.dropped).toEqual([]);
    });

    it("drops the copies of a message the writer closes after it was not seen", async () => {
        const f = await withImages();
        f.model.sendFromField();
        f.calls[0].answer(sentAt(100500));
        await flush();
        f.advance(UnseenAfterMs + 1);
        f.expireAll();
        expect(f.pending()[0].phase).toBe("unseen");
        f.model.dismissPending(f.pending()[0].id);
        expect(f.pending()).toHaveLength(0);
        expect(f.dropped).toEqual(["img1"]);
    });

    it("keeps the images through a question or a permission request of the agent", async () => {
        const f = await withImages(2);
        f.setFacts({ waiting: true });
        expect(f.slot()).toBe("waiting");
        expect(f.images()).toHaveLength(2);
        f.setFacts({ waiting: false });
        expect(f.slot()).toBe("");
        expect(f.images().map((i) => i.id)).toEqual(["img1", "img2"]);
        expect(f.dropped).toEqual([]);
    });

    it("drops every copy it holds, in the draft and on their way, when the terminal goes", async () => {
        const f = await withImages(2);
        f.model.sendFromField();
        f.model.attach.addImagesFromGesture([pngBlob()]);
        await f.kept(1);
        f.model.dispose();
        expect(f.dropped.sort()).toEqual(["img1", "img2", "img3"]);
    });
});

describe("the context of the agent", () => {
    it("is shown where the window shows it, and types nothing", () => {
        const f = makeFixture();
        f.model.showContext();
        expect(f.contexts()).toBe(1);
        expect(f.calls).toHaveLength(0);
    });
});
