// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The tiles pinned in the sidebar, their grid and drop zones, and the rename field the view rows share.

import { atoms, getApi } from "@/app/store/global";
import { makeORef, useWaveObjectValue } from "@/app/store/wos";
import { cn, fireAndForget } from "@/util/util";
import { useAtomValue } from "jotai";
import { useCallback, useEffect, useRef, useState } from "react";
import { agentStateTitle } from "../agent-state-model";
import { useT } from "../i18n/i18n";
import { PourLight } from "../panel-motion/view-pour";
import { isAgentWorking, TileAgentMark, withWorkingTitle, WorkingLight } from "../panel-motion/working-light";
import { ProjectTabMetaKey } from "../project/project-model";
import { useTabIdentity } from "../tab-identity-ui";
import { workspaceShownName } from "../workspace-default-name";
import { EmptyWorkspace } from "./empty-workspace";
import { panelSideClass, useFreshClass, usePanelDrag, usePanelZone } from "./panel-view-zones";
import { PrDots, useCountsMotion, usePilotageBlock, usePrCountsSummary, useWorkspacePrCounts } from "./pr-counts";
import { hasPrCounts, PrCounts } from "./pr-counts-model";
import { pinNameFollowsPage } from "./sidebar-blocks";
import {
    keyProps,
    SidebarDrag,
    sidebarDragAtom,
    startBlockDrag,
    takeDragClick,
    useGlide,
    zoneProps,
} from "./sidebar-drag";
import { SidebarGlyph } from "./sidebar-icons";
import { useRenameCallback, useViewActions, useViewPin } from "./view-actions";
import { pageNameAtom, ViewGlyph, viewGlyphAtom } from "./view-glyph";
import { dropAction, DropZone, zoneCaptionShown } from "./view-menu-model";
import { PinConfigMetaKey, readPinConfig } from "./view-pins-model";
import { ViewPins } from "./view-pins-store";

export function dropSideClass(drag: SidebarDrag, zone: DropZone, key: string): string {
    if (drag == null || drag.zone !== zone || drag.key !== key || drag.id === key) {
        return null;
    }
    if (dropAction(drag.kind, zone) !== (zone === "tiles" ? "reorder-tiles" : "reorder-top")) {
        return null;
    }
    return cn(drag.after ? "mt-sb-dropa" : "mt-sb-dropb", drag.stacked && "mt-sb-dropy");
}

