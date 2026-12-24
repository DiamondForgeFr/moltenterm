// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The two lists the message field opens above itself (FR-CONV-003, AC-9, #3070): the project's files after an "@", and the
// agent's commands after a "/" that starts the message. They hold no keyboard of their own: the field keeps it, moves the
// highlighted row with the arrows and chooses with Enter or Tab (composer-view.tsx), and a click on a row chooses it without taking
// the focus from the field. A file the agent could not take in a mention is shown with the reason, and cannot be chosen. Loaded
// when the first list opens.

import type { Placement } from "@floating-ui/react";
import { File, Folder, Slash } from "lucide-react";
import { useEffect, useRef } from "react";
import { useT } from "../../i18n/i18n";
import { serverText } from "../../i18n/server-text";
import { Tag } from "../../suite/labels";
import { Popover } from "../../suite/popover";
import { DominoLoader } from "../../suite/suite";
import { choosable, PickerState, visibleOf } from "./composer-attach";
import { optionId } from "./composer-list-id";
import type { MentionFile, SlashCommandInfo } from "./composer-types";

const EdgePadding = 8;
const ListPlacement: Placement = "top-start";

function FileRow({ file }: { file: MentionFile }) {
    const t = useT();
    const cut = file.path.replace(/\/$/, "").lastIndexOf("/") + 1;
    const dir = file.path.slice(0, cut);
    const name = file.path.slice(cut);
    const Icon = file.isdir ? Folder : File;
    return (
        <>
            <Icon size={14} aria-hidden className="mt-composer-option-icon" />
            <span className="mt-composer-option-body">
                <span className="mt-composer-option-path">
                    {dir !== "" ? <span className="mt-composer-option-dir">{dir}</span> : null}
                    <span className="mt-composer-option-name">{name}</span>
                </span>
                {file.reason ? (
                    <span className="mt-composer-option-note">
                        {t(
                            file.reason === "link"
                                ? "conversation.composer.fileReasonLink"
                                : "conversation.composer.fileReasonName"
                        )}
                    </span>
                ) : null}
            </span>
        </>
    );
}

function scopeWord(command: SlashCommandInfo, t: (key: string) => string): string {
    if (command.plugin) {
        return command.plugin;
    }
    if (command.scope === "user") {
        return t("conversation.composer.commandScopeUser");
    }
    return command.scope === "project" || command.scope === "local"
        ? t("conversation.composer.commandScopeProject")
        : "";
}

function CommandRow({ command }: { command: SlashCommandInfo }) {
    const t = useT();
    const scope = scopeWord(command, t);
    return (
        <>
            <Slash size={14} aria-hidden className="mt-composer-option-icon" />
            <span className="mt-composer-option-body">
                <span className="mt-composer-option-path">
                    <span className="mt-composer-option-name">{command.name}</span>
                    {command.opens === "menu" ? (
                        <Tag tone="neutral">{t("conversation.composer.commandMenu")}</Tag>
                    ) : null}
                    {scope !== "" ? <Tag tone="sunk">{scope}</Tag> : null}
                </span>
                {command.description ? <span className="mt-composer-option-note">{command.description}</span> : null}
            </span>
        </>
    );
}

// What a list holds: its rows, and the one line that says it is being read, was refused, has nothing or has more.
export function PickerRows({
    picker,
    listId,
    onChoose,
    onPoint,
}: {
    picker: PickerState;
    listId: string;
    onChoose: (index: number) => void;
    onPoint: (index: number) => void;
}) {
    const t = useT();
    const active = useRef<HTMLDivElement>(null);
    const entries = visibleOf(picker);
    const files = picker.kind === "files";
    useEffect(() => {
        active.current?.scrollIntoView?.({ block: "nearest" });
    }, [picker.index, entries.length]);
    return (
        <>
            {picker.status === "loading" && entries.length === 0 ? (
                <div className="mt-composer-list-note" role="status">
                    <DominoLoader label={t("common.loading")} />
                </div>
            ) : null}
            {picker.status === "refused" ? (
                <div className="mt-composer-list-note" role="status" data-testid="composer-list-problem">
                    {picker.problem?.message || picker.problem?.messagetext
                        ? serverText(picker.problem.messagetext, picker.problem.message)
                        : t("conversation.composer.listFailed")}
                </div>
            ) : null}
            {picker.status === "ready" && entries.length === 0 ? (
                <div className="mt-composer-list-note" role="status" data-testid="composer-list-empty">
                    {t("conversation.composer.listEmpty")}
                </div>
            ) : null}
            {entries.map((entry, i) => (
                <div
                    key={"path" in entry ? entry.path : entry.name}
                    id={optionId(listId, i)}
                    ref={i === picker.index ? active : undefined}
                    role="option"
                    aria-selected={i === picker.index}
                    aria-disabled={!choosable(entry)}
                    className="mt-composer-option"
                    data-active={i === picker.index ? "" : undefined}
                    data-disabled={choosable(entry) ? undefined : ""}
                    onMouseMove={() => (i === picker.index ? undefined : onPoint(i))}
                    onClick={() => onChoose(i)}
                    data-testid="composer-option"
                >
                    {"path" in entry ? <FileRow file={entry} /> : <CommandRow command={entry} />}
                </div>
            ))}
            {files && picker.truncated && picker.status === "ready" ? (
                <div className="mt-composer-list-note" data-testid="composer-list-more">
                    {t("conversation.composer.listMore")}
                </div>
            ) : null}
        </>
    );
}

export function PickerList({
    picker,
    anchor,
    listId,
    onChoose,
    onPoint,
}: {
    picker: PickerState;
    anchor: Element;
    listId: string;
    onChoose: (index: number) => void;
    onPoint: (index: number) => void;
}) {
    const t = useT();
    const width = anchor.getBoundingClientRect().width;
    return (
        <Popover
            anchor={anchor}
            placement={ListPlacement}
            strategy="fixed"
            gap={6}
            edge={EdgePadding}
            fit={{ minHeight: 120 }}
            dismiss={false}
            elevation="raised"
            id={listId}
            role="listbox"
            aria-label={t(
                picker.kind === "files" ? "conversation.composer.listFiles" : "conversation.composer.listCommands"
            )}
            className="mt-composer-list"
            style={{ width: width > 0 ? width : undefined }}
            // A click on a row must not take the keyboard from the field: the field is where the writer keeps typing.
            onMouseDown={(e) => e.preventDefault()}
            data-testid="composer-list"
            data-kind={picker.kind}
        >
            <PickerRows picker={picker} listId={listId} onChoose={onChoose} onPoint={onPoint} />
        </Popover>
    );
}
