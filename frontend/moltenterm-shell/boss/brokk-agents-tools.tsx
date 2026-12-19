// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The Agents panel's search and state filter (FR-BOSS-009, AC126, AC127, #2091): the suite's search field, the four states as
// toggles that carry how many agents are in each, and a way back. While one of them holds something, Escape is theirs first
// (it takes the search and the filters back), and the next Escape closes the panel as it always did.

import { RefObject } from "react";
import { useT } from "../i18n/i18n";
import { StateMark } from "../state-mark";
import { MoltenButton } from "../suite/button";
import { SearchField } from "../suite/fields";
import { Bucket, BucketMarks, Buckets } from "./brokk-agents-model";
import { KeepsEscapeAttr } from "./brokk-group-model";

export function AgentsTools({
    query,
    filters,
    chips,
    searchRef,
    onQuery,
    onToggle,
    onClearFilters,
    onClearAll,
    onEnter,
    onDown,
}: {
    query: string;
    filters: readonly Bucket[];
    chips: Record<Bucket, number>;
    searchRef: RefObject<HTMLInputElement>;
    onQuery: (query: string) => void;
    onToggle: (bucket: Bucket) => void;
    onClearFilters: () => void;
    onClearAll: () => void;
    onEnter: () => void;
    onDown: () => void;
}) {
    const t = useT();
    const holds = query.trim() !== "" || filters.length > 0;
    return (
        <div
            className="mt-ag-tools"
            data-testid="brokk-agents-tools"
            {...(holds ? { [KeepsEscapeAttr]: "" } : {})}
            onKeyDown={(e) => {
                if (e.key !== "Escape" || !holds) {
                    return;
                }
                e.preventDefault();
                e.stopPropagation();
                onClearAll();
                searchRef.current?.focus();
            }}
        >
            <div className="mt-ag-search" data-filled={query !== "" ? "" : undefined}>
                <SearchField
                    ref={searchRef}
                    className="w-full"
                    fill="sunk"
                    value={query}
                    placeholder={t("boss.agents.searchPlaceholder")}
                    aria-label={t("boss.agents.searchLabel")}
                    clearLabel={t("boss.agents.clearAll")}
                    data-testid="brokk-agents-search"
                    autoComplete="off"
                    spellCheck={false}
                    onChange={(e) => onQuery(e.target.value)}
                    onClear={() => {
                        onQuery("");
                        searchRef.current?.focus();
                    }}
                    onKeyDown={(e) => {
                        if (e.key === "Enter") {
                            e.preventDefault();
                            onEnter();
                        } else if (e.key === "ArrowDown") {
                            e.preventDefault();
                            onDown();
                        }
                    }}
                />
                <kbd className="mt-ag-kbd" aria-hidden>
                    /
                </kbd>
            </div>
            <div className="mt-ag-chips" role="group" aria-label={t("boss.agents.filtersLabel")}>
                {Buckets.map((bucket) => {
                    const on = filters.includes(bucket);
                    return (
                        <MoltenButton
                            key={bucket}
                            type="button"
                            variant="secondary"
                            size="sm"
                            active={on}
                            aria-pressed={on}
                            className="mt-ag-chip"
                            data-tip={bucket === "idle" ? t("boss.agents.filter.idleTip") : undefined}
                            data-testid={`brokk-agents-filter-${bucket}`}
                            data-on={on ? "" : undefined}
                            onClick={() => onToggle(bucket)}
                        >
                            <StateMark kind={BucketMarks[bucket]} />
                            {t(`boss.agents.filter.${bucket}`)}
                            <span className="mt-ag-chip-n" data-testid={`brokk-agents-filter-count-${bucket}`}>
                                {chips[bucket]}
                            </span>
                        </MoltenButton>
                    );
                })}
                {filters.length > 0 ? (
                    <MoltenButton
                        type="button"
                        variant="link"
                        tone="accent"
                        size="sm"
                        data-testid="brokk-agents-filter-clear"
                        onClick={onClearFilters}
                    >
                        {t("boss.agents.clear")}
                    </MoltenButton>
                ) : null}
            </div>
        </div>
    );
}
