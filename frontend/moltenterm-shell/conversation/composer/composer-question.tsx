// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The agent's question in the message field's place (FR-CONV-003, #3070, AC-4, AC-12, AC-13), after the validated mockup of
// #3067: one question at a time with its count and the way back, its choices as numbered rows, a last row for the developer's own
// words, and the two ways out (not answering, answering in the terminal). A click, the number of a choice while the card has the
// keyboard, or the words answer; a question that takes several choices has them ticked and an "Answer" to end. Nothing leaves
// before the last question is answered, and then in one call (composer-card.ts).
//
// What answers is a key or a click handler of this file, named on... or written in the attribute, and each takes the proof of a
// fresh gesture first (composer-fresh.ts): a card that has just appeared is not answered by what was meant for the field. The
// card never takes the keyboard by itself: the view (composer-view.tsx) puts it on the card's element, never on a choice, when
// the card takes the place of a field that had it, and a number or Escape then answers only once the card has settled and the
// keyboard has rested, so a digit typed in the field's last moment answers nothing. The agent's text is shown with its hidden
// characters as marks (composer-ask.ts).

import { cn } from "@/util/util";
import { useAtomValue } from "jotai";
import { Check } from "lucide-react";
import { useRef } from "react";
import { countdownText, PermitRequest } from "../../companion/companion-permit-model";
import { useT } from "../../i18n/i18n";
import { MoltenButton } from "../../suite/button";
import { TextField } from "../../suite/fields";
import { MaxAnswer, shownQuestion } from "./composer-ask";
import "./composer-ask.css";
import { pickAnswered, stepOf } from "./composer-card";
import { useFresh } from "./composer-fresh";
import { cardKeyIntent, wordsKeyIntent } from "./composer-keys";
import type { ComposerModel } from "./composer-model";

// The last seconds of the time to answer here are said: before that the card stays calm.
export const SaysTimeLeftMs = 30_000;

