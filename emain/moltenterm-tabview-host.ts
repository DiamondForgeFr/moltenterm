// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The tab view host (#461, FR-PERF-015, DS-PERF-013): every tab view's lifecycle in one place, along the state machine
// of emain/moltenterm-tabview-machine.ts. It owns the hot spare and the tab view cache (Wave's, in emain-tabview.ts
// until #461), gives a view to a tab, shows it in its window (the init, readiness, retry, activation and positioning
// that lived in emain-window.ts), destroys it, and runs what concerns every view: the sweep of deleted tabs (#448), the
// hidden view budget (#454), the wake refresh (#199) and the paint check of a reused view (#223). A window asks it for
// a view; its allLoadedTabViews and activeTabView read it.
//
// One readiness deadline per window action (#449, extended once by #450's retry) bounds every wait on a view here: the
// spare, a fresh view, the init, wave-ready and the reinit of a reused view.

import { ClientService, ObjectService } from "@/app/store/services";
import { RpcApi } from "@/app/store/wshclientapi";
import { fireAndForget } from "@/util/util";
import { getGlobalIsQuitting, getGlobalIsRelaunching } from "./emain-activity";
import { isDev } from "./emain-platform";
import { getOrCreateWebViewForTab, WaveTabView } from "./emain-tabview";
import type { WaveBrowserWindow } from "./emain-window";
import { getAllWaveWindows, getWaveWindowById, getWaveWindowByWebContentsId } from "./emain-window";
import { ElectronWshClient } from "./emain-wsh";
import { ActionRun, isSuperseded, readinessDeadlineMs } from "./moltenterm-action-queue";
import { hostsBrowserPage, hostsControlledTab } from "./moltenterm-browseragent";
import { onAppIpc } from "./moltenterm-privileged-ipc";
import { acquireReadyView, awaitViewInitialized } from "./moltenterm-spare-ready";
import { cancelLandingWatch, watchLandedView } from "./moltenterm-switch-landing-live";
import {
    beginShowingTabView,
    endShowingTabView,
    hideParkedTabView,
    noteTabViewLeftScreenForBudget,
    revealTabView,
} from "./moltenterm-tabview-budget";
import { makeHiddenTabViewBudget } from "./moltenterm-tabview-budget-live";
import { TabViewRegistry, TabViewSnapshotEntry } from "./moltenterm-tabview-machine";
import {
    noteTabViewPrioritySetting,
    raiseSparePriority,
    raiseTabViewPriority,
    restoreTabViewPriority,
    settleTabViewPriority,
} from "./moltenterm-tabview-priority";
import { checkReusedTabViewPainted, noteTabViewLeftScreen } from "./moltenterm-tabview-repaint";
import { makeTabViewSweeper } from "./moltenterm-tabview-sweep";
import { followPageTitle } from "./moltenterm-window-title-sync";
import {
    awaitArrivingPanels,
    coverArrivingView,
    coverGrace,
    finishArrivingView,
    pruneDeletedSwitchPictures,
    switchWaitingView,
    wearAhead,
} from "./moltenterm-switch-picture-live";
import {
    loadPendingPage,
    makePendingPage,
    PendingLiveView,
    PendingPage,
    ViewPendingActionChannel,
    ViewPendingController,
    ViewPendingState,
} from "./moltenterm-view-pending";
import { applyActiveViewLook } from "./moltenterm-window-look";
import { MoltentermReinitTimeoutMs, nextWaveReady, withTimeout } from "./moltenterm-workspace-switch";

// false restores the previous behaviour where the host changed it, for one release: a new tab is shown at once while it
// loads (Wave's flow), the paint check judges whatever the window's state, the cache evictions take any view that is not
// active, a view kept by another window is reused as it is, and invalid transitions are only logged.
export const TabViewHostSetting = "moltenterm:tabviewhost";

// How long a window that shows no view yet (a launch) keeps waiting, after the retry, on a first view whose renderer is
// alive and still booting (#1665). A cold start on a loaded machine can take longer than both readiness periods, and
// dropping that view only left the window on the failed page: there is no other view to fall back to. A renderer
// that crashed or went away ends the wait at once.
export const MoltentermLaunchViewPatienceMs = 120000;
const LaunchViewPollMs = 1000;

// Wave's default, changed by window:maxtabcachesize; #454's budget normally keeps far fewer.
const DefaultMaxCacheSize = 10;
// A view taken this recently is in the middle of a switch (Wave's tryEvictEntry).
const RecentlyUsedMs = 1000;

// A view that missed its readiness deadline twice (the action fails and offers Reload), as opposed to an action
// stopped for another reason (superseded, its tab deleted) (#450).
export class ReadinessError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "ReadinessError";
    }
}

let hostEnabled = true;

// Strict in dev builds (the unpackaged app, the harness) and in the unit tests, so every characterization test also
// checks that no invalid transition happens.
const registry = new TabViewRegistry<WaveTabView>({
    strict: () => hostEnabled && (isDev || process.env.VITEST === "true"),
    log: (msg) => console.log(msg),
    now: () => Date.now(),
});

