// Copyright 2026, Command Line Inc.
// SPDX-License-Identifier: Apache-2.0

import { BlockNodeModel } from "@/app/block/blocktypes";
import { ContextMenuModel } from "@/app/store/contextmenu";
import { globalStore } from "@/app/store/jotaiStore";
import type { TabModel } from "@/app/store/tab-model";
import { TabRpcClient } from "@/app/store/wshrpcutil";
import { getOverrideConfigAtom, refocusNode } from "@/store/global";
import * as WOS from "@/store/wos";
import { goHistory, goHistoryBack, goHistoryForward } from "@/util/historyutil";
import { checkKeyPressed } from "@/util/keyutil";
import { PLATFORM } from "@/util/platformutil"; // MOLTENTERM-PATCH (#2115)
import { addOpenMenuItems } from "@/util/previewutil";
import { base64ToString, fireAndForget, isBlank, jotaiLoadableValue, stringToBase64 } from "@/util/util";
import { formatRemoteUri } from "@/util/waveutil";
import clsx from "clsx";
import { Atom, atom, Getter, PrimitiveAtom, WritableAtom } from "jotai";
import { loadable } from "jotai/utils";
import type * as MonacoTypes from "monaco-editor";
import { createRef } from "react";
import { I18nModel, t } from "../../../moltenterm-shell/i18n/i18n"; // MOLTENTERM-PATCH (#623)
import { translate } from "../../../moltenterm-shell/i18n/i18n-core"; // MOLTENTERM-PATCH (#623)
// MOLTENTERM-PATCH (#1624): the panel stays inside its workspace's project; the bookmarks moved there, project first
import {
    fileBookmarkMenu,
    FileConfineGate,
    fileConfineHeaderElems,
} from "../../../moltenterm-shell/file-confine/file-confine";
import { FileCopyModel } from "../../../moltenterm-shell/file-copy/file-copy"; // MOLTENTERM-PATCH (#2115)
import { makePreviewFileFocus } from "./preview-file-focus"; // MOLTENTERM-PATCH (#2899)
import { makePreviewFileRemove } from "./preview-file-remove"; // MOLTENTERM-PATCH (#2899)
import { makePreviewFileTransfer } from "./preview-file-transfer"; // MOLTENTERM-PATCH (#2899)
import { FileFilterModel } from "../../../moltenterm-shell/file-filter/file-filter"; // MOLTENTERM-PATCH (#1625)
import { GiveHostModel } from "../../../moltenterm-shell/file-select/give-host-model"; // MOLTENTERM-PATCH (#2899)
import { forgetSplitZoneOver } from "../../../moltenterm-shell/split/drop-state"; // MOLTENTERM-PATCH (#2899)
import { lazyViewComponent } from "../../../moltenterm-shell/lazy/view-lazy"; // MOLTENTERM-PATCH (#2846)
import { makeDirectoryDefaultMenuItems } from "./preview-directory-utils";
import type { PreviewEnv } from "./previewenv";

// MOLTENTERM-PATCH (#2846): the panel's component, with its directory table, its CSV and image views and its editors,
// loads when the first file panel mounts, not with the entry every tab view evaluates.
const LazyPreviewView = lazyViewComponent(() => import("./preview").then((m) => m.PreviewView));

// MOLTENTERM-PATCH (#1624): never settles, so a confined panel shows nothing of a path before the gate answers
const UndecidedPath = new Promise<never>(() => {});

const MaxFileSize = 1024 * 1024 * 10; // 10MB
const MaxCSVSize = 1024 * 1024 * 1; // 1MB

const textApplicationMimetypes = [
    "application/sql",
    "application/x-php",
    "application/x-pem-file",
    "application/x-httpd-php",
    "application/liquid",
    "application/graphql",
    "application/javascript",
    "application/typescript",
    "application/x-javascript",
    "application/x-typescript",
    "application/dart",
    "application/vnd.dart",
    "application/x-ruby",
    "application/sql",
    "application/wasm",
    "application/x-latex",
    "application/x-sh",
    "application/x-python",
    "application/x-awk",
];

// MOLTENTERM-PATCH (#2114): only real XML types; a bare includes("xml") caught the Office Open XML
// types (…openxmlformats…), ZIP files that the editor would corrupt on save
function isXmlMimeType(mimeType: string): boolean {
    const base = mimeType.split(";")[0].trim().toLowerCase();
    return (
        base == "text/xml" ||
        base == "application/xml" ||
        base == "application/xml-dtd" ||
        (base.startsWith("application/") && base.endsWith("+xml"))
    );
}

export function isTextFile(mimeType: string): boolean {
    if (mimeType == null) {
        return false;
    }
    return (
        mimeType.startsWith("text/") ||
        textApplicationMimetypes.includes(mimeType) ||
        (mimeType.startsWith("application/") &&
            (mimeType.includes("json") || mimeType.includes("yaml") || mimeType.includes("toml"))) ||
        isXmlMimeType(mimeType) // MOLTENTERM-PATCH (#2114)
    );
}

function isStreamingType(mimeType: string): boolean {
    if (mimeType == null) {
        return false;
    }
    return (
        mimeType.startsWith("application/pdf") ||
        mimeType.startsWith("video/") ||
        mimeType.startsWith("audio/") ||
        mimeType.startsWith("image/")
    );
}

function isMarkdownLike(mimeType: string): boolean {
    if (mimeType == null) {
        return false;
    }
    return mimeType.startsWith("text/markdown") || mimeType.startsWith("text/mdx");
}

