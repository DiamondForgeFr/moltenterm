// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What the panel holds of copy, cut, paste and drag (FR-FILE-006 AC-8, AC-9, AC-11, AC-12, TC-FILE-008): the clipboard's
// record, the questions before any write, the answers, the run, Stop and the report. The controller is the one the panel's
// model holds and is driven by calls: no React, a fake engine and a fake system clipboard (transfer-test-kit.ts), so every
// call of `transfer` is a write a test can count. Where a clock matters (how long Stop waits for an entry) the timers are
// fake, so no test waits for real time.

import { globalStore } from "@/app/store/jotaiStore";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SelectionEntry } from "./selection";
import { TransferClipboard } from "./transfer-clipboard";
import {
    Archive,
    Demo,
    file,
    folder,
    makeClipboard,
    makeEngine,
    makeGate,
    type EngineScript,
} from "./transfer-test-kit";
import {
    attachFileTransfer,
    coversListing,
    FileTransfer,
    NoticeMs,
    type TransferDrag,
    type TransferNotice,
} from "./use-file-transfer";

type Scope = { root: string; name: string; level: string } | null;

type PanelOptions = {
    engine?: ReturnType<typeof makeEngine>;
    clip?: ReturnType<typeof makeClipboard>;
    clipboard?: TransferClipboard;
    panel?: string;
    folder?: string;
    conn?: string;
    scope?: Scope;
    graceMs?: number;
};

const made: FileTransfer[] = [];

// A panel: its controller, what it asks of the engine and what its own listing shows.
function makePanel(options: PanelOptions = {}) {
    const engine = options.engine ?? makeEngine();
    const clip = options.clip ?? makeClipboard();
    const clipboard = options.clipboard ?? new TransferClipboard();
    const refresh = vi.fn();
    const closedRun = vi.fn();
    const shown = {
        folder: options.folder ?? Demo,
        conn: options.conn ?? "",
        current: true,
        scope: options.scope ?? null,
    };
    const transfer = new FileTransfer(
        {
            check: engine.check,
            transfer: engine.transfer,
            cancel: engine.cancel,
            closedRun,
            clip: clip.io,
        },
        { panel: options.panel ?? "panel-1", scope: () => shown.scope, refresh },
        clipboard,
        options.graceMs
    );
    transfer.listing = () => ({ conn: shown.conn, current: shown.current });
    transfer.folder = () => shown.folder;
    made.push(transfer);
    return { transfer, engine, clip, clipboard, refresh, closedRun, shown };
}

afterEach(() => {
    for (const transfer of made.splice(0)) {
        transfer.endAll();
    }
    vi.useRealTimers();
});

function noticeOf(transfer: FileTransfer): TransferNotice {
    return globalStore.get(transfer.noticeAtom);
}

function pillsOf(transfer: FileTransfer): string[] {
    return transfer
        .pills((atom) => globalStore.get(atom))
        .flatMap((pill) => (pill.elemtype === "pill" ? [pill.text] : []));
}

function askedStep(transfer: FileTransfer): string {
    const state = transfer.state;
    return state.phase === "asking" ? state.step : state.phase;
}

function writtenNames(engine: ReturnType<typeof makeEngine>): string[] {
    return engine.writes.map((data) => data.srcuri.split("/").pop());
}

const Project: Scope = { root: "~/work/demo", name: "demo", level: "project" };

async function pasteInto(panel: ReturnType<typeof makePanel>, folderPath: string) {
    panel.shown.folder = folderPath;
    await panel.transfer.paste();
    await panel.transfer.settled;
}

describe("a copy", () => {
    it("puts every selected entry on the system clipboard as files, in one call, and keeps them for a paste in the app", async () => {
        const panel = makePanel();
        const entries = [file("a.md"), folder("drafts"), file("c.md")];
        expect(await panel.transfer.copy(entries, true)).toBe("copied");
        expect(panel.clip.io.copyFiles).toHaveBeenCalledTimes(1);
        expect(panel.clip.io.copyFiles).toHaveBeenCalledWith([`${Demo}/a.md`, `${Demo}/drafts`, `${Demo}/c.md`]);
        expect(panel.clipboard.record?.mode).toBe("copy");
        expect(panel.clipboard.record?.entries.map((entry) => entry.name)).toEqual(["a.md", "drafts", "c.md"]);
        expect(noticeOf(panel.transfer)).toEqual({ key: "copied", tone: "neutral", count: 3 });
    });

    it("writes nothing to a folder: no check, no call of the engine", async () => {
        const panel = makePanel();
        await panel.transfer.copy([file("a.md"), file("b.md")], false);
        expect(panel.engine.check).not.toHaveBeenCalled();
        expect(panel.engine.transfer).not.toHaveBeenCalled();
        expect(panel.refresh).not.toHaveBeenCalled();
        expect(noticeOf(panel.transfer)).toBeNull();
    });

    it("says what the platform cannot do, and still pastes inside the app", async () => {
        const clip = makeClipboard();
        vi.mocked(clip.io.copyFiles).mockResolvedValueOnce({ result: "unsupported", marker: "" });
        const panel = makePanel({ clip });
        expect(await panel.transfer.copy([file("a.md")], true)).toBe("platform");
        expect(noticeOf(panel.transfer)).toEqual({ key: "copiedPlatform", tone: "warning", count: undefined });
        await pasteInto(panel, Archive);
        expect(writtenNames(panel.engine)).toEqual(["a.md"]);
    });

    it("says what a connection cannot do, never puts its entries on the system clipboard, and still pastes inside the app", async () => {
        const panel = makePanel({ conn: "dev-box" });
        expect(await panel.transfer.copy([file("a.md")], true)).toBe("connection");
        expect(panel.clip.io.copyFiles).not.toHaveBeenCalled();
        expect(noticeOf(panel.transfer)?.key).toBe("copiedConnection");
        expect(panel.clipboard.record?.conn).toBe("dev-box");
        await pasteInto(panel, Archive);
        expect(writtenNames(panel.engine)).toEqual(["a.md"]);
        expect(panel.engine.writes[0].srcuri).toBe("wsh://dev-box/~/work/demo/a.md");
    });

    it("says it could not, and keeps the previous copy as it was", async () => {
        const clip = makeClipboard();
        const panel = makePanel({ clip });
        await panel.transfer.copy([file("a.md")], false);
        const before = panel.clipboard.record;
        vi.mocked(clip.io.copyFiles).mockResolvedValueOnce({ result: "failed", marker: "" });
        expect(await panel.transfer.copy([file("b.md")], true)).toBe("failed");
        expect(noticeOf(panel.transfer)).toEqual({ key: "copyFailed", tone: "danger", count: undefined });
        expect(panel.clipboard.record).toBe(before);
        vi.mocked(clip.io.copyFiles).mockRejectedValueOnce(new Error("refused"));
        const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
        expect(await panel.transfer.copy([file("c.md")], false)).toBe("failed");
        expect(panel.clipboard.record).toBe(before);
        quiet.mockRestore();
    });

    it("does nothing for no entry, for a listing that is not the one shown, and while the panel is held", async () => {
        const panel = makePanel();
        expect(await panel.transfer.copy([], true)).toBeNull();
        panel.shown.current = false;
        expect(await panel.transfer.copy([file("a.md")], true)).toBeNull();
        panel.shown.current = true;
        panel.transfer.held = () => true;
        expect(await panel.transfer.copy([file("a.md")], true)).toBeNull();
        expect(panel.clip.io.copyFiles).not.toHaveBeenCalled();
        expect(panel.clipboard.record).toBeNull();
    });
});

