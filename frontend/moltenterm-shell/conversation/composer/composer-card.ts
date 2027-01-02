// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What the developer does with a question or a permission request of the agent that stands in the message field's place
// (FR-CONV-003, #3070, AC-3, AC-4, AC-12, AC-13, AC-14), as the window holds it: where they are in the questions, what they
// picked, and the one answer that leaves for wavesrv.
//
// The card answers the request it shows and no other: an answer carries the gate's request id, wavesrv refuses ("gone") one for
// a request that is not the terminal's newest, one past its deadline and one for another run, and the window checks the same
// before it asks. A question's answers leave in one call after the last question, built by wavesrv from the picks (places and
// words) and the questions it holds. The card never clears a flight itself: the gate's decision and the agent's hook do, and
// the request leaves the state when they have.
//
// A permission's own steps (the text read to its end, the risk of a request that is always asked) are PermitSteps', which the
// companion's card shares (companion-permit-steps.ts).
//
// Every decision takes a Gesture (composer-fresh.ts), the proof that a fresh key or click of the developer asked for it, and the
// guard test (composer-guard.test.ts) fails when anything but a key or click handler of the card views calls one. Nothing of what
// is asked or answered here is logged.

import { globalStore } from "@/app/store/jotaiStore";
import { atom, PrimitiveAtom } from "jotai";
import {
    answerable,
    isQuestion,
    PermitAnswerResult,
    PermitConfirmResult,
    PermitDecision,
    PermitPick,
    PermitRequest,
} from "../../companion/companion-permit-model";
import { PermitSaid, PermitSteps } from "../../companion/companion-permit-steps";
import { MaxAnswer, questionsShownWhole } from "./composer-ask";
import type { Gesture } from "./composer-fresh";

// Where the developer is in a question's answers: the request they belong to, the question shown, a pick for each question,
// and whether the answer left (nothing is sent twice).
export type CardStep = {
    id: string;
    index: number;
    picks: PermitPick[];
    sent: boolean;
};

export function startStep(request: PermitRequest): CardStep {
    return {
        id: request?.id ?? "",
        index: 0,
        picks: (request?.questions ?? []).map(() => ({ choices: [], text: "" })),
        sent: false,
    };
}

// The step of the request on screen: what was picked for another request is not carried to it.
export function stepOf(step: CardStep, request: PermitRequest): CardStep {
    return step != null && request != null && step.id === request.id ? step : startStep(request);
}

export function pickAnswered(pick: PermitPick): boolean {
    return pick != null && (pick.choices.length > 0 || pick.text.trim() !== "");
}

export type CardDeps = {
    // The gate's newest request of the terminal now.
    request: () => PermitRequest;
    answer: (
        request: { id: string; blockid: string },
        decision: PermitDecision,
        picks?: PermitPick[],
        word?: string
    ) => Promise<PermitAnswerResult>;
    // Opens the second step of a request that is always asked.
    confirm: (request: { id: string; blockid: string }) => Promise<PermitConfirmResult>;
    now: () => number;
    gotoTerminal: () => void;
    // Says why nothing was sent, in the window's own words (a key of conversation.composer.*), above the card; "" and "" once
    // it is no longer so.
    say: (reason: string, localKey: string) => void;
    live: () => boolean;
};

const SaidKeys: Record<PermitSaid, [string, string]> = {
    "": ["", ""],
    gone: ["gone", "conversation.composer.gone"],
    again: ["again", "companion.permit.again"],
    failed: ["refused", "conversation.composer.answerFailed"],
    unreachable: ["unreachable", "conversation.composer.answerFailed"],
};

export class CardModel {
    stepAtom = atom(startStep(null)) as PrimitiveAtom<CardStep>;
    permit: PermitSteps;
    private deps: CardDeps;

    constructor(deps: CardDeps) {
        this.deps = deps;
        this.permit = new PermitSteps({
            request: () => deps.request(),
            now: () => deps.now(),
            confirm: (request) => deps.confirm(request),
            answer: (request, decision, word) => deps.answer(request, decision, undefined, word),
            say: (said) => deps.say(...SaidKeys[said]),
            live: () => deps.live(),
        });
    }

    private step(request: PermitRequest): CardStep {
        return stepOf(globalStore.get(this.stepAtom), request);
    }

    private write(step: CardStep) {
        if (this.deps.live()) {
            globalStore.set(this.stepAtom, step);
        }
    }

    // The request is the one on screen now, and it can still be answered here.
    private open(request: PermitRequest): boolean {
        const current = this.deps.request();
        return (
            request != null &&
            current != null &&
            current.id === request.id &&
            current.blockid === request.blockid &&
            answerable(current, this.deps.now())
        );
    }

    private openQuestion(request: PermitRequest): CardStep {
        if (!isQuestion(request) || !this.open(request) || !questionsShownWhole(request.questions)) {
            return null;
        }
        const step = this.step(request);
        return step.sent ? null : step;
    }