function iconForFile(mimeType: string): string {
    if (mimeType == null) {
        mimeType = "unknown";
    }
    if (mimeType == "application/pdf") {
        return "file-pdf";
    } else if (mimeType.startsWith("image/")) {
        return "image";
    } else if (mimeType.startsWith("video/")) {
        return "film";
    } else if (mimeType.startsWith("audio/")) {
        return "headphones";
    } else if (isMarkdownLike(mimeType)) {
        return "file-lines";
    } else if (mimeType == "text/csv") {
        return "file-csv";
    } else if (
        mimeType.startsWith("text/") ||
        mimeType == "application/sql" ||
        (mimeType.startsWith("application/") &&
            (mimeType.includes("json") || mimeType.includes("yaml") || mimeType.includes("toml")))
    ) {
        return "file-code";
    } else {
        return "file";
    }
}

export class PreviewModel implements ViewModel {
    viewType: string;
    blockId: string;
    nodeModel: BlockNodeModel;
    tabModel: TabModel;
    noPadding?: Atom<boolean>;
    blockAtom: Atom<Block>;
    viewIcon: Atom<string | IconButtonDecl>;
    viewName: Atom<string>;
    viewText: Atom<HeaderElem[]>;
    preIconButton: Atom<IconButtonDecl>;
    endIconButtons: Atom<IconButtonDecl[]>;
    hideViewName: Atom<boolean>;
    previewTextRef: React.RefObject<HTMLDivElement>;
    editMode: Atom<boolean>;
    canPreview: PrimitiveAtom<boolean>;
    specializedView: Atom<Promise<{ specializedView?: string; errorStr?: string }>>;
    loadableSpecializedView: Atom<Loadable<{ specializedView?: string; errorStr?: string }>>;
    manageConnection: Atom<boolean>;
    connStatus: Atom<ConnStatus>;
    filterOutNowsh?: Atom<boolean>;

    metaFilePath: Atom<string>;
    statFilePath: Atom<Promise<string>>;
    loadableFileInfo: Atom<Loadable<FileInfo>>;
    connection: Atom<Promise<string>>;
    connectionImmediate: Atom<string>;
    statFile: Atom<Promise<FileInfo>>;
    fullFile: Atom<Promise<FileData>>;
    fileMimeType: Atom<Promise<string>>;
    fileMimeTypeLoadable: Atom<Loadable<string>>;
    fileContentSaved: PrimitiveAtom<string | null>;
    fileContent: WritableAtom<Promise<string>, [string], void>;
    newFileContent: PrimitiveAtom<string | null>;
    connectionError: PrimitiveAtom<string>;
    connectionRetry: PrimitiveAtom<number>; // MOLTENTERM-PATCH (#2899)
    stopConnectionWatch: () => void; // MOLTENTERM-PATCH (#2899)
    errorMsgAtom: PrimitiveAtom<ErrorMsg>;

    openFileModal: PrimitiveAtom<boolean>;
    openFileModalDelay: PrimitiveAtom<boolean>;
    openFileError: PrimitiveAtom<string>;
    openFileModalGiveFocusRef: React.RefObject<() => boolean>;

    markdownShowToc: PrimitiveAtom<boolean>;

    monacoRef: React.RefObject<MonacoTypes.editor.IStandaloneCodeEditor>;

    showHiddenFiles: PrimitiveAtom<boolean>;
    refreshVersion: PrimitiveAtom<number>;
    directorySearchActive: PrimitiveAtom<boolean>;
    refreshCallback: () => void;
    fileRemove = makePreviewFileRemove(this); // MOLTENTERM-PATCH (#2899): outlives the view of a folder
    fileTransfer = makePreviewFileTransfer(this); // MOLTENTERM-PATCH (#2899): so do copy, cut, paste and drag
    fileFocus = makePreviewFileFocus(this); // MOLTENTERM-PATCH (#2899): a shown file is read again at the focus when it changed
    directoryKeyDownHandler: (waveEvent: WaveKeyboardEvent) => boolean;
    codeEditKeyDownHandler: (waveEvent: WaveKeyboardEvent) => boolean;
    env: PreviewEnv;
    confine: FileConfineGate; // MOLTENTERM-PATCH (#1624)
    fileFilter: FileFilterModel; // MOLTENTERM-PATCH (#1625)
    fileCopy: FileCopyModel; // MOLTENTERM-PATCH (#2115)
    give: GiveHostModel; // MOLTENTERM-PATCH (#2899): the dialog that gives a selection to an agent outlives the listing

