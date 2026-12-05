// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The top row of the sidebar (FR-SHELL-080): the views pinned everywhere, the same blocks in every workspace.

import { atoms } from "@/app/store/global";
import { useWaveEnv } from "@/app/waveenv/waveenv";
import { cn, fireAndForget } from "@/util/util";
import { useAtomValue } from "jotai";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { faviconsAtom, requestFavicons } from "../favicon/favicon-store";
import { useT } from "../i18n/i18n";
import { PourLight } from "../panel-motion/view-pour";
import {
    isAgentWorking,
    TileAgentMark,
    useTabUrgentAgent,
    withWorkingTitle,
    WorkingLight,
} from "../panel-motion/working-light";
import { useTabIdentity } from "../tab-identity-ui";
import { panelSideClass, useFreshClass, usePanelDrag, usePanelZone } from "./panel-view-zones";
import { PrDots, useCountsMotion, usePilotageBlock, usePrCountsSummary, useWorkspacePrCounts } from "./pr-counts";
import { hasPrCounts, PrCounts } from "./pr-counts-model";
import {
    followedTopRowBlock,
    pinNameFollowsPage,
    pinSiteOrigins,
    topRowBlocks,
    TopRowIconWidth,
    topRowLineFit,
    topRowLines,
    topRowShowsName,
    type TopRowBlock as TopRowBlockFacts,
    type TopRowLineFit,
} from "./sidebar-blocks";
import { keyProps, sidebarDragAtom, startBlockDrag, takeDragClick, useGlide, zoneProps } from "./sidebar-drag";
import { dropSideClass, useZone } from "./sidebar-tiles";
import { SidebarEnv } from "./view-actions";
import { pageNameAtom, ViewGlyph, viewGlyphAtom } from "./view-glyph";
import { viewMenuItems, ViewMenuTarget } from "./view-menu";
import { readViewIcon } from "./view-menu-model";
import { ViewPins } from "./view-pins-store";

// The top row (FR-SHELL-080): the views pinned everywhere, the same blocks in every workspace; each opens this
// workspace's own instance, on its project. Nothing pinned everywhere: the row takes no room, except as a drop target
// while a view is dragged (FR-SHELL-081). Its blocks reorder by drag, the same in every workspace.
export function TopRow({ instances, activeTabId }: { instances: Record<string, string>; activeTabId: string }) {
    const t = useT();
    const pins = useAtomValue(ViewPins.getInstance().globalPinsAtom);
    const workspaceId = useAtomValue(atoms.workspace)?.oid ?? "";
    const counts = useWorkspacePrCounts();
    // A view not yet opened in this workspace shows what its configuration names, as it will open.
    const pilotagePin = usePilotageBlock(
        pins.map((pin) => ({
            key: pin.id,
            tabId: instances[pin.id] ?? "",
            configViews: (pin.config?.panes ?? []).map((pane) => (pane?.view as string) ?? ""),
        }))
    );
    const ref = useRef<HTMLDivElement>(null);
    const { target: dragTarget, over: dragOver } = useZone("top");
    const panel = usePanelZone("top");
    const target = dragTarget || panel.active;
    const over = dragOver || panel.over;
    const width = useRowWidth(ref, pins.length > 0 || !!target);
    useGlide(ref, pins.map((p) => p.id).join(" "));
    // A block of one page wears its site's icon, the page the pin saved (#1962): the icons of those sites are asked for.
    const favicons = useAtomValue(faviconsAtom);
    const pinOrigins = pins.flatMap(pinSiteOrigins).join(" ");
    useEffect(() => requestFavicons(pinOrigins === "" ? [] : pinOrigins.split(" ")), [pinOrigins]);
    if (pins.length === 0 && !target) {
        return null;
    }
    // Lines of up to four, each laid out on its own (#1651): a line too narrow for names keeps its active block's name
    // and shrinks the others to their icon, so the row never grows a line to fit names.
    return (
        <div
            ref={ref}
            className={cn(
                "mt-sb-zone flex shrink-0 flex-col gap-1.5",
                target && "is-target",
                over && "is-over",
                panel.active && "is-panel",
                pins.length === 0 && "mt-sb-zone-empty"
            )}
            aria-label={t("sidebar.pins.topRowLabel")}
            data-testid="sidebar-top-row"
            data-cap={panel.active ? panel.caption : t("sidebar.views.captionEverywhere")}
            {...zoneProps("top")}
        >
            {topRowLines(topRowBlocks(pins, instances, favicons)).map((line) => {
                const fit = topRowLineFit(width, line.length);
                const isActive = (block: TopRowBlockFacts) => !!block.tabId && block.tabId === activeTabId;
                const hasActive = line.some(isActive);
                return (
                    <div key={line[0].pin.id} className="flex min-w-0 gap-1.5" data-testid="sidebar-top-line">
                        {line.map((block) => (
                            <TopRowBlock
                                key={block.pin.id}
                                block={block}
                                active={isActive(block)}
                                fit={fit}
                                iconOnlyFixed={fit === "narrow" && hasActive}
                                counts={block.pin.id === pilotagePin ? counts : undefined}
                                motionKey={`top:${block.pin.id}:${workspaceId}`}
                            />
                        ))}
                    </div>
                );
            })}
        </div>
    );
}

