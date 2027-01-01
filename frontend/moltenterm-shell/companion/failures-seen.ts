// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Which failures of a terminal's sub-agents the developer saw (#3211), kept in the terminal's meta: a window that restarts, or
// another one, does not show them again as new. wavesrv stores it as any other meta and lets no terminal write it
// (pkg/molten/metaguard), so no agent hides its own failure.

import { getBlockMetaKeyAtom } from "@/app/store/global";
import { globalStore } from "@/app/store/jotaiStore";
import { makeORef } from "@/app/store/wos";
import { RpcApi } from "@/app/store/wshclientapi";
import { TabRpcClient } from "@/app/store/wshrpcutil";
import { fireAndForget } from "@/util/util";
import { Atom } from "jotai";
import { allFailuresSeen, readFailuresSeen, unseenFailures, type SubagentFacts } from "./subagents-at-work";

export const FailuresSeenMetaKey = "molten:agentfailuresseen";

// The record as it is kept (readFailuresSeen reads it).
export function failuresSeenAtom(terminalBlockId: string): Atom<unknown> {
    return getBlockMetaKeyAtom(terminalBlockId, FailuresSeenMetaKey as keyof MetaType) as Atom<unknown>;
}

export function hasUnseenFailures(terminalBlockId: string, subs: SubagentFacts[]): boolean {
    return unseenFailures(subs, readFailuresSeen(globalStore.get(failuresSeenAtom(terminalBlockId)))).length > 0;
}

// The developer has the failures of these sub-agents in front of them. Nothing is written when they saw them already.
export function markFailuresSeen(terminalBlockId: string, subs: SubagentFacts[]) {
    if (!terminalBlockId || !hasUnseenFailures(terminalBlockId, subs)) {
        return;
    }
    fireAndForget(async () => {
        await RpcApi.SetMetaCommand(TabRpcClient, {
            oref: makeORef("block", terminalBlockId),
            meta: { [FailuresSeenMetaKey]: allFailuresSeen(subs) } as MetaType,
        });
    });
}