describe("a cut", () => {
    it("writes nothing to a folder: no call to the engine, and the entries go on the system clipboard as a copy's do", async () => {
        const panel = makePanel();
        expect(await panel.transfer.cut([file("a.md"), file("b.md")])).toBe(true);
        expect(panel.clip.io.copyFiles).toHaveBeenCalledTimes(1);
        expect(panel.clip.io.copyFiles).toHaveBeenCalledWith([`${Demo}/a.md`, `${Demo}/b.md`]);
        expect(panel.engine.check).not.toHaveBeenCalled();
        expect(panel.engine.transfer).not.toHaveBeenCalled();
        expect(panel.refresh).not.toHaveBeenCalled();
        expect(panel.clipboard.record?.mode).toBe("cut");
        expect(panel.clipboard.record?.onSystem).toBe(true);
        expect(panel.clipboard.record?.marker).toBe(panel.clip.state.marker);
        expect(pillsOf(panel.transfer)).toEqual(["2 to move"]);
    });

    it("leaves what is on a connection off the system clipboard, and keeps it for a paste of this window", async () => {
        const panel = makePanel({ conn: "dev-box" });
        expect(await panel.transfer.cut([file("a.md")])).toBe(true);
        expect(panel.clip.io.copyFiles).not.toHaveBeenCalled();
        expect(panel.clipboard.record?.mode).toBe("cut");
        expect(panel.clipboard.record?.onSystem).toBe(false);
        await pasteInto(panel, Archive);
        expect(panel.engine.writes.map((data) => data.move)).toEqual([true]);
    });

    it("stays a cut of this window when the system clipboard refuses the files, and moves them there", async () => {
        const clip = makeClipboard();
        vi.mocked(clip.io.copyFiles).mockResolvedValueOnce({ result: "failed", marker: "" });
        const panel = makePanel({ clip });
        expect(await panel.transfer.cut([file("a.md")])).toBe(true);
        expect(panel.clipboard.record?.mode).toBe("cut");
        expect(panel.clipboard.record?.onSystem).toBe(false);
        await pasteInto(panel, Archive);
        expect(panel.engine.writes.map((data) => data.move)).toEqual([true]);
        // Nothing of what was there before is pasted afterwards: the cut left no spent clipboard of its own.
        expect(panel.clipboard.spentMarker).toBe("");
        const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
        vi.mocked(clip.io.copyFiles).mockRejectedValueOnce(new Error("refused"));
        expect(await panel.transfer.cut([file("b.md")])).toBe(true);
        expect(panel.clipboard.record?.entries.map((entry) => entry.name)).toEqual(["b.md"]);
        quiet.mockRestore();
    });

    it("leaves its files on the system clipboard for another application to copy, and Escape leaves them there", async () => {
        const panel = makePanel();
        await panel.transfer.cut([file("a.md"), file("b.md")]);
        expect(panel.clip.state.files).toEqual([`${Demo}/a.md`, `${Demo}/b.md`]);
        // Escape cancels the cut and leaves the clipboard as it is.
        const marker = panel.clip.state.marker;
        expect(panel.transfer.cancelCut()).toBe(true);
        expect(panel.clip.state.marker).toBe(marker);
        expect(panel.clip.state.files).toEqual([`${Demo}/a.md`, `${Demo}/b.md`]);
    });

    it("is cancelled by Escape from the panel that holds it, and from a panel that shows what it holds", async () => {
        const clipboard = new TransferClipboard();
        const clip = makeClipboard();
        const owner = makePanel({ clipboard, clip, panel: "owner" });
        const other = makePanel({ clipboard, clip, panel: "other", folder: Archive });
        await owner.transfer.cut([file("a.md")]);
        expect(other.transfer.cancelCut([`${Archive}/x.md`])).toBe(false);
        expect(clipboard.record?.mode).toBe("cut");
        expect(other.transfer.cancelCut([`${Demo}/a.md`])).toBe(true);
        expect(clipboard.record).toBeNull();
        await owner.transfer.cut([file("a.md")]);
        expect(owner.transfer.cancelCut()).toBe(true);
        expect(owner.transfer.cancelCut()).toBe(false);
    });

    it("is replaced by another copy or cut, and the pill follows what waits", async () => {
        const panel = makePanel();
        await panel.transfer.cut([file("a.md")]);
        await panel.transfer.copy([file("b.md")], false);
        expect(panel.clipboard.record?.mode).toBe("copy");
        expect(pillsOf(panel.transfer)).toEqual([]);
        await panel.transfer.cut([file("a.md"), file("c.md")]);
        expect(pillsOf(panel.transfer)).toEqual(["2 to move"]);
    });

    it("gives the header a pill that folds to its mark and says its words whole in its tip (#2899)", async () => {
        const panel = makePanel();
        await panel.transfer.cut([file("a.md"), file("b.md")]);
        const cutPill = panel.transfer.pills((atom) => globalStore.get(atom)).find((pill) => pill.elemtype === "pill");
        expect(cutPill).toMatchObject({ text: "2 to move", className: "mt-pill-folds", icon: "scissors" });
        expect(cutPill.elemtype === "pill" && cutPill.title).toBe(
            "2 to move. Paste in a folder of a file panel to move them. Esc cancels."
        );

        await panel.transfer.copy([file("a.md"), file("b.md"), file("c.md")], true);
        const pills = panel.transfer.pills((atom) => globalStore.get(atom));
        const noticePill = pills.find((pill) => pill.elemtype === "pill" && pill.text === "3 copied");
        expect(noticePill).toMatchObject({ className: "mt-pill-folds", title: "3 copied", icon: "check" });
    });

    it("shows its pill in the panel that cut, and in no other", async () => {
        const clipboard = new TransferClipboard();
        const clip = makeClipboard();
        const owner = makePanel({ clipboard, clip, panel: "owner" });
        const other = makePanel({ clipboard, clip, panel: "other" });
        await owner.transfer.cut([file("a.md")]);
        expect(pillsOf(owner.transfer)).toEqual(["1 to move"]);
        expect(pillsOf(other.transfer)).toEqual([]);
    });

    it("does not wait for the entries that the folder no longer holds", async () => {
        const panel = makePanel();
        await panel.transfer.cut([file("a.md"), file("b.md")]);
        panel.transfer.seen({ conn: "", dir: Archive, paths: [] });
        expect(panel.clipboard.record?.entries).toHaveLength(2);
        panel.transfer.seen({ conn: "", dir: Demo, paths: [`${Demo}/b.md`] });
        expect(panel.clipboard.record?.entries.map((entry) => entry.name)).toEqual(["b.md"]);
        panel.transfer.seen({ conn: "", dir: Demo, paths: [] });
        expect(panel.clipboard.record).toBeNull();
    });
});

