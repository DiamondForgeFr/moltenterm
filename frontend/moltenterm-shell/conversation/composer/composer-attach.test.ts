// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What the message field adds to a message besides its words (FR-CONV-003, AC-7 to AC-9, #3070): the images of the draft, the
// project's files an "@" names and the agent's commands a "/" names. The model runs on a fake wavesrv whose answers the test
// releases itself, and waits for what it expects by polling, never by sleeping, so nothing depends on how fast the machine is.
// The images are invented: a few bytes under a declared type.

import { globalStore } from "@/app/store/jotaiStore";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AttachDeps, AttachHost, AttachModel, AttachSaid, NoAttach, PageCapture, visibleOf } from "./composer-attach";
import { FilesResult, MaxImageBytes, MaxImages, SlashResult, StageResult } from "./composer-types";

const Png = [137, 80, 78, 71, 13, 10, 26, 10];
const png = (type = "image/png") => new Blob([new Uint8Array(Png)], { type });
const base64Of = (bytes: number[]) => Buffer.from(bytes).toString("base64");

type Deferred<T> = { promise: Promise<T>; resolve: (v: T) => void; reject: (e: Error) => void };
function deferred<T>(): Deferred<T> {
    const rtn = {} as Deferred<T>;
    rtn.promise = new Promise<T>((resolve, reject) => {
        rtn.resolve = resolve;
        rtn.reject = reject;
    });
    return rtn;
}

const staged = (n: number): StageResult => ({
    result: "staged",
    id: `img${n}`,
    mime: "image/png",
    bytes: 8,
    width: 2,
    height: 2,
});

function makeFixture(over: Partial<AttachDeps> = {}) {
    let draft = "";
    const said: AttachSaid[] = [];
    const sent: string[] = [];
    const dropped: string[][] = [];
    const fileAsks: string[] = [];
    let commandAsks = 0;
    let stageCount = 0;
    let filesOut = 0;
    let filesMax = 0;
    const deps: AttachDeps = {
        stage: async (data) => {
            sent.push(data);
            stageCount += 1;
            return staged(stageCount);
        },
        drop: async (ids) => {
            dropped.push(ids);
        },
        listFiles: async (query) => {
            fileAsks.push(query);
            return { result: "ok", files: [] };
        },
        listCommands: async () => {
            commandAsks += 1;
            return { result: "ok", commands: [] };
        },
        capturePage: async () => ({ blob: png() }),
        ...over,
    };
    const host: AttachHost = {
        deps,
        readDraft: () => draft,
        writeDraft: (text) => {
            draft = text;
        },
        say: (s) => {
            said.push(s);
        },
    };
    const model = new AttachModel(host);
    return {
        model,
        said,
        sent,
        dropped,
        fileAsks,
        commandAsks: () => commandAsks,
        draft: () => draft,
        setDraft: (text: string) => {
            draft = text;
        },
        images: () => globalStore.get(model.imagesAtom),
        staging: () => globalStore.get(model.stagingAtom),
        picker: () => globalStore.get(model.pickerAtom),
        caret: () => globalStore.get(model.caretAtom),
        viewer: () => globalStore.get(model.viewerAtom),
        filesInFlight: () => ({ now: filesOut, max: filesMax }),
        trackFiles: (deps: AttachDeps, answer: (query: string) => Promise<FilesResult>) => {
            deps.listFiles = async (query) => {
                filesOut += 1;
                filesMax = Math.max(filesMax, filesOut);
                fileAsks.push(query);
                try {
                    return await answer(query);
                } finally {
                    filesOut -= 1;
                }
            };
        },
        deps,
    };
}

beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
    vi.restoreAllMocks();
});

