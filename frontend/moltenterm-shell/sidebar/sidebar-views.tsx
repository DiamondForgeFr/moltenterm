// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The Views section of the sidebar (FR-SHELL-080): a view's row and its close button, the folders of views, and
// the list that holds them.

import { getTabBadgeAtom } from "@/app/store/badge";
import { atoms, getApi } from "@/app/store/global";
import { makeORef, useWaveObjectValue } from "@/app/store/wos";
import { TabBadges } from "@/app/tab/tabbadges";
import { cn, fireAndForget } from "@/util/util";
import { useAtomValue } from "jotai";
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useActivityCount } from "../activity/activity-store";
import { AgentStates } from "../agent-state-store";
import { HoldToCloseGlyph } from "../hold-to-close";
import { useT } from "../i18n/i18n";
import { prefersReducedMotion } from "../molten-motion";
import { openNewView } from "../newview/new-view";
import { formatShortcutById } from "../shortcuts/format";
import { MoltenButton } from "../suite/button";
import { TabAgentMark, TabAgentName, TabReviewMark, useTabIdentity, useTabTooltip } from "../tab-identity-ui";
import { useTabTreesTooltip } from "../worktree-ui";
import { usePanelZone } from "./panel-view-zones";
import { sidebarSections, workspaceAgents } from "./sidebar-agents-model";
import { zoneProps } from "./sidebar-drag";
import { SidebarHeat } from "./sidebar-heat";
import { SidebarGlyph } from "./sidebar-icons";
import { type SidebarTabSplit } from "./sidebar-model";
import { RenameInput, useZone } from "./sidebar-tiles";
import { clearingIds, ClearingMetaKey, clearTemporary, foldTotalMs } from "./temporary-clear";
import { useTemporaryViewsMotion } from "./temporary-views-motion";
import { useRenameCallback, useViewActions, useViewPin } from "./view-actions";
import { closableViews, itemKey, sidebarItems } from "./view-folders-model";
import {
    folderMenuFor,
    folderNoteAtom,
    openFolderAtom,
    pruneStoredFolders,
    viewFoldersAtom,
} from "./view-folders-store";
import { ViewGlyph, viewGlyphAtom } from "./view-glyph";
import { folderKey, ItemAttr, ListDrag, ListDragState, tabKey, useViewListDrag } from "./view-list-drag";
import { ViewPins } from "./view-pins-store";

// Brokk's visit scene (FR-BOSS-009, #2002): his clips load with the first visit, never with the window.
// The folders of views' row and grid load when a folder first shows (FR-SHELL-080, #2484, NFR-PERF-003): a workspace
// with no folder never loads them.
const FolderRow = lazy(() => import("./view-folders-ui").then((m) => ({ default: m.FolderRow })));

const FolderOverlay = lazy(() => import("./view-folders-ui").then((m) => ({ default: m.FolderOverlay })));

