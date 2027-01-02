// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// One draft per terminal, as the message fields of several windows show it (#3197): what the developer wrote is either sent once
// or still in the draft, whatever is lost on the way. The fields are the real ones, on a wavesrv of the test that does what the
// real one does with a change (pkg/molten/termupdate/draftdesk.go, whose own tests hold the merge), and on a clock the test moves.

import { globalStore } from "@/app/store/jotaiStore";
import { atom, PrimitiveAtom } from "jotai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { keep } from "../conversation-kept";
import { emptyConversation } from "../conversation-model";
import type { Look } from "../look-model";
import { Everyone } from "./composer-agents-fixture";
import { AttachDeps, FieldEditor, NoAttach } from "./composer-attach";
import { openField } from "./composer-field-fixture";
import { ImageSlot, marksOf, spelledParts, textToSend, withoutMarks } from "./composer-marks";
import { ComposerDeps, ComposerFacts, ComposerModel, NoGate } from "./composer-model";
import type { ConversationSendRequest, ConversationSendResult } from "./composer-types";
import {
    changeTo,
    DraftBehind,
    imageKey,
    ofKey,
    sameText,
    SharedEdit,
    SharedImage,
    SharedText,
    SharedView,
    TellAfterMs,
} from "./shared-draft";

vi.mock("react", async (original) => (await import("../../component-fixture")).withHooks(await original<object>()));
vi.mock("jotai", async (original) => (await import("../../component-fixture")).withAtoms(await original<object>()));

const Facts: ComposerFacts = { agent: "claude", name: "Zoé", working: false, waiting: false, run: "claude|1|1" };

async function flush() {
    for (let i = 0; i < 40; i++) {
        await Promise.resolve();
    }
}

const wordsIn = (text: string) => text.split(/\s+/).filter((word) => word !== "");

// What a call comes to: it arrives and its answer comes back, or one of the two is lost. held: its answer waits for the test.
type Fate = "" | "nocall" | "noanswer";

// The draft of one terminal, where each word is written once: a change takes out the words it took out, and adds those it added.
class Desk {
    draft: SharedText = { text: "" };
    rev = 100;
    behind: DraftBehind = "";
    differs = 0;
    aside = false;
    unkept = false;
    shows: Look[] = [];
    asks: SharedEdit[] = [];
    sent: string[] = [];
    fates: Fate[] = [];
    // The next message is refused with this reason.
    refuses = "";
    // What the prompt held when a message came, for the draft.
    prompt = "";
    gate: Promise<void> = Promise.resolve();
    private clients = new Map<string, { seq: number; now: SharedText }>();
    private listeners = new Set<(rev: number) => void>();

    follow = (heard: (rev: number) => void) => {
        this.listeners.add(heard);
        return () => void this.listeners.delete(heard);
    };

    change(draft: SharedText) {
        if (sameText(draft, this.draft)) {
            return;
        }
        this.draft = draft;
        this.tell();
    }

    tell() {
        this.rev++;
        this.listeners.forEach((heard) => heard(this.rev));
    }

    view(): SharedView {
        return {
            ...this.draft,
            rev: this.rev,
            behind: this.behind,
            differs: this.differs,
            aside: this.aside,
            unkept: this.unkept,
        };
    }

    edit(e: SharedEdit) {
        this.asks.push(e);
        const client = this.clients.get(e.client) ?? { seq: 0, now: { text: "" } };
        if (e.seq <= client.seq) {
            return;
        }
        const was = client.seq > e.heard ? client.now : e.was;
        this.clients.set(e.client, { seq: e.seq, now: e.now });
        this.change(merged(was, this.draft, e.now));
    }

    private async pass<T>(run: () => T): Promise<T> {
        const fate = this.fates.shift() ?? "";
        await this.gate;
        if (fate === "nocall") {
            throw new Error("the call was lost");
        }
        const answer = run();
        await Promise.resolve();
        if (fate === "noanswer") {
            throw new Error("the answer was lost");
        }
        return answer;
    }

    // Whether the agent takes an image that is tried again, and the ones that were.
    takes = true;
    retried: string[] = [];

    refuse(id: string, reason: string) {
        const images = (this.draft.images ?? []).map((i) => (i.id === id ? { ...i, refused: reason } : i));
        this.draft = { ...this.draft, images };
        this.tell();
    }

    ask = (edit: SharedEdit, shows: Look, retry?: string) =>
        this.pass(() => {
            if (edit != null) {
                this.edit(edit);
            }
            if (shows != null) {
                this.shows.push(shows);
            }
            if (retry != null) {
                this.retried.push(retry);
                this.refuse(retry, this.takes ? "" : "imagemissing");
            }
            return this.view();
        });

    send = (req: ConversationSendRequest) =>
        this.pass((): ConversationSendResult => {
            this.edit(req.draft);
            const brought = this.prompt !== "";
            if (brought) {
                this.change(merged({ text: "" }, this.draft, { text: this.prompt }));
                this.prompt = "";
            }
            const message = req.draft.now;
            const left = wordsIn(this.draft.text);
            const gone = wordsIn(message.text).some((word) => !left.includes(word));
            if (gone || this.refuses !== "") {
                const reason = gone ? "draftchanged" : this.refuses;
                this.refuses = "";
                return { result: "refused", reason, message: reason, brought };
            }
            this.sent.push(req.text);
            this.change(merged(message, this.draft, { text: "" }));
            return { result: "sent", message: "Sent.", submitted: true, sentat: this.sent.length, brought };
        });
}

