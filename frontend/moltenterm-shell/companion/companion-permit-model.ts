// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The companion answers an agent's permission request, and the main agent can run on its own for a while (FR-SHELL-018,
// FR-SHELL-063, #2474). wavesrv's gate (pkg/molten/keepawake/gate.go) holds the request of the agent's PermissionRequest
// hook, for a Claude Code that draws its own dialog meanwhile whether a window shows the terminal or not (#3203) and for any
// other while a window shows the terminal's companion, and keeps which agent sessions approve their own requests; these are
// the types it shows the windows and what the permission block, the Permissions control and the autonomous chip read from
// them. No React here, so the rules are tested without a window.

import { copyText } from "../conversation/conversation-copy";
import type { TFunction } from "../i18n/i18n";
import { serverText, type ServerText } from "../i18n/server-text";
import type { KeepAwakeApproval, KeepAwakeState } from "../keepawake-model";
import { duration } from "../time-format";
import type { CompanionView } from "./companion-model";

// must match pkg/molten/keepawake/gate.go
export const PermitRoute = "molten:agentpermit";
export const PermitEvent = "molten:agentpermit";
export const PermitStateCommand = "agentpermitstate";
export const PermitAnswerCommand = "agentpermitanswer";
// must match GateConfirmCommand in pkg/molten/keepawake/gateconfirm.go
export const PermitConfirmCommand = "agentpermitconfirm";
export const PermitModeCommand = "agentpermitmode";
export const PermitWatchCommand = "agentpermitwatch";
export const PermitLeaveCommand = "agentpermitleave";

// How long a window's word that it shows the terminal's companion holds (WatchLease) is longer than three renewals.
export const PermitWatchEveryMs = 10_000;

// A conversation view's word holds for ViewLease, three of its renewals: what is left of a window that died without a word is
// that lease and no more. The view also says when it leaves (PermitLeaveCommand).
export const PermitViewWatchEveryMs = 4_000;

// "answer" gives the answers to a held question of a conversation view; the companion never sends it.
export type PermitDecision = "allow" | "deny" | "terminal" | "answer";
export type PermitAnswerStatus = "answered" | "gone" | "invalid";
export type PermitRequestState = "held" | "terminal";

// must match agentquestion.Question and agentquestion.Choice in pkg/molten/agentquestion
export type PermitChoice = { label: string; description?: string };
export type PermitQuestion = {
    question: string;
    header?: string;
    options: PermitChoice[];
    multiselect?: boolean;
};

// What the developer chose for one question: places of the choices (never their labels, wavesrv reads the labels from the
// question it holds) and the text of their own words. must match agentquestion.Pick
export type PermitPick = { choices: number[]; text: string };

// must match RequestKindQuestion in pkg/molten/keepawake/gate.go
export const PermitKindQuestion = "question";

// must match SandboxOutside and SandboxMaybe in pkg/molten/keepawake/sandbox.go
export type PermitSandbox = "outside" | "maybe";

// must match GateRequest in pkg/molten/keepawake/gate.go
export type PermitRequest = {
    id: string;
    blockid: string;
    sessionid?: string;
    agent?: string;
    tool: string;
    // A held question carries its questions instead.
    toolinput?: Record<string, any>;
    // A text of the input is cut: what is shown is not the whole of what would run.
    clipped?: boolean;
    cwd?: string;
    at: number;
    state: PermitRequestState;
    // "question": the agent asks, and a conversation view answers; anything else asks for a permission.
    kind?: string;
    questions?: PermitQuestion[];
    // When a held request goes back to the agent's own prompt (Unix ms).
    deadline?: number;
    // Held as long as the agent's hook lets it: only the terminal answers it now, though it is not on the deny list.
    expired?: boolean;
    // An automatic mode of its session (a coffee, the autonomous mode) left it to the developer.
    automatic?: boolean;
    // What it says of the agent's sandbox, read by wavesrv; absent when it stays inside.
    sandbox?: PermitSandbox;
    // Why the request stays with the developer (the deny list, its time over; for a held one, what no automatic mode
    // approves), with its code.
    reason?: string;
    reasontext?: ServerText;
    // It is always asked, and allowed in two steps (#3221): the risk first, then the yes to it.
    confirm?: boolean;
    // What allowing it risks, by the rules that matched: our words, none of the agent's.
    risks?: ServerText[];
};