function Tile({ tabId, active, counts }: { tabId: string; active: boolean; counts?: PrCounts }) {
    const [tab] = useWaveObjectValue<Tab>(makeORef("tab", tabId));
    const hasCounts = hasPrCounts(counts);
    const { fresh } = useCountsMotion(`tile:${tabId}`, hasCounts);
    const summary = usePrCountsSummary(counts);
    const tabIdentity = useTabIdentity(tabId, tab?.name ?? "");
    const follows = pinNameFollowsPage(tab?.name, readPinConfig(tab?.meta?.[PinConfigMetaKey]));
    const pageName = useAtomValue(pageNameAtom(follows ? tabId : ""));
    const identity = follows && pageName ? { ...tabIdentity, name: pageName } : tabIdentity;
    const t = useT();
    const ws = useAtomValue(atoms.workspace);
    const drag = useAtomValue(sidebarDragAtom);
    const glyph = useAtomValue(viewGlyphAtom(tabId));
    const panelDrag = usePanelDrag();
    const freshClass = useFreshClass(tabId);
    const pin = useViewPin(tabId, tab, identity.name);
    const [renaming, setRenaming] = useState(false);
    const startRename = useCallback(() => setRenaming(true), []);
    const projectTab = !!(tab?.meta as Record<string, any>)?.[ProjectTabMetaKey];
    const { env, onContextMenu } = useViewActions(tabId, active, pin, startRename, projectTab);
    useRenameCallback(tabId, env, startRename);
    const modified = pin.state === "workspace" && pin.modified;
    const workspace = workspaceShownName(ws?.name, t) || t("rail.unsavedWorkspace");
    const baseTitle = renaming
        ? undefined
        : modified
          ? t("sidebar.pins.tileModifiedTitle", { name: identity.name, workspace })
          : pin.state === "workspace"
            ? t("sidebar.pins.tileTitle", { name: identity.name, workspace })
            : identity.name;
    const working = isAgentWorking(identity.agent);
    const titled =
        baseTitle != null && (summary || identity.pages)
            ? [baseTitle, identity.pages, summary].filter(Boolean).join("\n")
            : baseTitle;
    const title = withWorkingTitle(titled, identity.agent);
    // The glyph is decoration: the tile is named for what it is, whatever its icons.
    const label = renaming
        ? undefined
        : [
              t("sidebar.pins.tileLabel", { name: identity.name }),
              identity.agent != null ? agentStateTitle(identity.agent).split("\n")[0] : null,
              modified ? t("sidebar.pins.tileChangedLabel") : null,
              summary || null,
          ]
              .filter(Boolean)
              .join(", ");
    const rename = (name: string) => {
        setRenaming(false);
        if (name !== identity.name) {
            fireAndForget(() => ViewPins.getInstance().rename({ tabId }, name));
        }
    };
    const activate = () => {
        if (takeDragClick(tabId) || renaming) {
            return;
        }
        getApi().setActiveTab(tabId);
    };
    return (
        <div
            role="button"
            tabIndex={0}
            className={cn(
                "mt-sb-tile relative flex h-[52px] min-w-0 cursor-pointer flex-col items-center justify-center gap-[5px] rounded-6 px-1 text-11 text-primary transition-colors duration-120 ease-mt",
                active ? "mt-sb-selected bg-veil/20" : "bg-veil/[0.09] hover:bg-veil/15",
                // The dots' column sits on the right: the glyph and the name keep clear of it (centred in what is left,
                // so a three-panel glyph still fits); a wider glyph takes its small size and is clipped rather than
                // run under the dots.
                hasCounts && "pr-[15px]",
                drag?.kind === "tile" && drag.id === tabId && "mt-sb-dragged",
                dropSideClass(drag, "tiles", tabId),
                panelSideClass(panelDrag, "tiles", tabId),
                freshClass
            )}
            aria-current={active ? "page" : undefined}
            aria-label={label}
            data-tip={title}
            data-testid="sidebar-tile"
            data-tab-id={tabId}
            data-modified={modified ? "true" : undefined}
            {...keyProps(tabId)}
            onClick={activate}
            onMouseDown={(e) => {
                if (!renaming) {
                    startBlockDrag(e, "tile", tabId, identity.name, !projectTab);
                }
            }}
            onKeyDown={(e) => {
                if (!renaming && (e.key === "Enter" || e.key === " ")) {
                    e.preventDefault();
                    getApi().setActiveTab(tabId);
                }
            }}
            onContextMenu={onContextMenu}
        >
            {hasCounts ? (
                <ViewGlyph icons={glyph} small={glyph.length > 1} className="max-w-full overflow-hidden" />
            ) : (
                <ViewGlyph icons={glyph} />
            )}
            {renaming ? (
                <span className="mt-sb-tile-name flex w-full px-0.5">
                    <RenameInput initial={identity.name} onDone={rename} />
                </span>
            ) : (
                <span
                    className="name mt-sb-tile-name max-w-full truncate"
                    onDoubleClick={(e) => {
                        e.stopPropagation();
                        setRenaming(true);
                    }}
                >
                    {identity.name}
                </span>
            )}
            <span className="mt-sb-corner" data-testid="sidebar-corner">
                {modified ? (
                    <span className="mt-sb-modpip" data-testid="sidebar-modpip" aria-hidden />
                ) : (
                    <TileAgentMark info={identity.agent} />
                )}
                {hasCounts ? <PrDots counts={counts} motionKey={`tile:${tabId}`} calm={!fresh} /> : null}
            </span>
            <WorkingLight on={working} />
            <PourLight active={active} />
            {modified ? (
                <>
                    <span
                        role="button"
                        tabIndex={0}
                        className="mt-sb-revert"
                        data-tip={t("sidebar.pins.revertTitle")}
                        aria-label={t("sidebar.pins.revertTitle")}
                        data-testid="sidebar-revert"
                        onMouseDown={(e) => e.stopPropagation()}
                        onClick={(e) => {
                            e.stopPropagation();
                            fireAndForget(() => ViewPins.getInstance().revert(tabId));
                        }}
                        onKeyDown={(e) => {
                            if (e.key === "Enter" || e.key === " ") {
                                e.preventDefault();
                                e.stopPropagation();
                                fireAndForget(() => ViewPins.getInstance().revert(tabId));
                            }
                        }}
                    >
                        <SidebarGlyph name="undo" size={12} />
                    </span>
                </>
            ) : null}
        </div>
    );
}