export function QuestionCard({
    model,
    request,
    name,
    now,
    cardRef,
}: {
    model: ComposerModel;
    request: PermitRequest;
    name: string;
    now: number;
    // The card's own element, which the view puts the keyboard on when the card takes the place of a field that had it.
    cardRef?: React.RefObject<HTMLDivElement>;
}) {
    const t = useT();
    const stepNow = useAtomValue(model.card.stepAtom);
    const step = stepOf(stepNow, request);
    const total = request.questions.length;
    const index = Math.min(step.index, total - 1);
    const shown = shownQuestion(request.questions[index]);
    const pick = step.picks[index];
    const last = index === total - 1;
    const { fresh, handlers, take } = useFresh(`${request.id}:${index}`);
    const own = useRef<HTMLDivElement>(null);
    const root = cardRef ?? own;
    const words = useRef<HTMLInputElement>(null);
    const busy = step.sent;
    const left = request.deadline == null ? null : request.deadline - now;
    const showsConfirm = shown.multi || pick.text.trim() !== "";
    const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
        const inWords = (e.target as HTMLElement).tagName === "INPUT";
        const intent = cardKeyIntent({
            key: e.key,
            code: e.code,
            shiftKey: e.shiftKey,
            altKey: e.altKey,
            ctrlKey: e.ctrlKey,
            metaKey: e.metaKey,
            isComposing: e.nativeEvent.isComposing,
            keyCode: e.keyCode,
            inWords,
        });
        if (intent.kind === "none") {
            return;
        }
        const gesture = inWords ? fresh.acceptKey(e.timeStamp, e.repeat) : fresh.acceptShortcut(e.timeStamp, e.repeat);
        if (gesture == null) {
            return;
        }
        e.preventDefault();
        if (intent.kind === "decline") {
            model.card.declineFromCard(request, gesture);
            return;
        }
        if (intent.place === shown.choices.length) {
            words.current?.focus();
            return;
        }
        model.card.pickFromCard(request, index, intent.place, gesture);
    };
    const onWordsKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
        const intent = wordsKeyIntent({
            key: e.key,
            shiftKey: e.shiftKey,
            isComposing: e.nativeEvent.isComposing,
            keyCode: e.keyCode,
        });
        if (intent === "none") {
            return;
        }
        e.preventDefault();
        const gesture = fresh.acceptKey(e.timeStamp, e.repeat);
        if (gesture != null) {
            model.card.confirmFromCard(request, gesture);
        }
    };
    const onWordsChange = (e: React.ChangeEvent<HTMLInputElement>) =>
        model.card.writeWords(request, index, e.target.value);
    return (
        <div
            ref={root}
            className="mt-composer-box mt-ask"
            role="group"
            tabIndex={0}
            aria-label={t("conversation.composer.questionGroup", { name })}
            aria-busy={busy ? true : undefined}
            data-testid="composer-question"
            data-index={index}
            data-count={total}
            {...handlers}
            onKeyDown={onKeyDown}
        >
            <div className="mt-ask-head">
                <span className="mt-ask-count" data-testid="composer-question-count">
                    {t(shown.multi ? "conversation.composer.questionOfMany" : "conversation.composer.questionOf", {
                        n: String(index + 1),
                        total: String(total),
                    })}
                </span>
                {shown.header ? (
                    <span className="sr-only" data-testid="composer-question-header">
                        {shown.header}
                    </span>
                ) : null}
            </div>
            <p className="mt-ask-title" data-testid="composer-question-text">
                {shown.question}
            </p>
            <div className="mt-ask-rows" role={shown.multi ? "group" : undefined}>
                {shown.choices.map((choice, i) => {
                    const picked = pick.choices.includes(i);
                    return (
                        <button
                            key={`${index}-${i}`}
                            type="button"
                            className={cn("mt-ask-row cursor-pointer", picked && !shown.multi && "mt-selected")}
                            role={shown.multi ? "checkbox" : undefined}
                            aria-checked={shown.multi ? picked : undefined}
                            aria-keyshortcuts={i < 9 ? String(i + 1) : undefined}
                            data-selected={picked ? "" : undefined}
                            data-testid={`composer-question-choice-${i}`}
                            disabled={busy}
                            onClick={() => {
                                const gesture = take();
                                if (gesture == null) {
                                    return;
                                }
                                model.card.pickFromCard(request, index, i, gesture);
                                if (!shown.multi) {
                                    root.current?.focus();
                                }
                            }}
                        >
                            <span className="mt-ask-num" aria-hidden="true">
                                {i < 9 ? i + 1 : ""}
                            </span>
                            {shown.multi ? (
                                <span
                                    className="mt-ask-check"
                                    aria-hidden="true"
                                    data-checked={picked ? "" : undefined}
                                >
                                    {picked ? <Check size={12} strokeWidth={3} /> : null}
                                </span>
                            ) : null}
                            <span className="mt-ask-text">
                                <span className="mt-ask-label">{choice.label}</span>
                                {choice.description ? <span className="mt-ask-desc">{choice.description}</span> : null}
                            </span>
                        </button>
                    );
                })}
                <div
                    className={cn("mt-ask-row mt-ask-own", pick.text.trim() !== "" && !shown.multi && "mt-selected")}
                    data-selected={pick.text.trim() !== "" ? "" : undefined}
                    data-testid="composer-question-own"
                >
                    <span className="mt-ask-num" aria-hidden="true">
                        {shown.choices.length < 9 ? shown.choices.length + 1 : ""}
                    </span>
                    {shown.multi ? <span className="mt-ask-check-gap" aria-hidden="true" /> : null}
                    <TextField
                        ref={words}
                        className="mt-ask-words"
                        value={pick.text}
                        placeholder={t("conversation.composer.questionOwn")}
                        aria-label={t("conversation.composer.questionOwnLabel", { question: shown.question })}
                        maxLength={MaxAnswer}
                        disabled={busy}
                        autoComplete="off"
                        spellCheck={false}
                        onChange={onWordsChange}
                        onKeyDown={onWordsKeyDown}
                        data-testid="composer-question-words"
                    />
                </div>
            </div>
            <div className="mt-ask-foot">
                <span className="mt-ask-actions">
                    {showsConfirm ? (
                        <MoltenButton
                            type="button"
                            variant="primary"
                            size="sm"
                            disabled={busy || !pickAnswered(pick)}
                            data-testid="composer-question-confirm"
                            onClick={() => {
                                const gesture = take();
                                if (gesture != null) {
                                    model.card.confirmFromCard(request, gesture);
                                }
                            }}
                        >
                            {t(last ? "conversation.composer.questionAnswer" : "conversation.composer.questionNext")}
                        </MoltenButton>
                    ) : null}
                    {index > 0 ? (
                        <MoltenButton
                            type="button"
                            variant="secondary"
                            size="sm"
                            disabled={busy}
                            data-testid="composer-question-back"
                            onClick={() => {
                                const gesture = take();
                                if (gesture != null) {
                                    model.card.backFromCard(request, gesture);
                                }
                            }}
                        >
                            {t("conversation.composer.questionBack")}
                        </MoltenButton>
                    ) : null}
                </span>
                <span className="mt-ask-links">
                    {left != null && left <= SaysTimeLeftMs ? (
                        <span className="mt-ask-left" data-testid="composer-question-left">
                            {t("companion.permit.countdown", { time: countdownText(request.deadline, now) })}
                        </span>
                    ) : null}
                    <MoltenButton
                        type="button"
                        variant="link"
                        size="sm"
                        className="underline underline-offset-2"
                        disabled={busy}
                        data-testid="composer-question-decline"
                        onClick={() => {
                            const gesture = take();
                            if (gesture != null) {
                                model.card.declineFromCard(request, gesture);
                            }
                        }}
                    >
                        {t("conversation.composer.questionDecline")}
                    </MoltenButton>
                    <MoltenButton
                        type="button"
                        variant="link"
                        size="sm"
                        className="underline underline-offset-2"
                        disabled={busy}
                        data-testid="composer-question-terminal"
                        onClick={() => {
                            const gesture = take();
                            if (gesture != null) {
                                model.card.decideFromCard(request, "terminal", gesture);
                            }
                        }}
                    >
                        {t("conversation.composer.questionTerminal")}
                    </MoltenButton>
                </span>
            </div>
        </div>
    );
}
