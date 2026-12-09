// Copyright 2025, Command Line Inc.
// SPDX-License-Identifier: Apache-2.0

import { RpcApi } from "@/app/store/wshclientapi";
import * as electron from "electron";
import { focusedBuilderWindow, getAllBuilderWindows } from "emain/emain-builder";
import { globalEvents } from "emain/emain-events";
import { sprintf } from "sprintf-js";
import * as services from "../frontend/app/store/services";
import { initElectronWshrpc, shutdownWshrpc } from "../frontend/app/store/wshrpcutil-base";
import { fireAndForget, sleep } from "../frontend/util/util";
import { getTrustedAppSession, nativeBackendHeaders } from "./authkey";
import {
    getActivityState,
    getAndClearTermCommandsDurable,
    getAndClearTermCommandsRemote,
    getAndClearTermCommandsRun,
    getAndClearTermCommandsWsl,
    getForceQuit,
    getGlobalIsRelaunching,
    getUserConfirmedQuit,
    setForceQuit,
    setGlobalIsQuitting,
    setGlobalIsStarting,
    setUserConfirmedQuit,
    setWasActive,
    setWasInFg,
} from "./emain-activity";
import { initIpcHandlers } from "./emain-ipc";
import { log } from "./emain-log";
import { initMenuEventSubscriptions, makeAndSetAppMenu, makeDockTaskbar } from "./emain-menu";
import {
    checkIfRunningUnderARM64Translation,
    getElectronAppBasePath,
    getElectronAppUnpackedBasePath,
    getWaveConfigDir,
    getWaveDataDir,
    isDev,
    remoteDebuggingLogLine, // MOLTENTERM-PATCH (#2057)
    unameArch,
    unamePlatform,
} from "./emain-platform";
import { ensureHotSpareTab, setMaxTabCacheSize } from "./emain-tabview";
import { getIsWaveSrvDead, getWaveSrvProc, getWaveSrvReady, runWaveSrv } from "./emain-wavesrv";
import {
    createBrowserWindow,
    createNewWaveWindow,
    focusedWaveWindow,
    getAllWaveWindows,
    getQuakeWindow,
    getWaveWindowById,
    getWaveWindowByWorkspaceId,
    initGlobalHotkeyEventSubscription,
    registerGlobalHotkey,
    relaunchBrowserWindows,
    WaveBrowserWindow,
} from "./emain-window";
import { ElectronWshClient, initElectronWshClient } from "./emain-wsh";
import { getLaunchSettings } from "./launchsettings";
import { installBackgroundMode } from "./moltenterm-background"; // MOLTENTERM-PATCH (#495)
import { initBusyCloseReplies } from "./moltenterm-busy-close"; // MOLTENTERM-PATCH (#490)
import { askQuitStops } from "./moltenterm-busy-close-actions"; // MOLTENTERM-PATCH (#490)
import { BusyOutcomeCancel, BusyOutcomeClose } from "./moltenterm-busy-close-policy"; // MOLTENTERM-PATCH (#490)
import { initMoltentermHangWatch } from "./moltenterm-hang-watch"; // MOLTENTERM-PATCH (#849)
import { initMoltentermLogs } from "./moltenterm-logs"; // MOLTENTERM-PATCH (#2335)
import {
    exportSystemLanguageToEnv,
    initMoltentermI18n,
    initMoltentermI18nIpc,
    mt,
    preloadMainLanguage,
} from "./moltenterm-i18n"; // MOLTENTERM-PATCH (#623, #2854)
import { registerAppSchemePrivileges } from "./moltenterm-app-scheme"; // MOLTENTERM-PATCH (#2847)
import { initMoltentermColleague } from "./moltenterm-colleague"; // MOLTENTERM-PATCH (#2221)
import { initMoltentermDownloads } from "./moltenterm-downloads"; // MOLTENTERM-PATCH (#1992)
import { planMoltentermCookieEncryption, startMoltentermCookieEncryption } from "./moltenterm-cookie-encryption"; // MOLTENTERM-PATCH (#2058)
import { initMoltentermKeepAwake } from "./moltenterm-keepawake"; // MOLTENTERM-PATCH (#276)
import { refreshTabViewsAfterWake } from "./moltenterm-resume"; // MOLTENTERM-PATCH (#199)
import { initMoltentermSitePermissions, installMoltentermSitePermissionHandlers } from "./moltenterm-site-permissions"; // MOLTENTERM-PATCH (#663)
import { isAgentControlledContents } from "./moltenterm-browseragent"; // MOLTENTERM-PATCH (#2482)
import { installMoltentermConnection } from "./moltenterm-connection"; // MOLTENTERM-PATCH (#1980)
import { installMoltentermLookalike, setLookalikeAgentProbe } from "./moltenterm-lookalike"; // MOLTENTERM-PATCH (#2482)
import {
    initMoltentermClientCertificates,
    installMoltentermClientCertificateHandler,
} from "./moltenterm-client-certificates"; // MOLTENTERM-PATCH (#1979)
import { installMoltentermHttpAuthHandler } from "./moltenterm-http-auth"; // MOLTENTERM-PATCH (#2726)
import { installMoltentermPrivateErase } from "./moltenterm-private-erase"; // MOLTENTERM-PATCH (#2727)
import { initMoltentermPrivateSessions, installMoltentermPrivateSessions } from "./moltenterm-private-sessions"; // MOLTENTERM-PATCH (#2727)
import { initMoltentermScreen } from "./moltenterm-screen"; // MOLTENTERM-PATCH (#1083)
import { initMoltentermSystemIdle } from "./moltenterm-system-idle"; // MOLTENTERM-PATCH (#1958)
import { initMoltentermSystemNotify } from "./moltenterm-system-notify"; // MOLTENTERM-PATCH (#605)
import { initMoltentermCarpetThumbs } from "./moltenterm-carpet-thumbs"; // MOLTENTERM-PATCH (#1814)
import { initMoltentermFavicons } from "./moltenterm-favicons"; // MOLTENTERM-PATCH (#1962)
import { initMoltentermTabActivity } from "./moltenterm-tab-activity"; // MOLTENTERM-PATCH (#455)
import { initMoltentermTabViewBudget } from "./moltenterm-tabview-budget-live"; // MOLTENTERM-PATCH (#454)
import { initMoltentermTheme, initMoltentermThemeDefault } from "./moltenterm-theme"; // MOLTENTERM-PATCH (#1341)
import { configureAutoUpdater, updater } from "./updater";

