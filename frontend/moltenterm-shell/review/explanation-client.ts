// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The explanation of a pull request (FR-REV-039, #3129): what the project's coding agent wrote of it, in the language of
// the interface, read from wavesrv's `molten:prexplain` route (pkg/molten/prexplain). The route answers at once from
// what it holds and tells the windows by an event when a text was written, so a window asks again then: nothing here
// waits for the agent, and nothing here throws. The text is data written by an agent from other people's words: it is
// checked again here and handed over as plain strings, to be shown as text, never as markup.

import { waveEventSubscribeSingle } from "@/app/store/wps";
import { TabRpcClient } from "@/app/store/wshrpcutil";

// The names are wavesrv's (pkg/molten/prexplain/explain.go).
export const ExplanationRouteId = "molten:prexplain";
export const ExplanationEvent = "molten:prexplain";
export const ExplanationGetCommand = "moltenprexplainget";

const ExplanationTimeoutMs = 15000;
const MaxTextLength = 1500;
const MaxReasonLength = 40;
const MaxLangLength = 12;

// The contract with the Validate window (`review-explanation.ts` of #3128). Counts, lines and the list of files are not in
// it: the window reads them from GitHub or git.
export type PrExplanationState = "none" | "writing" | "ready" | "failed" | "noagent";

export interface PrExplanationTech {
    cause?: string;
    fix?: string;
    approach?: string;
    changes?: string;
    tests?: string;
    left?: string;
}

export interface PrExplanation {
    state: PrExplanationState;
    lang?: string;
    stale?: boolean;
    title?: string;
    goal?: string;
    done?: string;
    tech?: PrExplanationTech;
}

// Why there is no text, when there is none: wavesrv's reasons, then `unavailable` for the route itself not answering.
export type ExplanationReason =
    | "agent"
    | "noforge"
    | "network"
    | "timeout"
    | "run"
    | "invalid"
    | "toolarge"
    | "busy"
    | "cap"
    | "unavailable";

export interface ExplanationAnswer extends PrExplanation {
    reason?: ExplanationReason;
    // retry: asking again can help (a click on "Explain" again).
    retry?: boolean;
}

export interface ExplanationRequest {
    dir: string;
    repo: string;
    number: number;
    lang: string;
    // The head the window shows, so the answer is the text of that head.
    headoid?: string;
    // The tickets the window knows the pull request is for, three at most.
    tickets?: number[];
    // auto: write it by itself, which wavesrv does only when the ticket summaries are agreed and the cap is not reached.
    auto?: boolean;
    // explain: the developer's click for this pull request alone, which works without the setting.
    explain?: boolean;
}

export interface ExplanationSignal {
    repo: string;
    number: number;
    rev: number;
}

const States: readonly PrExplanationState[] = ["none", "writing", "ready", "failed", "noagent"];
const Reasons: readonly ExplanationReason[] = [
    "agent",
    "noforge",
    "network",
    "timeout",
    "run",
    "invalid",
    "toolarge",
    "busy",
    "cap",
    "unavailable",
];
const TechKeys: readonly (keyof PrExplanationTech)[] = ["cause", "fix", "approach", "changes", "tests", "left"];

// explanationScope is the scope of a pull request's events, as wavesrv publishes them.
export function explanationScope(repo: string, number: number): string {
    return `${repo}#${number}`;
}

function text(value: unknown): string | undefined {
    if (typeof value !== "string") {
        return undefined;
    }
    const trimmed = value.trim();
    if (trimmed === "") {
        return undefined;
    }
    return trimmed.length > MaxTextLength ? trimmed.slice(0, MaxTextLength) : trimmed;
}

function shortWord(value: unknown, max: number): string | undefined {
    if (typeof value !== "string" || value.length === 0 || value.length > max) {
        return undefined;
    }
    return /^[A-Za-z0-9_-]+$/.test(value) ? value : undefined;
}

function techOf(value: unknown): PrExplanationTech | undefined {
    if (value == null || typeof value !== "object" || Array.isArray(value)) {
        return undefined;
    }
    const raw = value as Record<string, unknown>;
    const tech: PrExplanationTech = {};
    for (const key of TechKeys) {
        const row = text(raw[key]);
        if (row != null) {
            tech[key] = row;
        }
    }
    return Object.keys(tech).length > 0 ? tech : undefined;
}

// failedAnswer is what a window shows when the route did not answer: a state, never an error that stops a button.
export function failedAnswer(lang?: string): ExplanationAnswer {
    const answer: ExplanationAnswer = { state: "failed", reason: "unavailable", retry: true };
    const word = shortWord(lang, MaxLangLength);
    if (word != null) {
        answer.lang = word;
    }
    return answer;
}

// readExplanation keeps of an answer only what the contract names, as strings of a bounded size. Whatever else the
// answer holds (a file count, a name, a field of a later version) is dropped, so the window never shows what the
// route is not meant to say.
export function readExplanation(raw: unknown, lang?: string): ExplanationAnswer {
    if (raw == null || typeof raw !== "object" || Array.isArray(raw)) {
        return failedAnswer(lang);
    }
    const data = raw as Record<string, unknown>;
    const state = States.find((s) => s === data.state);
    if (state == null) {
        return failedAnswer(lang);
    }
    const answer: ExplanationAnswer = { state };
    const answerLang = shortWord(data.lang, MaxLangLength) ?? shortWord(lang, MaxLangLength);
    if (answerLang != null) {
        answer.lang = answerLang;
    }
    if (data.stale === true) {
        answer.stale = true;
    }
    for (const key of ["title", "goal", "done"] as const) {
        const row = text(data[key]);
        if (row != null) {
            answer[key] = row;
        }
    }
    const tech = techOf(data.tech);
    if (tech != null) {
        answer.tech = tech;
    }
    const reasonWord = shortWord(data.reason, MaxReasonLength);
    const reason = Reasons.find((r) => r === reasonWord);
    if (reason != null) {
        answer.reason = reason;
    }
    if (data.retry === true) {
        answer.retry = true;
    }
    return answer;
}

// askExplanation asks wavesrv for a pull request's explanation. It answers at once whatever the agent is doing: a text
// being written is the state `writing`, and the end of the writing comes by the event of subscribeExplanation.
export async function askExplanation(request: ExplanationRequest): Promise<ExplanationAnswer> {
    try {
        const raw = await TabRpcClient.wshRpcCall(ExplanationGetCommand, request, {
            route: ExplanationRouteId,
            timeout: ExplanationTimeoutMs,
        });
        return readExplanation(raw, request.lang);
    } catch (e) {
        console.log("explanation: wavesrv did not answer", e);
        return failedAnswer(request.lang);
    }
}

// subscribeExplanation calls onChange when wavesrv wrote, or failed to write, the explanation of this pull request. The
// event holds no text: the window asks again. The returned function stops listening.
export function subscribeExplanation(
    repo: string,
    number: number,
    onChange: (signal: ExplanationSignal) => void
): () => void {
    return waveEventSubscribeSingle({
        eventType: ExplanationEvent as WaveEventName,
        scope: explanationScope(repo, number),
        handler: (event) => {
            const data = event.data as Partial<ExplanationSignal>;
            if (data?.repo !== repo || data?.number !== number) {
                return;
            }
            onChange({ repo, number, rev: typeof data.rev === "number" ? data.rev : 0 });
        },
    });
}