describe("a paste", () => {
    it("copies what was copied, not the selection of that moment, into the folder the panel shows", async () => {
        const panel = makePanel();
        const selection: SelectionEntry[] = [file("a.md"), file("b.md")];
        await panel.transfer.copy(selection, false);
        selection.length = 0;
        selection.push(file("z.md"));
        await pasteInto(panel, Archive);
        expect(writtenNames(panel.engine)).toEqual(["a.md", "b.md"]);
        expect(panel.engine.writes.every((data) => data.move === undefined)).toBe(true);
        expect(panel.engine.writes.every((data) => data.desturi === "wsh://local/~/work/archive")).toBe(true);
        expect(panel.transfer.phase).toBe("idle");
    });

    it("copies again for each paste, each its own gesture with its own operation and its own tokens", async () => {
        const panel = makePanel();
        await panel.transfer.copy([file("a.md"), file("b.md")], false);
        await pasteInto(panel, Archive);
        await pasteInto(panel, `${Archive}/more`);
        expect(panel.engine.writes).toHaveLength(4);
        const [first, second] = [panel.engine.writes.slice(0, 2), panel.engine.writes.slice(2)];
        expect(new Set(first.map((data) => data.op)).size).toBe(1);
        expect(new Set(second.map((data) => data.op)).size).toBe(1);
        expect(first[0].op).not.toBe(second[0].op);
        expect(new Set(panel.engine.writes.map((data) => data.token)).size).toBe(4);
    });

    it("moves what was cut, once: a second paste finds nothing to move", async () => {
        const panel = makePanel();
        await panel.transfer.cut([file("a.md"), file("b.md")]);
        await pasteInto(panel, Archive);
        expect(writtenNames(panel.engine)).toEqual(["a.md", "b.md"]);
        expect(panel.engine.writes.every((data) => data.move === true)).toBe(true);
        expect(panel.clipboard.record).toBeNull();
        await pasteInto(panel, Archive);
        expect(panel.engine.writes).toHaveLength(2);
        expect(noticeOf(panel.transfer)?.key).toBe("nothingToPaste");
    });

    it("moves nothing while a cut is not pasted, and a second paste during the run moves nothing more", async () => {
        const gate = makeGate<FileTransferRtnData>();
        const panel = makePanel({ engine: makeEngine({ answers: { "a.md": () => gate.promise } }) });
        await panel.transfer.cut([file("a.md")]);
        expect(panel.engine.transfer).not.toHaveBeenCalled();
        panel.shown.folder = Archive;
        await panel.transfer.paste();
        expect(panel.transfer.phase).toBe("running");
        await panel.transfer.paste();
        gate.open({ status: "done" });
        await panel.transfer.settled;
        expect(panel.engine.writes).toHaveLength(1);
    });

    it("keeps a cut waiting after a failed move, with what was not written, and reports the failure", async () => {
        const panel = makePanel({
            engine: makeEngine({ answers: { "b.md": { status: "error", code: "permission" } } }),
        });
        await panel.transfer.cut([file("a.md"), file("b.md")]);
        await pasteInto(panel, Archive);
        expect(panel.transfer.phase).toBe("report");
        const state = panel.transfer.state;
        expect(state.phase === "report" && state.report.run.failed.map((row) => row.item.name)).toEqual(["b.md"]);
        expect(panel.clipboard.record?.mode).toBe("cut");
        expect(panel.clipboard.record?.entries.map((entry) => entry.name)).toEqual(["b.md"]);
        expect(pillsOf(panel.transfer)).toEqual(["1 to move"]);
    });

    it("pastes the files another application copied as a copy, never a cut, and learns from the check which are folders", async () => {
        const clip = makeClipboard();
        const panel = makePanel({ clip, engine: makeEngine({ folders: ["photos"] }) });
        clip.copyElsewhere(["/tmp/sam/photos", "/tmp/sam/notes.txt"]);
        await pasteInto(panel, Archive);
        expect(writtenNames(panel.engine)).toEqual(["photos", "notes.txt"]);
        expect(panel.engine.writes.every((data) => data.move === undefined)).toBe(true);
        expect(panel.engine.checks[0].move).toBeUndefined();
        expect(panel.transfer.phase).toBe("idle");
    });

    it("drops a cut that another application's copy overtook, and pastes what that application copied", async () => {
        const clip = makeClipboard();
        const panel = makePanel({ clip });
        await panel.transfer.cut([file("a.md")]);
        clip.copyElsewhere(["/tmp/sam/other.md"]);
        await pasteInto(panel, Archive);
        expect(panel.clipboard.record).toBeNull();
        expect(pillsOf(panel.transfer)).toEqual([]);
        expect(writtenNames(panel.engine)).toEqual(["other.md"]);
        expect(panel.engine.writes[0].move).toBeUndefined();
    });

    it("says there is nothing to paste when the clipboard holds no file, and asks the engine nothing", async () => {
        const clip = makeClipboard();
        const panel = makePanel({ clip });
        clip.copyTextElsewhere();
        await pasteInto(panel, Archive);
        expect(noticeOf(panel.transfer)?.key).toBe("nothingToPaste");
        expect(panel.engine.check).not.toHaveBeenCalled();
        expect(panel.transfer.phase).toBe("idle");
    });

    it("answers a clipboard that cannot be read as an empty one", async () => {
        const clip = makeClipboard();
        vi.mocked(clip.io.readFiles).mockRejectedValue(new Error("no clipboard"));
        const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
        const panel = makePanel({ clip });
        await pasteInto(panel, Archive);
        expect(noticeOf(panel.transfer)?.key).toBe("nothingToPaste");
        expect(panel.engine.check).not.toHaveBeenCalled();
        quiet.mockRestore();
    });

    it("says the entries are in this folder already for a cut pasted where it was cut, and does nothing", async () => {
        const panel = makePanel();
        await panel.transfer.cut([file("a.md")]);
        await panel.transfer.paste();
        expect(noticeOf(panel.transfer)?.key).toBe("here");
        expect(panel.engine.check).not.toHaveBeenCalled();
        expect(panel.clipboard.record?.mode).toBe("cut");
        expect(panel.transfer.phase).toBe("idle");
    });

    it("says a folder cannot go into itself, and does nothing", async () => {
        const panel = makePanel();
        await panel.transfer.copy([folder("drafts")], false);
        await pasteInto(panel, `${Demo}/drafts/inner`);
        expect(noticeOf(panel.transfer)?.key).toBe("itself");
        expect(panel.engine.check).not.toHaveBeenCalled();
    });

    it("asks about the names of a copy pasted into the folder it came from, and Keep both settles it", async () => {
        const panel = makePanel({ engine: makeEngine({ taken: ["a.md"] }) });
        await panel.transfer.copy([file("a.md")], false);
        await panel.transfer.paste();
        expect(askedStep(panel.transfer)).toBe("clash");
        expect(panel.engine.transfer).not.toHaveBeenCalled();
        panel.transfer.answerClash("keepboth");
        await panel.transfer.settled;
        expect(panel.engine.writes.map((data) => data.onclash)).toEqual(["keepboth"]);
    });

    it("does nothing for a listing that is not the one shown, and while another action holds the panel", async () => {
        const panel = makePanel();
        await panel.transfer.copy([file("a.md")], false);
        panel.shown.current = false;
        await panel.transfer.paste();
        expect(panel.transfer.phase).toBe("idle");
        panel.shown.current = true;
        panel.transfer.held = () => true;
        await panel.transfer.paste();
        expect(panel.engine.check).not.toHaveBeenCalled();
    });

    it("refuses, before any write, a paste into another computer than the one the entries are on, and says so", async () => {
        const panel = makePanel();
        await panel.transfer.copy([file("a.md"), file("b.md")], false);
        panel.shown.conn = "dev-box";
        await pasteInto(panel, Archive);
        expect(panel.engine.checks).toHaveLength(1);
        expect(panel.engine.checks[0].desturi).toBe("wsh://dev-box/~/work/archive");
        expect(panel.engine.writes).toHaveLength(0);
        const state = panel.transfer.state;
        expect(state.phase === "report" && state.report.refused.map((row) => row.reason)).toEqual([
            "Files cannot go between two computers yet",
            "Files cannot go between two computers yet",
        ]);
    });
});

