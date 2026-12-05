// Copyright 2026, Command Line Inc.
// SPDX-License-Identifier: Apache-2.0

import logoUrl from "@/app/asset/logo.svg?url";
import type { BlockNodeModel } from "@/app/block/blocktypes";
import { atoms, getSettingsKeyAtom, globalStore, replaceBlock, WOS } from "@/app/store/global"; // MOLTENTERM-PATCH (#1232): WOS
import type { TabModel } from "@/app/store/tab-model";
import { checkKeyPressed, keydownWrapper } from "@/util/keyutil";
import { isBlank, makeIconClass } from "@/util/util";
import clsx from "clsx";
import { atom, useAtom, useAtomValue } from "jotai";
import React, { useEffect, useLayoutEffect, useRef } from "react";
import { useT } from "../../../moltenterm-shell/i18n/i18n"; // MOLTENTERM-PATCH (#741)
import { isNewViewBlock, NewViewChooserView } from "../../../moltenterm-shell/newview/new-view-chooser"; // MOLTENTERM-PATCH (#1232)
import { CommandPalette } from "../../../moltenterm-shell/palette/command-palette"; // MOLTENTERM-PATCH (#111)
// MOLTENTERM-PATCH (#107): grid and logo sizes from the shell (no orphan tile, small logo)
import {
    launcherGrid,
    launcherLogo,
    launcherLogoReservedHeight,
    LauncherMaxTileSize,
} from "../../../moltenterm-shell/launcher-layout";

function sortByDisplayOrder(wmap: { [key: string]: WidgetConfigType } | null | undefined): WidgetConfigType[] {
    if (!wmap) return [];
    const wlist = Object.values(wmap);
    wlist.sort((a, b) => (a["display:order"] ?? 0) - (b["display:order"] ?? 0));
    return wlist;
}

type GridLayoutType = { columns: number; tileWidth: number; tileHeight: number; showLabel: boolean };

export class LauncherViewModel implements ViewModel {
    blockId: string;
    nodeModel: BlockNodeModel;
    tabModel: TabModel;
    viewType = "launcher";
    viewIcon = atom("shapes");
    viewName = atom("Widget Launcher");
    viewComponent = LauncherView;
    noHeader = atom(true);
    inputRef = { current: null } as React.RefObject<HTMLInputElement>;
    searchTerm = atom("");
    selectedIndex = atom(0);
    containerSize = atom({ width: 0, height: 0 });
    gridLayout: GridLayoutType = null;

    constructor({ blockId, nodeModel, tabModel }: ViewModelInitType) {
        this.blockId = blockId;
        this.nodeModel = nodeModel;
        this.tabModel = tabModel;
    }

    filteredWidgetsAtom = atom((get) => {
        const searchTerm = get(this.searchTerm);
        const widgets = sortByDisplayOrder(get(atoms.fullConfigAtom)?.widgets || {});
        return widgets.filter(
            (widget) =>
                !widget["display:hidden"] &&
                (!searchTerm || widget.label?.toLowerCase().includes(searchTerm.toLowerCase()))
        );
    });

    giveFocus(): boolean {
        if (this.inputRef.current) {
            this.inputRef.current.focus();
            return true;
        }
        return false;
    }

