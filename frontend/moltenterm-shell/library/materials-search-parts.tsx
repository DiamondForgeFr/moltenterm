// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What the search of the Materials section draws besides its field (FR-MAT-018, #3003): the words marked where they were
// found, the line that says where, the line over the list that says what was understood, the rows of the suggestions, and
// the line shown when nothing matches. They take what the rules of materials-search.ts worked out and draw it, in words
// that come from the dictionaries.

import { Bot, Hash, X } from "lucide-react";
import { useT, useTCount } from "../i18n/i18n";
import { MoltenButton } from "../suite/button";
import { type Pending, type Range, type SearchHit, type Suggestion, type SummaryPart } from "./materials-search";
import "./materials-search.css";
import { kindIconOf } from "./materials-viewer";

// The text with the given spans in <mark>.
export function Marked({ text, ranges }: { text: string; ranges: Range[] }) {
    if (!ranges || ranges.length === 0) {
        return <>{text}</>;
    }
    const parts: React.ReactNode[] = [];
    let at = 0;
    ranges.forEach(([start, end], i) => {
        if (start > at) {
            parts.push(text.slice(at, start));
        }
        parts.push(
            <mark key={i} className="mt-mat-mark">
                {text.slice(start, end)}
            </mark>
        );
        at = end;
    });
    if (at < text.length) {
        parts.push(text.slice(at));
    }
    return <>{parts}</>;
}

// The one line under a row that says where its match is (AC5): the place, then what the place holds with the word marked.
export function HitLine({ hit }: { hit: SearchHit }) {
    const t = useT();
    return (
        <span className="mt-mat-hit" data-testid="library-material-hit" data-place={hit.place}>
            <span className="mt-mat-hit-src">{t(`library.materials.search.place.${hit.place}`)}</span>
            {hit.snippet ? (
                <>
                    {" · "}
                    {t("library.materials.search.quoteOpen")}
                    <Marked text={hit.snippet} ranges={hit.marks} />
                    {t("library.materials.search.quoteClose")}
                </>
            ) : null}
        </span>
    );
}

// "2 materials · Arthur · «group»": how many, then what narrows them.
export function SearchSummary({ count, parts }: { count: number; parts: SummaryPart[] }) {
    const tc = useTCount();
    const t = useT();
    return (
        <p className="mt-mat-summary" data-testid="library-materials-summary" aria-live="polite">
            <b>{tc("library.materials.search.summary", count)}</b>
            {parts.map((p, i) => (
                <span key={i}>
                    {" · "}
                    {p.kind === "text"
                        ? `${t("library.materials.search.quoteOpen")}${p.text}${t("library.materials.search.quoteClose")}`
                        : p.text}
                </span>
            ))}
        </p>
    );
}

// The line shown when nothing matches, and the one way out (AC6): no picture, and no other button.
export function NoMatch({ query, onClear }: { query: string; onClear: () => void }) {
    const t = useT();
    return (
        <div className="mt-mat-noresult" data-testid="library-materials-nomatch">
            <span role="status">{t("library.materials.search.noMatch", { query })}</span>
            <MoltenButton
                type="button"
                variant="secondary"
                size="sm"
                className="mt-mat-noresult-btn"
                data-testid="library-materials-clear"
                onClick={onClear}
            >
                <X aria-hidden />
                {t("common.clearSearch")}
            </MoltenButton>
        </div>
    );
}

// What stands before the suggestions: the syntax the list completes.
const SyntaxOf: Record<Pending["family"], string> = { ticket: "#", agent: "agent:", type: "type:" };

export function suggestionHeading(pending: Pending): string {
    return SyntaxOf[pending.family];
}

function SuggestionIcon({ suggestion }: { suggestion: Suggestion }) {
    switch (suggestion.filter.kind) {
        case "ticket":
            return <Hash aria-hidden />;
        case "agent":
            return <Bot aria-hidden />;
    }
    const Icon = kindIconOf(suggestion.filter.value);
    return <Icon aria-hidden />;
}

// The listed tickets, agents or kinds, each with how many materials it would leave. A row is chosen by the keyboard
// (Enter on the highlighted one) or by a click, which does not take the focus from the field.
export function SuggestionRows({
    id,
    suggestions,
    active,
    onChoose,
}: {
    id: string;
    suggestions: Suggestion[];
    active: number;
    onChoose: (index: number) => void;
}) {
    return (
        <>
            {suggestions.map((s, i) => (
                <div
                    key={`${s.filter.kind}:${s.filter.value}`}
                    id={`${id}-${i}`}
                    role="option"
                    aria-selected={i === active}
                    className="mt-mat-suggest-option"
                    data-active={i === active ? "" : undefined}
                    data-testid="library-materials-suggestion"
                    data-kind={s.filter.kind}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => onChoose(i)}
                >
                    <SuggestionIcon suggestion={s} />
                    <span
                        className={s.filter.kind === "ticket" ? "mt-mat-suggest-name is-ticket" : "mt-mat-suggest-name"}
                    >
                        {s.name}
                    </span>
                    {s.detail ? <span className="mt-mat-suggest-detail">{s.detail}</span> : null}
                    <span className="mt-mat-suggest-count">{s.count}</span>
                </div>
            ))}
        </>
    );
}
