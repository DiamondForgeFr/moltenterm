// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Give the selected files to an agent (FR-FILE-006 AC-13..17, DS-FILE-015): the files, the developer's own instruction
// in an empty field, and the agents of the panel's own view. Nothing is written for the developer: the field starts
// empty, has no placeholder and no suggestion, no agent is chosen for them, and Send waits for both. What is typed is
// built by wavesrv from the instruction and the paths (give-model.ts shows the same text under "What the agent
// receives"); wavesrv reads the agent's state again at the moment of sending, so a state this dialog showed is never
// trusted. GiveDialogView draws what it is given; GiveDialog draws the draft the panel's model keeps (give-host-model.ts)
// and asks the model to send.

import { cn } from "@/util/util";
import { Bot, ChevronDown, ChevronRight, FileText, Folder } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type { AgentStateInfo } from "../agent-state-model";
import { agentCallName, agentStateLabel, agentStateMark, agentToolName } from "../agent-state-model";
import { DialogFrame } from "../dialog-frame";
import { isLocalConnection, type FileConfineScope } from "../file-confine/file-confine";
import { useT, useTCount } from "../i18n/i18n";
import { PersonPortrait } from "../sidebar/sidebar-agent-card";
import { initialOf } from "../sidebar/sidebar-agent-card-model";
import "../sidebar/sidebar-agents.css";
import { StateMark, type StateMarkKind } from "../state-mark";
import { MoltenButton } from "../suite/button";
import { TextArea } from "../suite/fields";
import { GroupHeader } from "../suite/group-header";
import { Callout } from "../suite/labels";
import { OptionList, RadioDot } from "../suite/suite";
import { RpcGiveClient, type GiveClient } from "./give-client";
import type { GiveDraft, GiveHostModel, GiveNotice } from "./give-host-model";
import {
    agentsKey,
    canReceive,
    composeMessage,
    DefaultMessageLimit,
    fileFolder,
    fileName,
    giveAgentRows,
    isFolderPath,
    leftOutKey,
    messageLength,
    outsideCount,
    sendableTexts,
    sendBlock,
    splitName,
    visibleMessage,
    visibleText,
    type GiveAgentRow,
    type GiveCheck,
    type GiveFileStatus,
    type SendBlock,
} from "./give-model";

export type { GiveNotice };

// A key held down repeats Enter on whatever has the focus: a button that appears under a held key must not answer it.
export function ignoreRepeat(e: { repeat?: boolean; preventDefault: () => void }) {
    if (e.repeat) {
        e.preventDefault();
    }
}

type Translate = (key: string, vars?: Record<string, string>) => string;

function stateOfRow(row: GiveAgentRow, name: string, t: Translate): { kind: StateMarkKind; text: string } {
    const vars = { name };
    switch (row.status) {
        case "ready":
            return { kind: "ready", text: t("fileSelect.giveDialog.idle") };
        case "working":
            return { kind: "running", text: t("fileSelect.giveDialog.working", vars) };
        case "waiting":
            return { kind: "waiting", text: t("fileSelect.giveDialog.waiting", vars) };
        case "error":
            return { kind: "blocked", text: t("fileSelect.giveDialog.error", vars) };
    }
    return { kind: agentStateMark(row.info.state), text: agentStateLabel(row.info.state) };
}

function whyOfRow(row: GiveAgentRow, tool: string, t: Translate): string {
    switch (row.status) {
        case "ready":
            return "";
        case "noadapter":
            return t("fileSelect.giveDialog.why.noadapter", { tool });
        case "othertab":
        case "gone":
            return t("fileSelect.giveDialog.why.gone");
    }
    return t(`fileSelect.giveDialog.why.${row.status}`);
}

function AgentRow({
    row,
    selected,
    onChoose,
}: {
    row: GiveAgentRow;
    selected: boolean;
    onChoose: (blockId: string) => void;
}) {
    const t = useT();
    const name = agentCallName(row.info);
    const tool = agentToolName(row.info);
    const mark = stateOfRow(row, name, t);
    const why = whyOfRow(row, tool, t);
    const disabled = !canReceive(row);
    return (
        <label
            className="df-option-row flex-wrap"
            data-selected={selected ? "" : undefined}
            data-disabled={disabled ? "" : undefined}
            data-testid={`give-agent-${row.blockId}`}
            data-status={row.status}
        >
            <input
                type="radio"
                className="df-sr-only"
                name="give-agent"
                value={row.blockId}
                checked={selected}
                disabled={disabled}
                onChange={() => onChoose(row.blockId)}
            />
            <RadioDot />
            <PersonPortrait initial={initialOf(name)} />
            <span className="flex min-w-[9.5rem] flex-1 flex-col">
                <span className="truncate">
                    <span className="font-semibold">{name}</span>
                    <span className="ml-1.5 text-muted">{tool}</span>
                </span>
                {why ? <span className="text-11 text-muted">{why}</span> : null}
            </span>
            <span className="ml-auto inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap pl-2 text-11 text-muted">
                <StateMark kind={mark.kind} />
                {mark.text}
            </span>
        </label>
    );
}

