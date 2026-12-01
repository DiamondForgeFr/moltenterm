// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Whether a project's Pipeline actions are unfolded in the CI/CD panel (#2697, epic #2693): a MoltenTerm setting
// (moltenterm:cicdactions, project folder → true), so every view of every window reads the same choice live and keeps it
// after a restart. The private app session's localStorage is in memory only (local-storage-guard.test.ts), so a choice kept
// there would jump back at each start. Folded is the default: the setting lists only the projects the developer unfolded.

import { getSettingsKeyAtom } from "@/app/store/global";
import { globalStore } from "@/app/store/jotaiStore";
import { RpcApi } from "@/app/store/wshclientapi";
import { TabRpcClient } from "@/app/store/wshrpcutil";
import { useAtomValue } from "jotai";
import { useCallback, useEffect, useState } from "react";

export const CicdActionsKey = "moltenterm:cicdactions";
// Projects come and go: the latest unfolded are kept, so the setting does not grow for ever.
export const MaxUnfoldedProjects = 100;

type Unfolded = Record<string, boolean>;

export function actionsOpenOf(unfolded: Unfolded, dir: string): boolean {
    return unfolded?.[dir] === true;
}

// The setting to save once `dir` is unfolded or folded again. Only unfolded projects are listed, newest last, so folding
// a project drops its key and the others keep their place.
export function actionsOpenMap(unfolded: Unfolded, dir: string, open: boolean): Unfolded {
    const others = Object.entries(unfolded ?? {}).filter(([key, value]) => key !== dir && value === true);
    const kept = open ? [...others, [dir, true] as [string, boolean]] : others;
    return Object.fromEntries(kept.slice(-MaxUnfoldedProjects));
}

// An async function: a write that throws (no backend yet) fails as a promise, whose failure is only logged.
async function writeSetting(value: Unfolded): Promise<void> {
    await RpcApi.SetConfigCommand(TabRpcClient, { [CicdActionsKey]: value });
}

// The fold of a project's actions and the way to change it. The click shows at once; the setting's own value takes over
// when it arrives, so another view's choice is followed too.
export function useCicdActionsOpen(dir: string): [boolean, (open: boolean) => void] {
    const saved = useAtomValue(getSettingsKeyAtom(CicdActionsKey));
    const [asked, setAsked] = useState<boolean>(null);
    useEffect(() => setAsked(null), [saved, dir]);
    const change = useCallback(
        (open: boolean) => {
            setAsked(open);
            const current = globalStore.get(getSettingsKeyAtom(CicdActionsKey));
            writeSetting(actionsOpenMap(current, dir, open)).catch((e) => {
                console.log("cicd: could not save the fold of the actions", e);
                setAsked(null);
            });
        },
        [dir]
    );
    return [asked ?? actionsOpenOf(saved, dir), change];
}
