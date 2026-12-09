// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Where the sign-in sheet (agent-accounts-signin-sheet.tsx) is drawn (FR-ACCT-002, #2904): docked on the right of a Settings screen while
// the window is wide enough for both (SignInDock), or as a dialog over the window (SignInDialogs, mounted once in every
// window by the accounts host). A sheet is in one of the two at a time, so its terminal and its browser are drawn once. The
// sheet loads on the first sign-in, out of the JS every tab view loads up front (NFR-PERF-003, bundle.initialJsMB).

import { useAtomValue } from "jotai";
import { lazy, Suspense, useEffect, useState } from "react";
import { AccountSignIn } from "./agent-accounts-signin";
import { sheetFits } from "./agent-accounts-signin-sheet-model";

const Sheet = lazy(() => import("./agent-accounts-signin-sheet").then((m) => ({ default: m.SignInSheet })));

function windowFits(): boolean {
    return sheetFits(window.innerWidth);
}

// The dock of one Settings screen (owner: its block). It claims the dock while the window is at least 1100 px wide, gives it
// up below that (the sheet becomes a dialog) and when the screen closes (the sheet is put away, its row says Show).
//
// A sheet that changes place is drawn again in the new one: its terminal replays its output, and its pane loads the page it was
// on, which it saves with its tabs like any browser panel (and the shared session keeps the developer signed in to the
// service). Keeping the two views mounted across places would mean drawing them at one place in the window and laying them
// over a slot of the dock or the dialog, which no test can prove for a live web view and a terminal: it waits for a trial in
// the app.
export function SignInDock({ owner }: { owner: string }) {
    const model = AccountSignIn.getInstance();
    const dock = useAtomValue(model.dockAtom);
    const sheets = useAtomValue(model.sheetsAtom);
    const [fits, setFits] = useState(windowFits);
    useEffect(() => {
        const onResize = () => setFits(windowFits());
        window.addEventListener("resize", onResize);
        return () => window.removeEventListener("resize", onResize);
    }, []);
    useEffect(() => {
        if (fits && dock == null) {
            model.claimDock(owner);
        }
    }, [fits, dock, owner, model]);
    useEffect(() => {
        if (!fits) {
            model.releaseDock(owner, "narrow");
        }
    }, [fits, owner, model]);
    useEffect(() => () => model.releaseDock(owner, "gone"), [owner, model]);
    if (dock !== owner) {
        return null;
    }
    const docked = Object.values(sheets).find((s) => s.placement === "docked" && s.shown);
    if (docked == null) {
        return null;
    }
    return (
        <Suspense fallback={null}>
            <Sheet id={docked.accountId} form="docked" />
        </Suspense>
    );
}

// The sheet as a dialog: the first one waiting for a place, so two dialogs never stack.
export function SignInDialogs() {
    const sheets = useAtomValue(AccountSignIn.getInstance().sheetsAtom);
    const dialog = Object.values(sheets).find((s) => s.placement === "dialog" && s.shown);
    if (dialog == null) {
        return null;
    }
    return (
        <Suspense fallback={null}>
            <Sheet key={dialog.accountId} id={dialog.accountId} form="dialog" />
        </Suspense>
    );
}