function ViewRow({
    tabId,
    active,
    dragging,
    dropBefore,
    ringed,
    drag,
}: {
    tabId: string;
    active: boolean;
    dragging: boolean;
    dropBefore: boolean;
    ringed: boolean;
    drag: ListDrag;
}) {
    const [tab] = useWaveObjectValue<Tab>(makeORef("tab", tabId));
    const identity = useTabIdentity(tabId, tab?.name ?? "");
    const t = useT();
    const pin = useViewPin(tabId, tab, identity.name);
    const glyph = useAtomValue(viewGlyphAtom(tabId));
    const [renaming, setRenaming] = useState(false);
    const startRename = useCallback(() => setRenaming(true), []);
    const { env, close, onContextMenu } = useViewActions(tabId, active, pin, startRename, false, true, () =>
        folderMenuFor(tabId)
    );
    useRenameCallback(tabId, env, startRename);
    const badges = useAtomValue(getTabBadgeAtom(tabId, env));
    const trees = useTabTreesTooltip(tabId);
    const [hoverNow, setHoverNow] = useState(() => Date.now());
    const title = useTabTooltip(identity, trees.title, hoverNow);
    const rename = (name: string) => {
        setRenaming(false);
        if (name !== identity.name) {
            fireAndForget(() => ViewPins.getInstance().rename({ tabId }, name));
        }
    };
    const activate = () => {
        if (drag.takeClick() || renaming) {
            return;
        }
        getApi().setActiveTab(tabId);
    };
    return (
        <div
            role="button"
            tabIndex={0}
            className={cn(
                "mt-sb-row relative flex min-h-[30px] w-full shrink-0 cursor-pointer items-center gap-2 rounded-6 px-2 text-left text-12 transition-colors duration-120 ease-mt",
                active
                    ? "mt-selected bg-white/15 text-primary"
                    : "text-secondary hover:bg-white/[0.08] hover:text-primary",
                dragging && "mt-sb-dragged"
            )}
            aria-current={active ? "page" : undefined}
            data-tip={renaming ? undefined : title || undefined}
            data-testid="sidebar-view-row"
            data-tab-id={tabId}
            data-fo-target={ringed ? "true" : undefined}
            data-fo-cap={ringed ? t("sidebar.folders.create") : undefined}
            {...{ [ItemAttr]: tabKey(tabId) }}
            onClick={activate}
            onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    getApi().setActiveTab(tabId);
                }
            }}
            onMouseDown={(e) => {
                if (!renaming) {
                    drag.onMouseDown(e, tabKey(tabId));
                }
            }}
            onAuxClick={(e) => {
                if (e.button !== 1 || renaming) {
                    return;
                }
                e.preventDefault();
                e.stopPropagation();
                close();
            }}
            onContextMenu={onContextMenu}
            onMouseEnter={() => {
                trees.onMouseEnter?.();
                setHoverNow(Date.now());
            }}
        >
            {dropBefore ? (
                <span className="pointer-events-none absolute -top-px right-1 left-1 h-[2px] rounded-full bg-accent" />
            ) : null}
            <ViewGlyph icons={glyph} small className="min-w-4 justify-center" />
            {renaming ? (
                <RenameInput initial={identity.name} onDone={rename} />
            ) : (
                // "name": the chip of a drag onto the panels reads the shown name there (tabName in drop-zones.ts).
                <span
                    className="name min-w-0 shrink truncate"
                    onDoubleClick={(e) => {
                        e.stopPropagation();
                        setRenaming(true);
                    }}
                >
                    {identity.name}
                </span>
            )}
            {renaming ? null : <TabAgentName agents={identity.agents} />}
            <span className="flex-1" />
            <TabReviewMark done={identity.reviewDone} />
            <TabAgentMark info={identity.agent} />
            <TabBadges badges={badges} className="static w-auto translate-y-0" />
            <span className="mt-sb-hover-ctl flex shrink-0 items-center" onMouseDown={(e) => e.stopPropagation()}>
                <MoltenButton
                    type="button"
                    variant="icon"
                    className="rounded-4"
                    data-tip={t("sidebar.pins.pinTitle")}
                    aria-label={t("sidebar.pins.pinTitle")}
                    data-testid="sidebar-pin-view"
                    onClick={(e) => {
                        e.stopPropagation();
                        ViewPins.getInstance().openPinPage(tabId, identity.name);
                    }}
                >
                    <SidebarGlyph name="pin" size={12} />
                </MoltenButton>
                <ViewCloseButton onClose={close} />
            </span>
        </div>
    );
}

// A temporary view's close: one click, its toast's Undo is the safety (#1656, amends FR-SHELL-025's hold for these
// rows). The glyph and its surface stay the hold button's, so the row looks as before.
function ViewCloseButton({ onClose }: { onClose: () => void }) {
    const t = useT();
    return (
        <button
            type="button"
            className="molten-hold molten-hold-close relative flex h-6 w-6 cursor-pointer items-center justify-center p-0"
            data-tip={t("dialog.closeTab.button")}
            aria-label={t("dialog.closeTab.button")}
            data-testid="tab-close"
            onClick={(e) => {
                e.stopPropagation();
                onClose();
            }}
        >
            <span className="molten-hold-disc relative inline-flex h-4 w-4 items-center justify-center rounded-full">
                <HoldToCloseGlyph />
            </span>
        </button>
    );
}

