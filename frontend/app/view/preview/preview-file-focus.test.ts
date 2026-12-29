// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// A shown file is read again when its panel takes the focus, but only when the file changed (FR-FILE-006, #2899). The
// panel used to do it by accident: the focus time written in the block's meta (#1625) made the connection and the stat again,
// which read the file again, and that same accident sent a listing back to "Loading..." in the middle of a click, so the
// connection no longer follows the meta. Agents change files all the time: a reader that kept an old copy could save over a
// newer one. Now a stat on focus (a single call, never an error on screen) tells whether the file's modification time or size
// is the one the shown content was read with; only then the file is read again. The files and the calls are the test's own.

import { globalStore } from "@/app/store/jotaiStore";
import { makeMockWaveEnv } from "@/preview/mock/mockwaveenv";
import { base64ToString, stringToBase64 } from "@/util/util";
import { atom } from "jotai";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { giveKeyboardBack } from "./preview-file-focus";
import { PreviewModel } from "./preview-model";

// Read while the file is collected: a test's 5 s is not for reading a source.
const EditorSource = readFileSync(fileURLToPath(new URL("./preview-edit.tsx", import.meta.url)), "utf8");

const BlockId = "0d9f2c58-6a7b-4a02-9a58-4d2f3c1b7e11";
const File = "/home/sam/atlas/notes.md";
const Folder = "/home/sam/atlas";

type Disk = { path: string; text: string; modtime: number; size: number; isdir?: boolean };

type Options = {
    meta?: Record<string, unknown>;
    disk?: Partial<Disk>;
    // What the n-th stat of the file does (from 1): it may wait, and it fails by throwing.
    onStat?: (call: number, path: string) => Promise<void> | void;
    onRead?: (path: string) => Promise<void> | void;
    // Someone else writes the file right after the panel's own write, before anything asks for its size.
    afterWrite?: (disk: Disk) => void;
    // What a stat answers about the file, over the file's own facts (a file that is gone, one that became a folder).
    statAs?: (call: number, path: string) => Partial<FileInfo> | undefined;
};

function makeFixture(options: Options = {}) {
    const oref = `block:${BlockId}`;
    const disk: Disk = { path: File, text: "one", modtime: 1000, size: 3, ...options.disk };
    const calls = { stat: 0, read: 0, write: 0, ensure: 0 };
    const infoOf = (path = disk.path) => ({
        path,
        dir: Folder,
        name: path.split("/").pop(),
        isdir: disk.isdir === true,
        mimetype: disk.isdir ? "directory" : "text/markdown",
        modtime: disk.modtime,
        size: disk.size,
        mode: 0o100644,
    });
    const env = makeMockWaveEnv({
        mockWaveObjs: {
            [oref]: {
                otype: "block",
                oid: BlockId,
                version: 1,
                meta: { view: "preview", file: disk.path, ...options.meta },
            } as unknown as WaveObj,
        },
        rpc: {
            ConnEnsureCommand: async () => {
                calls.ensure++;
                return null;
            },
            FileInfoCommand: async (_client: unknown, data: { info: { path: string } }) => {
                const call = ++calls.stat;
                await options.onStat?.(call, data?.info?.path);
                return { ...infoOf(data?.info?.path), ...options.statAs?.(call, data?.info?.path) };
            },
            FileReadCommand: async (_client: unknown, data: { info: { path: string } }) => {
                calls.read++;
                await options.onRead?.(data?.info?.path);
                return { data64: stringToBase64(disk.text), info: infoOf(data?.info?.path) };
            },
            FileWriteCommand: async (_client: unknown, data: { data64: string }) => {
                calls.write++;
                disk.text = base64ToString(data.data64);
                disk.size = new TextEncoder().encode(disk.text).length;
                disk.modtime += 500;
                options.afterWrite?.(disk);
                return null;
            },
        } as any,
    });
    const blockAtom = env.wos.getWaveObjectAtom<Block>(oref);
    const writeMeta = (update: Record<string, unknown>) => {
        const block = globalStore.get(blockAtom);
        globalStore.set(blockAtom as any, { ...block, meta: { ...block.meta, ...update } });
    };
    (env.services as any) = {
        object: { UpdateObjectMeta: async (_oref: string, update: Record<string, unknown>) => writeMeta(update) },
    };
    const focused = atom(false);
    const model = new PreviewModel({
        blockId: BlockId,
        nodeModel: { isFocused: focused, focusNode: () => {}, blockId: BlockId, nodeId: "n" } as any,
        tabModel: {} as any,
        waveEnv: env,
    });
    // What the views mount: the content only of a file, a folder's listing reads its own entries.
    const unsubs = [
        globalStore.sub(model.connection, () => {}),
        globalStore.sub(model.statFile, () => {}),
        globalStore.sub(model.loadableFileInfo, () => {}),
    ];
    if (!disk.isdir) {
        unsubs.push(globalStore.sub(model.fileContent, () => {}));
    }
    return {
        model,
        disk,
        calls,
        writeMeta,
        env,
        takeFocus: () => {
            globalStore.set(focused, false);
            globalStore.set(focused, true);
        },
        setStatus: (conn: string, status: string) => {
            const statusAtom = env.getConnStatusAtom(conn);
            globalStore.set(statusAtom, { ...globalStore.get(statusAtom), status, connected: status === "connected" });
        },
        stop: () => {
            for (const unsub of unsubs) {
                unsub();
            }
            model.dispose();
        },
    };
}