    private setPick(request: PermitRequest, index: number, pick: PermitPick) {
        const step = this.step(request);
        this.write({ ...step, picks: step.picks.map((p, i) => (i === index ? pick : p)) });
    }

    // A choice of the question shown: one choice answers a question that takes one (and goes on to the next, or leaves with
    // the last), and a question that takes several has it toggled.
    pickFromCard(request: PermitRequest, index: number, choice: number, gesture: Gesture) {
        if (gesture == null) {
            return;
        }
        const step = this.openQuestion(request);
        const question = request.questions?.[index];
        if (
            step == null ||
            index !== step.index ||
            question == null ||
            !(choice >= 0 && choice < question.options.length)
        ) {
            return;
        }
        if (question.multiselect !== true) {
            this.setPick(request, index, { choices: [choice], text: "" });
            this.advance(request);
            return;
        }
        const held = step.picks[index].choices;
        const choices = held.includes(choice)
            ? held.filter((c) => c !== choice)
            : [...held, choice].sort((a, b) => a - b);
        this.setPick(request, index, { choices, text: step.picks[index].text });
    }

    // The developer's own words for the question shown: a question that takes one answer takes them instead of a choice.
    // Writing is not answering: nothing is asked of wavesrv.
    writeWords(request: PermitRequest, index: number, text: string) {
        const step = this.openQuestion(request);
        const question = request.questions?.[index];
        if (step == null || index !== step.index || question == null) {
            return;
        }
        const words = Array.from(text ?? "")
            .slice(0, MaxAnswer)
            .join("");
        const choices = question.multiselect === true || words.trim() === "" ? step.picks[index].choices : [];
        this.setPick(request, index, { choices, text: words });
    }

    // "Next" and "Answer", and Enter in the field of the developer's own words: the question shown is answered, and the next
    // one comes, or the answers leave with the last.
    confirmFromCard(request: PermitRequest, gesture: Gesture) {
        if (gesture == null) {
            return;
        }
        const step = this.openQuestion(request);
        if (step == null || !pickAnswered(step.picks[step.index])) {
            return;
        }
        this.advance(request);
    }

    private advance(request: PermitRequest) {
        const step = this.openQuestion(request);
        if (step == null) {
            return;
        }
        if (step.index < request.questions.length - 1) {
            this.write({ ...step, index: step.index + 1 });
            return;
        }
        if (!step.picks.every(pickAnswered)) {
            return;
        }
        const picks = step.picks.map((p) => ({ choices: [...p.choices].sort((a, b) => a - b), text: p.text.trim() }));
        this.write({ ...step, sent: true });
        void this.deliver(request, "answer", picks);
    }

    // The way back to the previous question: what was picked stays.
    backFromCard(request: PermitRequest, gesture: Gesture) {
        if (gesture == null) {
            return;
        }
        const step = this.openQuestion(request);
        if (step == null || step.index === 0) {
            return;
        }
        this.write({ ...step, index: step.index - 1 });
    }

    // Declining a question: the agent goes on, told that the developer declined, and the field comes back with its draft.
    declineFromCard(request: PermitRequest, gesture: Gesture) {
        if (gesture == null) {
            return;
        }
        const step = this.openQuestion(request);
        if (step == null) {
            return;
        }
        this.write({ ...step, sent: true });
        void this.deliver(request, "deny");
    }

    // A permission answered by a decision: Allow, Deny, or the way back to the agent's own prompt, for an agent whose prompt no
    // live screen shows. Allow is for a request shown whole and read to its end, with time left and its risk said yes to. A
    // question is answered or declined, never decided by this.
    decideFromCard(request: PermitRequest, decision: PermitDecision, gesture: Gesture) {
        if (isQuestion(request)) {
            return;
        }
        if (decision === "allow") {
            void this.permit.allow(request, gesture);
        } else if (decision === "deny") {
            void this.permit.deny(request, gesture);
        } else if (decision === "terminal") {
            void this.permit.giveBack(request, gesture).then((given) => (given ? this.deps.gotoTerminal() : undefined));
        }
    }

    // "Allow…" of a request that is always asked: its risk shows, and nothing is allowed.
    openRiskFromCard(request: PermitRequest, gesture: Gesture) {
        void this.permit.openRisk(request, gesture);
    }

    // "Back" from the risk.
    leaveRiskFromCard(request: PermitRequest, gesture: Gesture) {
        this.permit.back(request, gesture);
    }

    private async deliver(request: PermitRequest, decision: PermitDecision, picks?: PermitPick[]) {
        let result: PermitAnswerResult = null;
        try {
            result = await this.deps.answer({ id: request.id, blockid: request.blockid }, decision, picks);
        } catch (e) {
            console.error("conversation answer", e);
        }
        if (result?.status === "answered") {
            return;
        }
        // Not sent, or not taken: the card is told, and a request that is still waiting can be answered again.
        this.write({ ...this.step(request), sent: false });
        if (result?.status === "gone") {
            this.deps.say("gone", "conversation.composer.gone");
            return;
        }
        this.deps.say(result == null ? "unreachable" : "refused", "conversation.composer.answerFailed");
    }
}
