// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// #2899 independent review of slices 3 and 4: what the reviewer found, and what is true now. Fake engine and fake clipboard
// only. The reviewer's proofs asserted the faulty behaviour on 5f4fde18c (a cut moved twice by two panels, a cut that another
// window pasted as an older copy); the expectations are turned round here.

import { globalStore } from "@/app/store/jotaiStore";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TransferClipboard } from "./transfer-clipboard";
import { Archive, Demo, file, makeClipboard, makeEngine } from "./transfer-test-kit";
import { FileTransfer } from "./use-file-transfer";

const made: FileTransfer[] = [];

afterEach(() => {
    for (const transfer of made.splice(0)) {
        transfer.endAll();
    }
});

const noticeKey = (transfer: FileTransfer) => globalStore.get(transfer.noticeAtom)?.key;

function makePanel(
    name: string,
    folderPath: string,
    engine: ReturnType<typeof makeEngine>,
    clip: ReturnType<typeof makeClipboard>,
    clipboard: TransferClipboard
) {
    const transfer = new FileTransfer(
        { check: engine.check, transfer: engine.transfer, cancel: engine.cancel, clip: clip.io },
        { panel: name, scope: () => null, refresh: vi.fn() },
        clipboard
    );
    transfer.listing = () => ({ conn: "", current: true });
    transfer.folder = () => folderPath;
    made.push(transfer);
    return transfer;
}

const names = (engine: ReturnType<typeof makeEngine>) =>
    engine.writes.map((data) => [data.srcuri.split("/").pop(), data.move === true, data.onclash ?? ""]);

describe("review: one cut, two panels", () => {
    it("moves the cut once when a second panel pastes it while the first one asks its question", async () => {
        const clip = makeClipboard();
        const clipboard = new TransferClipboard();
        const source = makePanel("source", Demo, makeEngine(), clip, clipboard);
        // Panel A shows a folder that holds a.md already: its paste asks the clash question.
        const aEngine = makeEngine({ taken: ["a.md"] });
        const a = makePanel("panel-a", Archive, aEngine, clip, clipboard);
        const bEngine = makeEngine();
        const b = makePanel("panel-b", "~/work/other", bEngine, clip, clipboard);

        await source.cut([file("a.md")]);
        await a.paste();
        expect(a.state.phase).toBe("asking");

        // While A asks, the developer pastes the same cut in panel B: B finds it taken, writes nothing and says so.
        await b.paste();
        await b.settled;
        expect(names(bEngine)).toEqual([]);
        expect(b.state.phase).toBe("idle");
        expect(noticeKey(b)).toBe("moving");
        expect(clipboard.record?.taken).toBe(true);

        // Then A's question is answered: A moves it, once, with Replace.
        a.answerClash("replace");
        await a.settled;
        expect(names(aEngine)).toEqual([["a.md", true, "replace"]]);

        // The cut is spent: a third panel has nothing to move, and nothing to copy either, the system clipboard still
        // naming the file that is gone.
        expect(clipboard.record).toBeNull();
        const cEngine = makeEngine();
        const c = makePanel("panel-c", "~/work/third", cEngine, clip, clipboard);
        await c.paste();
        await c.settled;
        expect(names(cEngine)).toEqual([]);
        expect(noticeKey(c)).toBe("nothingToPaste");
    });

    it("gives the cut back when A is answered Stay, so that B moves it once", async () => {
        const clip = makeClipboard();
        const clipboard = new TransferClipboard();
        const source = makePanel("source", Demo, makeEngine(), clip, clipboard);
        const aEngine = makeEngine({ taken: ["a.md"] });
        const a = makePanel("panel-a", Archive, aEngine, clip, clipboard);
        const bEngine = makeEngine();
        const b = makePanel("panel-b", "~/work/other", bEngine, clip, clipboard);

        await source.cut([file("a.md")]);
        await a.paste();
        expect(a.state.phase).toBe("asking");

        a.cancelQuestion();
        expect(a.state.phase).toBe("idle");
        expect(names(aEngine)).toEqual([]);
        expect(clipboard.record?.mode).toBe("cut");
        expect(clipboard.record?.taken).toBe(false);

        await b.paste();
        await b.settled;
        expect(names(bEngine)).toEqual([["a.md", true, ""]]);
        expect(clipboard.record).toBeNull();
    });

    it("keeps the cut waiting when the move did not write the file, and gives it to the next paste only", async () => {
        const clip = makeClipboard();
        const clipboard = new TransferClipboard();
        const source = makePanel("source", Demo, makeEngine(), clip, clipboard);
        const aEngine = makeEngine({ taken: ["a.md"], answers: { "a.md": { status: "error", code: "missing" } } });
        const a = makePanel("panel-a", Archive, aEngine, clip, clipboard);

        await source.cut([file("a.md")]);
        await a.paste();
        a.answerClash("replace");
        await a.settled;
        expect(names(aEngine)).toEqual([["a.md", true, "replace"]]);
        expect(clipboard.record?.mode).toBe("cut");
        expect(clipboard.record?.taken).toBe(false);
        expect(clipboard.record?.entries.map((entry) => entry.name)).toEqual(["a.md"]);

        const cEngine = makeEngine();
        const c = makePanel("panel-c", "~/work/third", cEngine, clip, clipboard);
        await c.paste();
        await c.settled;
        expect(names(cEngine)).toEqual([["a.md", true, ""]]);
    });

    it("does not give back a cut that a newer copy replaced while the paste was asking", async () => {
        const clip = makeClipboard();
        const clipboard = new TransferClipboard();
        const source = makePanel("source", Demo, makeEngine(), clip, clipboard);
        const aEngine = makeEngine({ taken: ["a.md"] });
        const a = makePanel("panel-a", Archive, aEngine, clip, clipboard);

        await source.cut([file("a.md")]);
        await a.paste();
        expect(a.state.phase).toBe("asking");

        await source.copy([file("z.md")], false);
        a.cancelQuestion();
        expect(clipboard.record?.mode).toBe("copy");
        expect(clipboard.record?.entries.map((entry) => entry.name)).toEqual(["z.md"]);
    });
});

