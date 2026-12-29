// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The developer's priorities in the Queue view (FR-MC-055, #2986): one line of them above the list, and the editor that
// takes the line's place. A priority names a project, a milestone of a project or a ticket, with a part of the starts if
// he wants one; "The rest" is always last and never removed. Nothing is written until Apply, and Escape takes the editing back.

import { GripVertical, Pencil, Plus, X } from "lucide-react";
import { KeyboardEvent as ReactKeyEvent, useMemo, useRef, useState } from "react";
import { MaxEntries, MaxSharePercent, PriorityEntry, type Priorities } from "../agent-queue/queue-model";
import { useT } from "../i18n/i18n";
import { MoltenButton } from "../suite/button";
import { SearchField, TextField } from "../suite/fields";
import { Callout, Tag } from "../suite/labels";
import { KeepsEscapeAttr } from "./brokk-group-model";
import {
    addEntry,
    canApply,
    Candidate,
    moveEntry,
    removeEntry,
    search,
    setShare,
    shareProblem,
} from "./brokk-queue-edit";
import { entryName, ProjectNames } from "./brokk-queue-model";
import { ProjectDot } from "./brokk-queue-rows";
import { HandleProps, useRowDrag } from "./use-row-drag";

const MenuRows = 8;

export function PrioritiesLine({
    entries,
    names,
    proposed,
    onEdit,
}: {
    entries: readonly PriorityEntry[];
    names: ProjectNames;
    // The list is Brokk's proposal, not the one in force.
    proposed: boolean;
    onEdit?: () => void;
}) {
    const t = useT();
    return (
        <div className="mt-qv-prio" data-testid="queue-priorities">
            <span className="mt-qv-prio-label">{t(proposed ? "queue.proposed" : "queue.priorities")}</span>
            {entries.length === 0 ? (
                <span data-testid="queue-priorities-none">{t("queue.prioritiesNone")}</span>
            ) : (
                <>
                    {entries.map((entry, i) => (
                        <Tag
                            key={`${entry.kind}|${entry.dir}|${entry.milestone ?? ""}|${entry.ticket ?? 0}`}
                            data-testid="queue-priority"
                        >
                            <span className="mt-qv-rk">{i + 1}</span>
                            {entryName(entry, names)}
                            {(entry.share ?? 0) > 0 ? ` · ${entry.share} %` : ""}
                        </Tag>
                    ))}
                    <Tag data-testid="queue-priority-rest">
                        <span className="mt-qv-rk">{entries.length + 1}</span>
                        {t("queue.rest")}
                    </Tag>
                </>
            )}
            {onEdit != null ? (
                <MoltenButton
                    type="button"
                    variant="link"
                    tone="accent"
                    size="sm"
                    className="mt-qv-prio-end"
                    data-testid="queue-edit"
                    onClick={onEdit}
                >
                    {entries.length === 0 ? <Plus size={12} aria-hidden /> : <Pencil size={12} aria-hidden />}
                    {t(entries.length === 0 ? "queue.set" : "queue.edit")}
                </MoltenButton>
            ) : null}
        </div>
    );
}

function EditorRow({
    entry,
    index,
    detail,
    names,
    dragging,
    dy,
    handle,
    onKey,
    onShare,
    onRemove,
}: {
    entry: PriorityEntry;
    index: number;
    detail: string;
    names: ProjectNames;
    dragging: boolean;
    dy: number;
    handle: HandleProps;
    onKey: (e: ReactKeyEvent<HTMLElement>) => void;
    onShare: (value: string) => void;
    onRemove: () => void;
}) {
    const t = useT();
    const name = entryName(entry, names);
    return (
        <div
            className="mt-qv-erow"
            data-erow=""
            data-drag={dragging ? "" : undefined}
            style={dragging ? { transform: `translateY(${dy}px)` } : undefined}
            data-testid="queue-editor-row"
        >
            <MoltenButton
                type="button"
                variant="icon"
                size="sm"
                className="mt-qv-grip"
                aria-label={t("queue.editor.move", { name })}
                data-tip={t("queue.row.gripHelp")}
                data-testid="queue-editor-grip"
                {...handle}
                onKeyDown={onKey}
            >
                <GripVertical size={12} aria-hidden />
            </MoltenButton>
            <span className="mt-qv-erow-rank" aria-label={t("queue.editor.rank", { n: index + 1 })}>
                {index + 1}
            </span>
            <span className="mt-qv-erow-kind">{t(`queue.editor.kind.${entry.kind}`)}</span>
            <span className="mt-qv-erow-name">
                {name}
                {detail !== "" ? <i> · {detail}</i> : null}
            </span>
            <TextField
                size="md"
                fill="sunk"
                inputMode="numeric"
                value={(entry.share ?? 0) > 0 ? String(entry.share) : ""}
                placeholder={t("queue.editor.share")}
                aria-label={t("queue.editor.shareFor", { name })}
                data-testid="queue-editor-share"
                onChange={(e) => onShare(e.target.value)}
            />
            <MoltenButton
                type="button"
                variant="icon"
                size="sm"
                aria-label={t("queue.editor.removeEntry", { name })}
                data-tip={t("queue.editor.removeEntry", { name })}
                data-testid="queue-editor-remove"
                onClick={onRemove}
            >
                <X size={12} aria-hidden />
            </MoltenButton>
        </div>
    );
}

