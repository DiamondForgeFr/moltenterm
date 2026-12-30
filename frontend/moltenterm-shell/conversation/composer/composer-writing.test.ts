// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What the writer's keys, drops, pastes and a switch of window do in the message field (FR-CONV-003, #3159), on the real view and
// the real model, with a text field that behaves as a browser's (composer-field-fixture.ts): a message goes with Enter whatever
// its last word looks like, and an image leaves the text only when the writer takes it out. The images are invented bytes.

import { globalStore } from "@/app/store/jotaiStore";
import { atom, PrimitiveAtom } from "jotai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runComponent } from "../../component-fixture";
import { ImageMark, MarkPreview } from "../image-mark";
import { type AttachDeps, NoAttach, type PageCapture } from "./composer-attach";
import { openField } from "./composer-field-fixture";
import { ImageSlot, isMark, marksOf } from "./composer-marks";
import { type ComposerDeps, type ComposerFacts, ComposerModel, NoGate } from "./composer-model";
import {
    type ConversationSendRequest,
    type ConversationSendResult,
    MaxImages,
    type SlashResult,
} from "./composer-types";

vi.mock("react", async (original) => (await import("../../component-fixture")).withHooks(await original<object>()));
vi.mock("jotai", async (original) => (await import("../../component-fixture")).withAtoms(await original<object>()));

const Idle: ComposerFacts = { agent: "claude", name: "Jules", working: false, waiting: false, run: "claude|1|1" };
const Commands: SlashResult = {
    result: "ok",
    commands: [
        { name: "/clear", source: "builtin" },
        { name: "/deploy", source: "command", scope: "project" },
    ],
};

let sequence = 0;
let open: { close: () => void }[] = [];

const png = (name = "image.png") => new File([new Uint8Array([137, 80, 78, 71])], name, { type: "image/png" });

function writing(text = "", over: Partial<AttachDeps> = {}) {
    sequence += 1;
    let staged = 0;
    const sent: ConversationSendRequest[] = [];
    const answers: ((result: ConversationSendResult) => void)[] = [];
    const capture = vi.fn(async (): Promise<PageCapture> => ({ blob: png() }));
    const deps: ComposerDeps = {
        facts: atom(Idle) as PrimitiveAtom<ComposerFacts>,
        send: (req) => {
            sent.push(req);
            return new Promise((resolve) => answers.push(resolve));
        },
        interrupt: () => new Promise(() => {}),
        now: () => 1000,
        after: () => () => {},
        gotoTerminal: () => {},
        ...NoGate,
        attach: {
            ...NoAttach,
            stage: async () => ({ result: "staged", id: `img${++staged}`, mime: "image/png", bytes: 4 }),
            listCommands: async () => Commands,
            capturePage: capture,
            ...over,
        },
    };
    const model = new ComposerModel(`writing-block-${sequence}`, deps);
    model.edit(text);
    const field = openField(model);
    open.push(field);
    const kept = (count: number) =>
        vi.waitFor(() => {
            expect(marksOf(model.text())).toHaveLength(count);
            expect(model.attach.keeping()).toBe(false);
        });
    return {
        ...field,
        model,
        sent,
        answers,
        capture,
        kept,
        texts: () => sent.map((req) => req.text),
        picker: () => globalStore.get(model.attach.pickerAtom),
        viewer: () => globalStore.get(model.attach.viewerAtom),
        images: () => globalStore.get(model.attach.imagesAtom).map((image) => image.id),
        notice: () => globalStore.get(model.noticeAtom),
    };
}

// A message that holds one image between two words, with the mark reached by an arrow.
async function picked() {
    const w = writing();
    w.type("Look ");
    w.paste({ files: [png()] });
    await w.kept(1);
    w.type("here");
    const [mark] = marksOf(w.model.text());
    w.caretAt(w.model.text().indexOf(mark) + mark.length);
    w.press("ArrowLeft");
    expect(w.selected()).toBe(mark);
    return { ...w, mark };
}

beforeEach(() => {
    vi.stubGlobal("document", {
        visibilityState: "visible",
        documentElement: null,
        hasFocus: () => true,
        addEventListener: () => {},
        removeEventListener: () => {},
    });
});