function useRowWidth(ref: React.RefObject<HTMLElement>, shown: boolean): number {
    const [width, setWidth] = useState(0);
    useLayoutEffect(() => {
        const el = ref.current;
        if (el == null) {
            return;
        }
        setWidth(el.clientWidth);
        if (typeof ResizeObserver === "undefined") {
            return;
        }
        const observer = new ResizeObserver(() => setWidth(el.clientWidth));
        observer.observe(el);
        return () => observer.disconnect();
    }, [shown]);
    return width;
}

function TopRowBlock({
    block,
    active,
    fit,
    iconOnlyFixed,
    counts,
    motionKey,
}: {
    block: TopRowBlockFacts;
    active: boolean;
    fit: TopRowLineFit;
    iconOnlyFixed: boolean;
    counts?: PrCounts;
    motionKey: string;
}) {
    const follows = pinNameFollowsPage(block.pin.name, block.pin.config, block.pin.namekey);
    const pageName = useAtomValue(pageNameAtom(follows ? block.tabId : ""));
    const liveGlyph = useAtomValue(viewGlyphAtom(follows ? block.tabId : ""));
    const { pin, tabId, glyph, name } = followedTopRowBlock(block, pageName, liveGlyph);
    const showsName = topRowShowsName(fit, active);
    const stacked = showsName && fit !== "beside";
    const t = useT();
    const hasCounts = hasPrCounts(counts);
    const { fresh } = useCountsMotion(motionKey, hasCounts);
    const summary = usePrCountsSummary(counts);
    const env = useWaveEnv<SidebarEnv>();
    const pins = ViewPins.getInstance();
    const drag = useAtomValue(sidebarDragAtom);
    const panelDrag = usePanelDrag();
    const freshClass = useFreshClass(tabId);
    const modified = useAtomValue(pins.modifiedAtom(tabId));
    const agent = useTabUrgentAgent(tabId);
    const baseTitle = t(modified && tabId ? "sidebar.pins.topModifiedTitle" : "sidebar.pins.topTitle", { name });
    const title = withWorkingTitle(summary ? `${baseTitle}\n${summary}` : baseTitle, agent);
    const onContextMenu = (e: React.MouseEvent) => {
        e.preventDefault();
        e.stopPropagation();
        const target: ViewMenuTarget = {
            ref: { tabId: tabId || undefined, pinId: pin.id },
            state: "everywhere",
            modified: !!tabId && modified,
            name,
            icon: readViewIcon(pin.icon),
            active,
        };
        env.showContextMenu(viewMenuItems(target, { env, at: { x: e.clientX, y: e.clientY } }, t), e);
    };
    return (
        <button
            type="button"
            className={cn(
                "relative flex min-w-0 cursor-pointer items-center justify-center rounded-6 px-1 text-primary transition-colors duration-120 ease-mt",
                fit === "beside" ? "h-[34px]" : "h-[44px]",
                active ? "mt-sb-selected bg-veil/20" : "bg-veil/[0.07] hover:bg-veil/[0.14]",
                // The dots' column sits on the right: the glyph keeps clear of it, still centred.
                hasCounts && "px-[10px]",
                // A name keeps clear of the corner column on both sides, so the icon and name stay centred (#1651):
                // beside the icon when the block is wide, under it as on tiles otherwise.
                showsName && (stacked ? "flex-col gap-[3px] px-1" : "gap-1.5 px-3"),
                drag?.kind === "top" && drag.id === pin.id && "mt-sb-dragged",
                dropSideClass(drag, "top", pin.id),
                panelSideClass(panelDrag, "top", pin.id),
                freshClass
            )}
            aria-label={summary ? `${name}, ${summary}` : name}
            aria-current={active ? "page" : undefined}
            data-tip={title}
            style={{ flex: iconOnlyFixed && !showsName ? `0 0 ${TopRowIconWidth}px` : "1 1 0" }}
            data-testid="sidebar-top-block"
            data-fit={fit}
            data-pin-id={pin.id}
            data-tab-id={tabId || undefined}
            {...keyProps(pin.id)}
            onMouseDown={(e) => startBlockDrag(e, "top", pin.id, name)}
            onClick={() => {
                if (takeDragClick(pin.id)) {
                    return;
                }
                fireAndForget(() => pins.openGlobalPin(pin.id, tabId));
            }}
            onContextMenu={onContextMenu}
        >
            {/* The glyph is clipped on its own: the block lets its corner column show, glows included (#1283). */}
            <ViewGlyph icons={glyph} small={glyph.length > 1} className="max-w-full overflow-hidden" />
            {showsName ? (
                <span
                    className={cn("min-w-0 truncate leading-none", stacked ? "max-w-full text-11" : "text-12")}
                    data-testid="sidebar-top-name"
                    aria-hidden
                >
                    {name}
                </span>
            ) : null}
            <span className="mt-sb-corner is-small" data-testid="sidebar-corner">
                {modified && tabId ? <span className="mt-sb-modpip" data-testid="sidebar-modpip" aria-hidden /> : null}
                {!modified && tabId ? <TopRowAgentMark tabId={tabId} /> : null}
                {hasCounts ? <PrDots counts={counts} motionKey={motionKey} calm={!fresh} small /> : null}
            </span>
            <WorkingLight on={isAgentWorking(agent)} />
            <PourLight active={active} />
        </button>
    );
}

// The agent running in this workspace's instance of a view pinned everywhere: a corner mark, as on tiles, so the
// block's icon stays the same in every workspace (#1270).
function TopRowAgentMark({ tabId }: { tabId: string }) {
    const identity = useTabIdentity(tabId, "");
    return <TileAgentMark info={identity.agent} />;
}