// The sidebar's views by section, and the workspace's agents beside them (FR-SHELL-084, #1246).
export function useSidebarSections(split: SidebarTabSplit) {
    const ws = useAtomValue(atoms.workspace);
    const data = useAtomValue(AgentStates.getInstance().dataAtom);
    const agents = useMemo(() => workspaceAgents(data, ws?.oid), [data, ws?.oid]);
    return useMemo(() => sidebarSections(split, agents), [split, agents]);
}

// The floor follows the activity source (agents, builds and CI that run, #2233), apart from the sidebar so that a run
// starting or ending draws the heat and not the page.
export function ActivityHeat({ shown }: { shown: boolean }) {
    const running = useActivityCount();
    return <SidebarHeat running={running} shown={shown} />;
}

// The room the line gives up on hover is "↓ Clear"'s own width, which follows the interface language (#1268).
function useClearRoom(sepRef: React.RefObject<HTMLDivElement>) {
    useLayoutEffect(() => {
        const sep = sepRef.current;
        const clear = sep?.querySelector<HTMLElement>(".mt-sb-tv-clear");
        if (clear == null || typeof ResizeObserver === "undefined") {
            return;
        }
        const measure = () => sep.style.setProperty("--tv-clear-w", `${clear.offsetWidth}px`);
        measure();
        const ro = new ResizeObserver(measure);
        ro.observe(clear);
        return () => ro.disconnect();
    }, [sepRef]);
}