describe("the check", () => {
    it("is asked before anything is written, and a check that fails writes nothing and says so", async () => {
        const panel = makePanel({
            engine: makeEngine({
                checkWith: async () => {
                    throw new Error("socket closed");
                },
            }),
        });
        await panel.transfer.copy([file("a.md")], false);
        await pasteInto(panel, Archive);
        expect(panel.engine.writes).toHaveLength(0);
        const state = panel.transfer.state;
        expect(state.phase === "report" && state.report.problem?.detail).toBe("socket closed");
    });

    it("writes nothing when the destination is refused as a whole", async () => {
        const panel = makePanel({ engine: makeEngine({ destcode: "destnotdir" }) });
        await panel.transfer.copy([file("a.md")], false);
        await pasteInto(panel, Archive);
        expect(panel.engine.writes).toHaveLength(0);
        expect(panel.transfer.phase).toBe("report");
    });

    it("is not waited for any more after Escape: what it answers later changes nothing", async () => {
        const gate = makeGate<FileTransferCheckRtnData>();
        const panel = makePanel({ engine: makeEngine({ checkWith: () => gate.promise }) });
        await panel.transfer.copy([file("a.md")], false);
        panel.shown.folder = Archive;
        const pasting = panel.transfer.paste();
        expect(panel.transfer.phase).toBe("checking");
        expect(panel.transfer.keyWhileBusy({ key: "Escape" })).toBe(true);
        expect(panel.transfer.phase).toBe("idle");
        gate.open({
            entries: [{ srcuri: "wsh://local/~/work/demo/a.md", name: "a.md", kind: "file" }],
            clashes: 0,
        });
        await pasting;
        expect(panel.transfer.phase).toBe("idle");
        expect(panel.engine.writes).toHaveLength(0);
    });

    it("is dropped when the view of the folder goes before it answers", async () => {
        const gate = makeGate<FileTransferCheckRtnData>();
        const panel = makePanel({ engine: makeEngine({ checkWith: () => gate.promise }) });
        await panel.transfer.copy([file("a.md")], false);
        panel.shown.folder = Archive;
        const pasting = panel.transfer.paste();
        panel.transfer.viewGone();
        gate.open({
            entries: [{ srcuri: "wsh://local/~/work/demo/a.md", name: "a.md", kind: "file" }],
            clashes: 0,
        });
        await pasting;
        expect(panel.transfer.phase).toBe("idle");
        expect(panel.engine.writes).toHaveLength(0);
    });
});