type Fixture = ReturnType<typeof makeFixture>;

// The focus's stat of the file is held here; the panel's own, when it opens, is the first and is not.
function makeGate() {
    let open: () => void = () => {};
    const opened = new Promise<void>((resolve) => {
        open = resolve;
    });
    return {
        open: () => open(),
        holdFocus: (call: number, path: string) => (call > 1 && path.endsWith("/notes.md") ? opened : undefined),
        holdOther: (path: string) => (path.endsWith("/other.md") ? opened : undefined),
    };
}

// What is shown now, once the panel has read it.
async function shown(f: Fixture): Promise<string> {
    await globalStore.get(f.model.connection);
    await globalStore.get(f.model.statFile);
    return globalStore.get(f.model.fileContent);
}

async function opened(options: Options = {}) {
    const f = makeFixture(options);
    expect(await shown(f)).toBe(options.disk?.text ?? "one");
    return f;
}

const version = (f: Fixture) => globalStore.get(f.model.refreshVersion);

describe("a shown file when its panel takes the focus", () => {
    it("is read again when the file's modification time is not the one it was read with", async () => {
        const f = await opened();
        f.disk.text = "two";
        f.disk.modtime = 2000;
        f.takeFocus();
        await f.model.fileFocus.lastRun;
        expect(await shown(f)).toBe("two");
        expect(version(f)).toBe(1);
        expect(f.calls.read).toBe(2);
        f.stop();
    });

    it("is read again when only its size differs, and when only its modification time does", async () => {
        const f = await opened();
        f.disk.text = "three";
        f.disk.size = 5;
        await f.model.fileFocus.refresh();
        expect(await shown(f)).toBe("three");
        f.disk.text = "fives";
        f.disk.modtime = 3000;
        await f.model.fileFocus.refresh();
        expect(await shown(f)).toBe("fives");
        expect(version(f)).toBe(2);
        f.stop();
    });

    it("is kept as it is, with its promises, when the file is the one it was read with", async () => {
        const f = await opened();
        const content = globalStore.get(f.model.fileContent);
        const stat = globalStore.get(f.model.statFile);
        const connection = globalStore.get(f.model.connection);
        f.takeFocus();
        await f.model.fileFocus.lastRun;
        f.takeFocus();
        await f.model.fileFocus.lastRun;
        expect(f.calls.stat).toBe(3);
        expect(f.calls.read).toBe(1);
        expect(version(f)).toBe(0);
        expect(globalStore.get(f.model.fileContent)).toBe(content);
        expect(globalStore.get(f.model.statFile)).toBe(stat);
        expect(globalStore.get(f.model.connection)).toBe(connection);
        f.stop();
    });

    it("is read once for a change, not again at the next focus", async () => {
        const f = await opened();
        f.disk.text = "two";
        f.disk.modtime = 2000;
        await f.model.fileFocus.refresh();
        expect(await shown(f)).toBe("two");
        await f.model.fileFocus.refresh();
        await shown(f);
        expect(f.calls.read).toBe(2);
        expect(version(f)).toBe(1);
        f.stop();
    });

    it("does not take the developer's own save for a change: nothing is read again, and what was saved stays", async () => {
        const f = await opened();
        globalStore.set(f.model.newFileContent, "mine");
        await f.model.handleFileSave();
        expect(f.disk.text).toBe("mine");
        expect(await shown(f)).toBe("mine");
        const readsBefore = f.calls.read;
        await f.model.fileFocus.refresh();
        await f.model.fileFocus.refresh();
        expect(f.calls.read).toBe(readsBefore);
        expect(version(f)).toBe(0);
        expect(await shown(f)).toBe("mine");
        f.stop();
    });

    it("counts a save in bytes, not in characters: text with accents is a save, not a change", async () => {
        const f = await opened();
        globalStore.set(f.model.newFileContent, "café ☕");
        await f.model.handleFileSave();
        const readsBefore = f.calls.read;
        await f.model.fileFocus.refresh();
        expect(f.calls.read).toBe(readsBefore);
        expect(version(f)).toBe(0);
        expect(await shown(f)).toBe("café ☕");
        f.stop();
    });

    it("reads again what an agent wrote right after the developer's save, which the save's own stat cannot tell", async () => {
        const f = await opened({
            afterWrite: (disk) => {
                disk.text = "agent wrote over it";
                disk.size = disk.text.length;
                disk.modtime += 10;
            },
        });
        globalStore.set(f.model.newFileContent, "mine");
        await f.model.handleFileSave();
        await f.model.fileFocus.refresh();
        expect(await shown(f)).toBe("agent wrote over it");
        expect(version(f)).toBe(1);
        f.stop();
    });

    it("compares with what the last read returned: the refresh button's read is the new reference", async () => {
        const f = await opened();
        f.disk.text = "two";
        f.disk.modtime = 2000;
        globalStore.set(f.model.refreshVersion, (n) => n + 1);
        expect(await shown(f)).toBe("two");
        const readsBefore = f.calls.read;
        await f.model.fileFocus.refresh();
        expect(f.calls.read).toBe(readsBefore);
        expect(version(f)).toBe(1);
        f.stop();
    });

    it("shows what an agent wrote after the developer's own save", async () => {
        const f = await opened();
        globalStore.set(f.model.newFileContent, "mine");
        await f.model.handleFileSave();
        f.disk.text = "theirs";
        f.disk.modtime += 700;
        f.disk.size = 6;
        await f.model.fileFocus.refresh();
        expect(await shown(f)).toBe("theirs");
        expect(version(f)).toBe(1);
        f.stop();
    });
});