function merged(was: SharedText, draft: SharedText, now: SharedText): SharedText {
    if (sameText(was, draft)) {
        return now;
    }
    const [base, next, held] = [wordsIn(was.text), wordsIn(now.text), wordsIn(draft.text)];
    const words = held.filter((word) => word === ImageSlot || next.includes(word) || !base.includes(word));
    const added = next.filter((word) => !base.includes(word) && !held.includes(word));
    return { text: [...words, ...added].join(" "), images: draft.images };
}

type Timer = { at: number; run: () => void };
let blocks = 0;

// One clock for the windows of a test.
class Clock {
    now = 0;
    timers = new Set<Timer>();

    after = (ms: number, run: () => void) => {
        const timer = { at: this.now + ms, run };
        this.timers.add(timer);
        return () => void this.timers.delete(timer);
    };

    async pass(ms: number) {
        this.now += ms;
        await flush();
        for (const timer of [...this.timers]) {
            if (timer.at <= this.now && this.timers.delete(timer)) {
                timer.run();
                await flush();
            }
        }
    }
}

function openWindow(
    desk: Desk,
    clock = new Clock(),
    attach?: Partial<AttachDeps>,
    restart?: ComposerDeps["restart"]
) {
    blocks++;
    const blockId = `shared-${blocks}`;
    const facts = atom(Facts) as PrimitiveAtom<ComposerFacts>;
    const requests: ConversationSendRequest[] = [];
    const deps: ComposerDeps = {
        facts,
        send: (req) => {
            requests.push(req);
            return desk.send(req);
        },
        interrupt: async () => ({ result: "sent" }),
        now: () => clock.now,
        // A message that is not seen in the session is another test's.
        after: (ms, run) => (ms <= 30000 && ms !== 20000 ? clock.after(ms, run) : () => {}),
        gotoTerminal: () => {},
        restart,
        ...NoGate,
        attach: { ...NoAttach, ...attach },
        draft: { ask: desk.ask, follow: desk.follow },
    };
    const model = new ComposerModel(blockId, deps);
    return {
        model,
        clock,
        blockId,
        requests,
        facts: (patch: Partial<ComposerFacts>) => globalStore.set(facts, { ...globalStore.get(facts), ...patch }),
        shows: () => textToSend(model.text(), (mark) => model.attach.wordsOfAgent(mark)),
        pending: () => globalStore.get(model.pendingAtom),
        notice: () => globalStore.get(model.shownNoticeAtom),
        tells: () => clock.pass(TellAfterMs),
    };
}

beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubGlobal("URL", { createObjectURL: () => "blob:picture", revokeObjectURL: () => {} });
});

afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

describe("the one draft of a terminal", () => {
    it("is in the field as the field opens, with what was written there before", async () => {
        const desk = new Desk();
        desk.draft = { text: "typed in the terminal" };
        const w = openWindow(desk);
        await flush();
        expect(w.shows()).toBe("typed in the terminal");
        expect(desk.asks).toEqual([]);

        const other = new Desk();
        other.draft = { text: "typed" };
        blocks++;
        keep(`shared-${blocks}`, { draft: "given by a button" });
        blocks--;
        const given = openWindow(other);
        await flush();
        expect(wordsIn(given.shows()).sort()).toEqual(["a", "button", "by", "given", "typed"]);
        expect(other.draft.text).toBe(given.shows());
    });

    it("is told of what is typed a few times a second at most, whole", async () => {
        const desk = new Desk();
        const w = openWindow(desk);
        await flush();
        for (const text of ["h", "he", "hel", "hello"]) {
            w.model.edit(text);
        }
        await flush();
        expect(desk.asks).toEqual([]);
        await w.tells();
        expect(desk.asks.map((e) => e.now.text)).toEqual(["hello"]);
        expect(desk.draft.text).toBe("hello");
    });

    it("is the same in two windows", async () => {
        const desk = new Desk();
        const clock = new Clock();
        const [one, two] = [openWindow(desk, clock), openWindow(desk, clock)];
        await flush();
        one.model.edit("from-one");
        await clock.pass(TellAfterMs);
        expect(two.shows()).toBe("from-one");
        one.model.edit("from-one more");
        two.model.edit("from-one other");
        await clock.pass(TellAfterMs);
        await clock.pass(TellAfterMs);
        expect(wordsIn(one.shows()).sort()).toEqual(["from-one", "more", "other"]);
        expect(two.shows()).toBe(one.shows());
    });

    it("goes with the display, after what the field holds, and the switch waits for no answer", async () => {
        const desk = new Desk();
        const w = openWindow(desk);
        await flush();
        w.model.edit("just typed");
        w.model.follows("terminal");
        await flush();
        expect(desk.draft.text).toBe("just typed");
        expect(desk.shows).toEqual(["terminal"]);
        w.model.follows("conversation");
        await flush();
        expect(desk.shows).toEqual(["terminal", "conversation"]);
    });

    it("says the last switch again when the call that said it was lost", async () => {
        const desk = new Desk();
        const w = openWindow(desk);
        await flush();
        desk.fates = ["nocall"];
        w.model.follows("terminal");
        await flush();
        expect(desk.shows).toEqual([]);
        await w.clock.pass(TellAfterMs * 2);
        expect(desk.shows).toEqual(["terminal"]);
    });

    it("writes nothing over what the writer typed since they were asked", async () => {
        const desk = new Desk();
        const w = openWindow(desk);
        await flush();
        let open: () => void;
        desk.gate = new Promise((resolve) => (open = resolve));
        desk.change({ text: "elsewhere" });
        await flush();
        w.model.edit("here");
        open();
        await flush();
        expect(w.shows()).toBe("here");
        await w.tells();
        expect(wordsIn(w.shows()).sort()).toEqual(["elsewhere", "here"]);
    });

    it("waits for the end of a word an input method writes", async () => {
        const desk = new Desk();
        const w = openWindow(desk);
        await flush();
        w.model.attach.setComposing(true);
        desk.change({ text: "elsewhere" });
        await flush();
        expect(w.shows()).toBe("");
        w.model.attach.setComposing(false);
        await w.tells();
        expect(w.shows()).toBe("elsewhere");
    });

    it("logs no text, whatever fails", async () => {
        const desk = new Desk();
        const w = openWindow(desk);
        await flush();
        desk.fates = ["nocall", "noanswer", "nocall"];
        w.model.edit("secret");
        await w.tells();
        w.model.sendFromField();
        await flush();
        await w.clock.pass(TellAfterMs * 8);
        expect(vi.mocked(console.error)).toHaveBeenCalled();
        expect(JSON.stringify(vi.mocked(console.error).mock.calls.map((c) => c.map(String)))).not.toContain("secret");
    });
});