describe("the name clash question", () => {
    async function asked(script: EngineScript = {}) {
        const panel = makePanel({ engine: makeEngine({ taken: ["a.md", "b.md"], ...script }) });
        await panel.transfer.cut([file("a.md"), file("b.md"), file("c.md")]);
        panel.shown.folder = Archive;
        await panel.transfer.paste();
        return panel;
    }

    it("is one question for the whole operation, and nothing is written before it is answered", async () => {
        const panel = await asked();
        expect(askedStep(panel.transfer)).toBe("clash");
        expect(coversListing(panel.transfer.state)).toBe(true);
        expect(panel.engine.writes).toHaveLength(0);
        expect(panel.refresh).not.toHaveBeenCalled();
    });

    it("answers Cancel on Escape, with nothing written and the cut still waiting", async () => {
        const panel = await asked();
        expect(panel.transfer.keyWhileBusy({ key: "Escape" })).toBe(true);
        expect(panel.transfer.phase).toBe("idle");
        expect(panel.engine.writes).toHaveLength(0);
        expect(panel.refresh).not.toHaveBeenCalled();
        expect(panel.clipboard.record?.mode).toBe("cut");
        expect(panel.clipboard.record?.entries).toHaveLength(3);
    });

    it("answers Cancel when the dialog is closed, when the view of the folder goes and when the panel goes", async () => {
        for (const cancel of [
            (p: FileTransfer) => p.answerClash(null),
            (p: FileTransfer) => p.cancelQuestion(),
            (p: FileTransfer) => p.viewGone(),
            (p: FileTransfer) => p.endAll(),
        ]) {
            const panel = await asked();
            cancel(panel.transfer);
            expect(panel.transfer.phase).toBe("idle");
            panel.transfer.answerClash("replace");
            expect(panel.transfer.phase).toBe("idle");
            expect(panel.engine.writes).toHaveLength(0);
        }
    });

    it("takes a held Escape for one press: the question stays until a press of its own answers it", async () => {
        const panel = await asked();
        expect(panel.transfer.keyWhileBusy({ key: "Escape", repeat: true })).toBe(true);
        expect(panel.transfer.phase).toBe("asking");
        expect(panel.transfer.keyWhileBusy({ key: "Escape" })).toBe(true);
        expect(panel.transfer.phase).toBe("idle");
    });

    it("sends the answer with every entry: Replace only where the check saw a name taken", async () => {
        const replace = await asked();
        replace.transfer.answerClash("replace");
        await replace.transfer.settled;
        expect(replace.engine.writes.map((data) => [data.srcuri.split("/").pop(), data.onclash])).toEqual([
            ["a.md", "replace"],
            ["b.md", "replace"],
            ["c.md", undefined],
        ]);
        for (const choice of ["keepboth", "skip"] as const) {
            const panel = await asked();
            panel.transfer.answerClash(choice);
            await panel.transfer.settled;
            expect(
                panel.engine.writes.map((data) => data.onclash),
                choice
            ).toEqual([choice, choice, choice]);
        }
    });

    it("sends one answer once: a second answer finds no question", async () => {
        const panel = await asked();
        panel.transfer.answerClash("keepboth");
        panel.transfer.answerClash("replace");
        await panel.transfer.settled;
        expect(panel.engine.writes.map((data) => data.onclash)).toEqual(["keepboth", "keepboth", "keepboth"]);
    });

    it("moves the cut only when it runs, and holds the panel while it asks", async () => {
        const panel = await asked();
        expect(panel.transfer.busy).toBe(true);
        expect(panel.transfer.holds()).toBe(true);
        await panel.transfer.paste();
        expect(panel.engine.check).toHaveBeenCalledTimes(1);
    });
});

describe("the outside the project question", () => {
    async function pastedOutside(taken: string[] = []) {
        const panel = makePanel({
            scope: Project,
            engine: makeEngine({ outside: true, taken }),
        });
        await panel.transfer.copy([file("a.md"), file("b.md")], false);
        panel.shown.folder = "~/elsewhere";
        await panel.transfer.paste();
        return panel;
    }

    it("is asked before any write, with the bound in the check, and Stay writes nothing", async () => {
        const panel = await pastedOutside();
        expect(panel.engine.checks[0].bound).toBe("~/work/demo");
        expect(askedStep(panel.transfer)).toBe("outside");
        expect(panel.engine.writes).toHaveLength(0);
        panel.transfer.answerOutside(false);
        expect(panel.transfer.phase).toBe("idle");
        expect(panel.engine.writes).toHaveLength(0);
        expect(panel.refresh).not.toHaveBeenCalled();
    });

    it("answers Stay on Escape, when the dialog is closed, when the view goes and when the panel goes", async () => {
        for (const stay of [
            (p: FileTransfer) => p.keyWhileBusy({ key: "Escape" }),
            (p: FileTransfer) => p.cancelQuestion(),
            (p: FileTransfer) => p.viewGone(),
            (p: FileTransfer) => p.endAll(),
        ]) {
            const panel = await pastedOutside();
            stay(panel.transfer);
            expect(panel.transfer.phase).toBe("idle");
            panel.transfer.answerOutside(true);
            expect(panel.transfer.phase).toBe("idle");
            expect(panel.engine.writes).toHaveLength(0);
        }
    });

    it("writes with the approval, for this gesture only: the next one asks again", async () => {
        const panel = await pastedOutside();
        panel.transfer.answerOutside(true);
        await panel.transfer.settled;
        expect(panel.engine.writes.map((data) => data.outsideapproved)).toEqual([true, true]);
        expect(panel.engine.writes.every((data) => data.bound === "~/work/demo")).toBe(true);
        await panel.transfer.paste();
        expect(askedStep(panel.transfer)).toBe("outside");
        expect(panel.engine.writes).toHaveLength(2);
    });

    it("comes before the name clash question: Stay writes nothing, Go leads to the clash question and its answer", async () => {
        const stay = await pastedOutside(["a.md"]);
        expect(askedStep(stay.transfer)).toBe("outside");
        stay.transfer.answerOutside(false);
        expect(stay.engine.writes).toHaveLength(0);

        const go = await pastedOutside(["a.md"]);
        go.transfer.answerOutside(true);
        expect(askedStep(go.transfer)).toBe("clash");
        expect(go.engine.writes).toHaveLength(0);
        go.transfer.answerClash("keepboth");
        await go.transfer.settled;
        expect(go.engine.writes.map((data) => [data.onclash, data.outsideapproved])).toEqual([
            ["keepboth", true],
            ["keepboth", true],
        ]);
    });

    it("is not asked without a bound: the check is given none and the run goes at once", async () => {
        const panel = makePanel({ scope: null });
        await panel.transfer.copy([file("a.md")], false);
        await pasteInto(panel, "~/elsewhere");
        expect(panel.engine.checks[0].bound).toBeUndefined();
        expect(panel.engine.writes).toHaveLength(1);
        expect(panel.engine.writes[0].bound).toBeUndefined();
        expect(panel.engine.writes[0].outsideapproved).toBeUndefined();
    });

    it("is not asked for a destination inside the bound", async () => {
        const panel = makePanel({ scope: Project });
        await panel.transfer.copy([file("a.md")], false);
        await pasteInto(panel, `${Demo}/inside`);
        expect(panel.engine.checks[0].bound).toBe("~/work/demo");
        expect(panel.engine.writes).toHaveLength(1);
        expect(panel.engine.writes[0].outsideapproved).toBeUndefined();
    });
});

