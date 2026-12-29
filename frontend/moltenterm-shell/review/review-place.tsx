// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The place of a pull request in its ticket and Epic, drawn (FR-REV-040 AC-3, DS-REV-021): one line per level that exists,
// how far each is at the end of its line, the bar of the parts of a ticket delivered in several pull requests (folded when the
// window opens) and the sentence that says what the merge leaves. The words are the model's (review-place-model.ts); this
// draws them as text, never as markup. The Validate window's Explanation and the window a click on a row opens both show it.

import { cn, fireAndForget } from "@/util/util";
import { ArrowRight, Check, Circle } from "lucide-react";
import { useId, useState } from "react";
import { useT } from "../i18n/i18n";
import { openWebLink } from "../open-web-link";
import { MoltenButton } from "../suite/button";
import type { PlaceLevel, PlaceMark, PlacePartRow, PlaceParts, PlaceView } from "./review-place-model";

const StepIndent = 18;
const ConnectorReach = 14;

const PipClasses: Record<PlaceMark, string> = {
    merged: "bg-[var(--mt-state-ready)]",
    me: "bg-[var(--mt-action)]",
    open: "bg-[var(--mt-line-2)]",
};

function LevelWord({ level }: { level: PlaceLevel }) {
    const className = cn("shrink-0", level.me ? "text-[var(--mt-action-text)]" : "text-muted");
    if (!level.url) {
        return (
            <span className={className} data-testid="place-word">
                {level.word}
            </span>
        );
    }
    const url = level.url;
    return (
        <MoltenButton
            variant="link"
            size="sm"
            type="button"
            className={cn(className, "!px-0")}
            onClick={() => fireAndForget(() => openWebLink(url))}
            data-testid="place-word"
        >
            {level.word}
        </MoltenButton>
    );
}

function Level({ level }: { level: PlaceLevel }) {
    const indent = level.depth * StepIndent;
    return (
        <li
            className="relative flex min-w-0 items-baseline gap-2 py-0.5"
            style={{ paddingLeft: indent }}
            data-testid="place-level"
            data-kind={level.kind}
            data-me={level.me ? "true" : undefined}
            aria-level={level.depth + 1}
        >
            {level.depth > 0 ? (
                <span
                    className="pointer-events-none absolute top-[-4px] h-4 w-[9px] border-b border-l border-[var(--mt-line-2)]"
                    style={{ left: Math.max(0, indent - ConnectorReach) }}
                    aria-hidden
                />
            ) : null}
            {level.also ? (
                <span className="shrink-0 text-muted" data-testid="place-also">
                    {level.also}
                </span>
            ) : null}
            <LevelWord level={level} />
            {level.title ? (
                <span
                    className={cn("min-w-0 truncate", level.me ? "font-semibold text-primary" : "text-secondary")}
                    data-tip={level.title}
                    data-testid="place-title"
                >
                    {level.title}
                </span>
            ) : null}
            {level.count ? (
                <span className="ml-auto shrink-0 pl-2 text-muted @max-[520px]:sr-only" data-testid="place-count">
                    {level.count}
                </span>
            ) : null}
        </li>
    );
}

function MarkIcon({ mark }: { mark: PlaceMark }) {
    if (mark === "merged") {
        return <Check className="h-3.5 w-3.5 text-[var(--mt-state-ready)]" aria-hidden />;
    }
    if (mark === "me") {
        return <ArrowRight className="h-3.5 w-3.5 text-[var(--mt-action-text)]" aria-hidden />;
    }
    return <Circle className="h-2.5 w-2.5 text-muted" aria-hidden />;
}

export function PartsList({ rows, id }: { rows: PlacePartRow[]; id?: string }) {
    return (
        <ul id={id} className="m-0 mt-2 list-none p-0" data-testid="place-parts">
            {rows.map((row) => (
                <li
                    key={row.key}
                    className="flex items-center gap-2 border-t border-line py-1.5 text-secondary"
                    data-mark={row.mark}
                    data-testid="place-part"
                >
                    <span className="flex w-3.5 shrink-0 justify-center">
                        <MarkIcon mark={row.mark} />
                    </span>
                    <span className="shrink-0 text-muted">{row.word}</span>
                    <span
                        className={cn("min-w-0 flex-1 truncate", row.mark === "me" && "font-semibold text-primary")}
                        data-tip={row.title}
                    >
                        {row.title}
                    </span>
                    <span className="shrink-0 font-normal text-muted">{row.state}</span>
                </li>
            ))}
        </ul>
    );
}

// The list of parts is folded each time the window opens: its state lives with the bar, nowhere above.
function PartsBar({ parts }: { parts: PlaceParts }) {
    const [open, setOpen] = useState(false);
    const listId = useId();
    return (
        <>
            <div className="mt-2 flex flex-wrap items-center gap-1" data-testid="place-bar">
                <span role="img" aria-label={parts.label} className="flex items-center gap-1" data-testid="place-pips">
                    {parts.marks.map((mark, i) => (
                        <span
                            key={i}
                            className={cn("h-1.5 w-[26px] rounded-full", PipClasses[mark])}
                            data-mark={mark}
                            aria-hidden
                        />
                    ))}
                </span>
                <MoltenButton
                    variant="link"
                    tone="accent"
                    size="sm"
                    type="button"
                    className="ml-2"
                    aria-expanded={open}
                    aria-controls={listId}
                    onClick={() => setOpen(!open)}
                    data-testid="place-parts-toggle"
                >
                    {open ? parts.hide : parts.show}
                </MoltenButton>
            </div>
            {open ? <PartsList rows={parts.rows} id={listId} /> : null}
        </>
    );
}

export function PlaceTree({ place }: { place: PlaceView }) {
    const t = useT();
    return (
        <div
            className="mb-4 border-b border-line pb-3.5 text-12 leading-5"
            data-testid="validate-place"
            aria-label={t("review.place.label")}
            role="group"
        >
            <ol className="m-0 list-none p-0">
                {place.levels.map((level) => (
                    <Level key={level.key} level={level} />
                ))}
            </ol>
            {place.parts != null ? <PartsBar parts={place.parts} /> : null}
            {place.end ? (
                <p className="mt-2 mb-0 text-12 leading-[18px] text-secondary" data-testid="validate-place-end">
                    {place.end}
                </p>
            ) : null}
        </div>
    );
}