let maxCacheSize = DefaultMaxCacheSize;
let hotSpare: WaveTabView = null;
let cachedClientId: string = null;
const destroyReasons = new WeakMap<WaveTabView, string>();
// Destroyed by a flow that shows the window's next view itself (#1250): a failed or superseded show, the renderer loss
// recovery (#973), the paint check's rebuild (#223).
const reshownByCaller = new WeakSet<WaveTabView>();
// Windows whose views all go because the window closes: nothing is shown again (#1250).
const closingWindows = new WeakSet<WaveBrowserWindow>();

export function noteTabViewHostSettings(settings: Record<string, unknown>) {
    const next = settings?.[TabViewHostSetting] !== false;
    if (next !== hostEnabled) {
        console.log("[#461] tab view host", next ? "on" : "off (previous behaviour)");
    }
    hostEnabled = next;
}

export function isTabViewHostEnabled(): boolean {
    return hostEnabled;
}

// For DevTools and the harness: the state of every view.
export function tabViewHostSnapshot(): TabViewSnapshotEntry[] {
    return registry.snapshot();
}

export function invalidTabViewTransitions(): number {
    return registry.invalidCount;
}

// From the main process's DevTools or the harness: globalThis.moltenTabViewHost.snapshot().
(globalThis as any).moltenTabViewHost = {
    snapshot: tabViewHostSnapshot,
    invalidTransitions: invalidTabViewTransitions,
    enabled: () => hostEnabled,
};

function makeTabView(fullConfig: FullConfigType): WaveTabView {
    const view = new WaveTabView(fullConfig);
    registry.add(view);
    return view;
}

// --- hot spare

export function ensureHotSpareTab(fullConfig: FullConfigType) {
    console.log("ensureHotSpareTab");
    if (hotSpare != null) {
        return;
    }
    hotSpare = makeTabView(fullConfig);
    // The spare loads at the foreground priority, once no view is being shown (#450), and waits throttled once it has
    // loaded (#2848).
    noteTabViewPrioritySetting(fullConfig);
    raiseSparePriority(() => hotSpare);
    throttleSpareOnceLoaded(hotSpare);
}

// A spare whose page has loaded has nothing left to boot: it gives its foreground priority back until a tab takes it
// (#2848). Loaded is the renderer's own "ready" (it listens for wave-init) and the end of the page's loading, so a
// page still fetching its last resources keeps the priority. A spare taken meanwhile is the taker's: its raise is
// restored by the window action that shows it.
function throttleSpareOnceLoaded(spare: WaveTabView) {
    const settle = () => {
        if (hotSpare === spare && !spare.isDestroyed) {
            settleTabViewPriority(spare);
        }
    };
    void spare.initPromise.then(() => {
        if (spare.isDestroyed || spare.webContents.isDestroyed()) {
            return;
        }
        if (spare.webContents.isLoading()) {
            spare.webContents.once("did-stop-loading", settle);
            return;
        }
        settle();
    });
}

export function getSpareTab(fullConfig: FullConfigType): WaveTabView {
    setTimeout(() => ensureHotSpareTab(fullConfig), 500);
    if (hotSpare != null) {
        const rtn = hotSpare;
        hotSpare = null;
        console.log("getSpareTab: returning hotspare");
        return rtn;
    }
    console.log("getSpareTab: creating new tab");
    return makeTabView(fullConfig);
}

export function isHotSpareTab(tabView: WaveTabView): boolean {
    return tabView != null && tabView === hotSpare;
}

// The spare is a hidden view too, stale after a long sleep (#199); the next ensureHotSpareTab makes a new one.
export function discardHotSpareTab() {
    if (hotSpare == null) {
        return;
    }
    const spare = hotSpare;
    hotSpare = null;
    destroyTabView(spare, "spare discarded");
}

// A view taken for a superseded switch was never given a tab; it becomes the spare again (rapid clicks then cost no new
// renderer), unless another spare was made meanwhile (#449).
function returnSpareTab(tabView: WaveTabView) {
    if (hotSpare == null && !tabView.isDestroyed) {
        console.log("returnSpareTab: unused view kept as the hot spare");
        hotSpare = tabView;
        throttleSpareOnceLoaded(tabView);
        return;
    }
    destroyTabView(tabView, "unused spare");
}

function withRaisedPriority(tabView: WaveTabView): WaveTabView {
    raiseTabViewPriority(tabView);
    return tabView;
}

// --- the tab view cache

export function setMaxTabCacheSize(size: number) {
    console.log("setMaxTabCacheSize", size);
    maxCacheSize = size;
}

export function getWaveTabView(waveTabId: string): WaveTabView | undefined {
    const rtn = registry.viewForTab(waveTabId);
    if (rtn == null) {
        return undefined;
    }
    rtn.lastUsedTs = Date.now();
    return rtn;
}

// Whether the window has a live view for the tab, without counting it as used.
export function hasTabView(tabId: string, waveWindowId: string): boolean {
    const view = registry.viewForTab(tabId);
    return view != null && registry.windowOf(view) === waveWindowId;
}