function AddField({
    candidates,
    disabled,
    onPick,
}: {
    candidates: readonly Candidate[];
    disabled: boolean;
    onPick: (entry: PriorityEntry) => void;
}) {
    const t = useT();
    const [query, setQuery] = useState("");
    const [open, setOpen] = useState(false);
    const [on, setOn] = useState(0);
    const found = useMemo(() => search(candidates, query, MenuRows), [candidates, query]);
    const pick = (candidate: Candidate) => {
        onPick(candidate.entry);
        setQuery("");
        setOn(0);
    };
    const onKeyDown = (e: ReactKeyEvent<HTMLInputElement>) => {
        if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            setOpen(true);
            setOn((i) => Math.max(0, Math.min(found.length - 1, i + (e.key === "ArrowDown" ? 1 : -1))));
            return;
        }
        if (e.key === "Enter" && open && found[on] != null) {
            e.preventDefault();
            pick(found[on]);
            return;
        }
        if (e.key === "Escape" && open) {
            e.preventDefault();
            e.stopPropagation();
            setOpen(false);
        }
    };
    return (
        <div className="mt-qv-add" data-testid="queue-editor-add">
            <SearchField
                className="mt-qv-add-field"
                fill="sunk"
                icon={Plus}
                value={query}
                disabled={disabled}
                placeholder={t("queue.editor.add")}
                aria-label={t("queue.editor.addLabel")}
                role="combobox"
                aria-expanded={open}
                aria-autocomplete="list"
                autoComplete="off"
                spellCheck={false}
                data-testid="queue-editor-search"
                onChange={(e) => {
                    setQuery(e.target.value);
                    setOn(0);
                    setOpen(true);
                }}
                onFocus={() => setOpen(true)}
                onBlur={() => setOpen(false)}
                onKeyDown={onKeyDown}
                onClear={() => setQuery("")}
                clearLabel={t("queue.editor.cancel")}
            />
            {open && !disabled ? (
                <div className="mt-qv-menu" role="listbox" data-testid="queue-editor-menu">
                    {found.length === 0 ? <div className="mt-qv-menu-none">{t("queue.editor.none")}</div> : null}
                    {found.map((c, i) => (
                        <button
                            key={`${c.entry.kind}|${c.entry.dir}|${c.entry.milestone ?? ""}|${c.entry.ticket ?? 0}`}
                            type="button"
                            role="option"
                            aria-selected={i === on}
                            className="mt-qv-menu-item"
                            data-on={i === on ? "" : undefined}
                            data-testid="queue-editor-option"
                            onMouseDown={(e) => e.preventDefault()}
                            onMouseEnter={() => setOn(i)}
                            onClick={() => pick(c)}
                        >
                            <ProjectDot color={c.project.color} />
                            <span className="mt-qv-menu-name">
                                {c.entry.kind === "ticket" ? `#${c.entry.ticket} ${c.detail}`.trim() : c.name}
                            </span>
                            <span className="mt-qv-menu-kind">
                                {[
                                    t(`queue.editor.kind.${c.entry.kind}`),
                                    c.entry.kind === "ticket" ? c.project.name : "",
                                    c.waiting > 0 ? t("queue.editor.waiting", { count: c.waiting }) : "",
                                ]
                                    .filter((p) => p !== "")
                                    .join(" · ")}
                            </span>
                        </button>
                    ))}
                </div>
            ) : null}
        </div>
    );
}

