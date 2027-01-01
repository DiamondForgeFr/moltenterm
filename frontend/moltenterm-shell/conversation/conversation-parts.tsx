// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The small parts of the conversation (FR-CONV-002, #3069): the copy control, what the agent said, and what a call did
// with its detail (a command and its result, a change and its diff). What the transcript holds is data: text only, never
// HTML, never loaded from an address.

import { fireAndForget } from "@/util/util";
import {
    Bot,
    Check,
    CircleHelp,
    Copy,
    FileText,
    Globe,
    Pencil,
    Search,
    SquareTerminal,
    Wrench,
    type LucideIcon,
} from "lucide-react";
import { memo, useMemo, useState } from "react";
import { useT, useTCount } from "../i18n/i18n";
import { MoltenButton } from "../suite/button";
import { Tag } from "../suite/labels";
import { DominoLoader } from "../suite/suite";
import { useCopiedFlash } from "../suite/use-copied-flash";
import { commandOf, copyText, diffLines, lineSaysCommand, newCodeOf } from "./conversation-copy";
import { useConversationEnv } from "./conversation-env";
import { ConversationMarkdown } from "./conversation-markdown";
import { ConvEdit, ConvFamily, ConvItem, toolState } from "./conversation-model";
import { TextPlaceContext } from "./conversation-table";

const FamilyIcons: Record<ConvFamily, LucideIcon> = {
    read: FileText,
    edit: Pencil,
    command: SquareTerminal,
    search: Search,
    web: Globe,
    agent: Bot,
    question: CircleHelp,
    other: Wrench,
};

export function CutNote() {
    const t = useT();
    return <div className="mt-conv-cut">{t("conversation.cut")}</div>;
}

// One gesture copies the text it stands for (AC-11): the text itself, with no terminal border, no break the terminal
// added and no mark of a diff, and it says it did. text may be given as a function, read when the control is used, so a
// long answer is not joined on every draw. marked: the text comes from wavesrv, which already shows a hidden character
// as a mark (a call's command).
export function CopyButton({
    text,
    label,
    marked,
    testId,
}: {
    text: string | (() => string);
    label: string;
    marked?: boolean;
    testId?: string;
}) {
    const t = useT();
    const tc = useTCount();
    const [copied, flashCopied] = useCopiedFlash();
    const [hidden, setHidden] = useState(0);
    const onClick = () => {
        const out = copyText(typeof text === "function" ? text() : text, marked);
        if (out.text === "") {
            return;
        }
        fireAndForget(() => navigator.clipboard.writeText(out.text));
        setHidden(out.hidden);
        flashCopied();
    };
    const said = copied ? (hidden > 0 ? tc("conversation.copy.hidden", hidden) : t("conversation.copy.done")) : "";
    return (
        <span className="mt-conv-copy" data-copied={copied ? "" : undefined}>
            {copied ? (
                <span className="mt-conv-copied" aria-hidden>
                    {said}
                </span>
            ) : null}
            <span className="sr-only" role="status" aria-live="polite">
                {said}
            </span>
            <MoltenButton
                type="button"
                variant="icon"
                size="sm"
                aria-label={label}
                data-tip={label}
                data-testid={testId ?? "conversation-copy"}
                onClick={onClick}
            >
                {copied ? <Check size={14} aria-hidden /> : <Copy size={14} aria-hidden />}
            </MoltenButton>
        </span>
    );
}

// latest: nothing was said after it, and no turn came since.
export const AgentText = memo(function AgentText({ item, latest = false }: { item: ConvItem; latest?: boolean }) {
    const t = useT();
    const { onLink } = useConversationEnv();
    const place = useMemo(() => ({ itemKey: item.key, latest }), [item.key, latest]);
    return (
        <div className="mt-conv-hold">
            <div className="mt-conv-ai" role="article" aria-label={t("conversation.agentMessage")}>
                <TextPlaceContext.Provider value={place}>
                    <ConversationMarkdown text={item.text} onLink={onLink} />
                </TextPlaceContext.Provider>
                {item.cut ? <CutNote /> : null}
            </div>
            <div className="mt-conv-tools">
                <CopyButton
                    text={item.text ?? ""}
                    label={t("conversation.copy.text")}
                    testId="conversation-copy-text"
                />
            </div>
        </div>
    );
});

function Added({ added, removed }: { added?: number; removed?: number }) {
    if (!((added ?? 0) > 0 || (removed ?? 0) > 0)) {
        return null;
    }
    return (
        <span className="mt-conv-tool-diff">
            {added > 0 ? <span className="mt-conv-tool-added">+{added}</span> : null}
            {removed > 0 ? <span className="mt-conv-tool-removed">−{removed}</span> : null}
        </span>
    );
}

