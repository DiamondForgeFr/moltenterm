// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Rows that change in place (#2724): a row with a `live` atom is drawn from what the atom says now, so a menu that stays
// open (`stays`) shows a request's progress on its row instead of closing on the click. The surface subscribes to the
// atoms of the rows it draws; a native menu, which cannot change once shown, takes each row as the atom says at the
// moment it opens.

import { globalStore } from "@/app/store/jotaiStore";
import { atom, type Atom } from "jotai";

type Read = <T>(source: Atom<T>) => T;

// The row as its atom says now: the atom's fields replace the item's own, and the row is no longer live.
export function liveItem(item: ContextMenuItem, read: Read): ContextMenuItem {
    if (item.live == null) {
        return item;
    }
    return { ...item, ...read(item.live), live: undefined };
}

// The rows of one menu level as an atom, so a level with live rows draws again when one of them changes.
export function liveItemsAtom(items: ContextMenuItem[]): Atom<ContextMenuItem[]> {
    if (!items.some((item) => item.live != null)) {
        return atom(items);
    }
    return atom((get) => items.map((item) => liveItem(item, get)));
}

// Every level of a menu as it is now, for a native menu.
export function resolveLiveItems(
    items: ContextMenuItem[],
    read: Read = (source) => globalStore.get(source)
): ContextMenuItem[] {
    return (items ?? []).map((item) => {
        const now = liveItem(item, read);
        return now.submenu ? { ...now, submenu: resolveLiveItems(now.submenu, read) } : now;
    });
}