// The Views section, as in Arc (FR-SHELL-080, #1253, #2484): no title; under the important views a thin separator, shown
// once a view exists, with "↓ Clear" at its right end while the pointer is over the sidebar; "+ New view"; then the
// rows, views and folders of views. Clear folds the rows away (temporary-clear.ts), the folders' views excepted, and
// the separator fades once they are gone.
export function TemporaryViews({
    ids,
    activeTabId,
    asideRef,
}: {
    ids: string[];
    activeTabId: string;
    asideRef: React.RefObject<HTMLElement>;
}) {
    const t = useT();
    const listRef = useRef<HTMLDivElement>(null);
    const ws = useAtomValue(atoms.workspace);
    const folders = useAtomValue(viewFoldersAtom);
    const items = useMemo(() => sidebarItems(ids, folders), [ids, folders]);
    const keys = useMemo(() => items.map(itemKey), [items]);
    const { state: ownState, drag } = useViewListDrag(listRef, asideRef, ids, items);
    const { target: listTarget, over: listOver } = useZone("temporary");
    const panel = usePanelZone("temporary");
    const target = listTarget || panel.active;
    const over = listOver || panel.over;
    // A panel dragged over the list marks the place its view takes like a row dragged there does: the bar before a
    // row, or a ring on a folder's row (a view made from a panel, FR-SHELL-080).
    const panelHit = panel.hit;
    const state = useMemo<ListDragState>(() => {
        if (ownState != null || panelHit == null) {
            return ownState;
        }
        const folder = panelHit.folderId != null ? folderKey(panelHit.folderId) : null;
        return {
            key: "panel",
            before: panelHit.key ?? null,
            out: false,
            target: folder,
            away: false,
            inFrame: false,
            cap: folder != null ? panel.folderCaption : undefined,
        };
    }, [ownState, panelHit, panel.folderCaption]);
    const newViewKeys = formatShortcutById("new-tab");
    const note = useAtomValue(folderNoteAtom);
    const openFolderId = useAtomValue(openFolderAtom);
    const mark = (ws?.meta as Record<string, any>)?.[ClearingMetaKey];
    const clearing = useMemo(() => clearingIds(mark, Date.now()), [mark]);
    useTemporaryViewsMotion(listRef, keys, clearing);
    const sepRef = useRef<HTMLDivElement>(null);
    useClearRoom(sepRef);
    // Views that closed for good or were pinned leave their folders; a folder left with one view dissolves.
    useEffect(() => pruneStoredFolders(), [ids, folders, ws?.tabids]);
    const staying = ids.filter((id) => !clearing.has(id)).length;
    const shown = staying > 0;
    const closable = closableViews(ids, folders).filter((id) => !clearing.has(id)).length > 0;
    const sepDelay = clearing.size > 0 ? foldTotalMs(clearing.size, prefersReducedMotion()) : 0;
    const lastKey = keys[keys.length - 1];
    const dropAtEnd =
        state != null &&
        !state.out &&
        !state.inFrame &&
        state.target == null &&
        state.before == null &&
        state.key !== lastKey;
    return (
        <div
            className={cn(
                "mt-sb-zone mt-sb-tv flex shrink-0 flex-col",
                target && "is-target",
                over && "is-over",
                panel.active && "is-panel"
            )}
            role="group"
            aria-label={t("sidebar.temporary.sectionLabel")}
            data-testid="sidebar-temporary"
            data-cap={panel.active ? panel.caption : t("sidebar.views.captionTemporary")}
            {...zoneProps("temporary")}
        >
            <div
                ref={sepRef}
                className="mt-sb-tv-sep"
                data-testid="sidebar-temporary-separator"
                data-shown={shown ? "true" : "false"}
                aria-hidden={shown ? undefined : true}
                style={{ "--tv-sep-delay": `${sepDelay}ms` } as React.CSSProperties}
            >
                <span className="mt-sb-tv-line" />
                <button
                    type="button"
                    className="mt-sb-tv-clear flex min-h-6 min-w-6 cursor-pointer items-center gap-0.5 rounded-4 px-1.5 text-11 text-muted hover:text-primary"
                    data-testid="sidebar-temporary-clear"
                    data-tip={t("sidebar.temporary.closeAllTitle")}
                    disabled={!closable}
                    tabIndex={closable ? 0 : -1}
                    onClick={() => fireAndForget(() => clearTemporary())}
                >
                    <SidebarGlyph name="down" size={11} />
                    <span>{t("sidebar.temporary.closeAll")}</span>
                </button>
            </div>
            <button
                type="button"
                className="mt-sb-row relative flex min-h-[30px] w-full shrink-0 cursor-pointer items-center gap-2 rounded-6 px-2 text-left text-12 text-secondary transition-colors duration-120 ease-mt hover:bg-white/[0.08] hover:text-primary"
                data-testid="sidebar-new-view"
                data-mt-shortcut="new-tab"
                onClick={() => openNewView()}
            >
                <span className="flex w-4 shrink-0 justify-center">
                    <SidebarGlyph name="plus" size={14} />
                </span>
                <span className="min-w-0 flex-1 truncate">{t("sidebar.temporary.newView")}</span>
                {newViewKeys ? (
                    <span className="mt-sb-row-hint font-mono text-11 text-muted">{newViewKeys}</span>
                ) : null}
            </button>
            <div ref={listRef} className="relative flex flex-col gap-px" data-testid="sidebar-temporary-list">
                {items.map((item) => {
                    if (item.kind === "folder") {
                        return (
                            <Suspense
                                key={itemKey(item)}
                                fallback={<div className="min-h-[30px]" {...{ [ItemAttr]: itemKey(item) }} />}
                            >
                                <FolderRow
                                    folder={item.folder}
                                    members={item.members}
                                    activeTabId={activeTabId}
                                    state={state}
                                    drag={drag}
                                />
                            </Suspense>
                        );
                    }
                    const key = itemKey(item);
                    return (
                        <ViewRow
                            key={item.tabId}
                            tabId={item.tabId}
                            active={item.tabId === activeTabId}
                            dragging={state?.key === key}
                            dropBefore={
                                state != null &&
                                !state.out &&
                                !state.inFrame &&
                                state.target == null &&
                                state.before === key &&
                                state.key !== key
                            }
                            ringed={state?.target === key}
                            drag={drag}
                        />
                    );
                })}
                {dropAtEnd ? (
                    <span className="pointer-events-none absolute right-1 -bottom-px left-1 h-[2px] rounded-full bg-accent" />
                ) : null}
            </div>
            <span className="sr-only" role="status" aria-live="polite" data-testid="sidebar-folder-note">
                {note}
            </span>
            {openFolderId != null ? (
                <Suspense fallback={null}>
                    <FolderOverlay
                        asideRef={asideRef}
                        items={items}
                        activeTabId={activeTabId}
                        state={state}
                        drag={drag}
                    />
                </Suspense>
            ) : null}
        </div>
    );
}
