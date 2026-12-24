// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The message field under a terminal's conversation (FR-CONV-003, #3070): the text being written, the messages on their way,
// the reason a message was refused, and, when the agent asks for something in its terminal, a line that says so in the field's
// place. A message goes with Enter (Shift+Enter starts a line, and Enter that ends an input method's composition sends
// nothing) or the round control, which turns into the agent's stop while it works and the field is empty. What sends or stops
// is a key or a click handler of this file, named on...: composer-guard.test.ts fails otherwise.

import { useAtomValue } from "jotai";
import { ArrowUp, Square, X } from "lucide-react";
import { useEffect, useLayoutEffect, useRef } from "react";
import { useT } from "../../i18n/i18n";
import { serverText } from "../../i18n/server-text";
import { MoltenButton } from "../../suite/button";
import { Callout } from "../../suite/labels";
import { DominoLoader } from "../../suite/suite";
import { holdDraftField } from "../conversation-draft";
import type { ConversationState } from "../conversation-model";
import { keyIntent } from "./composer-keys";
import { ComposerModel, ComposerNotice, PendingMessage, ShownWhy } from "./composer-model";
import "./composer.css";

type Say = (key: string, vars?: Record<string, string>) => string;

function noticeText(t: Say, notice: ComposerNotice): string {
    return notice.localKey ? t(notice.localKey) : serverText(notice.messagetext, notice.message);
}

function Sent({
    message,
    quiet,
    onGoToTerminal,
    onClose,
}: {
    message: PendingMessage;
    // The state line of the conversation draws the waiting domino already: this note says where the message is, no more.
    quiet: boolean;
    onGoToTerminal: () => void;
    onClose: () => void;
}) {
    const t = useT();
    const unseen = message.phase === "unseen";
    return (
        <div className="mt-composer-sent" data-testid="composer-sent" data-phase={message.phase}>
            <div className="mt-composer-sent-text">{message.text}</div>
            <div className="mt-composer-sent-note" role="status">
                {unseen || quiet ? null : <DominoLoader />}
                <span>{t(unseen ? "conversation.composer.unseen" : "conversation.composer.sending")}</span>
                {unseen ? (
                    <span className="mt-composer-sent-actions">
                        <MoltenButton
                            type="button"
                            variant="ghost"
                            size="sm"
                            tone="accent"
                            onClick={onGoToTerminal}
                            data-testid="composer-sent-goto"
                        >
                            {t("conversation.composer.goToTerminal")}
                        </MoltenButton>
                        <MoltenButton
                            type="button"
                            variant="icon"
                            size="sm"
                            aria-label={t("conversation.composer.close")}
                            data-tip={t("conversation.composer.close")}
                            onClick={onClose}
                            data-testid="composer-sent-close"
                        >
                            <X size={12} aria-hidden />
                        </MoltenButton>
                    </span>
                ) : null}
            </div>
        </div>
    );
}