describe("the images of the draft", () => {
    it("sends wavesrv the bytes of a pasted image, and keeps its id with a thumbnail made from them", async () => {
        const fx = makeFixture();
        fx.model.addImagesFromGesture([png()]);
        expect(fx.model.keeping()).toBe(true);
        await vi.waitFor(() => expect(fx.images()).toHaveLength(1));
        expect(fx.sent).toEqual([base64Of(Png)]);
        const [image] = fx.images();
        expect(image).toMatchObject({ id: "img1", mime: "image/png", bytes: 8, width: 2, height: 2 });
        expect(image.url.startsWith("blob:")).toBe(true);
        expect(fx.model.keeping()).toBe(false);
        expect(fx.said).toEqual([]);
    });

    it("holds nothing but the id, the type, the size and the thumbnail of an image: no path, no name", async () => {
        const fx = makeFixture();
        fx.model.addImagesFromGesture([new File([new Uint8Array(Png)], "secret-name.png", { type: "image/png" })]);
        await vi.waitFor(() => expect(fx.images()).toHaveLength(1));
        expect(Object.keys(fx.images()[0]).sort()).toEqual(["bytes", "height", "id", "mime", "url", "width"]);
    });

    it("keeps the images in the order they were added, whichever copy wavesrv finishes first", async () => {
        const slow = deferred<StageResult>();
        let call = 0;
        const fx = makeFixture({
            stage: () => {
                call += 1;
                return call === 1 ? slow.promise : Promise.resolve(staged(2));
            },
        });
        fx.model.addImagesFromGesture([png(), png()]);
        await vi.waitFor(() => expect(call).toBe(1));
        expect(fx.staging()).toHaveLength(2);
        slow.resolve(staged(1));
        await vi.waitFor(() => expect(fx.images().map((i) => i.id)).toEqual(["img1", "img2"]));
        expect(fx.staging()).toEqual([]);
    });

    it("says why wavesrv refused an image, in its words, and adds nothing", async () => {
        const fx = makeFixture({
            stage: async () => ({
                result: "refused",
                reason: "notimage",
                message: "This is not a picture the agent can read.",
            }),
        });
        fx.model.addImagesFromGesture([png()]);
        await vi.waitFor(() => expect(fx.said).toHaveLength(1));
        expect(fx.said[0]).toMatchObject({ reason: "notimage", message: "This is not a picture the agent can read." });
        expect(fx.images()).toEqual([]);
        expect(fx.model.keeping()).toBe(false);
    });

    it("says it could not reach wavesrv when the call fails", async () => {
        const fx = makeFixture({
            stage: async () => {
                throw new Error("down");
            },
        });
        fx.model.addImagesFromGesture([png()]);
        await vi.waitFor(() => expect(fx.said).toHaveLength(1));
        expect(fx.said[0].localKey).toBe("conversation.composer.unreachable");
        expect(fx.images()).toEqual([]);
    });

    it("refuses an image over the size limit at once, with no call", () => {
        const fx = makeFixture();
        fx.model.addImagesFromGesture([new Blob([new Uint8Array(MaxImageBytes + 1)], { type: "image/png" })]);
        expect(fx.said.map((s) => s.reason)).toEqual(["toolarge"]);
        expect(fx.staging()).toEqual([]);
        expect(fx.sent).toEqual([]);
    });

    it("takes no more images than a message holds, counting those still being kept, and says so", async () => {
        const fx = makeFixture();
        fx.model.addImagesFromGesture(Array.from({ length: MaxImages + 2 }, () => png()));
        expect(fx.staging()).toHaveLength(MaxImages);
        expect(fx.said.map((s) => s.reason)).toEqual(["imagetoomany"]);
        await vi.waitFor(() => expect(fx.images()).toHaveLength(MaxImages));
        fx.model.addImagesFromGesture([png()]);
        expect(fx.said.map((s) => s.reason)).toEqual(["imagetoomany", "imagetoomany"]);
        expect(fx.staging()).toEqual([]);
        expect(fx.sent).toHaveLength(MaxImages);
    });

    it("turns away what says it is another kind of file, and lets wavesrv judge a file with no type by its bytes", async () => {
        const fx = makeFixture();
        fx.model.addImagesFromGesture([new Blob(["hello"], { type: "text/plain" })]);
        expect(fx.said.map((s) => s.reason)).toEqual(["imageonly"]);
        expect(fx.sent).toEqual([]);
        fx.model.addImagesFromGesture([png(""), new Blob(["x"], { type: "application/pdf" })]);
        await vi.waitFor(() => expect(fx.images()).toHaveLength(1));
        expect(fx.said.map((s) => s.reason)).toEqual(["imageonly", "imageonly"]);
        expect(fx.sent).toHaveLength(1);
    });

    it("takes an image out of the draft: its copy is dropped once, its thumbnail forgotten, its viewer closed", async () => {
        const revoke = vi.spyOn(URL, "revokeObjectURL");
        const fx = makeFixture();
        fx.model.addImagesFromGesture([png(), png()]);
        await vi.waitFor(() => expect(fx.images()).toHaveLength(2));
        const [first, second] = fx.images();
        fx.model.openViewer(first.id);
        expect(fx.viewer()).toBe(first.id);
        fx.model.removeImage(first.id);
        fx.model.removeImage(first.id);
        expect(fx.images()).toEqual([second]);
        expect(fx.viewer()).toBe("");
        expect(fx.dropped).toEqual([[first.id]]);
        expect(revoke).toHaveBeenCalledWith(first.url);
    });

    it("opens the viewer only for an image of the draft", async () => {
        const fx = makeFixture();
        fx.model.openViewer("nope");
        expect(fx.viewer()).toBe("");
        fx.model.addImagesFromGesture([png()]);
        await vi.waitFor(() => expect(fx.images()).toHaveLength(1));
        fx.model.openViewer(fx.images()[0].id);
        expect(fx.viewer()).toBe(fx.images()[0].id);
        fx.model.closeViewer();
        expect(fx.viewer()).toBe("");
    });

    it("gives a message's images up with it, and back before the ones added meanwhile when it is refused", async () => {
        const fx = makeFixture();
        fx.model.addImagesFromGesture([png(), png()]);
        await vi.waitFor(() => expect(fx.images()).toHaveLength(2));
        const taken = fx.model.takeImages();
        expect(fx.images()).toEqual([]);
        expect(fx.dropped).toEqual([]);
        fx.model.addImagesFromGesture([png()]);
        await vi.waitFor(() => expect(fx.images()).toHaveLength(1));
        const later = fx.images()[0];
        fx.model.restoreImages(taken);
        expect(fx.images().map((i) => i.id)).toEqual([...taken.map((i) => i.id), later.id]);
        expect(fx.dropped).toEqual([]);
    });

    it("drops the copies of the images the cap cuts off when they are given back", async () => {
        const fx = makeFixture();
        fx.model.addImagesFromGesture(Array.from({ length: MaxImages }, () => png()));
        await vi.waitFor(() => expect(fx.images()).toHaveLength(MaxImages));
        const taken = fx.model.takeImages();
        fx.model.addImagesFromGesture([png()]);
        await vi.waitFor(() => expect(fx.images()).toHaveLength(1));
        fx.model.restoreImages(taken);
        expect(fx.images()).toHaveLength(MaxImages);
        expect(fx.dropped).toHaveLength(1);
        expect(fx.dropped[0]).toHaveLength(1);
    });

    it("releases images: their copies are dropped in one call and their thumbnails forgotten", async () => {
        const revoke = vi.spyOn(URL, "revokeObjectURL");
        const fx = makeFixture();
        fx.model.addImagesFromGesture([png(), png()]);
        await vi.waitFor(() => expect(fx.images()).toHaveLength(2));
        const taken = fx.model.takeImages();
        fx.model.release(taken);
        expect(fx.dropped).toEqual([taken.map((i) => i.id)]);
        expect(revoke).toHaveBeenCalledTimes(2);
        fx.model.release([]);
        expect(fx.dropped).toHaveLength(1);
    });

    it("drops what it holds when it is disposed, and drops at once an image that was still being kept", async () => {
        const slow = deferred<StageResult>();
        let call = 0;
        const fx = makeFixture({
            stage: () => {
                call += 1;
                return call === 1 ? Promise.resolve(staged(1)) : slow.promise;
            },
        });
        fx.model.addImagesFromGesture([png()]);
        await vi.waitFor(() => expect(fx.images()).toHaveLength(1));
        fx.model.addImagesFromGesture([png()]);
        await vi.waitFor(() => expect(call).toBe(2));
        fx.model.dispose();
        expect(fx.dropped).toEqual([["img1"]]);
        expect(fx.images()).toEqual([]);
        slow.resolve(staged(2));
        await vi.waitFor(() => expect(fx.dropped).toEqual([["img1"], ["img2"]]));
        expect(fx.images()).toEqual([]);
    });

    it("never fails when the drop of a copy fails: the copy is swept later", async () => {
        const fx = makeFixture({
            drop: async () => {
                throw new Error("down");
            },
        });
        fx.model.addImagesFromGesture([png()]);
        await vi.waitFor(() => expect(fx.images()).toHaveLength(1));
        fx.model.removeImage(fx.images()[0].id);
        expect(fx.images()).toEqual([]);
    });
});

