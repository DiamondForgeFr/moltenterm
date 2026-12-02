// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The suite's group header (#2656): the head of a group of rows, as the Sessions table and Brokk's panels draw it. A mark
// (a colour, an icon), the group's name, how many it holds, a word when it is the group of the place the user is in, and
// what can be done with the whole group. The count is the suite's Tag in a table, and a plain number among small caps.
// The band form (#2694) is the head of a group of rows across its block, as a table's group row: the name and the count in
// the label's capitals on the rows' text column, and the group's own action on the right. Every word comes from the caller.

import type { CSSProperties, HTMLAttributes, ReactNode } from "react";
import { Tag } from "./labels";
import { joinClasses } from "./suite";
import "./suite-surfaces.css";

// row: a line of a table, the name in the primary text. label: the small caps that open a list of cards, in the muted text.
// band: the small caps on a raised band across the block, flush with its edges like BlockRows, above the rows it heads.
export type GroupHeaderForm = "row" | "label" | "band";

export type GroupHeaderProps = Omit<HTMLAttributes<HTMLDivElement>, "title"> & {
    form?: GroupHeaderForm;
    // Before the name: a GroupSwatch, an icon. The band has none.
    mark?: ReactNode;
    // The name. A string is truncated on one line; a node (a link to the place) is laid out as it is.
    title: ReactNode;
    // How many rows the group holds, or what the group counts in words ("2 slots of 2", #2769).
    count?: number | string;
    // The word the header wears when the group is where the user is ("This workspace").
    current?: string;
    // What can be done with the whole group, after everything else; it places itself (ml-auto).
    actions?: ReactNode;
    // The band's rows start where this much of the block's width is: the column their text stands on (--df-row-inset), 16
    // px by default (a FactRow), 38 px for the rows of a run (RunRow, after its state mark).
    inset?: number | string;
    // The first band of a block starts where the block's rows would, flush under its line; a later one has a gap above.
    first?: boolean;
};

export function GroupHeader({
    form = "row",
    mark,
    title,
    count,
    current,
    actions,
    inset,
    first,
    className,
    style,
    ...rest
}: GroupHeaderProps) {
    const band = form === "band";
    const placed =
        inset == null
            ? style
            : ({ ...style, "--df-row-inset": typeof inset === "number" ? `${inset}px` : inset } as CSSProperties);
    return (
        <div
            {...rest}
            className={joinClasses("df-group-header", className)}
            style={placed}
            data-form={form}
            data-first={band && first ? "" : undefined}
        >
            {band ? null : mark}
            {band ? (
                <span className="df-group-title">
                    {title}
                    {count == null ? null : <span className="df-group-count">{` · ${count}`}</span>}
                </span>
            ) : typeof title === "string" ? (
                <span className="df-group-title">{title}</span>
            ) : (
                title
            )}
            {band || count == null ? null : form === "row" ? (
                <Tag>{count}</Tag>
            ) : (
                <span className="df-group-count">{count}</span>
            )}
            {current ? <Tag>{current}</Tag> : null}
            {band && actions != null ? <span className="df-group-actions">{actions}</span> : actions}
        </div>
    );
}

// The colour of a group's place, as a small square before its name.
export function GroupSwatch({ color }: { color: string }) {
    return <span className="df-group-swatch" style={{ background: color }} aria-hidden="true" />;
}