export function isQuestion(request: PermitRequest): boolean {
    return request?.kind === PermitKindQuestion;
}

export type PermitMode = "ask" | "for" | "always";
export type PermitPeriod = "15m" | "1h" | "4h" | "tonight";
export const PermitPeriods: readonly PermitPeriod[] = ["15m", "1h", "4h", "tonight"];

// must match Autonomy in pkg/molten/keepawake/gate.go
export type PermitAutonomy = {
    blockid: string;
    sessionid: string;
    agent?: string;
    mode: "for" | "always";
    since: number;
    // When a period ends (Unix ms); absent for always.
    until?: number;
    approved: number;
};

export type PermitState = {
    version: number;
    requests: PermitRequest[];
    autonomy: PermitAutonomy[];
};

export const EmptyPermitState: PermitState = { version: -1, requests: [], autonomy: [] };

// The newer state wins: events and the first read may cross.
export function applyPermitState(current: PermitState, next: PermitState): PermitState {
    if (next == null || typeof next.version !== "number" || next.version < current.version) {
        return current;
    }
    return { version: next.version, requests: next.requests ?? [], autonomy: next.autonomy ?? [] };
}

// must match GateWatchResult in pkg/molten/keepawake/gate.go
export type PermitWatch = {
    blockid: string;
    // The terminal's agent session can be set to approve automatically.
    available: boolean;
    // Its requests are held for the companion.
    holds: boolean;
    reason?: string;
    reasontext?: ServerText;
};

// must match GateModeResult in pkg/molten/keepawake/gate.go
export type PermitModeResult = {
    status: "set" | "invalid" | "unavailable";
    autonomy?: PermitAutonomy;
    reason?: string;
    reasontext?: ServerText;
};

export type PermitAnswerResult = { status: PermitAnswerStatus };

// must match GateConfirmResult in pkg/molten/keepawake/gateconfirm.go
export type PermitConfirmResult = {
    status: "opened" | "gone" | "invalid";
    // What the allow of this request carries.
    word?: string;
    // The risks it says yes to.
    risks?: ServerText[];
};

// ── The session ─────────────────────────────────────────────────────────────────────────────────────────────────────

const SessionIdTail = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// The id the agent's hooks name a session by: Claude Code's transcript is named by it, Codex's rollout ends with it.
export function agentSessionId(path: string): string {
    const name = (path ?? "").split(/[\\/]/).pop() ?? "";
    const key = name.replace(/\.jsonl$/, "");
    return SessionIdTail.exec(key)?.[0] ?? key;
}

// The session the agent runs now, whichever one the companion shows: an earlier session is shown while a newer one runs.
export function liveSessionId(view: CompanionView): string {
    const session = view?.session;
    if (session == null) {
        return "";
    }
    return agentSessionId(session.earlier && session.livepath ? session.livepath : session.path);
}

// ── What a window reads ─────────────────────────────────────────────────────────────────────────────────────────────

function newestOfBlock(state: PermitState, blockId: string, keep: (r: PermitRequest) => boolean): PermitRequest {
    let rtn: PermitRequest = null;
    for (const r of state?.requests ?? []) {
        if (r.blockid === blockId && keep(r) && (rtn == null || r.at >= rtn.at)) {
            rtn = r;
        }
    }
    return rtn;
}

// The request the companion shows for the terminal's agent: the newest of the terminal. A question of the agent, held for a
// conversation view or sent back to the terminal, is not one: the companion has no card for it (the gate keeps no tool input
// of it) and never offers it an Allow. A held one is shown as a line (heldQuestionOfBlock).
export function requestOfBlock(state: PermitState, blockId: string): PermitRequest {
    return newestOfBlock(state, blockId, (r) => !isQuestion(r));
}

// The question the gate holds for a conversation view of the terminal now, which the companion shows as a read-only line with
// the way to the terminal: null while the newest request of the terminal is anything else.
export function heldQuestionOfBlock(state: PermitState, blockId: string): PermitRequest {
    const newest = askOfBlock(state, blockId);
    return isQuestion(newest) && newest.state === "held" ? newest : null;
}