export function PrioritiesEditor({
    draft,
    saved,
    names,
    candidates,
    detailOf,
    problem,
    busy,
    onChange,
    onApply,
    onCancel,
}: {
    draft: readonly PriorityEntry[];
    saved: Priorities;
    names: ProjectNames;
    candidates: readonly Candidate[];
    // What follows an entry's name: "3 waiting", a ticket's title.
    detailOf: (entry: PriorityEntry) => string;
    // What the engine answered to the last Apply, when it refused.
    problem: string;
    busy: boolean;
    onChange: (entries: PriorityEntry[]) => void;
    onApply: () => void;
    onCancel: () => void;
}) {
    const t = useT();
    const listRef = useRef<HTMLDivElement>(null);
    const shares = shareProblem(draft);
    const full = draft.length >= MaxEntries;
    const { drag, handle } = useRowDrag({
        container: listRef,
        rowSelector: "[data-erow]",
        onDrop: (from, gap) => onChange(moveEntry(draft, from, gap > from ? gap - 1 : gap)),
    });
    const keyOf = (index: number) => (e: ReactKeyEvent<HTMLElement>) => {
        if (!e.altKey || (e.key !== "ArrowUp" && e.key !== "ArrowDown")) {
            return;
        }
        e.preventDefault();
        onChange(moveEntry(draft, index, index + (e.key === "ArrowUp" ? -1 : 1)));
    };
    const message =
        problem !== ""
            ? problem
            : shares === "range"
              ? t("queue.editor.shareRange", { max: MaxSharePercent })
              : shares === "total"
                ? t("queue.editor.shareTotal")
                : full
                  ? t("queue.editor.full")
                  : "";
    return (
        <div
            className="mt-qv-edit"
            data-testid="queue-editor"
            {...{ [KeepsEscapeAttr]: "" }}
            onKeyDown={(e) => {
                if (e.key !== "Escape") {
                    return;
                }
                e.preventDefault();
                e.stopPropagation();
                onCancel();
            }}
        >
            <div className="mt-qv-edit-head">
                <span className="mt-qv-edit-title">{t("queue.editor.title")}</span>
                <span className="mt-qv-edit-hint">{t("queue.editor.hint")}</span>
            </div>
            <div ref={listRef}>
                {draft.map((entry, i) => (
                    <EditorRow
                        key={`${entry.kind}|${entry.dir}|${entry.milestone ?? ""}|${entry.ticket ?? 0}`}
                        entry={entry}
                        index={i}
                        detail={detailOf(entry)}
                        names={names}
                        dragging={drag?.from === i}
                        dy={drag?.dy ?? 0}
                        handle={handle(i)}
                        onKey={keyOf(i)}
                        onShare={(typed) => onChange(setShare(draft, i, typed))}
                        onRemove={() => onChange(removeEntry(draft, i))}
                    />
                ))}
            </div>
            <div className="mt-qv-erow" data-rest="" data-testid="queue-editor-rest">
                <span />
                <span className="mt-qv-erow-rank">{draft.length + 1}</span>
                <span className="mt-qv-erow-kind">{t("queue.editor.kind.rest")}</span>
                <span className="mt-qv-erow-name">{t("queue.restLong")}</span>
                <span />
                <span />
            </div>
            <AddField candidates={candidates} disabled={full} onPick={(entry) => onChange(addEntry(draft, entry))} />
            {message !== "" ? (
                <Callout
                    tone={problem !== "" || shares !== "" ? "danger" : "info"}
                    compact
                    role="status"
                    className="mt-2"
                >
                    {message}
                </Callout>
            ) : null}
            <div className="mt-qv-edit-foot">
                <span className="mt-qv-edit-note">{t("queue.editor.note")}</span>
                <MoltenButton
                    type="button"
                    variant="secondary"
                    size="sm"
                    data-testid="queue-editor-cancel"
                    onClick={onCancel}
                >
                    {t("queue.editor.cancel")}
                </MoltenButton>
                <MoltenButton
                    type="button"
                    variant="primary"
                    size="sm"
                    disabled={busy || !canApply(draft, saved)}
                    data-testid="queue-editor-apply"
                    onClick={onApply}
                >
                    {t(busy ? "queue.editor.saving" : "queue.editor.apply")}
                </MoltenButton>
            </div>
        </div>
    );
}
