// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// How far the developer is with a permission request on a card (FR-CONV-003, FR-SHELL-018, #3221): what of its text they
// reached the end of, and whether the risk of a request that is always asked is open. The conversation's card and the
// companion's share it, so that neither allows what the other would not.
//
// An allow leaves only when the whole text was on screen to its end, and, for a request that is always asked, with the word
// wavesrv gave for that one request when its risk was opened (pkg/molten/keepawake/gateconfirm.go). Everything here belongs to
// what the card shows: another request, another text or another risk starts again from nothing.
//
// Every decision takes a Gesture (composer-fresh.ts), the proof of a fresh key or click.

import { globalStore } from "@/app/store/jotaiStore";
import { atom, PrimitiveAtom } from "jotai";
import { requestShownWhole } from "../conversation/composer/composer-ask";
import type { Gesture } from "../conversation/composer/composer-fresh";
import {
    answerable,
    isQuestion,
    PermitAnswerResult,
    PermitConfirmResult,
    permitFacts,
    PermitRequest,
    requestText,
} from "./companion-permit-model";

export type PermitProgress = {
    // What the card showed when this was written (permitKey).
    of: string;
    // Whether each part of the text was on screen, its beginning and its end; null or absent while the page has not said.
    seen: Record<string, boolean>;
    // wavesrv's word for the second step, "" while it is not open.
    word: string;
    // A call is on its way: nothing is sent twice.
    sending: boolean;
};

// All that an allow is about: the request, its text and its risk.
export function permitKey(request: PermitRequest): string {
    if (request == null) {
        return "";
    }
    const { id, blockid, state, tool, toolinput, cwd, clipped, sandbox, confirm, risks } = request;
    return JSON.stringify([id, blockid, state, tool, toolinput, cwd, clipped, sandbox, confirm, risks]);
}

export function progressOf(progress: PermitProgress, request: PermitRequest): PermitProgress {
    const of = permitKey(request);
    return progress != null && progress.of === of ? progress : { of, seen: {}, word: "", sending: false };
}

export const TextPart = "text";
export const WordsPart = "words";
export const optionPart = (index: number) => `option${index}`;

// The texts of a request that scroll on the card: the end of each is reached before it is allowed.
export function partsToRead(request: PermitRequest): string[] {
    const facts = permitFacts(request);
    return [
        ...(requestText(request) === "" ? [] : [TextPart]),
        ...(facts.words === "" ? [] : [WordsPart]),
        ...facts.unknown.map((_, i) => optionPart(i)),
    ];
}

// True once every text was on screen from its beginning to its end, null while the page has not said of one.
export function readToEnd(request: PermitRequest, progress: PermitProgress): boolean {
    const { seen } = progressOf(progress, request);
    const parts = partsToRead(request);
    if (parts.some((part) => seen[part] === false)) {
        return false;
    }
    return parts.every((part) => seen[part] === true) ? true : null;
}

// The second step is open: the card shows the risk, and its yes.
export function riskOpen(request: PermitRequest, progress: PermitProgress): boolean {
    return request?.confirm === true && progressOf(progress, request).word !== "";
}

// gone: the request no longer waits. again: what it risks is not what was shown. failed: wavesrv refused. unreachable: no answer
// came. "": nothing to say any more.
export type PermitSaid = "" | "gone" | "again" | "failed" | "unreachable";

export type PermitStepsDeps = {
    // The gate's newest request of the terminal now.
    request: () => PermitRequest;
    now: () => number;
    confirm: (request: { id: string; blockid: string }) => Promise<PermitConfirmResult>;
    answer: (
        request: { id: string; blockid: string },
        decision: "allow" | "deny" | "terminal",
        word?: string
    ) => Promise<PermitAnswerResult>;
    say: (said: PermitSaid) => void;
    live: () => boolean;
};

export class PermitSteps {
    progressAtom = atom(null as PermitProgress) as PrimitiveAtom<PermitProgress>;
    private deps: PermitStepsDeps;

    constructor(deps: PermitStepsDeps) {
        this.deps = deps;
    }

    private progress(request: PermitRequest): PermitProgress {
        return progressOf(globalStore.get(this.progressAtom), request);
    }

    private write(request: PermitRequest, change: Partial<PermitProgress>) {
        if (this.deps.live()) {
            globalStore.set(this.progressAtom, { ...this.progress(request), ...change });
        }
    }