// Every live view given to a tab, in a window or still being acquired.
export function getCachedTabViews(): WaveTabView[] {
    return registry.tabViews();
}

function tryEvictEntry(tabView: WaveTabView): boolean {
    if (tabView == null || tabView.isActiveTab) {
        return false;
    }
    // Only a hidden view goes: one still loading or ready is being shown by its window (a wake during a switch).
    if (hostEnabled && registry.stateOf(tabView) !== "hidden") {
        return false;
    }
    // A tab view holding a browser tab an agent drives stays, so its page keeps running and can be read and captured
    // while the tab is hidden (#301, FR-BRW-009); so does one showing a browser panel with a loaded page, driven or
    // not: its page (a sign-in, a form) survives the wake refresh and the cache eviction (#375).
    const wc = tabView.webContents;
    if (!wc.isDestroyed() && (hostsControlledTab(wc.id) || hostsBrowserPage(wc.id))) {
        return false;
    }
    if (Date.now() - tabView.lastUsedTs < RecentlyUsedMs) {
        return false;
    }
    const ww = getWaveWindowById(tabView.waveWindowId);
    if (ww == null) {
        console.log("[error] WaveWindow not found for WaveTabView", tabView.waveTabId);
        destroyTabView(tabView, "no window");
        return true;
    }
    removeWindowTabView(ww, tabView.waveTabId, false);
    return true;
}

// Views tryEvictEntry keeps do not use up the evictions, the next oldest go instead (#375).
function checkAndEvictCache() {
    if (registry.byTab.size <= maxCacheSize) {
        return;
    }
    const sorted = Array.from(registry.byTab.values()).sort((a, b) => {
        if (a.isActiveTab && !b.isActiveTab) {
            return -1;
        }
        return a.lastUsedTs - b.lastUsedTs;
    });
    for (let i = 0; i < sorted.length && registry.byTab.size > maxCacheSize; i++) {
        tryEvictEntry(sorted[i]);
    }
}

// Returns the views it had to keep, for the wake refresh to repaint them when shown (#375).
export function clearTabCache(): WaveTabView[] {
    const kept: WaveTabView[] = [];
    for (const tabView of Array.from(registry.byTab.values())) {
        if (!tryEvictEntry(tabView) && registry.viewForTab(tabView.waveTabId) === tabView) {
            kept.push(tabView);
        }
    }
    return kept;
}

export type AcquiredTabView = { view: WaveTabView; initialized: boolean; fullConfig: FullConfigType };

// The tab's view, or a spare given to the tab and to the window that asked, by the action's readiness deadline. A
// spare that stays silent is replaced instead of awaited forever (#283); the view taken loads at the foreground
// priority (#450). When `cancelled` resolves first (the action was superseded), the view taken goes back as the hot
// spare and null is returned (#449).
export async function acquireViewForTab(
    waveWindowId: string,
    tabId: string,
    deadline: number,
    cancelled: Promise<void>
): Promise<AcquiredTabView> {
    let cached = getWaveTabView(tabId);
    // A view kept by another window (its workspace now opens here) is not this window's to show: this window builds
    // its own, and the other one's goes with the budget, which knows which views hold work (#68 keeps every view of a
    // workspace left, not only its active tab's).
    const owner = registry.windowOf(cached);
    if (cached != null && hostEnabled && owner !== waveWindowId) {
        console.log("[#461] tab view kept by another window, building one for this window", tabId, owner);
        cached = null;
    }
    if (cached != null) {
        return { view: cached, initialized: true, fullConfig: null };
    }
    const fullConfig = await RpcApi.GetFullConfigCommand(ElectronWshClient);
    noteTabViewPrioritySetting(fullConfig);
    noteTabViewHostSettings(fullConfig?.settings as Record<string, unknown>);
    const acquired = await acquireReadyView(
        () => withRaisedPriority(getSpareTab(fullConfig)),
        () => withRaisedPriority(makeTabView(fullConfig)),
        (msg) => console.log("[#283]", msg),
        deadline,
        cancelled
    );
    if (acquired.cancelled) {
        returnSpareTab(acquired.view);
        return null;
    }
    const tabView = acquired.view;
    tabView.waveWindowId = waveWindowId;
    tabView.lastUsedTs = Date.now();
    registry.assign(tabView, tabId, waveWindowId, "given to a tab");
    tabView.waveTabId = tabId;
    checkAndEvictCache();
    return { view: tabView, initialized: false, fullConfig };
}

// A view still being acquired when its switch is superseded stops waiting at once and goes back as the hot spare; one
// acquired just then is destroyed, never left in the cache without a window that shows it (#449).
export async function acquireWindowTabView(
    win: WaveBrowserWindow,
    tabId: string,
    run: ActionRun
): Promise<[WaveTabView, boolean]> {
    const acquiring = getOrCreateWebViewForTab(win.waveWindowId, tabId, run.deadline, run.whenSuperseded);
    try {
        return await run.race(acquiring);
    } catch (e) {
        fireAndForget(async () => {
            const acquired = await acquiring;
            if (acquired == null) {
                return;
            }
            const [tabView, tabInitialized] = acquired;
            if (!tabInitialized && !registry.entries.get(tabView)?.adopted) {
                destroyTabView(tabView, "acquired for a superseded switch", true);
            }
        });
        throw e;
    }
}

