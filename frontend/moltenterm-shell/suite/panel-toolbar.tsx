// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The suite's panel toolbar (#2656): the bar under a panel's own header, on its own line. A note about the panel, a filter
// of chips, a status that wraps, a count and its refresh are all this one frame: its room, its line under it and its type
// size. What it holds and its text colour are the caller's, so the bar tells nothing about the app.

import type { HTMLAttributes } from "react";
import { joinClasses } from "./suite";
import "./suite-surfaces.css";

// line: the items on one line. wrap: a status that wraps by words, a line apart. chips: a row of chips that wraps by chips.
export type PanelToolbarLayout = "line" | "wrap" | "chips";

// The bar's height above and below its items: 4, 6 or 8 px.
export type PanelToolbarDensity = "tight" | "snug" | "roomy";

// plain: the panel's own ground. well: sunk into it, for a group's head. note: sunk deeper, with a fainter line and the
// secondary text, for what a panel says about itself.
export type PanelToolbarTone = "plain" | "well" | "note";

// The type size of what it holds: meta is the small size, desc the one of a description. Left out, the bar keeps the
// size it is in.
export type PanelToolbarSize = "meta" | "desc";

export type PanelToolbarProps = HTMLAttributes<HTMLDivElement> & {
    layout?: PanelToolbarLayout;
    density?: PanelToolbarDensity;
    tone?: PanelToolbarTone;
    size?: PanelToolbarSize;
};

export function PanelToolbar({
    layout = "line",
    density = "snug",
    tone = "plain",
    size,
    className,
    children,
    ...rest
}: PanelToolbarProps) {
    return (
        <div
            {...rest}
            className={joinClasses("df-panel-toolbar", className)}
            data-layout={layout}
            data-density={density}
            data-tone={tone}
            data-size={size}
        >
            {children}
        </div>
    );
}