const electronApp = electron.app;

let confirmQuit = true;

const waveDataDir = getWaveDataDir();
const waveConfigDir = getWaveConfigDir();

initMoltentermThemeDefault(); // MOLTENTERM-PATCH (#1341): dark until the settings are read, then moltenterm:theme
registerAppSchemePrivileges(electron.protocol); // MOLTENTERM-PATCH (#2847): the page's scheme, before `ready`

console.log = log;
console.log(
    sprintf(
        "waveterm-app starting, data_dir=%s, config_dir=%s electronpath=%s gopath=%s arch=%s/%s electron=%s",
        waveDataDir,
        waveConfigDir,
        getElectronAppBasePath(),
        getElectronAppUnpackedBasePath(),
        unamePlatform,
        unameArch,
        process.versions.electron
    )
);
if (isDev) {
    console.log("waveterm-app WAVETERM_DEV set");
}
// MOLTENTERM-PATCH (#2057): the debugging policy ran before the log existed; its line goes to the main log too.
if (remoteDebuggingLogLine) {
    console.log(remoteDebuggingLogLine);
}

function handleWSEvent(evtMsg: WSEventType) {
    fireAndForget(async () => {
        console.log("handleWSEvent", evtMsg?.eventtype);
        if (evtMsg.eventtype == "electron:newwindow") {
            console.log("electron:newwindow", evtMsg.data);
            const windowId: string = evtMsg.data;
            const windowData: WaveWindow = (await services.ObjectService.GetObject("window:" + windowId)) as WaveWindow;
            if (windowData == null) {
                return;
            }
            const fullConfig = await RpcApi.GetFullConfigCommand(ElectronWshClient);
            const newWin = await createBrowserWindow(windowData, fullConfig, {
                unamePlatform,
                isPrimaryStartupWindow: false,
            });
            newWin.show();
        } else if (evtMsg.eventtype == "electron:closewindow") {
            console.log("electron:closewindow", evtMsg.data);
            if (evtMsg.data === undefined) return;
            const ww = getWaveWindowById(evtMsg.data);
            if (ww != null) {
                ww.destroy(); // bypass the "are you sure?" dialog
            }
        } else if (evtMsg.eventtype == "electron:updateactivetab") {
            const activeTabUpdate: { workspaceid: string; newactivetabid: string } = evtMsg.data;
            console.log("electron:updateactivetab", activeTabUpdate);
            const ww = getWaveWindowByWorkspaceId(activeTabUpdate.workspaceid);
            if (ww == null) {
                return;
            }
            await ww.setActiveTab(activeTabUpdate.newactivetabid, false);
        } else {
            console.log("unhandled electron ws eventtype", evtMsg.eventtype);
        }
    });
}