    // A call is over: the controls of its request answer again, whatever the card shows by now. What another request holds is
    // its own.
    private over(request: PermitRequest, word = "") {
        if (globalStore.get(this.progressAtom)?.of === permitKey(request)) {
            this.write(request, { sending: false, word });
        }
    }

    // The request on the card is the terminal's newest, word for word, it can still be answered here, and nothing is on its way.
    private open(request: PermitRequest): boolean {
        const current = this.deps.request();
        return (
            request != null &&
            permitKey(current) === permitKey(request) &&
            answerable(current, this.deps.now()) &&
            !this.progress(request).sending
        );
    }

    private mayAllow(request: PermitRequest): boolean {
        return (
            this.open(request) &&
            !isQuestion(request) &&
            request.clipped !== true &&
            requestShownWhole(request) &&
            readToEnd(request, this.progress(request)) === true
        );
    }

    // What the card measured of one of its texts: whether it was on screen to its end, null while it does not know.
    saw(request: PermitRequest, part: string, seen: boolean) {
        const progress = this.progress(request);
        if ((progress.seen[part] ?? null) !== seen && permitKey(this.deps.request()) === progress.of) {
            this.write(request, { seen: { ...progress.seen, [part]: seen } });
        }
    }

    // "Allow…": asks wavesrv to open the second step of this request. Nothing is allowed by it.
    async openRisk(request: PermitRequest, gesture: Gesture): Promise<void> {
        if (gesture == null || request?.confirm !== true || !this.mayAllow(request)) {
            return;
        }
        this.deps.say("");
        this.write(request, { sending: true, word: "" });
        let result: PermitConfirmResult = null;
        try {
            result = await this.deps.confirm({ id: request.id, blockid: request.blockid });
        } catch (e) {
            console.error("permission confirm", e);
        }
        // Another request, or another text, took the card meanwhile: this word is not for it.
        if (permitKey(this.deps.request()) !== permitKey(request)) {
            this.over(request);
            return;
        }
        const opened = result?.status === "opened" && (result.word ?? "") !== "";
        // The word is for the risk wavesrv knows now, which this window may not show yet.
        const same = JSON.stringify(result?.risks ?? []) === JSON.stringify(request.risks ?? []);
        this.over(request, opened && same ? result.word : "");
        if (opened) {
            this.deps.say(same ? "" : "again");
            return;
        }
        this.deps.say(result == null ? "unreachable" : result.status === "gone" ? "gone" : "failed");
    }

    // "Back": the first step again, with nothing sent.
    back(request: PermitRequest, gesture: Gesture) {
        if (gesture == null || !this.open(request)) {
            return;
        }
        this.write(request, { word: "" });
    }

    async allow(request: PermitRequest, gesture: Gesture): Promise<void> {
        if (gesture == null || !this.mayAllow(request)) {
            return;
        }
        const { word } = this.progress(request);
        if (request.confirm === true && word === "") {
            return;
        }
        await this.send(request, "allow", request.confirm === true ? word : undefined);
    }

    async deny(request: PermitRequest, gesture: Gesture): Promise<void> {
        if (gesture == null || isQuestion(request) || !this.open(request)) {
            return;
        }
        await this.send(request, "deny");
    }

    // The request goes back to the agent's own prompt. Says whether it did.
    async giveBack(request: PermitRequest, gesture: Gesture): Promise<boolean> {
        if (gesture == null || !this.open(request)) {
            return false;
        }
        return this.send(request, "terminal");
    }

    private async send(
        request: PermitRequest,
        decision: "allow" | "deny" | "terminal",
        word?: string
    ): Promise<boolean> {
        this.deps.say("");
        this.write(request, { sending: true });
        let result: PermitAnswerResult = null;
        try {
            result = await this.deps.answer({ id: request.id, blockid: request.blockid }, decision, word);
        } catch (e) {
            console.error("permission answer", e);
        }
        if (result?.status === "answered") {
            return true;
        }
        // An allow that did not go through starts again from its first step.
        this.over(request);
        if (result == null) {
            this.deps.say("unreachable");
        } else if (result.status === "gone") {
            this.deps.say("gone");
        } else {
            this.deps.say(word == null ? "failed" : "again");
        }
        return false;
    }
}