function Notice({
    notice,
    name,
    onClearAndSend,
    onStop,
    onGoToTerminal,
    onClose,
}: {
    notice: ComposerNotice;
    name: string;
    onClearAndSend: () => void;
    onStop: () => void;
    onGoToTerminal: () => void;
    onClose: () => void;
}) {
    const t = useT();
    return (
        <Callout
            tone="warning"
            compact
            plain
            role="alert"
            className="mt-composer-notice"
            data-testid="composer-notice"
            data-reason={notice.reason}
        >
            <span className="mt-composer-notice-text">
                <span data-testid="composer-notice-text">{noticeText(t, notice)}</span>
                {notice.typed ? (
                    <span data-testid="composer-notice-typed">{t("conversation.composer.typed", { name })}</span>
                ) : null}
            </span>
            <span className="mt-composer-actions">
                {notice.offer === "clear" ? (
                    <MoltenButton
                        type="button"
                        variant="secondary"
                        size="sm"
                        onClick={onClearAndSend}
                        data-testid="composer-clear"
                    >
                        {t("conversation.composer.clearAndSend")}
                    </MoltenButton>
                ) : null}
                {notice.offer === "interrupt" ? (
                    <MoltenButton
                        type="button"
                        variant="secondary"
                        size="sm"
                        onClick={onStop}
                        data-testid="composer-notice-stop"
                    >
                        {t("conversation.composer.stop", { name })}
                    </MoltenButton>
                ) : null}
                {notice.offer === "goto" ? (
                    <MoltenButton
                        type="button"
                        variant="secondary"
                        size="sm"
                        onClick={onGoToTerminal}
                        data-testid="composer-notice-goto"
                    >
                        {t("conversation.composer.goToTerminal")}
                    </MoltenButton>
                ) : null}
                <MoltenButton
                    type="button"
                    variant="icon"
                    size="sm"
                    aria-label={t("conversation.composer.close")}
                    data-tip={t("conversation.composer.close")}
                    onClick={onClose}
                    data-testid="composer-notice-close"
                >
                    <X size={12} aria-hidden />
                </MoltenButton>
            </span>
        </Callout>
    );
}

const ShownKeys: Record<Exclude<ShownWhy, "">, string> = {
    waiting: "conversation.composer.shownWaiting",
    menu: "conversation.composer.shownMenu",
    off: "conversation.composer.shownOff",
};

// In the field's place: what the agent shows in its terminal, with the way there. The text being written stays.
function Shown({
    why,
    name,
    kept,
    onGoToTerminal,
    onBack,
}: {
    why: Exclude<ShownWhy, "">;
    name: string;
    kept: boolean;
    onGoToTerminal: () => void;
    onBack: () => void;
}) {
    const t = useT();
    return (
        <Callout
            tone="info"
            plain
            role="status"
            className="mt-composer-shown"
            data-testid="composer-shown"
            data-why={why}
        >
            <span className="mt-composer-shown-text">
                <span className="mt-composer-shown-title">{t("conversation.composer.shownTitle")}</span>
                <span>
                    {t(ShownKeys[why], { name })}
                    {kept ? ` ${t("conversation.composer.shownKept")}` : ""}
                </span>
            </span>
            <span className="mt-composer-actions">
                <MoltenButton
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={onGoToTerminal}
                    data-testid="composer-shown-goto"
                >
                    {t("conversation.composer.goToTerminal")}
                </MoltenButton>
                {why !== "waiting" ? (
                    <MoltenButton type="button" variant="ghost" size="sm" onClick={onBack} data-testid="composer-back">
                        {t("conversation.composer.back")}
                    </MoltenButton>
                ) : null}
            </span>
        </Callout>
    );
}