describe("a shown file's focus never costs more than it must", () => {
    it("reads nothing, and keeps every promise, on a folder", async () => {
        const f = makeFixture({ disk: { path: Folder, isdir: true, text: "" }, meta: { file: Folder } });
        await globalStore.get(f.model.connection);
        await globalStore.get(f.model.statFile);
        const stat = globalStore.get(f.model.statFile);
        const connection = globalStore.get(f.model.connection);
        const statsBefore = f.calls.stat;
        f.disk.modtime = 9000;
        f.takeFocus();
        await f.model.fileFocus.lastRun;
        expect(f.calls.stat).toBe(statsBefore);
        expect(f.calls.read).toBe(0);
        expect(version(f)).toBe(0);
        expect(globalStore.get(f.model.statFile)).toBe(stat);
        expect(globalStore.get(f.model.connection)).toBe(connection);
        f.stop();
    });

    it("leaves unsaved edits alone: no stat, no read, whatever the file became", async () => {
        const f = await opened();
        globalStore.set(f.model.newFileContent, "typed");
        f.disk.text = "two";
        f.disk.modtime = 2000;
        const statsBefore = f.calls.stat;
        await f.model.fileFocus.refresh();
        expect(f.calls.stat).toBe(statsBefore);
        expect(version(f)).toBe(0);
        expect(await shown(f)).toBe("typed");
        f.stop();
    });

    it("drops the answer when edits began while the stat was running", async () => {
        const gate = makeGate();
        const f = await opened({ onStat: gate.holdFocus });
        f.disk.text = "two";
        f.disk.modtime = 2000;
        const running = f.model.fileFocus.refresh();
        globalStore.set(f.model.newFileContent, "typed");
        gate.open();
        await running;
        expect(version(f)).toBe(0);
        expect(await shown(f)).toBe("typed");
        f.stop();
    });

    it("says nothing when the stat fails: no error on screen, no read", async () => {
        const f = await opened({
            onStat: (call) => {
                if (call === 2) {
                    throw new Error("permission denied");
                }
            },
        });
        f.disk.modtime = 2000;
        await f.model.fileFocus.refresh();
        expect(version(f)).toBe(0);
        expect(globalStore.get(f.model.errorMsgAtom)).toBeNull();
        expect(globalStore.get(f.model.connectionError)).toBe("");
        expect(f.calls.read).toBe(1);
        f.stop();
    });

    it("keeps the copy on screen when the file is gone or became a folder: a focus shows no error", async () => {
        const f = await opened({
            statAs: (call) => {
                if (call === 2) {
                    return { notfound: true, size: 0, modtime: 0 };
                }
                return call === 3 ? { isdir: true, size: -1, modtime: 9 } : undefined;
            },
        });
        await f.model.fileFocus.refresh();
        await f.model.fileFocus.refresh();
        expect(version(f)).toBe(0);
        expect(globalStore.get(f.model.errorMsgAtom)).toBeNull();
        expect(await shown(f)).toBe("one");
        f.stop();
    });

    it("keeps the copy when a stat gives no modification time and the size is the same", async () => {
        const f = await opened({ statAs: (call) => (call > 1 ? { modtime: undefined } : undefined) });
        f.disk.modtime = 5000;
        await f.model.fileFocus.refresh();
        expect(version(f)).toBe(0);
        f.disk.text = "longer text";
        f.disk.size = 11;
        await f.model.fileFocus.refresh();
        expect(version(f)).toBe(1);
        expect(await shown(f)).toBe("longer text");
        f.stop();
    });

    it("asks nothing once its panel is closed", async () => {
        const f = await opened();
        f.model.dispose();
        const statsBefore = f.calls.stat;
        f.disk.modtime = 2000;
        f.takeFocus();
        await f.model.fileFocus.lastRun;
        expect(f.calls.stat).toBe(statsBefore);
        expect(version(f)).toBe(0);
        f.stop();
    });

    it("does not stat while the connection is down", async () => {
        const f = makeFixture({ meta: { connection: "dev-box" } });
        f.setStatus("dev-box", "connected");
        expect(await shown(f)).toBe("one");
        f.setStatus("dev-box", "disconnected");
        const statsBefore = f.calls.stat;
        f.disk.modtime = 2000;
        await f.model.fileFocus.refresh();
        expect(f.calls.stat).toBe(statsBefore);
        expect(version(f)).toBe(0);
        f.stop();
    });

    it("does not stat while the connection's own error is shown", async () => {
        const f = await opened();
        globalStore.set(f.model.connectionError, "dial tcp: connection refused");
        const statsBefore = f.calls.stat;
        f.disk.modtime = 2000;
        await f.model.fileFocus.refresh();
        expect(f.calls.stat).toBe(statsBefore);
        expect(version(f)).toBe(0);
        f.stop();
    });

    it("runs one stat at a time: a focus that comes while one runs asks nothing", async () => {
        const gate = makeGate();
        const f = await opened({ onStat: gate.holdFocus });
        f.disk.text = "two";
        f.disk.modtime = 2000;
        const first = f.model.fileFocus.refresh();
        const second = f.model.fileFocus.refresh();
        await second;
        gate.open();
        await first;
        expect(f.calls.stat).toBe(2);
        expect(version(f)).toBe(1);
        // The one that ran is over: the next focus asks again.
        expect(await shown(f)).toBe("two");
        await f.model.fileFocus.refresh();
        expect(f.calls.stat).toBe(3);
        expect(version(f)).toBe(1);
        f.stop();
    });

    // The answer says the file moved on (its modification time is not the one it was read with): it must not be taken for
    // the news of the file the panel shows now.
    const OtherFile = "/home/sam/atlas/other.md";
    const answerMovedOn = (call: number, path: string) =>
        call > 1 && path.endsWith("/notes.md") ? { modtime: 7000 } : undefined;

    it("drops the answer for a file that is no longer the one shown, when the other file is not read yet", async () => {
        const statGate = makeGate();
        const readGate = makeGate();
        const f = await opened({ onStat: statGate.holdFocus, onRead: readGate.holdOther, statAs: answerMovedOn });
        const running = f.model.fileFocus.refresh();
        f.writeMeta({ file: OtherFile });
        statGate.open();
        await running;
        expect(version(f)).toBe(0);
        readGate.open();
        expect(await shown(f)).toBe("one");
        expect(f.calls.read).toBe(2);
        f.stop();
    });

    it("drops the answer for a file that is no longer the one shown, when the other file is read already", async () => {
        const gate = makeGate();
        const f = await opened({ onStat: gate.holdFocus, statAs: answerMovedOn });
        const running = f.model.fileFocus.refresh();
        f.writeMeta({ file: OtherFile });
        expect(await shown(f)).toBe("one");
        expect(f.calls.read).toBe(2);
        gate.open();
        await running;
        expect(version(f)).toBe(0);
        f.stop();
    });
});