describe("the run", () => {
    it("holds the panel's keys while it goes on: Tab and the modifiers move on, every other key is the dialog's", async () => {
        const gate = makeGate<FileTransferRtnData>();
        const panel = makePanel({ engine: makeEngine({ answers: { "a.md": () => gate.promise } }) });
        await panel.transfer.cut([file("a.md"), file("b.md")]);
        panel.shown.folder = Archive;
        await panel.transfer.paste();
        expect(panel.transfer.phase).toBe("running");
        for (const key of ["ArrowDown", "a", "Enter", "Delete"]) {
            expect(panel.transfer.keyWhileBusy({ key }), key).toBe(true);
        }
        for (const key of ["Tab", "Shift", "Control", "Alt", "Meta"]) {
            expect(panel.transfer.keyWhileBusy({ key }), key).toBe(false);
        }
        gate.open({ status: "done" });
        await panel.transfer.settled;
    });

    it("stops between entries: the one in progress is cancelled by its token and the ones after it are not sent", async () => {
        const gate = makeGate<FileTransferRtnData>();
        const panel = makePanel({ engine: makeEngine({ answers: { "a.md": () => gate.promise } }) });
        await panel.transfer.cut([file("a.md"), file("b.md"), file("c.md")]);
        panel.shown.folder = Archive;
        await panel.transfer.paste();
        expect(panel.transfer.phase).toBe("running");
        panel.transfer.stop();
        const state = panel.transfer.state;
        expect(state.phase === "running" && state.stopping).toBe(true);
        expect(panel.engine.cancels).toEqual([panel.engine.writes[0].token]);
        gate.open({ status: "done" });
        await panel.transfer.settled;
        expect(panel.engine.writes).toHaveLength(1);
        const report = panel.transfer.state;
        expect(report.phase === "report" && report.report.run.left.map((entry) => entry.name)).toEqual([
            "b.md",
            "c.md",
        ]);
        expect(panel.clipboard.record?.entries.map((entry) => entry.name)).toEqual(["b.md", "c.md"]);
    });

    it("answers Escape with Stop, and a held Escape stops once", async () => {
        const gate = makeGate<FileTransferRtnData>();
        const panel = makePanel({ engine: makeEngine({ answers: { "a.md": () => gate.promise } }) });
        await panel.transfer.copy([file("a.md"), file("b.md")], false);
        panel.shown.folder = Archive;
        await panel.transfer.paste();
        expect(panel.transfer.keyWhileBusy({ key: "Escape", repeat: true })).toBe(true);
        const before = panel.transfer.state;
        expect(before.phase === "running" && before.stopping).toBe(false);
        expect(panel.transfer.keyWhileBusy({ key: "Escape" })).toBe(true);
        expect(panel.transfer.keyWhileBusy({ key: "Escape" })).toBe(true);
        expect(panel.engine.cancels).toHaveLength(1);
        gate.open({ status: "done" });
        await panel.transfer.settled;
    });

    it("gives up on an entry that does not answer after Stop, reports it as unknown and reads the listings again", async () => {
        vi.useFakeTimers();
        const panel = makePanel({
            graceMs: 5000,
            engine: makeEngine({ answers: { "a.md": () => new Promise<FileTransferRtnData>(() => {}) } }),
        });
        await panel.transfer.cut([file("a.md"), file("b.md")]);
        panel.shown.folder = Archive;
        await panel.transfer.paste();
        panel.transfer.stop();
        expect(panel.transfer.phase).toBe("running");
        await vi.advanceTimersByTimeAsync(5000);
        await panel.transfer.settled;
        const state = panel.transfer.state;
        expect(state.phase).toBe("report");
        expect(state.phase === "report" && state.report.run.unknown.map((row) => row.item.name)).toEqual(["a.md"]);
        expect(panel.refresh).toHaveBeenCalledTimes(1);
        expect(panel.engine.writes).toHaveLength(1);
    });

    it("reads each panel again once: the destination for a copy, the source too for a move", async () => {
        const clipboard = new TransferClipboard();
        const clip = makeClipboard();
        const source = makePanel({ clipboard, clip, panel: "source" });
        const dest = makePanel({ clipboard, clip, panel: "dest", folder: Archive });
        await source.transfer.copy([file("a.md"), file("b.md")], false);
        await dest.transfer.paste();
        await dest.transfer.settled;
        expect(dest.refresh).toHaveBeenCalledTimes(1);
        expect(source.refresh).not.toHaveBeenCalled();

        await source.transfer.cut([file("a.md"), file("b.md")]);
        await dest.transfer.paste();
        await dest.transfer.settled;
        expect(dest.refresh).toHaveBeenCalledTimes(2);
        expect(source.refresh).toHaveBeenCalledTimes(1);
    });

    it("reads the listings again after a timeout, since the answer says nothing certain about the disk", async () => {
        const panel = makePanel({
            engine: makeEngine({ answers: { "a.md": new Error("EC-TIME: timeout waiting for response") } }),
        });
        await panel.transfer.copy([file("a.md")], false);
        await pasteInto(panel, Archive);
        expect(panel.refresh).toHaveBeenCalledTimes(1);
        const state = panel.transfer.state;
        expect(state.phase === "report" && state.report.run.unknown).toHaveLength(1);
    });

    it("goes on in the background when the view of the folder goes, and its report is waited for when it comes", async () => {
        const gate = makeGate<FileTransferRtnData>();
        const panel = makePanel({ engine: makeEngine({ answers: { "a.md": () => gate.promise } }) });
        await panel.transfer.copy([file("a.md"), file("b.md")], false);
        panel.shown.folder = Archive;
        await panel.transfer.paste();
        panel.transfer.viewGone();
        expect(panel.transfer.phase).toBe("running");
        gate.open({ status: "error", code: "diskfull" });
        await panel.transfer.settled;
        expect(panel.transfer.phase).toBe("report");
    });

    it("tells by the app's own notice how a run ended when the panel was closed, and shows no report", async () => {
        const gate = makeGate<FileTransferRtnData>();
        const panel = makePanel({ engine: makeEngine({ answers: { "a.md": () => gate.promise } }) });
        await panel.transfer.cut([file("a.md"), file("b.md")]);
        panel.shown.folder = Archive;
        await panel.transfer.paste();
        panel.transfer.endAll();
        gate.open({ status: "done" });
        await panel.transfer.settled;
        expect(panel.transfer.phase).toBe("idle");
        expect(panel.closedRun).toHaveBeenCalledTimes(1);
        const [plan, report] = panel.closedRun.mock.calls[0];
        expect(plan.mode).toBe("move");
        expect(report.written.map((entry: SelectionEntry) => entry.name)).toEqual(["a.md"]);
        expect(panel.engine.writes).toHaveLength(1);
    });

    it("says nothing more than the refreshed listing when everything went through", async () => {
        const panel = makePanel();
        await panel.transfer.copy([file("a.md")], false);
        await pasteInto(panel, Archive);
        expect(panel.transfer.phase).toBe("idle");
        expect(panel.refresh).toHaveBeenCalledTimes(1);
    });

    it("dismisses its report with Escape, and a held Escape dismisses nothing more", async () => {
        const panel = makePanel({ engine: makeEngine({ answers: { "a.md": { status: "error", code: "io" } } }) });
        await panel.transfer.copy([file("a.md")], false);
        await pasteInto(panel, Archive);
        expect(panel.transfer.phase).toBe("report");
        expect(coversListing(panel.transfer.state)).toBe(true);
        expect(panel.transfer.keyWhileBusy({ key: "Escape", repeat: true })).toBe(true);
        expect(panel.transfer.phase).toBe("report");
        expect(panel.transfer.keyWhileBusy({ key: "Escape" })).toBe(true);
        expect(panel.transfer.phase).toBe("idle");
        expect(panel.transfer.keyWhileBusy({ key: "Escape" })).toBeNull();
    });

    it("takes a notice down after its time", async () => {
        vi.useFakeTimers();
        const panel = makePanel();
        panel.transfer.say("here");
        expect(noticeOf(panel.transfer)?.key).toBe("here");
        await vi.advanceTimersByTimeAsync(NoticeMs);
        expect(noticeOf(panel.transfer)).toBeNull();
    });
});

