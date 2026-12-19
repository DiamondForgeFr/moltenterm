// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The keywords of a material, edited in place (FR-MAT-020 AC5): each one has a remove control, "Add" opens a small field in
// place of the control, Enter adds the keyword, Escape cancels, and the keywords already used in the project are proposed
// as the developer types. The component draws and handles the keys; what an edit does (the registry call, its failure) is
// the caller's, through onAdd and onRemove, so the viewer's information column mounts it as it is.

import { Plus, X } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { useT } from "../i18n/i18n";
import { MoltenButton } from "../suite/button";
import { TextField } from "../suite/fields";
import { GroupHeader } from "../suite/group-header";
import { Tag } from "../suite/labels";
import { PopoverSurface, usePopover } from "../suite/popover";
import "./material-info.css";
import {
    type KeywordCount,
    keywordKey,
    keywordRefusal,
    keywordSuggestions,
    MaterialKeywordMaxLength,
    MaterialMaxKeywords,
} from "./materials-metadata";

export type MaterialKeywordsProps = {
    keywords: string[];
    // The keywords the project's materials use, the most used first: what the field proposes.
    known: KeywordCount[];
    // Each resolves when the registry has answered, and rejects when it has not: the field then keeps what was typed.
    onAdd: (keyword: string) => Promise<void> | void;
    onRemove: (keyword: string) => Promise<void> | void;
};

export function MaterialKeywords({ keywords, known, onAdd, onRemove }: MaterialKeywordsProps) {
    const t = useT();
    const [adding, setAdding] = useState(false);
    const full = (keywords ?? []).length >= MaterialMaxKeywords;
    useEffect(() => {
        if (full) {
            setAdding(false);
        }
    }, [full]);
    return (
        <span className="mt-mat-kw" data-testid="material-keywords">
            {(keywords ?? []).map((keyword) => (
                <Tag key={keyword} className="mt-mat-kw-tag" data-testid="material-keyword">
                    <span className="mt-mat-kw-text">{keyword}</span>
                    <MoltenButton
                        variant="icon"
                        size="sm"
                        className="mt-mat-kw-x"
                        data-tip={t("library.materials.info.keywords.remove")}
                        aria-label={t("library.materials.info.keywords.removeNamed", { keyword })}
                        onClick={() => void onRemove(keyword)}
                    >
                        <X aria-hidden />
                    </MoltenButton>
                </Tag>
            ))}
            {adding ? (
                <KeywordField
                    keywords={keywords ?? []}
                    known={known ?? []}
                    onAdd={onAdd}
                    onClose={() => setAdding(false)}
                />
            ) : (
                <MoltenButton
                    variant="ghost"
                    size="sm"
                    className="mt-mat-kw-add"
                    disabled={full}
                    data-tip={
                        full ? t("library.materials.info.keywords.full", { max: MaterialMaxKeywords }) : undefined
                    }
                    data-testid="material-keyword-add"
                    onClick={() => setAdding(true)}
                >
                    <Plus aria-hidden />
                    {t("library.materials.info.keywords.add")}
                </MoltenButton>
            )}
        </span>
    );
}

type KeywordFieldProps = {
    keywords: string[];
    known: KeywordCount[];
    onAdd: (keyword: string) => Promise<void> | void;
    onClose: () => void;
};

function KeywordField({ keywords, known, onAdd, onClose }: KeywordFieldProps) {
    const t = useT();
    const listId = useId();
    const [typed, setTyped] = useState("");
    const [highlighted, setHighlighted] = useState(-1);
    const [anchor, setAnchor] = useState<HTMLElement>(null);
    const busy = useRef(false);
    const suggestions = keywordSuggestions(known, typed, keywords);
    const proposing = suggestions.length > 0;
    const popover = usePopover({ anchor, open: proposing, placement: "bottom-start", gap: 4, fit: {} });

    async function add(keyword: string) {
        if (busy.current) {
            return;
        }
        const refusal = keywordRefusal(keywords, keyword);
        if (refusal === "empty" || refusal === "present" || refusal === "full") {
            onClose();
            return;
        }
        busy.current = true;
        try {
            await onAdd(keyword);
            setTyped("");
            setHighlighted(-1);
        } catch {
            // The caller said why; what was typed stays, to be tried again or cancelled.
        } finally {
            busy.current = false;
        }
    }

    function onKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
        if (e.nativeEvent.isComposing) {
            return;
        }
        const next = keywordKey(e.key, typed, suggestions, highlighted);
        if (next.do === "type") {
            return;
        }
        e.preventDefault();
        e.stopPropagation();
        if (next.do === "cancel") {
            onClose();
        } else if (next.do === "highlight") {
            setHighlighted(next.index);
        } else {
            void add(next.keyword);
        }
    }

    return (
        <span className="mt-mat-kw-field" ref={setAnchor}>
            <TextField
                autoFocus
                value={typed}
                maxLength={MaterialKeywordMaxLength * 2}
                className="mt-mat-kw-input"
                placeholder={t("library.materials.info.keywords.placeholder")}
                aria-label={t("library.materials.info.keywords.input")}
                role="combobox"
                aria-expanded={proposing}
                aria-controls={proposing ? listId : undefined}
                aria-activedescendant={proposing && highlighted >= 0 ? `${listId}-${highlighted}` : undefined}
                aria-autocomplete="list"
                autoComplete="off"
                spellCheck={false}
                data-testid="material-keyword-input"
                onChange={(e) => {
                    setTyped(e.target.value);
                    setHighlighted(-1);
                }}
                onKeyDown={onKeyDown}
                onBlur={onClose}
            />
            {proposing ? (
                <PopoverSurface
                    handle={popover}
                    className="mt-mat-kw-list"
                    id={listId}
                    role="listbox"
                    aria-label={t("library.materials.info.keywords.known")}
                    data-testid="material-keyword-suggestions"
                >
                    <GroupHeader form="label" role="presentation" title={t("library.materials.info.keywords.known")} />
                    {suggestions.map((entry, i) => (
                        <div
                            key={entry.keyword}
                            id={`${listId}-${i}`}
                            role="option"
                            aria-selected={i === highlighted}
                            className="mt-mat-kw-option"
                            data-active={i === highlighted ? "" : undefined}
                            // The field keeps the focus: a click on a proposal must not blur it first.
                            onMouseDown={(e) => e.preventDefault()}
                            onClick={() => void add(entry.keyword)}
                        >
                            <span className="mt-mat-kw-option-word">{entry.keyword}</span>
                            <span className="mt-mat-kw-option-count">{entry.count}</span>
                        </div>
                    ))}
                </PopoverSurface>
            ) : null}
            <span className="mt-mat-kw-hint">{t("library.materials.info.keywords.hint")}</span>
        </span>
    );
}
