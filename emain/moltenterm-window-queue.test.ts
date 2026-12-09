// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Characterization of a window's action queue (#449, FR-PERF-003): the real emain-window.ts and emain-tabview.ts run
// against a fake backend, fake tab view renderers and a fake electron. Times are virtual (fake timers).

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

type FakeWs = { oid: string; name: string; icon: string; tabids: string[]; activetabid: string };

const BackendCallMs = 1;
const RendererBootMs = 300;
const RendererLoadMs = 20;
const RendererRenderMs = 60;

class FakeBackend {
    workspaces = new Map<string, FakeWs>();
    order: string[] = [];
    tabs = new Set<string>();
    windows = new Map<string, { oid: string; workspaceid: string }>();
    next = 1;
    calls: string[] = [];
    faults = new Map<string, "throw" | "null">();
    undos = new Map<string, { kind: string; ws: FakeWs; index: number }>();

    newId(prefix: string) {
        return `${prefix}${this.next++}`;
    }

    addWorkspace(name = "ws", icon = "icon"): FakeWs {
        const tabId = this.newId("tab-");
        const ws: FakeWs = { oid: this.newId("ws-"), name, icon, tabids: [tabId], activetabid: tabId };
        this.tabs.add(tabId);
        this.workspaces.set(ws.oid, ws);
        this.order.push(ws.oid);
        return ws;
    }

    getWs(id: string): FakeWs {
        const ws = this.workspaces.get(id);
        if (ws == null) {
            throw new Error(`workspace not found ${id}`);
        }
        return structuredClone(ws);
    }

    windowOf(wsId: string): string {
        for (const w of this.windows.values()) {
            if (w.workspaceid === wsId) {
                return w.oid;
            }
        }
        return "";
    }

    deleteWs(id: string, force: boolean): { deleted: boolean; claimable: string } {
        const ws = this.workspaces.get(id);
        if (ws == null) {
            return { deleted: true, claimable: "" };
        }
        if (!force && ws.name && ws.icon) {
            return { deleted: false, claimable: "" };
        }
        const list = this.order.slice();
        for (const t of ws.tabids) {
            this.tabs.delete(t);
        }
        this.workspaces.delete(id);
        this.order = this.order.filter((o) => o !== id);
        const winId = this.windowOf(id);
        if (winId === "") {
            return { deleted: true, claimable: "" };
        }
        let unclaimed = "";
        let findAfter = false;
        for (const wsId of list) {
            if (wsId === id) {
                if (unclaimed !== "") {
                    break;
                }
                findAfter = true;
                continue;
            }
            if (this.windowOf(wsId) === "") {
                unclaimed = wsId;
                if (findAfter) {
                    break;
                }
            }
        }
        if (unclaimed === "") {
            this.windows.delete(winId);
        }
        return { deleted: true, claimable: unclaimed };
    }
}

class FakeWebContents {
    static nextId = 1;
    id = FakeWebContents.nextId++;
    destroyed = false;
    mainFrame = { url: "file:///fixture/index.html" };
    listeners = new Map<string, ((...args: any[]) => void)[]>();
    sent: { channel: string; args: any[]; t: number }[] = [];

    on(ev: string, fn: (...args: any[]) => void) {
        this.listeners.set(ev, [...(this.listeners.get(ev) ?? []), fn]);
        return this;
    }

    once(ev: string, fn: (...args: any[]) => void) {
        const wrapper = (...args: any[]) => {
            this.listeners.set(
                ev,
                (this.listeners.get(ev) ?? []).filter((f) => f !== wrapper)
            );
            fn(...args);
        };
        return this.on(ev, wrapper);
    }

    emit(ev: string, ...args: any[]) {
        for (const fn of this.listeners.get(ev) ?? []) {
            fn(...args);
        }
    }

    // Whether the page is still loading (its last resources), which is not the renderer's own "ready" (#2848).
    loading = false;
    isLoading() {
        return this.loading;
    }

    loadedUrl: string = null;
    loadURL(address: string) {
        this.loadedUrl = address;
        h.scheduleBoot(this);
    }
    send(channel: string, ...args: any[]) {
        this.sent.push({ channel, args, t: Date.now() });
        h.trace.push(`send ${this.id} ${channel}`);
        if (channel === "wave-init") {
            h.throttleTrace.push(`wave-init ${this.id}`);
            h.scheduleRender(this, args[0]);
        }
        if (channel === "moltenterm-busy-ask") {
            // This queue fixture has no running terminal. Reply through the real guarded channel now that
            // IPC events carry a real fixture contents object instead of the previous id-only placeholder.
            h.ipc.get("moltenterm-busy-reply")(
                { sender: this, senderFrame: this.mainFrame },
                { requestid: args[0].requestid, phase: "result", outcome: "none" }
            );
        }
    }
    close() {
        if (this.destroyed) {
            return;
        }
        this.destroyed = true;
        h.closedRenderers.push(this.id);
        this.emit("destroyed");
    }
    isDestroyed() {
        return this.destroyed;
    }
    focus() {}
    isFocused() {
        return true;
    }
    isCrashed() {
        return false;
    }
    getOSProcessId() {
        return 0;
    }
    // The renderer's answer to the budget's unsaved-work probe (#454); the switch picture's scripts (#2375) are kept, in
    // order with what is sent to the view, and its settle probe answers that every panel is mounted.
    unsavedWork = false;
    scripts: string[] = [];
    executeJavaScript(script?: string): Promise<unknown> {
        // The landing check of a switch (#2419): a page drawn whole, at full opacity.
        if (typeof script === "string" && script.includes("mt-frame-content")) {
            h.trace.push(`js ${this.id} landing`);
            if (script.includes("visibilityState")) {
                return Promise.resolve({
                    html: 1,
                    body: 1,
                    bodyVisibility: "visible",
                    main: 1,
                    content: 1,
                    coverMark: false,
                    overlay: false,
                    cover: false,
                    leaving: false,
                    shown: true,
                });
            }
            return Promise.resolve("clean");
        }
        if (typeof script === "string" && script.includes("mt-switch") || script?.includes("count()")) {
            this.scripts.push(script);
            h.trace.push(`js ${this.id} ${script.includes("count()") ? "settle" : scriptKind(script)}`);
            if (script.includes("count()")) {
                return Promise.resolve({ blocks: 1, visible: true });
            }
            return Promise.resolve(script.includes('resolve("ready")') ? "ready" : "ok");
        }
        return Promise.resolve(this.unsavedWork);
    }
    // The capture of a view being left (#2375): a picture with something in it.
    capturePage(): Promise<unknown> {
        const image = {
            isEmpty: () => false,
            getSize: () => ({ width: 1200, height: 800 }),
            resize: () => image,
            toBitmap: () => Buffer.alloc(4),
            toJPEG: () => Buffer.from("jpeg"),
            toPNG: () => Buffer.from("png"),
        };
        return Promise.resolve(image);
    }
    // Chromium backgrounds a view's renderer while its throttling is allowed and it is not shown (#450).
    throttling = true;
    setBackgroundThrottling(allowed: boolean) {
        this.throttling = allowed;
        h.throttleTrace.push(`${allowed ? "throttle" : "raise"} ${this.id}`);
    }
    getBackgroundThrottling() {
        return this.throttling;
    }
    isDevToolsOpened() {
        return true;
    }
    openDevTools() {}
    setWindowOpenHandler() {}
    session = {};
}

class FakeWebContentsView {
    webContents = new FakeWebContents();
    bounds = { x: 0, y: 0, width: 0, height: 0 };
    constructor(_opts: any) {
        h.allViews.push(this);
    }
    setBounds(b: any) {
        this.bounds = { ...b };
        h.recordScreen();
    }
    getBounds() {
        return { ...this.bounds };
    }
    setBackgroundColor() {}
    // A hidden view is not painted, wherever it is (#454).
    visible = true;
    setVisible(v: boolean) {
        this.visible = v;
        h.recordScreen();
    }
    getVisible() {
        return this.visible;
    }
}

class FakeBaseWindow {
    destroyed = false;
    visible = false;
    listeners = new Map<string, ((...args: any[]) => void)[]>();
    contentView = {
        children: [] as any[],
        addChildView: (v: any) => {
            this.contentView.children.push(v);
            h.recordScreen();
        },
        removeChildView: (v: any) => {
            this.contentView.children = this.contentView.children.filter((c) => c !== v);
            h.recordScreen();
        },
    };
    constructor(_opts: any) {
        h.windows.push(this);
    }
    on(ev: string, fn: (...args: any[]) => void) {
        this.listeners.set(ev, [...(this.listeners.get(ev) ?? []), fn]);
        return this;
    }
    once(ev: string, fn: (...args: any[]) => void) {
        return this.on(ev, fn);
    }
    isDestroyed() {
        return this.destroyed;
    }
    destroy() {
        this.destroyed = true;
    }
    close() {
        this.destroyed = true;
    }
    show() {
        this.visible = true;
    }
    isVisible() {
        return this.visible;
    }
    // The landing check of a switch (#2419) reads back frames only in a window that shows them.
    isMinimized() {
        return false;
    }
    isFocused() {
        return true;
    }
    setMenu() {}
    setFullScreen() {}
    getContentBounds() {
        return { x: 0, y: 0, width: 1200, height: 800 };
    }
    getBounds() {
        return { x: 0, y: 0, width: 1200, height: 800 };
    }
}

// What a switch picture script does, for the trace: the picture over the view being left, the cover on the target, a
// removal, the dissolve.
function scriptKind(script: string): string {
    if (script.includes('resolve("ready")')) {
        return "prepare";
    }
    if (script.includes('c.id = "mt-switch-cover"')) {
        return "cover";
    }
    if (script.includes("fade(c, 1, 0, dissolveMs")) {
        return "dissolve";
    }
    if (script.includes("window.__mtSwitchArmed = null")) {
        return "remove-overlay";
    }
    if (script.includes("ov.id")) {
        return "overlay";
    }
    return "other";
}

