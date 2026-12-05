// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The suite's select frame (MenuSelectField) on the app menu, anchored under the button (#2688, moved here from the agent
// accounts for #2752): every MoltenTerm choice drawn as the suite's select, whose rows are app menu items.

import { ContextMenuModel } from "@/app/store/contextmenu";
import { useState } from "react";
import { MenuSelectField, MenuSelectFieldProps } from "../suite/fields";
import { anchoredMenuEvent, buttonMenuAnchor } from "./menu-anchor";

export type MenuSelectProps = Omit<MenuSelectFieldProps, "open" | "onClick" | "children"> & {
    items: () => ContextMenuItem[];
    children: React.ReactNode;
};

export function MenuSelect({ items, children, ...rest }: MenuSelectProps) {
    const [open, setOpen] = useState(false);
    const onClick = (e: React.MouseEvent<HTMLButtonElement>) => {
        setOpen(true);
        ContextMenuModel.getInstance().showContextMenu(
            items(),
            anchoredMenuEvent(e, buttonMenuAnchor(e.currentTarget)),
            { onClose: () => setOpen(false) }
        );
    };
    return (
        <MenuSelectField {...rest} open={open} onClick={onClick}>
            {children}
        </MenuSelectField>
    );
}