// we try to set the primary display as index [0]
function getActivityDisplays(): ActivityDisplayType[] {
    const displays = electron.screen.getAllDisplays();
    const primaryDisplay = electron.screen.getPrimaryDisplay();
    const rtn: ActivityDisplayType[] = [];
    for (const display of displays) {
        const adt = {
            width: display.size.width,
            height: display.size.height,
            dpr: display.scaleFactor,
            internal: display.internal,
        };
        if (display.id === primaryDisplay?.id) {
            rtn.unshift(adt);
        } else {
            rtn.push(adt);
        }
    }
    return rtn;
}

async function sendDisplaysTDataEvent() {
    const displays = getActivityDisplays();
    if (displays.length === 0) {
        return;
    }
    const props: TEventProps = {};
    props["display:count"] = displays.length;
    props["display:height"] = displays[0].height;
    props["display:width"] = displays[0].width;
    props["display:dpr"] = displays[0].dpr;
    props["display:all"] = displays;
    try {
        await RpcApi.RecordTEventCommand(
            ElectronWshClient,
            {
                event: "app:display",
                props,
            },
            { noresponse: true }
        );
    } catch (e) {
        console.log("error sending display tdata event", e);
    }
}

function logActiveState() {
    fireAndForget(async () => {
        const astate = getActivityState();
        const activity: ActivityUpdate = { openminutes: 1 };
        const ww = focusedWaveWindow;
        const activeTabView = ww?.activeTabView;
        const isWaveAIOpen = activeTabView?.isWaveAIOpen ?? false;

        if (astate.wasInFg) {
            activity.fgminutes = 1;
        }
        if (astate.wasActive) {
            activity.activeminutes = 1;
        }
        activity.displays = getActivityDisplays();

        const termCmdCount = getAndClearTermCommandsRun();
        if (termCmdCount > 0) {
            activity.termcommandsrun = termCmdCount;
        }
        const termCmdRemoteCount = getAndClearTermCommandsRemote();
        const termCmdWslCount = getAndClearTermCommandsWsl();
        const termCmdDurableCount = getAndClearTermCommandsDurable();

        const props: TEventProps = {
            "activity:activeminutes": activity.activeminutes,
            "activity:fgminutes": activity.fgminutes,
            "activity:openminutes": activity.openminutes,
        };
        if (termCmdCount > 0) {
            props["activity:termcommandsrun"] = termCmdCount;
        }
        if (termCmdRemoteCount > 0) {
            props["activity:termcommands:remote"] = termCmdRemoteCount;
        }
        if (termCmdWslCount > 0) {
            props["activity:termcommands:wsl"] = termCmdWslCount;
        }
        if (termCmdDurableCount > 0) {
            props["activity:termcommands:durable"] = termCmdDurableCount;
        }
        if (astate.wasActive && isWaveAIOpen) {
            props["activity:waveaiactiveminutes"] = 1;
        }
        if (astate.wasInFg && isWaveAIOpen) {
            props["activity:waveaifgminutes"] = 1;
        }

        try {
            await RpcApi.ActivityCommand(ElectronWshClient, activity, { noresponse: true });
            await RpcApi.RecordTEventCommand(
                ElectronWshClient,
                {
                    event: "app:activity",
                    props,
                },
                { noresponse: true }
            );
        } catch (e) {
            console.log("error logging active state", e);
        } finally {
            setWasInFg(ww?.isFocused() ?? false);
            setWasActive(false);
        }
    });
}

