// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The message field under a terminal's conversation (FR-CONV-003, #3070): the text being written, the messages on their way,
// the reason a message was refused, and, when the agent asks for something in its terminal, a line that says so in the field's
// place. A message goes with Enter (Shift+Enter starts a line, and Enter that ends an input method's composition sends
// nothing) or the round control, which turns into the agent's stop while it works and the field is empty. What sends or stops
// is a key or a click handler of this file, named on...: composer-guard.test.ts fails otherwise.

import { useAtomValue } from "jotai";
import { ArrowUp, Square, X } from "lucide-react";
import { lazy, Suspense, useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { answerable, PermitRequest } from "../../companion/companion-permit-model";
import { useTick } from "../../companion/companion-tick";
import { useT } from "../../i18n/i18n";
import { serverText } from "../../i18n/server-text";
import { MoltenButton } from "../../suite/button";
import { Callout } from "../../suite/labels";
import { DominoLoader } from "../../suite/suite";
import { holdDraftField } from "../conversation-draft";
import { holdsQueued, waitAnswered, waitingQuestions, type ConversationState } from "../conversation-model";
import { AddMenu } from "./composer-add";
import { cardInSlot, questionsShownWhole } from "./composer-ask";
import { ContextChip, ModelChip } from "./composer-chips";
import { useKeyClock } from "./composer-fresh";
import { FocusHandoff } from "./composer-handoff";
import { EnlargedImage, ImageStrip } from "./composer-images";
import { keyIntent } from "./composer-keys";
import { optionId } from "./composer-list-id";
import { ComposerFacts, ComposerModel, ComposerNotice, PendingMessage, ShownLine, ShownWhy } from "./composer-model";
import { PermissionSlot } from "./composer-permission";
import { QuestionCard } from "./composer-question";
import "./composer.css";

const PickerList = lazy(() => import("./composer-lists").then((m) => ({ default: m.PickerList })));

// What a paste or a drop brings: the files it holds, nothing it only names. A dropped link or a pasted address is text, which the
// field keeps as it is, and is never fetched.
function filesOf(data: DataTransfer): File[] {
    return Array.from(data?.files ?? []);
}

type Say = (key: string, vars?: Record<string, string>) => string;

function noticeText(t: Say, notice: ComposerNotice): string {
    return notice.localKey ? t(notice.localKey) : serverText(notice.messagetext, notice.message);
}

// What a refusal says waits in the agent's prompt after it, and what sending again does with it. The text alone is the prompt
// MoltenTerm follows, which the next send replaces; whatever the images pasted is a prompt it no longer follows, so the next
// send asks first. A refusal whose own words say what is there sets neither flag, and gets no line of the window's.
function leftLine(t: Say, notice: ComposerNotice, name: string): { testid: string; text: string } | null {
    if (notice.pasted && notice.typed) {
        return { testid: "composer-notice-pasted", text: t("conversation.composer.leftBoth", { name }) };
    }
    if (notice.pasted) {
        return { testid: "composer-notice-pasted", text: t("conversation.composer.leftImages", { name }) };
    }
    if (notice.typed) {
        return { testid: "composer-notice-typed", text: t("conversation.composer.typed", { name }) };
    }
    return null;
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
            {message.images?.length > 0 ? (
                <div className="mt-composer-sent-images" data-testid="composer-sent-images">
                    {message.images.map((image, i) => (
                        <span
                            key={image.id}
                            className="mt-composer-sent-image"
                            data-waiting={message.phase === "sending" ? "" : undefined}
                            data-testid="composer-sent-image"
                        >
                            <img
                                src={image.url}
                                alt={t("conversation.composer.imageAlt", { n: i + 1 })}
                                draggable={false}
                            />
                            {message.phase === "sending" ? (
                                <DominoLoader label={t("conversation.composer.imageWaiting")} />
                            ) : null}
                        </span>
                    ))}
                </div>
            ) : null}
            {message.text !== "" ? <div className="mt-composer-sent-text">{message.text}</div> : null}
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
    const left = leftLine(t, notice, name);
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
                {left != null ? <span data-testid={left.testid}>{left.text}</span> : null}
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

const ShownKeys: Record<ShownLine, string> = {
    waiting: "conversation.composer.shownWaiting",
    menu: "conversation.composer.shownMenu",
    off: "conversation.composer.shownOff",
    expired: "conversation.composer.shownExpired",
    cut: "conversation.composer.shownCut",
};

// The words for a session whose field never comes back (the view writes nothing to its terminal): "the field comes back" and
// "come back to write" are not true of it, so these say what is: the conversation goes on from the terminal.
const ShownReadonlyKeys: Partial<Record<ShownLine, string>> = {
    waiting: "conversation.composer.shownWaitingReadonly",
    menu: "conversation.composer.shownMenuReadonly",
};

// In the field's place: what the agent shows in its terminal, with the way there. The text being written stays. For a session
// with no field to write in, what the agent asks (questions: the record's whole text of them) is drawn here, since no card can
// answer it and the step of the timeline only holds a cut of it.
function Shown({
    why,
    name,
    kept,
    readonly = false,
    questions = [],
    onGoToTerminal,
    onBack,
}: {
    why: ShownLine;
    name: string;
    kept: boolean;
    readonly?: boolean;
    questions?: string[];
    onGoToTerminal: () => void;
    onBack?: () => void;
}) {
    const t = useT();
    const key = (readonly ? ShownReadonlyKeys[why] : null) ?? ShownKeys[why];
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
                {questions.length > 0 ? (
                    <span className="mt-composer-shown-questions" data-testid="composer-shown-questions">
                        {questions.map((question, i) => (
                            <span key={i} className="mt-composer-shown-question">
                                {question}
                            </span>
                        ))}
                    </span>
                ) : null}
                <span>
                    {t(key, { name })}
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
                {(why === "menu" || why === "off") && !readonly ? (
                    <MoltenButton type="button" variant="ghost" size="sm" onClick={onBack} data-testid="composer-back">
                        {t("conversation.composer.back")}
                    </MoltenButton>
                ) : null}
            </span>
        </Callout>
    );
}

// The field of an agent whose terminal takes nothing from here: the box keeps its foot (the model and the share of the context the
// session says), and its words say where the writer writes. Nothing here types, sends or stops.
function ReadonlyBox({
    name,
    model,
    percent,
    onModel,
    onGoToTerminal,
}: {
    name: string;
    model: string;
    percent: number;
    onModel: () => void;
    onGoToTerminal: () => void;
}) {
    const t = useT();
    return (
        <div className="mt-composer-box mt-composer-readonly" role="status" data-testid="composer-readonly">
            <span className="mt-composer-readonly-text">
                <span className="mt-composer-shown-title">{t("conversation.composer.readonlyTitle")}</span>
                <span>{t("conversation.composer.readonly", { name })}</span>
            </span>
            <div className="mt-composer-tools">
                <ModelChip model={model} onClick={onModel} />
                {percent != null ? <ContextChip percent={percent} /> : null}
                <span className="mt-composer-spacer" />
                <MoltenButton
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={onGoToTerminal}
                    data-testid="composer-readonly-goto"
                >
                    {t("conversation.composer.goToTerminal")}
                </MoltenButton>
            </div>
        </div>
    );
}

// In the field's place while the gate holds a request of the agent: its card, or the line that says the time to answer here has
// passed, or that the question is too long to be answered here.
function Ask({
    model,
    slot,
    request,
    name,
    kept,
    now,
    cardRef,
    onGoToTerminal,
}: {
    model: ComposerModel;
    slot: ShownWhy;
    request: PermitRequest;
    name: string;
    kept: boolean;
    now: number;
    cardRef: React.RefObject<HTMLDivElement>;
    onGoToTerminal: () => void;
}) {
    if (request == null) {
        return null;
    }
    if (request.state === "held" && !answerable(request, now)) {
        return <Shown why="expired" name={name} kept={kept} onGoToTerminal={onGoToTerminal} />;
    }
    if (slot !== "question") {
        return <PermissionSlot model={model} request={request} name={name} now={now} cardRef={cardRef} />;
    }
    if (!questionsShownWhole(request.questions)) {
        return <Shown why="cut" name={name} kept={kept} onGoToTerminal={onGoToTerminal} />;
    }
    return <QuestionCard model={model} request={request} name={name} now={now} cardRef={cardRef} />;
}

// What stands in the field's place in this view: the place the model tells, except a wait of a session the view answers
// but does not write to, whose question the transcript shows answered (#3104): that session's own box again, not "Shown in
// the terminal" under the answer. Such an agent runs no hook as its question is answered (ComposerFacts.answers); the wait
// of any other agent keeps the way to the terminal.
export function placeOf(slot: ShownWhy, facts: ComposerFacts, state: ConversationState): ShownWhy {
    if (slot === "waiting" && facts.readonly === true && facts.answers === true && waitAnswered(state)) {
        return "readonly";
    }
    return slot;
}

export function ComposerView({ model, state }: { model: ComposerModel; state: ConversationState }) {
    const t = useT();
    const field = useRef<HTMLTextAreaElement>(null);
    const facts = useAtomValue(model.deps.facts);
    const draft = useAtomValue(model.draftAtom);
    const pending = useAtomValue(model.pendingAtom);
    const notice = useAtomValue(model.shownNoticeAtom);
    const told = useAtomValue(model.slotAtom);
    const slot = placeOf(told, facts, state);
    const control = useAtomValue(model.controlAtom);
    const images = useAtomValue(model.attach.imagesAtom);
    const staging = useAtomValue(model.attach.stagingAtom);
    const viewing = useAtomValue(model.attach.viewerAtom);
    const picker = useAtomValue(model.attach.pickerAtom);
    const caret = useAtomValue(model.attach.caretAtom);
    const request = useAtomValue(model.deps.request);
    const now = useTick(request?.state === "held");
    const hasAgent = facts.agent !== "";
    const listId = useId();
    const [box, setBox] = useState<HTMLDivElement>(null);
    const [dragging, setDragging] = useState(false);
    useKeyClock();
    const card = useRef<HTMLDivElement>(null);
    // The field had the keyboard when it left the screen: the card that takes its place takes the keyboard, on its own element and
    // never on a choice or a button; a field that did not have it leaves the card to a click or a Tab (composer-handoff.ts).
    const handoff = useRef<FocusHandoff>(null);
    if (handoff.current == null) {
        handoff.current = new FocusHandoff();
    }
    // The ref is stable and returns its cleanup: React runs it before the field is taken out of the page, when the field still
    // is, or is not, the element that has the keyboard.
    const fieldRef = useCallback(
        (el: HTMLTextAreaElement) => {
            field.current = el;
            handoff.current.fieldShown();
            return () => {
                handoff.current.fieldLeft(el != null && el === el.ownerDocument.activeElement);
                field.current = null;
                // A list left open would come back with the field, for a word the writer is no longer in.
                model.attach.closePicker();
            };
        },
        [model]
    );
    const cardShown = cardInSlot(slot, request, now);
    useLayoutEffect(() => {
        if (handoff.current.cardTakes(cardShown)) {
            card.current?.focus();
        }
    }, [cardShown, slot]);
    useEffect(() => {
        model.observe(state);
    }, [model, state]);
    // The gate holds the terminal's requests and the agent's questions for a window only while it says it shows them.
    useEffect(() => {
        if (!hasAgent) {
            return;
        }
        return model.startWatching();
    }, [model, hasAgent]);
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
    // The text a choice of a list wrote is already in the field: the caret goes after it, where the writer keeps typing.
    useLayoutEffect(() => {
        const el = field.current;
        if (caret == null || el == null || el.value !== caret.text) {
            return;
        }
        el.focus();
        el.setSelectionRange(caret.pos, caret.pos);
        model.attach.clearCaret();
    }, [caret, draft, model]);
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
    const onChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
        model.edit(e.target.value);
        model.attach.followCaretFromGesture(e.target.value, e.target.selectionStart);
    };
    const onSelect = (e: React.SyntheticEvent<HTMLTextAreaElement>) =>
        model.attach.followCaretFromGesture(e.currentTarget.value, e.currentTarget.selectionStart);
    const onBlur = () => model.attach.closePicker();
    const onPaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
        const files = filesOf(e.clipboardData);
        // A paste that holds text too is a paste of text: a copied cell or a copied page comes with a picture of itself.
        if (files.length === 0 || e.clipboardData.getData("text/plain") !== "") {
            return;
        }
        e.preventDefault();
        model.attach.addImagesFromGesture(files);
    };
    const onDragOver = (e: React.DragEvent<HTMLDivElement>) => {
        if (!Array.from(e.dataTransfer?.types ?? []).includes("Files")) {
            return;
        }
        e.preventDefault();
        setDragging(true);
    };
    const onDragLeave = (e: React.DragEvent<HTMLDivElement>) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node)) {
            setDragging(false);
        }
    };
    const onDrop = (e: React.DragEvent<HTMLDivElement>) => {
        setDragging(false);
        const files = filesOf(e.dataTransfer);
        if (files.length === 0) {
            return;
        }
        e.preventDefault();
        model.attach.addImagesFromGesture(files);
    };
    const onChooseOption = (index: number) => {
        model.attach.chooseFromPicker(index);
        field.current?.focus();
    };
    const onPointOption = (index: number) => model.attach.pointPicker(index);
    const onFocusField = () => field.current?.focus();
    const onModelClick = () => model.goToTerminal();
    const onOpenImage = (id: string) => model.attach.openViewer(id);
    const onRemoveImage = (id: string) => model.attach.removeImage(id);
    const onCloseViewer = () => model.attach.closeViewer();
    // The lists keep the arrows, Enter, Tab and Escape while one is open; with none, the keys are the field's own.
    const listKey = (e: React.KeyboardEvent<HTMLTextAreaElement>): boolean => {
        if (picker == null || e.nativeEvent.isComposing) {
            return false;
        }
        const plain = !e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey;
        if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            model.attach.movePicker(e.key === "ArrowDown" ? 1 : -1);
            return true;
        }
        if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            model.attach.dismissPicker();
            return true;
        }
        const takes = e.key === "Enter" ? model.attach.pickerTakesEnter() : model.attach.pickerTakesTab();
        if (plain && (e.key === "Enter" || e.key === "Tab") && takes) {
            e.preventDefault();
            model.attach.chooseFromPicker();
            return true;
        }
        return false;
    };
    const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
        if (listKey(e)) {
            return;
        }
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
                {slot === "question" || slot === "permission" ? (
                    <Ask
                        model={model}
                        slot={slot}
                        request={request}
                        name={name}
                        kept={draft.trim() !== ""}
                        now={now}
                        cardRef={card}
                        onGoToTerminal={onGoToTerminalClick}
                    />
                ) : slot === "readonly" ? (
                    <ReadonlyBox
                        name={name}
                        model={facts.model || state?.session?.model || ""}
                        percent={state?.context?.percent}
                        onModel={onModelClick}
                        onGoToTerminal={onGoToTerminalClick}
                    />
                ) : slot !== "" ? (
                    <Shown
                        why={slot}
                        name={name}
                        kept={facts.readonly !== true && draft.trim() !== ""}
                        readonly={facts.readonly === true}
                        questions={slot === "waiting" && facts.readonly === true ? waitingQuestions(state) : []}
                        onGoToTerminal={onGoToTerminalClick}
                        onBack={onBackClick}
                    />
                ) : (
                    <div
                        ref={setBox}
                        className="mt-composer-box"
                        data-dragging={dragging ? "" : undefined}
                        onDragOver={onDragOver}
                        onDragLeave={onDragLeave}
                        onDrop={onDrop}
                        data-testid="composer-box"
                    >
                        <ImageStrip images={images} staging={staging} onOpen={onOpenImage} onRemove={onRemoveImage} />
                        <textarea
                            ref={fieldRef}
                            className="mt-composer-field"
                            rows={1}
                            value={draft}
                            onChange={onChange}
                            onSelect={onSelect}
                            onBlur={onBlur}
                            onPaste={onPaste}
                            onKeyDown={onKeyDown}
                            placeholder={t(
                                facts.working
                                    ? "conversation.composer.placeholderWorking"
                                    : "conversation.composer.placeholder",
                                { name }
                            )}
                            aria-label={t("conversation.composer.label", { name })}
                            aria-autocomplete={picker != null ? "list" : undefined}
                            aria-controls={picker != null ? listId : undefined}
                            aria-activedescendant={
                                picker != null && picker.status === "ready" ? optionId(listId, picker.index) : undefined
                            }
                            data-conv-input=""
                            data-testid="composer-field"
                        />
                        {dragging ? (
                            <div className="mt-composer-drop" aria-hidden data-testid="composer-drop">
                                {t("conversation.composer.imageDrop")}
                            </div>
                        ) : null}
                        <div className="mt-composer-tools">
                            <AddMenu model={model} focusField={onFocusField} />
                            <ModelChip model={facts.model || state?.session?.model || ""} onClick={onModelClick} />
                            {state?.context != null ? <ContextChip percent={state.context.percent} /> : null}
                            <span className="mt-composer-spacer" />
                            {control.kind === "stop" ? (
                                <MoltenButton
                                    type="button"
                                    variant="secondary"
                                    className="mt-composer-round"
                                    disabled={control.disabled}
                                    aria-label={t(
                                        holdsQueued(state)
                                            ? "conversation.composer.stopQueued"
                                            : "conversation.composer.stop",
                                        { name }
                                    )}
                                    data-tip={t(
                                        holdsQueued(state)
                                            ? "conversation.composer.stopQueued"
                                            : "conversation.composer.stop",
                                        { name }
                                    )}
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
                        {picker != null && box != null ? (
                            <Suspense fallback={null}>
                                <PickerList
                                    picker={picker}
                                    anchor={box}
                                    listId={listId}
                                    onChoose={onChooseOption}
                                    onPoint={onPointOption}
                                />
                            </Suspense>
                        ) : null}
                    </div>
                )}
                {viewing !== "" ? (
                    <EnlargedImage
                        image={images.find((i) => i.id === viewing)}
                        n={images.findIndex((i) => i.id === viewing) + 1}
                        onClose={onCloseViewer}
                    />
                ) : null}
            </div>
        </div>
    );
}