describe("a message and the draft it comes from", () => {
    it("carries the whole field, and leaves nothing of it", async () => {
        const desk = new Desk();
        const w = openWindow(desk);
        await flush();
        w.model.edit("go now");
        w.model.sendFromField();
        await flush();
        expect(w.requests[0].draft.now).toEqual({ text: "go now", images: [] });
        expect(desk.sent).toEqual(["go now"]);
        expect(w.shows()).toBe("");
        await w.tells();
        expect([w.shows(), desk.draft.text]).toEqual(["", ""]);
    });

    it("keeps what was typed while it was on its way, and tells nothing of it before the answer", async () => {
        const desk = new Desk();
        const w = openWindow(desk);
        await flush();
        w.model.edit("first");
        await w.tells();
        let open: () => void;
        desk.gate = new Promise((resolve) => (open = resolve));
        w.model.sendFromField();
        await flush();
        w.model.edit("second");
        await w.tells();
        const asked = desk.asks.length;
        desk.tell();
        await w.tells();
        expect(desk.asks.length).toBe(asked);
        open();
        await flush();
        expect(desk.sent).toEqual(["first"]);
        expect([w.shows(), desk.draft.text]).toEqual(["second", "second"]);
    });

    it("comes back by the draft when it is refused, once, with the reason", async () => {
        const desk = new Desk();
        const w = openWindow(desk);
        await flush();
        desk.refuses = "typing";
        w.model.edit("not yet");
        w.model.sendFromField();
        await flush();
        expect(w.shows()).toBe("not yet");
        expect(w.notice()).toMatchObject({ reason: "typing" });
        expect(w.pending()).toEqual([]);
        w.model.edit("not yet!");
        expect(w.notice()).toBeNull();
    });

    it("says that what waited in the terminal is here now", async () => {
        const desk = new Desk();
        const w = openWindow(desk);
        await flush();
        desk.prompt = "waited";
        w.model.edit("go");
        w.model.sendFromField();
        await flush();
        expect(desk.sent).toEqual(["go"]);
        expect(w.shows()).toBe("waited");
        expect(w.notice()).toMatchObject({
            reason: "brought",
            localKey: "conversation.composer.draftBrought",
            localVars: { name: "Zoé" },
        });
    });

    it("is in the field again when its call was lost before it left, and nothing else is sent meanwhile", async () => {
        const desk = new Desk();
        const w = openWindow(desk);
        await flush();
        desk.fates = ["nocall", "nocall"];
        w.model.edit("lost");
        w.model.sendFromField();
        await flush();
        w.model.edit("next");
        w.model.sendFromField();
        await flush();
        expect(w.requests.length).toBe(1);
        expect(w.notice()).toMatchObject({ reason: "unreachable" });
        await w.clock.pass(TellAfterMs * 2);
        await w.tells();
        expect(wordsIn(w.shows()).sort()).toEqual(["lost", "next"]);
        expect(w.pending()).toEqual([]);
        expect(desk.sent).toEqual([]);
    });

    it("is not written again when it left and only the answer was lost", async () => {
        const desk = new Desk();
        const w = openWindow(desk);
        await flush();
        desk.fates = ["noanswer", "noanswer"];
        w.model.edit("left");
        w.model.sendFromField();
        await flush();
        w.model.edit("next");
        await w.clock.pass(TellAfterMs * 2);
        await w.tells();
        expect(desk.sent).toEqual(["left"]);
        expect([w.shows(), desk.draft.text]).toEqual(["next", "next"]);
        expect(w.pending().map((p) => p.text)).toEqual(["left"]);
    });

    it("is refused when another window sent it first", async () => {
        const desk = new Desk();
        const clock = new Clock();
        const [one, two] = [openWindow(desk, clock), openWindow(desk, clock)];
        await flush();
        one.model.edit("once");
        await clock.pass(TellAfterMs);
        desk.follow(() => {});
        one.model.sendFromField();
        two.model.sendFromField();
        await flush();
        await clock.pass(TellAfterMs);
        expect(desk.sent).toEqual(["once"]);
        expect([one.shows(), two.shows()]).toEqual(["", ""]);
    });
});

