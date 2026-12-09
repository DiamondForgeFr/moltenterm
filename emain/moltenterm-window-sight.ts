// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Whether anybody can see a window (#2849): it is not minimised and it is shown. This is the main process's own half of
// the tab activity model (moltenterm-tab-activity.ts, whose windowActivityOf reads the same two answers for the
// renderers), kept apart so that emain-window.ts, which that file imports, can use it. A window that is shown without
// the focus is seen.

export type SightWindow = {
    isDestroyed(): boolean;
    isMinimized(): boolean;
    isVisible(): boolean;
};

export function windowIsSeen(win: SightWindow): boolean {
    return win != null && !win.isDestroyed() && !win.isMinimized() && win.isVisible();
}

// Whether a window's views are placed on this tick of its position poll. A window that was never shown is created hidden
// and loads its first view before it shows: it is placed meanwhile, as it always was. One that was shown and is now
// minimised or hidden is not, until it shows again.
export function viewsNeedPlacing(win: SightWindow, shownOnce: boolean): boolean {
    return !shownOnce || windowIsSeen(win);
}