function FileRow({
    path,
    status,
    home,
    remote,
}: {
    path: string;
    status: GiveFileStatus;
    home: string;
    remote: boolean;
}) {
    const t = useT();
    const left = status !== "ok";
    const Icon = isFolderPath(path) ? Folder : FileText;
    const [head, tail] = splitName(fileName(path));
    return (
        <li
            className="flex min-w-0 items-center gap-2 border-t border-border/60 py-1.5 first:border-t-0"
            data-testid="give-file"
            data-status={status}
        >
            <Icon size={13} className="shrink-0 text-secondary" aria-hidden="true" />
            <span
                className={cn("flex min-w-0", left ? "text-muted line-through" : "text-primary")}
                data-tip={visibleText(path)}
            >
                <span className="overflow-hidden text-ellipsis whitespace-pre" data-testid="give-file-head">
                    {visibleText(head)}
                </span>
                {tail !== "" ? (
                    <span className="shrink-0 whitespace-pre" data-testid="give-file-tail">
                        {visibleText(tail)}
                    </span>
                ) : null}
            </span>
            <span className="ml-auto shrink-0 whitespace-pre pl-2 text-muted">
                {left ? t(leftOutKey(status)) : visibleText(fileFolder(path, home, remote))}
            </span>
        </li>
    );
}

export type GiveViewProps = {
    count: number;
    files: { path: string; status: GiveFileStatus }[];
    home: string;
    remote: boolean;
    instruction: string;
    rows: GiveAgentRow[];
    // The agent the developer chose, null while none is.
    chosenId: string;
    scope: FileConfineScope;
    // How many of the files that are named lie outside the scope.
    outside: number;
    checkFailed: boolean;
    blocked: SendBlock;
    // The message's length and the most it may be, for the sentence that says it is too long.
    length: number;
    limit: number;
    // The text of "What the agent receives".
    preview: string;
    open: boolean;
    sending: boolean;
    // wavesrv's sentence when it typed nothing, the one when it typed without Enter, and the one when the message went
    // out while the panel's bar, which says so otherwise, is gone.
    refusal: GiveNotice;
    typed: GiveNotice;
    sent?: GiveNotice;
    inputRef?: React.Ref<HTMLTextAreaElement>;
    onInstruction: (text: string) => void;
    onChoose: (blockId: string) => void;
    onToggle: () => void;
    onSend: () => void;
    onClose: () => void;
};

