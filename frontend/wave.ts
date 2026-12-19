// Copyright 2025, Command Line Inc.
// SPDX-License-Identifier: Apache-2.0

import { App } from "@/app/app";
import { loadBadges } from "@/app/store/badge";
import { GlobalModel } from "@/app/store/global-model";
import {
    globalRefocus,
    registerBuilderGlobalKeys,
    registerControlShiftStateUpdateHandler,
    registerElectronReinjectKeyHandler,
    registerGlobalKeys,
} from "@/app/store/keymodel";
import { modalsModel } from "@/app/store/modalmodel";
import { globalWS, WSPingMs } from "@/app/store/ws"; // MOLTENTERM-PATCH (#223, #2849)
import { RpcApi } from "@/app/store/wshclientapi";
import { makeBuilderRouteId, makeTabRouteId } from "@/app/store/wshrouter";
import { initWshrpc, TabRpcClient } from "@/app/store/wshrpcutil";
import { getLayoutModelForStaticTab } from "@/layout/index";
import { countersClear, countersPrint } from "@/store/counters";
import {
    atoms,
    getApi,
    globalStore,
    initGlobal,
    initGlobalWaveEventSubs,
    loadConnStatus,
    subscribeToConnEvents,
} from "@/store/global";
import { activeTabIdAtom } from "@/store/tab-model";
import * as WOS from "@/store/wos";
import { loadFonts } from "@/util/fontutil";
import { setKeyUtilPlatform } from "@/util/keyutil";
import { isMacOS, setMacOSVersion } from "@/util/platformutil";
import { MoltentermWindowTitle } from "@/util/moltenterm-identity"; // MOLTENTERM-PATCH (#4)
import "./moltenterm-shell/moltenterm-shell.css"; // MOLTENTERM-PATCH (#48)
import "./moltenterm-shell/suite/button.css"; // MOLTENTERM-PATCH (#145, #2639): molten call-to-action buttons (the suite kit's), after the shell
import "./moltenterm-shell/molten-button.css"; // MOLTENTERM-PATCH (#145): Wave's Button on the molten family
import { startMoltentermAccent } from "./moltenterm-shell/accent"; // MOLTENTERM-PATCH (#47)
import { startAppTheme } from "./moltenterm-shell/app-theme"; // MOLTENTERM-PATCH (#1341)
import { installCanvasFontTrim } from "./moltenterm-shell/canvas-font"; // MOLTENTERM-PATCH (#2065)
import { startHangReport } from "./moltenterm-shell/hang-report"; // MOLTENTERM-PATCH (#849)
import { startFaviconCache } from "./moltenterm-shell/favicon/favicon-store"; // MOLTENTERM-PATCH (#1962)
import { startCarpetThumbCleanup } from "./moltenterm-shell/view360/carpet-thumbs"; // MOLTENTERM-PATCH (#1814)
import { startMoltentermI18n, whenMoltentermI18nReady } from "./moltenterm-shell/i18n/i18n-start"; // MOLTENTERM-PATCH (#623, #1213)
import { reconnectWSIfClosed } from "./moltenterm-shell/ws-health"; // MOLTENTERM-PATCH (#223)
import { closeSocketWhenPageEnds } from "./moltenterm-shell/ws-page-end"; // MOLTENTERM-PATCH (#2900)
import { primeWindowLook } from "./moltenterm-shell/window-look"; // MOLTENTERM-PATCH (#2390)
import { wearSwitchArrival } from "./moltenterm-shell/switch-layout/layout-arrival"; // MOLTENTERM-PATCH (#2407)
import { beginViewTransit } from "./moltenterm-shell/term-visibility/view-transit"; // MOLTENTERM-PATCH (#2685)
import { startWosResync } from "./moltenterm-shell/wos-resync"; // MOLTENTERM-PATCH (#1950)
import { pinTabWorkspace } from "./moltenterm-shell/tab-workspace"; // MOLTENTERM-PATCH (#447)
import { TabActivity, whileShown } from "./moltenterm-shell/tab-activity"; // MOLTENTERM-PATCH (#455, #2849)
import { installUnsavedWorkProbe } from "./moltenterm-shell/unsaved-work"; // MOLTENTERM-PATCH (#476)
import { setWindowTitleTab } from "./moltenterm-shell/window-title"; // MOLTENTERM-PATCH (#741)
import { createElement } from "react";
import { createRoot } from "react-dom/client";

const platform = getApi().getPlatform();
document.title = MoltentermWindowTitle; // MOLTENTERM-PATCH (#4)
let savedInitOpts: WaveInitOpts = null;

