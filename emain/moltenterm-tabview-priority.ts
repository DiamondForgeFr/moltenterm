// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Tab view scheduling priority (#450, FR-PERF-004, DS-PERF-005). Chromium backgrounds the renderer of a view that is
// not shown: the hot spare and a view still loading off-screen ran at macOS priority 4 (background QoS, efficiency
// cores only) while the on-screen view ran at 47, so on a busy machine the first tab took 80 to 90 s. Turning a view's
// background throttling off makes Chromium treat it as shown and raises its process at once; it is per view, so the
// views kept hidden keep Chromium's normal backgrounding. A raised view is restored once it is on screen (Chromium only
// lowers it again when it is next hidden), and the spare is raised only while no view is being brought on screen, so
// it never competes with the view the user waits for.
//
// Raising is for loading, not for waiting (#2848). A spare whose page has loaded has nothing left to boot: it gives its
// priority back (settleTabViewPriority) and waits throttled like any hidden view, until a tab takes it, which raises it
// again at once (raiseTabViewPriority). Before, it stayed raised for as long as it waited: an idle renderer at the
// foreground priority per window. Electron 45, the pinned one, goes both ways on a page nobody can see: turning
// throttling off shows it, and allowing it again hides it again (spec/api-web-contents.spec.ts, "on a page nobody can
// see"). Throttling off also changes what the page reports: document.visibilityState is "visible" whether or not anyone
// sees it. What the frontend pauses on it (the terminals' WebGL release, the stores that stop polling) therefore pauses
// only on a throttled view, and three kinds of view are not: the spare while it loads, a view while its show runs, and a
// page an agent controls (moltenterm-browseragent.ts), which is meant to keep running. The tests of
// moltenterm-window-queue.test.ts ("the spare's priority and the pages' visibility") and of
// moltenterm-browseragent.test.ts pin that, and the activity model reads the workspace and the window besides the
// document (frontend/moltenterm-shell/tab-activity-model.ts).
//
// The setting moltenterm:tabviewpriority set to false restores the previous behaviour (reversible for one release).

export const TabViewPrioritySetting = "moltenterm:tabviewpriority";

export type PriorityView = {
    isDestroyed: boolean;
    webContents: { setBackgroundThrottling(allowed: boolean): void; isDestroyed(): boolean };
};

type PriorityState = {
    enabled: boolean;
    raised: WeakSet<object>;
    // Views whose page has loaded: the spare's own raise has nothing left to speed up (only taking it raises it again).
    loaded: WeakSet<object>;
    showing: number;
    currentSpare: () => PriorityView;
};

const state: PriorityState = {
    enabled: true,
    raised: new WeakSet<object>(),
    loaded: new WeakSet<object>(),
    showing: 0,
    currentSpare: null,
};

export function noteTabViewPrioritySetting(fullConfig: FullConfigType) {
    state.enabled = (fullConfig?.settings as Record<string, unknown>)?.[TabViewPrioritySetting] !== false;
}

export function isTabViewPriorityEnabled(): boolean {
    return state.enabled;
}

export function isTabViewPriorityRaised(view: PriorityView): boolean {
    return view != null && state.raised.has(view);
}

function isLive(view: PriorityView): boolean {
    return view != null && !view.isDestroyed && !view.webContents.isDestroyed();
}

export function raiseTabViewPriority(view: PriorityView) {
    if (!state.enabled || !isLive(view) || state.raised.has(view)) {
        return;
    }
    state.raised.add(view);
    view.webContents.setBackgroundThrottling(false);
}

export function restoreTabViewPriority(view: PriorityView) {
    if (view == null || !state.raised.has(view)) {
        return;
    }
    state.raised.delete(view);
    if (!isLive(view)) {
        return;
    }
    view.webContents.setBackgroundThrottling(true);
}

// The page of the view has loaded and nothing else is booting in it (#2848): the spare gives its priority back, so it
// waits throttled, hidden to Chromium and to its page, and is never raised again for its loading (the end of a window
// action skips it). Whoever takes it raises it, which is not a loading raise and is not skipped.
export function settleTabViewPriority(view: PriorityView) {
    if (view == null) {
        return;
    }
    state.loaded.add(view);
    restoreTabViewPriority(view);
}

function raiseWhileLoading(view: PriorityView) {
    if (view == null || state.loaded.has(view)) {
        return;
    }
    raiseTabViewPriority(view);
}

// `currentSpare` is read when the spare is raised: by then it may have been taken for a tab, or replaced.
export function raiseSparePriority(currentSpare: () => PriorityView) {
    state.currentSpare = currentSpare;
    if (state.showing > 0) {
        return;
    }
    raiseWhileLoading(currentSpare());
}

// Brackets the work of bringing a view on screen (a window action); the spare waits for the last one to end.
export function beginTabViewWork() {
    state.showing++;
}

export function endTabViewWork() {
    state.showing = Math.max(0, state.showing - 1);
    if (state.showing > 0 || state.currentSpare == null) {
        return;
    }
    raiseWhileLoading(state.currentSpare());
}

export function resetTabViewPriorityForTests() {
    state.enabled = true;
    state.raised = new WeakSet<object>();
    state.loaded = new WeakSet<object>();
    state.showing = 0;
    state.currentSpare = null;
}
