// Copyright 2026, Command Line Inc.
// SPDX-License-Identifier: Apache-2.0

const previewElectronApi: ElectronApi = {
    getAuthKey: () => "",
    getAccessibilitySupport: () => ({ available: false, enabled: false, revision: 0 }), // MOLTENTERM-PATCH (#808)
    onAccessibilitySupportChange: () => () => {},
    getIsDev: () => false,
    getCursorPoint: () => ({ x: 0, y: 0 }) as Electron.Point,
    getPlatform: () => "darwin",
    getEnv: (_varName: string) => "",
    getUserName: () => "",
    getHostName: () => "",
    getDataDir: () => "",
    getConfigDir: () => "",
    getHomeDir: () => "",
    getWebviewPreload: () => "",
    getAboutModalDetails: () => ({}) as AboutModalDetails,
    getZoomFactor: () => 1.0,
    showWorkspaceAppMenu: (_workspaceId: string) => {},
    showBuilderAppMenu: (_builderId: string) => {},
    // MOLTENTERM-PATCH (#371): previews have no privileged edit/image bridge.
    revokeContextMenuTarget: () => {},
    captureContextMenuTarget: () => "",
    executeContextMenuRole: () => {},
    saveContextMenuImage: () => {},
    setContextMenuGuest: () => {},
    onGuestContextMenu: () => () => {},
    showContextMenu: (_workspaceId: string, _menu: ElectronContextMenuItem[]) => {},
    onContextMenuClick: (_callback: (id: string | null) => void) => {},
    onNavigate: (_callback: (url: string) => void) => {},
    onIframeNavigate: (_callback: (url: string) => void) => {},
    downloadFile: (_path: string) => {},
    openExternal: (_url: string) => {},
    onFullScreenChange: (_callback: (isFullScreen: boolean) => void) => {},
    onZoomFactorChange: (_callback: (zoomFactor: number) => void) => {},
    onUpdaterStatusChange: (_callback: (status: UpdaterStatus) => void) => {},
    getUpdaterStatus: () => "up-to-date",
    getUpdaterChannel: () => "",
    installAppUpdate: () => {},
    onMenuItemAbout: (_callback: () => void) => {},
    updateWindowControlsOverlay: (_rect: Dimensions) => {},
    onReinjectKey: (_callback: (waveEvent: WaveKeyboardEvent) => void) => {},
    setWebviewFocus: (_focusedId: number) => {},
    registerGlobalWebviewKeys: (_keys: string[]) => {},
    onControlShiftStateUpdate: (_callback: (state: boolean) => void) => {},
    createWorkspace: () => {},
    switchWorkspace: (_workspaceId: string) => {},
    deleteWorkspace: (_workspaceId: string) => {},
    resetWorkspace: (_workspaceId: string) => {}, // MOLTENTERM-PATCH (#222)
    undoWorkspace: (_undoId: string, _workspaceId: string) => {}, // MOLTENTERM-PATCH (#1324)
    setActiveTab: (_tabId: string) => {},
    createTab: () => {},
    closeTab: (_workspaceId: string, _tabId: string, _confirmClose: boolean) => Promise.resolve(false),
    setWindowInitStatus: (_status: "ready" | "wave-ready") => {},
    onWaveInit: (_callback: (initOpts: WaveInitOpts) => void) => {},
    onBuilderInit: (_callback: (initOpts: BuilderInitOpts) => void) => {},
    sendLog: (_log: string) => {},
    onQuicklook: (_filePath: string) => {},
    openNativePath: (_filePath: string) => {},
    revealNativePath: (_filePath: string) => {}, // MOLTENTERM-PATCH (#1575)
    copyFileToClipboard: (_filePath: string) => Promise.resolve("copied" as const), // MOLTENTERM-PATCH (#2115)
    trashItem: (_filePath: string) => Promise.resolve("trashed" as const), // MOLTENTERM-PATCH (#2899)
    copyFilesToClipboard: (_filePaths: string[]) => Promise.resolve({ result: "copied" as const, marker: "" }), // MOLTENTERM-PATCH (#2899)
    readClipboardFiles: () => Promise.resolve({ marker: "", files: [] as string[] }), // MOLTENTERM-PATCH (#2899)
    openThirdPartyNotices: async () => false, // MOLTENTERM-PATCH (#2126)
    openWorkspaceWindow: async () => "invalid" as const, // MOLTENTERM-PATCH (#2476)
    captureScreenshot: (_rect: Electron.Rectangle) => Promise.resolve(""),
    captureBitmap: (_rect: Electron.Rectangle) => Promise.resolve(null as CapturedBitmap), // MOLTENTERM-PATCH (#2843)
    setKeyboardChordMode: () => {},
    clearWebviewStorage: (_webContentsId: number) => Promise.resolve(),
    setWaveAIOpen: (_isOpen: boolean) => {},
    setWindowButtons: (_state: { visible: boolean; zoom: number } | null) => {}, // MOLTENTERM-PATCH (#1216, #1279)
    setWindowLook: (_look: { translucent: boolean; blur: boolean }) => {}, // MOLTENTERM-PATCH (#1281)
    getWindowLookSupport: async () => ({ translucent: false, blur: false }), // MOLTENTERM-PATCH (#1281)
    moltentermGetSystemIdleSec: async () => 0, // MOLTENTERM-PATCH (#1958)
    moltentermBrokkStart: async (_facts: any) => ({ rev: 0, moments: [] }), // MOLTENTERM-PATCH (#2221)
    moltentermBrokkStop: () => {},
    moltentermBrokkFacts: (_facts: any) => {},
    moltentermBrokkInput: (_facts: any) => {},
    moltentermBrokkShown: (_id: string) => null,
    moltentermBrokkSeen: (_id: string) => {},
    onMoltentermBrokkMoments: (_callback: (update: any) => void) => () => {},
    closeBuilderWindow: () => {},
    incrementTermCommands: (_opts?: { isRemote?: boolean; isWsl?: boolean; isDurable?: boolean }) => {},
    nativePaste: () => {},
    openBuilder: (_appId?: string) => {},
    setBuilderWindowAppId: (_appId: string) => {},
    doRefresh: () => {},
    getPathForFile: (_file: File) => "", // MOLTENTERM-PATCH (#7): the mock lagged behind ElectronApi
    saveTextFile: (_fileName: string, _content: string) => Promise.resolve(false),
    setIsActive: async () => {},
};

function installPreviewElectronApi() {
    (window as any).api = previewElectronApi;
}

export { installPreviewElectronApi, previewElectronApi };