describe("the images and the agents of a shared draft", () => {
    const shared = (key: string, extra: Partial<SharedImage> = {}): SharedImage => ({ ...ofKey(key), ...extra });

    it("shows another window's image from its copy, and one that only the prompt holds without a picture", async () => {
        const desk = new Desk();
        const asked: string[] = [];
        const w = openWindow(desk, undefined, {
            readImage: async (id) => {
                asked.push(id);
                return id === "aa" ? { mime: "image/png", data: "iVBORw0KGgo=" } : {};
            },
        });
        desk.change({
            text: `see ${ImageSlot} ${ImageSlot} and ${ImageSlot}`,
            images: [shared("aa", { name: "plan" }), shared("#4"), shared("bb")],
        });
        await flush();
        const images = w.model.attach.images();
        expect(images.map((i) => [i.id, i.url, i.gone === true, i.name ?? ""])).toEqual([
            ["aa", "blob:picture", false, "plan"],
            ["#4", "", true, ""],
            ["bb", "", true, ""],
        ]);
        expect(asked).toEqual(["aa", "bb"]);
        // What shows it in the conversation once the message is sent (sent-pictures.ts).
        expect(images[0]).toMatchObject({ mime: "image/png", data: "iVBORw0KGgo=" });
        // Nothing of it was changed by showing it.
        await w.tells();
        expect(desk.asks).toEqual([]);
        w.model.sendFromField();
        await flush();
        expect(w.requests[0]).toMatchObject({ images: ["aa", "#4", "bb"] });
        expect(w.requests[0].draft.now.images.map(imageKey)).toEqual(["aa", "#4", "bb"]);
    });

    it("names an image of the prompt as often as the prompt does, and gives it as often to the message", async () => {
        const desk = new Desk();
        const w = openWindow(desk);
        await flush();
        desk.change({ text: `see ${ImageSlot} and ${ImageSlot}`, images: [shared("#4"), shared("#4")] });
        await flush();
        expect(marksOf(w.model.text())).toHaveLength(2);
        expect(w.model.attach.images().map((i) => i.id)).toEqual(["#4"]);
        w.model.edit(`${w.model.text()} again`);
        w.model.sendFromField();
        await flush();
        expect(w.requests[0]).toMatchObject({
            text: `see ${ImageSlot} and ${ImageSlot} again`,
            images: ["#4", "#4"],
        });
        expect(w.requests[0].draft.now.images.map(imageKey)).toEqual(["#4", "#4"]);
    });

    it("keeps the picture it has when a refused message comes back", async () => {
        const desk = new Desk();
        let reads = 0;
        const w = openWindow(desk, undefined, {
            stage: async () => ({ result: "staged", id: "aa", mime: "image/png", bytes: 3 }),
            readImage: async () => {
                reads++;
                return {};
            },
        });
        await flush();
        w.model.attach.addImagesFromGesture([new Blob([new Uint8Array([1, 2, 3])], { type: "image/png" })]);
        await vi.waitFor(() => expect(w.model.attach.keeping()).toBe(false));
        desk.refuses = "typing";
        w.model.edit(`${w.model.text()}look`);
        w.model.sendFromField();
        await flush();
        expect(w.model.attach.images().map((i) => [i.id, i.url])).toEqual([["aa", "blob:picture"]]);
        expect(reads).toBe(0);
    });

    it("marks an image the agent did not take in every window, and tries it again when the writer asks", async () => {
        const desk = new Desk();
        const read = { readImage: async () => ({ mime: "image/png", data: "iVBORw0KGgo=" }) };
        const clock = new Clock();
        const windows = [openWindow(desk, clock, read), openWindow(desk, clock, read)];
        desk.change({ text: `see ${ImageSlot}`, images: [shared("aa")] });
        await flush();
        const refused = () => windows.map((w) => w.model.attach.images()[0].refused ?? "");
        expect(refused()).toEqual(["", ""]);
        desk.refuse("aa", "imagemissing");
        await flush();
        expect(refused()).toEqual(["imagemissing", "imagemissing"]);
        // Saying so changes no text, so no window tells anything.
        await windows[0].tells();
        expect(desk.asks).toEqual([]);
        const [w] = windows;
        const [mark] = marksOf(w.model.text());
        desk.fates = ["nocall"];
        w.model.openImage(mark);
        expect(refused()).toEqual(["", "imagemissing"]);
        await flush();
        await clock.pass(TellAfterMs * 2);
        expect(desk.retried).toEqual(["aa"]);
        expect(refused()).toEqual(["", ""]);
        expect(globalStore.get(w.model.attach.viewerAtom)).toBe("");
        // An image that is fine shows full size.
        w.model.openImage(mark);
        expect(globalStore.get(w.model.attach.viewerAtom)).toBe(mark);
        // What a window says of an image never holds why it was refused.
        desk.refuse("aa", "imagebase");
        await flush();
        w.model.edit(`${w.model.text()} there`);
        await w.tells();
        expect(desk.asks.at(-1).now.images[0]).not.toHaveProperty("refused");
    });

    it("shows what wavesrv says of an image after any sequence of refusals, tries and lost calls", async () => {
        for (let seed = 1; seed <= 200; seed++) {
            const pick = random(seed);
            const desk = new Desk();
            const clock = new Clock();
            const windows = [openWindow(desk, clock), openWindow(desk, clock)];
            desk.change({ text: ImageSlot, images: [shared("aa")] });
            await flush();
            let asked = 0;
            for (let i = 0; i < 20; i++) {
                const w = windows[pick(2)];
                const action = pick(6);
                const [image] = w.model.attach.images();
                if (action === 0) {
                    desk.refuse("aa", "imagemissing");
                } else if (action === 1) {
                    desk.takes = pick(2) === 0;
                } else if (action === 2 && image?.refused) {
                    asked = desk.retried.length + 1;
                    w.model.openImage(image.mark);
                } else if (action === 3) {
                    w.model.edit(`${w.model.text()} w${seed}x${i}`);
                } else if (action === 4) {
                    desk.fates.push(pick(2) === 0 ? "nocall" : "noanswer");
                } else {
                    await clock.pass(pick(2) * TellAfterMs);
                }
                if (pick(2) === 0) {
                    await flush();
                }
            }
            desk.fates = [];
            for (let i = 0; i < 8; i++) {
                await clock.pass(30000);
            }
            const now = desk.draft.images[0].refused ?? "";
            expect(
                windows.map((w) => w.model.attach.images()[0].refused ?? ""),
                `seed ${seed}`
            ).toEqual([now, now]);
            expect(desk.retried.length, `seed ${seed}`).toBeGreaterThanOrEqual(asked);
            windows.forEach((w) => w.model.dispose());
        }
    }, 60000);

    it("tells of an image once it is kept, and the switch to the terminal waits for it", async () => {
        const desk = new Desk();
        let keepIt: () => void;
        const w = openWindow(desk, undefined, {
            stage: () =>
                new Promise((resolve) => {
                    keepIt = () => resolve({ result: "staged", id: "aa", mime: "image/png", bytes: 3 });
                }),
        });
        await flush();
        w.model.attach.addImagesFromGesture([new Blob([new Uint8Array([1])], { type: "image/png" })]);
        await vi.waitFor(() => expect(keepIt).toBeTypeOf("function"));
        w.model.follows("terminal");
        await w.tells();
        expect(desk.shows).toEqual([]);
        keepIt();
        await vi.waitFor(() => expect(w.model.attach.keeping()).toBe(false));
        await w.tells();
        expect(desk.shows).toEqual(["terminal"]);
        expect(desk.draft.images.map(imageKey)).toEqual(["aa"]);
    });

    it("keeps an agent that is named in the field, whose name is words elsewhere", async () => {
        const desk = new Desk();
        const w = openWindow(desk, undefined, {
            agents: atom(Everyone),
            measure: (label) => label.length * 9,
            listFiles: async () => ({ result: "ok", files: [] }),
        });
        await flush();
        w.model.edit("ask @Zo");
        w.model.attach.followCaretFromGesture("ask @Zo", 7);
        await vi.waitFor(() => expect(globalStore.get(w.model.attach.pickerAtom)?.status).toBe("ready"));
        w.model.attach.chooseFromPicker(0);
        expect(marksOf(w.model.text())).toHaveLength(1);
        await w.tells();
        expect(desk.draft.text).toBe("ask @Zoé ");
        desk.change({ text: "please ask @Zoé " });
        await flush();
        expect(marksOf(w.model.text())).toHaveLength(1);
        expect(withoutMarks(w.model.text())).toBe("please ask  ");
        desk.change({ text: "please ask @Bob " });
        await flush();
        expect(w.model.text()).toBe("please ask @Bob ");
    });
});