afterEach(() => {
    open.forEach((field) => field.close());
    open = [];
    vi.unstubAllGlobals();
});

describe("Enter on a message whose last word starts with a slash", () => {
    it.each(["Redirect the old address to /", "Add a route for /page", "Fix the 404 on /image", "Serve it from /im"])(
        "sends %j as it is, opens no file dialog and takes no picture of a page",
        (text) => {
            const w = writing();
            w.type(text);
            // The list is there for who wants it.
            expect(w.picker()).not.toBeNull();
            w.press("Enter");
            expect(w.texts()).toEqual([text]);
            expect(w.files.opened).toBe(0);
            expect(w.capture).not.toHaveBeenCalled();
            // It goes with the message it was for.
            expect(w.model.text()).toBe("");
            expect(w.picker()).toBeNull();
        }
    );

    it("adds what the writer went to with an arrow, and sends nothing", async () => {
        const w = writing();
        w.type("Compare with /");
        w.press("ArrowDown");
        w.press("Enter");
        await vi.waitFor(() => expect(w.capture).toHaveBeenCalledTimes(1));
        expect(w.texts()).toEqual([]);
        await w.kept(1);
        expect(w.model.text().startsWith("Compare with ")).toBe(true);
    });

    it("adds the image an arrow came back to: the highlight moved, wherever it stands", () => {
        const w = writing();
        w.type("Compare with /");
        w.press("ArrowDown");
        w.press("ArrowUp");
        w.press("Enter");
        expect(w.files.opened).toBe(1);
        expect(w.texts()).toEqual([]);
    });

    it("sends again once the word is another one: what was moved was for the word before", () => {
        const w = writing();
        w.type("Compare with /");
        w.press("ArrowDown");
        w.type("page");
        w.press("Enter");
        expect(w.texts()).toEqual(["Compare with /page"]);
    });

    it("keeps Tab and a click as they are: they add what the list shows", async () => {
        const w = writing();
        w.type("Compare with /");
        w.press("Tab");
        expect(w.files.opened).toBe(1);
        expect(w.model.text()).toBe("Compare with ");
        w.type("/");
        w.choose(1);
        await vi.waitFor(() => expect(w.capture).toHaveBeenCalledTimes(1));
        expect(w.texts()).toEqual([]);
    });

    it("still chooses at the start of a message, where a slash is a command", async () => {
        const w = writing();
        w.type("/dep");
        await vi.waitFor(() => expect(w.picker()?.status).toBe("ready"));
        w.press("Enter");
        expect(w.model.text()).toBe("/deploy ");
        expect(w.texts()).toEqual([]);
        w.press("Enter");
        expect(w.texts()).toEqual(["/deploy"]);
    });
});

describe("a mark reached with an arrow", () => {
    it("is left where it is by a letter: the letter goes beside it", async () => {
        const w = await picked();
        w.press("x");
        expect(w.model.text()).toBe(`Look ${w.mark}x here`);
        expect(w.images()).toEqual(["img1"]);
    });

    it.each(["insert", "compose"] as const)("is left where it is by words that come with no key (%s)", async (come) => {
        const w = await picked();
        w[come]("and there");
        expect(w.model.text()).toBe(`Look ${w.mark}and there here`);
        expect(w.images()).toEqual(["img1"]);
    });

    it("is still in the text after a switch of window and a letter", async () => {
        const w = await picked();
        w.leaveWindow();
        expect(w.selected()).toBe("");
        w.press("x");
        expect(w.model.text()).toBe(`Look ${w.mark}x here`);
        expect(w.images()).toEqual(["img1"]);
    });

    it("is not replaced by an image that is dropped, nor by one that is pasted", async () => {
        const w = await picked();
        w.drop([png("other.png")]);
        await w.kept(2);
        expect(marksOf(w.model.text())[0]).toBe(w.mark);
        expect(w.images()).toEqual(["img1", "img2"]);
        w.caretAt(w.model.text().indexOf(w.mark));
        w.press("ArrowRight");
        expect(w.selected()).toBe(w.mark);
        w.paste({ files: [png("third.png")] });
        await w.kept(3);
        expect(w.images().sort()).toEqual(["img1", "img2", "img3"]);
    });

    it("is not replaced by the picture of a page that comes late", async () => {
        let answer: (page: PageCapture) => void;
        const w = writing("", { capturePage: () => new Promise((resolve) => (answer = resolve)) });
        w.paste({ files: [png()] });
        await w.kept(1);
        w.type("/page");
        w.press("ArrowDown");
        w.press("Tab");
        await vi.waitFor(() => expect(answer).toBeDefined());
        const [mark] = marksOf(w.model.text());
        w.caretAt(mark.length);
        w.press("ArrowLeft");
        expect(w.selected()).toBe(mark);
        answer({ blob: png() });
        await w.kept(2);
        expect(w.images()).toEqual(["img1", "img2"]);
    });

    it("goes with a delete, which is how it is taken out", async () => {
        const w = await picked();
        w.press("Delete");
        expect(marksOf(w.model.text())).toEqual([]);
        expect(w.images()).toEqual([]);
    });

    it("opens no list over it for the word before it", async () => {
        const w = writing();
        w.type("see /pa");
        w.paste({ files: [png()] });
        await w.kept(1);
        w.caretAt("see /pa".length);
        w.press("ArrowRight");
        expect(isMark(w.selected())).toBe(true);
        expect(w.picker()).toBeNull();
    });
});

