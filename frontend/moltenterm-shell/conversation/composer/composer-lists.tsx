// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The two lists the message field opens above itself (FR-CONV-003, AC-9, #3070, #3159): the project's files after an "@", and after
// a "/" what can be added to the message (an image, a captured page), then the agent's commands when it starts the message.
// They hold no keyboard of their own: the field keeps it, moves the highlighted row with the arrows and chooses with Enter or
// Tab (composer-view.tsx), and a click on a row chooses it without taking the focus from the field. A file the agent could not take in a
// mention is shown with the reason, and cannot be chosen. Loaded when the first list opens.

import type { Placement } from "@floating-ui/react";
import { File, Folder, Image, Scan, Terminal } from "lucide-react";
import { useEffect, useRef } from "react";
import { useT } from "../../i18n/i18n";
import { serverText } from "../../i18n/server-text";
import { GroupHeader } from "../../suite/group-header";
import { Tag } from "../../suite/labels";
import { Popover } from "../../suite/popover";
import { DominoLoader } from "../../suite/suite";
import { choosable, type PickerEntry, type PickerState, visibleOf } from "./composer-attach";
import { optionId } from "./composer-list-id";
import { type AddEntry, matchedPart } from "./composer-picker";
import type { MentionFile, SlashCommandInfo } from "./composer-types";

const EdgePadding = 8;
const ListGap = 8;
const IconSize = 14;
const ListPlacement: Placement = "top-start";

// A name with the part the writer typed.
function Matched({ name, query }: { name: string; query: string }) {
    const [before, match, after] = matchedPart(name, query);
    return (
        <>
            {before}
            {match !== "" ? <span className="mt-composer-option-match">{match}</span> : null}
            {after}
        </>
    );
}

function FileRow({ file, query }: { file: MentionFile; query: string }) {
    const t = useT();
    const Icon = file.isdir ? Folder : File;
    return (
        <>
            <Icon size={IconSize} aria-hidden className="mt-composer-option-icon" />
            <span className="mt-composer-option-body">
                <span className="mt-composer-option-path">
                    <Matched name={file.path} query={query} />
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

function CommandRow({ command, query }: { command: SlashCommandInfo; query: string }) {
    const t = useT();
    const scope = scopeWord(command, t);
    return (
        <>
            <Terminal size={IconSize} aria-hidden className="mt-composer-option-icon" />
            <span className="mt-composer-option-body">
                <span className="mt-composer-option-name">
                    <Matched name={command.name} query={query} />
                </span>
                {command.description ? <span className="mt-composer-option-note">{command.description}</span> : null}
            </span>
            {command.opens === "menu" ? <Tag tone="neutral">{t("conversation.composer.commandMenu")}</Tag> : null}
            {scope !== "" ? <Tag tone="sunk">{scope}</Tag> : null}
        </>
    );
}

function AddRow({ entry, query }: { entry: AddEntry; query: string }) {
    const Icon = entry.add === "page" ? Scan : Image;
    return (
        <>
            <Icon size={IconSize} aria-hidden className="mt-composer-option-icon" />
            <span className="mt-composer-option-body">
                <span className="mt-composer-option-name">
                    <Matched name={entry.label} query={query} />
                </span>
                <span className="mt-composer-option-note">{entry.hint}</span>
            </span>
        </>
    );
}

type RowsProps = {
    picker: PickerState;
    listId: string;
    // The program whose commands these are ("Claude Code"), "" when it has no name.
    tool?: string;
    onChoose: (index: number) => void;
    onPoint: (index: number) => void;
};

// What a list holds: its groups of rows, and the one line that says it is being read, was refused, has nothing or has more.
export function PickerRows({ picker, listId, tool, onChoose, onPoint }: RowsProps) {
    const t = useT();
    const active = useRef<HTMLDivElement>(null);
    const entries = visibleOf(picker);
    const files = picker.kind === "files";
    const query = picker.token.query;
    const adds = entries.filter((entry) => "add" in entry).length;
    const commandsHead = tool
        ? t("conversation.composer.listCommandsOf", { agent: tool })
        : t("conversation.composer.listCommands");
    const heads = [
        { key: "adds", title: t("conversation.composer.listAdd"), from: 0, to: adds },
        {
            key: files ? "files" : "commands",
            title: files ? t("conversation.composer.listFiles") : commandsHead,
            from: adds,
            to: entries.length,
        },
    ];
    // In a message, a "/" gives what can be added and no command: the list of commands is not there to be read or to be empty.
    const alone = !files && picker.token.from > 0;
    const empty = picker.status === "ready" && entries.length === adds && !alone && (files || adds === 0);
    useEffect(() => {
        active.current?.scrollIntoView?.({ block: "nearest" });
    }, [picker.index, entries.length]);
    const row = (entry: PickerEntry, i: number) => (
        <div
            key={"path" in entry ? entry.path : "add" in entry ? entry.add : entry.name}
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
            {"path" in entry ? (
                <FileRow file={entry} query={query} />
            ) : "add" in entry ? (
                <AddRow entry={entry} query={query} />
            ) : (
                <CommandRow command={entry} query={query} />
            )}
        </div>
    );
    return (
        <>
            {heads
                .filter((head) => head.to > head.from)
                .map((head) => (
                    <div key={head.key} role="group" aria-label={head.title} className="mt-composer-list-group">
                        <GroupHeader form="band" title={head.title} className="mt-composer-list-head" aria-hidden />
                        {entries.slice(head.from, head.to).map((entry, i) => row(entry, head.from + i))}
                    </div>
                ))}
            {picker.status === "loading" ? (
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
            {empty ? (
                <div className="mt-composer-list-note" role="status" data-testid="composer-list-empty">
                    {t("conversation.composer.listEmpty")}
                </div>
            ) : null}
            {files && picker.truncated && picker.status === "ready" ? (
                <div className="mt-composer-list-note" data-testid="composer-list-more">
                    {t("conversation.composer.listMore")}
                </div>
            ) : null}
        </>
    );
}

export function PickerList({ anchor, ...rows }: RowsProps & { anchor: Element }) {
    const t = useT();
    const width = anchor.getBoundingClientRect().width;
    return (
        <Popover
            anchor={anchor}
            placement={ListPlacement}
            strategy="fixed"
            gap={ListGap}
            edge={EdgePadding}
            fit={{ minHeight: 120 }}
            dismiss={false}
            elevation="dialog"
            id={rows.listId}
            role="listbox"
            aria-label={t(
                rows.picker.kind === "files" ? "conversation.composer.listFiles" : "conversation.composer.listCommands"
            )}
            className="mt-composer-list"
            style={{ width: width > 0 ? width : undefined }}
            // A click on a row must not take the keyboard from the field: the field is where the writer keeps typing.
            onMouseDown={(e) => e.preventDefault()}
            data-testid="composer-list"
            data-kind={rows.picker.kind}
        >
            <div className="mt-composer-list-rows" role="presentation">
                <PickerRows {...rows} />
            </div>
        </Popover>
    );
}