// this isn't perfect, but gets the job done without being complicated
function runActiveTimer() {
    logActiveState();
    setTimeout(runActiveTimer, 60000);
}

function hideWindowWithCatch(window: WaveBrowserWindow) {
    if (window == null) {
        return;
    }
    try {
        if (window.isDestroyed()) {
            return;
        }
        window.hide();
    } catch (e) {
        console.log("error hiding window", e);
    }
}

electronApp.on("window-all-closed", () => {
    if (getGlobalIsRelaunching()) {
        return;
    }
    if (unamePlatform !== "darwin") {
        setUserConfirmedQuit(true);
        electronApp.quit();
    }
});
electronApp.on("before-quit", (e) => {
    const allWindows = getAllWaveWindows();
    const allBuilders = getAllBuilderWindows();
    // MOLTENTERM-PATCH (#490): a quit that stops what runs in a non-durable terminal asks in MoltenTerm's dialog, which
    // replaces app:confirmquit; with nothing running (or the setting off, or no answer) app:confirmquit decides as before
    if (
        !getForceQuit() &&
        !getUserConfirmedQuit() &&
        (allWindows.length > 0 || allBuilders.length > 0) &&
        !getIsWaveSrvDead() &&
        !process.env.WAVETERM_NOCONFIRMQUIT
    ) {
        e.preventDefault();
        fireAndForget(async () => {
            const busy = await askQuitStops(allWindows, focusedWaveWindow);
            if (busy === BusyOutcomeCancel) {
                return;
            }
            if (busy !== BusyOutcomeClose && confirmQuit) {
                const choice = electron.dialog.showMessageBoxSync(null, {
                    type: "question",
                    // MOLTENTERM-PATCH (#623): in the interface language
                    buttons: [mt("common.cancel"), mt("dialog.confirmQuit.quit")],
                    title: mt("dialog.confirmQuit.title"),
                    message: mt("dialog.confirmQuit.message", { app: electron.app.getName() }), // MOLTENTERM-PATCH (#6, #191): the gold's own name
                    defaultId: 0,
                    cancelId: 0,
                });
                if (choice === 0) {
                    return;
                }
            }
            setUserConfirmedQuit(true);
            electronApp.quit();
        });
        return;
    }
    setGlobalIsQuitting(true);
    updater?.stop();
    if (unamePlatform == "win32") {
        // win32 doesn't have a SIGINT, so we just let electron die, which
        // ends up killing wavesrv via closing it's stdin.
        return;
    }
    getWaveSrvProc()?.kill("SIGINT");
    shutdownWshrpc();
    if (getForceQuit()) {
        return;
    }
    e.preventDefault();
    for (const window of allWindows) {
        hideWindowWithCatch(window);
    }
    for (const builder of allBuilders) {
        builder.hide();
    }
    if (getIsWaveSrvDead()) {
        console.log("wavesrv is dead, quitting immediately");
        setForceQuit(true);
        electronApp.quit();
        return;
    }
    setTimeout(() => {
        console.log("waiting for wavesrv to exit...");
        setForceQuit(true);
        electronApp.quit();
    }, 3000);
});
process.on("SIGINT", () => {
    console.log("Caught SIGINT, shutting down");
    setUserConfirmedQuit(true);
    electronApp.quit();
});
process.on("SIGHUP", () => {
    console.log("Caught SIGHUP, shutting down");
    setUserConfirmedQuit(true);
    electronApp.quit();
});
process.on("SIGTERM", () => {
    console.log("Caught SIGTERM, shutting down");
    setUserConfirmedQuit(true);
    electronApp.quit();
});
let caughtException = false;
process.on("uncaughtException", (error) => {
    if (caughtException) {
        return;
    }

    // Check if the error is related to QUIC protocol, if so, ignore (can happen with the updater)
    if (error?.message?.includes("net::ERR_QUIC_PROTOCOL_ERROR")) {
        console.log("Ignoring QUIC protocol error:", error.message);
        console.log("Stack Trace:", error.stack);
        return;
    }

    caughtException = true;
    console.log("Uncaught Exception, shutting down: ", error);
    console.log("Stack Trace:", error.stack);
    // Optionally, handle cleanup or exit the app
    setUserConfirmedQuit(true);
    electronApp.quit();
});