describe("a drag", () => {
    function dragOf(entries: SelectionEntry[], extra: Partial<TransferDrag> = {}): TransferDrag {
        return { conn: "", dir: Demo, entries, panel: "source", refresh: vi.fn(), ...extra };
    }

    it("moves by default, and copies when the platform's copy key was held at the drop", async () => {
        const panel = makePanel({ panel: "dest", folder: Archive });
        await panel.transfer.drop(dragOf([file("a.md")]), Archive, false);
        await panel.transfer.settled;
        await panel.transfer.drop(dragOf([file("b.md")]), Archive, true);
        await panel.transfer.settled;
        expect(panel.engine.writes.map((data) => [data.srcuri.split("/").pop(), data.move])).toEqual([
            ["a.md", true],
            ["b.md", undefined],
        ]);
    });

    it("drops on a folder row: the folder of the row is the destination, not the one the panel shows", async () => {
        const panel = makePanel({ panel: "dest", folder: Demo });
        await panel.transfer.drop(dragOf([file("a.md")]), `${Demo}/drafts`, false);
        await panel.transfer.settled;
        expect(panel.engine.writes[0].desturi).toBe("wsh://local/~/work/demo/drafts");
        expect(panel.engine.checks[0].desturi).toBe("wsh://local/~/work/demo/drafts");
    });

    it("does nothing when dropped on the folder the entries sit in, with the copy key held too", async () => {
        const panel = makePanel();
        for (const copy of [false, true]) {
            await panel.transfer.drop(dragOf([file("a.md"), file("b.md")]), Demo, copy);
            expect(panel.transfer.phase).toBe("idle");
        }
        expect(panel.engine.check).not.toHaveBeenCalled();
        expect(panel.engine.transfer).not.toHaveBeenCalled();
        expect(panel.refresh).not.toHaveBeenCalled();
    });

    it("does nothing when a folder is dropped on itself or on a folder it holds", async () => {
        const panel = makePanel();
        const drag = dragOf([folder("drafts")]);
        await panel.transfer.drop(drag, `${Demo}/drafts`, false);
        await panel.transfer.drop(drag, `${Demo}/drafts/inner/deeper`, true);
        expect(panel.engine.check).not.toHaveBeenCalled();
        expect(panel.engine.transfer).not.toHaveBeenCalled();
    });

    it("says whether a folder takes a drop, by the same rules as the drop itself", async () => {
        const panel = makePanel();
        expect(panel.transfer.canDrop(dragOf([file("a.md")]), Archive)).toBe(true);
        expect(panel.transfer.canDrop(dragOf([file("a.md")]), Demo)).toBe(false);
        expect(panel.transfer.canDrop(dragOf([folder("drafts")]), `${Demo}/drafts/inner`)).toBe(false);
        expect(panel.transfer.canDrop(dragOf([]), Archive)).toBe(false);
        panel.shown.current = false;
        expect(panel.transfer.canDrop(dragOf([file("a.md")]), Archive)).toBe(false);
        panel.shown.current = true;
        panel.transfer.held = () => true;
        expect(panel.transfer.canDrop(dragOf([file("a.md")]), Archive)).toBe(false);
    });

    describe("in the flat list of a filter", () => {
        const Sub = `${Demo}/sub`;
        const flatDrag = () => dragOf([file("a.md", Sub), file("b.md", `${Demo}/other`)], { dir: Demo });
        const row = (path: string, isFolder = false) => ({ path, folder: isFolder });

        it("takes no drop on a file row that is dragged, which the root of the list would have taken", () => {
            const panel = makePanel({ panel: "dest", folder: Demo });
            const drag = flatDrag();
            // The entries sit in the folders below the root: the root takes them, and a file row used to be the root.
            expect(panel.transfer.canDrop(drag, Demo)).toBe(true);
            for (const path of [`${Sub}/a.md`, `${Demo}/other/b.md`]) {
                const spot = panel.transfer.dropSpot(drag, row(path), Demo, true);
                expect(spot.over).toBe("dragged");
                expect(panel.transfer.canDropAt(drag, spot)).toBe(false);
            }
        });

        it("takes no drop on a file row that is not dragged either, and takes the root on the ground", () => {
            const panel = makePanel({ panel: "dest", folder: Demo });
            const drag = flatDrag();
            const onFile = panel.transfer.dropSpot(drag, row(`${Sub}/c.md`), Demo, true);
            expect(onFile.over).toBe("flat");
            expect(panel.transfer.canDropAt(drag, onFile)).toBe(false);
            const ground = panel.transfer.dropSpot(drag, null, Demo, true);
            expect(panel.transfer.canDropAt(drag, ground)).toBe(true);
            expect(ground.folder).toBe(Demo);
        });

        it("takes a folder row that is not dragged, and the normal list still takes a file row as its folder", () => {
            const panel = makePanel({ panel: "dest", folder: Demo });
            const drag = flatDrag();
            const onFolder = panel.transfer.dropSpot(drag, row(Archive, true), Demo, true);
            expect(onFolder).toEqual({ folder: Archive, row: true, over: null });
            expect(panel.transfer.canDropAt(drag, onFolder)).toBe(true);
            const onFile = panel.transfer.dropSpot(drag, row(`${Demo}/notes.md`), Demo, false);
            expect(onFile).toEqual({ folder: Demo, row: false, over: null });
            expect(panel.transfer.canDropAt(drag, onFile)).toBe(true);
        });

        it("keeps the other rules for the row: held, not the panel shown, and a folder into itself", () => {
            const panel = makePanel({ panel: "dest", folder: Demo });
            const drag = dragOf([folder("drafts")], { dir: Demo });
            expect(
                panel.transfer.canDropAt(drag, panel.transfer.dropSpot(drag, row(`${Demo}/drafts`, true), Demo, true))
            ).toBe(false);
            const files = flatDrag();
            const ground = panel.transfer.dropSpot(files, null, Demo, true);
            panel.transfer.held = () => true;
            expect(panel.transfer.canDropAt(files, ground)).toBe(false);
            panel.transfer.held = () => false;
            panel.shown.current = false;
            expect(panel.transfer.canDropAt(files, ground)).toBe(false);
        });
    });

    it("does nothing while another action holds the panel, and for a panel that is not the one shown", async () => {
        const panel = makePanel({ folder: Archive });
        panel.transfer.held = () => true;
        await panel.transfer.drop(dragOf([file("a.md")]), Archive, false);
        panel.transfer.held = () => false;
        panel.shown.current = false;
        await panel.transfer.drop(dragOf([file("a.md")]), Archive, false);
        expect(panel.engine.check).not.toHaveBeenCalled();
    });

    it("does nothing for a drag that carries no entry", async () => {
        const panel = makePanel({ folder: Archive });
        await panel.transfer.drop(dragOf([]), Archive, false);
        expect(panel.engine.check).not.toHaveBeenCalled();
        expect(panel.transfer.phase).toBe("idle");
    });

    it("reads the panel the entries came from again once, and the one that took them once", async () => {
        const panel = makePanel({ panel: "dest", folder: Archive });
        const drag = dragOf([file("a.md"), file("b.md")]);
        await panel.transfer.drop(drag, Archive, false);
        await panel.transfer.settled;
        expect(drag.refresh).toHaveBeenCalledTimes(1);
        expect(panel.refresh).toHaveBeenCalledTimes(1);
        const copyDrag = dragOf([file("c.md")]);
        await panel.transfer.drop(copyDrag, Archive, true);
        await panel.transfer.settled;
        expect(copyDrag.refresh).not.toHaveBeenCalled();
        expect(panel.refresh).toHaveBeenCalledTimes(2);
    });

    it("asks the same questions as a paste, before any write", async () => {
        const panel = makePanel({
            folder: Archive,
            scope: Project,
            engine: makeEngine({ outside: true, taken: ["a.md"] }),
        });
        await panel.transfer.drop(dragOf([file("a.md")]), Archive, false);
        expect(askedStep(panel.transfer)).toBe("outside");
        expect(panel.engine.writes).toHaveLength(0);
        panel.transfer.answerOutside(true);
        expect(askedStep(panel.transfer)).toBe("clash");
        panel.transfer.answerClash(null);
        expect(panel.engine.writes).toHaveLength(0);
        expect(panel.transfer.phase).toBe("idle");
    });

    it("is a gesture of its own: its operation is not the paste's before it", async () => {
        const panel = makePanel({ panel: "dest", folder: Archive });
        await panel.transfer.copy([file("a.md")], false);
        await panel.transfer.paste();
        await panel.transfer.settled;
        await panel.transfer.drop(dragOf([file("b.md")]), Archive, true);
        await panel.transfer.settled;
        expect(panel.engine.writes[0].op).not.toBe(panel.engine.writes[1].op);
        expect(panel.engine.writes[0].token).not.toBe(panel.engine.writes[1].token);
    });
});

