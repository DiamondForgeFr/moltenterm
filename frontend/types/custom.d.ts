// Copyright 2026, Command Line Inc.
// SPDX-License-Identifier: Apache-2.0

import type { WaveEnv } from "@/app/waveenv/waveenv";
import type { AccessibilitySnapshot } from "@/moltenterm-shell/terminal-accessibility/screen-reader"; // MOLTENTERM-PATCH (#808)
import { type Placement } from "@floating-ui/react";
import type * as jotai from "jotai";
import type * as rxjs from "rxjs";

declare global {
    type GlobalAtomsType = {
        builderId: jotai.Atom<string>; // readonly (for builder mode)
        builderAppId: jotai.PrimitiveAtom<string>; // app being edited in builder mode
        uiContext: jotai.Atom<UIContext>; // driven from windowId, tabId
        workspaceId: jotai.Atom<string>; // derived from window WOS object
        workspace: jotai.Atom<Workspace>; // driven from workspaceId via WOS
        fullConfigAtom: jotai.PrimitiveAtom<FullConfigType>; // driven from WOS, settings -- updated via WebSocket
        waveaiModeConfigAtom: jotai.PrimitiveAtom<Record<string, AIModeConfigType>>; // resolved AI mode configs -- updated via WebSocket
        settingsAtom: jotai.Atom<SettingsType>; // derrived from fullConfig
        hasCustomAIPresetsAtom: jotai.Atom<boolean>; // derived from fullConfig
        hasConfigErrors: jotai.Atom<boolean>; // derived from fullConfig
        staticTabId: jotai.Atom<string>;
        isFullScreen: jotai.PrimitiveAtom<boolean>;
        zoomFactorAtom: jotai.PrimitiveAtom<number>;
        controlShiftDelayAtom: jotai.PrimitiveAtom<boolean>;
        prefersReducedMotionAtom: jotai.Atom<boolean>;
        documentHasFocus: jotai.PrimitiveAtom<boolean>;
        updaterStatusAtom: jotai.PrimitiveAtom<UpdaterStatus>;
        modalOpen: jotai.PrimitiveAtom<boolean>;
        allConnStatus: jotai.Atom<ConnStatus[]>;
        reinitVersion: jotai.PrimitiveAtom<number>;
        waveAIRateLimitInfoAtom: jotai.PrimitiveAtom<RateLimitInfo>;
    };

    type ThrottledValueAtom<T> = jotai.WritableAtom<T, [update: jotai.SetStateAction<T>], void>;

    type AtomWithThrottle<T> = {
        currentValueAtom: jotai.Atom<T>;
        throttledValueAtom: ThrottledValueAtom<T>;
    };

    type DebouncedValueAtom<T> = jotai.WritableAtom<T, [update: jotai.SetStateAction<T>], void>;

    type AtomWithDebounce<T> = {
        currentValueAtom: jotai.Atom<T>;
        debouncedValueAtom: DebouncedValueAtom<T>;
    };

    type SplitAtom<Item> = Atom<Atom<Item>[]>;
    type WritableSplitAtom<Item> = WritableAtom<PrimitiveAtom<Item>[], [SplitAtomAction<Item>], void>;

    type TabLayoutData = {
        blockId: string;
    };

    type GlobalInitOptions = {
        tabId?: string;
        platform: NodeJS.Platform;
        windowId: string;
        clientId: string;
        environment: "electron" | "renderer";
        primaryTabStartup?: boolean;
        builderId?: string;
        isPreview?: boolean;
    };

    type WaveInitOpts = {
        tabId: string;
        clientId: string;
        windowId: string;
        activate: boolean;
        primaryTabStartup?: boolean;
    };

    type BuilderInitOpts = {
        builderId: string;
        clientId: string;
        windowId: string;
    };

    // MOLTENTERM-PATCH (#371): opaque tokens authorize captured targets, never arbitrary URLs or windows.
    type GuestContextMenu = {
        guestX?: number;
        guestY?: number;
        guestScale?: number;
        guestId: number;
        x: number;
        y: number;
        linkURL?: string;
        selectionText?: string;
        editable?: boolean;
        imageToken?: string;
    };
    // MOLTENTERM-PATCH (#2843): must match SidebarBitmap in emain/moltenterm-sidebar-bitmap.ts. Premultiplied pixels, 4
    // bytes each in the order named, row after row.
    type CapturedBitmap = { width: number; height: number; order: "bgra" | "rgba"; data: Uint8Array };

    type ElectronApi = {
        // MOLTENTERM-PATCH (#808): read-only native detection; explicit settings remain renderer-owned.
        getAccessibilitySupport: () => AccessibilitySnapshot;
        onAccessibilitySupportChange: (callback: (snapshot: AccessibilitySnapshot) => void) => () => void;
        revokeContextMenuTarget?: (token: string) => void;
        captureContextMenuTarget?: (guestId?: number) => string;
        executeContextMenuRole?: (token: string, role: string) => void;
        saveContextMenuImage?: (token: string) => void;
        onGuestContextMenu?: (callback: (menu: GuestContextMenu) => void) => () => void;
        setContextMenuGuest?: (guestId: number, active: boolean) => void;
        getAuthKey(): string; // get-auth-key
        getIsDev(): boolean; // get-is-dev
        getCursorPoint: () => Electron.Point; // get-cursor-point
        getPlatform: () => NodeJS.Platform; // get-platform
        getEnv: (varName: string) => string; // get-env
        getUserName: () => string; // get-user-name
        getHostName: () => string; // get-host-name
        getDataDir: () => string; // get-data-dir
        getConfigDir: () => string; // get-config-dir
        getHomeDir: () => string; // get-home-dir
        getWebviewPreload: () => string; // get-webview-preload
        getAboutModalDetails: () => AboutModalDetails; // get-about-modal-details
        getZoomFactor: () => number; // get-zoom-factor
        showWorkspaceAppMenu: (workspaceId: string) => void; // workspace-appmenu-show
        showBuilderAppMenu: (builderId: string) => void; // builder-appmenu-show
        showContextMenu: (
            workspaceId: string,
            menu: ElectronContextMenuItem[],
            token?: string,
            target?: string
        ) => void; // contextmenu-show
        onContextMenuClick: (callback: (id: string | null, token?: string) => void) => void; // contextmenu-click
        onNavigate: (callback: (url: string) => void) => void;
        onIframeNavigate: (callback: (url: string) => void) => void;
        downloadFile: (path: string) => void; // download
        openExternal: (url: string) => void; // open-external
        onFullScreenChange: (callback: (isFullScreen: boolean) => void) => void; // fullscreen-change
        onZoomFactorChange: (callback: (zoomFactor: number) => void) => void; // zoom-factor-change
        onUpdaterStatusChange: (callback: (status: UpdaterStatus) => void) => void; // app-update-status
        getUpdaterStatus: () => UpdaterStatus; // get-app-update-status
        getUpdaterChannel: () => string; // get-updater-channel
        installAppUpdate: () => void; // install-app-update
        onMenuItemAbout: (callback: () => void) => void; // menu-item-about
        updateWindowControlsOverlay: (rect: Dimensions) => void; // update-window-controls-overlay
        onReinjectKey: (callback: (waveEvent: WaveKeyboardEvent, guestId?: number) => void) => void; // reinject-key; MOLTENTERM-PATCH (#1722): guestId, the page that held the key back
        setWebviewFocus: (focusedId: number) => void; // webview-focus, focusedId is the getWebContentsId of the webview
        registerGlobalWebviewKeys: (keys: string[]) => void; // register-global-webview-keys
        onControlShiftStateUpdate: (callback: (state: boolean) => void) => void; // control-shift-state-update
        onMoltentermKeyNotice?: (callback: (waveEvent: WaveKeyboardEvent) => void) => void; // moltenterm-key-notice (MOLTENTERM-PATCH #1242)
        createWorkspace: () => void; // create-workspace
        switchWorkspace: (workspaceId: string) => void; // switch-workspace
        deleteWorkspace: (workspaceId: string) => void; // delete-workspace
        resetWorkspace: (workspaceId: string) => void; // reset-workspace (MOLTENTERM-PATCH #222)
        undoWorkspace: (undoId: string, workspaceId: string) => void; // undo-workspace (MOLTENTERM-PATCH #1324)
        setActiveTab: (tabId: string) => void; // set-active-tab
        createTab: (blockDef?: BlockDef) => void; // create-tab (MOLTENTERM-PATCH #1232: a new view may start with a given block)
        closeTab: (workspaceId: string, tabId: string, confirmClose: boolean) => Promise<boolean>; // close-tab
        setWindowInitStatus: (status: "ready" | "wave-ready") => void; // set-window-init-status
        onWaveInit: (callback: (initOpts: WaveInitOpts) => void) => void; // wave-init
        onBuilderInit: (callback: (initOpts: BuilderInitOpts) => void) => void; // builder-init
        sendLog: (log: string) => void; // fe-log
        onQuicklook: (filePath: string) => void; // quicklook
        openNativePath(filePath: string): void; // open-native-path
        revealNativePath(filePath: string): void; // reveal-native-path; MOLTENTERM-PATCH (#1575)
        copyFileToClipboard(filePath: string): Promise<"copied" | "unsupported" | "invalid" | "failed">; // moltenterm-copy-file; MOLTENTERM-PATCH (#2115): puts the file itself on the clipboard (FR-FILE-005)
        trashItem(filePath: string): Promise<"trashed" | "invalid" | "missing" | "denied" | "failed">; // moltenterm-trash-item; MOLTENTERM-PATCH (#2899): moves one entry of this computer to the system trash, never deletes it (FR-FILE-006)
        copyFilesToClipboard(filePaths: string[]): Promise<{ result: "copied" | "unsupported" | "invalid" | "failed"; marker: string }>; // moltenterm-copy-files; MOLTENTERM-PATCH (#2899): puts every file, folder and link on the clipboard in one item (FR-FILE-006)
        readClipboardFiles(): Promise<{ marker: string; files: string[] }>; // moltenterm-read-clipboard-files; MOLTENTERM-PATCH (#2899): the files the clipboard carries, and a marker that changes with it (FR-FILE-006)
        openThirdPartyNotices: () => Promise<boolean>; // moltenterm-open-third-party-notices; MOLTENTERM-PATCH (#2126): false when the build holds no notices file
        openWorkspaceWindow: (workspaceId: string) => Promise<"opened" | "focused" | "invalid">; // moltenterm-open-workspace-window; MOLTENTERM-PATCH (#2476): "Open a context in a new window" opens a window on a workspace, or brings the window that shows it forward
        captureScreenshot(rect: Electron.Rectangle, opts?: { width?: number; flatSkipTop?: number }): Promise<string>; // capture-screenshot; MOLTENTERM-PATCH (#1545, #1814): optional thumbnail width (a JPEG), and the share of the top left out when a frame of one flat colour is refused (the answer is then "")
        captureBitmap(rect: Electron.Rectangle): Promise<CapturedBitmap>; // capture-screenshot (bitmap mode); MOLTENTERM-PATCH (#2843): the raw pixels of the view for the sidebar snapshot (a hidden view's painted without showing it to its page), encoded by the page, never by main; null when there is nothing to hand out
        setKeyboardChordMode: () => void; // set-keyboard-chord-mode
        clearWebviewStorage: (webContentsId: number) => Promise<void>; // clear-webview-storage
        setWaveAIOpen: (isOpen: boolean) => void; // set-waveai-open
        setWindowButtons: (state: { visible: boolean; zoom: number; peekGap?: number } | null) => void; // moltenterm-window-buttons, MOLTENTERM-PATCH (#1216, #1279, #1293)
        setWindowLook: (look: { translucent: boolean; blur: boolean; reducedMotion?: boolean }) => void; // moltenterm-window-look, MOLTENTERM-PATCH (#1281, #2390)
        getWindowLookSupport: () => Promise<{ translucent: boolean; blur: boolean }>; // MOLTENTERM-PATCH (#1281)
        moltentermGetSystemIdleSec: () => Promise<number>; // moltenterm-system-idle-get, MOLTENTERM-PATCH (#1958)
        // Brokk's kind colleague runs in Electron main (emain/moltenterm-colleague.ts), MOLTENTERM-PATCH (#2221): the
        // shapes are PageFacts, MomentsUpdate and Moment of frontend/moltenterm-shell/boss/brokk-colleague*.ts
        moltentermBrokkStart: (facts: any) => Promise<any>; // moltenterm-brokk-start: the moments as they now are
        moltentermBrokkStop: () => void; // moltenterm-brokk-stop
        moltentermBrokkFacts: (facts: any) => void; // moltenterm-brokk-facts
        moltentermBrokkInput: (facts: any) => void; // moltenterm-brokk-input
        moltentermBrokkShown: (id: string) => any; // moltenterm-brokk-shown (sync): the moment, null when another window has it
        moltentermBrokkSeen: (id: string) => void; // moltenterm-brokk-seen
        onMoltentermBrokkMoments: (callback: (update: any) => void) => () => void; // moltenterm-brokk-moments
        closeBuilderWindow: () => void; // close-builder-window
        incrementTermCommands: (opts?: { isRemote?: boolean; isWsl?: boolean; isDurable?: boolean }) => void; // increment-term-commands
        nativePaste: () => void; // native-paste
        openBuilder: (appId?: string) => void; // open-builder
        setBuilderWindowAppId: (appId: string) => void; // set-builder-window-appid
        doRefresh: () => void; // do-refresh
        getPathForFile: (file: File) => string; // webUtils.getPathForFile
        saveTextFile: (fileName: string, content: string) => Promise<boolean>; // save-text-file
        setIsActive: () => Promise<void>; // set-is-active
    };

    type ElectronContextMenuItem = {
        id: string; // unique id, used for communication
        label: string;
        role?: string; // electron role (optional)
        type?: "separator" | "normal" | "submenu" | "checkbox" | "radio" | "header";
        submenu?: ElectronContextMenuItem[];
        checked?: boolean;
        visible?: boolean;
        enabled?: boolean;
        sublabel?: string;
        accelerator?: string; // MOLTENTERM-PATCH (#370): shown only, the key model handles the keys
    };

    // MOLTENTERM-PATCH (#371, #408): optional presentation metadata; the menu host renders a heading per section.
    type ContextMenuItem = {
        icon?: string;
        // MOLTENTERM-PATCH (#1962): a site's icon (an image address) drawn in the icon's place, the generic web icon when
        // it cannot be drawn
        iconImage?: string;
        // MOLTENTERM-PATCH (#1962): the icon was measured too dark for a dark surface, so it sits on a light plate
        iconImageDark?: boolean;
        destructive?: boolean;
        section?: string;
        label?: string;
        type?: "separator" | "normal" | "submenu" | "checkbox" | "radio" | "header";
        role?: string; // electron role (optional)
        click?: () => void; // not required if role is set
        submenu?: ContextMenuItem[];
        checked?: boolean;
        visible?: boolean;
        enabled?: boolean;
        sublabel?: string;
        accelerator?: string; // MOLTENTERM-PATCH (#370): an Electron accelerator, from the shortcut registry
        tooltip?: string; // MOLTENTERM-PATCH (#1344): shown on hover by MoltenTerm's menus, not by native ones
        // MOLTENTERM-PATCH (#2688): a state mark in the icon's place (the heat scale's dot), a muted word after the label on
        // the same line, an action word at the row's end (the row's click does it) and a row that only says something. The
        // native menus fold the hint and the action into the sublabel and drop the others.
        dot?: "ready" | "draft" | "running" | "waiting";
        hint?: string;
        trail?: string;
        note?: boolean;
        // MOLTENTERM-PATCH (#2724): a row that changes in place. stays: its click runs and the menu stays open; live: the row
        // as it is now (its fields replace this item's own), read from a store; action: a button, a busy mark or a done tag at
        // the row's end, which the row's own click does; tone: the sublabel's colour. A native menu cannot change once shown:
        // it takes a live row as it is when it opens, and folds the action's words into the sublabel.
        stays?: boolean;
        live?: jotai.Atom<ContextMenuItem>;
        action?: { label: string; kind?: "primary" | "secondary" | "busy" | "done"; icon?: "rotate" | "plug" };
        tone?: "muted" | "danger";
        // MOLTENTERM-PATCH (#2906): the tag of an account (FR-ACCT-015) before the label, which is the account's name; with
        // name set, the tag and that name come after the label (a row that says "the account of this workspace is"). tag is the
        // tag's accessible name. A native menu has no tag: it folds the name into the sublabel.
        account?: { color: string; label: string; icon?: string; tag: string; name?: string };
    };

    type KeyPressDecl = {
        mods: {
            Cmd?: boolean;
            Option?: boolean;
            Shift?: boolean;
            Ctrl?: boolean;
            Alt?: boolean;
            Meta?: boolean;
        };
        key: string;
        keyType: string;
    };

    type SubjectWithRef<T> = rxjs.Subject<T> & { refCount: number; release: () => void };

    type HeaderElem =
        | IconButtonDecl
        | ToggleIconButtonDecl
        | HeaderText
        | HeaderInput
        | HeaderDiv
        | HeaderTextButton
        | ConnectionButton
        | MenuButton
        | HeaderPillElem; // MOLTENTERM-PATCH (#406)

    type IconButtonCommon = {
        icon: string | React.ReactNode;
        iconColor?: string;
        iconSpin?: boolean;
        className?: string;
        title?: string;
        disabled?: boolean;
        noAction?: boolean;
        pressed?: boolean; // MOLTENTERM-PATCH (#1328): a button that switches something on or off says which
    };

    type IconButtonDecl = IconButtonCommon & {
        elemtype: "iconbutton";
        click?: (e: React.MouseEvent<any>) => void;
        longClick?: (e: React.MouseEvent<any>) => void;
    };

    type ToggleIconButtonDecl = IconButtonCommon & {
        elemtype: "toggleiconbutton";
        active: jotai.WritableAtom<boolean, [boolean], void>;
    };

    type HeaderTextButton = {
        elemtype: "textbutton";
        text: string;
        className?: string;
        title?: string;
        onClick?: (e: React.MouseEvent<any>) => void;
    };

    type HeaderText = {
        elemtype: "text";
        text: string;
        ref?: React.RefObject<HTMLDivElement>;
        className?: string;
        noGrow?: boolean;
        onClick?: (e: React.MouseEvent<any>) => void;
    };

    type HeaderInput = {
        elemtype: "input";
        value: string;
        className?: string;
        isDisabled?: boolean;
        ref?: React.RefObject<HTMLInputElement>;
        onChange?: (e: React.ChangeEvent<HTMLInputElement>) => void;
        onKeyDown?: (e: React.KeyboardEvent<HTMLInputElement>) => void;
        onFocus?: (e: React.FocusEvent<HTMLInputElement>) => void;
        onBlur?: (e: React.FocusEvent<HTMLInputElement>) => void;
    };

    type HeaderDiv = {
        elemtype: "div";
        className?: string;
        children: HeaderElem[];
        onMouseOver?: (e: React.MouseEvent<any>) => void;
        onMouseOut?: (e: React.MouseEvent<any>) => void;
        onClick?: (e: React.MouseEvent<any>) => void;
    };

    // MOLTENTERM-PATCH (#406): a view's state in its header, drawn with MoltenTerm's one Pill (FR-SHELL-052)
    type HeaderPillElem = {
        elemtype: "pill";
        text: string;
        tone?: "neutral" | "warning" | "danger";
        title?: string;
        icon?: string;
        busy?: boolean; // MOLTENTERM-PATCH (#1714): the pill draws the domino loader (DS-SHELL-154)
        className?: string; // MOLTENTERM-PATCH (#2899): `mt-pill-folds` keeps the mark alone in a slot with no room for the words
        onClick?: () => void;
    };

    type ConnectionButton = {
        elemtype: "connectionbutton";
        icon: string;
        text: string;
        iconColor: string;
        onClick?: (e: React.MouseEvent<any>) => void;
        connected: boolean;
    };

    type MenuItem = {
        label: string;
        icon?: string | React.ReactNode;
        subItems?: MenuItem[];
        onClick?: (e: React.MouseEvent<any>) => void;
    };

    type MenuButtonProps = {
        items: MenuItem[];
        className?: string;
        text: string;
        title?: string;
        menuPlacement?: Placement;
    };

    type MenuButton = {
        elemtype: "menubutton";
    } & MenuButtonProps;

    type SearchAtoms = {
        searchValue: PrimitiveAtom<string>;
        resultsIndex: PrimitiveAtom<number>;
        resultsCount: PrimitiveAtom<number>;
        isOpen: PrimitiveAtom<boolean>;
        focusInput: PrimitiveAtom<number>;
        regex?: PrimitiveAtom<boolean>;
        caseSensitive?: PrimitiveAtom<boolean>;
        wholeWord?: PrimitiveAtom<boolean>;
    };

    declare type ViewComponentProps<T extends ViewModel> = {
        blockId: string;
        blockRef: React.RefObject<HTMLDivElement>;
        contentRef: React.RefObject<HTMLDivElement>;
        model: T;
    };

    declare type ViewComponent = React.FC<ViewComponentProps>;

    type ViewModelInitType = {
        blockId: string;
        nodeModel: BlockNodeModel;
        tabModel: TabModel;
        waveEnv: WaveEnv;
    };

    type ViewModelClass = new (initOpts: ViewModelInitType) => ViewModel;

    interface ViewModel {
        // The type of view, used for identifying and rendering the appropriate component.
        viewType: string;

        useTermHeader?: jotai.Atom<boolean>;

        hideViewName?: jotai.Atom<boolean>;

        // Icon representing the view, can be a string or an IconButton declaration.
        viewIcon?: jotai.Atom<string | IconButtonDecl>;

        // Display name for the view, used in UI headers.
        viewName?: jotai.Atom<string>;

        // Optional header text or elements for the view.
        viewText?: jotai.Atom<string | HeaderElem[]>;

        termDurableStatus?: jotai.Atom<BlockJobStatusData | null>;
        termConfigedDurable?: jotai.Atom<null | boolean>;

        // Icon button displayed before the title in the header.
        preIconButton?: jotai.Atom<IconButtonDecl>;

        // Icon buttons displayed at the end of the block header.
        endIconButtons?: jotai.Atom<IconButtonDecl[]>;

        // Background styling metadata for the block.
        blockBg?: jotai.Atom<MetaType>;

        noHeader?: jotai.Atom<boolean>;

        // Whether the block manages its own connection (e.g., for remote access).
        manageConnection?: jotai.Atom<boolean>;

        // If true, filters out 'nowsh' connections (when managing connections)
        filterOutNowsh?: jotai.Atom<boolean>;

        // If true, removes padding inside the block content area.
        noPadding?: jotai.Atom<boolean>;

        // Atoms used for managing search functionality within the block.
        searchAtoms?: SearchAtoms;

        // The main view component associated with this ViewModel.
        viewComponent: ViewComponent<ViewModel>;

        // Function to determine if this is a basic terminal block.
        isBasicTerm?: (getFn: jotai.Getter) => boolean;

        // Returns menu items for the settings dropdown.
        getSettingsMenuItems?: () => ContextMenuItem[];

        // Attempts to give focus to the block, returning true if successful.
        giveFocus?: () => boolean;

        // Handles keydown events within the block.
        keyDownHandler?: (e: WaveKeyboardEvent) => boolean;

        // Cleans up resources when the block is disposed.
        dispose?: () => void;
    }

    type UpdaterStatus = "up-to-date" | "checking" | "downloading" | "ready" | "error" | "installing";

    // jotai doesn't export this type :/
    type Loadable<T> = { state: "loading" } | { state: "hasData"; data: T } | { state: "hasError"; error: unknown };

    interface Dimensions {
        width: number;
        height: number;
        left: number;
        top: number;
    }

    type TypeAheadModalType = { [key: string]: boolean };

    interface AboutModalDetails {
        version: string;
        buildTime: number;
    }

    type BlockComponentModel = {
        openSwitchConnection?: () => void;
        viewModel: ViewModel;
    };

    type ConnStatusType = "connected" | "connecting" | "disconnected" | "error" | "init";

    interface SuggestionBaseItem {
        label: string;
        value: string;
        icon?: string | React.ReactNode;
    }

    interface SuggestionConnectionItem extends SuggestionBaseItem {
        status: ConnStatusType;
        iconColor: string;
        onSelect?: (_: string) => void;
        current?: boolean;
    }

    interface SuggestionConnectionScope {
        headerText?: string;
        items: SuggestionConnectionItem[];
    }

    type SuggestionsType = SuggestionConnectionItem | SuggestionConnectionScope;

    type MarkdownResolveOpts = {
        connName: string;
        baseDir: string;
    };

    interface AbstractWshClient {
        recvRpcMessage(msg: RpcMessage): void;
    }

    type ClientRpcEntry = {
        reqId: string;
        startTs: number;
        command: string;
        msgFn: (msg: RpcMessage) => void;
    };

    type TimeSeriesMeta = {
        name?: string;
        color?: string;
        label?: string;
        maxy?: string | number;
        miny?: string | number;
        decimalPlaces?: number;
    };

    interface SuggestionRequestContext {
        widgetid: string;
        reqnum: number;
        dispose?: boolean;
    }

    type SuggestionsFnType = (query: string, reqContext: SuggestionRequestContext) => Promise<FetchSuggestionsResponse>;

    type DraggedFile = {
        uri: string;
        absParent: string;
        relName: string;
        isDir: boolean;
    };

    type ErrorButtonDef = {
        text: string;
        onClick: () => void;
    };

    type ErrorMsg = {
        status: string;
        text: string;
        level?: "error" | "warning";
        buttons?: Array<ErrorButtonDef>;
        closeAction?: () => void;
        showDismiss?: boolean;
    };

    type AIMessage = {
        messageid: string;
        parts: AIMessagePart[];
    };

    type AIMessagePart =
        | {
              type: "text";
              text: string;
          }
        | {
              type: "file";
              mimetype: string; // required
              filename?: string;
              data?: string; // base64 encoded data
              url?: string;
              size?: number;
              previewurl?: string;
          };

    type AIModeConfigWithMode = { mode: string } & AIModeConfigType;
}

export {};
