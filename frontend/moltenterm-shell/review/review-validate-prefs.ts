// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Whether the technical summary of the Validate window's Explanation step is open (FR-REV-038 AC2): folded at first, and
// as the developer leaves it for the next pull requests. A MoltenTerm setting, not the page's storage: the private app
// session's localStorage is in memory only (local-storage-guard.test.ts), so a choice kept there would jump back at each start.

import { getSettingsKeyAtom } from "@/app/store/global";
import { RpcApi } from "@/app/store/wshclientapi";
import { TabRpcClient } from "@/app/store/wshrpcutil";
import { fireAndForget } from "@/util/util";
import { useAtomValue } from "jotai";
import { useCallback, useEffect, useState } from "react";

export const ValidateTechKey = "moltenterm:validatetech";

// An async function: a write that fails is a promise that rejects, and the failure is only logged.
export async function writeValidateTech(open: boolean): Promise<void> {
    await RpcApi.SetConfigCommand(TabRpcClient, { [ValidateTechKey]: open });
}

export function useValidateTech(): { open: boolean; setOpen: (open: boolean) => void } {
    const saved = useAtomValue(getSettingsKeyAtom(ValidateTechKey)) ?? false;
    // The click shows at once; the setting follows and takes over once it arrives.
    const [local, setLocal] = useState<boolean>(null);
    useEffect(() => setLocal(null), [saved]);
    const setOpen = useCallback((open: boolean) => {
        setLocal(open);
        fireAndForget(async () => {
            try {
                await writeValidateTech(open);
            } catch (e) {
                console.log("[review] the fold of the technical summary could not be saved", e);
            }
        });
    }, []);
    return { open: local ?? saved, setOpen };
}