// --- destruction

// The one way a view goes: it leaves the cache, its window's views and its window's screen, then its renderer closes.
// A view on screen is followed by the window's active tab (#1250), unless the caller shows the next view itself.
export function destroyTabView(tabView: WaveTabView, reason: string, callerReshows = false) {
    if (tabView == null) {
        return;
    }
    destroyReasons.set(tabView, reason);
    if (callerReshows) {
        reshownByCaller.add(tabView);
    }
    tabView.destroy();
}

// Covers the window: in it, at its origin, sized and visible. Positioning is by bounds (off-screen views sit at
// -15000), so this, not the active view, is what the window displays.
function coversWindow(win: WaveBrowserWindow, view: WaveTabView): boolean {
    if (view == null || view.isDestroyed || win == null || win.isDestroyed()) {
        return false;
    }
    if (!win.contentView.children.includes(view)) {
        return false;
    }
    const b = view.getBounds();
    return b.x == 0 && b.y == 0 && b.width > 0 && b.height > 0 && view.getVisible();
}

// The window shows its active view, live and alone on screen, and the renderer asking (when given) is that view. A
// renderer that is not the active view, or a window showing another view or none, means emain's idea of the screen and
// the frontend's have drifted apart (#1250).
export function windowShowsItsActiveView(win: WaveBrowserWindow, askingWebContentsId?: number): boolean {
    const active = win.activeTabView;
    if (active == null || !registry.isLive(active) || active.webContents.isDestroyed()) {
        return false;
    }
    if (!coversWindow(win, active)) {
        return false;
    }
    for (const view of windowTabViews(win.waveWindowId).values()) {
        if (view !== active && coversWindow(win, view)) {
            return false;
        }
    }
    return askingWebContentsId == null || askingWebContentsId === active.webContents.id;
}

// A view on screen went (a deleted tab or workspace, the budget, another window taking the tab): the window's active
// tab is shown again, its view recreated if needed, so the window never stays on its placeholder (#1250). Asked once
// the current task is over, so a sweep destroying several views asks once they are all gone.
function reshowAfterDestroy(win: WaveBrowserWindow, reason: string) {
    setTimeout(() => {
        if (win.isDestroyed() || closingWindows.has(win) || getGlobalIsQuitting() || getGlobalIsRelaunching()) {
            return;
        }
        if (windowShowsItsActiveView(win)) {
            return;
        }
        fireAndForget(() => win.queueShowActiveTab(reason));
    }, 0);
}

// WaveTabView.destroy, whoever calls it (the sweep, the budget, the spare's replacement call it directly).
export function noteTabViewDestroying(tabView: WaveTabView) {
    if (!registry.has(tabView)) {
        return;
    }
    const windowId = registry.windowOf(tabView);
    const win = windowId == null ? null : getWaveWindowById(windowId);
    const wasOnScreen = registry.isActive(tabView) || coversWindow(win, tabView);
    const reason = destroyReasons.get(tabView) ?? "destroyed";
    if (!registry.evict(tabView, reason)) {
        return;
    }
    if (hotSpare === tabView) {
        hotSpare = null;
    }
    if (win != null && !win.isDestroyed()) {
        win.contentView.removeChildView(tabView);
        if (wasOnScreen && !reshownByCaller.has(tabView)) {
            console.log("[#1250] the view on screen was destroyed", tabView.waveTabId, reason, win.waveWindowId);
            reshowAfterDestroy(win, reason);
        }
    }
}

// The renderer is gone: closed by destroy, or by itself (a crash, the app quitting).
export function noteTabViewDestroyed(tabView: WaveTabView) {
    if (hotSpare === tabView) {
        hotSpare = null;
    }
    const going = registry.stateOf(tabView) === "evicting";
    registry.destroyed(tabView, going ? "its renderer closed" : "its renderer went away");
}

// --- a window's views

export function windowTabViews(waveWindowId: string): Map<string, WaveTabView> {
    return registry.windowViews(waveWindowId);
}

export function activeWindowTabView(waveWindowId: string): WaveTabView {
    return registry.activeOf(waveWindowId);
}

export function removeWindowTabView(win: WaveBrowserWindow, tabId: string, force: boolean) {
    if (!force && win.activeTabView?.waveTabId == tabId) {
        console.log("cannot remove active tab", tabId, win.waveWindowId);
        return;
    }
    const tabView = windowTabViews(win.waveWindowId).get(tabId);
    if (tabView == null) {
        console.log("removeTabView -- tabView not found", tabId, win.waveWindowId);
        // the tab was never loaded, so just return
        return;
    }
    destroyTabView(tabView, force ? "removed from its window (forced)" : "removed from its window");
}