// Harness state shared with the fakes above.
const h = {
    trace: [] as string[],
    // Every change of a view's background throttling, and every wave-init, in the order the main process made them (#2848).
    throttleTrace: [] as string[],
    backend: null as FakeBackend,
    windows: [] as FakeBaseWindow[],
    allViews: [] as FakeWebContentsView[],
    closedRenderers: [] as number[],
    rendererErrors: [] as string[],
    screen: [] as [number, string][],
    ipc: new Map<string, (...args: any[]) => any>(),
    dialogs: [] as string[],
    // The workspace of the same context wavesrv names for a window whose workspace is deleted (#2476).
    contextLanding: null as (deletedWorkspaceId: string) => Promise<string>,
    isDev: false,
    settings: {} as Record<string, unknown>,
    // Renderers created while set never report "ready"; renderers never report "wave-ready" while set.
    silentBoot: false,
    silentRender: false,
    tabviewModule: null as any,
    priorityModule: null as any,
    startup: null as Promise<any>,
    scheduleBoot(wc: FakeWebContents) {
        const silent = h.silentBoot;
        setTimeout(() => {
            if (wc.destroyed || silent) {
                return;
            }
            const tv = h.tabviewModule.getWaveTabViewByWebContentsId(wc.id);
            if (tv?.initResolve == null) {
                return;
            }
            tv.initResolve();
            if (tv.savedInitOpts) {
                wc.send("wave-init", tv.savedInitOpts);
            }
        }, RendererBootMs);
    },
    scheduleRender(wc: FakeWebContents, opts: any) {
        setTimeout(() => {
            if (wc.destroyed) {
                return;
            }
            if (!h.backend.tabs.has(opts.tabId)) {
                h.rendererErrors.push(`Error in initialization ${opts.tabId}: reading 'layoutstate'`);
                return;
            }
            setTimeout(() => {
                if (wc.destroyed || h.silentRender) {
                    return;
                }
                h.tabviewModule.getWaveTabViewByWebContentsId(wc.id)?.waveReadyResolve();
            }, RendererRenderMs);
        }, RendererLoadMs);
    },
    onScreen(): string {
        const win = h.windows[0];
        if (win == null) {
            return "";
        }
        return win.contentView.children
            .filter((c) => c.bounds.x === 0 && c.bounds.y === 0 && c.bounds.width > 0 && c.visible !== false)
            .map((c) => (c.moltenPendingView ? "(pending)" : c.waveTabId))
            .join(",");
    },
    // Read once the current task has run, as a compositor would: a view moved on and off screen within one task is
    // never painted.
    recordScreen() {
        queueMicrotask(() => {
            const on = h.onScreen();
            const last = h.screen[h.screen.length - 1];
            if (last == null || last[1] !== on) {
                h.screen.push([Date.now(), on]);
                h.trace.push(`screen ${on}`);
            }
        });
    },
};

function backendCall<T>(fn: () => T): Promise<T> {
    return new Promise((resolve, reject) => {
        setTimeout(() => {
            try {
                resolve(fn());
            } catch (e) {
                reject(e);
            }
        }, BackendCallMs);
    });
}

function makeServices() {
    const b = () => h.backend;
    const WorkspaceService = {
        GetWorkspace: (id: string) => backendCall(() => (b().workspaces.has(id) ? b().getWs(id) : null)),
        ListWorkspaces: () =>
            backendCall(() => b().order.map((id) => ({ workspaceid: id, windowid: b().windowOf(id) }))),
        CanCloseWorkspace: (id: string) =>
            backendCall(() => {
                const shown = b().windowOf(id) !== "";
                return !shown || b().order.some((o) => o !== id && b().windowOf(o) === "");
            }),
        CreateWorkspace: () =>
            backendCall(() => {
                b().calls.push("CreateWorkspace");
                return b().addWorkspace("New Workspace").oid;
            }),
        DeleteWorkspace: (id: string) =>
            backendCall(() => {
                b().calls.push(`DeleteWorkspace ${id}`);
                return b().deleteWs(id, true).claimable;
            }),
        SetActiveTab: (wsId: string, tabId: string) =>
            backendCall(() => {
                const ws = b().workspaces.get(wsId);
                if (ws) {
                    ws.activetabid = tabId;
                }
            }),
        CreateTab: (wsId: string) =>
            backendCall(() => {
                const tabId = b().newId("tab-");
                b().tabs.add(tabId);
                const ws = b().workspaces.get(wsId);
                ws.tabids.push(tabId);
                ws.activetabid = tabId;
                return tabId;
            }),
        CloseTab: (wsId: string, tabId: string) =>
            backendCall(() => {
                const ws = b().workspaces.get(wsId);
                if (ws == null) {
                    return null;
                }
                ws.tabids = ws.tabids.filter((t) => t !== tabId);
                b().tabs.delete(tabId);
                if (ws.tabids.length === 0) {
                    return { closewindow: true };
                }
                ws.activetabid = ws.tabids[0];
                return { newactivetabid: ws.activetabid };
            }),
        ResetWorkspace: (wsId: string) =>
            backendCall(() => {
                const ws = b().workspaces.get(wsId);
                for (const t of ws.tabids) {
                    b().tabs.delete(t);
                }
                const tabId = b().newId("tab-");
                b().tabs.add(tabId);
                ws.tabids = [tabId];
                ws.activetabid = tabId;
                return tabId;
            }),
        // #1324: the snapshot is the workspace as it was; undo makes its views again under new ids.
        CaptureWorkspaceUndo: (wsId: string, kind: string, winId: string) =>
            backendCall(() => {
                const undoId = b().newId("undo-");
                b().calls.push(`CaptureWorkspaceUndo ${kind} ${wsId} ${winId}`);
                b().undos.set(undoId, { kind, ws: b().getWs(wsId), index: b().order.indexOf(wsId) });
                return undoId;
            }),
        RestoreWorkspaceUndo: (undoId: string) =>
            backendCall(() => {
                const undo = b().undos.get(undoId);
                b().undos.delete(undoId);
                b().calls.push(`RestoreWorkspaceUndo ${undoId}`);
                if (undo == null) {
                    throw new Error("nothing to undo");
                }
                const tabids = undo.ws.tabids.map(() => b().newId("tab-"));
                tabids.forEach((t) => b().tabs.add(t));
                const activetabid = tabids[undo.ws.tabids.indexOf(undo.ws.activetabid)] ?? tabids[0];
                const existing = b().workspaces.get(undo.ws.oid);
                const closedtabids = existing?.tabids ?? [];
                closedtabids.forEach((t) => b().tabs.delete(t));
                b().workspaces.set(undo.ws.oid, { ...undo.ws, tabids, activetabid });
                if (existing == null) {
                    b().order.splice(Math.max(undo.index, 0), 0, undo.ws.oid);
                }
                return { kind: undo.kind, workspaceid: undo.ws.oid, activetabid, closedtabids };
            }),
    };
    const WindowService = {
        GetWindow: (winId: string) => backendCall(() => structuredClone(b().windows.get(winId))),
        SwitchWorkspace: (winId: string, wsId: string) =>
            backendCall(() => {
                b().calls.push(`SwitchWorkspace ${wsId}`);
                const ws = b().getWs(wsId);
                const win = b().windows.get(winId);
                const cur = win.workspaceid;
                if (cur === wsId) {
                    return null;
                }
                if (b().windowOf(wsId) !== "") {
                    return null;
                }
                win.workspaceid = wsId;
                b().deleteWs(cur, false);
                return ws;
            }),
        SetWindowPosAndSize: () => backendCall(() => null),
        CloseWindow: () => backendCall(() => null),
        CreateWindow: () => backendCall(() => null),
    };
    const ClientService = {
        GetClientData: () => backendCall(() => ({ oid: "client-1" })),
        FocusWindow: () => backendCall(() => null),
    };
    const ObjectService = {
        GetObject: (oref: string) =>
            backendCall(() => (b().tabs.has(oref.replace(/^tab:/, "")) ? { oid: oref } : null)),
        // The deleted tabs' sweep (#448) reads the tabs that still exist.
        GetObjects: (orefs: string[]) =>
            backendCall(() =>
                orefs.map((oref) => {
                    const tabId = oref.replace(/^tab:/, "");
                    return b().tabs.has(tabId) ? { oid: tabId } : null;
                })
            ),
    };
    // A fault set on a method applies to its next call only: it throws, or answers null.
    for (const svc of [WorkspaceService, WindowService, ObjectService] as Record<string, any>[]) {
        for (const name of Object.keys(svc)) {
            const real = svc[name];
            svc[name] = (...args: any[]) => {
                const fault = b().faults.get(name);
                if (fault == null) {
                    return real(...args);
                }
                b().faults.delete(name);
                return backendCall(() => {
                    if (fault === "throw") {
                        throw new Error(`injected failure of ${name}`);
                    }
                    return null;
                });
            };
        }
    }
    return { WorkspaceService, WindowService, ClientService, ObjectService };
}

let win: any;
let mod: any;

async function setup(opts: { isDev?: boolean; settings?: Record<string, unknown>; silentStart?: boolean } = {}) {
    vi.resetModules();
    h.backend = new FakeBackend();
    h.trace = [];
    h.throttleTrace = [];
    h.windows = [];
    h.allViews = [];
    h.closedRenderers = [];
    h.rendererErrors = [];
    h.screen = [];
    h.ipc = new Map();
    h.dialogs = [];
    h.isDev = opts.isDev ?? false;
    h.silentBoot = opts.silentStart ?? false;
    h.silentRender = false;
    h.settings = opts.settings ?? {};
    await loadModules();
    h.tabviewModule.ensureHotSpareTab({ settings: h.settings });
    const ws = h.backend.addWorkspace("Starter");
    h.backend.windows.set("win-1", { oid: "win-1", workspaceid: ws.oid });
    const waveWindow = {
        oid: "win-1",
        workspaceid: ws.oid,
        pos: { x: 0, y: 0 },
        winsize: { width: 1200, height: 800 },
    };
    const created = mod.createBrowserWindow(
        waveWindow,
        { settings: h.settings },
        {
            unamePlatform: "darwin",
            isPrimaryStartupWindow: true,
        }
    );
    if (opts.silentStart) {
        h.startup = created;
        return ws;
    }
    await vi.advanceTimersByTimeAsync(2000);
    win = await created;
    expect(h.onScreen()).toBe(ws.activetabid);
    return ws;
}

