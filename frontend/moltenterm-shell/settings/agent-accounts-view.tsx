// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The account of one agent as a surface shows it (FR-ACCT-007, FR-ACCT-015, #2906): the pane's header, the agent's card in the
// side panel and the companion all read the same view, paneAccountView, over the same sources: the list, the pane's own
// choices, its workspace's and its context's, and what wavesrv knows of the folder the agent runs on. A card or a companion
// reads it once, in a scope, and the parts of the surface read it from there; the scope is mounted only while the setting
// gives some agent two accounts, so a window without that reads no list and asks nothing.

import { atoms } from "@/app/store/global";
import { getWaveObjectAtom, makeORef } from "@/app/store/wos";
import { NullAtom } from "@/util/util";
import { Atom, useAtomValue } from "jotai";
import { createContext, useContext, type ReactNode } from "react";
import type { AgentStateInfo } from "../agent-state-model";
import { useContextOf } from "../contexts/context-store";
import { useT } from "../i18n/i18n";
import { hasMultiAccount, paneAccountView, type PaneAccountView } from "./agent-accounts-model";
import { usePaneAccount } from "./agent-accounts-pane";
import { useAccountsActive, useAgentAccounts } from "./agent-accounts-store";

const NullBlockAtom = NullAtom as Atom<Block>;
const NullWorkspaceAtom = NullAtom as Atom<Workspace>;

// workspaceId is the workspace the agent's card or companion belongs to; empty for the window's own (a pane's header).
export function useAgentAccountView(blockId: string, workspaceId: string, agent: AgentStateInfo): PaneAccountView {
    const t = useT();
    const list = useAgentAccounts();
    const block = useAtomValue(blockId ? getWaveObjectAtom<Block>(makeORef("block", blockId)) : NullBlockAtom);
    const current = useAtomValue(atoms.workspace);
    const elsewhere = !!workspaceId && workspaceId !== current?.oid;
    const other = useAtomValue(
        elsewhere ? getWaveObjectAtom<Workspace>(makeORef("workspace", workspaceId)) : NullWorkspaceAtom
    );
    const ws = elsewhere ? other : current;
    const context = useContextOf(ws);
    const multi = !!blockId && hasMultiAccount(list);
    const pane = usePaneAccount(blockId, multi && agent?.agent != null, `${agent?.agent}:${agent?.started}`);
    if (!multi) {
        return null;
    }
    return paneAccountView({
        list,
        runningAgent: agent?.agent ?? "",
        pane,
        blockMeta: block?.meta,
        workspaceMeta: ws?.meta,
        contextAccounts: context?.accounts,
        t,
    });
}

const AgentAccountContext = createContext<PaneAccountView>(null);

export function AgentAccountScope({ info, children }: { info: AgentStateInfo; children: ReactNode }) {
    const active = useAccountsActive();
    return active && info?.blockid ? <ActiveAccountScope info={info}>{children}</ActiveAccountScope> : <>{children}</>;
}

function ActiveAccountScope({ info, children }: { info: AgentStateInfo; children: ReactNode }) {
    const view = useAgentAccountView(info.blockid, info.workspaceid, info);
    return <AgentAccountContext.Provider value={view}>{children}</AgentAccountContext.Provider>;
}

// The account the scope above reads, or null: no scope, fewer than two accounts, or an agent with no account to show.
export function useScopedAccount(): PaneAccountView {
    return useContext(AgentAccountContext);
}