export function closeWindowTabViews(win: WaveBrowserWindow) {
    closingWindows.add(win);
    windowState(win).pending.hide();
    cancelLandingWatch(win); // nothing is left to check in a window that closes (#2419)
    for (const tabView of windowTabViews(win.waveWindowId).values()) {
        destroyTabView(tabView, "window closed");
    }
}

export function positionWindowTabViews(win: WaveBrowserWindow) {
    if (win.isDestroyed()) {
        return;
    }
    const curBounds = win.getContentBounds();
    const active = win.activeTabView;
    if (active != null) {
        // A view hidden while the budget was on is shown even when the budget has been turned off since (#454).
        revealTabView(active);
        active.positionTabOnScreen(curBounds);
    }
    for (const tabView of windowTabViews(win.waveWindowId).values()) {
        if (tabView == active) {
            continue;
        }
        tabView?.positionTabOffScreen(curBounds);
        hideParkedTabView(tabView);
    }
}

// Makes a view the window's active one; a switch does it only once the view is ready (#449).
function activateTabView(win: WaveBrowserWindow, tabView: WaveTabView, oldActiveView: WaveTabView) {
    registry.activate(win.waveWindowId, tabView, "activated");
    tabView.isActiveTab = true;
    if (oldActiveView != null && oldActiveView !== tabView) {
        oldActiveView.isActiveTab = false;
    }
    // The system's window list reads the window's title, which names its context (FR-SHELL-158, #2476).
    followPageTitle(win, tabView, (view) => getWaveWindowById(view.waveWindowId));
    noteTabViewLeftScreen(oldActiveView);
    noteTabViewLeftScreenForBudget(oldActiveView);
    // the window takes the shown workspace's look at once (#1711)
    applyActiveViewLook(win, tabView);
}

function restoreActiveTabView(win: WaveBrowserWindow, oldActiveView: WaveTabView) {
    if (oldActiveView != null && !registry.isLive(oldActiveView)) {
        oldActiveView = null;
    }
    registry.activate(win.waveWindowId, oldActiveView, "given back after a failed show");
    if (oldActiveView != null) {
        oldActiveView.isActiveTab = true;
        applyActiveViewLook(win, oldActiveView);
    }
}

async function getClientId(): Promise<string> {
    if (cachedClientId != null) {
        return cachedClientId;
    }
    const clientData = await ClientService.GetClientData();
    cachedClientId = clientData?.oid;
    return cachedClientId;
}

// The view runs at the foreground priority until it is on screen, or dropped (#450), and is neither hidden nor
// evicted meanwhile (#454). waitReady shows it only once it has rendered (a workspace switch, #68): until then the
// window keeps showing its current view, and neither a resize nor a superseded switch brings the new one on screen.
export async function showTabViewInWindow(
    win: WaveBrowserWindow,
    tabView: WaveTabView,
    tabInitialized: boolean,
    primaryStartupTab: boolean,
    waitReady: boolean,
    run: ActionRun
) {
    raiseTabViewPriority(tabView);
    beginShowingTabView(tabView);
    try {
        await setTabViewIntoWindow(win, tabView, tabInitialized, primaryStartupTab, waitReady, run);
    } finally {
        endShowingTabView(tabView);
        restoreTabViewPriority(tabView);
    }
}