describe("what does not follow", () => {
    it("is said in the field's notice line, in the words of each case, until it follows again", async () => {
        const desk = new Desk();
        const w = openWindow(desk);
        await flush();
        expect(w.notice()).toBeNull();
        const say = async (behind: DraftBehind) => {
            desk.behind = behind;
            desk.tell();
            await flush();
            return w.notice()?.localKey ?? "";
        };
        expect(await say("unread")).toBe("conversation.composer.draftUnread");
        expect(w.notice()).toMatchObject({ offer: "goto", localVars: { name: "Zoé" } });
        expect(await say("waiting")).toBe("conversation.composer.draftWaiting");
        expect(await say("unsent")).toBe("conversation.composer.draftUnsent");
        w.model.edit("typing leaves it there");
        expect(w.notice()?.localKey).toBe("conversation.composer.draftUnsent");
        w.model.dismissNotice();
        expect(w.notice()).toBeNull();
        expect(await say("unsent")).toBe("");
        expect(await say("")).toBe("");
        expect(await say("unsent")).toBe("conversation.composer.draftUnsent");
    });

    it("offers the restart for an agent that started before an update, once for each run (#3240)", async () => {
        const desk = new Desk();
        const offered = atom(true) as PrimitiveAtom<boolean>;
        const ask = vi.fn();
        const w = openWindow(desk, undefined, undefined, { offered, ask });
        await flush();
        const say = async (behind: DraftBehind) => {
            desk.behind = behind;
            desk.tell();
            await flush();
            return w.notice()?.localKey ?? "";
        };
        expect(await say("older")).toBe("conversation.composer.draftOlder");
        expect(w.notice()).toMatchObject({ offer: "restart", localVars: { name: "Zoé" } });
        w.model.asksRestart();
        expect(ask).toHaveBeenCalledTimes(1);
        // Nothing to restart any more: the words lead to the terminal again.
        globalStore.set(offered, false);
        expect(w.notice()).toMatchObject({ localKey: "conversation.composer.draftUnread", offer: "goto" });
        globalStore.set(offered, true);
        w.model.dismissNotice();
        expect(w.notice()).toBeNull();
        expect(await say("")).toBe("");
        expect(await say("older")).toBe("");
        w.facts({ run: "the next run" });
        expect(w.notice()).toMatchObject({ offer: "restart" });
    });

    it("is not said over a question of the agent, nor in the place of a refusal", async () => {
        const desk = new Desk();
        desk.behind = "waiting";
        const w = openWindow(desk);
        await flush();
        w.facts({ waiting: true });
        expect(w.notice()).toBeNull();
        w.facts({ waiting: false });
        desk.refuses = "typing";
        w.model.edit("go");
        w.model.sendFromField();
        await flush();
        expect(w.notice()).toMatchObject({ reason: "typing" });
        w.model.dismissNotice();
        expect(w.notice()).toMatchObject({ reason: "draftwaiting" });
    });
});

