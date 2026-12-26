// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// A listing already on screen stays there while the panel is read again (FR-FILE-006, #2899): the panel's header
// state (the focus time that `molten files` reads, the filter, the approval) is written to its block's meta, and a write
// that changes nothing the listing is made of must not make its atoms again. The listing reads `connection` and
// `statFile` with `useAtomValue`: a new promise there suspends the panel, the content gives way to "Loading…" and a click
// that was pressed before it lands on the loading state.

import { globalStore } from "@/app/store/jotaiStore";
import { makeMockWaveEnv } from "@/preview/mock/mockwaveenv";
import { atom } from "jotai";
import { describe, expect, it } from "vitest";
import {
    FileFilterDirMetaKey,
    FileFilterMetaKey,
    FileFocusedTsMetaKey,
    FileShowHiddenMetaKey,
} from "../../../moltenterm-shell/file-filter/file-filter";
import { PreviewModel } from "./preview-model";

const BlockId = "6e1c0c6e-3b0a-4a61-9b8e-2f2b6f7a1c02";
const Folder = "/home/sam/atlas/docs";

type Fixture = {
    model: PreviewModel;
    reads: { stat: number; ensure: number };
    writeMeta: (meta: Record<string, unknown>) => void;
    setFocus: (focused: boolean) => void;
    stop: () => void;
};

function makeFixture(meta: Record<string, unknown> = {}): Fixture {
    const oref = `block:${BlockId}`;
    const reads = { stat: 0, ensure: 0 };
    const env = makeMockWaveEnv({
        mockWaveObjs: {
            [oref]: {
                otype: "block",
                oid: BlockId,
                version: 1,
                meta: { view: "preview", file: Folder, ...meta },
            } as unknown as WaveObj,
        },
        rpc: {
            ConnEnsureCommand: async () => {
                reads.ensure++;
                return null;
            },
            FileInfoCommand: async () => {
                reads.stat++;
                return {
                    path: Folder,
                    dir: "/home/sam/atlas",
                    name: "docs",
                    isdir: true,
                    mimetype: "directory",
                    mode: 0o040755,
                };
            },
        },
    });
    const blockAtom = env.wos.getWaveObjectAtom<Block>(oref);
    const writeMeta = (update: Record<string, unknown>) => {
        const block = globalStore.get(blockAtom);
        const next = { ...block.meta };
        for (const [key, value] of Object.entries(update)) {
            if (value == null) {
                delete next[key];
            } else {
                next[key] = value;
            }
        }
        globalStore.set(blockAtom as any, { ...block, meta: next });
    };
    (env.services as any) = {
        object: {
            UpdateObjectMeta: async (_oref: string, update: Record<string, unknown>) => writeMeta(update),
        },
    };
    const focused = atom(false);
    const model = new PreviewModel({
        blockId: BlockId,
        nodeModel: { isFocused: focused, focusNode: () => {}, blockId: BlockId, nodeId: "n" } as any,
        tabModel: {} as any,
        waveEnv: env,
    });
    const unsubs = [
        globalStore.sub(model.connection, () => {}),
        globalStore.sub(model.statFile, () => {}),
        globalStore.sub(model.fileMimeType, () => {}),
    ];
    return {
        model,
        reads,
        writeMeta,
        setFocus: (value) => globalStore.set(focused, value),
        stop: () => {
            for (const unsub of unsubs) {
                unsub();
            }
            model.dispose();
        },
    };
}

async function settle(model: PreviewModel) {
    await globalStore.get(model.connection);
    await globalStore.get(model.statFile);
}

describe("a listing on screen stays on screen when the panel's meta is written", () => {
    it("keeps the same stat and connection promises when the panel takes the focus", async () => {
        const f = makeFixture();
        await settle(f.model);
        const stat = globalStore.get(f.model.statFile);
        const connection = globalStore.get(f.model.connection);
        const readsBefore = { ...f.reads };

        f.setFocus(true);
        await settle(f.model);

        expect(globalStore.get(f.model.statFile)).toBe(stat);
        expect(globalStore.get(f.model.connection)).toBe(connection);
        expect(f.reads).toEqual(readsBefore);
        f.stop();
    });

    it("keeps them for the other writes the header makes: the focus time, the filter and the hidden files", async () => {
        const f = makeFixture();
        await settle(f.model);
        const stat = globalStore.get(f.model.statFile);
        const connection = globalStore.get(f.model.connection);

        f.writeMeta({ [FileFocusedTsMetaKey]: 1234 });
        f.writeMeta({ [FileFilterMetaKey]: "notes", [FileFilterDirMetaKey]: Folder });
        f.writeMeta({ [FileShowHiddenMetaKey]: true });
        await settle(f.model);

        expect(globalStore.get(f.model.statFile)).toBe(stat);
        expect(globalStore.get(f.model.connection)).toBe(connection);
        f.stop();
    });

    it("reads again when what the listing is made of changes: its connection and its folder", async () => {
        const f = makeFixture();
        await settle(f.model);
        const stat = globalStore.get(f.model.statFile);
        const connection = globalStore.get(f.model.connection);

        f.writeMeta({ file: "/home/sam/atlas" });
        await settle(f.model);
        const other = globalStore.get(f.model.statFile);
        expect(other).not.toBe(stat);
        expect(globalStore.get(f.model.connection)).toBe(connection);

        f.writeMeta({ connection: "dev-box" });
        await settle(f.model);
        expect(globalStore.get(f.model.connection)).not.toBe(connection);
        expect(globalStore.get(f.model.statFile)).not.toBe(other);
        f.stop();
    });
});