async function setTabViewIntoWindow(
    win: WaveBrowserWindow,
    tabView: WaveTabView,
    tabInitialized: boolean,
    primaryStartupTab: boolean,
    waitReady: boolean,
    run: ActionRun
) {
    if (win.activeTabView == tabView) {
        return;
    }
    const oldActiveView = win.activeTabView;
    if (!waitReady) {
        activateTabView(win, tabView, oldActiveView);
    }
    registry.adopt(tabView, win.waveWindowId);
    if (!tabInitialized) {
        console.log("initializing a new tab", primaryStartupTab ? "(primary startup)" : "");
        try {
            await initializeTab(win, tabView, primaryStartupTab, waitReady, oldActiveView == null, run);
        } catch (e) {
            // A view that never initialized is dropped, so the next switch builds a new one (#283); so is a view whose
            // action was superseded, or whose tab no longer exists (#449).
            console.log("[#283] initializing a new tab failed, dropping its view", tabView.waveTabId, e);
            // this call made it the active view (Wave's flow), and destroying it may have emptied the slot already
            if (win.activeTabView == tabView || (!waitReady && win.activeTabView == null)) {
                restoreActiveTabView(win, oldActiveView);
            }
            if (!isSuperseded(e) && registry.stateOf(tabView) === "loading") {
                registry.fail(tabView, String(e?.message ?? e));
            }
            destroyTabView(tabView, isSuperseded(e) ? "its switch was superseded" : "it failed to load", true);
            throw e;
        }
        if (waitReady) {
            activateTabView(win, tabView, oldActiveView);
        }
        positionWindowTabViews(win);
        finishArrivingView(win, tabView); // its switch picture dissolves once it has painted (#2375)
        if (oldActiveView != null) {
            watchLandedView(win, tabView); // the switch ends on the view, visible and opaque (#2419)
        }
    } else {
        console.log("reusing an existing tab, calling wave-init", tabView.waveTabId);
        // A page that decoded its switch picture ahead of the click wears it before its reinit, so the frames it draws
        // meanwhile and the first one on screen hold nothing but the picture; any other asks for it and wears it once
        // its reinit is done (#2375).
        const wearing = (await wearAhead(win, tabView)) ? Promise.resolve() : coverArrivingView(win, tabView);
        // A view hidden off-screen is shown again before its reinit (#454).
        revealTabView(tabView);
        const reinitDone = waitReady ? nextWaveReady(tabView) : null;
        tabView.webContents.send("wave-init", tabView.savedInitOpts); // reinit
        if (reinitDone != null) {
            // A superseded switch leaves the reused view off-screen, in the cache (#68, #449).
            await run.race(withTimeout(reinitDone, Math.min(MoltentermReinitTimeoutMs, run.remainingMs())));
            throwIfGone(tabView, "while it reinitialized");
            await coverGrace(win, tabView, wearing);
            throwIfGone(tabView, "while it put its picture on");
            activateTabView(win, tabView, oldActiveView);
        } else {
            await coverGrace(win, tabView, wearing);
            throwIfGone(tabView, "while it put its picture on");
        }
        positionWindowTabViews(win);
        console.log("reused tab on screen", tabView.waveTabId);
        finishArrivingView(win, tabView);
        // A long-hidden view can come back black (#223).
        checkReusedTabViewPainted(win, tabView);
        if (oldActiveView != null) {
            watchLandedView(win, tabView); // the switch ends on the view, visible and opaque (#2419)
        }
    }

    // something is causing the new tab to lose focus so it requires manual refocusing
    tabView.webContents.focus();
    setTimeout(() => {
        if (tabView.webContents && win.activeTabView == tabView && !tabView.webContents.isFocused()) {
            tabView.webContents.focus();
        }
    }, 10);
    setTimeout(() => {
        if (tabView.webContents && win.activeTabView == tabView && !tabView.webContents.isFocused()) {
            tabView.webContents.focus();
        }
    }, 30);
}

// Every wait shares the action's single readiness deadline and stops as soon as a newer action takes over (#449).
async function initializeTab(
    win: WaveBrowserWindow,
    tabView: WaveTabView,
    primaryStartupTab: boolean,
    offScreen: boolean,
    nothingShown: boolean,
    run: ActionRun
) {
    const clientId = await run.race(getClientId());
    // The queue never waits indefinitely on one view's init (#283); a view still loading at the deadline is kept and
    // waited for once more (#450), and longer while it is all a launching window has to show (#1665).
    let viewReady = await run.race(awaitViewInitialized(tabView, run.remainingMs()));
    if (!viewReady && retryAtReadinessDeadline(win, tabView, "init", run)) {
        viewReady = await run.race(awaitViewInitialized(tabView, run.remainingMs()));
    }
    if (!viewReady && nothingShown) {
        viewReady = await awaitLaunchView(tabView, run);
    }
    if (!viewReady) {
        await onReadinessDeadline(win, tabView, "init");
        throw new ReadinessError(`tab view ${tabView.waveTabId} not initialized by the readiness deadline`);
    }
    const winBounds = win.getContentBounds();
    tabView.setBounds({ x: 0, y: 0, width: winBounds.width, height: winBounds.height });
    // Rendered off-screen first, so the previous view stays visible until this one is ready (#68).
    if (offScreen) {
        tabView.positionTabOffScreen(winBounds);
    }
    win.contentView.addChildView(tabView);
    keepPendingPageOnTop(win);
    const wearing = coverArrivingView(win, tabView); // it wears the switch picture before it renders anything (#2375)
    const initOpts: WaveInitOpts = {
        tabId: tabView.waveTabId,
        clientId: clientId,
        windowId: win.waveWindowId,
        activate: true,
    };
    if (primaryStartupTab) {
        initOpts.primaryTabStartup = true;
    }
    tabView.savedInitOpts = { ...initOpts };
    tabView.savedInitOpts.activate = false;
    delete tabView.savedInitOpts.primaryTabStartup;
    const startTime = Date.now();
    console.log(
        "before wave ready, init tab, sending wave-init",
        tabView.waveTabId,
        primaryStartupTab ? "(primary startup)" : ""
    );
    tabView.webContents.send("wave-init", initOpts);
    // Never leave the window on the previous workspace when a renderer does not answer (#68, #449).
    await run.race(withTimeout(tabView.waveReadyPromise, run.remainingMs()));
    if (!tabView.isWaveReady && retryAtReadinessDeadline(win, tabView, "wave-ready", run)) {
        await run.race(withTimeout(tabView.waveReadyPromise, run.remainingMs()));
    }
    if (!tabView.isWaveReady && !(await onReadinessDeadline(win, tabView, "wave-ready"))) {
        throw new Error(`tab view ${tabView.waveTabId} not ready by the readiness deadline`);
    }
    console.log("wave-ready init time", Date.now() - startTime + "ms");
    throwIfGone(tabView, "while it loaded");
    await coverGrace(win, tabView, wearing);
    throwIfGone(tabView, "while it put its picture on");
    // A switch's new view without a picture waits for its panels, off screen, so it never appears half-drawn (#2390).
    if (offScreen && !nothingShown && tabView.isWaveReady) {
        await run.race(awaitArrivingPanels(win, tabView, run.remainingMs()));
        throwIfGone(tabView, "while its panels mounted");
    }
    registry.markReady(tabView, tabView.isWaveReady ? "rendered" : "shown at the readiness deadline (#68)");
}

