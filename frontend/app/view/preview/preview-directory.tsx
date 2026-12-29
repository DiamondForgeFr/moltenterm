// Copyright 2026, Command Line Inc.
// SPDX-License-Identifier: Apache-2.0

import { ContextMenuModel } from "@/app/store/contextmenu";
import { globalStore } from "@/app/store/jotaiStore";
import { TabRpcClient } from "@/app/store/wshrpcutil";
import { useWaveEnv } from "@/app/waveenv/waveenv";
import { checkKeyPressed, isCharacterKeyEvent } from "@/util/keyutil";
import { isMacOS, PLATFORM, PlatformMacOS } from "@/util/platformutil";
import { addOpenMenuItems } from "@/util/previewutil";
import { fireAndForget, isLocalConnName } from "@/util/util"; // MOLTENTERM-PATCH (#2899)
import { formatRemoteUri } from "@/util/waveutil";
import { offset, useDismiss, useFloating, useInteractions } from "@floating-ui/react";
import {
    Header,
    Row,
    RowData,
    Table,
    createColumnHelper,
    flexRender,
    getCoreRowModel,
    useReactTable,
} from "@tanstack/react-table";
import clsx from "clsx";
import { PrimitiveAtom, atom, useAtom, useAtomValue, useSetAtom } from "jotai";
import { OverlayScrollbarsComponent, OverlayScrollbarsComponentRef } from "overlayscrollbars-react";
import React, { Fragment, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { useDrag, useDrop, type DropTargetMonitor } from "react-dnd";
import { quote as shellQuote } from "shell-quote";
import { debounce } from "throttle-debounce";
import {
    FileFilter,
    FileSearchResult,
    matchFileName,
    searchFiles,
} from "../../../moltenterm-shell/file-filter/file-filter"; // MOLTENTERM-PATCH (#1625)
import { FileFilterBar } from "../../../moltenterm-shell/file-filter/file-filter-bar"; // MOLTENTERM-PATCH (#1625)
import {
    FileRemoveLine,
    FileRemoveOverlay,
    LineDelayMs,
    useAfter,
} from "../../../moltenterm-shell/file-select/file-remove-views"; // MOLTENTERM-PATCH (#2899)
import { useDragCopyKey } from "../../../moltenterm-shell/file-select/drag-copy-key"; // MOLTENTERM-PATCH (#2899)
import { dragHint, type DropSpot } from "../../../moltenterm-shell/file-select/file-transfer"; // MOLTENTERM-PATCH (#2899)
import { listRowOf } from "../../../moltenterm-shell/split/drop-model"; // MOLTENTERM-PATCH (#2899)
import { splitZoneOverAtom } from "../../../moltenterm-shell/split/drop-state"; // MOLTENTERM-PATCH (#2899)
import {
    FileTransferHint,
    FileTransferLine,
    FileTransferOverlay,
    NoTransferRows,
    TransferRowsContext,
} from "../../../moltenterm-shell/file-select/file-transfer-views"; // MOLTENTERM-PATCH (#2899)
import { actionsFor, SelectionActions } from "../../../moltenterm-shell/file-select/selection-actions"; // MOLTENTERM-PATCH (#2899)
import { SelectionBar } from "../../../moltenterm-shell/file-select/selection-bar"; // MOLTENTERM-PATCH (#2899)
import { cutPathsOf, useTransferRecord } from "../../../moltenterm-shell/file-select/transfer-clipboard"; // MOLTENTERM-PATCH (#2899)
import { coversListing, listingFacts, useRemovalState } from "../../../moltenterm-shell/file-select/use-file-remove"; // MOLTENTERM-PATCH (#2899)
import {
    coversListing as coversTransfer,
    useTransferState,
    type TransferDrag,
} from "../../../moltenterm-shell/file-select/use-file-transfer"; // MOLTENTERM-PATCH (#2899)
import {
    FileSelection,
    selectionAnnouncement,
    useFileSelection,
    useSelectionRows,
} from "../../../moltenterm-shell/file-select/use-file-selection"; // MOLTENTERM-PATCH (#2899)
import { t, useLocale, useT, useTCount } from "../../../moltenterm-shell/i18n/i18n"; // MOLTENTERM-PATCH (#742, #2899)
import { resolveDirSort, sortColumnFromTableId, sortDirectoryEntries, tableColumnId } from "./directory-sort"; // MOLTENTERM-PATCH (#1626)
import "./directorypreview.scss";
import { EntryManagerOverlay, EntryManagerOverlayProps, EntryManagerType } from "./entry-manager";
import {
    getBestUnit,
    getLastModifiedTime,
    getSortIcon,
    handleRename,
    isIconValid,
    makeDirectoryDefaultMenuItems,
    makeDirectorySortMenuItem, // MOLTENTERM-PATCH (#1626)
    setPanelSortColumn, // MOLTENTERM-PATCH (#1626)
    typeLabel, // MOLTENTERM-PATCH (#742)
} from "./preview-directory-utils";
import { type PreviewModel } from "./preview-model";
import type { PreviewEnv } from "./previewenv";

interface DirectoryTableHeaderCellProps {
    header: Header<FileInfo, unknown>;
}

function DirectoryTableHeaderCell({ header }: DirectoryTableHeaderCellProps) {
    return (
        <div
            className={clsx("dir-table-head-cell", "col-" + header.column.id)} // MOLTENTERM-PATCH (#742)
            key={header.id}
            style={{ width: `calc(var(--header-${header.id}-size) * 1px)` }}
        >
            {/* MOLTENTERM-PATCH (#1626): the panel's sort lives in its block meta, so a click goes through the model */}
            <div
                className={clsx("dir-table-head-cell-content", header.column.getCanSort() && "cursor-pointer")}
                onClick={() => header.getContext().table.options.meta.sortBy(header.column.id)}
            >
                {header.isPlaceholder ? null : flexRender(header.column.columnDef.header, header.getContext())}
                {getSortIcon(header.column.getIsSorted())}
            </div>
            <div className="dir-table-head-resize-box">
                <div
                    className="dir-table-head-resize"
                    onMouseDown={header.getResizeHandler()}
                    onTouchStart={header.getResizeHandler()}
                />
            </div>
        </div>
    );
}

declare module "@tanstack/react-table" {
    interface TableMeta<TData extends RowData> {
        updateName: (path: string, isDir: boolean) => void;
        newFile: () => void;
        newDirectory: () => void;
        sortBy: (columnId: string) => void; // MOLTENTERM-PATCH (#1626)
    }
}

interface DirectoryTableProps {
    model: PreviewModel;
    data: FileInfo[];
    search: string;
    filter: FileFilter; // MOLTENTERM-PATCH (#1625)
    truncated: boolean; // MOLTENTERM-PATCH (#1625)
    focusIndex: number;
    selection: FileSelection; // MOLTENTERM-PATCH (#2899): holds the cursor's setter, the clicks and the keys
    inert?: boolean; // MOLTENTERM-PATCH (#2899): a question or a report stands over the listing
    setSearch: (_: string) => void;
    setSelectedPath: (_: string) => void;
    setRefreshVersion: React.Dispatch<React.SetStateAction<number>>;
    entryManagerOverlayPropsAtom: PrimitiveAtom<EntryManagerOverlayProps>;
    newFile: () => void;
    newDirectory: () => void;
}

const columnHelper = createColumnHelper<FileInfo>();

function DirectoryTable({
    model,
    data,
    search,
    filter, // MOLTENTERM-PATCH (#1625)
    truncated, // MOLTENTERM-PATCH (#1625)
    focusIndex,
    selection, // MOLTENTERM-PATCH (#2899)
    inert, // MOLTENTERM-PATCH (#2899)
    setSearch,
    setSelectedPath,
    setRefreshVersion,
    entryManagerOverlayPropsAtom,
    newFile,
    newDirectory,
}: DirectoryTableProps) {
    const env = useWaveEnv<PreviewEnv>();
    const fullConfig = useAtomValue(env.atoms.fullConfigAtom);
    const defaultSort = useAtomValue(env.getSettingsKeyAtom("preview:defaultsort")) ?? "name";
    const blockMeta = useAtomValue(model.blockAtom)?.meta; // MOLTENTERM-PATCH (#1626)
    const setErrorMsg = useSetAtom(model.errorMsgAtom);
    const tr = useT(); // MOLTENTERM-PATCH (#742)
    const locale = useLocale(); // MOLTENTERM-PATCH (#742)
    const getIconFromMimeType = useCallback(
        (mimeType: string): string => {
            while (mimeType.length > 0) {
                const icon = fullConfig.mimetypes?.[mimeType]?.icon ?? null;
                if (isIconValid(icon)) {
                    return `fa fa-solid fa-${icon} fa-fw`;
                }
                mimeType = mimeType.slice(0, -1);
            }
            return "fa fa-solid fa-file fa-fw";
        },
        [fullConfig.mimetypes]
    );
    const getIconColor = useCallback(
        (mimeType: string): string => fullConfig.mimetypes?.[mimeType]?.color ?? "inherit",
        [fullConfig.mimetypes]
    );
    const columns = useMemo(
        () => [
            columnHelper.accessor("mimetype", {
                cell: (info) => (
                    <i
                        className={getIconFromMimeType(info.getValue() ?? "")}
                        style={{ color: getIconColor(info.getValue() ?? "") }}
                    ></i>
                ),
                header: () => <span></span>,
                id: "logo",
                size: 25,
                enableSorting: false,
            }),
            columnHelper.accessor("name", {
                cell: (info) => <span className="dir-table-name ellipsis">{info.getValue()}</span>,
                header: () => <span className="dir-table-head-name">{tr("wave.files.colName")}</span>, // MOLTENTERM-PATCH (#742)
                sortingFn: "alphanumeric",
                size: 200,
                minSize: 90,
            }),
            columnHelper.accessor("modestr", {
                cell: (info) => <span className="dir-table-modestr">{info.getValue()}</span>,
                header: () => <span>{tr("wave.files.colPerm")}</span>, // MOLTENTERM-PATCH (#742)
                size: 91,
                minSize: 90,
                sortingFn: "alphanumeric",
            }),
            columnHelper.accessor("modtime", {
                cell: (info) => (
                    <span className="dir-table-lastmod">{getLastModifiedTime(info.getValue(), locale)}</span> // MOLTENTERM-PATCH (#742)
                ),
                header: () => <span>{tr("wave.files.colModified")}</span>, // MOLTENTERM-PATCH (#742)
                size: 106, // MOLTENTERM-PATCH (#742): room for "16 oct. 10:58"
                minSize: 65,
                sortingFn: "datetime",
            }),
            columnHelper.accessor("size", {
                cell: (info) => <span className="dir-table-size">{getBestUnit(info.getValue())}</span>,
                header: () => <span className="dir-table-head-size">{tr("wave.files.colSize")}</span>, // MOLTENTERM-PATCH (#742)
                size: 55,
                minSize: 50,
                sortingFn: "auto",
            }),
            columnHelper.accessor("mimetype", {
                cell: (info) => <span className="dir-table-type ellipsis">{typeLabel(info.getValue(), tr)}</span>, // MOLTENTERM-PATCH (#742)
                header: () => <span className="dir-table-head-type">{tr("wave.files.colType")}</span>, // MOLTENTERM-PATCH (#742)
                size: 97,
                minSize: 97,
                sortingFn: "alphanumeric",
            }),
            columnHelper.accessor("path", {}),
        ],
        [fullConfig, tr, locale] // MOLTENTERM-PATCH (#742)
    );

    const setEntryManagerProps = useSetAtom(entryManagerOverlayPropsAtom);

    const updateName = useCallback(
        (path: string, isDir: boolean) => {
            const fileName = path.split("/").at(-1);
            setEntryManagerProps({
                entryManagerType: EntryManagerType.EditName,
                startingValue: fileName,
                onSave: (newName: string) => {
                    let newPath: string;
                    if (newName !== fileName) {
                        const lastInstance = path.lastIndexOf(fileName);
                        newPath = path.substring(0, lastInstance) + newName;
                        console.log(`replacing ${fileName} with ${newName}: ${path}`);
                        handleRename(model, path, newPath, isDir, setErrorMsg);
                    }
                    setEntryManagerProps(undefined);
                },
            });
        },
        [model, setErrorMsg]
    );

    // MOLTENTERM-PATCH (#1626): folders first in every sort, sorted here rather than by the table (whose
    // descending order would put the folders last); the table only shows the panel's column and direction.
    const sort = resolveDirSort(blockMeta, defaultSort);
    const sortedData = useMemo(() => sortDirectoryEntries(data, sort), [data, sort.column, sort.desc]);
    const sorting = useMemo(() => [{ id: tableColumnId(sort.column), desc: sort.desc }], [sort.column, sort.desc]);
    // MOLTENTERM-PATCH (#2899): the selection is keyed by path and reads the rows in the order shown
    useSelectionRows(
        selection,
        useMemo(
            () =>
                sortedData.map((entry) => ({
                    path: entry.path,
                    up: entry.name === "..",
                    name: entry.name,
                    isDir: entry.isdir === true,
                })),
            [sortedData]
        )
    );
    const sortBy = useCallback(
        (columnId: string) => {
            const column = sortColumnFromTableId(columnId);
            if (column == null) {
                return;
            }
            setPanelSortColumn(model, column);
        },
        [model]
    );

    const table = useReactTable({
        data: sortedData,
        columns,
        columnResizeMode: "onChange",
        getCoreRowModel: getCoreRowModel(),
        manualSorting: true,
        state: { sorting },
        initialState: {
            columnVisibility: {
                path: false,
            },
        },
        enableMultiSort: false,
        enableSortingRemoval: false,
        meta: {
            updateName,
            newFile,
            newDirectory,
            sortBy,
        },
    });
    const sortingState = table.getState().sorting;
    useEffect(() => {
        const allRows = table.getRowModel()?.flatRows || [];
        setSelectedPath((allRows[focusIndex]?.getValue("path") as string) ?? null);
    }, [focusIndex, data, setSelectedPath, sortingState]);

    const columnSizeVars = useMemo(() => {
        const headers = table.getFlatHeaders();
        const colSizes: { [key: string]: number } = {};
        for (let i = 0; i < headers.length; i++) {
            const header = headers[i]!;
            colSizes[`--header-${header.id}-size`] = header.getSize();
            colSizes[`--col-${header.column.id}-size`] = header.column.getSize();
        }
        return colSizes;
    }, [table.getState().columnSizingInfo]);

    const osRef = useRef<OverlayScrollbarsComponentRef>(null);
    const bodyRef = useRef<HTMLDivElement>(null);
    const [scrollHeight, setScrollHeight] = useState(0);

    const onScroll = useCallback(
        debounce(2, () => {
            setScrollHeight(osRef.current.osInstance().elements().viewport.scrollTop);
        }),
        []
    );

    const TableComponent = table.getState().columnSizingInfo.isResizingColumn ? MemoizedTableBody : TableBody;

    return (
        <OverlayScrollbarsComponent
            options={{ scrollbars: { autoHide: "leave" } }}
            events={{ scroll: onScroll }}
            className="dir-table"
            style={{ ...columnSizeVars }}
            ref={osRef}
            data-scroll-height={scrollHeight}
            inert={inert} // MOLTENTERM-PATCH (#2899)
        >
            <div className="dir-table-head">
                {table.getHeaderGroups().map((headerGroup) => (
                    <div className="dir-table-head-row" key={headerGroup.id}>
                        {headerGroup.headers.map((header) => (
                            <DirectoryTableHeaderCell key={header.id} header={header} />
                        ))}
                    </div>
                ))}
            </div>
            <TableComponent
                bodyRef={bodyRef}
                model={model}
                data={data}
                table={table}
                search={search}
                filter={filter} // MOLTENTERM-PATCH (#1625)
                truncated={truncated} // MOLTENTERM-PATCH (#1625)
                focusIndex={focusIndex}
                selection={selection} // MOLTENTERM-PATCH (#2899)
                setSearch={setSearch}
                setSelectedPath={setSelectedPath}
                setRefreshVersion={setRefreshVersion}
                osRef={osRef.current}
            />
        </OverlayScrollbarsComponent>
    );
}

interface TableBodyProps {
    bodyRef: React.RefObject<HTMLDivElement>;
    model: PreviewModel;
    data: Array<FileInfo>;
    table: Table<FileInfo>;
    search: string;
    filter: FileFilter; // MOLTENTERM-PATCH (#1625)
    truncated: boolean; // MOLTENTERM-PATCH (#1625)
    focusIndex: number;
    selection: FileSelection; // MOLTENTERM-PATCH (#2899)
    setSearch: (_: string) => void;
    setSelectedPath: (_: string) => void;
    setRefreshVersion: React.Dispatch<React.SetStateAction<number>>;
    osRef: OverlayScrollbarsComponentRef;
}

function TableBody({
    bodyRef,
    model,
    table,
    search,
    filter, // MOLTENTERM-PATCH (#1625)
    truncated, // MOLTENTERM-PATCH (#1625)
    focusIndex,
    selection, // MOLTENTERM-PATCH (#2899)
    setSearch,
    setRefreshVersion,
    osRef,
}: TableBodyProps) {
    const searchActive = useAtomValue(model.directorySearchActive);
    const tr = useT(); // MOLTENTERM-PATCH (#2899)
    const dummyLineRef = useRef<HTMLDivElement>(null);
    const warningBoxRef = useRef<HTMLDivElement>(null);
    const conn = useAtomValue(model.connection);

    useEffect(() => {
        if (focusIndex === null || !bodyRef.current || !osRef) {
            return;
        }

        const rowElement = bodyRef.current.querySelector(`[data-rowindex="${focusIndex}"]`) as HTMLDivElement;
        if (!rowElement) {
            return;
        }

        const viewport = osRef.osInstance().elements().viewport;
        const viewportHeight = viewport.offsetHeight;
        const rowRect = rowElement.getBoundingClientRect();
        const parentRect = viewport.getBoundingClientRect();
        const viewportScrollTop = viewport.scrollTop;
        const rowTopRelativeToViewport = rowRect.top - parentRect.top + viewport.scrollTop;
        const rowBottomRelativeToViewport = rowRect.bottom - parentRect.top + viewport.scrollTop;

        if (rowTopRelativeToViewport - 30 < viewportScrollTop) {
            // Row is above the visible area
            let topVal = rowTopRelativeToViewport - 30;
            if (topVal < 0) {
                topVal = 0;
            }
            viewport.scrollTo({ top: topVal });
        } else if (rowBottomRelativeToViewport + 5 > viewportScrollTop + viewportHeight) {
            // Row is below the visible area
            const topVal = rowBottomRelativeToViewport - viewportHeight + 5;
            viewport.scrollTo({ top: topVal });
        }
    }, [focusIndex]);

    const handleFileContextMenu = useCallback(
        async (e: any, finfo: FileInfo) => {
            e.preventDefault();
            e.stopPropagation();
            if (finfo == null) {
                return;
            }
            const fileName = finfo.path.split("/").pop();
            // MOLTENTERM-PATCH (#742): labels through i18n keys
            const menu: ContextMenuItem[] = [
                {
                    label: t("wave.files.newFile"),
                    click: () => {
                        table.options.meta.newFile();
                    },
                },
                {
                    label: t("wave.files.newFolder"),
                    click: () => {
                        table.options.meta.newDirectory();
                    },
                },
                {
                    label: t("wave.files.rename"),
                    click: () => {
                        table.options.meta.updateName(finfo.path, finfo.isdir);
                    },
                },
                {
                    type: "separator",
                },
                // MOLTENTERM-PATCH (#2899): cut and copy this entry as a file (never the parent entry), paste into the folder shown
                ...(finfo.name === ".."
                    ? []
                    : [
                          {
                              label: t("fileTransfer.menu.cutOne"),
                              click: () =>
                                  fireAndForget(() =>
                                      model.fileTransfer.cut([
                                          { path: finfo.path, name: finfo.name ?? fileName, isDir: finfo.isdir === true },
                                      ])
                                  ),
                          },
                          {
                              label: t("fileTransfer.menu.copyOne"),
                              click: () =>
                                  fireAndForget(() =>
                                      model.fileTransfer.copy(
                                          [{ path: finfo.path, name: finfo.name ?? fileName, isDir: finfo.isdir === true }],
                                          true
                                      )
                                  ),
                          },
                      ]),
                {
                    label: t("fileTransfer.menu.paste"),
                    click: () => fireAndForget(() => model.fileTransfer.paste()),
                },
                {
                    type: "separator",
                },
                ...model.fileCopy.menuItems(conn, finfo), // MOLTENTERM-PATCH (#2115): above Copy name and Copy path
                {
                    label: t("wave.files.copyName"),
                    click: () => fireAndForget(() => navigator.clipboard.writeText(fileName)),
                },
                {
                    label: t("wave.files.copyPath"),
                    click: () => fireAndForget(() => navigator.clipboard.writeText(finfo.path)),
                },
                {
                    label: t("wave.files.copyNameQuoted"),
                    click: () => fireAndForget(() => navigator.clipboard.writeText(shellQuote([fileName]))),
                },
                {
                    label: t("wave.files.copyPathQuoted"),
                    click: () => fireAndForget(() => navigator.clipboard.writeText(shellQuote([finfo.path]))),
                },
            ];
            addOpenMenuItems(menu, conn, finfo);
            menu.push(
                {
                    type: "separator",
                },
                makeDirectorySortMenuItem(model), // MOLTENTERM-PATCH (#1626): this panel's sort, outside the defaults
                {
                    label: t("wave.files.defaultSettings"), // MOLTENTERM-PATCH (#742)
                    submenu: makeDirectoryDefaultMenuItems(model, false), // MOLTENTERM-PATCH (#1626)
                },
                {
                    type: "separator",
                },
                // MOLTENTERM-PATCH (#2899): the trash of this computer, or a permanent deletion a connection always asks about;
                // never on the parent entry, whose path is the folder above this one
                ...(finfo.name === ".."
                    ? []
                    : [
                          {
                              label: t(
                                  isLocalConnName(selection.opts.conn) ? "fileRemove.trash" : "fileRemove.deletePermanently"
                              ),
                              click: () =>
                                  selection.remove([
                                      { path: finfo.path, name: finfo.name ?? fileName, isDir: finfo.isdir === true },
                                  ]),
                          },
                      ])
            );
            // MOLTENTERM-PATCH (#2899): on a selected row of several, Copy paths acts on all and the rest on this one
            ContextMenuModel.getInstance().showContextMenu(selection.menuFor(finfo.path, fileName, menu), e);
        },
        [setRefreshVersion, conn]
    );

    const allRows = table.getRowModel().flatRows;
    const dotdotRow = allRows.find((row) => row.getValue("name") === "..");
    const otherRows = allRows.filter((row) => row.getValue("name") !== "..");

    return (
        <div className="dir-table-body" ref={bodyRef}>
            {/* MOLTENTERM-PATCH (#1341, #1625): the filter field, with who set it (FR-FILE-002) */}
            {(searchActive || search !== "") && (
                <div ref={warningBoxRef}>
                    <FileFilterBar
                        search={search}
                        filter={filter}
                        truncated={truncated}
                        onClear={() => {
                            setSearch("");
                            globalStore.set(model.directorySearchActive, false);
                        }}
                    />
                </div>
            )}
            {/* MOLTENTERM-PATCH (#2899): the rows say which of them are selected */}
            <div
                className="dir-table-body-scroll-box"
                role="listbox"
                aria-multiselectable="true"
                aria-label={tr("fileSelect.list")}
            >
                <div className="dummy dir-table-body-row" ref={dummyLineRef}>
                    <div className="dir-table-body-cell">dummy-data</div>
                </div>
                {dotdotRow && (
                    <TableRow
                        model={model}
                        row={dotdotRow}
                        selection={selection}
                        setSearch={setSearch}
                        idx={0}
                        handleFileContextMenu={handleFileContextMenu}
                        key="dotdot"
                    />
                )}
                {otherRows.map((row, idx) => (
                    <TableRow
                        model={model}
                        row={row}
                        selection={selection}
                        setSearch={setSearch}
                        idx={dotdotRow ? idx + 1 : idx}
                        handleFileContextMenu={handleFileContextMenu}
                        key={idx}
                    />
                ))}
            </div>
        </div>
    );
}

type TableRowProps = {
    model: PreviewModel;
    row: Row<FileInfo>;
    selection: FileSelection; // MOLTENTERM-PATCH (#2899)
    setSearch: (_: string) => void;
    idx: number;
    handleFileContextMenu: (e: any, finfo: FileInfo) => Promise<void>;
};

// MOLTENTERM-PATCH (#2899): what a drag of a row carries. The first four are what the other consumers of FILE_ITEM read (the
// AI panel, the split's drop zones): the grabbed row. `transfer` is what the panel's own drop reads: every entry the drag
// stands for (the selection when the row belongs to one), and where they are.
type DraggedEntries = DraggedFile & { transfer?: TransferDrag };

function TableRow({ model, row, selection, setSearch, idx, handleFileContextMenu }: TableRowProps) {
    const dirPath = useAtomValue(model.statFilePath);
    const connection = useAtomValue(model.connection);
    const rows = useContext(TransferRowsContext); // MOLTENTERM-PATCH (#2899)
    const rowPath = row.getValue("path") as string;
    const isParent = row.getValue("name") === "..";
    const isFolder = row.original.isdir === true;

    const dragItem = (): DraggedEntries => ({
        relName: row.getValue("name") as string,
        absParent: dirPath,
        uri: formatRemoteUri(rowPath, connection),
        isDir: row.original.isdir,
        transfer: {
            conn: connection ?? "",
            dir: dirPath,
            entries: selection.dragEntries(idx),
            panel: model.blockId,
            refresh: () => model.refreshCallback?.(),
        },
    });
    const [_, drag] = useDrag(
        () => ({
            type: "FILE_ITEM",
            canDrag: !isParent, // MOLTENTERM-PATCH (#2899): the parent entry is never moved
            item: dragItem,
        }),
        [row, rowPath, dirPath, connection, selection, idx, isParent]
    );

    const dragRef = useCallback(
        (node: HTMLDivElement | null) => {
            drag(node);
        },
        [drag]
    );

    const mark = selection.mark(idx); // MOLTENTERM-PATCH (#2899)
    return (
        <div
            className={clsx("dir-table-body-row", {
                focused: mark.focused,
                "mt-fsel": mark.selected,
                "mt-fsel-up": mark.joinUp,
                "mt-fsel-down": mark.joinDown,
                "mt-fcursor": mark.cursor,
                "mt-fcut": !isParent && rows.cut.has(rowPath), // MOLTENTERM-PATCH (#2899): a cut waits for its paste
                "mt-fdrop": rows.dropPath != null && rows.dropPath === rowPath, // MOLTENTERM-PATCH (#2899): a drag is over it
            })}
            role="option"
            aria-selected={mark.ariaSelected}
            data-rowindex={idx}
            data-droprow={rowPath} // MOLTENTERM-PATCH (#2899): the listing's drop reads the row under the pointer
            data-dropfolder={isFolder ? rowPath : undefined}
            onDoubleClick={() => {
                const newFileName = row.getValue("path") as string;
                model.goHistory(newFileName);
                // MOLTENTERM-PATCH (#1625): the filter stays for Back; opening another folder clears it (FR-FILE-002)
                globalStore.set(model.directorySearchActive, false);
            }}
            onClick={(e) => selection.clickRow(e, idx)}
            onContextMenu={(e) => handleFileContextMenu(e, row.original)}
            ref={dragRef}
        >
            {row.getVisibleCells().map((cell) => (
                <div
                    className={clsx("dir-table-body-cell", "col-" + cell.column.id)}
                    key={cell.id}
                    style={{ width: `calc(var(--col-${cell.column.id}-size) * 1px)` }}
                >
                    {flexRender(cell.column.columnDef.cell, cell.getContext())}
                </div>
            ))}
        </div>
    );
}

const MemoizedTableBody = React.memo(
    TableBody,
    (prev, next) => prev.table.options.data == next.table.options.data
) as typeof TableBody;

// MOLTENTERM-PATCH (#2899): the rows with what they were read for. While another connection's or folder's listing loads,
// the rows shown are still the old ones: the connection they came with is theirs, and nothing is done to them.
// `complete` is false when the read failed or stopped half way: the rows are what arrived, and nothing is concluded from
// what is missing (a cut that waits keeps its entries).
type DirectoryListing = { conn: string; dirPath: string; version: number; entries: FileInfo[]; complete: boolean };
const EmptyListing: DirectoryListing = { conn: null, dirPath: null, version: -1, entries: [], complete: false };

interface DirectoryPreviewProps {
    model: PreviewModel;
}

function DirectoryPreview({ model }: DirectoryPreviewProps) {
    const env = useWaveEnv<PreviewEnv>();
    // MOLTENTERM-PATCH (#1625): the filter lives in the block meta, the developer's or an agent's (FR-FILE-002)
    const fileFilter = useAtomValue(model.fileFilter.activeAtom);
    const anyFilter = useAtomValue(model.fileFilter.filterAtom);
    const rawPath = useAtomValue(model.confine.rawPathAtom);
    const shownPath = useAtomValue(model.confine.shownPathAtom);
    const searchText = fileFilter?.pattern ?? "";
    const setSearchText = useCallback(
        (update: string | ((current: string) => string)) => {
            const current = globalStore.get(model.fileFilter.activeAtom)?.pattern ?? "";
            model.fileFilter.setPattern(typeof update === "function" ? update(current) : update);
        },
        [model]
    );
    const [recursiveResult, setRecursiveResult] = useState<FileSearchResult & { key: string }>(null);
    const [focusIndex, setFocusIndex] = useState(0);
    // MOLTENTERM-PATCH (#2899): the listing is kept with the connection, the folder and the refresh it was read for
    const [listing, setListing] = useState<DirectoryListing>(EmptyListing);
    const unfilteredData = listing.entries;
    const showHiddenFiles = useAtomValue(model.showHiddenFiles);
    const [selectedPath, setSelectedPath] = useState("");
    const [refreshVersion, setRefreshVersion] = useAtom(model.refreshVersion);
    const conn = useAtomValue(model.connection);
    const blockData = useAtomValue(model.blockAtom);
    const finfo = useAtomValue(model.statFile);
    const dirPath = finfo?.path;
    const setErrorMsg = useSetAtom(model.errorMsgAtom);

    useEffect(() => {
        model.refreshCallback = () => {
            setRefreshVersion((refreshVersion) => refreshVersion + 1);
        };
        return () => {
            model.refreshCallback = null;
        };
    }, [setRefreshVersion]);

    useEffect(() => {
        // MOLTENTERM-PATCH (#2899): only the newest read sets the listing, with what it was read for
        let superseded = false;
        fireAndForget(async () => {
            const entries: FileInfo[] = [];
            let complete = false;
            try {
                const remotePath = await model.formatRemoteUri(dirPath, globalStore.get);
                const stream = env.rpc.FileListStreamCommand(TabRpcClient, { path: remotePath }, null);
                for await (const chunk of stream) {
                    if (chunk?.fileinfo) {
                        entries.push(...chunk.fileinfo);
                    }
                }
                if (finfo?.dir && finfo?.path !== finfo?.dir) {
                    entries.unshift({
                        name: "..",
                        path: finfo.dir,
                        isdir: true,
                        modtime: new Date().getTime(),
                        mimetype: "directory",
                    });
                }
                complete = true;
            } catch (e) {
                console.error("Directory Read Error", e);
                setErrorMsg({
                    status: t("wave.files.cannotRead"), // MOLTENTERM-PATCH (#742)
                    text: `${e}`,
                });
            }
            if (!superseded) {
                setListing({ conn, dirPath, version: refreshVersion, entries, complete });
            }
        });
        return () => {
            superseded = true;
        };
    }, [conn, dirPath, refreshVersion]);

    // MOLTENTERM-PATCH (#1625): showing another folder clears the filter; a recursive one lists wavesrv's matches
    useEffect(() => model.fileFilter.clearIfAnotherFolder(finfo), [rawPath, shownPath, anyFilter, finfo]);
    const recursiveKey = fileFilter?.recursive
        ? [fileFilter.dir, fileFilter.pattern, showHiddenFiles, refreshVersion].join("\u0000")
        : null;
    useEffect(() => {
        if (recursiveKey == null) {
            return;
        }
        let cancelled = false;
        const { dir, pattern } = fileFilter;
        // Typing a recursive filter searches once the typing pauses.
        const timer = setTimeout(
            () =>
                fireAndForget(async () => {
                    try {
                        const found = await searchFiles(dir, pattern, true, showHiddenFiles);
                        if (!cancelled) {
                            setRecursiveResult({ ...found, key: recursiveKey });
                        }
                    } catch (e) {
                        if (!cancelled) {
                            setErrorMsg({ status: t("wave.files.cannotRead"), text: `${e}` });
                        }
                    }
                }),
            150
        );
        return () => {
            cancelled = true;
            clearTimeout(timer);
        };
    }, [recursiveKey]);
    const recursiveReady = recursiveKey != null && recursiveResult?.key === recursiveKey;
    const truncated = recursiveReady && !!recursiveResult.truncated;

    // MOLTENTERM-PATCH (#2899): the selection of several entries (FR-FILE-006), keyed by path; the cursor stays focusIndex
    const tc = useTCount();
    const tr = useT();
    const folderKey = `${conn ?? ""}\u0000${dirPath ?? ""}`;
    // MOLTENTERM-PATCH (#2899): Move to trash on this computer, Delete permanently on a connection (FR-FILE-006). The run
    // lives on the model, which outlives this view (it is made again for each folder); it asks the view what the listing
    // is when it is asked something: the connection the rows came with, and whether they are the ones shown now
    const removal = model.fileRemove;
    removal.listing = () =>
        listingFacts(listing, {
            conn,
            dirPath,
            version: globalStore.get(model.refreshVersion),
            ready: !(recursiveKey != null && !recursiveReady),
        });
    const removalState = useRemovalState(removal);
    // MOLTENTERM-PATCH (#2899): copy, cut, paste and drag (FR-FILE-006) are held by the model like the removal, and ask the
    // view the same thing: the connection the rows came with, and whether they are the ones shown now
    const transfer = model.fileTransfer;
    transfer.listing = () =>
        listingFacts(listing, {
            conn,
            dirPath,
            version: globalStore.get(model.refreshVersion),
            ready: !(recursiveKey != null && !recursiveReady),
        });
    transfer.folder = () => dirPath;
    const transferState = useTransferState(transfer);
    const listingCovered = coversListing(removalState) || coversTransfer(transferState); // MOLTENTERM-PATCH (#2899)
    useEffect(() => () => removal.viewGone(), []);
    useEffect(() => () => transfer.viewGone(), []);
    // MOLTENTERM-PATCH (#2899): the connection can change on the same path, which keeps this view (it is keyed by path):
    // the question asked for the connection before is Cancel
    useEffect(() => removal.shownFolder(folderKey), [folderKey]);
    useEffect(() => transfer.shownFolder(folderKey), [folderKey]);
    // The entries of a cut that the folder shown does not hold any more do not wait: the whole folder judges, never a filter.
    useEffect(() => {
        if (
            !listing.complete ||
            !listingFacts(listing, { conn, dirPath, version: globalStore.get(model.refreshVersion) }).current
        ) {
            return;
        }
        transfer.seen({ conn: listing.conn ?? "", dir: dirPath, paths: listing.entries.map((entry) => entry.path) });
    }, [listing]);
    const record = useTransferRecord(transfer.clipboard);
    const cutPaths = useMemo(() => cutPathsOf(record, listing.conn ?? ""), [record, listing.conn]);
    // The folder row under a file drag, and whether it takes the drop: only a row that takes it is marked, while the hint
    // names what a row that does not take it would have done. Over a file row of the flat list the drop does nothing (`over`),
    // and the hint says so.
    const [dropTarget, setDropTarget] = useState<{ path: string; takes: boolean; over: DropSpot["over"] }>(null);
    // What is drawn is what the drop does: while a split zone is shown over this panel the drop is the split's, and the
    // panel draws no hint and no row of its own.
    const splitting = useAtomValue(splitZoneOverAtom(model.blockId));
    const transferRows = useMemo(
        () => ({ ...NoTransferRows, cut: cutPaths, dropPath: !splitting && dropTarget?.takes ? dropTarget.path : null }),
        [cutPaths, dropTarget, splitting]
    );
    const clearFilter = useCallback(() => {
        setSearchText("");
        globalStore.set(model.directorySearchActive, false);
    }, [model]);
    const selection = useFileSelection({
        focusIndex,
        setFocusIndex,
        folderKey,
        filterKey: `${searchText}\u0000${fileFilter?.recursive ? "r" : ""}`,
        loading: recursiveKey != null && !recursiveReady,
        conn: listing.conn ?? "",
        // MOLTENTERM-PATCH (#2899): a removal does not start while a copy, a move or its question holds the panel
        remove: (entries) => {
            if (!transfer.busy) {
                removal.ask(entries);
            }
        },
        filterText: searchText,
        clearFilter,
        give: (paths, conn, attended) => model.give.open(paths, conn, attended), // MOLTENTERM-PATCH (#2899): the dialog is the panel model's
        transfer: {
            copy: (entries, announce) => transfer.copy(entries, announce),
            cut: (entries) => transfer.cut(entries),
            paste: () => transfer.paste(),
            cancelCut: (shownPaths) => transfer.cancelCut(shownPaths),
        },
    });
    const showRemoveLine = useAfter(removalState.phase === "running", LineDelayMs);
    const showTransferLine = useAfter(transferState.phase === "running", LineDelayMs);

    const filteredData = useMemo(() => {
        if (recursiveKey != null) {
            return recursiveReady ? recursiveResult.matches : [];
        }
        return (
            unfilteredData?.filter((fileInfo) => {
                if (fileInfo.name == null) {
                    console.log("fileInfo.name is null", fileInfo);
                    return false;
                }
                if (!showHiddenFiles && fileInfo.name.startsWith(".") && fileInfo.name != "..") {
                    return false;
                }
                return matchFileName(fileInfo.name, searchText);
            }) ?? []
        );
    }, [unfilteredData, showHiddenFiles, searchText, recursiveKey, recursiveReady, recursiveResult]);

    useEffect(() => {
        model.directoryKeyDownHandler = (waveEvent: WaveKeyboardEvent): boolean => {
            // MOLTENTERM-PATCH (#2899): while a question, a run or a report holds the panel its keys are the question's
            const held = removal.keyWhileBusy(waveEvent) ?? transfer.keyWhileBusy(waveEvent);
            if (held != null) {
                return held;
            }
            if (checkKeyPressed(waveEvent, "Cmd:f")) {
                globalStore.set(model.directorySearchActive, true);
                return true;
            }
            // MOLTENTERM-PATCH (#2899): the arrows, Page Up and Down, Home and End (alone, with Shift, or moving the cursor
            // alone), the toggle key, select all and the first Escape of a selection of several
            if (selection.handleKey(waveEvent)) {
                return true;
            }
            if (checkKeyPressed(waveEvent, "Escape")) {
                setSearchText("");
                globalStore.set(model.directorySearchActive, false);
                return;
            }
            if (checkKeyPressed(waveEvent, "Enter")) {
                if (filteredData.length == 0) {
                    return;
                }
                model.goHistory(selectedPath);
                globalStore.set(model.directorySearchActive, false); // MOLTENTERM-PATCH (#1625): the filter stays for Back
                return true;
            }
            if (checkKeyPressed(waveEvent, "Backspace")) {
                if (searchText.length == 0) {
                    return true;
                }
                setSearchText((current) => current.slice(0, -1));
                return true;
            }
            if (
                checkKeyPressed(waveEvent, "Space") &&
                searchText == "" &&
                PLATFORM == PlatformMacOS &&
                !blockData?.meta?.connection
            ) {
                env.electron.onQuicklook(selectedPath);
                return true;
            }
            if (isCharacterKeyEvent(waveEvent)) {
                setSearchText((current) => current + waveEvent.key);
                return true;
            }
            return false;
        };
        return () => {
            model.directoryKeyDownHandler = null;
        };
    }, [filteredData, selectedPath, searchText]);

    useEffect(() => {
        if (filteredData.length != 0 && focusIndex > filteredData.length - 1) {
            setFocusIndex(filteredData.length - 1);
        }
    }, [filteredData]);

    const entryManagerPropsAtom = useState(
        atom<EntryManagerOverlayProps>(null) as PrimitiveAtom<EntryManagerOverlayProps>
    )[0];
    const [entryManagerProps, setEntryManagerProps] = useAtom(entryManagerPropsAtom);

    const { refs, floatingStyles, context } = useFloating({
        open: !!entryManagerProps,
        onOpenChange: () => setEntryManagerProps(undefined),
        middleware: [offset(({ rects }) => -rects.reference.height / 2 - rects.floating.height / 2)],
    });

    // MOLTENTERM-PATCH (#2899): a drop of the panel's entries is a move, or a copy with the platform's copy key held at the
    // drop (FR-FILE-006 AC-8). It goes into the folder row under the pointer, or into the folder the panel shows. A folder
    // row under the pointer is the destination whether or not it takes the drop: the rows that the entries themselves are,
    // and the folder they all sit in, take nothing (the hint says so), which is not a drop on the folder the panel shows. In
    // the flat list of a recursive filter a file row is not the folder shown either: a drop on one does nothing, the
    // entries' own rows included (`dropSpot`). The row is found in the whole stack under the pointer: the layer of the drag
    // to split can lie over it. Wave's drop copied through FileCopyCommand, which `wsh file cp` and the remote file system
    // still use; the listing no longer does.
    const flatList = recursiveKey != null;
    const spotOf = (drag: TransferDrag, monitor: DropTargetMonitor): DropSpot => {
        const at = monitor.getClientOffset();
        const inside = (found: Element) => (refs.domReference.current as Element)?.contains(found) ?? true;
        const hit = at == null ? null : listRowOf(document.elementsFromPoint(at.x, at.y), inside);
        return transfer.dropSpot(drag, hit, dirPath, flatList);
    };
    const copyAtDrop = useRef<() => boolean>(() => false);
    const [{ dragOver, dragItem }, drop] = useDrop(
        () => ({
            accept: "FILE_ITEM", //a name of file drop type
            canDrop: (item: DraggedFile & { transfer?: TransferDrag }, monitor) =>
                item.transfer != null && transfer.canDropAt(item.transfer, spotOf(item.transfer, monitor)),
            hover: (item: DraggedFile & { transfer?: TransferDrag }, monitor) => {
                const spot = item.transfer == null ? null : spotOf(item.transfer, monitor);
                const path = spot != null && (spot.row || spot.over != null) ? spot.folder : null;
                const takes = spot != null && spot.row && transfer.canDrop(item.transfer, spot.folder);
                const over = spot?.over ?? null;
                setDropTarget((current) =>
                    current?.path === path && current?.takes === takes && current?.over === over
                        ? current
                        : path == null
                          ? null
                          : { path, takes, over }
                );
            },
            drop: (item: DraggedFile & { transfer?: TransferDrag }, monitor) => {
                if (monitor.didDrop() || item.transfer == null) {
                    return;
                }
                const spot = spotOf(item.transfer, monitor);
                if (!transfer.canDropAt(item.transfer, spot)) {
                    return;
                }
                fireAndForget(() => transfer.drop(item.transfer, spot.folder, copyAtDrop.current()));
            },
            collect: (monitor) => ({
                dragOver: monitor.isOver({ shallow: false }),
                dragItem: monitor.getItem<DraggedFile & { transfer?: TransferDrag }>(),
            }),
        }),
        [dirPath, transfer, flatList]
    );
    useEffect(() => {
        if (!dragOver) {
            setDropTarget(null);
        }
    }, [dragOver]);
    const hintActive = dragOver && dragItem?.transfer != null && !splitting;
    const mac = isMacOS();
    const copyKey = useDragCopyKey(hintActive, mac);
    copyAtDrop.current = copyKey.atDrop;
    const say = useMemo(() => ({ t: tr, tc }), [tr, tc]);
    const hint = hintActive
        ? dragHint(
              dragItem.transfer.entries,
              dragItem.transfer.conn,
              listing.conn ?? "",
              dropTarget?.path ?? dirPath,
              copyKey.held,
              mac,
              say,
              dropTarget?.over ?? null
          )
        : null;

    useEffect(() => {
        drop(refs.reference);
    }, [refs.reference]);

    const dismiss = useDismiss(context);
    const { getReferenceProps, getFloatingProps } = useInteractions([dismiss]);

    const newFile = useCallback(() => {
        setEntryManagerProps({
            entryManagerType: EntryManagerType.NewFile,
            onSave: (newName: string) => {
                console.log(`newFile: ${newName}`);
                fireAndForget(async () => {
                    await env.rpc.FileCreateCommand(
                        TabRpcClient,
                        {
                            info: {
                                path: await model.formatRemoteUri(`${dirPath}/${newName}`, globalStore.get),
                            },
                        },
                        null
                    );
                    model.refreshCallback();
                });
                setEntryManagerProps(undefined);
            },
        });
    }, [dirPath]);
    const newDirectory = useCallback(() => {
        setEntryManagerProps({
            entryManagerType: EntryManagerType.NewDirectory,
            onSave: (newName: string) => {
                console.log(`newDirectory: ${newName}`);
                fireAndForget(async () => {
                    await env.rpc.FileMkdirCommand(TabRpcClient, {
                        info: {
                            path: await model.formatRemoteUri(`${dirPath}/${newName}`, globalStore.get),
                        },
                    });
                    model.refreshCallback();
                });
                setEntryManagerProps(undefined);
            },
        });
    }, [dirPath]);

    const handleFileContextMenu = useCallback(
        (e: any) => {
            e.preventDefault();
            e.stopPropagation();
            const menu: ContextMenuItem[] = [
                {
                    label: t("wave.files.newFile"), // MOLTENTERM-PATCH (#742)
                    click: () => {
                        newFile();
                    },
                },
                {
                    label: t("wave.files.newFolder"), // MOLTENTERM-PATCH (#742)
                    click: () => {
                        newDirectory();
                    },
                },
                {
                    type: "separator",
                },
                // MOLTENTERM-PATCH (#2899): what was copied or cut goes into the folder shown
                {
                    label: t("fileTransfer.menu.paste"),
                    click: () => fireAndForget(() => transfer.paste()),
                },
                {
                    type: "separator",
                },
            ];
            addOpenMenuItems(menu, conn, finfo);
            menu.push({ type: "separator" }, makeDirectorySortMenuItem(model)); // MOLTENTERM-PATCH (#1626)

            ContextMenuModel.getInstance().showContextMenu(menu, e);
        },
        [setRefreshVersion, conn, newFile, newDirectory, dirPath]
    );

    return (
        <Fragment>
            <div
                ref={refs.setReference}
                className={clsx("dir-table-container", {
                    "mt-has-selbar": selection.count >= 2 || showRemoveLine || showTransferLine || hint != null,
                })} // MOLTENTERM-PATCH (#2899)
                onChangeCapture={(e) => {
                    const event = e as React.ChangeEvent<HTMLInputElement>;
                    if (!entryManagerProps) {
                        setSearchText(event.target.value); // MOLTENTERM-PATCH (#1625): matching ignores case itself
                    }
                }}
                {...getReferenceProps()}
                onContextMenu={(e) => handleFileContextMenu(e)}
                onClick={() => setEntryManagerProps(undefined)}
            >
                <TransferRowsContext.Provider value={transferRows}>
                    <DirectoryTable
                        model={model}
                        data={filteredData}
                        search={searchText}
                        filter={fileFilter} // MOLTENTERM-PATCH (#1625)
                        truncated={truncated} // MOLTENTERM-PATCH (#1625)
                        focusIndex={focusIndex}
                        selection={selection} // MOLTENTERM-PATCH (#2899)
                        inert={listingCovered} // MOLTENTERM-PATCH (#2899)
                        setSearch={setSearchText}
                        setSelectedPath={setSelectedPath}
                        setRefreshVersion={setRefreshVersion}
                        entryManagerOverlayPropsAtom={entryManagerPropsAtom}
                        newFile={newFile}
                        newDirectory={newDirectory}
                    />
                </TransferRowsContext.Provider>
                {/* MOLTENTERM-PATCH (#2899): the count is announced whether or not the bar has room to show */}
                <span className="sr-only" role="status" aria-live="polite">
                    {selectionAnnouncement(selection.count, tc)}
                </span>
                {selection.count >= 2 &&
                    removalState.phase !== "running" &&
                    transferState.phase !== "running" &&
                    hint == null && (
                        <SelectionBar
                            count={selection.count}
                            actions={actionsFor(SelectionActions, selection.opts.conn)}
                            context={() => selection.context()}
                            note={selection.dropped > 0 ? tc("fileSelect.hiddenLeft", selection.dropped) : undefined}
                            onClear={() => selection.clear()}
                            inert={listingCovered} // MOLTENTERM-PATCH (#2899)
                        />
                    )}
                {/* MOLTENTERM-PATCH (#2899): a run that takes a while shows its line where the bar was, with Stop */}
                {removalState.phase === "running" && showRemoveLine && (
                    <FileRemoveLine
                        mode={removalState.plan.mode}
                        index={removalState.index}
                        total={removalState.total}
                        stopping={removalState.stopping}
                        onStop={() => removal.stop()}
                    />
                )}
                <FileRemoveOverlay
                    state={removalState}
                    onCancel={() => removal.cancelQuestion()}
                    onConfirm={() => removal.confirm()}
                    onClose={() => removal.dismissReport()}
                />
                {/* MOLTENTERM-PATCH (#2899): the same for a copy, a move or a drop, and the line of a drag over a folder */}
                {transferState.phase === "running" && showTransferLine && (
                    <FileTransferLine
                        plan={transferState.plan}
                        index={transferState.index}
                        total={transferState.total}
                        stopping={transferState.stopping}
                        onStop={() => transfer.stop()}
                    />
                )}
                {hint != null && (
                    <FileTransferHint action={hint.action} other={hint.other} copy={hint.copy} blocked={hint.blocked} />
                )}
                <FileTransferOverlay
                    state={transferState}
                    onStay={() => transfer.answerOutside(false)}
                    onGo={() => transfer.answerOutside(true)}
                    onCancelClash={() => transfer.answerClash(null)}
                    onChoose={(choice) => transfer.answerClash(choice)}
                    onClose={() => transfer.dismissReport()}
                />
            </div>
            {entryManagerProps && (
                <EntryManagerOverlay
                    {...entryManagerProps}
                    forwardRef={refs.setFloating}
                    style={floatingStyles}
                    getReferenceProps={getFloatingProps}
                    onCancel={() => setEntryManagerProps(undefined)}
                />
            )}
        </Fragment>
    );
}

export { DirectoryPreview };
