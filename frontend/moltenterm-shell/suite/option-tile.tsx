// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The suite's option tile (#2656): one tile of an exclusive set, a shape, an emblem, an image, a favourite. It holds its
// content and says which one is chosen: the chosen tile carries the selected liseré over a faint accent wash, as every
// selected sibling does (DS-SHELL-156), and never an edge of its own colour. The tile's size, its layout and what it draws
// are the caller's; the kit's tile only fills and lines itself.

import type { ButtonHTMLAttributes, ElementType } from "react";
import { joinClasses } from "./suite";
import "./suite-surfaces.css";

// bare: no edge until it is chosen. line: an edge at rest. card: an edge and the surface's fill, in the panel's radius.
export type OptionTileFace = "bare" | "line" | "card";

// What the tile is to assistive technologies, and so which state it carries: a radio is checked, an option is selected, a
// button is pressed, an img (a tile that only shows what is in use) carries none.
export type OptionTileRole = "radio" | "option" | "button" | "img";

export type OptionTileProps = Omit<ButtonHTMLAttributes<HTMLElement>, "role"> & {
    selected: boolean;
    face?: OptionTileFace;
    role?: OptionTileRole;
    // A tile that must not take focus (a listbox whose focus stays in its field) is a div, one that only shows is a span.
    as?: "button" | "div" | "span";
};

function stateOf(role: OptionTileRole, selected: boolean): Record<string, boolean> {
    if (role === "radio") {
        return { "aria-checked": selected };
    }
    if (role === "option") {
        return { "aria-selected": selected };
    }
    return role === "button" ? { "aria-pressed": selected } : {};
}

export function OptionTile({
    selected,
    face = "bare",
    role = "radio",
    as = "button",
    className,
    children,
    ...rest
}: OptionTileProps) {
    const Element: ElementType = as;
    return (
        <Element
            type={as === "button" ? "button" : undefined}
            role={role === "button" ? undefined : role}
            {...stateOf(role, selected)}
            {...rest}
            className={joinClasses("df-option-tile", className)}
            data-face={face}
            data-selected={selected ? "" : undefined}
        >
            {children}
        </Element>
    );
}
