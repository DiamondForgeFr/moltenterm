// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The suite's pane overlay (#2646): the layer that covers one pane (its host is positioned) with a page of its own, a
// dimmed ground under a card, or a light veil over what stays in sight. Every pane's cover goes through it, so the
// grounds and the scrims are one theme's, never a pane's.

import type { ComponentPropsWithRef, CSSProperties } from "react";
import { joinClasses } from "./suite";
import "./suite-surfaces.css";

// page: covers the pane with its ground (the pane's content is replaced). dim: dims the pane and centres a card on it.
// veil: a light scrim over what stays in sight. clear: no fill, a layer that holds others (a drawer and its scrim).
export type PaneOverlayTone = "page" | "dim" | "veil" | "clear";

export type PaneOverlayProps = Omit<ComponentPropsWithRef<"div">, "style"> & {
    tone?: PaneOverlayTone;
    // Its place in the pane's stack: above the pane's own layers (the page, the annotation layer) by this much.
    level?: number;
    style?: CSSProperties;
};

export function PaneOverlay({ tone = "page", level, className, style, children, ...rest }: PaneOverlayProps) {
    return (
        <div
            {...rest}
            className={joinClasses("df-pane-overlay", className)}
            data-tone={tone}
            style={level == null ? style : { zIndex: level, ...style }}
        >
            {children}
        </div>
    );
}