export function GiveDialogView(props: GiveViewProps) {
    const t = useT();
    const tc = useTCount();
    const inputId = useId();
    const previewId = useId();
    const { blocked, typed, sending, chosenId, rows } = props;
    const answered = typed != null || props.sent != null;
    const noticeRef = useRef<HTMLDivElement>(null);
    // The answer takes the focus the Send button had: the dialog would give it to the Close button that replaces it, and
    // an Enter pressed twice would close the answer before it was read.
    useLayoutEffect(() => {
        if (answered) {
            noticeRef.current?.focus();
        }
    }, [answered]);
    const chosen = rows.find((row) => row.blockId === chosenId);
    const needTip =
        blocked === "need"
            ? t("fileSelect.giveDialog.need")
            : blocked === "checking"
              ? t("fileSelect.giveDialog.checking")
              : undefined;
    return (
        <DialogFrame
            role="file-give"
            title={tc("fileSelect.giveDialog.title", props.count)}
            widthClass="w-[520px]"
            closeButton={{
                label: t("fileSelect.giveDialog.close"),
                onClick: props.onClose,
                testId: "give-close",
                disabled: sending,
            }}
            onEscape={sending ? undefined : props.onClose}
            buttons={
                <>
                    <span className="mr-auto text-11 text-muted" data-testid="give-hint">
                        {chosen != null && !answered
                            ? t("fileSelect.giveDialog.sendHint", { name: agentCallName(chosen.info) })
                            : ""}
                    </span>
                    {!answered ? (
                        <>
                            <MoltenButton
                                variant="secondary"
                                type="button"
                                data-testid="give-cancel"
                                disabled={sending}
                                onClick={props.onClose}
                            >
                                {t("fileSelect.giveDialog.cancel")}
                            </MoltenButton>
                            <span className="inline-flex" data-tip={needTip}>
                                <MoltenButton
                                    variant="primary"
                                    type="button"
                                    className="inline-flex items-center gap-1.5 whitespace-nowrap"
                                    data-testid="give-send"
                                    disabled={blocked != null || sending}
                                    onClick={props.onSend}
                                >
                                    <Bot size={13} aria-hidden="true" />
                                    {t("fileSelect.giveDialog.send")}
                                </MoltenButton>
                            </span>
                        </>
                    ) : (
                        <MoltenButton
                            variant="primary"
                            type="button"
                            data-testid="give-done"
                            onKeyDown={ignoreRepeat}
                            onClick={props.onClose}
                        >
                            {t("fileSelect.giveDialog.close")}
                        </MoltenButton>
                    )}
                </>
            }
        >
            <div>
                <GroupHeader form="label" title={t("fileSelect.giveDialog.files")} count={props.count} />
                <ul className="mt-1.5 max-h-[118px] overflow-auto border-y border-border/60" data-testid="give-files">
                    {props.files.map((file) => (
                        <FileRow
                            key={file.path}
                            path={file.path}
                            status={file.status}
                            home={props.home}
                            remote={props.remote}
                        />
                    ))}
                </ul>
            </div>
            <div className="flex flex-col gap-1.5">
                <label htmlFor={inputId} className="text-secondary">
                    {t("fileSelect.giveDialog.instruction")}
                </label>
                <TextArea
                    ref={props.inputRef}
                    id={inputId}
                    size="lg"
                    fill="sunk"
                    rows={3}
                    spellCheck
                    autoComplete="off"
                    value={props.instruction}
                    readOnly={sending || answered}
                    data-testid="give-instruction"
                    onChange={(e) => props.onInstruction(e.target.value)}
                />
            </div>
            <div>
                <GroupHeader form="label" title={t("fileSelect.giveDialog.agent")} />
                {rows.length > 0 ? (
                    <OptionList
                        className="mt-1.5"
                        aria-label={t("fileSelect.giveDialog.agent")}
                        data-testid="give-agents"
                    >
                        {rows.map((row) => (
                            <AgentRow
                                key={row.blockId}
                                row={row}
                                selected={chosenId === row.blockId}
                                onChoose={props.onChoose}
                            />
                        ))}
                    </OptionList>
                ) : (
                    <div className="mt-1.5 border-y border-border/60 py-3 text-secondary" data-testid="give-no-agent">
                        {t("fileSelect.giveDialog.noAgent")}
                        <div className="mt-0.5 text-11 text-muted">{t("fileSelect.giveDialog.noAgentHint")}</div>
                    </div>
                )}
            </div>
            {props.outside > 0 && props.scope != null ? (
                <Callout tone="warning" flat data-testid="give-outside">
                    {tc(`fileSelect.giveDialog.outside.${props.scope.level}`, props.outside, {
                        name: props.scope.name,
                    })}
                </Callout>
            ) : null}
            {props.checkFailed ? (
                <Callout tone="danger" flat role="alert" data-testid="give-check-failed">
                    {t("fileSelect.giveDialog.checkFailed")}
                </Callout>
            ) : null}
            {blocked === "nofiles" ? (
                <Callout tone="danger" flat data-testid="give-no-files">
                    {t("fileSelect.giveDialog.noFiles")}
                </Callout>
            ) : null}
            {blocked === "toolong" ? (
                <Callout tone="danger" flat data-testid="give-too-long">
                    {t("fileSelect.giveDialog.tooLong", { count: String(props.length), limit: String(props.limit) })}
                </Callout>
            ) : null}
            {props.refusal != null ? (
                <Callout tone="danger" flat role="alert" data-testid="give-refused">
                    {props.refusal.text}
                </Callout>
            ) : null}
            {answered ? (
                <div ref={noticeRef} tabIndex={-1} className="outline-none" data-testid="give-notice">
                    {typed != null ? (
                        <Callout tone="warning" flat role="status" data-testid="give-typed">
                            {typed.text}
                        </Callout>
                    ) : (
                        <Callout tone="info" flat role="status" data-testid="give-sent">
                            {props.sent.text}
                        </Callout>
                    )}
                </div>
            ) : null}
            <div>
                <MoltenButton
                    variant="ghost"
                    size="sm"
                    type="button"
                    className="inline-flex items-center gap-1"
                    active={props.open}
                    aria-expanded={props.open}
                    aria-controls={previewId}
                    data-testid="give-fold"
                    onClick={props.onToggle}
                >
                    {props.open ? (
                        <ChevronDown size={13} aria-hidden="true" />
                    ) : (
                        <ChevronRight size={13} aria-hidden="true" />
                    )}
                    {t("fileSelect.giveDialog.receives")}
                </MoltenButton>
                {props.open ? (
                    <pre
                        id={previewId}
                        className="mt-1.5 whitespace-pre-wrap break-words rounded-4 bg-sink/30 px-2.5 py-2 font-mono text-11 text-primary"
                        data-testid="give-preview"
                    >
                        {props.preview}
                    </pre>
                ) : null}
            </div>
        </DialogFrame>
    );
}