    constructor({ blockId, nodeModel, tabModel, waveEnv }: ViewModelInitType) {
        this.viewType = "preview";
        this.blockId = blockId;
        this.nodeModel = nodeModel;
        this.tabModel = tabModel;
        this.env = waveEnv;
        this.refreshVersion = atom(0);
        this.directorySearchActive = atom(false);
        this.previewTextRef = createRef();
        this.openFileModal = atom(false);
        this.openFileModalDelay = atom(false);
        this.openFileError = atom(null) as PrimitiveAtom<string>;
        this.openFileModalGiveFocusRef = createRef();
        this.manageConnection = atom(true);
        this.blockAtom = this.env.wos.getWaveObjectAtom<Block>(`block:${blockId}`);
        // MOLTENTERM-PATCH (#1624): every new file meta of the panel passes this gate, whoever wrote it
        this.confine = new FileConfineGate({
            blockAtom: this.blockAtom,
            workspaceAtom: this.env.atoms.workspace,
            writeMeta: (meta) => this.env.services.object.UpdateObjectMeta(WOS.makeORef("block", blockId), meta),
            onApplied: () => this.clearFileBuffers(),
        });
        // MOLTENTERM-PATCH (#1625): the filter and the hidden files choice live in the block meta (FR-FILE-002)
        this.fileFilter = new FileFilterModel({
            blockAtom: this.blockAtom,
            shownPathAtom: this.confine.shownPathAtom,
            rawPathAtom: this.confine.rawPathAtom,
            showHiddenSettingAtom: this.env.getSettingsKeyAtom("preview:showhiddenfiles"),
            writeMeta: (meta) => this.env.services.object.UpdateObjectMeta(WOS.makeORef("block", blockId), meta),
            isFocusedAtom: nodeModel?.isFocused,
        });
        this.showHiddenFiles = this.fileFilter.showHiddenAtom;
        // MOLTENTERM-PATCH (#2115): Copy file puts the shown file on the system clipboard (FR-FILE-005)
        this.fileCopy = new FileCopyModel({
            copy: (path) => this.env.electron.copyFileToClipboard(path),
            platform: () => PLATFORM,
            hasUnsaved: () => globalStore.get(this.newFileContent) != null,
        });
        // MOLTENTERM-PATCH (#2899): a question, a run and the give dialog hold each other out, in both directions
        this.give = new GiveHostModel(blockId, { held: () => this.fileRemove.busy || this.fileTransfer.busy });
        this.fileTransfer.held = () => this.fileRemove.busy || this.give.draft != null;
        this.markdownShowToc = atom(false);
        this.filterOutNowsh = atom(true);
        this.monacoRef = createRef();
        this.connectionError = atom("");
        this.connectionRetry = atom(0); // MOLTENTERM-PATCH (#2899)
        this.errorMsgAtom = atom(null) as PrimitiveAtom<ErrorMsg | null>;
        this.viewIcon = atom((get) => {
            const blockData = get(this.blockAtom);
            if (blockData?.meta?.icon) {
                return blockData.meta.icon;
            }
            const connStatus = get(this.connStatus);
            if (connStatus?.status != "connected") {
                return null;
            }
            const mimeTypeLoadable = get(this.fileMimeTypeLoadable);
            const mimeType = jotaiLoadableValue(mimeTypeLoadable, "");
            if (mimeType == "directory") {
                return {
                    elemtype: "iconbutton",
                    icon: "folder-open",
                    longClick: (e: React.MouseEvent<any>) => {
                        const menuItems: ContextMenuItem[] = fileBookmarkMenu(
                            globalStore.get(this.confine.scopeAtom),
                            (path) => fireAndForget(() => this.goHistory(path))
                        ); // MOLTENTERM-PATCH (#1624)
                        ContextMenuModel.getInstance().showContextMenu(menuItems, e);
                    },
                };
            }
            return iconForFile(mimeType);
        });
        this.editMode = atom((get) => {
            const blockData = get(this.blockAtom);
            return blockData?.meta?.edit ?? false;
        });
        this.viewName = atom((get) => translate(get(I18nModel.getInstance().localeAtom), "wave.block.viewPreview")); // MOLTENTERM-PATCH (#623)
        this.hideViewName = atom(true);
        this.viewText = atom((get) => {
            let headerPath = get(this.metaFilePath);
            const connStatus = get(this.connStatus);
            if (connStatus?.status != "connected") {
                return [
                    {
                        elemtype: "text",
                        text: headerPath,
                        className: "preview-filename",
                    },
                ];
            }
            const loadableSV = get(this.loadableSpecializedView);
            const isCeView = loadableSV.state == "hasData" && loadableSV.data.specializedView == "codeedit";
            const loadableFileInfo = get(this.loadableFileInfo);
            if (loadableFileInfo.state == "hasData") {
                headerPath = loadableFileInfo.data?.path;
                if (headerPath == "~") {
                    headerPath = `~ (${loadableFileInfo.data?.dir + "/" + loadableFileInfo.data?.name})`;
                }
            }
            if (!isBlank(headerPath) && headerPath != "/" && headerPath.endsWith("/")) {
                headerPath = headerPath.slice(0, -1);
            }
            const viewTextChildren: HeaderElem[] = [
                {
                    elemtype: "text",
                    text: headerPath,
                    ref: this.previewTextRef,
                    className: "preview-filename",
                    onClick: () => this.toggleOpenFileModal(),
                },
                ...fileConfineHeaderElems(get, this.confine, () => fireAndForget(() => this.goBackToProject())), // MOLTENTERM-PATCH (#1624)
            ];
            const fileCopyPill = this.fileCopy.pill(get); // MOLTENTERM-PATCH (#2115)
            if (fileCopyPill != null) {
                viewTextChildren.push(fileCopyPill);
            }
            viewTextChildren.push(...this.fileTransfer.pills(get)); // MOLTENTERM-PATCH (#2899): a cut waits, a gesture says
            let saveClassName = "grey";
            if (get(this.newFileContent) !== null) {
                saveClassName = "green";
            }
            if (isCeView) {
                const fileInfo = globalStore.get(this.loadableFileInfo);
                // MOLTENTERM-PATCH (#406): states are the header's one Pill, not buttons that do nothing
                if (fileInfo.state != "hasData") {
                    viewTextChildren.push({
                        elemtype: "pill",
                        text: translate(get(I18nModel.getInstance().localeAtom), "wave.editor.loading"),
                        tone: "neutral",
                        busy: true, // MOLTENTERM-PATCH (#1714): waiting = domino (DS-SHELL-154)
                    }); // MOLTENTERM-PATCH (#750)
                } else if (fileInfo.data.readonly) {
                    viewTextChildren.push({
                        elemtype: "pill",
                        text: translate(get(I18nModel.getInstance().localeAtom), "wave.editor.readOnly"), // MOLTENTERM-PATCH (#750)
                        tone: "neutral",
                        icon: "lock",
                        title: translate(get(I18nModel.getInstance().localeAtom), "wave.editor.readOnlyTitle"), // MOLTENTERM-PATCH (#750)
                    });
                } else {
                    viewTextChildren.push({
                        elemtype: "textbutton",
                        text: translate(get(I18nModel.getInstance().localeAtom), "wave.editor.save"), // MOLTENTERM-PATCH (#750)
                        className: clsx(`${saveClassName} rounded-[4px] !py-[2px] !px-[10px] text-[11px] font-[500]`),
                        onClick: () => fireAndForget(this.handleFileSave.bind(this)),
                    });
                }
                if (get(this.canPreview)) {
                    viewTextChildren.push({
                        elemtype: "textbutton",
                        text: translate(get(I18nModel.getInstance().localeAtom), "wave.editor.preview"), // MOLTENTERM-PATCH (#750)
                        className: "grey rounded-[4px] !py-[2px] !px-[10px] text-[11px] font-[500]",
                        onClick: () => fireAndForget(() => this.setEditMode(false)),
                    });
                }
            } else if (get(this.canPreview)) {
                viewTextChildren.push({
                    elemtype: "textbutton",
                    text: translate(get(I18nModel.getInstance().localeAtom), "wave.editor.edit"), // MOLTENTERM-PATCH (#750)
                    className: "grey rounded-[4px] !py-[2px] !px-[10px] text-[11px] font-[500]",
                    onClick: () => fireAndForget(() => this.setEditMode(true)),
                });
            }
            return [
                {
                    elemtype: "div",
                    children: viewTextChildren,
                },
            ] as HeaderElem[];
        });
        this.preIconButton = atom((get) => {
            const connStatus = get(this.connStatus);
            if (connStatus?.status != "connected") {
                return null;
            }
            const mimeType = jotaiLoadableValue(get(this.fileMimeTypeLoadable), "");
            const metaPath = get(this.metaFilePath);
            if (mimeType == "directory" && metaPath == "/") {
                return null;
            }
            return {
                elemtype: "iconbutton",
                icon: "chevron-left",
                title: translate(get(I18nModel.getInstance().localeAtom), "wave.files.parentFolder"), // MOLTENTERM-PATCH (#1328)
                click: this.goParentDirectory.bind(this),
            };
        });
        const viewEndIconButtons = atom((get) => {
            const connStatus = get(this.connStatus);
            if (connStatus?.status != "connected") {
                return null;
            }
            const mimeType = jotaiLoadableValue(get(this.fileMimeTypeLoadable), "");
            const loadableSV = get(this.loadableSpecializedView);
            const isCeView = loadableSV.state == "hasData" && loadableSV.data.specializedView == "codeedit";
            if (mimeType == "directory") {
                const showHiddenFiles = get(this.showHiddenFiles);
                return [
                    {
                        elemtype: "iconbutton",
                        icon: showHiddenFiles ? "eye" : "eye-slash",
                        // The same words as Preferences (preview:showhiddenfiles); the state is the pressed one.
                        title: translate(get(I18nModel.getInstance().localeAtom), "wave.files.showHidden"), // MOLTENTERM-PATCH (#742, #1328)
                        pressed: showHiddenFiles,
                        click: () => {
                            globalStore.set(this.showHiddenFiles, (prev) => !prev);
                        },
                    },
                    {
                        elemtype: "iconbutton",
                        icon: "arrows-rotate",
                        title: translate(get(I18nModel.getInstance().localeAtom), "wave.files.refresh"), // MOLTENTERM-PATCH (#742)
                        click: () => this.refreshCallback?.(),
                    },
                ] as IconButtonDecl[];
            } else if (!isCeView && isMarkdownLike(mimeType)) {
                return [
                    {
                        elemtype: "iconbutton",
                        icon: "book",
                        title: translate(get(I18nModel.getInstance().localeAtom), "wave.editor.tableOfContents"), // MOLTENTERM-PATCH (#750)
                        click: () => this.markdownShowTocToggle(),
                    },
                    {
                        elemtype: "iconbutton",
                        icon: "arrows-rotate",
                        title: translate(get(I18nModel.getInstance().localeAtom), "wave.editor.refresh"), // MOLTENTERM-PATCH (#750)
                        click: () => this.refreshCallback?.(),
                    },
                ] as IconButtonDecl[];
            } else if (!isCeView && mimeType) {
                // For all other file types (text, code, etc.), add refresh button
                return [
                    {
                        elemtype: "iconbutton",
                        icon: "arrows-rotate",
                        title: translate(get(I18nModel.getInstance().localeAtom), "wave.editor.refresh"), // MOLTENTERM-PATCH (#750)
                        click: () => this.refreshCallback?.(),
                    },
                ] as IconButtonDecl[];
            }
            return null;
        });
        // MOLTENTERM-PATCH (#2115): Copy file joins the view's buttons wherever the panel shows a file on this computer
        this.endIconButtons = atom((get) => {
            const buttons = get(viewEndIconButtons);
            if (get(this.connStatus)?.status != "connected") {
                return buttons;
            }
            const finfo = jotaiLoadableValue(get(this.loadableFileInfo), null);
            const copyFile = this.fileCopy.headerButton(get, get(this.connectionImmediate), finfo, () =>
                fireAndForget(() => this.copyShownFile())
            );
            return copyFile == null ? buttons : [...(buttons ?? []), copyFile];
        });
        // MOLTENTERM-PATCH (#1624): a confined panel shows what its gate let through (null until the gate answers)
        this.metaFilePath = atom<string>((get) => {
            if (get(this.confine.scopeAtom) != null) {
                return get(this.confine.shownPathAtom);
            }
            return get(this.confine.rawPathAtom);
        });
        this.statFilePath = atom<Promise<string>>(async (get) => {
            const fileInfo = await get(this.statFile);
            return fileInfo?.path;
        });
        this.connection = atom<Promise<string>>(async (get) => {
            // MOLTENTERM-PATCH (#2899): read the name, not the whole block: any write of the block's meta (the time the
            // panel took the focus, a filter) made this promise and the stat of the folder again, which suspended the panel
            // and swapped the listing on screen for "Loading…" while a click was in flight.
            const connName = get(this.connectionImmediate);
            // The connection coming back after a failed first ensure is the one other reason to make it again: nothing
            // else would clear the error, and the stat that failed with it would stay failed.
            get(this.connectionRetry);
            try {
                await this.env.rpc.ConnEnsureCommand(TabRpcClient, { connname: connName }, { timeout: 60000 });
                globalStore.set(this.connectionError, "");
            } catch (e) {
                globalStore.set(this.connectionError, e as string);
            }
            return connName;
        });
        this.connectionImmediate = atom<string>((get) => {
            return get(this.blockAtom)?.meta?.connection;
        });
        this.statFile = atom<Promise<FileInfo>>(async (get) => {
            const fileName = get(this.metaFilePath);
            if (fileName == null) {
                return UndecidedPath; // MOLTENTERM-PATCH (#1624)
            }
            const path = await this.formatRemoteUri(fileName, get);
            if (fileName == null) {
                return null;
            }
            try {
                const statFile = await this.env.rpc.FileInfoCommand(TabRpcClient, {
                    info: {
                        path,
                    },
                });
                return statFile;
            } catch (e) {
                const errorStatus: ErrorMsg = {
                    status: "File Read Failed",
                    text: `${e}`,
                };
                globalStore.set(this.errorMsgAtom, errorStatus);
            }
        });
        this.fileMimeType = atom<Promise<string>>(async (get) => {
            const fileInfo = await get(this.statFile);
            return fileInfo?.mimetype;
        });
        this.fileMimeTypeLoadable = loadable(this.fileMimeType);
        this.newFileContent = atom(null) as PrimitiveAtom<string | null>;
        this.goParentDirectory = this.goParentDirectory.bind(this);

        const fullFileAtom = atom<Promise<FileData>>(async (get) => {
            get(this.refreshVersion); // Subscribe to refreshVersion to trigger re-fetch
            const fileName = get(this.metaFilePath);
            if (fileName == null) {
                return UndecidedPath; // MOLTENTERM-PATCH (#1624)
            }
            const path = await this.formatRemoteUri(fileName, get);
            if (fileName == null) {
                return null;
            }
            try {
                const file = await this.env.rpc.FileReadCommand(TabRpcClient, {
                    info: {
                        path,
                    },
                });
                this.fileFocus.noteRead(path, file); // MOLTENTERM-PATCH (#2899)
                return file;
            } catch (e) {
                const errorStatus: ErrorMsg = {
                    status: "File Read Failed",
                    text: `${e}`,
                };
                globalStore.set(this.errorMsgAtom, errorStatus);
            }
        });

        this.fileContentSaved = atom(null) as PrimitiveAtom<string | null>;
        const fileContentAtom = atom(
            async (get) => {
                const newContent = get(this.newFileContent);
                if (newContent != null) {
                    return newContent;
                }
                const savedContent = get(this.fileContentSaved);
                if (savedContent != null) {
                    return savedContent;
                }
                const fullFile = await get(fullFileAtom);
                return base64ToString(fullFile?.data64);
            },
            (_, set, update: string) => {
                set(this.fileContentSaved, update);
            }
        );

        this.fullFile = fullFileAtom;
        this.fileContent = fileContentAtom;

        this.specializedView = atom<Promise<{ specializedView?: string; errorStr?: string }>>(async (get) => {
            return this.getSpecializedView(get);
        });
        this.loadableSpecializedView = loadable(this.specializedView);
        this.canPreview = atom(false);
        this.loadableFileInfo = loadable(this.statFile);
        this.connStatus = atom((get) => {
            const blockData = get(this.blockAtom);
            const connName = blockData?.meta?.connection;
            const connAtom = this.env.getConnStatusAtom(connName);
            return get(connAtom);
        });

        // MOLTENTERM-PATCH (#2899): a connection that was lost and comes back is not ensured again, only one whose ensure failed,
        // and only at the switch to connected: a connection that stays connected writes its status again and again, and an
        // ensure that keeps failing would be asked again each time
        let wasConnected = globalStore.get(this.connStatus)?.status == "connected";
        this.stopConnectionWatch = globalStore.sub(this.connStatus, () => {
            const connected = globalStore.get(this.connStatus)?.status == "connected";
            const switched = connected && !wasConnected;
            wasConnected = connected;
            if (!switched || globalStore.get(this.connectionError) == "") {
                return;
            }
            globalStore.set(this.connectionRetry, (n) => n + 1);
        });

        this.noPadding = atom(true);
        this.confine.start(); // MOLTENTERM-PATCH (#1624)
        this.fileFilter.start(); // MOLTENTERM-PATCH (#1625)
        this.fileFocus.start(); // MOLTENTERM-PATCH (#2899)
    }