    keyDownHandler(e: WaveKeyboardEvent): boolean {
        if (this.gridLayout == null) {
            return;
        }
        const gridLayout = this.gridLayout;
        const filteredWidgets = globalStore.get(this.filteredWidgetsAtom);
        const selectedIndex = globalStore.get(this.selectedIndex);
        const rows = Math.ceil(filteredWidgets.length / gridLayout.columns);
        const currentRow = Math.floor(selectedIndex / gridLayout.columns);
        const currentCol = selectedIndex % gridLayout.columns;
        if (checkKeyPressed(e, "ArrowUp")) {
            if (filteredWidgets.length == 0) {
                return true;
            }
            if (currentRow > 0) {
                const newIndex = selectedIndex - gridLayout.columns;
                if (newIndex >= 0) {
                    globalStore.set(this.selectedIndex, newIndex);
                }
            }
            return true;
        }
        if (checkKeyPressed(e, "ArrowDown")) {
            if (filteredWidgets.length == 0) {
                return true;
            }
            if (currentRow < rows - 1) {
                const newIndex = selectedIndex + gridLayout.columns;
                if (newIndex < filteredWidgets.length) {
                    globalStore.set(this.selectedIndex, newIndex);
                }
            }
            return true;
        }
        if (checkKeyPressed(e, "ArrowLeft")) {
            if (filteredWidgets.length == 0) {
                return true;
            }
            if (currentCol > 0) {
                globalStore.set(this.selectedIndex, selectedIndex - 1);
            }
            return true;
        }
        if (checkKeyPressed(e, "ArrowRight")) {
            if (filteredWidgets.length == 0) {
                return true;
            }
            if (currentCol < gridLayout.columns - 1 && selectedIndex + 1 < filteredWidgets.length) {
                globalStore.set(this.selectedIndex, selectedIndex + 1);
            }
            return true;
        }
        if (checkKeyPressed(e, "Enter")) {
            if (filteredWidgets.length == 0) {
                return true;
            }
            if (filteredWidgets[selectedIndex]) {
                this.handleWidgetSelect(filteredWidgets[selectedIndex]);
            }
            return true;
        }
        if (checkKeyPressed(e, "Escape")) {
            globalStore.set(this.searchTerm, "");
            globalStore.set(this.selectedIndex, 0);
            return true;
        }
        return false;
    }

    async handleWidgetSelect(widget: WidgetConfigType) {
        try {
            await replaceBlock(this.blockId, widget.blockdef, true);
        } catch (error) {
            console.error("Error replacing block:", error);
        }
    }
}

// MOLTENTERM-PATCH (#111): an empty pane shows the command palette; Wave's tiles stay behind app:tilelauncher.
function LauncherView(props: ViewComponentProps<LauncherViewModel>) {
    const { blockId, model } = props;
    const tileLauncher = useAtomValue(getSettingsKeyAtom("app:tilelauncher"));
    // MOLTENTERM-PATCH (#1232): a new view's launcher is its chooser (FR-SHELL-089), whatever app:tilelauncher says
    const block = useAtomValue(WOS.getWaveObjectAtom<Block>(WOS.makeORef("block", blockId)));
    if (isNewViewBlock(block)) {
        return (
            <div className="w-full h-full p-4 box-border flex items-start justify-center pt-[8%] overflow-hidden">
                <NewViewChooserView blockId={blockId} inputRef={model.inputRef} />
            </div>
        );
    }
    if (tileLauncher) {
        return <LauncherTilesView {...props} />;
    }
    return (
        <div className="w-full h-full p-4 box-border flex items-start justify-center pt-[8%] overflow-hidden">
            <CommandPalette host="pane" blockId={blockId} inPlace="replace" inputRef={model.inputRef} />
        </div>
    );
}