describe("a file of drafts that could not be read", () => {
    it("is said once in each window, and stays said while the writer writes", async () => {
        const desk = new Desk();
        const w = openWindow(desk);
        await flush();
        expect(w.notice()).toBeNull();
        desk.aside = true;
        desk.tell();
        await flush();
        expect(w.notice()).toMatchObject({ reason: "aside", localKey: "conversation.composer.keptAside", offer: "" });
        w.model.edit("the next one");
        await w.tells();
        expect(w.notice()).toMatchObject({ reason: "aside" });
        w.model.dismissNotice();
        desk.tell();
        await flush();
        expect(w.notice()).toBeNull();
        const other = openWindow(desk);
        await flush();
        expect(other.notice()).toMatchObject({ reason: "aside" });
    });
});

describe("a disk that takes nothing", () => {
    it("is said until it takes the last changes, whatever the writer writes", async () => {
        const desk = new Desk();
        const w = openWindow(desk);
        await flush();
        desk.unkept = true;
        desk.tell();
        await flush();
        expect(w.notice()).toMatchObject({ reason: "unkept", localKey: "conversation.composer.unkept", offer: "" });
        w.model.edit("the next one");
        await w.tells();
        expect(w.notice()).toMatchObject({ reason: "unkept" });
        desk.unkept = false;
        desk.tell();
        await flush();
        expect(w.notice()).toBeNull();
        desk.unkept = true;
        desk.tell();
        await flush();
        w.model.dismissNotice();
        desk.tell();
        await flush();
        expect(w.notice()).toBeNull();
    });
});

describe("a message the agent did not receive as it was written", () => {
    const Kept = { id: "a".repeat(32), mime: "image/png" };
    async function differs(draft: SharedText = { text: "do it well" }) {
        const desk = new Desk();
        desk.draft = draft;
        const dropped: string[] = [];
        const w = openWindow(desk, new Clock(), { drop: async (ids) => void dropped.push(...ids) });
        await flush();
        w.model.sendFromField();
        await flush();
        expect(w.notice()).toBeNull();
        desk.differs = 1;
        desk.tell();
        await flush();
        return { desk, w, dropped };
    }

    it("is said once, in the window it left from, in plain words, and nothing is sent by itself", async () => {
        const { desk, w } = await differs();
        const other = openWindow(desk);
        await flush();
        expect(other.notice()).toBeNull();
        expect(w.notice()).toMatchObject({
            reason: "differs",
            localKey: "conversation.composer.sentDiffers",
            localVars: { name: "Zoé" },
            offer: "again",
        });
        expect(w.pending()).toEqual([]);
        w.model.edit("the next one");
        await w.tells();
        expect(w.notice()).toMatchObject({ reason: "differs" });
        w.model.dismissNotice();
        desk.tell();
        await flush();
        expect(w.notice()).toBeNull();
        w.model.sendAgainFromField();
        await flush();
        expect(desk.sent).toEqual(["do it well"]);
    });

    it("is sent again when the writer says so, once, and what is in the field stays there", async () => {
        const { desk, w } = await differs();
        w.model.edit("the next one");
        w.model.sendAgainFromField();
        w.model.sendAgainFromField();
        expect(w.shows()).toBe("the next one");
        await flush();
        await w.tells();
        expect(desk.sent).toEqual(["do it well", "do it well"]);
        expect(w.shows()).toBe("the next one");
        expect(desk.draft.text).toBe("the next one");
        expect(w.notice()).toBeNull();
        expect(w.pending()).toMatchObject([{ text: "do it well", phase: "waiting", sentAt: 2 }]);
        desk.differs = 2;
        desk.tell();
        await flush();
        expect(w.notice()).toMatchObject({ reason: "differs", offer: "again" });
    });

    it("is not sent again under a screen of the agent that is about to show, and can be once it left", async () => {
        const { desk, w } = await differs();
        const holds = vi.spyOn(w.model.live, "holdsField").mockReturnValue(true);
        w.model.sendAgainFromField();
        await flush();
        expect(desk.sent).toHaveLength(1);
        expect(w.notice()).toMatchObject({ reason: "differs", offer: "again" });
        holds.mockReturnValue(false);
        w.model.sendAgainFromField();
        await flush();
        expect(desk.sent).toEqual(["do it well", "do it well"]);
    });

    it("comes back in the field when the second send is refused", async () => {
        const { desk, w } = await differs();
        desk.refuses = "typing";
        w.model.edit("next");
        w.model.sendAgainFromField();
        await flush();
        await w.tells();
        expect(w.notice()).toMatchObject({ reason: "typing" });
        expect(wordsIn(w.shows()).sort()).toEqual(["do", "it", "next", "well"]);
        expect(desk.sent).toHaveLength(1);
    });

    it("keeps its images until it is sent again or the line is closed", async () => {
        const text = `see ${ImageSlot} there`;
        const one = await differs({ text, images: [Kept] });
        expect(one.dropped).toEqual([]);
        one.w.model.sendAgainFromField();
        await flush();
        expect(one.w.requests.map((r) => r.images)).toEqual([[Kept.id], [Kept.id]]);
        expect(one.w.requests[1].draft.now).toMatchObject({ text, images: [{ id: Kept.id }] });
        expect(one.dropped).toEqual([]);
        const two = await differs({ text, images: [Kept] });
        two.w.model.dismissNotice();
        expect(two.dropped).toEqual([Kept.id]);
    });

    it("is not offered again when an image of it was only in the prompt", async () => {
        const { w } = await differs({ text: `see ${ImageSlot}`, images: [{ n: 7 }] });
        expect(w.notice()).toMatchObject({ localKey: "conversation.composer.sentDiffersImage", offer: "" });
    });
});

