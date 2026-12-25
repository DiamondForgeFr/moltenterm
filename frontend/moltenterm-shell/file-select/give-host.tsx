// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What the file panel gives its give dialog (FR-FILE-006 AC-13): the agents of the panel's own tab, the bound the panel
// shows, the home folder and the panel's block. The panel asks for the dialog with `open`, which answers once the dialog
// closed, and draws `element`. The agents of other tabs are never read: the tab is the panel's, never one a caller names.

import type { TabModel } from "@/app/store/tab-model";
import { useAtomValue, type Atom } from "jotai";
import { useCallback, useMemo, useState, type ReactNode } from "react";
import { AgentStates } from "../agent-state-store";
import type { FileConfineScope } from "../file-confine/file-confine";
import { getHomeDir } from "../tab-identity-ui";
import { GiveDialog } from "./give-dialog";
import { tabAgentsAtom } from "./give-model";
import type { ActionDone } from "./selection-actions";

export type GiveHostSource = {
    blockId: string;
    tabModel: TabModel;
    scopeAtom: Atom<FileConfineScope>;
};

type Request = {
    paths: string[];
    conn: string;
    settle: (done: ActionDone | void) => void;
};

export function useGiveHost(source: GiveHostSource): {
    open: (paths: string[], conn: string) => Promise<ActionDone | void>;
    element: ReactNode;
} {
    const { blockId, tabModel, scopeAtom } = source;
    const agentsAtom = useMemo(() => tabAgentsAtom(tabModel.tabAtom, AgentStates.getInstance().dataAtom), [tabModel]);
    const agents = useAtomValue(agentsAtom);
    const scope = useAtomValue(scopeAtom);
    const [request, setRequest] = useState<Request>(null);
    const open = useCallback(
        (paths: string[], conn: string) =>
            new Promise<ActionDone | void>((settle) => setRequest({ paths, conn, settle })),
        []
    );
    const element =
        request == null ? null : (
            <GiveDialog
                panelBlockId={blockId}
                paths={request.paths}
                conn={request.conn}
                scope={scope}
                agents={agents}
                home={getHomeDir()}
                onClose={(done) => {
                    request.settle(done);
                    setRequest(null);
                }}
            />
        );
    return { open, element };
}