function LauncherTilesView({ blockId, model }: ViewComponentProps<LauncherViewModel>) {
    const t = useT(); // MOLTENTERM-PATCH (#741)
    // Search and selection state
    const [searchTerm, setSearchTerm] = useAtom(model.searchTerm);
    const [selectedIndex, setSelectedIndex] = useAtom(model.selectedIndex);
    const filteredWidgets = useAtomValue(model.filteredWidgetsAtom);

    // Container measurement
    const containerRef = useRef<HTMLDivElement>(null);
    const [containerSize, setContainerSize] = useAtom(model.containerSize);

    useLayoutEffect(() => {
        if (!containerRef.current) return;
        const resizeObserver = new ResizeObserver((entries) => {
            for (let entry of entries) {
                setContainerSize({
                    width: entry.contentRect.width,
                    height: entry.contentRect.height,
                });
            }
        });
        resizeObserver.observe(containerRef.current);
        return () => {
            resizeObserver.disconnect();
        };
    }, []);

    // MOLTENTERM-PATCH (#107): layout from moltenterm-shell/launcher-layout.ts
    const logo = launcherLogo(containerSize.width);
    const availableHeight = containerSize.height - launcherLogoReservedHeight(logo);
    const gridLayout: GridLayoutType = React.useMemo(
        () => launcherGrid(filteredWidgets.length, containerSize.width, availableHeight),
        [containerSize, availableHeight, filteredWidgets.length]
    );
    model.gridLayout = gridLayout;

    const finalTileWidth = Math.min(gridLayout.tileWidth, LauncherMaxTileSize);
    const finalTileHeight = gridLayout.showLabel
        ? Math.min(gridLayout.tileHeight, LauncherMaxTileSize)
        : finalTileWidth;

    // Reset selection when search term changes
    useEffect(() => {
        setSelectedIndex(0);
    }, [searchTerm]);

    return (
        <div ref={containerRef} className="w-full h-full p-4 box-border flex flex-col items-center justify-center">
            {/* Hidden input for search */}
            <input
                ref={model.inputRef}
                type="text"
                value={searchTerm}
                onKeyDown={keydownWrapper(model.keyDownHandler.bind(model))}
                onChange={(e) => setSearchTerm(e.target.value)}
                className="sr-only dummy"
                aria-label={t("wave.launcher.searchAria")} // MOLTENTERM-PATCH (#741)
            />

            {/* Logo */}
            {/* MOLTENTERM-PATCH (#107): a small mark in the workspace accent, not Wave's large grey logo */}
            {logo.show && (
                <div
                    role="img"
                    aria-label="Logo"
                    className="mb-4 bg-accent opacity-60"
                    style={{
                        width: logo.width,
                        height: logo.height,
                        maskImage: `url("${logoUrl}")`,
                        maskSize: "contain",
                        maskRepeat: "no-repeat",
                        maskPosition: "center",
                    }}
                />
            )}

            {/* Grid of widgets */}
            <div
                className="grid gap-4 justify-center"
                style={{
                    gridTemplateColumns: `repeat(${gridLayout.columns}, ${finalTileWidth}px)`,
                }}
            >
                {filteredWidgets.map((widget, index) => (
                    <div
                        key={index}
                        onClick={() => model.handleWidgetSelect(widget)}
                        data-tip={widget.description || widget.label} // MOLTENTERM-PATCH (#2661): the suite's tip, not a native title
                        className={clsx(
                            "flex flex-col items-center justify-center cursor-pointer rounded-md p-2 text-center",
                            "transition-colors duration-150",
                            // MOLTENTERM-PATCH (#107): the keyboard selection carries an accent ring
                            index === selectedIndex
                                ? "bg-white/10 text-white ring-2 ring-inset ring-accent"
                                : "bg-white/5 hover:bg-white/10 text-secondary hover:text-white"
                        )}
                        style={{
                            width: finalTileWidth,
                            height: finalTileHeight,
                        }}
                    >
                        <div style={{ color: widget.color }}>
                            <i
                                className={makeIconClass(widget.icon, true, {
                                    defaultIcon: "browser",
                                })}
                            />
                        </div>
                        {gridLayout.showLabel && !isBlank(widget.label) && (
                            <div className="mt-1 w-full text-[11px] leading-4 overflow-hidden text-ellipsis whitespace-nowrap">
                                {widget.label}
                            </div>
                        )}
                    </div>
                ))}
            </div>

            {/* Search instructions */}
            <div className="mt-4 text-secondary text-xs">
                {filteredWidgets.length === 0 ? (
                    <span>{t("wave.launcher.noneFound")}</span>
                ) : (
                    // MOLTENTERM-PATCH (#107, #741): sentence case, in the interface language
                    <span>
                        {searchTerm == ""
                            ? t("wave.launcher.hintIdle")
                            : t("wave.launcher.hintSearching", { query: searchTerm })}
                    </span>
                )}
            </div>
        </div>
    );
}

export default LauncherView;
