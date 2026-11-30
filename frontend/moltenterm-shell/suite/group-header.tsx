// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The suite's group header (#2656): the head of a group of rows, as the Sessions table and Brokk's panels draw it. A mark
// (a colour, an icon), the group's name, how many it holds, a word when it is the group of the place the user is in, and
// what can be done with the whole group. The count is the suite's Tag in a table, and a plain number among small caps.
// Every word comes from the caller.

import type { HTMLAttributes, ReactNode } from "react";
import { Tag } from "./labels";
import { joinClasses } from "./suite";
import "./suite-surfaces.css";

// row: a line of a table, the name in the primary text. label: the small caps that open a list of cards, in the muted text.
export type GroupHeaderForm = "row" | "label";

export type GroupHeaderProps = Omit<HTMLAttributes<HTMLDivElement>, "title"> & {
    form?: GroupHeaderForm;
    // Before the name: a GroupSwatch, an icon.
    mark?: ReactNode;
    // The name. A string is truncated on one line; a node (a link to the place) is laid out as it is.
    title: ReactNode;
    // How many rows the group holds.
    count?: number;
    // The word the header wears when the group is where the user is ("This workspace").
    current?: string;
    // What can be done with the whole group, after everything else; it places itself (ml-auto).
    actions?: ReactNode;
};

export function GroupHeader({
    form = "row",
    mark,
    title,
    count,
    current,
    actions,
    className,
    ...rest
}: GroupHeaderProps) {
    return (
        <div {...rest} className={joinClasses("df-group-header", className)} data-form={form}>
            {mark}
            {typeof title === "string" ? <span className="df-group-title">{title}</span> : title}
            {count == null ? null : form === "row" ? (
                <Tag>{count}</Tag>
            ) : (
                <span className="df-group-count">{count}</span>
            )}
            {current ? <Tag>{current}</Tag> : null}
            {actions}
        </div>
    );
}

// The colour of a group's place, as a small square before its name.
export function GroupSwatch({ color }: { color: string }) {
    return <span className="df-group-swatch" style={{ background: color }} aria-hidden="true" />;
}