async function loadModules() {
    vi.doMock("electron", () => ({
        app: { getAppMetrics: (): any[] => [] },
        BaseWindow: FakeBaseWindow,
        WebContentsView: FakeWebContentsView,
        dialog: {
            showMessageBoxSync: (_w: any, o: any) => {
                h.dialogs.push(o?.message);
                return 1;
            },
        },
        globalShortcut: { register: () => true, unregisterAll: () => {} },
        ipcMain: {
            on: (ch: string, fn: any) => h.ipc.set(ch, fn),
            handle: (ch: string, fn: any) => h.ipc.set(ch, fn),
        },
        screen: {
            getAllDisplays: () => [{ workArea: { x: 0, y: 0, width: 2000, height: 1200 } }],
            getPrimaryDisplay: () => ({
                workArea: { x: 0, y: 0, width: 2000, height: 1200 },
                workAreaSize: { width: 2000, height: 1200 },
            }),
        },
        shell: { openExternal: () => {} },
    }));
    vi.doMock("@/app/store/services", () => makeServices());
    vi.doMock("@/app/store/wps", () => ({ waveEventSubscribeSingle: () => {} }));
    vi.doMock("@/app/store/wshclientapi", () => ({
        RpcApi: { GetFullConfigCommand: async () => ({ settings: h.settings }) },
    }));
    vi.doMock("emain/emain-events", () => ({ globalEvents: { emit: () => {}, on: () => {} } }));
    vi.doMock("./emain-activity", () => ({
        getGlobalIsQuitting: () => false,
        getGlobalIsRelaunching: () => false,
        setGlobalIsRelaunching: () => {},
        setWasActive: () => {},
        setWasInFg: () => {},
    }));
    vi.doMock("./emain-log", () => ({ log: () => {} }));
    vi.doMock("./emain-platform", () => ({
        getElectronAppBasePath: () => "/app",
        get isDev() {
            return h.isDev;
        },
        isDevVite: false,
        unamePlatform: "darwin",
    }));
    vi.doMock("./emain-util", () => ({
        delay: (ms: number) => new Promise((r) => setTimeout(r, ms)),
        ensureBoundsAreVisible: (b: any) => b,
        waveKeyToElectronKey: (k: string) => k,
        handleCtrlShiftFocus: () => {},
        handleCtrlShiftState: () => {},
        shNavHandler: () => {},
        shFrameNavHandler: () => {},
        increaseZoomLevel: () => {},
        decreaseZoomLevel: () => {},
        resetZoomLevel: () => {},
    }));
    vi.doMock("./emain-wsh", () => ({ ElectronWshClient: {} }));
    vi.doMock("./moltenterm-contexts", () => ({
        placeInContextOf: async () => {},
        landingInContextOf: async (id: string) => (h.contextLanding != null ? await h.contextLanding(id) : null),
    }));
    vi.doMock("./updater", () => ({ updater: null }));
    vi.doMock("./authkey", () => ({ getTrustedAppSession: () => ({}), registerTrustedAppContents: () => {} }));
    vi.doMock("./moltenterm-browseragent", () => ({
        hostsBrowserPage: () => false,
        hostsControlledTab: () => false,
    }));
    // The fake tab views host no browser page (#459).
    vi.doMock("./moltenterm-webview-lifecycle", () => ({
        hostedPagesHaveUnsavedWork: async () => false,
        initMoltentermWebviewLifecycle: () => {},
        noteWebviewLifecycleSettings: () => {},
    }));
    vi.doMock("./moltenterm-popups", () => ({ attachWebviewWindowOpen: () => {} }));
    vi.doMock("./moltenterm-carpet-thumb-store", () => ({ isFlatFrame: () => false }));
    vi.doMock("./moltenterm-tabview-repaint", () => ({
        checkReusedTabViewPainted: () => {},
        noteTabViewLeftScreen: () => {},
    }));
    const { configurePrivilegedIpc } = await import("./moltenterm-privileged-ipc");
    configurePrivilegedIpc((event) => event.sender instanceof FakeWebContents && !event.sender.isDestroyed() &&
        event.senderFrame === event.sender.mainFrame);
    h.tabviewModule = await import("./emain-tabview");
    mod = await import("./emain-window");
    const { initBusyCloseReplies } = await import("./moltenterm-busy-close");
    initBusyCloseReplies();
    h.priorityModule = await import("./moltenterm-tabview-priority");
}

// Loads the module graph once before the tests, under a generous bound that only limits a failing run: each test's
// setup() then re-evaluates modules already transformed, instead of the first test paying for that within its own
// 5 s timeout on a loaded machine (#651).
beforeAll(async () => {
    vi.useFakeTimers();
    try {
        await loadModules();
    } finally {
        vi.useRealTimers();
    }
}, 60_000);

function senderEvent() {
    const sender = win.activeTabView.webContents;
    return { sender, senderFrame: sender.mainFrame };
}

function ipc(channel: string, ...args: any[]) {
    return h.ipc.get(channel)(senderEvent(), ...args);
}

// Workspaces created ahead of a test, visited once so that their views are cached and warm.
async function addVisitedWorkspace(): Promise<FakeWs> {
    const ws = h.backend.addWorkspace("Other");
    ipc("switch-workspace", ws.oid);
    await vi.advanceTimersByTimeAsync(2000);
    return ws;
}

async function warmSpare() {
    h.tabviewModule.ensureHotSpareTab({ settings: h.settings });
    await vi.advanceTimersByTimeAsync(RendererBootMs + 50);
}

function liveTabViews(): string[] {
    return h.allViews
        .filter((v: any) => !v.webContents.destroyed && !v.moltenPendingView)
        .map((v: any) => v.waveTabId ?? "(spare)");
}

function screenSince(t0: number): [number, string][] {
    return h.screen.filter((e) => e[0] >= t0).map((e) => [e[0] - t0, e[1]]);
}

beforeEach(() => {
    vi.useFakeTimers();
    if (!process.env.MT_QUEUE_LOG) {
        vi.spyOn(console, "log").mockImplementation(() => {});
    }
});

afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
});

describe("window action queue: single operations", () => {
    it("creates a workspace and shows its tab", async () => {
        const starter = await setup();
        await warmSpare();
        const t0 = Date.now();
        ipc("create-workspace");
        await vi.advanceTimersByTimeAsync(1000);
        const created = h.backend.order.find((id) => id !== starter.oid);
        const tab = h.backend.workspaces.get(created).activetabid;
        expect(h.onScreen()).toBe(tab);
        expect(win.workspaceId).toBe(created);
        const shownAt = screenSince(t0).find((e) => e[1] === tab)[0];
        expect(shownAt).toBeLessThan(300);
        expect(h.rendererErrors).toEqual([]);
    });

    it("switches to a visited workspace and back", async () => {
        const starter = await setup();
        const other = await addVisitedWorkspace();
        expect(h.onScreen()).toBe(other.activetabid);
        const t0 = Date.now();
        ipc("switch-workspace", starter.oid);
        await vi.advanceTimersByTimeAsync(1000);
        expect(h.onScreen()).toBe(starter.activetabid);
        expect(win.workspaceId).toBe(starter.oid);
        expect(screenSince(t0).find((e) => e[1] === starter.activetabid)[0]).toBeLessThan(150);
    });

    it("logs a workspace switch with ids only, never the workspace object (#501)", async () => {
        const starter = await setup();
        await addVisitedWorkspace();
        const log = vi.spyOn(console, "log").mockImplementation(() => {}).mockClear();
        ipc("switch-workspace", starter.oid);
        await vi.advanceTimersByTimeAsync(1000);
        expect(h.onScreen()).toBe(starter.activetabid);
        const switchLines = log.mock.calls.filter((args) => args[0] === "processActionQueue switchworkspace");
        expect(switchLines).toEqual([["processActionQueue switchworkspace", starter.oid, starter.activetabid, "win-1"]]);
        for (const args of log.mock.calls) {
            for (const arg of args) {
                expect(typeof arg === "object" && arg != null && "tabids" in arg).toBe(false);
            }
        }
    });

    it("deletes a workspace that is not on screen", async () => {
        const starter = await setup();
        const other = h.backend.addWorkspace("Other");
        ipc("delete-workspace", other.oid);
        await vi.advanceTimersByTimeAsync(1000);
        expect(h.backend.workspaces.has(other.oid)).toBe(false);
        expect(h.onScreen()).toBe(starter.activetabid);
        expect(win.workspaceId).toBe(starter.oid);
    });

    it("deletes the current workspace and lands on another one", async () => {
        const starter = await setup();
        const other = await addVisitedWorkspace();
        ipc("delete-workspace", other.oid);
        await vi.advanceTimersByTimeAsync(1000);
        expect(h.backend.workspaces.has(other.oid)).toBe(false);
        expect(win.workspaceId).toBe(starter.oid);
        expect(h.onScreen()).toBe(starter.activetabid);
        expect(h.backend.windows.get("win-1").workspaceid).toBe(starter.oid);
    });

    // #2476: the window stays in its context; wavesrv names the workspace (or makes it) rather than the rail's order.
    it("lands on the workspace of the same context that wavesrv names", async () => {
        const starter = await setup();
        const other = await addVisitedWorkspace();
        const third = h.backend.addWorkspace("Third");
        const asked: string[] = [];
        h.contextLanding = async (id) => {
            asked.push(id);
            return third.oid;
        };
        try {
            ipc("delete-workspace", other.oid);
            await vi.advanceTimersByTimeAsync(1000);
        } finally {
            h.contextLanding = null;
        }
        expect(asked).toEqual([other.oid]);
        expect(h.backend.workspaces.has(other.oid)).toBe(false);
        expect(win.workspaceId).toBe(third.oid);
        expect(win.workspaceId).not.toBe(starter.oid);
        expect(h.onScreen()).toBe(h.backend.workspaces.get(third.oid).activetabid);
    });

    it("lands by the rail's order when wavesrv names no workspace", async () => {
        const starter = await setup();
        const other = await addVisitedWorkspace();
        h.backend.addWorkspace("Third");
        h.contextLanding = async () => null;
        try {
            ipc("delete-workspace", other.oid);
            await vi.advanceTimersByTimeAsync(1000);
        } finally {
            h.contextLanding = null;
        }
        expect(win.workspaceId).toBe(starter.oid);
    });

    // #1324: the renderer has confirmed in its own dialog; Electron never shows a native box for a delete.
    it("deletes without a native dialog and keeps an undo for the window", async () => {
        await setup();
        const other = h.backend.addWorkspace("Other");
        ipc("delete-workspace", other.oid);
        await vi.advanceTimersByTimeAsync(1000);
        expect(h.dialogs).toEqual([]);
        expect(h.backend.calls).toContain(`CaptureWorkspaceUndo delete ${other.oid} win-1`);
        expect(h.backend.workspaces.has(other.oid)).toBe(false);
    });

    it("undoes the delete of the workspace on screen and shows it again", async () => {
        const starter = await setup();
        const other = await addVisitedWorkspace();
        ipc("delete-workspace", other.oid);
        await vi.advanceTimersByTimeAsync(1000);
        expect(win.workspaceId).toBe(starter.oid);
        const undoId = [...h.backend.undos.keys()][0];
        ipc("undo-workspace", undoId, other.oid);
        await vi.advanceTimersByTimeAsync(2000);
        expect(h.backend.workspaces.has(other.oid)).toBe(true);
        expect(win.workspaceId).toBe(other.oid);
        expect(h.onScreen()).toBe(h.backend.workspaces.get(other.oid).activetabid);
    });

    it("undoes the delete of a workspace not on screen without leaving the one shown", async () => {
        const starter = await setup();
        const other = h.backend.addWorkspace("Other");
        ipc("delete-workspace", other.oid);
        await vi.advanceTimersByTimeAsync(1000);
        const undoId = [...h.backend.undos.keys()][0];
        ipc("undo-workspace", undoId, other.oid);
        await vi.advanceTimersByTimeAsync(1000);
        expect(h.backend.workspaces.has(other.oid)).toBe(true);
        expect(win.workspaceId).toBe(starter.oid);
        expect(h.onScreen()).toBe(starter.activetabid);
    });

    it("undoes a reset: the views come back and the fresh one goes", async () => {
        const starter = await setup();
        const before = starter.activetabid;
        ipc("reset-workspace", starter.oid);
        await vi.advanceTimersByTimeAsync(2000);
        const fresh = h.backend.workspaces.get(starter.oid).activetabid;
        expect(fresh).not.toBe(before);
        expect(h.onScreen()).toBe(fresh);
        const undoId = [...h.backend.undos.keys()][0];
        ipc("undo-workspace", undoId, starter.oid);
        await vi.advanceTimersByTimeAsync(2000);
        const back = h.backend.workspaces.get(starter.oid);
        expect(back.tabids).not.toContain(fresh);
        expect(win.workspaceId).toBe(starter.oid);
        expect(h.onScreen()).toBe(back.activetabid);
        expect(liveTabViews()).not.toContain(fresh);
    });
});