describe("a page of the browser panel", () => {
    it("is kept as an image, as a pasted one is", async () => {
        const fx = makeFixture();
        await fx.model.capturePageFromGesture();
        await vi.waitFor(() => expect(fx.images()).toHaveLength(1));
        expect(fx.sent).toHaveLength(1);
        expect(fx.images()[0].page).toBeUndefined();
    });

    it("keeps the name of the page it is the picture of, for the thumbnail, and sends wavesrv the bytes alone", async () => {
        const fx = makeFixture({ capturePage: async () => ({ blob: png(), name: "Staging dashboard" }) });
        await fx.model.capturePageFromGesture();
        await vi.waitFor(() => expect(fx.images()).toHaveLength(1));
        expect(fx.images()[0].page).toBe("Staging dashboard");
        expect(fx.sent).toHaveLength(1);
        expect(typeof fx.sent[0]).toBe("string");
        expect(fx.sent[0]).not.toContain("Staging");
        const taken = fx.model.takeImages();
        expect(taken[0].page).toBe("Staging dashboard");
        fx.model.restoreImages(taken);
        expect(fx.images()[0].page).toBe("Staging dashboard");
    });

    it("says no page is open, or that it could not be captured, and keeps nothing", async () => {
        let answer: PageCapture = { reason: "nopage" };
        const fx = makeFixture({ capturePage: async () => answer });
        await fx.model.capturePageFromGesture();
        expect(fx.said.map((s) => s.localKey)).toEqual(["conversation.composer.captureNone"]);
        answer = { reason: "failed" };
        await fx.model.capturePageFromGesture();
        expect(fx.said.map((s) => s.localKey)).toEqual([
            "conversation.composer.captureNone",
            "conversation.composer.captureFailed",
        ]);
        expect(fx.images()).toEqual([]);
        expect(fx.sent).toEqual([]);
    });

    it("says it could not be captured when the capture throws", async () => {
        const fx = makeFixture({
            capturePage: async () => {
                throw new Error("gone");
            },
        });
        await fx.model.capturePageFromGesture();
        expect(fx.said.map((s) => s.localKey)).toEqual(["conversation.composer.captureFailed"]);
    });

    it("asks for no capture once the message holds all the images it can", async () => {
        const capture = vi.fn(async (): Promise<PageCapture> => ({ blob: png() }));
        const fx = makeFixture({ capturePage: capture });
        fx.model.addImagesFromGesture(Array.from({ length: MaxImages }, () => png()));
        await fx.model.capturePageFromGesture();
        expect(capture).not.toHaveBeenCalled();
        expect(fx.said.map((s) => s.reason)).toEqual(["imagetoomany"]);
    });
});

