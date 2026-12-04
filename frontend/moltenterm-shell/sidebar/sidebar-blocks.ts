// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// A workspace's blocks as its sidebar shows them (FR-SHELL-080, FR-SHELL-088, #1307): the top row, the views pinned
// everywhere in the pins' order with the pin's name and glyph (identical in every workspace, #1270), then the
// workspace's tiles in its order. The sidebar and the library's workspace cards both read it, so they cannot drift.
// The pins' names and glyphs come from the pins, never from a workspace's instance: an instance takes a rename or an
// "Update the pinned view" (#1272) only when it is next opened. The one exception is a pin of one web page named after
// its page (#2817): the sidebar's block shows the page this workspace's instance holds now (followedTopRowBlock).

import type { SiteIcon } from "../favicon/favicon-store";
import { isPageView } from "../favicon/site";
import { faviconGlyphOf, siteViewIcon, viewSiteOrigins } from "../favicon/site-glyph";
import { panelViewName, type PanelMeta } from "../tab-identity";
import type { SidebarTabSplit } from "./sidebar-model";
import {
    configPaneIcons,
    configPaneMetas,
    readSiteIconChoice,
    viewGlyphIcons,
    type GlyphIcon,
} from "./view-menu-model";
import type { GlobalPin, PinConfig } from "./view-pins-model";

// The top row's lines (FR-SHELL-080, #1651): up to four blocks a line, a 6 px gutter. A line whose blocks each get at
// least 88 px shows each name beside its icon; at least 52 px, under it, as tiles do (four views at the default
// sidebar width); narrower, only its active block keeps its name, the others show their icon.
export const TopRowPerLine = 4;
export const TopRowGap = 6;
export const TopRowBesideMinWidth = 88;
export const TopRowStackedMinWidth = 52;
// An inactive block of a line too narrow for names: the width of its icon, as the row's blocks were before #1651.
export const TopRowIconWidth = 40;

// tabId: this workspace's instance of the pin, "" when the workspace never opened it.
export type TopRowBlock = { pin: GlobalPin; tabId: string; name: string; glyph: GlyphIcon[] };

export type WorkspaceBlocks = { top: TopRowBlock[]; tiles: string[] };

// A top-row block's glyph: its pin's icon, else the icon of its site when the pin's configuration is only one site
// (#1962: the page saved in the pin, so the row is the same in every workspace whatever a workspace's instance shows),
// else the pin's configuration. icons: the sites' icons known to the window.
export function pinGlyph(pin: GlobalPin, icons?: Record<string, SiteIcon>): GlyphIcon[] {
    const site = pin.icon == null || pin.icon === "" ? siteViewIcon(configPaneMetas(pin.config), icons) : null;
    return viewGlyphIcons(pin.icon, site != null ? [site] : configPaneIcons(pin.config), (origin) =>
        faviconGlyphOf(origin, icons)
    );
}

// The origins a pin's glyph draws, for the window to ask for: the site chosen for it, else the site its page is.
export function pinSiteOrigins(pin: GlobalPin): string[] {
    const chosen = readSiteIconChoice(pin.icon);
    return chosen !== "" ? [chosen] : viewSiteOrigins(configPaneMetas(pin.config));
}

export function topRowBlocks(
    pins: readonly GlobalPin[],
    instances: Record<string, string>,
    icons?: Record<string, SiteIcon>
): TopRowBlock[] {
    return (pins ?? []).map((pin) => ({
        pin,
        tabId: instances?.[pin.id] ?? "",
        name: pin.name,
        glyph: pinGlyph(pin, icons),
    }));
}

export function topRowLines<T>(blocks: readonly T[]): T[][] {
    const lines: T[][] = [];
    for (let i = 0; i < (blocks?.length ?? 0); i += TopRowPerLine) {
        lines.push(blocks.slice(i, i + TopRowPerLine));
    }
    return lines;
}

export type TopRowLineFit = "beside" | "stacked" | "narrow";

// How a line of `count` blocks shows names in a row `width` px wide. Not yet measured, beside.
export function topRowLineFit(width: number, count: number): TopRowLineFit {
    if (!(width > 0) || !(count > 0)) {
        return "beside";
    }
    const each = (width - TopRowGap * (count - 1)) / count;
    if (each >= TopRowBesideMinWidth) {
        return "beside";
    }
    return each >= TopRowStackedMinWidth ? "stacked" : "narrow";
}

// A block shows its name unless its line is narrow and it is not the line's active block: that one keeps its name
// and takes the room the others free; they keep the name in their tooltip and accessible name.
export function topRowShowsName(fit: TopRowLineFit, active: boolean): boolean {
    return fit !== "narrow" || active;
}

// A pinned view of one web page whose name is the one its page gave it when it was pinned, not one the developer typed
// (#2817): it is named after the page it shows now, as a view that is not pinned is. The pin keeps its own address
// (what the view opens at and goes back to); only the name and the icon follow the page. A name typed by hand, or a
// seeded name, stays.
export function pinNameFollowsPage(name: string, config: PinConfig, namekey?: string): boolean {
    if (namekey || !name) {
        return false;
    }
    const panes = configPaneMetas(config);
    if (panes.length !== 1 || !isPageView(panes[0]?.view ?? "")) {
        return false;
    }
    return name === panelViewName(panes[0] as PanelMeta);
}

// The name a followed page shows (#2817): the page's own once it is there; while a new page loads, the name shown
// before stays, as the view's icon does (#1962).
export function heldPageName(before: string, current: string, loading: boolean): string {
    if (loading && before) {
        return before;
    }
    return current ?? "";
}

// A top-row block whose pin follows its page (#2817) shows this workspace's instance: the page's name, and the glyph
// the instance draws (its site's icon, or the icon chosen for the pin). An instance that shows no page yet (never
// opened here, or its panel still to be made) keeps the pin's own name and glyph.
export function followedTopRowBlock(block: TopRowBlock, pageName: string, liveGlyph: GlyphIcon[]): TopRowBlock {
    if (!block?.tabId || !pageName || !pinNameFollowsPage(block.pin?.name, block.pin?.config, block.pin?.namekey)) {
        return block;
    }
    return { ...block, name: pageName, glyph: liveGlyph?.length > 0 ? liveGlyph : block.glyph };
}

export function workspaceBlocks(pins: readonly GlobalPin[], split: SidebarTabSplit): WorkspaceBlocks {
    return { top: topRowBlocks(pins, split?.everywhere ?? {}), tiles: split?.tiles ?? [] };
}
