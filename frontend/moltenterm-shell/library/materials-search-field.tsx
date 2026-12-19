// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The search field of the Materials section (FR-MAT-018, #3003): the suite's SearchField with the labels its filters became
// before the input, and the suggestions a `#`, `agent:` or `type:` opens under it. The rules (what a word is, what is
// suggested, what a key does) are materials-search.ts; this file draws them and gives the keyboard to them.

import { X } from "lucide-react";
import { useId, useRef, useState } from "react";
import { useT } from "../i18n/i18n";
import { MoltenButton } from "../suite/button";
import { SearchField } from "../suite/fields";
import { GroupHeader } from "../suite/group-header";
import { Tag } from "../suite/labels";
import { PopoverSurface, usePopover } from "../suite/popover";
import type { Material } from "./materials-model";
import {
    chooseFilter,
    commitWords,
    EmptySearch,
    filterLabel,
    type MaterialsSearch,
    parseFilterWord,
    pendingOf,
    removeFilter,
    type SearchContext,
    searchKey,
    suggestionsFor,
} from "./materials-search";
import { suggestionHeading, SuggestionRows } from "./materials-search-parts";
import "./materials-search.css";

export type MaterialsSearchFieldProps = {
    // The materials the section holds in its scope: what the suggestions count.
    materials: Material[];
    search: MaterialsSearch;
    context: SearchContext;
    // True while the field has the focus: the word being typed is then not text yet.
    typing: boolean;
    onTyping: (typing: boolean) => void;
    onSearch: (next: MaterialsSearch) => void;
};

export function MaterialsSearchField({
    materials,
    search,
    context,
    typing,
    onTyping,
    onSearch,
}: MaterialsSearchFieldProps) {
    const t = useT();
    const listId = useId();
    const inputRef = useRef<HTMLInputElement>(null);
    const [anchor, setAnchor] = useState<HTMLElement>(null);
    const [highlighted, setHighlighted] = useState(0);
    // The word whose suggestions Escape closed: they stay closed until the word changes.
    const [dismissed, setDismissed] = useState<string>(null);
    const pending = typing ? pendingOf(search.text) : null;
    const listed =
        pending != null && dismissed !== pending.word
            ? suggestionsFor(pending, materials, search, typing, context.kindWord)
            : [];
    const open = listed.length > 0;
    const active = Math.min(highlighted, listed.length - 1);
    const popover = usePopover({ anchor, open, placement: "bottom-start", gap: 4, fit: {} });
    const labelOf = (f: MaterialsSearch["filters"][number]) => filterLabel(f, context.kindWord);

    const update = (next: MaterialsSearch) => {
        setHighlighted(0);
        setDismissed(null);
        onSearch(next);
    };

    const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
        if (e.nativeEvent.isComposing) {
            return;
        }
        const whole = pending != null ? parseFilterWord(pending.word, context) : null;
        const next = searchKey(e.key, {
            suggestions: listed.length,
            highlighted: active,
            text: search.text,
            labels: search.filters.length,
            wholeFilter: whole != null,
        });
        if (next.do === "type") {
            return;
        }
        e.preventDefault();
        e.stopPropagation();
        switch (next.do) {
            case "choose":
                update(chooseFilter(search, pending, listed[next.index].filter));
                return;
            case "commit":
                update(chooseFilter(search, pending, whole));
                return;
            case "highlight":
                setHighlighted(next.index);
                return;
            case "close":
                setDismissed(pending.word);
                return;
            case "removeLast":
                update(removeFilter(search, search.filters.length - 1));
                return;
        }
    };

    return (
        <div ref={setAnchor} className="mt-mat-search" data-testid="library-materials-search">
            <SearchField
                ref={inputRef}
                value={search.text}
                placeholder={t("library.materials.search.placeholder")}
                aria-label={t("library.materials.search.label")}
                data-testid="library-search"
                data-lib-escape={open ? "suggestions" : undefined}
                role="combobox"
                aria-expanded={open}
                aria-controls={open ? listId : undefined}
                aria-activedescendant={open && active >= 0 ? `${listId}-${active}` : undefined}
                aria-autocomplete="list"
                autoComplete="off"
                spellCheck={false}
                clearLabel={t("common.clearSearch")}
                filled={search.filters.length > 0 || search.text !== ""}
                onClear={() => {
                    update(EmptySearch);
                    inputRef.current?.focus();
                }}
                before={search.filters.map((f, i) => (
                    <Tag
                        key={`${f.kind}:${f.value}`}
                        className="mt-mat-label"
                        data-testid="library-materials-label"
                        data-kind={f.kind}
                    >
                        <span className="mt-mat-label-text">{labelOf(f)}</span>
                        <MoltenButton
                            variant="icon"
                            size="sm"
                            className="mt-mat-label-x"
                            data-tip={t("library.materials.search.removeLabel")}
                            aria-label={t("library.materials.search.removeLabelNamed", { label: labelOf(f) })}
                            data-testid="library-materials-label-remove"
                            onMouseDown={(e) => e.preventDefault()}
                            onClick={() => {
                                update(removeFilter(search, i));
                                inputRef.current?.focus();
                            }}
                        >
                            <X aria-hidden />
                        </MoltenButton>
                    </Tag>
                ))}
                onFocus={() => onTyping(true)}
                onBlur={() => {
                    onTyping(false);
                    update(commitWords(search, context, true));
                }}
                onChange={(e) => update(commitWords({ filters: search.filters, text: e.target.value }, context))}
                onKeyDown={onKeyDown}
            />
            {open ? (
                <PopoverSurface
                    handle={popover}
                    className="mt-mat-suggest"
                    id={listId}
                    role="listbox"
                    aria-label={t("library.materials.search.suggestions")}
                    data-testid="library-materials-suggestions"
                >
                    <GroupHeader form="label" role="presentation" title={suggestionHeading(pending)} />
                    <SuggestionRows
                        id={listId}
                        suggestions={listed}
                        active={active}
                        onChoose={(index) => {
                            update(chooseFilter(search, pending, listed[index].filter));
                            inputRef.current?.focus();
                        }}
                    />
                </PopoverSurface>
            ) : null}
        </div>
    );
}