describe("the list of the project's files", () => {
    const file = (path: string, extra: Record<string, unknown> = {}) => ({ path, ...extra });

    it("opens for an @, asks wavesrv for the typed name, and shows what it answers", async () => {
        const fx = makeFixture({
            listFiles: async (query) => {
                fx.fileAsks.push(query);
                return { result: "ok", files: [file("src/app.ts"), file("src/", { isdir: true })] };
            },
        });
        fx.setDraft("look at @app");
        fx.model.followCaretFromGesture("look at @app", 12);
        expect(fx.picker()).toMatchObject({ kind: "files", status: "loading" });
        await vi.waitFor(() => expect(fx.picker()?.status).toBe("ready"));
        expect(fx.fileAsks).toEqual(["app"]);
        expect(visibleOf(fx.picker()).map((e) => ("path" in e ? e.path : e.name))).toEqual(["src/app.ts"]);
    });

    it("never sends a character a search reads as a pattern, nor more than the last part of the path", async () => {
        const fx = makeFixture();
        fx.model.followCaretFromGesture("@src/a*b?", 9);
        await vi.waitFor(() => expect(fx.fileAsks).toEqual(["ab"]));
    });

    it("has one question out at a time and shows the answer to the newest, never to a word the writer left", async () => {
        const first = deferred<FilesResult>();
        const second = deferred<FilesResult>();
        const answers = [first, second];
        const fx = makeFixture();
        fx.trackFiles(fx.deps, () => answers.shift().promise);
        fx.model.followCaretFromGesture("@s", 2);
        fx.model.followCaretFromGesture("@sr", 3);
        fx.model.followCaretFromGesture("@src", 4);
        await vi.waitFor(() => expect(fx.fileAsks).toEqual(["s"]));
        first.resolve({ result: "ok", files: [{ path: "stale.txt" }] });
        await vi.waitFor(() => expect(fx.fileAsks).toEqual(["s", "src"]));
        second.resolve({ result: "ok", files: [{ path: "src/app.ts" }] });
        await vi.waitFor(() => expect(fx.picker()?.files.map((f) => f.path)).toEqual(["src/app.ts"]));
        expect(fx.filesInFlight().max).toBe(1);
        expect(fx.picker()?.status).toBe("ready");
    });

    it("asks nothing again for the same name, and keeps the highlighted row while the word is the same", async () => {
        const fx = makeFixture({
            listFiles: async (query) => {
                fx.fileAsks.push(query);
                return { result: "ok", files: [file("a/one.ts"), file("a/two.ts")] };
            },
        });
        fx.model.followCaretFromGesture("@a/", 3);
        await vi.waitFor(() => expect(fx.picker()?.status).toBe("ready"));
        fx.model.movePicker(1);
        fx.model.followCaretFromGesture("@a/", 3);
        expect(fx.picker()?.index).toBe(1);
        expect(fx.fileAsks).toEqual([""]);
        fx.model.followCaretFromGesture("@a/t", 4);
        expect(fx.picker()?.index).toBe(0);
        await vi.waitFor(() => expect(fx.fileAsks).toEqual(["", "t"]));
    });

    it("says why wavesrv refused, and shows no entry", async () => {
        const fx = makeFixture({
            listFiles: async () => ({
                result: "refused",
                reason: "outside",
                message: "That folder is outside the project.",
            }),
        });
        fx.model.followCaretFromGesture("@x", 2);
        await vi.waitFor(() => expect(fx.picker()?.status).toBe("refused"));
        expect(fx.picker()?.problem?.message).toBe("That folder is outside the project.");
        expect(visibleOf(fx.picker())).toEqual([]);
    });

    it("shows a failed call as a refusal, and asks again when the writer types on", async () => {
        let fail = true;
        const fx = makeFixture({
            listFiles: async (query) => {
                fx.fileAsks.push(query);
                if (fail) {
                    throw new Error("down");
                }
                return { result: "ok", files: [file("ok.txt")] };
            },
        });
        fx.model.followCaretFromGesture("@o", 2);
        await vi.waitFor(() => expect(fx.picker()?.status).toBe("refused"));
        fail = false;
        fx.model.followCaretFromGesture("@ok", 3);
        await vi.waitFor(() => expect(fx.picker()?.status).toBe("ready"));
        expect(fx.fileAsks).toEqual(["o", "ok"]);
    });

    it("closes when the caret leaves the word, and Escape keeps it closed for that word only", async () => {
        const fx = makeFixture();
        fx.model.followCaretFromGesture("see @sr", 7);
        await vi.waitFor(() => expect(fx.picker()?.status).toBe("ready"));
        fx.model.dismissPicker();
        expect(fx.picker()).toBeNull();
        fx.model.followCaretFromGesture("see @src", 8);
        expect(fx.picker()).toBeNull();
        fx.model.followCaretFromGesture("see @src ", 9);
        expect(fx.picker()).toBeNull();
        fx.model.followCaretFromGesture("see @src @a", 11);
        expect(fx.picker()).toMatchObject({ kind: "files" });
        fx.model.followCaretFromGesture("see @src @a ", 12);
        expect(fx.picker()).toBeNull();
    });

    it("opens again for the same word after it was closed because the field lost the keyboard", async () => {
        const fx = makeFixture();
        fx.model.followCaretFromGesture("@a", 2);
        await vi.waitFor(() => expect(fx.picker()?.status).toBe("ready"));
        fx.model.closePicker();
        expect(fx.picker()).toBeNull();
        fx.model.followCaretFromGesture("@a", 2);
        expect(fx.picker()).toMatchObject({ kind: "files" });
    });

    it("writes the chosen file as an @ and its relative path, with a space after it, and asks for the caret there", async () => {
        const fx = makeFixture({
            listFiles: async () => ({ result: "ok", files: [file("src/app.ts"), file("src/lib/", { isdir: true })] }),
        });
        fx.setDraft("look at @sr");
        fx.model.followCaretFromGesture("look at @sr", 11);
        await vi.waitFor(() => expect(fx.picker()?.status).toBe("ready"));
        expect(fx.model.chooseFromPicker(0)).toBe(true);
        expect(fx.draft()).toBe("look at @src/app.ts ");
        expect(fx.caret()).toEqual({ pos: 20, text: "look at @src/app.ts " });
        expect(fx.picker()).toBeNull();
        fx.model.clearCaret();
        expect(fx.caret()).toBeNull();
    });

    it("writes a folder with its slash, and a mention in the middle of a text keeps what follows", async () => {
        const fx = makeFixture({
            listFiles: async () => ({ result: "ok", files: [file("src/lib/", { isdir: true })] }),
        });
        fx.setDraft("see @sr please");
        fx.model.followCaretFromGesture("see @sr please", 7);
        await vi.waitFor(() => expect(fx.picker()?.status).toBe("ready"));
        fx.model.chooseFromPicker();
        expect(fx.draft()).toBe("see @src/lib/ please");
    });

    it("never chooses a file the agent cannot take in a mention, and says no more than the list does", async () => {
        const fx = makeFixture({
            listFiles: async () => ({
                result: "ok",
                files: [file("my file.txt", { reason: "name" }), file("link.txt", { reason: "link" })],
            }),
        });
        fx.setDraft("@");
        fx.model.followCaretFromGesture("@", 1);
        await vi.waitFor(() => expect(fx.picker()?.status).toBe("ready"));
        expect(visibleOf(fx.picker())).toHaveLength(2);
        expect(fx.model.chooseFromPicker(0)).toBe(false);
        expect(fx.model.chooseFromPicker(1)).toBe(false);
        expect(fx.model.pickerTakesEnter()).toBe(false);
        expect(fx.model.pickerTakesTab()).toBe(false);
        expect(fx.draft()).toBe("@");
        expect(fx.picker()).not.toBeNull();
    });

    it("chooses nothing when the word is no longer where the list was opened", async () => {
        const fx = makeFixture({ listFiles: async () => ({ result: "ok", files: [file("a.txt")] }) });
        fx.setDraft("@a");
        fx.model.followCaretFromGesture("@a", 2);
        await vi.waitFor(() => expect(fx.picker()?.status).toBe("ready"));
        fx.setDraft("changed");
        expect(fx.model.chooseFromPicker(0)).toBe(false);
        expect(fx.draft()).toBe("changed");
        expect(fx.picker()).toBeNull();
    });

    it("moves the highlighted row round the list, and only to a row that exists", async () => {
        const fx = makeFixture({
            listFiles: async () => ({ result: "ok", files: [file("a"), file("b"), file("c")] }),
        });
        fx.model.followCaretFromGesture("@", 1);
        await vi.waitFor(() => expect(fx.picker()?.status).toBe("ready"));
        fx.model.movePicker(-1);
        expect(fx.picker()?.index).toBe(2);
        fx.model.movePicker(1);
        expect(fx.picker()?.index).toBe(0);
        fx.model.pointPicker(1);
        expect(fx.picker()?.index).toBe(1);
        fx.model.pointPicker(9);
        expect(fx.picker()?.index).toBe(1);
    });

    it("opens from the menu's Project file: an @ after what is written, with a space when there is none", () => {
        const fx = makeFixture();
        fx.setDraft("look at");
        fx.model.openFilesFromGesture();
        expect(fx.draft()).toBe("look at @");
        expect(fx.caret()).toEqual({ pos: 9, text: "look at @" });
        expect(fx.picker()).toMatchObject({ kind: "files", status: "loading" });
    });

    it("ignores an answer that arrives after the model is disposed", async () => {
        const late = deferred<FilesResult>();
        let answered = false;
        const fx = makeFixture({
            listFiles: async () => {
                const rtn = await late.promise;
                answered = true;
                return rtn;
            },
        });
        fx.model.followCaretFromGesture("@a", 2);
        fx.model.dispose();
        expect(fx.picker()).toBeNull();
        late.resolve({ result: "ok", files: [file("a.txt")] });
        await vi.waitFor(() => expect(answered).toBe(true));
        for (let i = 0; i < 12; i++) {
            await Promise.resolve();
        }
        expect(fx.picker()).toBeNull();
    });
});

