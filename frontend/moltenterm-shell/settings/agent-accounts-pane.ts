// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The account the agent of a pane really runs on (FR-ACCT-007, #2688), as wavesrv knows it: the folder its launcher
// reported, mapped to an account. It is asked when the pane's agent starts and when its state changes, and only while an
// agent has two accounts or more: before that, a header shows nothing and nobody pays for a call.

import { globalStore } from "@/app/store/jotaiStore";
import { fireAndForget } from "@/util/util";
import { atom, PrimitiveAtom } from "jotai";
import { useEffect, useState } from "react";
import { buttonMenuAnchor, type MenuAnchor } from "../menu/menu-anchor";
import type { AccountPane } from "./agent-accounts-model";
import { AgentAccounts } from "./agent-accounts-store";

// The pane's account menu, asked for from a surface that is not its header (#3159): the command panel's "Change account" and
// the companion's account row. The header holds what the menu needs, so it opens it, under the element that was clicked.
export type AccountMenuRequest = { blockId: string; under: MenuAnchor };
export const accountMenuRequestAtom = atom(null) as PrimitiveAtom<AccountMenuRequest>;

export function requestAccountMenu(blockId: string, under: Element) {
    if (under == null) {
        return;
    }
    globalStore.set(accountMenuRequestAtom, { blockId, under: buttonMenuAnchor(under) });
}

export function usePaneAccount(blockId: string, enabled: boolean, runKey: string): AccountPane {
    const [pane, setPane] = useState<AccountPane>(null);
    useEffect(() => {
        if (!blockId || !enabled) {
            setPane(null);
            return;
        }
        let current = true;
        fireAndForget(async () => {
            try {
                const rtn = await AgentAccounts.getInstance().pane(blockId);
                if (current) {
                    setPane(rtn ?? null);
                }
            } catch (e) {
                console.log("agent accounts: the pane's account could not be read", e);
            }
        });
        return () => {
            current = false;
        };
    }, [blockId, enabled, runKey]);
    return pane;
}