// The request a conversation view shows in the message field's place: the newest of the terminal, a held question included.
export function askOfBlock(state: PermitState, blockId: string): PermitRequest {
    return newestOfBlock(state, blockId, () => true);
}

export function autonomyEnded(autonomy: PermitAutonomy, now: number): boolean {
    return autonomy.until != null && autonomy.until > 0 && now >= autonomy.until;
}

// The session's autonomous mode, null while it asks (or its period ended).
export function autonomyOf(state: PermitState, blockId: string, sessionId: string, now: number): PermitAutonomy {
    if (!blockId || !sessionId) {
        return null;
    }
    const wanted = sessionId.toLowerCase();
    const found = (state?.autonomy ?? []).find((a) => a.blockid === blockId && a.sessionid.toLowerCase() === wanted);
    return found != null && !autonomyEnded(found, now) ? found : null;
}

export function modeOf(autonomy: PermitAutonomy): PermitMode {
    return autonomy?.mode ?? "ask";
}

// How much of a period is left, null for "always" and for no mode.
export function autonomyLeftMs(autonomy: PermitAutonomy, now: number): number {
    if (autonomy == null || autonomy.mode !== "for" || !autonomy.until) {
        return null;
    }
    return Math.max(0, autonomy.until - now);
}

const PeriodMs: [PermitPeriod, number][] = [
    ["15m", 15 * 60_000],
    ["1h", 60 * 60_000],
    ["4h", 4 * 60 * 60_000],
];

// The period the developer chose, read back from the mode's length (the evening is whatever else a period is).
export function periodOf(autonomy: PermitAutonomy): PermitPeriod {
    if (autonomy == null || autonomy.mode !== "for" || !autonomy.until) {
        return null;
    }
    const length = autonomy.until - autonomy.since;
    return PeriodMs.find(([, ms]) => ms === length)?.[0] ?? "tonight";
}

// The approvals the session's mode made, newest first: the coffee's own log holds them (FR-SHELL-063 AC12).
export function autonomousApprovals(state: KeepAwakeState, autonomy: PermitAutonomy): KeepAwakeApproval[] {
    if (autonomy == null) {
        return [];
    }
    const session = autonomy.sessionid.toLowerCase();
    return (state?.approvals ?? []).filter(
        (a) =>
            a.source === "autonomous" &&
            a.blockid === autonomy.blockid &&
            (a.sessionid ?? "").toLowerCase() === session &&
            a.at >= autonomy.since
    );
}

// ── What the block shows of a request ───────────────────────────────────────────────────────────────────────────────

export type PermitKind = "command" | "edit" | "read" | "web" | "tool";

const CommandTools = new Set(["Bash", "shell", "local_shell", "exec_command"]);
const EditTools = new Set(["Edit", "MultiEdit", "Write", "NotebookEdit", "apply_patch"]);
const ReadTools = new Set(["Read", "Glob", "Grep", "LS"]);
const WebTools = new Set(["WebFetch", "WebSearch"]);

export function permitKind(tool: string): PermitKind {
    if (CommandTools.has(tool)) {
        return "command";
    }
    if (EditTools.has(tool)) {
        return "edit";
    }
    if (ReadTools.has(tool)) {
        return "read";
    }
    if (WebTools.has(tool)) {
        return "web";
    }
    return "tool";
}

// The exact text the developer decides on, in the mono box: a command as typed (Codex's argv joined), else the tool's
// whole input, indented.
export function requestText(request: PermitRequest): string {
    const input = request?.toolinput ?? {};
    const command = commandOnly(request);
    if (command != null) {
        return command;
    }
    if (Object.keys(input).length === 0) {
        return "";
    }
    return JSON.stringify(input, null, 2);
}

// The command of a request whose text is its command alone, null when the text is the whole input.
function commandOnly(request: PermitRequest): string {
    const command = request?.toolinput?.command;
    if (permitKind(request?.tool) !== "command") {
        return null;
    }
    if (typeof command === "string" && command !== "") {
        return command;
    }
    if (Array.isArray(command) && command.every((w) => typeof w === "string")) {
        return command.join(" ");
    }
    return null;
}