function queueLength(): number {
    return win.actionQueue.length;
}

function backendWindowWs(): string {
    return h.backend.windows.get("win-1")?.workspaceid;
}

describe("window action queue: interleavings", () => {
    it.each([false, true])("create then delete within 10 ms (dev %s)", async (isDev) => {
        const starter = await setup({ isDev });
        await warmSpare();
        const t0 = Date.now();
        ipc("create-workspace");
        await vi.advanceTimersByTimeAsync(2);
        const created = h.backend.order.find((id) => id !== starter.oid);
        const createdTab = h.backend.workspaces.get(created).activetabid;
        await vi.advanceTimersByTimeAsync(8);
        ipc("delete-workspace", created);
        await vi.advanceTimersByTimeAsync(290);
        // Before #449: the new tab's renderer failed on the deleted tab ('reading layoutstate'), the queue waited 5 s,
        // the dead view was shown, then the window went back to the starter workspace and leaked the dead view.
        expect(queueLength()).toBe(0);
        expect(h.backend.workspaces.has(created)).toBe(false);
        expect(win.workspaceId).toBe(starter.oid);
        expect(backendWindowWs()).toBe(starter.oid);
        expect(h.onScreen()).toBe(starter.activetabid);
        await vi.advanceTimersByTimeAsync(8000);
        expect(h.rendererErrors).toEqual([]);
        expect(screenSince(t0).every((e) => e[1] === starter.activetabid)).toBe(true);
        expect(win.allLoadedTabViews.has(createdTab)).toBe(false);
        expect(liveTabViews()).not.toContain(createdTab);
        expect(h.onScreen()).toBe(starter.activetabid);
    });

    it("two switches within 10 ms land on the last one, the first is never shown", async () => {
        const starter = await setup();
        const a = h.backend.addWorkspace("A");
        const b = h.backend.addWorkspace("B");
        await warmSpare();
        const t0 = Date.now();
        ipc("switch-workspace", a.oid);
        await vi.advanceTimersByTimeAsync(10);
        ipc("switch-workspace", b.oid);
        await vi.advanceTimersByTimeAsync(5000);
        expect(win.workspaceId).toBe(b.oid);
        expect(h.onScreen()).toBe(b.activetabid);
        expect(backendWindowWs()).toBe(b.oid);
        // Before #449: the first switch ran to the end, so its view was shown before the second one.
        expect(screenSince(t0).some((e) => e[1] === a.activetabid)).toBe(false);
        expect(liveTabViews()).not.toContain(a.activetabid);
        expect(win.allLoadedTabViews.has(starter.activetabid)).toBe(true);
    });

    it("seven quick clicks across workspaces land on the last one and show nothing else", async () => {
        const starter = await setup();
        const targets = [1, 2, 3].map((i) => h.backend.addWorkspace(`W${i}`));
        await warmSpare();
        const t0 = Date.now();
        const clicks = [0, 1, 2, 0, 1, 2, 1];
        for (const i of clicks) {
            ipc("switch-workspace", targets[i].oid);
            await vi.advanceTimersByTimeAsync(3);
        }
        await vi.advanceTimersByTimeAsync(10000);
        const last = targets[clicks[clicks.length - 1]];
        expect(win.workspaceId).toBe(last.oid);
        expect(backendWindowWs()).toBe(last.oid);
        expect(h.onScreen()).toBe(last.activetabid);
        const shown = new Set(screenSince(t0).map((e) => e[1]));
        expect([...shown].filter((t) => t !== "" && t !== starter.activetabid)).toEqual([last.activetabid]);
        expect(queueLength()).toBe(0);
    });

    it("quick clicks while the spare is still booting reuse it instead of booting a renderer per click", async () => {
        await setup();
        const targets = [1, 2, 3].map((i) => h.backend.addWorkspace(`W${i}`));
        h.tabviewModule.discardHotSpareTab();
        h.tabviewModule.ensureHotSpareTab({ settings: h.settings });
        const viewsBefore = h.allViews.length;
        const clicks = [0, 1, 2, 0, 1, 2, 1];
        for (const i of clicks) {
            ipc("switch-workspace", targets[i].oid);
            await vi.advanceTimersByTimeAsync(30);
        }
        await vi.advanceTimersByTimeAsync(5000);
        const last = targets[clicks[clicks.length - 1]];
        expect(win.workspaceId).toBe(last.oid);
        expect(h.onScreen()).toBe(last.activetabid);
        // The spare taken by each superseded switch went back as the spare: one view for the target, one new spare.
        expect(h.allViews.length - viewsBefore).toBeLessThanOrEqual(2);
        expect(liveTabViews().filter((t) => targets.some((w) => w.activetabid === t))).toEqual([last.activetabid]);
    });

    it("coming back to the workspace on screen cancels a switch under way", async () => {
        const starter = await setup();
        const a = h.backend.addWorkspace("A");
        await warmSpare();
        const t0 = Date.now();
        ipc("switch-workspace", a.oid);
        await vi.advanceTimersByTimeAsync(10);
        ipc("switch-workspace", starter.oid);
        await vi.advanceTimersByTimeAsync(2000);
        expect(win.workspaceId).toBe(starter.oid);
        expect(backendWindowWs()).toBe(starter.oid);
        expect(h.onScreen()).toBe(starter.activetabid);
        expect(screenSince(t0).every((e) => e[1] === starter.activetabid)).toBe(true);
        expect(liveTabViews()).not.toContain(a.activetabid);
    });

    it("workspaceId changes only once the new view is on screen", async () => {
        const starter = await setup();
        const a = h.backend.addWorkspace("A");
        await warmSpare();
        ipc("switch-workspace", a.oid);
        await vi.advanceTimersByTimeAsync(30);
        expect(backendWindowWs()).toBe(a.oid);
        expect(win.workspaceId).toBe(starter.oid);
        expect(h.onScreen()).toBe(starter.activetabid);
        await vi.advanceTimersByTimeAsync(500);
        expect(h.onScreen()).toBe(a.activetabid);
        expect(win.workspaceId).toBe(a.oid);
    });

    it("delete of the current workspace while a switch to it is pending", async () => {
        const starter = await setup();
        const other = await addVisitedWorkspace();
        ipc("switch-workspace", starter.oid);
        await vi.advanceTimersByTimeAsync(2);
        ipc("delete-workspace", starter.oid);
        await vi.advanceTimersByTimeAsync(8000);
        expect(h.backend.workspaces.has(starter.oid)).toBe(false);
        expect(h.backend.workspaces.has(other.oid)).toBe(true);
        expect(win.workspaceId).toBe(other.oid);
        expect(h.onScreen()).toBe(other.activetabid);
        expect(backendWindowWs()).toBe(other.oid);
    });

    it("a delete drops a pending switch to the workspace it deletes", async () => {
        const starter = await setup();
        const a = h.backend.addWorkspace("A");
        const b = h.backend.addWorkspace("B");
        await warmSpare();
        const t0 = Date.now();
        h.silentBoot = true;
        ipc("switch-workspace", a.oid);
        await vi.advanceTimersByTimeAsync(5);
        h.silentBoot = false;
        ipc("switch-workspace", b.oid);
        await vi.advanceTimersByTimeAsync(5);
        ipc("delete-workspace", b.oid);
        await vi.advanceTimersByTimeAsync(12000);
        expect(h.backend.workspaces.has(b.oid)).toBe(false);
        expect(screenSince(t0).some((e) => e[1] === b.activetabid)).toBe(false);
        expect(h.rendererErrors).toEqual([]);
        expect(win.workspaceId).toBe(starter.oid);
        expect(queueLength()).toBe(0);
    });
});

function pendingMessages(view: any): [number, any][] {
    return view.webContents.sent
        .filter((m: any) => m.channel === "moltenterm-view-pending")
        .map((m: any) => [m.t, m.args[0]]);
}

function lastPending(view: any): any {
    const all = pendingMessages(view);
    return all.length === 0 ? undefined : all[all.length - 1][1];
}

function viewsForTab(tabId: string): any[] {
    return h.allViews.filter((v: any) => v.waveTabId === tabId);
}

function pendingAction(view: any, action: string) {
    h.ipc.get("moltenterm-view-pending-action")({ sender: view.webContents, senderFrame: view.webContents.mainFrame }, action);
}