describe("the caret of a field whose draft changed elsewhere", () => {
    function withEditor(text: string, caret: number, keyboard = true) {
        const desk = new Desk();
        desk.draft = { text };
        const w = openWindow(desk);
        const editor: FieldEditor = {
            selection: () => ({ start: caret, end: caret }),
            holdsKeyboard: () => keyboard,
            splice: (from, to, put) => {
                const held = w.model.text();
                w.model.edit(held.slice(0, from) + put + held.slice(to));
                return true;
            },
        };
        return { desk, w, hold: () => w.model.attach.holdEditor(editor) };
    }

    it.each([
        ["an empty field: after what came", "", 0, "came", 4],
        ["what came is after it: it stays", "here", 2, "here came", 2],
        ["what came is at the caret: it stays before it", "here", 4, "here came", 4],
        ["what came is before it: it moves with its word", "here", 4, "came here", 9],
    ])("%s", async (_what, text, caret, next, want) => {
        const { desk, w, hold } = withEditor(text, caret);
        await flush();
        hold();
        w.model.edit(text);
        desk.change({ text: next });
        await flush();
        expect(w.shows()).toBe(next);
        expect(globalStore.get(w.model.attach.caretAtom)).toEqual({ pos: want, text: next });
    });

    it.each([
        ["the keyboard is there already", true, { pos: 15, text: "here Name there" }],
        ["it is elsewhere, and stays there", false, { pos: 15, text: "here Name there", quiet: true }],
    ])("goes after the terminal's words when the conversation is shown again: %s", async (_what, keyboard, want) => {
        for (const caret of [0, 4]) {
            const { desk, w, hold } = withEditor("here", caret, keyboard);
            await flush();
            hold();
            w.model.edit("here");
            w.model.follows("conversation");
            desk.change({ text: "here Name there" });
            await flush();
            expect(globalStore.get(w.model.attach.caretAtom)).toEqual(want);
        }
    });

    it("is in the real field where the writer left it, and after the words that came while the terminal was shown", async () => {
        const listens = { addEventListener: () => {}, removeEventListener: () => {} };
        vi.stubGlobal("document", {
            visibilityState: "visible",
            documentElement: null,
            hasFocus: () => true,
            ...listens,
        });
        const desk = new Desk();
        desk.draft = { text: "only text" };
        const w = openWindow(desk);
        await flush();
        const first = openField(w.model);
        first.caretAt(4);
        first.close();
        const again = openField(w.model);
        expect(again.el.selectionStart).toBe(4);
        again.close();
        desk.change({ text: "only text, more" });
        await flush();
        const last = openField(w.model);
        expect(last.el.selectionStart).toBe(15);
        last.type("!");
        expect(last.el.value).toBe("only text, more!");
        last.close();
    });

    it("is where the writer left it in the same text, and after another one", () => {
        const { w } = withEditor("", 0);
        expect(w.model.attach.caretOnShow("only text")).toBe(9);
        w.model.attach.leavesCaret("only text", 4);
        expect(w.model.attach.caretOnShow("only text")).toBe(4);
        expect(w.model.attach.caretOnShow("only text, more")).toBe(15);
    });
});