    // MOLTENTERM-PATCH (#1624)
    dispose() {
        this.fileFocus.dispose(); // MOLTENTERM-PATCH (#2899)
        this.stopConnectionWatch?.(); // MOLTENTERM-PATCH (#2899)
        forgetSplitZoneOver(this.blockId); // MOLTENTERM-PATCH (#2899)
        this.confine.dispose();
        this.fileFilter.dispose(); // MOLTENTERM-PATCH (#1625)
        this.fileCopy.dispose(); // MOLTENTERM-PATCH (#2115)
        this.give.dispose(); // MOLTENTERM-PATCH (#2899)
    }

    // MOLTENTERM-PATCH (#2115): the file the panel shows now, read when the button or the menu is used
    async copyShownFile() {
        const finfo = jotaiLoadableValue(globalStore.get(this.loadableFileInfo), null);
        await this.fileCopy.copy(globalStore.get(this.connectionImmediate), finfo);
    }

    // MOLTENTERM-PATCH (#1624): the header's Back to the project opens the root, which ends the approval
    async goBackToProject() {
        const scope = globalStore.get(this.confine.scopeAtom);
        if (scope == null) {
            return;
        }
        await this.goHistory(scope.root);
    }

    markdownShowTocToggle() {
        globalStore.set(this.markdownShowToc, !globalStore.get(this.markdownShowToc));
    }