describe("window action queue: one readiness deadline, one retry (#449, #450)", () => {
    it.each([
        [false, 10000],
        [true, 5000],
    ])(
        "keeps a view still loading at the deadline, retries once, then offers Reload (dev %s, %i ms)",
        async (isDev, deadlineMs) => {
            const starter = await setup({ isDev });
            await warmSpare();
            const a = h.backend.addWorkspace("A");
            h.silentBoot = true;
            h.tabviewModule.discardHotSpareTab();
            h.tabviewModule.ensureHotSpareTab({ settings: h.settings });
            const { ViewPendingGraceMs } = await import("./moltenterm-view-pending");
            const starterView = win.activeTabView;
            const t0 = Date.now();
            ipc("switch-workspace", a.oid);
            await vi.advanceTimersByTimeAsync(ViewPendingGraceMs + 40);
            expect(lastPending(starterView)).toEqual({ phase: "loading", workspaceName: "A" });
            await vi.advanceTimersByTimeAsync(deadlineMs);
            // Before #450: the view was dropped at the deadline and nothing retried.
            expect(queueLength()).toBe(1);
            expect(lastPending(starterView)).toEqual({ phase: "retrying", workspaceName: "A" });
            expect(viewsForTab(a.activetabid).map((v) => v.webContents.destroyed)).toEqual([false]);
            expect(h.onScreen()).toBe(starter.activetabid);
            await vi.advanceTimersByTimeAsync(deadlineMs);
            expect(queueLength()).toBe(0);
            expect(Date.now() - t0).toBeLessThanOrEqual(2 * deadlineMs + 200 + ViewPendingGraceMs + 40);
            expect(win.workspaceId).toBe(starter.oid);
            expect(backendWindowWs()).toBe(starter.oid);
            expect(h.onScreen()).toBe(starter.activetabid);
            expect(lastPending(starterView)).toEqual({ phase: "failed", workspaceName: "A" });
            // One view for the tab the whole time: kept and retried, never destroyed and recreated before giving up.
            expect(viewsForTab(a.activetabid)).toHaveLength(1);
            expect(liveTabViews()).not.toContain(a.activetabid);
            h.silentBoot = false;
            h.tabviewModule.discardHotSpareTab();
            await warmSpare();
            pendingAction(starterView, "reload");
            await vi.advanceTimersByTimeAsync(1000);
            expect(h.onScreen()).toBe(a.activetabid);
            expect(win.workspaceId).toBe(a.oid);
            expect(lastPending(starterView)).toBeNull();
        }
    );

    it("shows a view that finishes booting during the retry, without recreating it", async () => {
        await setup();
        await warmSpare();
        const a = h.backend.addWorkspace("A");
        h.silentBoot = true;
        h.tabviewModule.discardHotSpareTab();
        h.tabviewModule.ensureHotSpareTab({ settings: h.settings });
        h.silentBoot = false;
        const starterView = win.activeTabView;
        ipc("switch-workspace", a.oid);
        await vi.advanceTimersByTimeAsync(12000);
        expect(lastPending(starterView)).toEqual({ phase: "retrying", workspaceName: "A" });
        const [view] = viewsForTab(a.activetabid);
        view.initResolve();
        await vi.advanceTimersByTimeAsync(500);
        expect(h.onScreen()).toBe(a.activetabid);
        expect(win.workspaceId).toBe(a.oid);
        expect(viewsForTab(a.activetabid)).toEqual([view]);
        expect(lastPending(starterView)).toBeNull();
    });

    it("dismisses a failed pending state and stays on the workspace on screen", async () => {
        const starter = await setup({ isDev: true });
        await warmSpare();
        const a = h.backend.addWorkspace("A");
        h.silentBoot = true;
        h.tabviewModule.discardHotSpareTab();
        h.tabviewModule.ensureHotSpareTab({ settings: h.settings });
        const starterView = win.activeTabView;
        ipc("switch-workspace", a.oid);
        await vi.advanceTimersByTimeAsync(10200);
        expect(lastPending(starterView)?.phase).toBe("failed");
        pendingAction(starterView, "dismiss");
        expect(lastPending(starterView)).toBeNull();
        expect(h.onScreen()).toBe(starter.activetabid);
    });

    it("shows a view that initialized but did not report ready after the retry (#68)", async () => {
        await setup();
        await warmSpare();
        const a = h.backend.addWorkspace("A");
        h.silentRender = true;
        const starterView = win.activeTabView;
        const t0 = Date.now();
        ipc("switch-workspace", a.oid);
        await vi.advanceTimersByTimeAsync(10100);
        expect(h.onScreen()).not.toBe(a.activetabid);
        expect(lastPending(starterView)?.phase).toBe("retrying");
        await vi.advanceTimersByTimeAsync(9800);
        expect(h.onScreen()).not.toBe(a.activetabid);
        await vi.advanceTimersByTimeAsync(300);
        expect(h.onScreen()).toBe(a.activetabid);
        expect(win.workspaceId).toBe(a.oid);
        expect(screenSince(t0).find((e) => e[1] === a.activetabid)[0]).toBeLessThanOrEqual(20200);
        expect(lastPending(starterView)).toBeNull();
    });

    it("drops a view whose tab was deleted meanwhile instead of showing it", async () => {
        const starter = await setup();
        await warmSpare();
        const a = h.backend.addWorkspace("A");
        h.silentRender = true;
        const starterView = win.activeTabView;
        ipc("switch-workspace", a.oid);
        await vi.advanceTimersByTimeAsync(500);
        h.backend.tabs.delete(a.activetabid);
        await vi.advanceTimersByTimeAsync(20500);
        expect(h.onScreen()).toBe(starter.activetabid);
        expect(win.workspaceId).toBe(starter.oid);
        expect(backendWindowWs()).toBe(starter.oid);
        expect(liveTabViews()).not.toContain(a.activetabid);
        // Not a readiness failure: no Reload is offered for a workspace that is gone.
        expect(lastPending(starterView)).toBeNull();
    });
});

describe("window pending state (#450)", () => {
    it("shows the pending state once the grace has passed while a view loads and clears it when the view is on screen", async () => {
        await setup();
        const a = h.backend.addWorkspace("A");
        h.tabviewModule.discardHotSpareTab();
        const starterView = win.activeTabView;
        const { ViewPendingGraceMs } = await import("./moltenterm-view-pending");
        const t0 = Date.now();
        ipc("switch-workspace", a.oid);
        await vi.advanceTimersByTimeAsync(ViewPendingGraceMs - 10);
        expect(pendingMessages(starterView)).toEqual([]);
        await vi.advanceTimersByTimeAsync(50);
        const [[shownAt, state]] = pendingMessages(starterView);
        expect(shownAt - t0).toBeLessThanOrEqual(ViewPendingGraceMs + 40);
        expect(state).toEqual({ phase: "loading", workspaceName: "A" });
        await vi.advanceTimersByTimeAsync(1000);
        expect(h.onScreen()).toBe(a.activetabid);
        const clearedAt = pendingMessages(starterView).find((m) => m[1] == null)[0];
        const shownOnScreenAt = screenSince(t0).find((e) => e[1] === a.activetabid)[0] + t0;
        expect(clearedAt).toBeGreaterThanOrEqual(shownOnScreenAt);
        expect(clearedAt - shownOnScreenAt).toBeLessThan(20);
        // The view that was loading never draws the pending state of its own switch.
        expect(pendingMessages(win.activeTabView)).toEqual([]);
    });

    it("names the last workspace asked for when clicks come during a pending switch, and lands on it", async () => {
        const starter = await setup();
        const a = h.backend.addWorkspace("A");
        const b = h.backend.addWorkspace("B");
        h.tabviewModule.discardHotSpareTab();
        const starterView = win.activeTabView;
        const { ViewPendingGraceMs } = await import("./moltenterm-view-pending");
        const t0 = Date.now();
        ipc("switch-workspace", a.oid);
        await vi.advanceTimersByTimeAsync(ViewPendingGraceMs + 50);
        expect(lastPending(starterView)).toEqual({ phase: "loading", workspaceName: "A" });
        ipc("switch-workspace", b.oid);
        await vi.advanceTimersByTimeAsync(20);
        expect(lastPending(starterView)).toEqual({ phase: "loading", workspaceName: "B" });
        // The pending state stays on screen between the two switches.
        const states = pendingMessages(starterView).map((m) => m[1]);
        expect(states.indexOf(null)).toBe(-1);
        await vi.advanceTimersByTimeAsync(3000);
        expect(win.workspaceId).toBe(b.oid);
        expect(h.onScreen()).toBe(b.activetabid);
        expect(screenSince(t0).some((e) => e[1] === a.activetabid)).toBe(false);
        expect(screenSince(t0).every((e) => e[1] === starter.activetabid || e[1] === b.activetabid)).toBe(true);
        expect(lastPending(starterView)).toBeNull();
    });

    it("a launch whose first tab is slow shows the pending page, never an empty window, and offers Reload", async () => {
        const ws = await setup({ silentStart: true });
        await vi.advanceTimersByTimeAsync(100);
        const w = h.windows[0];
        await vi.advanceTimersByTimeAsync(2800);
        expect(w.visible).toBe(false);
        await vi.advanceTimersByTimeAsync(200);
        expect(w.visible).toBe(true);
        expect(h.onScreen()).toBe("(pending)");
        const page: any = h.allViews.find((v: any) => v.moltenPendingView);
        expect(page.moltenPendingState).toBe("loading");
        await vi.advanceTimersByTimeAsync(7000);
        expect(page.moltenPendingState).toBe("retrying");
        // Its renderer lives: the launch keeps waiting past both readiness periods (#1665), then gives up.
        await vi.advanceTimersByTimeAsync(10100);
        expect(page.moltenPendingState).toBe("retrying");
        await vi.advanceTimersByTimeAsync(120000);
        expect(page.moltenPendingState).toBe("failed");
        expect(h.onScreen()).toBe("(pending)");
        win = await h.startup;
        h.silentBoot = false;
        h.tabviewModule.discardHotSpareTab();
        await warmSpare();
        page.webContents.emit("will-navigate", { preventDefault: () => {} }, "moltenterm-pending://reload");
        await vi.advanceTimersByTimeAsync(1000);
        expect(h.onScreen()).toBe(ws.activetabid);
        expect(page.webContents.destroyed).toBe(true);
        // Once the window is visible it always shows the pending page or a tab, never nothing.
        expect(h.screen.filter((e) => e[0] >= 3000 && e[1] === "")).toEqual([]);
    });

    it("a launch whose first tab boots after both readiness periods shows it, without Reload (#1665)", async () => {
        const ws = await setup({ silentStart: true });
        await vi.advanceTimersByTimeAsync(25000);
        const page: any = h.allViews.find((v: any) => v.moltenPendingView);
        expect(page.moltenPendingState).toBe("retrying");
        const [view] = viewsForTab(ws.activetabid);
        expect(view.webContents.destroyed).toBe(false);
        // Before #1665 the view was dropped at the second deadline and the window stayed on the failed page.
        view.initResolve();
        await vi.advanceTimersByTimeAsync(2000);
        win = await h.startup;
        expect(h.onScreen()).toBe(ws.activetabid);
        expect(viewsForTab(ws.activetabid)).toEqual([view]);
        expect(page.webContents.destroyed).toBe(true);
    });

    it("a launch stops waiting for a first tab whose renderer crashed while it booted (#1665)", async () => {
        const ws = await setup({ silentStart: true });
        await vi.advanceTimersByTimeAsync(25000);
        const page: any = h.allViews.find((v: any) => v.moltenPendingView);
        expect(page.moltenPendingState).toBe("retrying");
        const [view] = viewsForTab(ws.activetabid);
        view.webContents.isCrashed = () => true;
        await vi.advanceTimersByTimeAsync(1500);
        expect(page.moltenPendingState).toBe("failed");
        expect(h.onScreen()).toBe("(pending)");
    });

    it("a launch whose first tab loads in time never shows the pending page", async () => {
        const ws = await setup();
        expect(h.allViews.some((v: any) => v.moltenPendingView)).toBe(false);
        expect(h.onScreen()).toBe(ws.activetabid);
    });
});