describe("the panel's place among the others", () => {
    it("starts nothing while this panel's own question holds it", async () => {
        const panel = makePanel({ engine: makeEngine({ taken: ["a.md"] }) });
        await panel.transfer.copy([file("a.md")], false);
        panel.shown.folder = Archive;
        await panel.transfer.paste();
        expect(panel.transfer.phase).toBe("asking");
        expect(await panel.transfer.copy([file("z.md")], false)).toBeNull();
        expect(await panel.transfer.cut([file("z.md")])).toBe(false);
        await panel.transfer.paste();
        await panel.transfer.drop(
            { conn: "", dir: Demo, entries: [file("y.md")], panel: "s", refresh: () => {} },
            Archive,
            false
        );
        expect(panel.engine.check).toHaveBeenCalledTimes(1);
    });

    it("is held by another action of the panel, and holds it back in turn", async () => {
        const panel = makePanel();
        const other = { busy: false };
        panel.transfer.held = () => other.busy;
        expect(panel.transfer.holds()).toBe(false);
        other.busy = true;
        expect(panel.transfer.holds()).toBe(true);
        other.busy = false;
        await panel.transfer.copy([file("a.md")], false);
        panel.shown.folder = Archive;
        const gate = makeGate<FileTransferRtnData>();
        panel.engine.transfer.mockImplementationOnce(async () => gate.promise);
        await panel.transfer.paste();
        expect(panel.transfer.busy).toBe(true);
        gate.open({ status: "done" });
        await panel.transfer.settled;
        expect(panel.transfer.busy).toBe(false);
    });

    it("ends a question when the connection the panel shows changes, even when the folder's name is the same", async () => {
        const panel = makePanel({ engine: makeEngine({ taken: ["a.md"] }) });
        panel.transfer.shownFolder("local|~/work/archive");
        await panel.transfer.copy([file("a.md")], false);
        panel.shown.folder = Archive;
        await panel.transfer.paste();
        expect(panel.transfer.phase).toBe("asking");
        panel.transfer.shownFolder("local|~/work/archive");
        expect(panel.transfer.phase).toBe("asking");
        panel.transfer.shownFolder("dev-box|~/work/archive");
        expect(panel.transfer.phase).toBe("idle");
        expect(panel.engine.writes).toHaveLength(0);
    });

    it("ends a run when the model that holds it is disposed, which a view's unmounting cannot say", async () => {
        const gate = makeGate<FileTransferRtnData>();
        const engine = makeEngine({ answers: { "a.md": () => gate.promise } });
        const clip = makeClipboard();
        const disposed = vi.fn();
        const model = { dispose: disposed };
        const closedRun = vi.fn();
        const transfer = attachFileTransfer(
            model,
            { check: engine.check, transfer: engine.transfer, cancel: engine.cancel, closedRun, clip: clip.io },
            { panel: "p", scope: () => null, refresh: () => {} },
            new TransferClipboard()
        );
        made.push(transfer);
        transfer.listing = () => ({ conn: "", current: true });
        transfer.folder = () => Archive;
        await transfer.copy([file("a.md"), file("b.md")], false);
        await transfer.paste();
        model.dispose();
        expect(disposed).toHaveBeenCalledTimes(1);
        gate.open({ status: "done" });
        await transfer.settled;
        expect(closedRun).toHaveBeenCalledTimes(1);
        expect(engine.writes).toHaveLength(1);
    });
});
