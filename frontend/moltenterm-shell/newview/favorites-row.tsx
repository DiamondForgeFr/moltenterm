// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The favourites row on top of the new view chooser (FR-SHELL-089, DS-SHELL-128): 2 to 4 equal, flat choices, the
// selected one in the accent, each with its direct shortcut.

import { cn, makeIconClass } from "@/util/util";
import type React from "react";
import { useT } from "../i18n/i18n";
import type { PaletteEntry } from "../palette/palette-model";
import { OptionTile } from "../suite/option-tile";

type FavoritesRowProps = {
    favorites: PaletteEntry[];
    // Each favourite's direct shortcut as shown ("⌥⌘1"), by position.
    keys: string[];
    // -1: the selection is in the list below.
    selected: number;
    // The favourite the selected row of the list opens (#2312): the Web page one while the web row is selected. It shows
    // as selected, since Enter opens that kind of panel.
    target?: number;
    onHover: (index: number) => void;
    onOpen: (entry: PaletteEntry) => void;
};

export function FavoritesRow({ favorites, keys, selected, target = -1, onHover, onOpen }: FavoritesRowProps) {
    const t = useT();
    if (!favorites?.length) {
        return null;
    }
    return (
        <div
            role="listbox"
            aria-label={t("newView.favoritesAria")}
            data-testid="new-view-favorites"
            className="grid gap-2 px-3.5 pt-3 pb-2.5"
            style={{ gridTemplateColumns: `repeat(${favorites.length}, minmax(0, 1fr))` }}
        >
            {favorites.map((entry, i) => {
                const on = i === selected || i === target;
                return (
                    <OptionTile
                        key={entry.id}
                        as="div"
                        role="option"
                        selected={on}
                        face="card"
                        data-testid="new-view-favorite"
                        data-favorite={entry.id}
                        data-target={i === target ? "" : undefined}
                        data-mt-shortcut={keys[i] ? "new-view-favorite" : undefined}
                        data-mt-shortcut-n={keys[i] ? i + 1 : undefined}
                        onMouseMove={() => onHover(i)}
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => onOpen(entry)}
                        data-tip={entry.label}
                        className="min-w-0 flex-col justify-start gap-1.5 px-2 pt-3 pb-2"
                    >
                        <i
                            className={cn(
                                makeIconClass(entry.icon, true, { defaultIcon: "browser" }),
                                "text-15",
                                on ? "text-accent" : entry.color && "molten-glyph-tone"
                            )}
                            style={
                                !on && entry.color
                                    ? ({ "--mt-glyph-color": entry.color } as React.CSSProperties)
                                    : undefined
                            }
                        />
                        <span className="max-w-full truncate text-13">{entry.label}</span>
                        {keys[i] ? <span className="font-mono text-11 text-muted">{keys[i]}</span> : null}
                    </OptionTile>
                );
            })}
        </div>
    );
}