(window as any).WOS = WOS;
(window as any).globalStore = globalStore;
(window as any).globalAtoms = atoms;
(window as any).RpcApi = RpcApi;
(window as any).isFullScreen = false;
(window as any).countersPrint = countersPrint;
(window as any).countersClear = countersClear;
(window as any).getLayoutModelForStaticTab = getLayoutModelForStaticTab;
(window as any).modalsModel = modalsModel;

function updateZoomFactor(zoomFactor: number) {
    console.log("update zoomfactor", zoomFactor);
    document.documentElement.style.setProperty("--zoomfactor", String(zoomFactor));
    document.documentElement.style.setProperty("--zoomfactor-inv", String(1 / zoomFactor));
}

async function initBare() {
    getApi().sendLog("Init Bare");
    document.body.style.visibility = "hidden";
    document.body.style.opacity = "0";
    document.body.classList.add("is-transparent");
    getApi().onWaveInit(initWaveWrap);
    getApi().onBuilderInit(initBuilderWrap);
    setKeyUtilPlatform(platform);
    installCanvasFontTrim(); // MOLTENTERM-PATCH (#2065): before any terminal draws its glyph atlas
    loadFonts();
    updateZoomFactor(getApi().getZoomFactor());
    getApi().onZoomFactorChange((zoomFactor) => {
        updateZoomFactor(zoomFactor);
    });
    document.fonts.ready.then(() => {
        console.log("Init Bare Done");
        getApi().setWindowInitStatus("ready");
    });
}

document.addEventListener("DOMContentLoaded", initBare);

async function initWaveWrap(initOpts: WaveInitOpts) {
    try {
        if (savedInitOpts) {
            await reinitWave();
            return;
        }
        savedInitOpts = initOpts;
        await initWave(initOpts);
    } catch (e) {
        getApi().sendLog("Error in initWave " + e.message + "\n" + e.stack);
        console.error("Error in initWave", e);
    } finally {
        document.body.style.visibility = null;
        document.body.style.opacity = null;
        document.body.classList.remove("is-transparent");
    }
}

async function reinitWave() {
    console.log("Reinit Wave");
    beginViewTransit(); // MOLTENTERM-PATCH (#2685): terminals keep their size until main puts the view on screen
    wearSwitchArrival(globalStore.get(atoms.workspace)?.oid, savedInitOpts?.tabId); // MOLTENTERM-PATCH (#2407): before it is on screen
    getApi().sendLog("Reinit Wave");
    if (reconnectWSIfClosed(globalWS, "reinit")) {
        getApi().sendLog("Reinit Wave: websocket was closed, reconnecting"); // MOLTENTERM-PATCH (#223)
    }

    // We use this hack to prevent a flicker of the previously-hovered tab when this view was last active.
    document.body.classList.add("nohover");
    requestAnimationFrame(() =>
        setTimeout(() => {
            document.body.classList.remove("nohover");
        }, 100)
    );

    await WOS.reloadWaveObject<Client>(WOS.makeORef("client", savedInitOpts.clientId));
    const waveWindow = await WOS.reloadWaveObject<WaveWindow>(WOS.makeORef("window", savedInitOpts.windowId));
    const ws = await WOS.reloadWaveObject<Workspace>(WOS.makeORef("workspace", waveWindow.workspaceid));
    const initialTab = await WOS.reloadWaveObject<Tab>(WOS.makeORef("tab", savedInitOpts.tabId));
    await WOS.reloadWaveObject<LayoutState>(WOS.makeORef("layout", initialTab.layoutstate));
    reloadAllWorkspaceTabs(ws);
    TabActivity.getInstance().refreshWindow(); // MOLTENTERM-PATCH (#455)
    setWindowTitleTab(initialTab); // TODO update with tab name change (MOLTENTERM-PATCH #4, #741)
    getApi().setWindowInitStatus("wave-ready");
    globalStore.set(atoms.reinitVersion, globalStore.get(atoms.reinitVersion) + 1);
    globalStore.set(atoms.updaterStatusAtom, getApi().getUpdaterStatus());
    setTimeout(() => {
        globalRefocus();
    }, 50);
}

function reloadAllWorkspaceTabs(ws: Workspace) {
    if (ws == null || !ws.tabids?.length) {
        return;
    }
    ws.tabids?.forEach((tabid) => {
        WOS.reloadWaveObject<Tab>(WOS.makeORef("tab", tabid));
    });
}

function loadAllWorkspaceTabs(ws: Workspace) {
    if (ws == null || !ws.tabids?.length) {
        return;
    }
    ws.tabids?.forEach((tabid) => {
        WOS.getObjectValue<Tab>(WOS.makeORef("tab", tabid));
    });
}

