// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What the cards of the message field's place draw of what the agent asks (FR-CONV-003, #3070, AC-3, AC-4): the agent's text
// is untrusted, so each text is shown with its hidden characters as marks (<U+202E>), the exact text a permission is about
// included, and a question that is not whole on screen is never offered for an answer. Pure, so the rules are tested without a
// window.

import { answerable, type PermitQuestion, type PermitRequest } from "../../companion/companion-permit-model";
import { copyText } from "../conversation-copy";
import type { ShownWhy } from "./composer-model";

// must match the limits of pkg/molten/agentquestion: a question past them is not held by wavesrv, so one that reaches the card
// past them is cut on screen and is answered on the agent's own screen (../live/live-model.ts).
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

// Whether a card stands in the field's place, and not the line that says the time to answer here has passed or that the
// question is too long to be answered here: the conversation's state line leaves what the agent waits for to the card. The
// same three tests as the view that draws it (composer-view.tsx, Ask).
export function cardInSlot(slot: ShownWhy, request: PermitRequest, now: number): boolean {
    if (request == null || (slot !== "question" && slot !== "permission")) {
        return false;
    }
    if (request.state === "held" && !answerable(request, now)) {
        return false;
    }
    return slot !== "question" || questionsShownWhole(request.questions);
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

type Marking = {
    // False once two names of an input became one name on screen: what is shown is then not the input that runs.
    whole: boolean;
};

// Built with Object.fromEntries, not with assignments: an assignment to "__proto__" sets the copy's prototype (an object) or
// does nothing (a string), and the name is gone from what the developer reads while the agent's input still holds it.
function marked(value: unknown, marking: Marking): unknown {
    if (typeof value === "string") {
        return copyText(value).text;
    }
    if (Array.isArray(value)) {
        return value.map((item) => marked(item, marking));
    }
    if (value != null && typeof value === "object") {
        const names = new Set<string>();
        const entries = Object.entries(value).map(([key, item]): [string, unknown] => {
            const name = copyText(key).text;
            if (names.has(name)) {
                marking.whole = false;
            }
            names.add(name);
            return [name, marked(item, marking)];
        });
        return Object.fromEntries(entries);
    }
    return value;
}

function markedInput(request: PermitRequest): { input: Record<string, any>; whole: boolean } {
    const marking: Marking = { whole: true };
    const input = request.toolinput == null ? undefined : (marked(request.toolinput, marking) as Record<string, any>);
    return { input, whole: marking.whole };
}

// The request is shown whole when every name and text of its input is on screen as it is in the input: a request that is not
// (two names that read the same once their hidden characters are marks) is never allowed from the card.
export function requestShownWhole(request: PermitRequest): boolean {
    return request != null && markedInput(request).whole;
}

// The request as the card shows it: every text of the tool's input and the project's folder with their hidden characters as
// marks, so that the developer reads the command that runs and not one that reads differently from it (a right-to-left
// override that makes "txt.exe" read "exe.txt"). What is answered is the request itself, by its id, never this copy. A request
// whose input is not shown whole is shown cut: the card says so and offers no Allow.
export function shownRequest(request: PermitRequest): PermitRequest {
    if (request == null) {
        return null;
    }
    const { input, whole } = markedInput(request);
    return {
        ...request,
        toolinput: input,
        cwd: request.cwd == null ? undefined : copyText(request.cwd).text,
        clipped: whole ? request.clipped : true,
    };
}