// The editor of a shown file is hidden while the file is read again (the panel's Suspense) and shown again as it was: a
// field that was hidden loses the keyboard, and what the developer types next goes nowhere (#2899).
describe("the keyboard goes back to the editor once the file is read again", () => {
    type Page = { activeElement: unknown; body: unknown };

    function makePanel(options: { focused?: boolean; mounted?: boolean } = {}) {
        const body = { tag: "body" };
        const page: Page = { activeElement: body, body };
        const calls = { focus: 0 };
        const editor = {
            focus: () => {
                calls.focus++;
            },
        };
        const model = {
            monacoRef: { current: options.mounted === false ? null : editor },
            nodeModel: { isFocused: atom(options.focused !== false) },
        } as unknown as PreviewModel;
        return { model, page: page as unknown as Document, raw: page, body, calls };
    }

    it("focuses the editor when the panel is the focused one and nothing holds the keyboard", () => {
        const p = makePanel();
        expect(giveKeyboardBack(p.model, p.page)).toBe(true);
        expect(p.calls.focus).toBe(1);
    });

    it("focuses it as well when the page names no element at all", () => {
        const p = makePanel();
        p.raw.activeElement = null;
        expect(giveKeyboardBack(p.model, p.page)).toBe(true);
        expect(p.calls.focus).toBe(1);
    });

    it("leaves the keyboard to what took it: a field, a button, the editor's own field", () => {
        const p = makePanel();
        p.raw.activeElement = { tag: "input" };
        expect(giveKeyboardBack(p.model, p.page)).toBe(false);
        expect(p.calls.focus).toBe(0);
    });

    it("leaves it when another panel is the focused one", () => {
        const p = makePanel({ focused: false });
        expect(giveKeyboardBack(p.model, p.page)).toBe(false);
        expect(p.calls.focus).toBe(0);
    });

    it("does nothing while the editor is not mounted, or where there is no page", () => {
        const idle = makePanel({ mounted: false });
        expect(giveKeyboardBack(idle.model, idle.page)).toBe(false);
        const p = makePanel();
        expect(giveKeyboardBack(p.model, undefined)).toBe(false);
        expect(p.calls.focus).toBe(0);
    });

    it("is asked by the editor view each time the file was read again, once it is shown", () => {
        expect(EditorSource).toContain("useAtomValue(model.refreshVersion)");
        expect(EditorSource).toMatch(/useEffect\(\(\) => \{\s*giveKeyboardBack\(model\);\s*\}, \[refreshVersion\]\);/);
    });
});