describe("tab view priority (#450, FR-PERF-004 AC1)", () => {
    // The newest view with no tab (a view taken for a tab gets its tab id only once acquired).
    function spare(): any {
        return h.allViews
            .filter((v: any) => v.waveTabId == null && !v.moltenPendingView && !v.webContents.destroyed)
            .pop();
    }

    it("raises the spare while it loads and the view being switched to, and restores the view once it is on screen", async () => {
        await setup();
        h.tabviewModule.discardHotSpareTab();
        h.tabviewModule.ensureHotSpareTab({ settings: h.settings });
        expect(spare().webContents.throttling).toBe(false);
        expect(win.activeTabView.webContents.throttling).toBe(true);
        await vi.advanceTimersByTimeAsync(RendererBootMs + 50);
        const a = h.backend.addWorkspace("A");
        ipc("switch-workspace", a.oid);
        await vi.advanceTimersByTimeAsync(30);
        const [view] = viewsForTab(a.activetabid);
        expect(view.webContents.throttling).toBe(false);
        await vi.advanceTimersByTimeAsync(1000);
        expect(h.onScreen()).toBe(a.activetabid);
        expect(view.webContents.throttling).toBe(true);
        // the spare made for the next tab waits throttled once it has loaded (#2848)
        expect(spare().webContents.throttling).toBe(true);
    });

    it("raises a cached view being switched back to for the time of the switch", async () => {
        const starter = await setup();
        await addVisitedWorkspace();
        const starterView = viewsForTab(starter.activetabid)[0];
        const seen: boolean[] = [];
        const orig = starterView.webContents.setBackgroundThrottling.bind(starterView.webContents);
        starterView.webContents.setBackgroundThrottling = (allowed: boolean) => {
            seen.push(allowed);
            orig(allowed);
        };
        ipc("switch-workspace", starter.oid);
        await vi.advanceTimersByTimeAsync(1000);
        expect(h.onScreen()).toBe(starter.activetabid);
        expect(seen).toEqual([false, true]);
    });

    it("a spare made while a view is being shown, and still loading, is raised only once that view is done", async () => {
        await setup();
        const a = h.backend.addWorkspace("A");
        h.tabviewModule.discardHotSpareTab();
        h.silentBoot = true;
        ipc("switch-workspace", a.oid);
        await vi.advanceTimersByTimeAsync(1000);
        expect(spare()).toBeDefined();
        expect(spare().webContents.throttling).toBe(true);
        await vi.advanceTimersByTimeAsync(20000);
        expect(queueLength()).toBe(0);
        expect(spare().webContents.throttling).toBe(false);
    });

    it("moltenterm:tabviewpriority false keeps Chromium's backgrounding", async () => {
        await setup({ settings: { "moltenterm:tabviewpriority": false } });
        await warmSpare();
        expect(spare().webContents.throttling).toBe(true);
        const a = h.backend.addWorkspace("A");
        ipc("switch-workspace", a.oid);
        await vi.advanceTimersByTimeAsync(30);
        expect(viewsForTab(a.activetabid)[0].webContents.throttling).toBe(true);
        await vi.advanceTimersByTimeAsync(1000);
        expect(h.onScreen()).toBe(a.activetabid);
        expect(h.allViews.every((v: any) => v.webContents.throttling)).toBe(true);
    });
});

// #2848. A view with background throttling off reports document.visibilityState "visible" and renders whether or not
// anyone can see it (Electron 45, spec/api-web-contents.spec.ts, "setBackgroundThrottling() on a page nobody can see":
// turning it off shows a hidden page, turning it back on hides it again). Everything of the frontend that pauses on
// visibilityState (the terminals' WebGL release, the activity model, the stores that stop polling) therefore pauses
// only on a view that is throttled. These tests pin who is not: the spare while it loads, and a view while its show runs.
describe("the spare's priority and the pages' visibility (#2848)", () => {
    function spare(): any {
        return h.allViews
            .filter((v: any) => v.waveTabId == null && !v.moltenPendingView && !v.webContents.destroyed)
            .pop();
    }

    function throttlingOf(view: any): string[] {
        return h.throttleTrace.filter((e) => e.endsWith(` ${view.webContents.id}`));
    }

    // What the page of a view reports as document.visibilityState: a view with throttling off shows whatever it is,
    // a throttled one follows the view (in the window, not hidden, at the origin).
    function reportedVisibility(view: any): "visible" | "hidden" {
        if (!view.webContents.throttling) {
            return "visible";
        }
        const onScreen =
            h.windows[0].contentView.children.includes(view) &&
            view.visible !== false &&
            view.bounds.x === 0 &&
            view.bounds.y === 0 &&
            view.bounds.width > 0;
        return onScreen ? "visible" : "hidden";
    }

    function visiblePages(): string[] {
        return h.allViews
            .filter((v: any) => !v.webContents.destroyed && !v.moltenPendingView && reportedVisibility(v) === "visible")
            .map((v: any) => v.waveTabId ?? "(spare)");
    }

    async function freshLoadingSpare(): Promise<any> {
        h.tabviewModule.discardHotSpareTab();
        h.tabviewModule.ensureHotSpareTab({ settings: h.settings });
        return spare();
    }

    it("a spare gives its priority back once its page has loaded", async () => {
        await setup();
        const idle = await freshLoadingSpare();
        expect(idle.webContents.throttling).toBe(false);
        await vi.advanceTimersByTimeAsync(RendererBootMs - 50);
        expect(idle.webContents.throttling).toBe(false);
        await vi.advanceTimersByTimeAsync(100);
        expect(throttlingOf(idle)).toEqual([`raise ${idle.webContents.id}`, `throttle ${idle.webContents.id}`]);
        expect(idle.webContents.throttling).toBe(true);
    });

    it("a tab taking the loaded spare raises it before its wave-init, and restores it once it is on screen", async () => {
        await setup();
        const idle = await freshLoadingSpare();
        await vi.advanceTimersByTimeAsync(RendererBootMs + 50);
        const id = idle.webContents.id;
        const a = h.backend.addWorkspace("A");
        ipc("switch-workspace", a.oid);
        await vi.advanceTimersByTimeAsync(1000);
        expect(viewsForTab(a.activetabid)[0]).toBe(idle);
        expect(h.onScreen()).toBe(a.activetabid);
        expect(throttlingOf(idle)).toEqual([
            `raise ${id}`,
            `throttle ${id}`,
            `raise ${id}`,
            `wave-init ${id}`,
            `throttle ${id}`,
        ]);
    });

    it("raises the spare in the very task a tab takes it, whichever switch takes it", async () => {
        await setup();
        const idle = await freshLoadingSpare();
        await vi.advanceTimersByTimeAsync(RendererBootMs + 50);
        expect(idle.webContents.throttling).toBe(true);
        const seen: boolean[] = [];
        const orig = idle.webContents.setBackgroundThrottling.bind(idle.webContents);
        idle.webContents.setBackgroundThrottling = (allowed: boolean) => {
            seen.push(allowed);
            orig(allowed);
        };
        const taken: string[] = [];
        const origSend = idle.webContents.send.bind(idle.webContents);
        idle.webContents.send = (channel: string, ...args: any[]) => {
            taken.push(`${channel} while throttling ${idle.webContents.throttling ? "on" : "off"}`);
            origSend(channel, ...args);
        };
        ipc("create-workspace");
        await vi.advanceTimersByTimeAsync(1000);
        expect(seen[0]).toBe(false);
        expect(taken.filter((e) => e.startsWith("wave-init"))).toEqual(["wave-init while throttling off"]);
    });

    it("never raises a spare that has loaded when a window action ends", async () => {
        const starter = await setup();
        await addVisitedWorkspace();
        const idle = spare();
        expect(idle.webContents.throttling).toBe(true);
        const before = h.throttleTrace.length;
        ipc("switch-workspace", starter.oid);
        await vi.advanceTimersByTimeAsync(1000);
        expect(h.onScreen()).toBe(starter.activetabid);
        expect(h.throttleTrace.slice(before).filter((e) => e.endsWith(` ${idle.webContents.id}`))).toEqual([]);
        expect(idle.webContents.throttling).toBe(true);
    });

    it("a spare that loads while a view is being shown waits throttled when that view is done", async () => {
        await setup();
        const a = h.backend.addWorkspace("A");
        h.tabviewModule.discardHotSpareTab();
        h.silentBoot = true;
        ipc("switch-workspace", a.oid);
        await vi.advanceTimersByTimeAsync(100);
        h.silentBoot = false;
        await vi.advanceTimersByTimeAsync(1000);
        const idle = spare();
        expect(idle.webContents.throttling).toBe(true);
        await vi.advanceTimersByTimeAsync(20000);
        expect(queueLength()).toBe(0);
        expect(idle.webContents.throttling).toBe(true);
        expect(throttlingOf(idle)).toEqual([]);
    });

    it("keeps the priority of a spare whose renderer is ready but whose page is still loading", async () => {
        await setup();
        const idle = await freshLoadingSpare();
        idle.webContents.loading = true;
        await vi.advanceTimersByTimeAsync(RendererBootMs + 50);
        expect(idle.webContents.throttling).toBe(false);
        idle.webContents.loading = false;
        idle.webContents.emit("did-stop-loading");
        expect(idle.webContents.throttling).toBe(true);
    });

    it("leaves a spare taken before its page stopped loading to the tab that took it", async () => {
        await setup();
        const idle = await freshLoadingSpare();
        idle.webContents.loading = true;
        await vi.advanceTimersByTimeAsync(RendererBootMs + 50);
        const a = h.backend.addWorkspace("A");
        h.silentRender = true;
        ipc("switch-workspace", a.oid);
        await vi.advanceTimersByTimeAsync(200);
        expect(viewsForTab(a.activetabid)[0]).toBe(idle);
        idle.webContents.loading = false;
        idle.webContents.emit("did-stop-loading");
        expect(idle.webContents.throttling).toBe(false);
        h.silentRender = false;
    });

    it("a spare given back by a switch that was cancelled waits throttled once it has loaded", async () => {
        const starter = await setup();
        const a = h.backend.addWorkspace("A");
        const idle = await freshLoadingSpare();
        const log = console.log as unknown as { mock: { calls: unknown[][] } };
        ipc("switch-workspace", a.oid);
        await vi.advanceTimersByTimeAsync(10);
        ipc("switch-workspace", starter.oid);
        await vi.advanceTimersByTimeAsync(2000);
        expect(h.onScreen()).toBe(starter.activetabid);
        const returned = log.mock.calls.some((args) => args[0] === "returnSpareTab: unused view kept as the hot spare");
        expect(returned).toBe(true);
        expect(spare()).toBe(idle);
        expect(idle.webContents.throttling).toBe(true);
    });

    it("a spare discarded before it has loaded is never throttled afterwards", async () => {
        await setup();
        const idle = await freshLoadingSpare();
        h.tabviewModule.discardHotSpareTab();
        const before = throttlingOf(idle).length;
        await vi.advanceTimersByTimeAsync(RendererBootMs + 50);
        expect(idle.webContents.destroyed).toBe(true);
        expect(throttlingOf(idle).length).toBe(before);
    });

    it("only the view on screen and the views being brought on screen report visible", async () => {
        const starter = await setup();
        expect(visiblePages()).toEqual([starter.activetabid]);
        const a = h.backend.addWorkspace("A");
        ipc("switch-workspace", a.oid);
        await vi.advanceTimersByTimeAsync(30);
        // the new view renders off screen at the foreground priority while the view on screen stays
        expect(visiblePages()).toEqual([starter.activetabid, a.activetabid]);
        await vi.advanceTimersByTimeAsync(1000);
        expect(h.onScreen()).toBe(a.activetabid);
        // the starter's view is parked and hidden, the next spare waits: both pause
        expect(visiblePages()).toEqual([a.activetabid]);
    });

    it("the views of every workspace left and the spare report hidden once the switches settle", async () => {
        const starter = await setup();
        let shown = starter.activetabid;
        for (let i = 0; i < 5; i++) {
            const ws = await addVisitedWorkspace();
            shown = ws.activetabid;
            expect(h.onScreen()).toBe(shown);
            expect(visiblePages()).toEqual([shown]);
        }
        ipc("switch-workspace", starter.oid);
        await vi.advanceTimersByTimeAsync(2000);
        expect(h.onScreen()).toBe(starter.activetabid);
        expect(visiblePages()).toEqual([starter.activetabid]);
    });

    it("moltenterm:tabviewpriority false leaves every page to Chromium: the spare reports hidden from the start", async () => {
        await setup({ settings: { "moltenterm:tabviewpriority": false } });
        await warmSpare();
        expect(throttlingOf(spare())).toEqual([]);
        expect(visiblePages()).toEqual([h.onScreen()]);
    });
});

