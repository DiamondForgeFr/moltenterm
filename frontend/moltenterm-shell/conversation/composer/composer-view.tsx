// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The message field under a terminal's conversation (FR-CONV-003, #3070, #3159, #842): the text being written with the marks of
// its images and of the agents it names, the messages on their way, the reason a message was refused, and, when the agent asks
// for something in its terminal, a line that says so in the field's place. A message goes with Enter (Shift+Enter starts a line,
// and Enter that ends an input method's composition sends nothing) or the square control at the right of its foot; the agent's
// stop stands beside it as long as the agent works. What sends or stops is a key or a click handler of this file, named on...:
// composer-guard.test.ts fails otherwise.

import { useAtomValue } from "jotai";
import { ArrowUp, Square, X } from "lucide-react";
import { lazy, Suspense, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { answerable, PermitRequest } from "../../companion/companion-permit-model";
import { useTick } from "../../companion/companion-tick";
import { useT } from "../../i18n/i18n";
import { serverText } from "../../i18n/server-text";
import { MoltenButton } from "../../suite/button";
import { Callout, Tag } from "../../suite/labels";
import { DominoLoader } from "../../suite/suite";
import { holdDraftField } from "../conversation-draft";
import { holdsQueued, waitAnswered, waitingQuestions, type ConversationState } from "../conversation-model";
import { ImageMark } from "../image-mark";
import { whenRested } from "../live/live-rest";
import { LiveFrame } from "../live/live-view";
import { AgentMark } from "./agent-mark";
import type { Mention } from "./composer-agents";
import { cardInSlot, questionsShownWhole } from "./composer-ask";
import { AgentsButton } from "./composer-at-work";
import { visibleOf, type Chosen, type DraftImage } from "./composer-attach";
import { ContextButton } from "./composer-chips";
import { editorOf, FieldText, goneWords, imageName, MarkedText } from "./composer-field";
import { useKeyClock } from "./composer-fresh";
import { FocusHandoff } from "./composer-handoff";
import { EnlargedImage } from "./composer-images";
import { keyIntent } from "./composer-keys";
import { optionId } from "./composer-list-id";
import {
    imageMarksOf,
    isAgentMark,
    isMark,
    isPickedMark,
    markKeyIntent,
    marksOf,
    textToCopy,
    type PickedMark,
} from "./composer-marks";
import { ComposerFacts, ComposerModel, ComposerNotice, PendingMessage, ShownLine, ShownWhy } from "./composer-model";
import { PermissionSlot } from "./composer-permission";
import { QuestionCard } from "./composer-question";
import { MaxImages } from "./composer-types";
import "./composer.css";
import { outWords, type OutMessage } from "./outbox";

const PickerList = lazy(() => import("./composer-lists").then((m) => ({ default: m.PickerList })));

// What a paste or a drop brings: the files it holds, nothing it only names. A dropped link or a pasted address is text, which the
// field keeps as it is, and is never fetched.
function filesOf(data: DataTransfer): File[] {
    return Array.from(data?.files ?? []);
}

// What a copy of the field carries beside its words: the text with its marks, for a paste in the same field, which moves an
// image. Anywhere else the marks mean nothing, and the words are what is pasted.
const FieldTextType = "application/x-moltenterm-message";

function fieldTextOf(data: DataTransfer, blockId: string): string {
    const raw = data.getData(FieldTextType);
    if (raw === "") {
        return "";
    }
    try {
        const held = JSON.parse(raw) as { field?: string; text?: string };
        return held.field === blockId && typeof held.text === "string" ? held.text : "";
    } catch {
        return "";
    }
}

// Under this width, the field's words are the short ones.
const WideFieldPx = 470;

function useNarrow(box: HTMLElement): boolean {
    const [narrow, setNarrow] = useState(false);
    useLayoutEffect(() => {
        if (box == null || typeof ResizeObserver !== "function") {
            return;
        }
        const measure = () => setNarrow(box.clientWidth <= WideFieldPx);
        measure();
        const watcher = new ResizeObserver(measure);
        watcher.observe(box);
        return () => watcher.disconnect();
    }, [box]);
    return narrow;
}

type Say = (key: string, vars?: Record<string, string>) => string;

function noticeText(t: Say, notice: ComposerNotice): string {
    return notice.localKey ? t(notice.localKey, notice.localVars) : serverText(notice.messagetext, notice.message);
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

// What a message that holds more images than one may says of them, whatever it is being told about: nothing goes before the
// writer chose which ones stay.
function overLine(t: Say, notice: ComposerNotice): string {
    const over = (notice.images ?? 0) - MaxImages;
    if (over <= 0) {
        return "";
    }
    return t("conversation.composer.imageOver", {
        n: String(notice.images),
        max: String(MaxImages),
        over: String(over),
    });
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
    const words = <MessageWords text={message.text} images={message.images ?? []} mentions={message.mentions} />;
    if (message.taken) {
        return (
            <div className="mt-composer-sent" data-testid="composer-sent" data-phase="taken">
                {words}
            </div>
        );
    }
    return (
        <div className="mt-composer-sent" data-testid="composer-sent" data-phase={message.phase}>
            {words}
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

// The text of a message that left the field, with its images and the agents it names.
function MessageWords({ text, images, mentions }: { text: string; images: DraftImage[]; mentions?: Mention[] }) {
    const t = useT();
    const [viewing, setViewing] = useState("");
    return (
        <>
            <div className="mt-composer-sent-text">
                <MarkedText
                    text={text}
                    images={images}
                    mentions={mentions}
                    agent={(mention) => <AgentMark mention={mention} />}
                >
                    {(image, n, mark) => (
                        <ImageMark
                            n={n}
                            src={image?.url ?? ""}
                            name={imageName(image)}
                            gone={image?.gone}
                            goneWords={goneWords(t, image, n)}
                            onOpen={() => setViewing(mark)}
                        />
                    )}
                </MarkedText>
            </div>
            <EnlargedImage
                image={images.find((image) => image.mark === viewing)}
                n={images.findIndex((image) => image.mark === viewing) + 1}
                onClose={() => setViewing("")}
            />
        </>
    );
}

// A message that waits for the agent: where it is, why when it is not its turn alone, and what the writer can do with it.
function Waiting({
    message,
    first,
    agent,
    model,
}: {
    message: OutMessage;
    first: boolean;
    agent: string;
    model: ComposerModel;
}) {
    const t = useT();
    const { item } = message;
    const onSendWaitingClick = () => model.sendFromOutbox(item.id);
    const onCancelClick = () => model.cancelFromOutbox(item.id);
    const words = outWords(t, item, first, agent !== "" ? agent : (item.agentname ?? ""));
    return (
        <div
            className="mt-composer-sent"
            role="article"
            aria-label={t("conversation.queuedMessage")}
            data-testid="composer-waiting"
            data-waits=""
            data-reason={item.reason}
        >
            <MessageWords text={message.text} images={message.images} mentions={message.mentions} />
            <div className="mt-composer-sent-note" role="status">
                {words.tag !== "" ? (
                    <Tag pattern="dashed">{words.tag}</Tag>
                ) : (
                    <>
                        <DominoLoader />
                        <span>{t("conversation.outbox.cancelling")}</span>
                    </>
                )}
                {words.why !== "" ? <span data-testid="composer-waiting-why">{words.why}</span> : null}
                <span className="mt-composer-sent-actions" hidden={!words.cancels}>
                    {words.act !== "" ? (
                        <MoltenButton
                            type="button"
                            variant="ghost"
                            size="sm"
                            tone="accent"
                            onClick={onSendWaitingClick}
                            data-testid="composer-waiting-send"
                        >
                            {t(words.act === "anyway" ? "conversation.outbox.sendAnyway" : "conversation.outbox.send")}
                        </MoltenButton>
                    ) : null}
                    {words.cancels ? (
                        <MoltenButton
                            type="button"
                            variant="ghost"
                            size="sm"
                            data-tip={t("conversation.outbox.cancelTip")}
                            onClick={onCancelClick}
                            data-testid="composer-waiting-cancel"
                        >
                            {t("conversation.outbox.cancel")}
                        </MoltenButton>
                    ) : null}
                </span>
            </div>
        </div>
    );
}

function Notice({
    notice,
    name,
    onClearAndSend,
    onSendAnyway,
    onSendAgain,
    onStop,
    onGoToTerminal,
    onRestart,
    onClose,
}: {
    notice: ComposerNotice;
    name: string;
    onClearAndSend: () => void;
    onSendAnyway: () => void;
    onSendAgain: () => void;
    onStop: () => void;
    onGoToTerminal: () => void;
    onRestart: () => void;
    onClose: () => void;
}) {
    const t = useT();
    const left = leftLine(t, notice, name);
    const over = overLine(t, notice);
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
                {over !== "" ? <span data-testid="composer-notice-over">{over}</span> : null}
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
                {notice.offer === "anyway" ? (
                    <MoltenButton
                        type="button"
                        variant="secondary"
                        size="sm"
                        onClick={onSendAnyway}
                        data-testid="composer-anyway"
                    >
                        {t("conversation.composer.sendAnyway")}
                    </MoltenButton>
                ) : null}
                {notice.offer === "again" ? (
                    <MoltenButton
                        type="button"
                        variant="secondary"
                        size="sm"
                        onClick={onSendAgain}
                        data-testid="composer-again"
                    >
                        {t("conversation.composer.sendAgain")}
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
                {notice.offer === "restart" ? (
                    <MoltenButton
                        type="button"
                        variant="secondary"
                        size="sm"
                        onClick={onRestart}
                        data-testid="composer-notice-restart"
                    >
                        {t("termupdate.dialog.restart", { agent: name })}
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

// The field of an agent whose terminal takes nothing from here: the box keeps its foot (the share of the context the session
// says), and its words say where the writer writes. Nothing here types, sends or stops.
function ReadonlyBox({
    name,
    percent,
    onContext,
    agents,
    onGoToTerminal,
}: {
    name: string;
    percent: number;
    onContext: () => void;
    agents: React.ReactNode;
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
                <ContextButton percent={percent} onClick={onContext} />
                {agents}
                <span className="mt-composer-spacer" />
                <MoltenButton
                    type="button"
                    variant="secondary"
                    size="sm"
                    className="mt-composer-readonly-goto"
                    onClick={onGoToTerminal}
                    data-testid="composer-readonly-goto"
                >
                    {t("conversation.composer.goToTerminal")}
                </MoltenButton>
            </div>
        </div>
    );
}

// In the field's place while the gate knows a request of the agent: its card. The line that says the time to answer here has
// passed, or that the question is too long, is only for an agent whose own screen cannot be read here (slotAtom).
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
        return (
            <PermissionSlot
                model={model}
                request={request}
                name={name}
                now={now}
                noTerminal={model.showsScreen()}
                cardRef={cardRef}
            />
        );
    }
    if (!questionsShownWhole(request.questions)) {
        return <Shown why="cut" name={name} kept={kept} onGoToTerminal={onGoToTerminal} />;
    }
    return <QuestionCard model={model} request={request} name={name} cardRef={cardRef} />;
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
    const out = useAtomValue(model.outAtom);
    const waiting = useMemo(() => model.outboxIn(state, out), [model, state, out]);
    const late = useAtomValue(model.lateAtom);
    // The message that was just sent is in view.
    const group = useRef<HTMLDivElement>(null);
    const newest = waiting.at(-1)?.item.id;
    useEffect(() => {
        if (newest != null && group.current != null) {
            group.current.scrollTop = group.current.scrollHeight;
        }
    }, [newest]);
    const notice = useAtomValue(model.shownNoticeAtom);
    const told = useAtomValue(model.slotAtom);
    const slot = placeOf(told, facts, state);
    const control = useAtomValue(model.controlAtom);
    const images = useAtomValue(model.attach.imagesAtom);
    const mentions = useAtomValue(model.attach.mentionsAtom);
    const viewing = useAtomValue(model.attach.viewerAtom);
    const picker = useAtomValue(model.attach.pickerAtom);
    const caret = useAtomValue(model.attach.caretAtom);
    const request = useAtomValue(model.deps.request);
    const now = useTick(request?.state === "held");
    useLayoutEffect(() => model.timePasses(), [model, request, now]);
    const hasAgent = facts.agent !== "";
    const listId = useId();
    const [box, setBox] = useState<HTMLDivElement>(null);
    const [dragging, setDragging] = useState(false);
    // The mark the arrows stopped on: the field's selection is that one character, and its preview shows.
    const [picked, setPicked] = useState<PickedMark>(null);
    const narrow = useNarrow(box);
    const imageInput = useRef<HTMLInputElement>(null);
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
            const letGo = model.attach.holdEditor(editorOf(el));
            const at = model.attach.caretOnShow(el.value);
            el.setSelectionRange(at, at);
            return () => {
                model.attach.leavesCaret(el.value, el.selectionEnd);
                handoff.current.fieldLeft(el != null && el === el.ownerDocument.activeElement);
                field.current = null;
                letGo();
                setPicked(null);
                // A list left open would come back with the field, for a word the writer is no longer in.
                model.attach.closePicker();
            };
        },
        [model]
    );
    const live = useAtomValue(model.live.viewAtom);
    const root = useRef<HTMLDivElement>(null);
    const liveFrame = useRef<HTMLDivElement>(null);
    // The agent's screen left with the keyboard: the field takes it, once what was typed for the agent is over.
    const liveLeft = useRef(false);
    const untouched = useRef(true);
    // The composer itself has the keyboard for that while: a screen that comes back meanwhile has it again.
    const handing = useRef(false);
    const resting = useRef<() => void>(null);
    const liveLeaves = useCallback((hadKeyboard: boolean) => {
        liveLeft.current = hadKeyboard;
        handoff.current.fieldLeft(hadKeyboard);
    }, []);
    useLayoutEffect(() => {
        return model.live.start();
    }, [model]);
    // A conversation that comes in front with no field gives the keyboard to its list. Until the developer does something there,
    // the agent's screen takes it from the list when it comes, at once or a moment later.
    useLayoutEffect(() => {
        const conversation = root.current?.closest("[data-conv-focus]");
        const touch = () => {
            untouched.current = false;
        };
        conversation?.addEventListener("keydown", touch, true);
        conversation?.addEventListener("pointerdown", touch, true);
        return () => {
            conversation?.removeEventListener("keydown", touch, true);
            conversation?.removeEventListener("pointerdown", touch, true);
        };
    }, [hasAgent]);
    useEffect(() => () => resting.current?.(), []);
    const cardShown = cardInSlot(slot, request, now);
    useLayoutEffect(() => {
        const fromLive = liveLeft.current;
        liveLeft.current = false;
        resting.current?.();
        const handed = handing.current && root.current === document.activeElement;
        handing.current = false;
        const takes = handoff.current.cardTakes(cardShown || slot === "live");
        if (slot === "live") {
            const conversation = root.current?.closest("[data-conv-focus]");
            if (takes || handed || (untouched.current && conversation?.contains(document.activeElement))) {
                liveFrame.current?.focus({ preventScroll: true });
            }
            untouched.current = false;
            return;
        }
        if (takes) {
            card.current?.focus();
            return;
        }
        if (!fromLive) {
            return;
        }
        const holder = root.current;
        holder?.focus({ preventScroll: true });
        handing.current = true;
        resting.current = whenRested(() => {
            handing.current = false;
            if (holder === document.activeElement) {
                field.current?.focus();
            }
            return true;
        });
    }, [cardShown, slot]);
    useEffect(() => {
        model.observe(state);
    }, [model, state]);
    // The gate holds the agent's questions, and the requests of an agent whose dialog waits for the hook, only while a window
    // says it shows them.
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
        if (!caret.quiet) {
            el.focus();
        }
        el.setSelectionRange(caret.pos, caret.pos);
        model.attach.clearCaret();
    }, [caret, draft, model]);
    useEffect(() => {
        if (!showsField) {
            return;
        }
        return holdDraftField(model.blockId, () => {
            const el = field.current;
            if (el == null) {
                return;
            }
            // The draft, not the text that was given: the images it held stay after it.
            const text = model.text();
            el.focus();
            if (el.value === text) {
                el.setSelectionRange(text.length, text.length);
                return;
            }
            caretToEnd.current = text;
        });
    }, [model, showsField]);
    const name = facts.name;
    const messages =
        pending.length > 0 || waiting.length > 0 || late ? (
            <div
                ref={group}
                role="group"
                aria-label={t("conversation.composer.sentList")}
                className="mt-composer-group"
            >
                {pending.map((message) => (
                    <Sent
                        key={message.id}
                        message={message}
                        quiet={facts.lineLoads === true}
                        onGoToTerminal={() => model.goToTerminal()}
                        onClose={() => model.dismissPending(message.id)}
                    />
                ))}
                {late ? (
                    <div className="mt-composer-sent-note" role="status" data-testid="composer-late">
                        {t("conversation.outbox.late", { agent: name })}
                    </div>
                ) : null}
                {waiting.map((message, i) => (
                    <Waiting key={message.item.id} message={message} first={i === 0} agent={name} model={model} />
                ))}
            </div>
        ) : null;
    if (facts.agent === "") {
        // What waits for an agent that stopped goes to the next one, and can be taken back meanwhile.
        return waiting.length === 0 ? null : (
            <div ref={root} className="mt-composer" tabIndex={-1} data-testid="conversation-composer">
                <div className="mt-composer-col">{messages}</div>
            </div>
        );
    }
    const onChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
        const el = e.target;
        setPicked(null);
        // An undo that brings an image back leaves it selected: the next letter would take it out again.
        const undone = (e.nativeEvent as InputEvent).inputType?.startsWith("history") === true;
        if (undone && isMark(el.value.slice(el.selectionStart, el.selectionEnd))) {
            el.setSelectionRange(el.selectionEnd, el.selectionEnd);
        }
        model.edit(el.value, el.selectionStart);
        model.attach.followCaretFromGesture(el.value, el.selectionStart);
    };
    const isPicked = (el: HTMLTextAreaElement) =>
        isPickedMark({ start: el.selectionStart, end: el.selectionEnd }, picked);
    // The caret goes back beside the mark the arrows stopped on: left as the selection, the image would go with the next letter,
    // or with what comes in, and the picture that says so would be gone by then.
    const leaveMark = () => {
        const el = field.current;
        if (el != null && isPicked(el)) {
            el.setSelectionRange(picked.back, picked.back);
        }
        setPicked(null);
    };
    // Dictated words and the system's emoji come with no key at all: said here before they take the place of the selection.
    const onBeforeInput = () => leaveMark();
    const onCompositionStart = () => {
        leaveMark();
        model.attach.setComposing(true);
    };
    const onCompositionEnd = () => model.attach.setComposing(false);
    const onSelect = (e: React.SyntheticEvent<HTMLTextAreaElement>) => {
        const el = e.currentTarget;
        // On a mark there is no word being written.
        if (isPicked(el)) {
            model.attach.closePicker();
            return;
        }
        setPicked(null);
        model.attach.followCaretFromGesture(el.value, el.selectionStart);
    };
    const onBlur = () => {
        leaveMark();
        model.attach.closePicker();
    };
    // What is copied is words anywhere else ("[Image 1]", "@Zoé"), and the images and the agents themselves in this field.
    const copySelection = (e: React.ClipboardEvent<HTMLTextAreaElement>): boolean => {
        const el = e.currentTarget;
        const text = el.value.slice(el.selectionStart, el.selectionEnd);
        if (marksOf(text).length === 0) {
            return false;
        }
        e.preventDefault();
        const order = imageMarksOf(el.value);
        const words = (mark: string) =>
            isAgentMark(mark)
                ? model.attach.wordsOfAgent(mark)
                : t("conversation.composer.imageCopied", { n: order.indexOf(mark) + 1 });
        e.clipboardData.setData("text/plain", textToCopy(text, words));
        e.clipboardData.setData(FieldTextType, JSON.stringify({ field: model.blockId, text }));
        return true;
    };
    const onCopy = (e: React.ClipboardEvent<HTMLTextAreaElement>) => void copySelection(e);
    const onCut = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
        const el = e.currentTarget;
        if (copySelection(e)) {
            editorOf(el).splice(el.selectionStart, el.selectionEnd, "");
        }
    };
    const onPaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
        const el = e.currentTarget;
        leaveMark();
        const own = fieldTextOf(e.clipboardData, model.blockId);
        if (own !== "") {
            e.preventDefault();
            editorOf(el).splice(el.selectionStart, el.selectionEnd, own);
            return;
        }
        const files = filesOf(e.clipboardData);
        // A paste that holds text too is a paste of text: a copied cell or a copied page comes with a picture of itself.
        if (files.length === 0 || e.clipboardData.getData("text/plain") !== "") {
            return;
        }
        e.preventDefault();
        model.attach.addImagesFromGesture(files);
    };
    const onImagesChosen = (e: React.ChangeEvent<HTMLInputElement>) => {
        model.attach.addImagesFromGesture(Array.from(e.target.files ?? []));
        e.target.value = "";
        field.current?.focus();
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
        leaveMark();
        model.attach.addImagesFromGesture(files);
    };
    const onChooseOption = (index: number) => {
        const chosen = model.attach.chooseFromPicker(index);
        field.current?.focus();
        if (chosen === "image") {
            imageInput.current?.click();
        }
        if (chosen === "page") {
            void model.attach.capturePageFromGesture();
        }
    };
    const onPointOption = (index: number) => model.attach.pointPicker(index);
    const onContextClick = () => model.showContext();
    const agentsAtWork = (
        <AgentsButton deps={model.deps.atWork} subagents={state?.subagents} ended={state?.ended === true} />
    );
    const onOpenImage = (mark: string) => model.openImage(mark);
    const onPlaceCaret = (at: number) => {
        field.current?.focus();
        field.current?.setSelectionRange(at, at);
    };
    const onCloseViewer = () => {
        model.attach.closeViewer();
        field.current?.focus();
    };
    // The lists keep the arrows, Enter, Tab and Escape while one is open; with none, the keys are the field's own ("none").
    const listKey = (e: React.KeyboardEvent<HTMLTextAreaElement>): Chosen | "none" => {
        if (picker == null || e.nativeEvent.isComposing) {
            return "none";
        }
        const plain = !e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey;
        if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            model.attach.movePicker(e.key === "ArrowDown" ? 1 : -1);
            return "";
        }
        if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            model.attach.dismissPicker();
            return "";
        }
        const takes = e.key === "Enter" ? model.attach.pickerTakesEnter() : model.attach.pickerTakesTab();
        if (plain && (e.key === "Enter" || e.key === "Tab") && takes) {
            e.preventDefault();
            return model.attach.chooseFromPicker();
        }
        return "none";
    };
    const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
        const chosen = listKey(e);
        if (chosen === "image") {
            imageInput.current?.click();
        }
        if (chosen === "page") {
            void model.attach.capturePageFromGesture();
        }
        if (chosen !== "none") {
            return;
        }
        // The agent's menu is there and its screen not yet in the field's place: the developer's Escape is for it.
        const escapes = e.key === "Escape" && !e.repeat && !e.nativeEvent.isComposing;
        if (escapes && model.live.closeFromScreen()) {
            e.preventDefault();
            e.stopPropagation();
            return;
        }
        const el = e.currentTarget;
        const facts = {
            key: e.key,
            shiftKey: e.shiftKey,
            altKey: e.altKey,
            ctrlKey: e.ctrlKey,
            metaKey: e.metaKey,
            isComposing: e.nativeEvent.isComposing,
            keyCode: e.keyCode,
        };
        const beside = markKeyIntent(facts, el.value, { start: el.selectionStart, end: el.selectionEnd }, picked);
        if (beside.kind === "pick") {
            e.preventDefault();
            el.setSelectionRange(beside.picked.from, beside.picked.to);
            setPicked(beside.picked);
            return;
        }
        if (beside.kind === "open") {
            e.preventDefault();
            model.openImage(beside.mark);
            return;
        }
        if (beside.kind === "leave") {
            el.setSelectionRange(beside.pos, beside.pos);
            setPicked(null);
        }
        if (keyIntent(facts) !== "send") {
            return;
        }
        e.preventDefault();
        // A key held down sends once, on its way down: held on a mark, it opens the image, closes it from there, and comes back here.
        if (!e.repeat) {
            model.sendFromField();
        }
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
    const onSendAnywayClick = () => {
        model.sendFromFieldAnyway();
        field.current?.focus();
    };
    const onSendAgainClick = () => {
        model.sendAgainFromField();
        field.current?.focus();
    };
    const onGoToTerminalClick = () => model.goToTerminal();
    const onBackClick = () => model.leaveMenu();
    const onCloseNoticeClick = () => model.dismissNotice();
    return (
        <div ref={root} className="mt-composer" tabIndex={-1} data-testid="conversation-composer">
            <div className="mt-composer-col">
                {messages}
                {notice != null && slot !== "live" ? (
                    <Notice
                        notice={notice}
                        name={name}
                        onClearAndSend={onClearAndSendClick}
                        onSendAnyway={onSendAnywayClick}
                        onSendAgain={onSendAgainClick}
                        onStop={onStopClick}
                        onGoToTerminal={onGoToTerminalClick}
                        onRestart={() => model.asksRestart()}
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
                ) : slot === "live" ? (
                    <LiveFrame
                        model={model.live}
                        blockId={model.blockId}
                        name={name}
                        view={live}
                        frameRef={liveFrame}
                        leaves={liveLeaves}
                    />
                ) : slot === "readonly" ? (
                    <ReadonlyBox
                        name={name}
                        percent={state?.context?.percent}
                        onContext={onContextClick}
                        agents={agentsAtWork}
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
                        <FieldText
                            fieldRef={fieldRef}
                            text={draft}
                            images={images}
                            mentions={mentions}
                            picked={picked}
                            onOpenImage={onOpenImage}
                            onPlaceCaret={onPlaceCaret}
                            onChange={onChange}
                            onSelect={onSelect}
                            onBlur={onBlur}
                            onCopy={onCopy}
                            onCut={onCut}
                            onPaste={onPaste}
                            onBeforeInput={onBeforeInput}
                            onCompositionStart={onCompositionStart}
                            onCompositionEnd={onCompositionEnd}
                            onKeyDown={onKeyDown}
                            placeholder={t(
                                facts.working
                                    ? "conversation.composer.placeholderWorking"
                                    : narrow
                                      ? "conversation.composer.placeholderNarrow"
                                      : "conversation.composer.placeholder",
                                { name }
                            )}
                            aria-label={t("conversation.composer.label", { name })}
                            aria-autocomplete={picker != null ? "list" : undefined}
                            aria-controls={picker != null ? listId : undefined}
                            aria-activedescendant={
                                visibleOf(picker).length > 0 ? optionId(listId, picker.index) : undefined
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
                            <input
                                ref={imageInput}
                                type="file"
                                accept="image/*"
                                multiple
                                hidden
                                onChange={onImagesChosen}
                                data-testid="composer-image-input"
                            />
                            <ContextButton percent={state?.context?.percent} onClick={onContextClick} />
                            {agentsAtWork}
                            <span className="mt-composer-spacer" />
                            {control.stop != null ? (
                                <MoltenButton
                                    type="button"
                                    variant="primary"
                                    className="mt-composer-square mt-composer-stop"
                                    disabled={control.stop.disabled}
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
                                    <Square size={10} strokeWidth={4} fill="currentColor" aria-hidden />
                                </MoltenButton>
                            ) : null}
                            {control.send != null ? (
                                <MoltenButton
                                    type="button"
                                    variant="primary"
                                    className="mt-composer-square"
                                    disabled={control.send.disabled}
                                    aria-label={t(
                                        facts.working
                                            ? "conversation.composer.sendWorking"
                                            : "conversation.composer.send"
                                    )}
                                    data-tip={t(
                                        facts.working
                                            ? "conversation.composer.sendWorking"
                                            : "conversation.composer.send"
                                    )}
                                    onClick={onSendClick}
                                    data-testid="composer-send"
                                >
                                    <ArrowUp size={16} aria-hidden />
                                </MoltenButton>
                            ) : null}
                        </div>
                        {picker != null && box != null ? (
                            <Suspense fallback={null}>
                                <PickerList
                                    picker={picker}
                                    anchor={box}
                                    listId={listId}
                                    tool={facts.tool}
                                    onChoose={onChooseOption}
                                    onPoint={onPointOption}
                                />
                            </Suspense>
                        ) : null}
                    </div>
                )}
                {viewing !== "" ? (
                    <EnlargedImage
                        image={images.find((image) => image.mark === viewing)}
                        n={images.findIndex((image) => image.mark === viewing) + 1}
                        onClose={onCloseViewer}
                    />
                ) : null}
            </div>
        </div>
    );
}