describe("review: a cut and another window", () => {
    it("is pasted as a copy of the cut's files in another window, never as an older copy", async () => {
        // One system clipboard, two windows: each window has its own record (TransferClipboard is per renderer).
        const clip = makeClipboard();
        const windowOne = new TransferClipboard();
        const windowTwo = new TransferClipboard();
        const source = makePanel("source", Demo, makeEngine(), clip, windowOne);
        const destEngine = makeEngine();
        const dest = makePanel("dest", Archive, destEngine, clip, windowTwo);

        // The developer copies a.md, then cuts b.md: the cut is the last gesture.
        await source.copy([file("a.md")], false);
        await source.cut([file("b.md")]);
        expect(windowOne.record?.mode).toBe("cut");
        expect(windowOne.record?.onSystem).toBe(true);

        // A paste in the other window copies b.md: it is the one that was cut, and it is not moved from there.
        await dest.paste();
        await dest.settled;
        expect(names(destEngine)).toEqual([["b.md", false, ""]]);
    });

    it("moves the cut in the window that cut it, and Escape leaves the system clipboard as it is", async () => {
        const clip = makeClipboard();
        const clipboard = new TransferClipboard();
        const source = makePanel("source", Demo, makeEngine(), clip, clipboard);
        const destEngine = makeEngine();
        const dest = makePanel("dest", Archive, destEngine, clip, clipboard);

        await source.cut([file("b.md")]);
        expect(clip.state.files).toEqual([`${Demo}/b.md`]);
        const marker = clip.state.marker;
        expect(source.cancelCut()).toBe(true);
        expect(clipboard.record).toBeNull();
        expect(clip.state.marker).toBe(marker);
        expect(clip.state.files).toEqual([`${Demo}/b.md`]);

        // Cut again, and paste here: the file moves.
        await source.cut([file("b.md")]);
        await dest.paste();
        await dest.settled;
        expect(names(destEngine)).toEqual([["b.md", true, ""]]);
    });

    it("keeps a cut of this window only where the clipboard cannot carry the files", async () => {
        const clip = makeClipboard();
        clip.io.copyFiles = vi.fn(async () => ({ result: "unsupported" as const, marker: "" }));
        const clipboard = new TransferClipboard();
        const source = makePanel("source", Demo, makeEngine(), clip, clipboard);
        await source.cut([file("b.md")]);
        expect(clipboard.record?.mode).toBe("cut");
        expect(clipboard.record?.onSystem).toBe(false);
        expect(clip.io.readFiles).toHaveBeenCalled();
    });
});

// Second read: each tab view is a renderer with its own record, and the system clipboard is the only thing they share. A cut
// and a later copy of the same list must not be the same marker, or the old cut moves (the main process gives a marker per
// write: emain/moltenterm-file-clipboard.ts). These two pass on the fake clipboard of the kit, whose markers are per write:
// what failed first is the marker itself (emain/moltenterm-file-clipboard-files.test.ts).
describe("review 2: two views, one system clipboard", () => {
    it("pastes as a copy the list that another view copied after this view cut it", async () => {
        const clip = makeClipboard();
        const view1 = new TransferClipboard();
        const view2 = new TransferClipboard();
        const cutter = makePanel("view-1", Demo, makeEngine(), clip, view1);
        const copier = makePanel("view-2", Demo, makeEngine(), clip, view2);
        const destEngine = makeEngine();
        const dest = makePanel("view-1-dest", Archive, destEngine, clip, view1);

        await cutter.cut([file("a.md")]);
        await copier.copy([file("a.md")], false);
        await dest.paste();
        await dest.settled;
        expect(names(destEngine)).toEqual([["a.md", false, ""]]);
    });

    it("pastes a fresh copy of the very list that this view moved, from another view", async () => {
        const clip = makeClipboard();
        const view1 = new TransferClipboard();
        const view2 = new TransferClipboard();
        const cutter = makePanel("view-1", Demo, makeEngine(), clip, view1);
        const copier = makePanel("view-2", Demo, makeEngine(), clip, view2);
        const firstEngine = makeEngine();
        const first = makePanel("view-1-first", Archive, firstEngine, clip, view1);
        const secondEngine = makeEngine();
        const second = makePanel("view-1-second", "~/work/other", secondEngine, clip, view1);

        await cutter.cut([file("a.md")]);
        await first.paste();
        await first.settled;
        expect(names(firstEngine)).toEqual([["a.md", true, ""]]);

        await copier.copy([file("a.md")], false);
        await second.paste();
        await second.settled;
        expect(noticeKey(second)).not.toBe("nothingToPaste");
        expect(names(secondEngine)).toEqual([["a.md", false, ""]]);
    });
});