describe("window action queue: never stuck", () => {
    type Step = { name: string; method: string; fault: "throw" | "null"; act: () => Promise<void> };
    const steps: Step[] = [
        { name: "createtab", method: "CreateTab", fault: "throw", act: async () => ipc("create-tab") },
        { name: "createtab", method: "CreateTab", fault: "null", act: async () => ipc("create-tab") },
        {
            name: "switchtab",
            method: "SetActiveTab",
            fault: "throw",
            act: async () => {
                const ws = h.backend.workspaces.get(win.workspaceId);
                const tabId = h.backend.newId("tab-");
                h.backend.tabs.add(tabId);
                ws.tabids.push(tabId);
                ipc("set-active-tab", tabId);
            },
        },
        {
            name: "closetab",
            method: "CloseTab",
            fault: "null",
            act: async () => h.ipc.get("close-tab")(senderEvent(), win.workspaceId, win.activeTabView.waveTabId, false),
        },
        {
            name: "closetab",
            method: "CloseTab",
            fault: "throw",
            act: async () => h.ipc.get("close-tab")(senderEvent(), win.workspaceId, win.activeTabView.waveTabId, false),
        },
        {
            name: "switchworkspace",
            method: "SwitchWorkspace",
            fault: "null",
            act: async () => ipc("switch-workspace", h.backend.addWorkspace("X").oid),
        },
        {
            name: "switchworkspace",
            method: "SwitchWorkspace",
            fault: "throw",
            act: async () => ipc("switch-workspace", h.backend.addWorkspace("X").oid),
        },
        {
            name: "deleteworkspace",
            method: "GetWorkspace",
            fault: "throw",
            act: async () => win.queueDeleteWorkspace(win.workspaceId),
        },
        {
            name: "deleteworkspace",
            method: "DeleteWorkspace",
            fault: "throw",
            act: async () => win.queueDeleteWorkspace(h.backend.addWorkspace("X").oid),
        },
        {
            name: "deleteworkspace",
            method: "DeleteWorkspace",
            fault: "null",
            act: async () => win.queueDeleteWorkspace(win.workspaceId),
        },
        {
            name: "resetworkspace",
            method: "ResetWorkspace",
            fault: "throw",
            act: async () => win.queueResetWorkspace(),
        },
        { name: "resetworkspace", method: "GetWorkspace", fault: "throw", act: async () => win.queueResetWorkspace() },
    ];

    it.each(steps)("$name with $method answering $fault: the next action still runs", async (step) => {
        await setup();
        await warmSpare();
        const next = h.backend.addWorkspace("Next");
        h.backend.faults.set(step.method, step.fault);
        // The failing action is running when the next one is queued, then runs alone.
        const failing = step.act();
        await vi.advanceTimersByTimeAsync(0);
        ipc("switch-workspace", next.oid);
        await vi.advanceTimersByTimeAsync(3000);
        await failing;
        expect(queueLength()).toBe(0);
        if (!win.isDestroyed()) {
            ipc("switch-workspace", next.oid);
            await vi.advanceTimersByTimeAsync(3000);
            expect(win.workspaceId).toBe(next.oid);
            expect(h.onScreen()).toBe(next.activetabid);
        }
    });

    it("a switch the backend answers with nothing does not block the action queued behind it", async () => {
        const starter = await setup();
        const other = await addVisitedWorkspace();
        await warmSpare();
        h.backend.faults.set("SwitchWorkspace", "null");
        ipc("switch-workspace", starter.oid);
        await vi.advanceTimersByTimeAsync(3);
        ipc("create-tab");
        await vi.advanceTimersByTimeAsync(2000);
        // Before #449: the `return` inside processActionQueue left the next action in the queue for good, and every
        // later action queued behind it.
        expect(queueLength()).toBe(0);
        expect(win.workspaceId).toBe(other.oid);
        expect(h.backend.workspaces.get(other.oid).tabids).toHaveLength(2);
        expect(h.onScreen()).toBe(h.backend.workspaces.get(other.oid).activetabid);
        const third = h.backend.addWorkspace("Third");
        ipc("switch-workspace", third.oid);
        await vi.advanceTimersByTimeAsync(2000);
        expect(h.onScreen()).toBe(third.activetabid);
    });
});

describe("hidden tab view budget (#454, FR-PERF-008)", () => {
    async function visitSixWorkspaces() {
        const starter = await setup();
        const others: FakeWs[] = [];
        for (let i = 0; i < 5; i++) {
            await warmSpare();
            others.push(await addVisitedWorkspace());
        }
        return { starter, others };
    }

    function liveViews(): any[] {
        return h.allViews.filter((v: any) => !v.webContents.destroyed && v.waveTabId != null);
    }

    it("keeps at most 3 hidden views, really hidden, and rebuilds an evicted workspace within 1 s", async () => {
        const { starter, others } = await visitSixWorkspaces();
        const onScreen = h.onScreen();
        expect(onScreen).toBe(others[4].activetabid);
        const hidden = liveViews().filter((v) => v.waveTabId !== onScreen);
        expect(hidden.map((v) => v.waveTabId).sort()).toEqual(
            [others[1].activetabid, others[2].activetabid, others[3].activetabid].sort()
        );
        expect(hidden.every((v) => v.visible === false)).toBe(true);
        expect(liveTabViews()).not.toContain(starter.activetabid);
        await warmSpare();
        const t0 = Date.now();
        ipc("switch-workspace", starter.oid);
        await vi.advanceTimersByTimeAsync(2000);
        expect(h.onScreen()).toBe(starter.activetabid);
        expect(screenSince(t0).find((e) => e[1] === starter.activetabid)[0]).toBeLessThan(1000);
        expect(h.rendererErrors).toEqual([]);
    });

    it("shows a cached hidden view again, visible and on screen", async () => {
        const { others } = await visitSixWorkspaces();
        const t0 = Date.now();
        ipc("switch-workspace", others[2].oid);
        await vi.advanceTimersByTimeAsync(1000);
        expect(h.onScreen()).toBe(others[2].activetabid);
        const view = liveViews().find((v) => v.waveTabId === others[2].activetabid);
        expect(view.visible).toBe(true);
        expect(screenSince(t0).find((e) => e[1] === others[2].activetabid)[0]).toBeLessThan(150);
    });

    it("restores the previous behaviour with moltenterm:tabviewbudget false", async () => {
        const starter = await setup();
        const budget = await import("./moltenterm-tabview-budget");
        budget.noteTabViewBudgetSettings({ "moltenterm:tabviewbudget": false });
        for (let i = 0; i < 5; i++) {
            await warmSpare();
            await addVisitedWorkspace();
        }
        const live = liveViews();
        expect(live.length).toBe(6);
        expect(live.every((v) => v.visible !== false)).toBe(true);
        expect(liveTabViews()).toContain(starter.activetabid);
    });
});

describe("hidden tab view budget never loses unsaved work (#454)", () => {
    it("keeps a hidden view whose renderer holds unsaved edits, and shows it again with them", async () => {
        const starter = await setup();
        const starterView: any = h.allViews.find((v: any) => v.waveTabId === starter.activetabid);
        starterView.webContents.unsavedWork = true;
        const others: FakeWs[] = [];
        for (let i = 0; i < 5; i++) {
            await warmSpare();
            others.push(await addVisitedWorkspace());
        }
        expect(starterView.webContents.destroyed).toBe(false);
        expect(liveTabViews()).toContain(starter.activetabid);
        // the pinned view counts within the budget: two other hidden views stay
        expect(liveTabViews()).not.toContain(others[1].activetabid);
        expect(liveTabViews()).toContain(others[2].activetabid);
        const t0 = Date.now();
        ipc("switch-workspace", starter.oid);
        await vi.advanceTimersByTimeAsync(1000);
        expect(h.onScreen()).toBe(starter.activetabid);
        expect(h.allViews.find((v: any) => v.waveTabId === starter.activetabid)).toBe(starterView);
        expect(screenSince(t0).find((e) => e[1] === starter.activetabid)[0]).toBeLessThan(150);
    });
});