async function initWave(initOpts: WaveInitOpts) {
    getApi().sendLog("Init Wave " + JSON.stringify(initOpts));
    const globalInitOpts: GlobalInitOptions = {
        tabId: initOpts.tabId,
        clientId: initOpts.clientId,
        windowId: initOpts.windowId,
        platform,
        environment: "renderer",
        primaryTabStartup: initOpts.primaryTabStartup,
    };
    console.log("Wave Init", globalInitOpts);
    globalStore.set(activeTabIdAtom, initOpts.tabId);
    await GlobalModel.getInstance().initialize(globalInitOpts);
    initGlobal(globalInitOpts);
    (window as any).globalAtoms = atoms;

    // Init WPS event handlers
    const globalWS = initWshrpc(makeTabRouteId(initOpts.tabId));
    closeSocketWhenPageEnds(globalWS); // MOLTENTERM-PATCH (#2900): a closed view or a reload closes the socket, not drops it
    (window as any).globalWS = globalWS;
    (window as any).TabRpcClient = TabRpcClient;

    // ensures client/window/workspace are loaded into the cache before rendering
    try {
        await loadConnStatus();
        await loadBadges();
        initGlobalWaveEventSubs(initOpts);
        subscribeToConnEvents();
        if (isMacOS()) {
            const macOSVersion = await RpcApi.MacOSVersionCommand(TabRpcClient);
            setMacOSVersion(macOSVersion);
        }
        const [_client, waveWindow, initialTab] = await Promise.all([
            // MOLTENTERM-PATCH (#2526): a spare view loaded the client when it was made and heard none of its changes
            // since: read again, or a workspace made in a new context shows the contexts and top rows of that moment.
            WOS.reloadWaveObject<Client>(WOS.makeORef("client", initOpts.clientId)),
            WOS.loadAndPinWaveObject<WaveWindow>(WOS.makeORef("window", initOpts.windowId)),
            WOS.loadAndPinWaveObject<Tab>(WOS.makeORef("tab", initOpts.tabId)),
        ]);
        const [ws, _layoutState] = await Promise.all([
            WOS.loadAndPinWaveObject<Workspace>(WOS.makeORef("workspace", waveWindow.workspaceid)),
            WOS.reloadWaveObject<LayoutState>(WOS.makeORef("layout", initialTab.layoutstate)),
        ]);
        loadAllWorkspaceTabs(ws);
        pinTabWorkspace(waveWindow.workspaceid); // MOLTENTERM-PATCH (#447): the view keeps its tab's workspace
        TabActivity.getInstance().start(); // MOLTENTERM-PATCH (#455): periodic work follows the view's activity
        globalWS.pingWhile((ping) => TabActivity.getInstance().every(whileShown(WSPingMs), ping, "ws-ping")); // MOLTENTERM-PATCH (#2849): a view nobody sees sends no ping
        installUnsavedWorkProbe(); // MOLTENTERM-PATCH (#476): the tab view budget never destroys unsaved edits
        WOS.wpsSubscribeToObject(WOS.makeORef("workspace", waveWindow.workspaceid));
        setWindowTitleTab(initialTab); // TODO update with tab name change (MOLTENTERM-PATCH #4, #741)
    } catch (e) {
        console.error("Failed initialization error", e);
        getApi().sendLog("Error in initialization (wave.ts, loading required objects) " + e.message + "\n" + e.stack);
    }
    startHangReport(); // MOLTENTERM-PATCH (#849): long tasks to the log, the "did not respond" notification
    startCarpetThumbCleanup(); // MOLTENTERM-PATCH (#1814): a closed panel's 360 thumbnail goes with it
    startFaviconCache(); // MOLTENTERM-PATCH (#1962): the sites' icons main keeps reach this window as they are read
    startWosResync(); // MOLTENTERM-PATCH (#1950): after a reconnect, the objects updated meanwhile are read again
    registerGlobalKeys();
    registerElectronReinjectKeyHandler();
    registerControlShiftStateUpdateHandler();
    // MOLTENTERM-PATCH (#453): no loadMonaco() here, the editors load and configure monaco on first mount
    const fullConfig = await RpcApi.GetFullConfigCommand(TabRpcClient);
    console.log("fullconfig", fullConfig);
    globalStore.set(atoms.fullConfigAtom, fullConfig);
    const waveaiModeConfig = await RpcApi.GetWaveAIModeConfigCommand(TabRpcClient);
    globalStore.set(atoms.waveaiModeConfigAtom, waveaiModeConfig.configs);
    console.log("Wave First Render");
    let firstRenderResolveFn: () => void = null;
    const firstRenderPromise = new Promise<void>((resolve) => {
        firstRenderResolveFn = resolve;
    });
    startMoltentermAccent(atoms.workspace); // MOLTENTERM-PATCH (#47): before the first render, so no green flash
    startAppTheme(atoms.settingsAtom); // MOLTENTERM-PATCH (#1341): the interface theme, before the first render
    await startMoltentermI18n(); // MOLTENTERM-PATCH (#623, #1213): the interface language, loaded before the first render
    await primeWindowLook(); // MOLTENTERM-PATCH (#2390): the workspace's look drawn and sent before the first paint
    wearSwitchArrival(globalStore.get(atoms.workspace)?.oid, initOpts.tabId); // MOLTENTERM-PATCH (#2407): the remembered layout's frames before the first paint
    const reactElem = createElement(App, { onFirstRender: firstRenderResolveFn }, null);
    const elem = document.getElementById("main");
    const root = createRoot(elem);
    root.render(reactElem);
    await firstRenderPromise;
    console.log("Wave First Render Done");
    getApi().setWindowInitStatus("wave-ready");
    // MOLTENTERM-PATCH (#18, #3022): load the user's mods once the workspace is on screen. The host is fetched then, not
    // awaited: the window is shown when this function returns, and its code stays out of the entry every tab view evaluates.
    import("./molten/molten-start")
        .then((m) => m.startMoltenHost())
        .catch((e) => {
            getApi().sendLog("Error in startMoltenHost " + e.message + "\n" + e.stack);
            console.error("Error in startMoltenHost", e);
        });
}