export type GiveDialogProps = {
    // The panel's give model and the draft it keeps: the files (the panel they are listed in, whose tab wavesrv takes,
    // and offers the agents of that tab alone), the words, the agent chosen and the answers. The dialog holds nothing
    // of its own, so that it opens again as it was whenever its window is drawn again.
    model: GiveHostModel;
    draft: GiveDraft;
    // The bound the panel is confined to, null when it has none.
    scope: FileConfineScope;
    // The agents of the panel's tab, as the window knows them.
    agents: AgentStateInfo[];
    home: string;
    client?: GiveClient;
};

type Checked = { key: string; check: GiveCheck };

export function GiveDialog({ model, draft, scope, agents, home, client = RpcGiveClient }: GiveDialogProps) {
    const { panelBlockId, paths, conn, instruction, chosenId, open, sending, refusal, typed, sent, round } = draft;
    const [checked, setChecked] = useState<Checked>(null);
    const [checkFailed, setCheckFailed] = useState(false);
    const inputRef = useRef<HTMLTextAreaElement>(null);
    const key = agentsKey(agents);
    const root = scope?.root ?? "";

    useEffect(() => {
        inputRef.current?.focus();
    }, []);

    useEffect(() => {
        let live = true;
        client
            .check({
                panelblockid: panelBlockId,
                paths,
                conn,
                project: root,
                agentblockids: (agents ?? []).filter((info) => !info.own).map((info) => info.blockid),
            })
            .then(
                (check) => {
                    if (live) {
                        setCheckFailed(false);
                        setChecked({ key, check });
                    }
                },
                () => {
                    if (live) {
                        setCheckFailed(true);
                    }
                }
            );
        return () => {
            live = false;
        };
    }, [panelBlockId, paths.join("\u0000"), conn, root, key, round]);

    // An answer about other agents than those now listed says nothing of the agents of now: their own state stands
    // until a new answer comes, and a file's check does not depend on them.
    const fresh = checked?.key === key ? checked.check : null;
    const rows = giveAgentRows(agents, fresh);
    const chosen = rows.find((row) => row.blockId === chosenId && canReceive(row)) ?? null;
    const limit = checked?.check?.limit || DefaultMessageLimit;
    const blocked = sendBlock(instruction, chosen, fresh, limit);
    const texts = sendableTexts(checked?.check);

    useEffect(() => {
        if (chosenId != null && chosen == null && !sending && typed == null && sent == null) {
            model.patch({ chosenId: null });
        }
    }, [model, chosenId, chosen, sending, typed, sent]);

    const send = () => {
        if (blocked != null || chosen == null || typed != null || sent != null) {
            return;
        }
        void model.send({ blockId: chosen.blockId, pin: chosen.pin, name: agentCallName(chosen.info) });
    };

    return (
        <GiveDialogView
            count={paths.length}
            files={checked?.check?.files ?? paths.map((path) => ({ path, status: "ok" as GiveFileStatus }))}
            home={home}
            remote={!isLocalConnection(conn)}
            instruction={instruction}
            rows={rows}
            chosenId={chosen?.blockId ?? null}
            scope={scope}
            outside={scope != null ? outsideCount(checked?.check) : 0}
            checkFailed={checkFailed}
            blocked={blocked}
            length={messageLength(composeMessage(instruction, texts))}
            limit={limit}
            preview={visibleMessage(composeMessage(instruction === "" ? "…" : instruction, texts))}
            open={open}
            sending={sending}
            refusal={refusal}
            typed={typed}
            sent={sent}
            inputRef={inputRef}
            onInstruction={(text) => model.patch({ instruction: text })}
            onChoose={(blockId) => model.patch({ chosenId: blockId })}
            onToggle={() => model.patch({ open: !open })}
            onSend={send}
            onClose={() => model.close()}
        />
    );
}