const SandboxOption = "dangerouslyDisableSandbox";
const CodexSandboxOption = "sandbox_permissions";
const BackgroundOption = "run_in_background";

// What a request's options change, as the card says it under the text (#3205).
export type PermitFacts = {
    // It would run outside the agent's sandbox, by what it says itself.
    outside: boolean;
    // It may leave the sandbox, or ask for more than it gives: nothing more is known.
    maybe: boolean;
    // The reason the agent gives for the command, in its own words; "" when it gives none.
    words: string;
    // It goes on after the agent's answer.
    background: boolean;
    // The options the card has no words for, as the agent wrote them: "name: value". Empty when the text is the whole input.
    unknown: string[];
};

// Claude Code describes every command, which says nothing of what it may do; from Codex, a description is the reason it gives
// for what it asks beyond its sandbox (pkg/molten/keepawake/sandbox.go).
function agentWords(request: PermitRequest): string {
    const description = request.toolinput?.description;
    return request.agent !== "claude" && typeof description === "string" ? description.trim() : "";
}

// Whether the card's own words say all of an option, or the option changes nothing of what the command may do: another value
// than the ones they are for is shown as it is.
function optionSaid(request: PermitRequest, name: string, value: unknown): boolean {
    switch (name) {
        case "command":
            return true;
        case "description":
            return value == null || typeof value === "string";
        case "timeout":
            return value == null || typeof value === "number";
        case SandboxOption:
        case BackgroundOption:
            return value == null || typeof value === "boolean";
        case CodexSandboxOption:
            return (
                request.agent === "codex" && (value == null || value === "use_default" || value === "require_escalated")
            );
    }
    return false;
}

// A name that is not plain is quoted, so that a line break or a colon in it cannot read as another option.
function optionLine(name: string, value: unknown): string {
    return `${/^[\w.-]+$/.test(name) ? name : JSON.stringify(name)}: ${JSON.stringify(value)}`;
}

export function permitFacts(request: PermitRequest): PermitFacts {
    const input = request?.toolinput ?? {};
    const command = commandOnly(request) != null;
    return {
        outside: request?.sandbox === "outside",
        maybe: request?.sandbox === "maybe",
        words: command ? agentWords(request) : "",
        background: command && input[BackgroundOption] === true,
        unknown: command
            ? Object.entries(input)
                  .filter(([name, value]) => !optionSaid(request, name, value))
                  .map(([name, value]) => optionLine(name, value))
            : [],
    };
}

// The project the agent runs in: the last folder of its working directory.
export function folderName(cwd: string): string {
    const parts = (cwd ?? "").split(/[\\/]/).filter((p) => p !== "");
    return parts[parts.length - 1] ?? "";
}

// "1:52": the time left for the developer's answer, never negative.
export function countdownText(deadline: number, now: number): string {
    return duration(Math.max(0, Math.ceil((deadline - now) / 1000)) * 1000, "clock");
}

// A request held for hours (#3203) says when it goes back to the terminal only once that is near.
export const CountdownWithinMs = 10 * 60_000;

export function countsDown(request: PermitRequest, now: number): boolean {
    return request?.deadline != null && request.deadline - now <= CountdownWithinMs;
}

// A request the developer can answer here: held, and with time left.
export function answerable(request: PermitRequest, now: number): boolean {
    return request?.state === "held" && (request.deadline == null || request.deadline > now);
}

// A reason starts a sentence.
export function sentence(text: string): string {
    return text ? text.charAt(0).toUpperCase() + text.slice(1) : "";
}

// What MoltenTerm says of a request it only suspects (sandbox "maybe"), before the agent's own words, which may claim the
// contrary: the reason the keeper logs for it, on both cards.
export function sandboxMaybeLine(t: TFunction): string {
    return `${sentence(t("server.keepawake.deny.sandboxmaybe"))}.`;
}

// Why no automatic mode approves a request that may be answered here (#3217), "" when one may. It may name a path the agent
// wrote, so its hidden characters show, and no stop ends it, which would read as part of the path.
export function keptReasonLine(reasontext: ServerText, reason?: string): string {
    return copyText(sentence(serverText(reasontext, reason))).text;
}