async function initBuilderWrap(initOpts: BuilderInitOpts) {
    try {
        await initBuilder(initOpts);
    } catch (e) {
        getApi().sendLog("Error in initBuilder " + e.message + "\n" + e.stack);
        console.error("Error in initBuilder", e);
    } finally {
        document.body.style.visibility = null;
        document.body.style.opacity = null;
        document.body.classList.remove("is-transparent");
    }
}

async function initBuilder(initOpts: BuilderInitOpts) {
    getApi().sendLog("Init Builder " + JSON.stringify(initOpts));
    // MOLTENTERM-PATCH (#3022): the app builder is the code of its own window; fetched while its RPC reads run, it stays
    // out of the entry every tab view evaluates
    const builderAppLoad = import("@/builder/builder-app");
    const globalInitOpts: GlobalInitOptions = {
        clientId: initOpts.clientId,
        windowId: initOpts.windowId,
        platform,
        environment: "renderer",
        builderId: initOpts.builderId,
    };
    console.log("Tsunami Builder Init", globalInitOpts);
    await GlobalModel.getInstance().initialize(globalInitOpts);
    initGlobal(globalInitOpts);
    (window as any).globalAtoms = atoms;

    const globalWS = initWshrpc(makeBuilderRouteId(initOpts.builderId));
    (window as any).globalWS = globalWS;
    (window as any).TabRpcClient = TabRpcClient;
    await loadConnStatus();

    let appIdToUse: string = null;
    try {
        const oref = WOS.makeORef("builder", initOpts.builderId);
        const rtInfo = await RpcApi.GetRTInfoCommand(TabRpcClient, { oref });
        if (rtInfo && rtInfo["builder:appid"]) {
            appIdToUse = rtInfo["builder:appid"];
        }
    } catch (e) {
        console.log("Could not load saved builder appId from rtinfo:", e);
    }

    document.title = appIdToUse ? `WaveApp Builder (${appIdToUse})` : "WaveApp Builder";

    globalStore.set(atoms.builderAppId, appIdToUse);

    const _client = await WOS.loadAndPinWaveObject<Client>(WOS.makeORef("client", initOpts.clientId));

    registerBuilderGlobalKeys();
    registerElectronReinjectKeyHandler();
    // MOLTENTERM-PATCH (#453): no loadMonaco() here, the editors load and configure monaco on first mount
    const fullConfig = await RpcApi.GetFullConfigCommand(TabRpcClient);
    console.log("fullconfig", fullConfig);
    globalStore.set(atoms.fullConfigAtom, fullConfig);
    const waveaiModeConfig = await RpcApi.GetWaveAIModeConfigCommand(TabRpcClient);
    globalStore.set(atoms.waveaiModeConfigAtom, waveaiModeConfig.configs);

    await whenMoltentermI18nReady(); // MOLTENTERM-PATCH (#1213): the language's texts load on demand
    console.log("Tsunami Builder First Render");
    let firstRenderResolveFn: () => void = null;
    const firstRenderPromise = new Promise<void>((resolve) => {
        firstRenderResolveFn = resolve;
    });
    const { BuilderApp } = await builderAppLoad; // MOLTENTERM-PATCH (#3022)
    const reactElem = createElement(BuilderApp, { initOpts, onFirstRender: firstRenderResolveFn }, null);
    const elem = document.getElementById("main");
    const root = createRoot(elem);
    root.render(reactElem);
    await firstRenderPromise;
    console.log("Tsunami Builder First Render Done");
}
