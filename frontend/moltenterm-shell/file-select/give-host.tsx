// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What the file panel gives its give dialog (FR-FILE-006 AC-13): the agents of the panel's own tab, the bound the panel
// shows, the home folder and the panel's block. The panel's view draws this once, outside its listing (a folder change
// mounts the listing again, and would take the dialog and the answer of a giving with it): the dialog's own state is the
// panel model's (give-host-model.ts), this draws it when there is one. The agents of other tabs are never read: the tab
// is the panel's, never one a caller names.

import type { TabModel } from "@/app/store/tab-model";
import { useAtomValue, type Atom } from "jotai";
import { useMemo } from "react";
import { AgentStates } from "../agent-state-store";
import type { FileConfineScope } from "../file-confine/file-confine";
import { getHomeDir } from "../tab-identity-ui";
import { GiveDialog } from "./give-dialog";
import type { GiveHostModel } from "./give-host-model";
import { tabAgentsAtom } from "./give-model";

export type GiveHostProps = {
    model: GiveHostModel;
    tabModel: TabModel;
    scopeAtom: Atom<FileConfineScope>;
};

export function GiveHost({ model, tabModel, scopeAtom }: GiveHostProps) {
    const agentsAtom = useMemo(() => tabAgentsAtom(tabModel.tabAtom, AgentStates.getInstance().dataAtom), [tabModel]);
    const agents = useAtomValue(agentsAtom);
    const scope = useAtomValue(scopeAtom);
    const draft = useAtomValue(model.draftAtom);
    if (draft == null) {
        return null;
    }
    return <GiveDialog model={model} draft={draft} scope={scope} agents={agents} home={getHomeDir()} />;
}
