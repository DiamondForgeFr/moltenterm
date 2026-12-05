// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The suite's empty line (#2646): the muted line a list, a block or a menu shows in place of its rows when it has none
// ("No bookmarks yet", "Nothing to show"). The bigger empty state with an icon and a way out is EmptyState; this is the
// line inside a place that stays drawn.

import type { HTMLAttributes } from "react";
import { BlockRows, joinClasses } from "./suite";
import "./suite-surfaces.css";

export type EmptyLineSize = "sm" | "md";

// none: the line sits in a room that pads itself. sm, md, lg: the padding of a list, a menu and a panel. block: the
// padding of a block's rows.
export type EmptyLinePad = "none" | "sm" | "md" | "lg" | "block";

export type EmptyLineProps = HTMLAttributes<HTMLElement> & {
    as?: "div" | "p" | "span" | "li";
    size?: EmptyLineSize;
    pad?: EmptyLinePad;
    // Reads over the lines of a block, whose text sits on an 18 px line.
    loose?: boolean;
};

export function EmptyLine({ as: Tag = "div", size = "md", pad = "none", loose, className, ...rest }: EmptyLineProps) {
    return (
        <Tag
            {...rest}
            className={joinClasses("df-empty-line", className)}
            data-size={size}
            data-pad={pad === "none" ? undefined : pad}
            data-loose={loose ? "" : undefined}
        />
    );
}

export type BlockEmptyProps = Omit<EmptyLineProps, "pad" | "loose">;

// What a block holds when it has nothing to list (#2831): its empty line, in rows of its own. Under the block's line it
// stands as far from the chip and the tile above as from the bottom border below, whatever the surface's own pad
// (suite-surfaces.css, --df-block-empty-room), so every empty block of the app reads the same. A block's empty text is
// this, never a BlockRows that holds an EmptyLine by hand (section-recipes.test.ts).
export function BlockEmpty(props: BlockEmptyProps) {
    return (
        <BlockRows data-empty="">
            <EmptyLine {...props} pad="block" loose />
        </BlockRows>
    );
}