    get viewComponent(): ViewComponent {
        return LazyPreviewView; // MOLTENTERM-PATCH (#2846)
    }

    async getSpecializedView(getFn: Getter): Promise<{ specializedView?: string; errorStr?: string }> {
        const mimeType = await getFn(this.fileMimeType);
        const fileInfo = await getFn(this.statFile);
        const fileName = fileInfo?.name;
        const connErr = getFn(this.connectionError);
        const editMode = getFn(this.editMode);
        const genErr = getFn(this.errorMsgAtom);

        if (!fileInfo) {
            return { errorStr: `Load Error: ${genErr?.text}` };
        }
        if (connErr != "") {
            return { errorStr: `Connection Error: ${connErr}` };
        }
        if (fileInfo?.notfound) {
            return { specializedView: "codeedit" };
        }
        if (mimeType == null) {
            return { errorStr: `Unable to determine mimetype for: ${fileInfo.path}` };
        }
        if (isStreamingType(mimeType)) {
            return { specializedView: "streaming" };
        }
        if (!fileInfo) {
            const fileNameStr = fileName ? " " + JSON.stringify(fileName) : "";
            return { errorStr: "File Not Found" + fileNameStr };
        }
        if (fileInfo.size > MaxFileSize) {
            return { errorStr: "File Too Large to Preview (10 MB Max)" };
        }
        if (mimeType == "text/csv" && fileInfo.size > MaxCSVSize) {
            return { errorStr: "CSV File Too Large to Preview (1 MB Max)" };
        }
        if (mimeType == "directory") {
            return { specializedView: "directory" };
        }
        if (mimeType == "text/csv") {
            if (editMode) {
                return { specializedView: "codeedit" };
            }
            return { specializedView: "csv" };
        }
        if (isMarkdownLike(mimeType)) {
            if (editMode) {
                return { specializedView: "codeedit" };
            }
            return { specializedView: "markdown" };
        }
        if (isTextFile(mimeType) || fileInfo.size == 0) {
            return { specializedView: "codeedit" };
        }
        return { specializedView: "nopreview" }; // MOLTENTERM-PATCH (#2114): a calm state with the open actions
    }