let lastWaveWindowCount = 0;
let lastIsBuilderWindowActive = false;
globalEvents.on("windows-updated", () => {
    const wwCount = getAllWaveWindows().length;
    const isBuilderActive = focusedBuilderWindow != null;
    if (wwCount == lastWaveWindowCount && isBuilderActive == lastIsBuilderWindowActive) {
        return;
    }
    lastWaveWindowCount = wwCount;
    lastIsBuilderWindowActive = isBuilderActive;
    console.log("windows-updated", wwCount, "builder-active:", isBuilderActive);
    makeAndSetAppMenu();
});

async function appMain() {
    installBackgroundMode(); // MOLTENTERM-PATCH (#495): test instances never take the focus (MOLTENTERM_BACKGROUND=1)
    // Set disableHardwareAcceleration as early as possible, if required.
    const launchSettings = getLaunchSettings();
    if (launchSettings?.["window:disablehardwareacceleration"]) {
        console.log("disabling hardware acceleration, per launch settings");
        electronApp.disableHardwareAcceleration();
    }
    const startTs = Date.now();
    const instanceLock = electronApp.requestSingleInstanceLock();
    if (!instanceLock) {
        console.log("waveterm-app could not get single-instance-lock, shutting down");
        setUserConfirmedQuit(true);
        electronApp.quit();
        return;
    }
    electronApp.on("second-instance", (_event, argv, workingDirectory) => {
        console.log("second-instance event, argv:", argv, "workingDirectory:", workingDirectory);
        fireAndForget(createNewWaveWindow);
    });
    exportSystemLanguageToEnv(); // MOLTENTERM-PATCH (#623): review:language's default in wavesrv follows the interface language
    preloadMainLanguage(launchSettings?.["app:language"]); // MOLTENTERM-PATCH (#2854): the dictionary main speaks loads while wavesrv starts
    await planMoltentermCookieEncryption(); // MOLTENTERM-PATCH (#2058): the clear cookies, read before Chromium locks the database
    try {
        await runWaveSrv(handleWSEvent);
    } catch (e) {
        console.log(e.toString());
    }
    const ready = await getWaveSrvReady();
    console.log("wavesrv ready signal received", ready, Date.now() - startTs, "ms");
    await electronApp.whenReady();
    await startMoltentermCookieEncryption(); // MOLTENTERM-PATCH (#2058): stored encrypted again, before any page loads
    getTrustedAppSession();
    initIpcHandlers();
    initBusyCloseReplies(); // MOLTENTERM-PATCH (#490, #806): registered application replies to FR-SHELL-062's asks
    initMoltentermTabActivity(); // MOLTENTERM-PATCH (#455): window state for the tab activity model, before any window
    initMoltentermScreen(); // MOLTENTERM-PATCH (#1083): the screen each window is on, for the 360 view threshold
    initMoltentermSystemIdle(); // MOLTENTERM-PATCH (#1958): this computer's idle time, so Brokk sleeps while you are away
    initMoltentermSystemNotify(); // MOLTENTERM-PATCH (#605): system notifications while no window is in front
    initMoltentermCarpetThumbs(); // MOLTENTERM-PATCH (#1814): the 360 carpet's thumbnails, kept on disk
    initMoltentermFavicons(); // MOLTENTERM-PATCH (#1962): the sites' icons, kept on disk per origin
    initMoltentermI18nIpc(); // MOLTENTERM-PATCH (#623): the OS languages for the renderers, their resolved language
    installMoltentermSitePermissionHandlers(); // MOLTENTERM-PATCH (#663): what pages may use, before any page loads
    installMoltentermClientCertificateHandler(); // MOLTENTERM-PATCH (#1979): no page gets a client certificate the user did not pick
    installMoltentermHttpAuthHandler(); // MOLTENTERM-PATCH (#2726): a 401 or a proxy's 407 asks the developer in the tab, never a page
    installMoltentermPrivateSessions(); // MOLTENTERM-PATCH (#2727): the in-memory sessions of private pages, before any page loads
    installMoltentermPrivateErase(); // MOLTENTERM-PATCH (#2727): what a page that turns private asks to be erased of its traces
    installMoltentermConnection(); // MOLTENTERM-PATCH (#1980): how each page is served, observed before any page loads
    setLookalikeAgentProbe(isAgentControlledContents); // MOLTENTERM-PATCH (#2482)
    installMoltentermLookalike(); // MOLTENTERM-PATCH (#2482): a navigation to a lookalike domain is held before it is sent
    initMoltentermHangWatch(); // MOLTENTERM-PATCH (#849): windows that stop answering, gone processes, slow sendSync
    initMoltentermLogs(); // MOLTENTERM-PATCH (#2335): the size and the clear of the logs, and the note past the high mark

    await sleep(10); // wait a bit for wavesrv to be ready
    try {
        initElectronWshClient();
        await initElectronWshrpc(ElectronWshClient, { headers: nativeBackendHeaders() });
        initMenuEventSubscriptions();
        initMoltentermKeepAwake(); // MOLTENTERM-PATCH (#276): the system sleep blocker wavesrv asks for (sleep policy, coffee)
    } catch (e) {
        console.log("error initializing wshrpc", e);
    }
    const fullConfig = await RpcApi.GetFullConfigCommand(ElectronWshClient);
    await initMoltentermI18n(fullConfig); // MOLTENTERM-PATCH (#623, #2854): menus and dialogs follow app:language, live; the first menu, window and dialog wait for its dictionary
    initMoltentermTheme(fullConfig); // MOLTENTERM-PATCH (#1341): nativeTheme.themeSource follows moltenterm:theme, live
    initMoltentermSitePermissions(fullConfig); // MOLTENTERM-PATCH (#663): the remembered site permissions, live
    initMoltentermClientCertificates(fullConfig); // MOLTENTERM-PATCH (#1979): the remembered certificate per site, live
    initMoltentermPrivateSessions(); // MOLTENTERM-PATCH (#2727): a private session is cleared when its last panel closes
    initMoltentermDownloads(fullConfig); // MOLTENTERM-PATCH (#1992): the downloads of the web pages, their history and their notifications
    initMoltentermColleague(); // MOLTENTERM-PATCH (#2221): Brokk's kind colleague, one run for every tab and window
    checkIfRunningUnderARM64Translation(fullConfig);
    if (fullConfig?.settings?.["app:confirmquit"] != null) {
        confirmQuit = fullConfig.settings["app:confirmquit"];
    }
    initMoltentermTabViewBudget(fullConfig); // MOLTENTERM-PATCH (#454): hidden tab view budget and real hiding
    ensureHotSpareTab(fullConfig);
    await relaunchBrowserWindows();
    setTimeout(runActiveTimer, 5000); // start active timer, wait 5s just to be safe
    setTimeout(sendDisplaysTDataEvent, 5000);

    makeAndSetAppMenu();
    makeDockTaskbar();
    await configureAutoUpdater();
    setGlobalIsStarting(false);
    if (fullConfig?.settings?.["window:maxtabcachesize"] != null) {
        setMaxTabCacheSize(fullConfig.settings["window:maxtabcachesize"]);
    }

    electronApp.on("activate", () => {
        const allWindows = getAllWaveWindows();
        const anyVisible = allWindows.some((w) => !w.isDestroyed() && w.isVisible());
        if (anyVisible) {
            return;
        }
        const qw = getQuakeWindow();
        if (qw != null && !qw.isDestroyed()) {
            qw.show();
            qw.focus();
            return;
        }
        if (allWindows.length === 0) {
            fireAndForget(createNewWaveWindow);
        }
    });
    electron.powerMonitor.on("resume", () => {
        console.log("system resumed from sleep, notifying server");
        refreshTabViewsAfterWake("resume"); // MOLTENTERM-PATCH (#199): cached tab views come back blank after a sleep
        fireAndForget(async () => {
            try {
                await RpcApi.NotifySystemResumeCommand(ElectronWshClient, { noresponse: true });
            } catch (e) {
                console.log("error calling NotifySystemResumeCommand", e);
            }
        });
    });
    const rawGlobalHotKey = launchSettings?.["app:globalhotkey"];
    if (rawGlobalHotKey) {
        registerGlobalHotkey(rawGlobalHotKey);
    }
    initGlobalHotkeyEventSubscription();
}

appMain().catch((e) => {
    console.log("appMain error", e);
    setUserConfirmedQuit(true);
    electronApp.quit();
});
