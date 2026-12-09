// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Mounted once beside the workspace sheet's host, in every window (#2688): it shows the dialogs a menu asks for, the form
// that adds an account and the question before a terminal where an agent works is reopened. The dialogs load on their first
// use, out of the JS every tab view loads up front (NFR-PERF-003, bundle.initialJsMB).

import { useAtomValue } from "jotai";
import { lazy, Suspense } from "react";
import { AccountsDialogs } from "./agent-accounts-actions";
import { SignInDialogs } from "./agent-accounts-signin-sheet-host";

const Dialogs = lazy(() => import("./agent-accounts-ui").then((m) => ({ default: m.AgentAccountsDialogs })));

// The sign-in sheet of an account that signs in where no Settings screen holds its dock (the + menu, a pane's header, the
// workspace sheet, a narrow window) is a dialog, drawn here (#2904).
export function AgentAccountsHost() {
    const model = AccountsDialogs.getInstance();
    const add = useAtomValue(model.addAtom);
    const reopen = useAtomValue(model.reopenAtom);
    return (
        <>
            {add != null || reopen != null ? (
                <Suspense fallback={null}>
                    <Dialogs />
                </Suspense>
            ) : null}
            <SignInDialogs />
        </>
    );
}
