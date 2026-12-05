// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Mounted once by the rail, in every tab view: it shows the sheet of the open request, and picks up a double-click
// handed over by the tab view the window switched away from. The sheet loads on its first opening, out of the JS
// every tab view loads up front (NFR-PERF-003, bundle.initialJsMB).

import { atoms } from "@/app/store/global";
import { useAtomValue } from "jotai";
import { lazy, Suspense, useEffect } from "react";
import { AgentAccountsHost } from "./settings/agent-accounts-host";
import { listenWorkspaceMenu, openWorkspaceEditor, pickUpWorkspaceEdit, WorkspaceEditModel } from "./workspace-edit";
import { WorkspaceEditIntentKey } from "./workspace-edit-model";
import { canCloseWorkspace } from "./workspace-reset-model";

const WorkspaceEditSheet = lazy(() =>
    import("./workspace-edit-sheet").then((m) => ({ default: m.WorkspaceEditSheet }))
);
const ProjectSheet = lazy(() => import("./project-sheet").then((m) => ({ default: m.ProjectSheet })));

export function WorkspaceEditHost({ entries }: { entries: { id: string }[] }) {
    const model = WorkspaceEditModel.getInstance();
    const request = useAtomValue(model.requestAtom);
    const ws = useAtomValue(atoms.workspace);
    const staticTabId = useAtomValue(atoms.staticTabId);
    const close = () => model.close();
    useEffect(() => {
        listenWorkspaceMenu();
        const onStorage = (e: StorageEvent) => {
            if (e.key === WorkspaceEditIntentKey) {
                pickUpWorkspaceEdit();
            }
        };
        window.addEventListener("storage", onStorage);
        return () => window.removeEventListener("storage", onStorage);
    }, []);
    useEffect(() => {
        pickUpWorkspaceEdit();
    }, [ws?.oid, ws?.activetabid, staticTabId]);
    // The dialogs of the agent accounts (the add form, the reopen question) open from menus anywhere in the window (#2688).
    const accounts = <AgentAccountsHost />;
    if (request == null) {
        return accounts;
    }
    if (request.sheet === "project") {
        return (
            <>
                {accounts}
                <Suspense fallback={null}>
                    <ProjectSheet
                        key={`${request.workspaceId}:${request.projectId ?? ""}`}
                        workspaceId={request.workspaceId}
                        projectId={request.projectId}
                        onBack={() => openWorkspaceEditor(request.workspaceId)}
                        onClose={close}
                    />
                </Suspense>
            </>
        );
    }
    return (
        <>
            {accounts}
            <Suspense fallback={null}>
                <WorkspaceEditSheet
                    key={request.workspaceId}
                    workspaceId={request.workspaceId}
                    closable={canCloseWorkspace(entries, request.workspaceId)}
                    onClose={close}
                />
            </Suspense>
        </>
    );
}