    updateOpenFileModalAndError(isOpen, errorMsg = null) {
        globalStore.set(this.openFileModal, isOpen);
        globalStore.set(this.openFileError, errorMsg);
        if (isOpen) {
            globalStore.set(this.openFileModalDelay, true);
        } else {
            const delayVal = globalStore.get(this.openFileModalDelay);
            if (delayVal) {
                setTimeout(() => {
                    globalStore.set(this.openFileModalDelay, false);
                }, 200);
            }
        }
    }

    toggleOpenFileModal() {
        const modalOpen = globalStore.get(this.openFileModal);
        const delayVal = globalStore.get(this.openFileModalDelay);
        if (!modalOpen && delayVal) {
            return;
        }
        this.updateOpenFileModalAndError(!modalOpen);
    }

    async goHistory(newPath: string) {
        let fileName = globalStore.get(this.metaFilePath);
        if (fileName == null) {
            fileName = "";
        }
        const blockMeta = globalStore.get(this.blockAtom)?.meta;
        const updateMeta = goHistory("file", fileName, newPath, blockMeta);
        if (updateMeta == null) {
            return;
        }
        // MOLTENTERM-PATCH (#1624): asks first when newPath is outside the project; the panel stays as it is meanwhile
        if (!(await this.confine.navigate(updateMeta))) {
            return;
        }
        this.clearFileBuffers();
    }