// A row of the sidebar that a drag can land on (FR-SHELL-081): its scope caption shows while the drop would pin the
// dragged view there; the row being reordered keeps it hidden.
export function useZone(zone: DropZone): { drag: SidebarDrag; target: boolean; over: boolean } {
    const drag = useAtomValue(sidebarDragAtom);
    const target = drag != null && drag.pinnable && zoneCaptionShown(drag.kind, zone);
    return { drag, target, over: target && drag.zone === zone };
}

export function TileGrid({ tileIds, activeTabId, label }: { tileIds: string[]; activeTabId: string; label: string }) {
    const counts = useWorkspacePrCounts();
    const pilotageTile = usePilotageBlock(tileIds.map((id) => ({ key: id, tabId: id })));
    const t = useT();
    const ws = useAtomValue(atoms.workspace);
    const ref = useRef<HTMLDivElement>(null);
    const { target, over } = useZone("tiles");
    const panel = usePanelZone("tiles");
    useGlide(ref, tileIds.join(" "));
    if (tileIds.length === 0 && !target && !panel.active) {
        return <EmptyWorkspace />;
    }
    const caption = panel.active
        ? panel.caption
        : t("sidebar.views.captionHere", { workspace: workspaceShownName(ws?.name, t) });
    return (
        <div
            ref={ref}
            className={cn(
                "mt-sb-zone mt-sb-tiles shrink-0 px-1 pt-[7px] pb-0.5",
                (target || panel.active) && "is-target",
                (over || panel.over) && "is-over",
                panel.active && "is-panel",
                tileIds.length === 0 && "mt-sb-zone-empty"
            )}
            aria-label={label}
            data-testid="sidebar-tiles"
            data-cap={caption}
            {...zoneProps("tiles")}
        >
            {/* The tiles fill their rows, and each tile's cell is the size container of its shape (sidebar.css,
                PinnedTileMinWidth, PinnedRowMinWidth): a container cannot restyle itself, so the tile is its child. */}
            <div className="mt-sb-tilegrid">
                {tileIds.map((id) => (
                    <div key={id} className="mt-sb-tilecell">
                        <Tile
                            tabId={id}
                            active={id === activeTabId}
                            counts={id === pilotageTile ? counts : undefined}
                        />
                    </div>
                ))}
            </div>
        </div>
    );
}

export function RenameInput({ initial, onDone }: { initial: string; onDone: (name: string) => void }) {
    const ref = useRef<HTMLInputElement>(null);
    const doneRef = useRef(false);
    useEffect(() => {
        ref.current?.focus();
        ref.current?.select();
    }, []);
    const finish = (name: string) => {
        if (doneRef.current) {
            return;
        }
        doneRef.current = true;
        onDone(name);
    };
    return (
        <input
            ref={ref}
            defaultValue={initial}
            className="min-w-0 flex-1 rounded-4 border border-line-strong bg-sink/30 px-1 text-12 text-primary outline-none"
            onClick={(e) => e.stopPropagation()}
            onMouseDown={(e) => e.stopPropagation()}
            onKeyDown={(e) => {
                e.stopPropagation();
                if (e.key === "Enter") {
                    finish(ref.current.value.trim() || initial);
                } else if (e.key === "Escape") {
                    finish(initial);
                }
            }}
            onBlur={() => finish(ref.current?.value.trim() || initial)}
        />
    );
}