describe("the list of the agent's commands", () => {
    const commands: SlashResult = {
        result: "ok",
        commands: [
            { name: "/clear", source: "builtin" },
            { name: "/model", source: "builtin", opens: "menu" },
            { name: "/deploy", source: "command", scope: "project", description: "Ship the build" },
        ],
    };

    it("opens for a slash that starts the draft, asks wavesrv once, and narrows as the writer types", async () => {
        let asks = 0;
        const fx = makeFixture({
            listCommands: async () => {
                asks += 1;
                return commands;
            },
        });
        fx.setDraft("/");
        fx.model.followCaretFromGesture("/", 1);
        await vi.waitFor(() => expect(fx.picker()?.status).toBe("ready"));
        expect(visibleOf(fx.picker())).toHaveLength(3);
        fx.model.followCaretFromGesture("/dep", 4);
        expect(visibleOf(fx.picker()).map((e) => ("name" in e ? e.name : ""))).toEqual(["/deploy"]);
        expect(asks).toBe(1);
        expect(fx.fileAsks).toEqual([]);
    });

    it("writes the chosen command with a space after it, for its arguments", async () => {
        const fx = makeFixture({ listCommands: async () => commands });
        fx.setDraft("/de");
        fx.model.followCaretFromGesture("/de", 3);
        await vi.waitFor(() => expect(fx.picker()?.status).toBe("ready"));
        expect(fx.model.chooseFromPicker()).toBe(true);
        expect(fx.draft()).toBe("/deploy ");
        expect(fx.caret()).toEqual({ pos: 8, text: "/deploy " });
    });

    it("lets Enter send a command typed out whole, and takes Enter and Tab to complete one that is not", async () => {
        const fx = makeFixture({ listCommands: async () => commands });
        fx.setDraft("/clear");
        fx.model.followCaretFromGesture("/clear", 6);
        await vi.waitFor(() => expect(fx.picker()?.status).toBe("ready"));
        expect(fx.model.pickerTakesEnter()).toBe(false);
        expect(fx.model.pickerTakesTab()).toBe(true);
        fx.setDraft("/cl");
        fx.model.followCaretFromGesture("/cl", 3);
        expect(fx.model.pickerTakesEnter()).toBe(true);
        fx.setDraft("/zz");
        fx.model.followCaretFromGesture("/zz", 3);
        expect(fx.model.pickerTakesEnter()).toBe(false);
        expect(fx.model.pickerTakesTab()).toBe(false);
    });

    it("says why wavesrv refused the list, and closes with the slash", async () => {
        const fx = makeFixture({
            listCommands: async () => ({
                result: "refused",
                reason: "noagent",
                message: "Claude Code no longer runs here.",
            }),
        });
        fx.model.followCaretFromGesture("/", 1);
        await vi.waitFor(() => expect(fx.picker()?.status).toBe("refused"));
        expect(fx.picker()?.problem?.message).toBe("Claude Code no longer runs here.");
        fx.model.followCaretFromGesture("", 0);
        expect(fx.picker()).toBeNull();
    });
});

describe("a window without the attachments", () => {
    it("stages nothing, lists nothing and captures nothing: every call says it is not available", async () => {
        expect(await NoAttach.stage("AAAA")).toMatchObject({ result: "refused" });
        expect(await NoAttach.listFiles("a")).toMatchObject({ result: "refused" });
        expect(await NoAttach.listCommands()).toMatchObject({ result: "refused" });
        expect(await NoAttach.capturePage()).toEqual({ reason: "nopage" });
        await expect(NoAttach.drop(["x"])).resolves.toBeUndefined();
    });
});