describe("Enter on a mark", () => {
    it("shows the image full size, and sends nothing", async () => {
        const w = await picked();
        w.press("Enter");
        expect(w.viewer()).toBe(w.mark);
        expect(w.texts()).toEqual([]);
        expect(w.model.text()).toBe(`Look ${w.mark} here`);
    });

    it("sends nothing while the key is still held down once the image was closed", async () => {
        const w = await picked();
        w.press("Enter");
        w.leaveWindow();
        w.view.one((element) => element.props.onClose != null && element.props.image != null).props.onClose();
        expect(w.viewer()).toBe("");
        w.press("Enter", { repeat: true });
        expect(w.texts()).toEqual([]);
        expect(w.model.text()).toBe(`Look ${w.mark} here`);
        w.press("Enter");
        expect(w.texts()).toEqual([`Look ${ImageSlot} here`]);
    });

    it("starts a line with Shift, beside the mark", async () => {
        const w = await picked();
        w.press("Enter", { shiftKey: true });
        expect(w.viewer()).toBe("");
        expect(w.model.text()).toBe(`Look ${w.mark}\n here`);
    });

    it("is what the preview says while the keyboard is on the mark, and a click while the pointer is", () => {
        const props = { n: 1, src: "blob:invented", name: "cart.png", inField: true, picked: true };
        const mark = runComponent(ImageMark, props, globalStore);
        const button = () => mark.one("image-mark").props;
        button().ref({});
        const byKey = () => mark.one((element) => element.type === MarkPreview).props.byKey;
        expect(byKey()).toBe(true);
        button().onPointerEnter();
        expect(byKey()).toBe(false);
        button().onPointerLeave();
        expect(byKey()).toBe(true);
        mark.unmount();
    });
});

describe("a full message that is refused while another image is added", () => {
    it("comes back whole, with the image that was added, and the field says what to take out before it sends", async () => {
        const w = writing();
        w.paste({ files: Array.from({ length: MaxImages }, () => png()) });
        await w.kept(MaxImages);
        w.press("Enter");
        expect(w.sent).toHaveLength(1);
        w.paste({ files: [png("eleventh.png")] });
        await w.kept(1);
        w.answers[0]({ result: "refused", reason: "working", message: "Claude Code is working." });
        await vi.waitFor(() => expect(w.notice()).not.toBeNull());
        expect(w.images()).toHaveLength(MaxImages + 1);
        const notice = () => w.view.one((element) => element.props.notice != null).props.notice;
        expect(notice()).toMatchObject({ reason: "working", images: MaxImages + 1 });

        w.caretAt(w.model.text().length);
        w.press("Enter");
        expect(w.sent).toHaveLength(1);
        expect(notice()).toMatchObject({ reason: "imagetoomany", images: MaxImages + 1 });
        expect(w.images()).toHaveLength(MaxImages + 1);
    });
});
