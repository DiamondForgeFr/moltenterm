// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Mounted once beside the workspace sheet's host, in every window (#2688): it shows the dialogs a menu asks for, the form
// that adds an account and the question before a terminal where an agent works is reopened. The dialogs load on their first
// use, out of the JS every tab view loads up front (NFR-PERF-003, bundle.initialJsMB).

import { useAtomValue } from "jotai";
import { lazy, Suspense } from "react";
import { AccountsDialogs } from "./agent-accounts-actions";

const Dialogs = lazy(() => import("./agent-accounts-ui").then((m) => ({ default: m.AgentAccountsDialogs })));

export function AgentAccountsHost() {
    const model = AccountsDialogs.getInstance();
    const add = useAtomValue(model.addAtom);
    const reopen = useAtomValue(model.reopenAtom);
    if (add == null && reopen == null) {
        return null;
    }
    return (
        <Suspense fallback={null}>
            <Dialogs />
        </Suspense>
    );
}