export function ComposerView({ model, state }: { model: ComposerModel; state: ConversationState }) {
    const t = useT();
    const field = useRef<HTMLTextAreaElement>(null);
    const facts = useAtomValue(model.deps.facts);
    const draft = useAtomValue(model.draftAtom);
    const pending = useAtomValue(model.pendingAtom);
    const notice = useAtomValue(model.shownNoticeAtom);
    const slot = useAtomValue(model.slotAtom);
    const control = useAtomValue(model.controlAtom);
    useEffect(() => {
        model.observe(state);
    }, [model, state]);
    const showsField = facts.agent !== "" && slot === "";
    // The seam of the starting points and the hand-offs (conversation-draft.ts): held while the field is on screen. The text
    // is already in the kept draft the field reads; this puts the writer in the field, at the end of it.
    const caretToEnd = useRef("");
    useLayoutEffect(() => {
        const el = field.current;
        if (el == null || caretToEnd.current === "" || el.value !== caretToEnd.current) {
            return;
        }
        caretToEnd.current = "";
        el.setSelectionRange(el.value.length, el.value.length);
    }, [draft]);
    useEffect(() => {
        if (!showsField) {
            return;
        }
        return holdDraftField(model.blockId, (text) => {
            const el = field.current;
            if (el == null) {
                return;
            }
            el.focus();
            if (el.value === text) {
                el.setSelectionRange(text.length, text.length);
                return;
            }
            caretToEnd.current = text;
        });
    }, [model, showsField]);
    if (facts.agent === "") {
        return null;
    }
    const name = facts.name;
    const onChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => model.edit(e.target.value);
    const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
        const intent = keyIntent({
            key: e.key,
            shiftKey: e.shiftKey,
            altKey: e.altKey,
            ctrlKey: e.ctrlKey,
            metaKey: e.metaKey,
            isComposing: e.nativeEvent.isComposing,
            keyCode: e.keyCode,
        });
        if (intent !== "send") {
            return;
        }
        e.preventDefault();
        model.sendFromField();
    };
    const onSendClick = () => {
        model.sendFromField();
        field.current?.focus();
    };
    const onStopClick = () => model.stopFromField();
    const onClearAndSendClick = () => {
        model.sendFromFieldAfterClearing();
        field.current?.focus();
    };
    const onGoToTerminalClick = () => model.goToTerminal();
    const onBackClick = () => model.leaveMenu();
    const onCloseNoticeClick = () => model.dismissNotice();
    return (
        <div className="mt-composer" data-testid="conversation-composer">
            <div className="mt-composer-col">
                {pending.length > 0 ? (
                    <div role="group" aria-label={t("conversation.composer.sentList")} className="mt-composer-group">
                        {pending.map((message) => (
                            <Sent
                                key={message.id}
                                message={message}
                                quiet={facts.lineLoads === true}
                                onGoToTerminal={onGoToTerminalClick}
                                onClose={() => model.dismissPending(message.id)}
                            />
                        ))}
                    </div>
                ) : null}
                {notice != null ? (
                    <Notice
                        notice={notice}
                        name={name}
                        onClearAndSend={onClearAndSendClick}
                        onStop={onStopClick}
                        onGoToTerminal={onGoToTerminalClick}
                        onClose={onCloseNoticeClick}
                    />
                ) : null}
                {slot !== "" ? (
                    <Shown
                        why={slot}
                        name={name}
                        kept={draft.trim() !== ""}
                        onGoToTerminal={onGoToTerminalClick}
                        onBack={onBackClick}
                    />
                ) : (
                    <div className="mt-composer-box">
                        <textarea
                            ref={field}
                            className="mt-composer-field"
                            rows={1}
                            value={draft}
                            onChange={onChange}
                            onKeyDown={onKeyDown}
                            placeholder={t(
                                facts.working
                                    ? "conversation.composer.placeholderWorking"
                                    : "conversation.composer.placeholder",
                                { name }
                            )}
                            aria-label={t("conversation.composer.label", { name })}
                            data-conv-input=""
                            data-testid="composer-field"
                        />
                        <div className="mt-composer-tools">
                            <span className="mt-composer-spacer" />
                            {control.kind === "stop" ? (
                                <MoltenButton
                                    type="button"
                                    variant="secondary"
                                    className="mt-composer-round"
                                    disabled={control.disabled}
                                    aria-label={t("conversation.composer.stop", { name })}
                                    data-tip={t("conversation.composer.stop", { name })}
                                    onClick={onStopClick}
                                    data-testid="composer-stop"
                                >
                                    <Square size={14} fill="currentColor" aria-hidden />
                                </MoltenButton>
                            ) : (
                                <MoltenButton
                                    type="button"
                                    variant="primary"
                                    className="mt-composer-round"
                                    disabled={control.disabled}
                                    data-hidden={control.kind === "none" ? "" : undefined}
                                    aria-label={t("conversation.composer.send")}
                                    data-tip={t("conversation.composer.send")}
                                    onClick={onSendClick}
                                    data-testid="composer-send"
                                >
                                    <ArrowUp size={18} strokeWidth={2.5} aria-hidden />
                                </MoltenButton>
                            )}
                        </div>
                    </div>
                )}
            </div>
        </div>
    );
}