    // MOLTENTERM-PATCH (#1624): also once an approved navigation outside the project is written
    clearFileBuffers() {
        // Clear the saved file buffers
        globalStore.set(this.fileContentSaved, null);
        globalStore.set(this.newFileContent, null);
    }

    async goParentDirectory({ fileInfo = null }: { fileInfo?: FileInfo | null }) {
        // optional parameter needed for recursive case
        const defaultFileInfo = await globalStore.get(this.statFile);
        if (fileInfo === null) {
            fileInfo = defaultFileInfo;
        }
        if (fileInfo == null) {
            this.updateOpenFileModalAndError(false);
            return true;
        }
        try {
            this.updateOpenFileModalAndError(false);
            await this.goHistory(fileInfo.dir);
            refocusNode(this.blockId);
        } catch (e) {
            globalStore.set(this.openFileError, e.message);
            console.error("Error opening file", fileInfo.dir, e);
        }
    }

    async goHistoryBack() {
        const blockMeta = globalStore.get(this.blockAtom)?.meta;
        const curPath = globalStore.get(this.metaFilePath);
        const updateMeta = goHistoryBack("file", curPath, blockMeta, true);
        if (updateMeta == null) {
            return;
        }
        updateMeta.edit = false;
        await this.confine.navigate(updateMeta); // MOLTENTERM-PATCH (#1624)
    }

    async goHistoryForward() {
        const blockMeta = globalStore.get(this.blockAtom)?.meta;
        const curPath = globalStore.get(this.metaFilePath);
        const updateMeta = goHistoryForward("file", curPath, blockMeta);
        if (updateMeta == null) {
            return;
        }
        updateMeta.edit = false;
        await this.confine.navigate(updateMeta); // MOLTENTERM-PATCH (#1624)
    }

    async setEditMode(edit: boolean) {
        const blockMeta = globalStore.get(this.blockAtom)?.meta;
        const blockOref = WOS.makeORef("block", this.blockId);
        await this.env.services.object.UpdateObjectMeta(blockOref, { ...blockMeta, edit });
    }

    async handleFileSave() {
        const filePath = await globalStore.get(this.statFilePath);
        if (filePath == null) {
            return;
        }
        const newFileContent = globalStore.get(this.newFileContent);
        if (newFileContent == null) {
            console.log("not saving file, newFileContent is null");
            return;
        }
        try {
            await this.env.rpc.FileWriteCommand(TabRpcClient, {
                info: {
                    path: await this.formatRemoteUri(filePath, globalStore.get),
                },
                data64: stringToBase64(newFileContent),
            });
            globalStore.set(this.fileContent, newFileContent);
            globalStore.set(this.newFileContent, null);
            console.log("saved file", filePath);
            await this.fileFocus.noteSaved(newFileContent); // MOLTENTERM-PATCH (#2899)
        } catch (e) {
            const errorStatus: ErrorMsg = {
                status: "Save Failed",
                text: `${e}`,
            };
            globalStore.set(this.errorMsgAtom, errorStatus);
        }
    }

    async handleFileRevert() {
        const fileContent = await globalStore.get(this.fileContent);
        this.monacoRef.current?.setValue(fileContent);
        globalStore.set(this.newFileContent, null);
    }

    async handleOpenFile(filePath: string) {
        const fileInfo = await globalStore.get(this.statFile);
        this.updateOpenFileModalAndError(false);
        if (fileInfo == null) {
            return true;
        }
        try {
            this.goHistory(filePath);
            refocusNode(this.blockId);
        } catch (e) {
            globalStore.set(this.openFileError, e.message);
            console.error("Error opening file", filePath, e);
        }
    }

    isSpecializedView(sv: string): boolean {
        const loadableSV = globalStore.get(this.loadableSpecializedView);
        return loadableSV.state == "hasData" && loadableSV.data.specializedView == sv;
    }