export function DiffView({ diff }: { diff: string }) {
    const lines = useMemo(() => diffLines(diff), [diff]);
    return (
        <div className="mt-conv-diff" data-testid="conversation-diff">
            {lines.map((line, i) => (
                <div key={i} className="mt-conv-diff-line" data-kind={line.kind}>
                    {line.text === "" ? " " : line.text}
                </div>
            ))}
        </div>
    );
}

function EditDetail({ edit }: { edit: ConvEdit }) {
    const t = useT();
    return (
        <div className="mt-conv-edit" data-testid="conversation-edit">
            <div className="mt-conv-edit-head">
                <span className="mt-conv-edit-path" data-tip={edit.path}>
                    {edit.path}
                </span>
                {edit.kind === "add" ? <Tag>{t("conversation.edit.added")}</Tag> : null}
                {edit.kind === "delete" ? <Tag>{t("conversation.edit.deleted")}</Tag> : null}
                <Added added={edit.added} removed={edit.removed} />
                {edit.diff ? (
                    <CopyButton
                        text={() => newCodeOf(edit.diff)}
                        label={t("conversation.copy.code")}
                        testId="conversation-copy-code"
                    />
                ) : null}
            </div>
            {edit.diff ? <DiffView diff={edit.diff} /> : null}
            {edit.cut ? <CutNote /> : null}
        </div>
    );
}

// A call as one line: what it is, what it was given, how many lines it changed and how it went.
export function ToolHeader({ item, open }: { item: ConvItem; open: boolean }) {
    const t = useT();
    const call = item.tool;
    if (call == null) {
        return null;
    }
    const state = toolState(call, open);
    // A question the developer declined ended in error without failing: the lines of the step say it was not answered.
    const asks = call.family === "question";
    const Icon = FamilyIcons[call.family] ?? Wrench;
    const label = call.family === "other" ? call.name : t(`conversation.tool.${call.family}`);
    return (
        <div className="mt-conv-tool" data-family={call.family} data-state={state} data-testid="conversation-tool">
            <Icon className="mt-conv-tool-icon" aria-hidden />
            <span className="mt-conv-tool-name">{label}</span>
            {call.target ? (
                <span className="mt-conv-tool-target" data-tip={call.target}>
                    {call.target}
                </span>
            ) : null}
            <Added added={call.added} removed={call.removed} />
            <span className="mt-conv-tool-state">
                {call.toolarge ? <Tag>{t("conversation.tool.tooLarge")}</Tag> : null}
                {state === "failed" && !asks ? <Tag tone="danger">{t("conversation.tool.failed")}</Tag> : null}
                {state === "waiting" ? (
                    <Tag tone="warning">
                        {t(asks ? "conversation.tool.waitingAnswer" : "conversation.tool.waiting")}
                    </Tag>
                ) : null}
                {state === "pending" ? (
                    <>
                        <DominoLoader className="mt-dominos-icon" />
                        {t("conversation.tool.pending")}
                    </>
                ) : null}
            </span>
        </div>
    );
}

// What a call did, for the detail of a step: a command with what it printed, a change with its diff; a call that read or
// searched is its line.
export const ToolDetail = memo(function ToolDetail({ item, open }: { item: ConvItem; open: boolean }) {
    const t = useT();
    const call = item.tool;
    if (call == null) {
        return null;
    }
    const command = call.family === "command" ? commandOf(call) : null;
    // What is drawn is what a copy puts on the clipboard: a hidden character is a mark in both.
    const text = command == null ? "" : copyText(command.text, true).text;
    const hasOutput = call.result != null && call.result !== "";
    // The line of the call says a short command whole: a block would only say it again, so the line carries the copy
    // control and the result, when there is one, is the only block under it.
    const lineIsEnough = command != null && lineSaysCommand(call, command);
    const copy =
        text !== "" ? (
            <div className="mt-conv-tools">
                <CopyButton
                    text={command.text}
                    marked
                    label={t("conversation.copy.command")}
                    testId="conversation-copy-command"
                />
            </div>
        ) : null;
    return (
        <div className="mt-conv-call">
            {lineIsEnough ? (
                <div className="mt-conv-hold" data-testid="conversation-command">
                    <ToolHeader item={item} open={open} />
                    {copy}
                </div>
            ) : (
                <ToolHeader item={item} open={open} />
            )}
            {text !== "" && !lineIsEnough ? (
                <div className="mt-conv-hold" data-testid="conversation-command">
                    <pre className="mt-conv-code">{text}</pre>
                    {copy}
                </div>
            ) : null}
            {command?.cut ? <CutNote /> : null}
            {command != null && hasOutput ? (
                <pre className="mt-conv-code mt-conv-result" data-testid="conversation-result">
                    {call.result}
                </pre>
            ) : null}
            {command != null && call.resultcut ? <CutNote /> : null}
            {(call.edits ?? []).map((edit, i) => (
                <EditDetail key={`${edit.path}:${i}`} edit={edit} />
            ))}
        </div>
    );
});