// #1250: deleting a workspace left the window on its placeholder. The view on screen was a tab of the deleted workspace
// while emain's state named another one; the sweep (#448) destroyed it and nothing showed the window's active tab again.
describe("a window always shows a live view of its active tab (#1250)", () => {
    function liveViewOf(tabId: string): any {
        return h.allViews.find((v: any) => v.waveTabId === tabId && !v.webContents.destroyed);
    }

    function expectShowsLive(tabId: string) {
        expect(h.onScreen()).toBe(tabId);
        expect(win.activeTabView?.waveTabId).toBe(tabId);
        expect(win.activeTabView.webContents.destroyed).toBe(false);
        expect(queueLength()).toBe(0);
    }

    function activeTabOf(wsId: string): string {
        return h.backend.workspaces.get(wsId).activetabid;
    }

    // The incident's drift: the window shows, as its active view, the cached view of another workspace's tab while its
    // workspace stays the one it switched to; that view's isActiveTab flag says it is hidden, so the sweep (#448) takes
    // it for a hidden view.
    async function driftActiveViewTo(view: any) {
        await win.setActiveTab(view.waveTabId, false);
        await vi.advanceTimersByTimeAsync(500);
        expect(win.activeTabView).toBe(view);
        view.isActiveTab = false;
    }

    it("deletes the workspace on screen: the window switches to another one first, then deletes it", async () => {
        const starter = await setup();
        const a = await addVisitedWorkspace();
        await warmSpare();
        const b = await addVisitedWorkspace();
        const bTab = b.activetabid;
        h.backend.calls = [];
        ipc("delete-workspace", b.oid);
        await vi.advanceTimersByTimeAsync(3000);
        expect(h.backend.workspaces.has(b.oid)).toBe(false);
        expect([starter.oid, a.oid]).toContain(win.workspaceId);
        expectShowsLive(activeTabOf(win.workspaceId));
        const switchAt = h.backend.calls.findIndex((c) => c.startsWith("SwitchWorkspace"));
        const deleteAt = h.backend.calls.indexOf(`DeleteWorkspace ${b.oid}`);
        expect(switchAt).toBeGreaterThanOrEqual(0);
        expect(switchAt).toBeLessThan(deleteAt);
        expect(liveViewOf(bTab)).toBeUndefined();
    });

    it("deletes another workspace whose view is still cached: the window keeps showing its own tab", async () => {
        await setup();
        const a = await addVisitedWorkspace();
        await warmSpare();
        const b = await addVisitedWorkspace();
        expect(liveViewOf(a.activetabid)).toBeDefined();
        ipc("delete-workspace", a.oid);
        await vi.advanceTimersByTimeAsync(3000);
        expect(h.backend.workspaces.has(a.oid)).toBe(false);
        expect(win.workspaceId).toBe(b.oid);
        expectShowsLive(b.activetabid);
        expect(liveViewOf(a.activetabid)).toBeUndefined();
    });

    it("deletes the workspace whose view is on screen while the window's state names another one", async () => {
        await setup();
        const a = await addVisitedWorkspace();
        await warmSpare();
        const b = await addVisitedWorkspace();
        const aView = liveViewOf(a.activetabid);
        await driftActiveViewTo(aView);
        expect(h.onScreen()).toBe(a.activetabid);
        expect(win.workspaceId).toBe(b.oid);
        ipc("delete-workspace", a.oid);
        await vi.advanceTimersByTimeAsync(3000);
        expect(h.backend.workspaces.has(a.oid)).toBe(false);
        expect(aView.webContents.destroyed).toBe(true);
        expect(win.workspaceId).toBe(b.oid);
        expectShowsLive(b.activetabid);
    });

    it("deletes the last workspace: a new one is made and the window lands on it", async () => {
        const starter = await setup();
        await warmSpare();
        ipc("delete-workspace", starter.oid);
        await vi.advanceTimersByTimeAsync(3000);
        expect(h.backend.workspaces.has(starter.oid)).toBe(false);
        expect(h.backend.calls).toContain("CreateWorkspace");
        expect(win.isDestroyed()).toBe(false);
        expect(h.backend.workspaces.has(win.workspaceId)).toBe(true);
        expectShowsLive(activeTabOf(win.workspaceId));
    });

    it("recreates the active tab's view when the view on screen is destroyed", async () => {
        const starter = await setup();
        await warmSpare();
        const shown = win.activeTabView;
        win.removeTabView(starter.activetabid, true);
        await vi.advanceTimersByTimeAsync(3000);
        expect(shown.webContents.destroyed).toBe(true);
        expectShowsLive(starter.activetabid);
        expect(win.activeTabView).not.toBe(shown);
    });

    it("resyncs, instead of doing nothing, when a renderer asks for the workspace emain believes is on screen", async () => {
        await setup();
        const a = await addVisitedWorkspace();
        await warmSpare();
        const b = await addVisitedWorkspace();
        const aView = liveViewOf(a.activetabid);
        await driftActiveViewTo(aView);
        expect(h.onScreen()).toBe(a.activetabid);
        // a's renderer, on screen, believes b is not shown; the window's 1 s repositioning cannot fix this one
        h.ipc.get("switch-workspace")({ sender: aView.webContents, senderFrame: aView.webContents.mainFrame }, b.oid);
        await vi.advanceTimersByTimeAsync(3000);
        expect(win.workspaceId).toBe(b.oid);
        expectShowsLive(b.activetabid);
    });
});

describe("a burst of closes and switches (#1778)", () => {
    function addTabs(wsId: string, n: number): string[] {
        const ws = h.backend.workspaces.get(wsId);
        return Array.from({ length: n }, () => {
            const id = h.backend.newId("tab-");
            h.backend.tabs.add(id);
            ws.tabids.push(id);
            return id;
        });
    }

    function tabsOf(wsId: string): string[] {
        return h.backend.workspaces.get(wsId).tabids;
    }

    it("closes every view asked while another action runs, each answering true once it is gone", async () => {
        const starter = await setup();
        await warmSpare();
        const first = starter.activetabid;
        const tabs = addTabs(starter.oid, 7);
        const keep = tabs[6];
        ipc("set-active-tab", keep);
        await vi.advanceTimersByTimeAsync(1);
        const answers = tabs.slice(0, 6).map((id) =>
            (ipc("close-tab", starter.oid, id, false) as Promise<boolean>).then((ok) => ({
                ok,
                goneThen: !tabsOf(starter.oid).includes(id),
            }))
        );
        await vi.advanceTimersByTimeAsync(30_000);
        // Before #1778: the queue kept one pending action, so only the last close of the burst ran.
        expect(await Promise.all(answers)).toEqual(tabs.slice(0, 6).map(() => ({ ok: true, goneThen: true })));
        expect(tabsOf(starter.oid)).toEqual([first, keep]);
        expect(queueLength()).toBe(0);
    });

    it("runs a burst of switches and closes in order, ending on the last switch", async () => {
        const starter = await setup();
        await warmSpare();
        const first = starter.activetabid;
        const [a, b, c, d] = addTabs(starter.oid, 4);
        const calls = [
            ipc("set-active-tab", a),
            ipc("close-tab", starter.oid, b, false),
            ipc("set-active-tab", c),
            ipc("set-active-tab", d),
            ipc("close-tab", starter.oid, c, false),
            ipc("set-active-tab", d),
        ];
        await vi.advanceTimersByTimeAsync(30_000);
        await Promise.all(calls);
        expect(tabsOf(starter.oid)).toEqual([first, a, d]);
        expect(h.onScreen()).toBe(d);
        expect(queueLength()).toBe(0);
    });

    it("answers false when the close could not remove the tab", async () => {
        const starter = await setup();
        await warmSpare();
        const [a] = addTabs(starter.oid, 1);
        h.backend.faults.set("CloseTab", "null");
        const answer = ipc("close-tab", starter.oid, a, false) as Promise<boolean>;
        await vi.advanceTimersByTimeAsync(5000);
        expect(await answer).toBe(false);
        expect(tabsOf(starter.oid)).toContain(a);
    });
});

// The switch picture (#2375): a switch shows the target's last picture at once, on the view being left; the target wears
// it before its reinit and puts it away once painted; and none of it makes the target come on screen later.
describe("the landing check of a switch (#2419)", () => {
    function landingLines(): string[] {
        return (console.log as any).mock.calls
            .map((c: unknown[]) => String(c[0]))
            .filter((m: string) => m.startsWith("[#2419] switch to") || m.includes("landing check"));
    }

    it("watches only the view a switch put on screen, and a newer switch replaces the watch", async () => {
        const starter = await setup();
        await vi.advanceTimersByTimeAsync(3000);
        // the window's first view came with no switch: nothing is watched
        expect(h.trace.filter((e) => e.endsWith("landing"))).toEqual([]);
        const other = h.backend.addWorkspace("Other");
        h.trace = [];
        ipc("switch-workspace", other.oid);
        await vi.advanceTimersByTimeAsync(1000);
        ipc("switch-workspace", starter.oid);
        await vi.advanceTimersByTimeAsync(4000);
        expect(h.onScreen()).toBe(starter.activetabid);
        const landed = landingLines();
        expect(landed).toHaveLength(1);
        expect(landed[0]).toMatch(
            new RegExp(
                `^\\[#2419\\] switch to ${starter.activetabid} landed: on screen, visible, background .*, content opacity 1$`
            )
        );
        const starterView = viewsForTab(starter.activetabid)[0];
        expect(h.trace.filter((e) => e.endsWith("landing"))).toEqual([`js ${starterView.webContents.id} landing`]);
    });
});

describe("the switch picture (#2375)", () => {
    // The starter workspace is left for another one, and its picture is kept; both views stay cached.
    async function leaveStarter() {
        const starter = await setup();
        const other = await addVisitedWorkspace();
        await vi.advanceTimersByTimeAsync(1000);
        const leaver = win.activeTabView;
        const target = viewsForTab(starter.activetabid)[0];
        return { starter, other, leaver, target };
    }

    async function timeToScreen(withPictures: boolean): Promise<number> {
        const previous = process.env.MOLTENTERM_SWITCHPICTURE;
        process.env.MOLTENTERM_SWITCHPICTURE = withPictures ? "1" : "0";
        try {
            const { starter } = await leaveStarter();
            const t0 = Date.now();
            ipc("switch-workspace", starter.oid);
            await vi.advanceTimersByTimeAsync(3000);
            return screenSince(t0).find((e) => e[1] === starter.activetabid)[0];
        } finally {
            if (previous == null) {
                delete process.env.MOLTENTERM_SWITCHPICTURE;
            } else {
                process.env.MOLTENTERM_SWITCHPICTURE = previous;
            }
        }
    }

    it("shows the picture on the view being left within the action, and wears it on the target before its reinit", async () => {
        const { starter, leaver, target } = await leaveStarter();
        h.trace = [];
        const t0 = Date.now();
        ipc("switch-workspace", starter.oid);
        await vi.advanceTimersByTimeAsync(20);
        expect(h.trace).toContain(`js ${leaver.webContents.id} overlay`);
        await vi.advanceTimersByTimeAsync(3000);
        const t = (entry: string) => h.trace.indexOf(entry);
        const onTarget = (what: string) => `js ${target.webContents.id} ${what}`;
        // the target wears the picture before it comes on screen, and puts it away once it has painted
        expect(t(onTarget("cover"))).toBeGreaterThan(-1);
        expect(t(onTarget("cover"))).toBeLessThan(t(`screen ${starter.activetabid}`));
        expect(t(onTarget("dissolve"))).toBeGreaterThan(t(`screen ${starter.activetabid}`));
        expect(t(`js ${leaver.webContents.id} remove-overlay`)).toBeGreaterThan(-1);
        expect(h.onScreen()).toBe(starter.activetabid);
        // never an empty window on the way
        expect(screenSince(t0).every((e) => e[1] !== "")).toBe(true);
        expect(h.rendererErrors).toEqual([]);
    });

    it("puts the target on screen no later than without any picture", async () => {
        const without = await timeToScreen(false);
        const withPicture = await timeToScreen(true);
        expect(withPicture).toBeLessThanOrEqual(without);
    });

    it("shows no picture for a workspace not left before", async () => {
        await setup();
        const fresh = h.backend.addWorkspace("Fresh");
        await warmSpare();
        h.trace = [];
        ipc("switch-workspace", fresh.oid);
        await vi.advanceTimersByTimeAsync(3000);
        expect(h.trace.filter((e) => e.startsWith("js") && !e.endsWith("settle") && !e.endsWith("landing"))).toEqual(
            []
        );
        expect(h.onScreen()).toBe(fresh.activetabid);
    });

    it("holds back what is typed in the view being left while its screen shows the target, then lets it through", async () => {
        const { starter, leaver } = await leaveStarter();
        const key = (init: object) => {
            const event = {
                prevented: false,
                preventDefault() {
                    this.prevented = true;
                },
            };
            leaver.webContents.emit("before-input-event", event, { type: "keyDown", key: "a", ...init });
            return event.prevented;
        };
        ipc("switch-workspace", starter.oid);
        await vi.advanceTimersByTimeAsync(10);
        expect(key({})).toBe(true);
        expect(key({ meta: true })).toBe(false);
        await vi.advanceTimersByTimeAsync(3000);
        expect(key({})).toBe(false);
    });
});
