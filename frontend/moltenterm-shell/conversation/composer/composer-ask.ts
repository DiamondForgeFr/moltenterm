// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What the cards of the message field's place draw of what the agent asks (FR-CONV-003, #3070, AC-3, AC-4): the agent's text
// is untrusted, so each text is shown with its hidden characters as marks (<U+202E>), the exact text a permission is about
// included, and a question that is not whole on screen is never offered for an answer. Pure, so the rules are tested without a
// window.

import type { PermitQuestion, PermitRequest } from "../../companion/companion-permit-model";
import { copyText } from "../conversation-copy";

// must match the limits of pkg/molten/agentquestion: a question past them is not held by wavesrv, so one that reaches the card
// past them is cut on screen and is answered in the terminal.
export const MaxQuestions = 4;
export const MinChoices = 2;
export const MaxChoices = 10;
export const MaxQuestionText = 480;
export const MaxChoiceLabel = 200;
export const MaxChoiceDetail = 1000;
export const MaxAnswer = 4000;

function runes(text: string): number {
    return Array.from(text ?? "").length;
}

// The questions the card can show in full, every one of them: a question cut on screen cannot be answered there.
export function questionsShownWhole(questions: PermitQuestion[]): boolean {
    if (!Array.isArray(questions) || questions.length === 0 || questions.length > MaxQuestions) {
        return false;
    }
    return questions.every(
        (q) =>
            typeof q?.question === "string" &&
            q.question.trim() !== "" &&
            runes(q.question) <= MaxQuestionText &&
            Array.isArray(q.options) &&
            q.options.length >= MinChoices &&
            q.options.length <= MaxChoices &&
            q.options.every(
                (o) =>
                    typeof o?.label === "string" &&
                    o.label.trim() !== "" &&
                    runes(o.label) <= MaxChoiceLabel &&
                    runes(o.description ?? "") <= MaxChoiceDetail
            )
    );
}

export type ShownChoice = { label: string; description: string };

export type ShownQuestion = {
    // The agent's short title of the question, "" when it has none.
    header: string;
    question: string;
    multi: boolean;
    choices: ShownChoice[];
};

export function shownQuestion(q: PermitQuestion): ShownQuestion {
    return {
        header: copyText(q.header ?? "").text,
        question: copyText(q.question).text,
        multi: q.multiselect === true,
        choices: q.options.map((o) => ({
            label: copyText(o.label).text,
            description: copyText(o.description ?? "").text,
        })),
    };
}

function marked(value: unknown): unknown {
    if (typeof value === "string") {
        return copyText(value).text;
    }
    if (Array.isArray(value)) {
        return value.map(marked);
    }
    if (value != null && typeof value === "object") {
        const rtn: Record<string, unknown> = {};
        for (const [key, item] of Object.entries(value)) {
            rtn[copyText(key).text] = marked(item);
        }
        return rtn;
    }
    return value;
}

// The request as the card shows it: every text of the tool's input and the project's folder with their hidden characters as
// marks, so that the developer reads the command that runs and not one that reads differently from it (a right-to-left
// override that makes "txt.exe" read "exe.txt"). What is answered is the request itself, by its id, never this copy.
export function shownRequest(request: PermitRequest): PermitRequest {
    if (request == null) {
        return null;
    }
    return {
        ...request,
        toolinput: request.toolinput == null ? undefined : (marked(request.toolinput) as Record<string, any>),
        cwd: request.cwd == null ? undefined : copyText(request.cwd).text,
    };
}