// A view destroyed while its window waited on it (a sweep, a wake) is never shown: the action fails instead (Wave and
// #68 showed the dead view, a blank window).
function throwIfGone(tabView: WaveTabView, when: string) {
    if (hostEnabled && !registry.isLive(tabView)) {
        throw new Error(`tab view ${tabView.waveTabId} destroyed ${when}`);
    }
}

// The first time an action's readiness deadline passes, a view still loading is kept and gets one more readiness
// period (its renderer is busy, not lost: a new one would start from zero), and the pending state says so. A view
// whose renderer is gone is not waited for (#450).
function retryAtReadinessDeadline(
    win: WaveBrowserWindow,
    tabView: WaveTabView,
    stage: "init" | "wave-ready",
    run: ActionRun
): boolean {
    if (rendererGone(tabView)) {
        return false;
    }
    if (!run.extendOnce(readinessDeadlineMs(isDev))) {
        return false;
    }
    console.log(`[#450] readiness deadline passed (${stage}) for tab ${tabView.waveTabId}, kept, retrying once`);
    raiseTabViewPriority(tabView);
    const state = windowState(win);
    state.pending.setPhase(state.pendingToken, "retrying");
    return true;
}

function rendererGone(tabView: WaveTabView): boolean {
    return tabView.isDestroyed || tabView.webContents.isDestroyed() || tabView.webContents.isCrashed();
}

// The first view of a window that shows nothing else, still booting after the retry (#1665): waited for while its
// renderer lives, up to MoltentermLaunchViewPatienceMs, in slices so a renderer that dies ends the wait.
async function awaitLaunchView(tabView: WaveTabView, run: ActionRun): Promise<boolean> {
    if (rendererGone(tabView)) {
        return false;
    }
    console.log(`[#1665] first view of the window still booting, waiting for it`, tabView.waveTabId);
    const end = Date.now() + MoltentermLaunchViewPatienceMs;
    while (Date.now() < end) {
        const ready = await run.race(awaitViewInitialized(tabView, Math.min(LaunchViewPollMs, end - Date.now())));
        if (ready) {
            return true;
        }
        if (rendererGone(tabView)) {
            console.log(`[#1665] its renderer went away while it booted`, tabView.waveTabId);
            return false;
        }
    }
    return tabView.isInitialized;
}

// The one place a missed readiness deadline is decided (after the retry of #450). Returns whether the view is shown
// anyway: a renderer that initialized is (#68), unless its tab no longer exists (deleted meanwhile, its renderer
// failed on it); one that never initialized is dropped (#283) (#449).
async function onReadinessDeadline(
    win: WaveBrowserWindow,
    tabView: WaveTabView,
    stage: "init" | "wave-ready"
): Promise<boolean> {
    console.log(`[#449] readiness deadline passed (${stage}) for tab ${tabView.waveTabId}`);
    if (isDev) {
        console.log("[dev] showing window for devtools");
        if (!win.isDestroyed() && !win.isVisible()) {
            win.show();
        }
        // the view that missed its deadline, which is not the active one when it loads off-screen
        if (!tabView.webContents.isDestroyed() && !tabView.webContents.isDevToolsOpened()) {
            tabView.webContents.openDevTools();
        }
    }
    if (stage === "init") {
        return false;
    }
    const tab = await ObjectService.GetObject("tab:" + tabView.waveTabId).catch((): WaveObj => null);
    if (tab == null) {
        console.log("[#449] its tab no longer exists, dropping the view", tabView.waveTabId);
        return false;
    }
    return true;
}

// --- a window's pending state (#450, emain/moltenterm-view-pending.ts)

type WindowViewsState = {
    pending: ViewPendingController;
    pendingPage: PendingPage;
    pendingToken: number;
};

const windowStates = new WeakMap<WaveBrowserWindow, WindowViewsState>();

function windowState(win: WaveBrowserWindow): WindowViewsState {
    let state = windowStates.get(win);
    if (state != null) {
        return state;
    }
    state = { pending: null, pendingPage: null, pendingToken: 0 };
    const s = state;
    s.pending = new ViewPendingController({
        liveView: () => pendingLiveView(win),
        showPage: (pendingState) => showPendingPage(win, s, pendingState),
        hidePage: () => hidePendingPage(win, s),
    });
    win.on("resize", () => {
        if (!win.isDestroyed()) {
            s.pendingPage?.view.setBounds(fullBounds(win));
        }
    });
    windowStates.set(win, s);
    return s;
}