    getSettingsMenuItems(): ContextMenuItem[] {
        const defaultFontSize = globalStore.get(this.env.getSettingsKeyAtom("editor:fontsize")) ?? 12;
        const blockData = globalStore.get(this.blockAtom);
        const overrideFontSize = blockData?.meta?.["editor:fontsize"];
        const menuItems: ContextMenuItem[] = [];
        // MOLTENTERM-PATCH (#2115): above Copy path and Copy name
        menuItems.push(
            ...this.fileCopy.menuItems(
                globalStore.get(this.connectionImmediate),
                jotaiLoadableValue(globalStore.get(this.loadableFileInfo), null)
            )
        );
        menuItems.push({
            label: t("wave.files.copyPath"), // MOLTENTERM-PATCH (#742)
            click: () =>
                fireAndForget(async () => {
                    const filePath = await globalStore.get(this.statFilePath);
                    if (filePath == null) {
                        return;
                    }
                    const conn = await globalStore.get(this.connection);
                    if (conn) {
                        // remote path
                        await navigator.clipboard.writeText(formatRemoteUri(filePath, conn));
                    } else {
                        // local path
                        await navigator.clipboard.writeText(filePath);
                    }
                }),
        });
        menuItems.push({
            label: t("wave.files.copyName"), // MOLTENTERM-PATCH (#742)
            click: () =>
                fireAndForget(async () => {
                    const fileInfo = await globalStore.get(this.statFile);
                    if (fileInfo == null || fileInfo.name == null) {
                        return;
                    }
                    await navigator.clipboard.writeText(fileInfo.name);
                }),
        });
        menuItems.push({ type: "separator" });
        const finfo = jotaiLoadableValue(globalStore.get(this.loadableFileInfo), null);
        addOpenMenuItems(menuItems, globalStore.get(this.connectionImmediate), finfo);
        const loadableSV = globalStore.get(this.loadableSpecializedView);
        const wordWrapAtom = getOverrideConfigAtom(this.blockId, "editor:wordwrap");
        const wordWrap = globalStore.get(wordWrapAtom) ?? false;
        const locale = globalStore.get(I18nModel.getInstance().localeAtom); // MOLTENTERM-PATCH (#750)
        menuItems.push({ type: "separator" });
        if (loadableSV.state == "hasData" && loadableSV.data.specializedView == "codeedit") {
            const fontSizeSubMenu: ContextMenuItem[] = [6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18].map(
                (fontSize: number) => {
                    return {
                        label: fontSize.toString() + "px",
                        type: "checkbox",
                        checked: overrideFontSize == fontSize,
                        click: () => {
                            this.env.rpc.SetMetaCommand(TabRpcClient, {
                                oref: WOS.makeORef("block", this.blockId),
                                meta: { "editor:fontsize": fontSize },
                            });
                        },
                    };
                }
            );
            fontSizeSubMenu.unshift({
                label: translate(locale, "wave.editor.fontSizeDefault", { size: defaultFontSize }), // MOLTENTERM-PATCH (#750)
                type: "checkbox",
                checked: overrideFontSize == null,
                click: () => {
                    this.env.rpc.SetMetaCommand(TabRpcClient, {
                        oref: WOS.makeORef("block", this.blockId),
                        meta: { "editor:fontsize": null },
                    });
                },
            });
            menuItems.push({
                label: translate(locale, "wave.editor.fontSize"), // MOLTENTERM-PATCH (#750)
                submenu: fontSizeSubMenu,
            });
            if (globalStore.get(this.newFileContent) != null) {
                menuItems.push({ type: "separator" });
                menuItems.push({
                    label: translate(locale, "wave.editor.saveFile"), // MOLTENTERM-PATCH (#750)
                    click: () => fireAndForget(this.handleFileSave.bind(this)),
                });
                menuItems.push({
                    label: translate(locale, "wave.editor.revertFile"), // MOLTENTERM-PATCH (#750)
                    click: () => fireAndForget(this.handleFileRevert.bind(this)),
                });
            }
            menuItems.push({ type: "separator" });
            menuItems.push({
                label: translate(locale, "wave.editor.wordWrap"), // MOLTENTERM-PATCH (#750)
                type: "checkbox",
                checked: wordWrap,
                click: () =>
                    fireAndForget(async () => {
                        const blockOref = WOS.makeORef("block", this.blockId);
                        await this.env.services.object.UpdateObjectMeta(blockOref, {
                            "editor:wordwrap": !wordWrap,
                        });
                    }),
            });
        }
        if (loadableSV.state == "hasData" && loadableSV.data.specializedView == "directory") {
            menuItems.push({ type: "separator" });
            menuItems.push({ label: t("wave.files.defaultSettings"), enabled: false }); // MOLTENTERM-PATCH (#742)
            menuItems.push(...makeDirectoryDefaultMenuItems(this));
        }
        return menuItems;
    }

    giveFocus(): boolean {
        const openModalOpen = globalStore.get(this.openFileModal);
        if (openModalOpen) {
            this.openFileModalGiveFocusRef.current?.();
            return true;
        }
        if (this.monacoRef.current) {
            this.monacoRef.current.focus();
            return true;
        }
        return false;
    }

    keyDownHandler(e: WaveKeyboardEvent): boolean {
        // MOLTENTERM-PATCH (#1624): while the panel asks, Escape is Stay and nothing else moves it
        if (globalStore.get(this.confine.pendingAtom) != null) {
            if (checkKeyPressed(e, "Escape")) {
                fireAndForget(() => this.confine.stay());
                return true;
            }
            return false;
        }
        if (checkKeyPressed(e, "Cmd:ArrowLeft")) {
            fireAndForget(this.goHistoryBack.bind(this));
            return true;
        }
        if (checkKeyPressed(e, "Cmd:ArrowRight")) {
            fireAndForget(this.goHistoryForward.bind(this));
            return true;
        }
        if (checkKeyPressed(e, "Cmd:ArrowUp")) {
            // handle up directory
            fireAndForget(() => this.goParentDirectory({}));
            return true;
        }
        if (checkKeyPressed(e, "Cmd:o")) {
            this.toggleOpenFileModal();
            return true;
        }
        const canPreview = globalStore.get(this.canPreview);
        if (canPreview) {
            if (checkKeyPressed(e, "Cmd:e")) {
                const editMode = globalStore.get(this.editMode);
                fireAndForget(() => this.setEditMode(!editMode));
                return true;
            }
        }
        if (this.directoryKeyDownHandler) {
            const handled = this.directoryKeyDownHandler(e);
            if (handled) {
                return true;
            }
        }
        if (this.codeEditKeyDownHandler) {
            const handled = this.codeEditKeyDownHandler(e);
            if (handled) {
                return true;
            }
        }
        return false;
    }

    async formatRemoteUri(path: string, get: Getter): Promise<string> {
        return formatRemoteUri(path, await get(this.connection));
    }
}