describe("the one stretch that is written over", () => {
    const agents = (mark: string) => (mark === Agent ? "@Ada" : "");
    const Agent = String.fromCodePoint(0x10f100);
    const Image = String.fromCodePoint(0x10f000);
    const Other = String.fromCodePoint(0x10f001);
    const turn = (field: string, target: string) => {
        const change = changeTo(
            spelledParts(field, agents, (mark) => mark),
            target
        );
        return change == null ? field : field.slice(0, change.from) + change.text + field.slice(change.to);
    };

    it.each([
        ["nothing", "a b", "a b", "a b"],
        ["a word in the middle", "a b c", "a x c", "a x c"],
        ["all of it", "abc", "xyz", "xyz"],
        ["a repeated letter", "aaa", "aaaa", "aaaa"],
        ["beside an agent", `hi ${Agent} there`, "hi @Ada over there", `hi ${Agent} over there`],
        ["before an agent", `hi ${Agent}`, "oh hi @Ada", `oh hi ${Agent}`],
        ["an agent's own name", `hi ${Agent} there`, "hi @Adam there", "hi @Adam there"],
        ["an agent parted from a word", `hi${Agent}there`, "hi @Ada there now", `hi${Agent}there now`],
        ["an image of the same plane", `a ${Image} b`, `a ${Other} b`, `a ${Other} b`],
        ["a letter of another plane", "a 😀 b", "a 😁 b", "a 😁 b"],
        ["a letter before an agent", `hi ${Agent}`, "hix@Ada", "hix@Ada"],
    ])("%s", (_what, field, target, want) => {
        expect(turn(field, target)).toBe(want);
    });

    it("leaves a field that reads as the draft does, whatever the two are", () => {
        const pick = random(7);
        const some = (from: string[]) => Array.from({ length: pick(8) }, () => from[pick(from.length)]).join("");
        const reads = (field: string) =>
            spelledParts(field, agents, (mark) => mark)
                .map((part) => part.words)
                .join("");
        for (let i = 0; i < 20000; i++) {
            const field = some(["a", "b", " ", "@", "Ada", Agent, Image, ",", "😀"]);
            const target = some(["a", "b", " ", "@Ada", "@Ada ", "@Adam", Other, Image, ",", "😁", "😀"]);
            expect(reads(turn(field, target)), JSON.stringify([field, target])).toBe(target);
        }
    });
});

// A generator of the test's own, so that a failing sequence is the same on every computer.
function random(seed: number) {
    let state = seed * 2654435761 + 1;
    return (n: number) => {
        state = (Math.imul(state ^ (state >>> 15), 2246822519) + 0x9e3779b9) | 0;
        const mixed = Math.imul(state ^ (state >>> 13), 3266489917);
        return ((mixed ^ (mixed >>> 16)) >>> 0) % n;
    };
}

describe("any sequence", () => {
    it("leaves each word written either sent once or in the draft, which every window shows", async () => {
        for (let seed = 1; seed <= 400; seed++) {
            const pick = random(seed);
            const desk = new Desk();
            const clock = new Clock();
            const windows = [openWindow(desk, clock), openWindow(desk, clock)];
            const written = new Set<string>();
            const steps: string[] = [];
            await flush();
            for (let i = 0; i < 24; i++) {
                const at = pick(windows.length);
                const w = windows[at];
                const held = wordsIn(w.model.text());
                const action = pick(12);
                if (action < 4) {
                    const word = `w${seed}x${i}`;
                    written.add(word);
                    held.splice(pick(held.length + 1), 0, word);
                    w.model.edit(held.join(" "));
                    steps.push(`${at} types ${word}`);
                } else if (action === 4 && held.length > 0) {
                    const [word] = held.splice(pick(held.length), 1);
                    written.delete(word);
                    w.model.edit(held.join(" "));
                    steps.push(`${at} deletes ${word}`);
                } else if (action < 7) {
                    desk.refuses = pick(4) === 0 ? "typing" : "";
                    steps.push(`${at} sends ${w.model.text()} (${desk.refuses})`);
                    w.model.sendFromField();
                } else if (action === 7) {
                    desk.fates.push(pick(2) === 0 ? "nocall" : "noanswer");
                    steps.push(`next: ${desk.fates.at(-1)}`);
                } else if (action === 8) {
                    w.model.follows(pick(2) === 0 ? "terminal" : "conversation");
                    steps.push(`${at} switches`);
                } else if (action === 9) {
                    const word = `t${seed}x${i}`;
                    written.add(word);
                    desk.change(merged({ text: "" }, desk.draft, { text: word }));
                    steps.push(`the terminal gives ${word}`);
                } else {
                    steps.push("time passes");
                    await clock.pass(pick(2) * TellAfterMs);
                }
                if (pick(2) === 0) {
                    await flush();
                }
            }
            desk.fates = [];
            for (let i = 0; i < 12; i++) {
                await clock.pass(30000);
            }
            const draft = wordsIn(desk.draft.text);
            const sent = desk.sent.flatMap(wordsIn);
            const what = `seed ${seed}:\n${steps.join("\n")}\nsent ${desk.sent.join(" | ")}\ndraft ${desk.draft.text}`;
            expect(
                windows.map((w) => w.shows()),
                what
            ).toEqual([desk.draft.text, desk.draft.text]);
            expect([...sent, ...draft].length, what).toBe(new Set([...sent, ...draft]).size);
            for (const word of written) {
                expect([...sent, ...draft], what).toContain(word);
            }
            windows.forEach((w) => w.model.dispose());
        }
    }, 60000);
});

describe("the session", () => {
    it("still says when a message whose answer was lost is in it", async () => {
        const desk = new Desk();
        const w = openWindow(desk);
        await flush();
        desk.fates = ["noanswer"];
        w.model.edit("left");
        w.model.sendFromField();
        await flush();
        w.model.observe({
            ...emptyConversation("ready"),
            turns: [{ key: "t", rev: 1, items: [{ key: "i", rev: 1, kind: "user", text: "left", at: 1 }] }],
        });
        expect(w.pending()).toEqual([]);
        expect(w.shows()).toBe("");
    });
});