export function windowViewPending(win: WaveBrowserWindow): ViewPendingController {
    return windowState(win).pending;
}

export function beginWindowPending(
    win: WaveBrowserWindow,
    workspaceName: string,
    onReload: () => void,
    startedAt: number,
    graceMs?: number
): number {
    const state = windowState(win);
    state.pendingToken = state.pending.begin(workspaceName, onReload, startedAt, graceMs);
    return state.pendingToken;
}

// The view that draws the pending state over its panels: on screen and rendered. While a switch picture covers it
// (#2375) the state is drawn over that picture instead, by a stand-in with the view's two members the controller uses.
function pendingLiveView(win: WaveBrowserWindow): PendingLiveView {
    const view = win.activeTabView;
    if (win.isDestroyed() || view == null || view.isDestroyed || !view.isWaveReady || !view.isOnScreen()) {
        return null;
    }
    return switchWaitingView(win) ?? view;
}

// The window shows a rendered view, which can keep showing while another one loads and draw the pending state.
export function windowShowsLiveView(win: WaveBrowserWindow): boolean {
    return pendingLiveView(win) != null;
}

function fullBounds(win: WaveBrowserWindow) {
    const b = win.getContentBounds();
    return { x: 0, y: 0, width: b.width, height: b.height };
}

// The page goes over the window, which is shown (if it was not yet) once the page has loaded, so it is never shown
// empty.
function showPendingPage(win: WaveBrowserWindow, state: WindowViewsState, pendingState: ViewPendingState) {
    if (win.isDestroyed()) {
        return;
    }
    if (state.pendingPage != null) {
        fireAndForget(() => loadPendingPage(state.pendingPage.view, pendingState));
        return;
    }
    const page = makePendingPage(pendingState, () => state.pending.reload());
    state.pendingPage = page;
    page.view.setBounds(fullBounds(win));
    win.contentView.addChildView(page.view);
    fireAndForget(async () => {
        await page.loaded;
        if (state.pendingPage !== page || win.isDestroyed() || win.isVisible()) {
            return;
        }
        console.log("[#450] showing the window with the pending page", win.waveWindowId);
        win.show();
    });
}

function hidePendingPage(win: WaveBrowserWindow, state: WindowViewsState) {
    const page = state.pendingPage;
    if (page == null) {
        return;
    }
    state.pendingPage = null;
    if (!win.isDestroyed()) {
        win.contentView.removeChildView(page.view);
    }
    if (!page.view.webContents.isDestroyed()) {
        page.view.webContents.close();
    }
}

// A tab view added while the page is shown goes under it until it has rendered.
function keepPendingPageOnTop(win: WaveBrowserWindow) {
    const page = windowStates.get(win)?.pendingPage;
    if (page == null || win.isDestroyed()) {
        return;
    }
    win.contentView.removeChildView(page.view);
    win.contentView.addChildView(page.view);
}

// The pending state's Reload and Dismiss (frontend/moltenterm-shell/view-pending.tsx).
onAppIpc(ViewPendingActionChannel, (event, action: string) => {
    if (action !== "reload" && action !== "dismiss") {
        return;
    }
    const ww = getWaveWindowByWebContentsId(event.sender.id);
    console.log("[#450] pending state action", action, ww?.waveWindowId);
    if (ww == null) {
        return;
    }
    if (action === "reload") {
        windowViewPending(ww).reload();
    } else {
        windowViewPending(ww).dismiss();
    }
});

// --- what concerns every view

let sweepTabViews: (reason: string) => Promise<number> = null;

// Destroys, in every window, the views of tabs that no longer exist (#448, emain/moltenterm-tabview-sweep.ts).
export function sweepDeletedTabViews(reason: string) {
    sweepTabViews ??= makeTabViewSweeper<WaveTabView>({
        cachedViews: () => getCachedTabViews(),
        windows: () => getAllWaveWindows().filter((ww) => !ww.isDestroyed()),
        isHotSpare: (view) => isHotSpareTab(view),
        existingTabIds: async (tabIds) => {
            const tabs = await ObjectService.GetObjects(tabIds.map((id) => "tab:" + id));
            return new Set((tabs ?? []).filter((tab) => tab != null).map((tab) => tab.oid));
        },
        log: (msg, ...args) => console.log(msg, ...args),
    });
    pruneDeletedSwitchPictures();
    fireAndForget(async () => {
        const destroyed = await sweepTabViews(reason);
        if (destroyed > 0) {
            console.log(`[#448] ${destroyed} tab view(s) of deleted tabs destroyed (${reason})`);
        }
    });
}

let enforceBudget: () => void = null;

// Destroys the hidden views past the budget, least recently used first (#454).
export function enforceHiddenTabViewBudget() {
    enforceBudget ??= makeHiddenTabViewBudget(() => getAllWaveWindows().filter((ww) => !ww.isDestroyed()));
    enforceBudget();
}
