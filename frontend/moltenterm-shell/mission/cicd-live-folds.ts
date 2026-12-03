// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The live blocks of the CI/CD panel the developer folded (#2747, as Integration keeps its sections, #1758): a MoltenTerm
// setting (moltenterm:cicdfolds, block → false), so every view of every window reads the same choice live and keeps it after
// a restart. The private app session's localStorage is in memory only (local-storage-guard.test.ts), so a fold kept there
// would jump back at each start. A block is open by default: the setting lists only the ones that are folded.

import { getSettingsKeyAtom } from "@/app/store/global";
import { globalStore } from "@/app/store/jotaiStore";
import { RpcApi } from "@/app/store/wshclientapi";
import { TabRpcClient } from "@/app/store/wshrpcutil";
import { atom, Atom, PrimitiveAtom, useAtomValue } from "jotai";
import { useCallback } from "react";

export const CicdLiveFoldsKey = "moltenterm:cicdfolds";

// The blocks that fold: the Actions block never does.
export type CicdLiveBlockId = "running" | "waiting" | "recent";

// What the blocks ask of their host: whether a block is open, and the developer's click on its chip.
export type CicdLiveFoldState = {
    isOpen: (id: CicdLiveBlockId) => boolean;
    onToggle: (id: CicdLiveBlockId, open: boolean) => void;
};

// session: the blocks the panel opened itself to show a run (project and block), for this page only; saved: the developer's
// own folds, by block, in the settings.
export type LiveFolds = { session: Record<string, boolean>; saved: Record<string, boolean> };

function savedFolds(): Record<string, boolean> {
    return globalStore.get(getSettingsKeyAtom(CicdLiveFoldsKey)) ?? {};
}

// An async function: a write that throws (no backend yet) fails as a promise, whose failure is only logged.
async function writeFolds(folds: Record<string, boolean>): Promise<void> {
    await RpcApi.SetConfigCommand(TabRpcClient, { [CicdLiveFoldsKey]: folds });
}

export class CicdLiveFolds {
    private static instance: CicdLiveFolds = null;

    sessionAtom = atom({}) as PrimitiveAtom<Record<string, boolean>>;
    savedAtom: PrimitiveAtom<Record<string, boolean>>;
    foldsAtom: Atom<LiveFolds>;
    unsub: () => void;

    private constructor() {
        const saved = getSettingsKeyAtom(CicdLiveFoldsKey);
        this.savedAtom = atom(savedFolds()) as PrimitiveAtom<Record<string, boolean>>;
        this.foldsAtom = atom((get) => ({ session: get(this.sessionAtom), saved: get(this.savedAtom) }));
        // Another view's choice, and this one's once saved, arrive with the settings.
        this.unsub = globalStore.sub(saved, () => globalStore.set(this.savedAtom, savedFolds()));
    }

    static getInstance(): CicdLiveFolds {
        if (CicdLiveFolds.instance == null) {
            CicdLiveFolds.instance = new CicdLiveFolds();
        }
        return CicdLiveFolds.instance;
    }

    static resetInstance(): void {
        CicdLiveFolds.instance?.unsub();
        CicdLiveFolds.instance = null;
    }

    // The developer folded or opened a block: every project and every view shows it so, until they change it. An open block
    // is not listed, so the setting is empty at rest.
    set(id: CicdLiveBlockId, open: boolean) {
        const session = { ...globalStore.get(this.sessionAtom) };
        for (const key of Object.keys(session)) {
            if (key.endsWith(`\n${id}`)) {
                delete session[key];
            }
        }
        globalStore.set(this.sessionAtom, session);
        const next = { ...globalStore.get(this.savedAtom) };
        if (open) {
            delete next[id];
        } else {
            next[id] = false;
        }
        globalStore.set(this.savedAtom, next);
        writeFolds(next).catch((e) => console.log("cicd: could not save the fold of a block", e));
    }

    // The panel opens a block to show a run the developer asked for: for this page, the saved fold unchanged.
    openForNow(dir: string, id: CicdLiveBlockId) {
        globalStore.set(this.sessionAtom, { ...globalStore.get(this.sessionAtom), [`${dir}\n${id}`]: true });
    }
}

// Whether a block is open: opened by the panel on this page, else the developer's fold, else open.
export function blockOpen(folds: LiveFolds, dir: string, id: CicdLiveBlockId): boolean {
    return folds?.session?.[`${dir}\n${id}`] ?? folds?.saved?.[id] ?? true;
}

// The folds of a project's blocks, as the tab hands them to the blocks.
export function useCicdLiveFolds(dir: string): CicdLiveFoldState {
    const model = CicdLiveFolds.getInstance();
    const folds = useAtomValue(model.foldsAtom);
    const onToggle = useCallback((id: CicdLiveBlockId, open: boolean) => model.set(id, open), [model]);
    return { isOpen: (id) => blockOpen(folds, dir, id), onToggle };
}
