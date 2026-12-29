// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The explanation of a pull request (FR-REV-039, #3129): what the project's coding agent wrote of it, in the language of
// the interface, read from wavesrv's `molten:prexplain` route (pkg/molten/prexplain). The route answers at once from
// what it holds and tells the windows by an event when a text was written, so a window asks again then: nothing here
// waits for the agent, and nothing here throws. The text is data written by an agent from other people's words: it is
// checked again here and handed over as plain strings, to be shown as text, never as markup.

import { waveEventSubscribeSingle } from "@/app/store/wps";
import { TabRpcClient } from "@/app/store/wshrpcutil";
import type { PrExplanation, PrExplanationReason, PrExplanationState, PrExplanationTech } from "./review-explanation";

// The names are wavesrv's (pkg/molten/prexplain/explain.go).
export const ExplanationRouteId = "molten:prexplain";
export const ExplanationEvent = "molten:prexplain";
export const ExplanationGetCommand = "moltenprexplainget";
export const ExplanationAheadCommand = "moltenprexplainahead";

const ExplanationTimeoutMs = 15000;
const MaxTextLength = 1500;
const MaxReasonLength = 40;
const MaxLangLength = 12;

export interface ExplanationRequest {
    dir: string;
    repo: string;
    number: number;
    lang: string;
    // The head the window shows, so the answer is the text of that head.
    headoid?: string;
    // The tickets the window knows the pull request is for, three at most.
    tickets?: number[];
    // auto: write it by itself, which wavesrv does unless the developer turned the explanations' own setting off
    // (review:explainpr, never the ticket summaries') and as long as the cap is not reached.
    auto?: boolean;
    // explain: the developer's click for this pull request alone, which works without the setting.
    explain?: boolean;
}

export interface ExplanationSignal {
    repo: string;
    number: number;
    rev: number;
}

// A pull request MoltenTerm saw ready to merge, with what Mission Control read of it (pkg/molten/prexplain/ahead.go).
export interface AheadItem {
    dir: string;
    repo: string;
    number: number;
    headoid: string;
    updatedat: string;
    tickets: number[];
}

export interface AheadRequest {
    lang: string;
    items: AheadItem[];
}

// waiting: pull requests with no text yet that a later ask may write: they wait for the hour's or the day's cap, for a run
// to end, for a failure's wait to pass, for an agent, or for the setting to be turned on. started: runs this ask began.
export interface AheadAnswer {
    started: number;
    waiting: number;
}

const States: readonly PrExplanationState[] = ["none", "writing", "ready", "failed", "noagent"];
const Reasons: readonly PrExplanationReason[] = [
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

// Hidden characters (zero-width, bidirectional marks, tags, line and paragraph separators, variation selectors, controls
// but the line and the tab) show nothing and can carry a word: wavesrv drops them, and so does the window, whatever came.
const HiddenCharacters = /[\p{Cc}\p{Cf}\p{Variation_Selector}\u2028\u2029]/gu;

function visible(value: string): string {
    return value.replace(HiddenCharacters, (c) => (c === "\n" || c === "\t" ? c : ""));
}

function text(value: unknown): string | undefined {
    if (typeof value !== "string") {
        return undefined;
    }
    const trimmed = visible(value).trim();
    if (trimmed === "") {
        return undefined;
    }
    return trimmed.length > MaxTextLength ? trimmed.slice(0, MaxTextLength) : trimmed;
}

function commitOf(value: unknown): string | undefined {
    return typeof value === "string" && /^[0-9a-f]{7,64}$/.test(value) ? value : undefined;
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
export function failedAnswer(lang?: string): PrExplanation {
    const answer: PrExplanation = { state: "failed", reason: "unavailable", retry: true };
    const word = shortWord(lang, MaxLangLength);
    if (word != null) {
        answer.lang = word;
    }
    return answer;
}

// readExplanation keeps of an answer only what the contract names, as strings of a bounded size. Whatever else the
// answer holds (a file count, a name, a field of a later version) is dropped, so the window never shows what the
// route is not meant to say.
export function readExplanation(raw: unknown, lang?: string): PrExplanation {
    if (raw == null || typeof raw !== "object" || Array.isArray(raw)) {
        return failedAnswer(lang);
    }
    const data = raw as Record<string, unknown>;
    const state = States.find((s) => s === data.state);
    if (state == null) {
        return failedAnswer(lang);
    }
    const answer: PrExplanation = { state };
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
    const head = commitOf(data.head);
    if (head != null) {
        answer.head = head;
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
export async function askExplanation(request: ExplanationRequest): Promise<PrExplanation> {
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

function countOf(value: unknown): number {
    return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : 0;
}

// askExplanationAhead tells wavesrv which pull requests are ready to merge and in which language the interface shows, so
// that it writes their explanations before any window opens on them. It answers at once; the lists it sends are lists,
// never null (Go reads a missing list as nothing, and the route's own check refuses the rest). It never throws: a route
// that did not answer is null, and the next change of what MoltenTerm reads asks again.
export async function askExplanationAhead(request: AheadRequest): Promise<AheadAnswer> {
    const body: AheadRequest = {
        lang: request.lang,
        items: (request.items ?? []).map((item) => ({ ...item, tickets: item.tickets ?? [] })),
    };
    try {
        const raw = await TabRpcClient.wshRpcCall(ExplanationAheadCommand, body, {
            route: ExplanationRouteId,
            timeout: ExplanationTimeoutMs,
        });
        const data = (raw ?? {}) as Record<string, unknown>;
        return { started: countOf(data.started), waiting: countOf(data.waiting) };
    } catch (e) {
        console.log("explanation: wavesrv did not take the pull requests ready to merge", e);
        return null;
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
