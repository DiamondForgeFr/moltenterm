// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The Companion's permission request card (#2155, #2474): what the agent asks to run, and how the developer answers it.
// A request MoltenTerm holds for the companion (companion-permit-model.ts) offers Allow, Deny and Answer in the terminal
// with the time left before it goes back to the agent's own prompt. Allow waits for the end of the text, and a request that
// is always asked takes two steps, the risk and the yes to it (companion-permit-steps.ts). One the gate could not hold
// offers the way to the terminal and says why; any other (an older run, Kimi's observation-only hook) shows what the
// transcript says and the way to the terminal. Hook-free, so the cards are tested without a window.

import { cn } from "@/util/util";
import { CirclePlay, CircleQuestionMark, Quote, ShieldQuestionMark, TriangleAlert } from "lucide-react";
import type { AgentStateInfo } from "../agent-state-model";
import { copyText } from "../conversation/conversation-copy";
import type { TFunction } from "../i18n/i18n";
import { serverText } from "../i18n/server-text";
import { MoltenButton } from "../suite/button";
import { Callout, StatusDot } from "../suite/labels";
import { CompanionToolCall, formatArgs } from "./companion-model";
import {
    countdownText,
    countsDown,
    folderName,
    keptReasonLine,
    PermitDecision,
    PermitFacts,
    permitFacts,
    permitKind,
    PermitRequest,
    requestText,
    sandboxMaybeLine,
    sentence,
} from "./companion-permit-model";
import { optionPart, permitKey, TextPart, WordsPart } from "./companion-permit-steps";
import { PermitText } from "./companion-permit-text";
import "./companion-permit.css";

// A text of more lines than its box shows at once says how many it has.
const ManyLines = 9;

export type TerminalLocation = { workspaceid?: string; tabid?: string; blockid: string };

// The terminal the Companion follows, where its agent's state says it is; the block alone when no state is known.
export function permissionTerminalOf(target: string, info: AgentStateInfo): TerminalLocation {
    if (!target) {
        return null;
    }
    return { workspaceid: info?.workspaceid, tabid: info?.tabid, blockid: target };
}

// Called as a function, not rendered, so the cards stay a tree a test reads without a window.
function goToTerminalButton(t: TFunction, onShowTerminal: () => void) {
    return (
        <MoltenButton
            type="button"
            variant="primary"
            className="rounded-4 py-1"
            data-testid="companion-permission-terminal"
            onClick={onShowTerminal}
        >
            {t("companion.goToTerminal")}
        </MoltenButton>
    );
}

// The body of the permission block (#2441) for a request the transcript shows: who asks to run what, its arguments sunk
// in mono, and the way to the terminal where the developer answers it. hint: one line under it, for a run that cannot
// be answered from here and says why.
export function PermissionRequestCard({
    request,
    t,
    onShowTerminal,
    agent,
    hint,
}: {
    request: CompanionToolCall;
    t: TFunction;
    onShowTerminal: () => void;
    // The agent's first name, "" when unknown.
    agent?: string;
    hint?: string;
}) {
    if (request == null) {
        return null;
    }
    const tool = <span data-mono="">{request.tool}</span>;
    return (
        <div className="flex flex-col gap-2.5" data-testid="companion-permission">
            <div className="mt-cdash-perm-line">
                {agent ? t("companion.dash.wantsToRun", { name: agent }) : t("companion.dash.wantsToRunPlain")} {tool}
            </div>
            {request.args ? <pre className="mt-cdash-perm-args">{copyText(formatArgs(request.args)).text}</pre> : null}
            <div className="mt-cdash-act">
                <span>{t("companion.answerInTerminal")}</span>
                {goToTerminalButton(t, onShowTerminal)}
            </div>
            {hint ? (
                <div className="mt-cdash-perm-meta" data-testid="companion-permit-restart">
                    {hint}
                </div>
            ) : null}
        </div>
    );
}

// A question of the agent that the gate holds for a conversation view (FR-CONV-003, #3070): the companion cannot answer it, and
// only says so, as a line, with the way to answer it in the terminal instead. The one click gives the question back to the
// agent's own prompt (a decision of the gate, never an answer) and goes there. Nothing of what the agent asks is shown.
export function QuestionHeldCard({
    request,
    t,
    agent,
    busy,
    error,
    onAnswer,
}: {
    request: PermitRequest;
    t: TFunction;
    // The agent's first name, "" when unknown.
    agent?: string;
    busy?: boolean;
    error?: string;
    onAnswer: (decision: PermitDecision) => void;
}) {
    if (request == null) {
        return null;
    }
    const name = agent || t("companion.permit.agentPlain");
    return (
        <div
            className="flex flex-col gap-2.5"
            data-testid="companion-question"
            data-state={request.state}
            aria-busy={busy ? true : undefined}
        >
            <div className="mt-cdash-perm-line">{t("companion.permit.questionLine", { name })}</div>
            <div className="mt-cdash-perm-meta" data-testid="companion-question-where">
                {t("companion.permit.questionWhere")}
            </div>
            <div className="mt-cdash-perm-act">
                <MoltenButton
                    type="button"
                    variant="ghost"
                    className="rounded-4 px-2 py-1 underline underline-offset-2"
                    data-testid="companion-question-terminal"
                    disabled={busy}
                    onClick={() => onAnswer("terminal")}
                >
                    {t("companion.permit.terminal")}
                </MoltenButton>
            </div>
            {error ? (
                <div
                    className={cn("mt-cdash-perm-meta", "mt-cdash-perm-error")}
                    role="alert"
                    data-testid="companion-permit-error"
                >
                    {error}
                </div>
            ) : null}
        </div>
    );
}

// What the command's options change, under its text (#3205): flat rows, the sandbox in the warning tone, the others neutral.
// Called as a function, like the button, so the card stays a tree a test reads.
// kept: why no automatic mode approves it, the sandbox aside (#3217), "" for any other request.
function factRows(
    facts: PermitFacts,
    t: TFunction,
    always: boolean,
    outsideId: string,
    wordsId: string,
    kept: string,
    keptId: string,
    of: string,
    onSeen: (part: string, seen: boolean) => void
) {
    if (!facts.outside && !facts.maybe && !facts.words && !facts.background && !kept && facts.unknown.length === 0) {
        return null;
    }
    const alwaysLine = always ? (
        <span className="mt-perm-always" data-testid="companion-permit-always">
            {t("companion.permit.outsideAlways")}
        </span>
    ) : null;
    return (
        <div className="mt-perm-facts" data-testid="companion-permit-facts">
            {kept ? (
                <div className="mt-perm-fact" id={keptId} data-testid="companion-permit-kept">
                    <ShieldQuestionMark aria-hidden />
                    <span className="break-words">
                        {kept}
                        {facts.outside || facts.maybe ? null : alwaysLine}
                    </span>
                </div>
            ) : null}
            {facts.outside ? (
                <Callout
                    id={outsideId}
                    tone="warning"
                    plain
                    flat
                    className="mt-perm-outside"
                    data-testid="companion-permit-outside"
                >
                    {t("companion.permit.outside")}
                    {alwaysLine}
                </Callout>
            ) : null}
            {facts.maybe ? (
                <div className="mt-perm-fact" id={outsideId} data-testid="companion-permit-maybe">
                    <ShieldQuestionMark aria-hidden />
                    <span>
                        {sandboxMaybeLine(t)}
                        {alwaysLine}
                    </span>
                </div>
            ) : null}
            {facts.words ? (
                <div
                    className="mt-perm-fact"
                    id={facts.maybe ? wordsId : undefined}
                    data-testid="companion-permit-words"
                >
                    <Quote aria-hidden />
                    <span>
                        {t("companion.permit.words")}
                        <PermitText
                            inline
                            text={facts.words}
                            of={of}
                            label={t("companion.permit.words")}
                            onSeen={(seen) => onSeen(WordsPart, seen)}
                        />
                    </span>
                </div>
            ) : null}
            {facts.background ? (
                <div className="mt-perm-fact" data-testid="companion-permit-background">
                    <CirclePlay aria-hidden />
                    <span>{t("companion.permit.background")}</span>
                </div>
            ) : null}
            {facts.unknown.length > 0 ? (
                <div className="mt-perm-fact" data-testid="companion-permit-unknown">
                    <CircleQuestionMark aria-hidden />
                    <span>
                        {t(facts.unknown.length > 1 ? "companion.permit.unknownMany" : "companion.permit.unknownOne")}
                        {facts.unknown.map((line, i) => (
                            <PermitText
                                key={line}
                                inline
                                text={line}
                                of={of}
                                label={t("companion.permit.unknownOne")}
                                onSeen={(seen) => onSeen(optionPart(i), seen)}
                            />
                        ))}
                    </span>
                </div>
            ) : null}
        </div>
    );
}

export type PermitRequestCardProps = {
    request: PermitRequest;
    t: TFunction;
    // The agent's first name, "" when unknown.
    agent?: string;
    now: number;
    // An answer is on its way: nothing is clicked twice.
    busy?: boolean;
    // What went wrong with the last answer, already worded.
    error?: string;
    onAnswer: (decision: PermitDecision) => void;
    onShowTerminal: () => void;
    // Every text was on screen, its beginning and its end (readToEnd): nothing is allowed until it is true. null: not known
    // yet, and not said.
    read: boolean;
    // The risk is open (riskOpen): the card says it, with the yes and the way back.
    risk?: boolean;
    onSeen: (part: string, seen: boolean) => void;
    // "Allow…" of a request that is always asked, and "Back" from its risk.
    onOpenRisk: () => void;
    onBack: () => void;
    // The agent's own dialog shows in the conversation when MoltenTerm cannot answer: nothing there speaks of the terminal.
    noTerminal?: boolean;
    // How long the request waits, in the head of the conversation's card.
    age?: React.ReactNode;
    // The card of the Companion's block (the default), or the conversation's, in the message field's place (FR-CONV-003): the
    // same card and the same rules, with its sentence as the title of the card and, on the text of the request, the control
    // that copies it, which the conversation draws (renderCopy: the Companion has none) and which the card offers for a text
    // shown whole only.
    variant?: "companion" | "conversation";
    renderCopy?: (text: string) => React.ReactNode;
};

// The risks of a request that is always asked, one flat row each. They are wavesrv's, by the rules that matched; a rule this
// window has no words for still says that the request is always asked.
function riskRows(request: PermitRequest, t: TFunction, id: string) {
    const other = t("server.keepawake.risk.other");
    const risks = [...new Set((request.risks ?? []).map((risk) => serverText(risk, other)))];
    return (
        <div className="mt-perm-risks" role="alert" id={id} data-testid="companion-permit-risk">
            {(risks.length > 0 ? risks : [other]).map((risk) => (
                <Callout key={risk} tone="danger" icon={TriangleAlert} plain flat className="mt-perm-risk">
                    {risk}
                </Callout>
            ))}
        </div>
    );
}

// The body of the permission block for a request MoltenTerm knows exactly (#2474): the sentence for what is asked, the
// exact command or input in a mono box, the tool and the project, then either the answers, or why it could not be held (its
// time here over, a text too long) and the way to the terminal.
export function PermitRequestCard({
    request,
    t,
    agent,
    now,
    busy,
    error,
    onAnswer,
    onShowTerminal,
    read,
    risk = false,
    onSeen,
    onOpenRisk,
    onBack,
    noTerminal = false,
    age,
    variant = "companion",
    renderCopy,
}: PermitRequestCardProps) {
    if (request == null) {
        return null;
    }
    const name = agent || t("companion.permit.agentPlain");
    const of = permitKey(request);
    const text = requestText(request);
    const folder = folderName(request.cwd);
    const held = request.state === "held";
    const inConversation = variant === "conversation";
    const twice = held && request.confirm === true;
    const asked = permitFacts(request);
    // The open risk says it, in more words.
    const facts = risk ? { ...asked, outside: false, maybe: false } : asked;
    const kept = held && !risk && !(twice && inConversation) ? keptReasonLine(request.reasontext, request.reason) : "";
    const sandboxed = facts.outside || facts.maybe;
    // What the sandbox rows and the kept reason say is part of what Allow is announced with.
    const described = sandboxed || kept !== "";
    const kind = permitKind(request.tool);
    // The two cards of one request may be on the page at once.
    const lineId = `mt-permit-${variant}-${request.id}-line`;
    const outsideId = `mt-permit-${variant}-${request.id}-outside`;
    const wordsId = `mt-permit-${variant}-${request.id}-words`;
    const keptId = `mt-permit-${variant}-${request.id}-kept`;
    const riskId = `mt-permit-${variant}-${request.id}-risk`;
    const hintId = `mt-permit-${variant}-${request.id}-hint`;
    const hinted = held && !request.clipped && read === false;
    const describedBy =
        [
            (described || risk) && lineId,
            risk && riskId,
            kept && keptId,
            sandboxed && outsideId,
            facts.maybe && facts.words && wordsId,
            hinted && hintId,
        ]
            .filter(Boolean)
            .join(" ") || undefined;
    const copy = inConversation && !request.clipped && renderCopy != null ? renderCopy(text) : null;
    const code = text ? (
        <PermitText
            text={text}
            of={of}
            label={t("companion.permit.textLabel")}
            testId="companion-permit-text"
            onSeen={(seen) => onSeen(TextPart, seen)}
        />
    ) : null;
    const lines = text.split("\n").length;
    const whole = !request.clipped && lines > ManyLines ? t("companion.permit.lines", { count: lines }) : "";
    const meta = (
        <div className="mt-cdash-perm-meta" data-testid="companion-permit-meta">
            {whole ? `${whole} ` : ""}
            {folder
                ? t("companion.permit.meta", { tool: request.tool, folder })
                : t("companion.permit.metaTool", { tool: request.tool })}
        </div>
    );
    const lineKind =
        kind !== "command" ? kind : asked.outside ? "commandOutside" : twice ? "commandSensitive" : "command";
    const line = (
        <div className="mt-cdash-perm-line" id={described || risk ? lineId : undefined}>
            {t(`companion.permit.line.${lineKind}`, { name })}
        </div>
    );
    return (
        <div
            className="flex flex-col gap-2.5"
            data-testid="companion-permission"
            data-state={request.state}
            data-variant={inConversation ? variant : undefined}
            data-step={twice ? (risk ? "risk" : "ask") : undefined}
            aria-busy={busy ? true : undefined}
        >
            {inConversation ? (
                <div className="mt-ask-perm-head">
                    <StatusDot state="waiting" className="mt-ask-perm-dot" />
                    <div className="mt-ask-perm-words">
                        {line}
                        {meta}
                    </div>
                    {age ? <span className="mt-ask-perm-age">{age}</span> : null}
                </div>
            ) : (
                line
            )}
            {code != null && copy != null ? (
                <div className="mt-ask-code" data-testid="composer-permission-code">
                    {code}
                    <span className="mt-ask-code-copy">{copy}</span>
                </div>
            ) : (
                code
            )}
            {factRows(facts, t, held && request.automatic === true, outsideId, wordsId, kept, keptId, of, onSeen)}
            {inConversation ? null : meta}
            {request.clipped ? (
                <div className="mt-cdash-perm-meta" data-testid="companion-permit-clipped">
                    {t(noTerminal ? "companion.permit.notWhole" : "companion.permit.clipped")}
                </div>
            ) : null}
            {risk ? riskRows(request, t, riskId) : null}
            {risk ? (
                <div
                    className="mt-cdash-perm-act"
                    role="group"
                    aria-label={t("companion.permit.actions", { name })}
                    data-testid="companion-permit-actions"
                >
                    <MoltenButton
                        key="yes"
                        type="button"
                        variant="primary"
                        className="rounded-4 py-1"
                        data-testid="companion-permit-yes"
                        aria-describedby={describedBy}
                        disabled={busy || !read}
                        onClick={() => onAnswer("allow")}
                    >
                        {t(kind === "command" ? "companion.permit.yesCommand" : "companion.permit.yes")}
                    </MoltenButton>
                    <MoltenButton
                        key="back"
                        type="button"
                        variant="secondary"
                        className="rounded-4 py-1"
                        data-testid="companion-permit-back"
                        disabled={busy}
                        onClick={() => onBack()}
                    >
                        {t("companion.permit.back")}
                    </MoltenButton>
                    {hinted ? (
                        <span className="mt-cdash-perm-count" id={hintId} data-testid="companion-permit-hint">
                            {t("companion.permit.toEnd")}
                        </span>
                    ) : null}
                </div>
            ) : held ? (
                <div
                    className="mt-cdash-perm-act"
                    role="group"
                    aria-label={t("companion.permit.actions", { name })}
                    data-testid="companion-permit-actions"
                >
                    {request.clipped ? null : (
                        <MoltenButton
                            type="button"
                            variant="primary"
                            className="rounded-4 py-1"
                            data-testid="companion-permit-allow"
                            aria-describedby={describedBy}
                            disabled={busy || !read}
                            onClick={() => (twice ? onOpenRisk() : onAnswer("allow"))}
                        >
                            {t(twice ? "companion.permit.allowNext" : "companion.permit.allow")}
                        </MoltenButton>
                    )}
                    <MoltenButton
                        type="button"
                        variant="secondary"
                        className="rounded-4 py-1"
                        data-testid="companion-permit-deny"
                        disabled={busy}
                        onClick={() => onAnswer("deny")}
                    >
                        {t("companion.permit.deny")}
                    </MoltenButton>
                    {noTerminal ? null : (
                        <MoltenButton
                            type="button"
                            variant="ghost"
                            className="rounded-4 px-2 py-1 underline underline-offset-2"
                            data-testid="companion-permit-terminal"
                            disabled={busy}
                            onClick={() => onAnswer("terminal")}
                        >
                            {t("companion.permit.terminal")}
                        </MoltenButton>
                    )}
                    {hinted ? (
                        <span
                            className="mt-cdash-perm-count"
                            id={hintId}
                            role="status"
                            data-testid="companion-permit-hint"
                        >
                            {t("companion.permit.toEnd")}
                        </span>
                    ) : twice ? (
                        <span className="mt-cdash-perm-count" data-testid="companion-permit-asked">
                            {t("companion.permit.alwaysAsked")}
                        </span>
                    ) : null}
                    {!noTerminal && countsDown(request, now) ? (
                        <span className="mt-cdash-perm-count" data-testid="companion-permit-countdown">
                            {t("companion.permit.countdown", { time: countdownText(request.deadline, now) })}
                        </span>
                    ) : null}
                </div>
            ) : (
                <>
                    <div
                        className="mt-cdash-perm-strip"
                        role="note"
                        aria-label={t("companion.permit.denyListLabel")}
                        data-testid="companion-permit-denylist"
                    >
                        <i className="fa fa-solid fa-triangle-exclamation" aria-hidden="true" />
                        <span>
                            {request.reason
                                ? t(request.expired ? "companion.permit.holdOver" : "companion.permit.denyList", {
                                      reason: sentence(serverText(request.reasontext, request.reason)),
                                  })
                                : t("companion.permit.denyListPlain")}
                        </span>
                    </div>
                    <div className="mt-cdash-act">{goToTerminalButton(t, onShowTerminal)}</div>
                </>
            )}
            {error ? (
                <div
                    className={cn("mt-cdash-perm-meta", "mt-cdash-perm-error")}
                    role="alert"
                    data-testid="companion-permit-error"
                >
                    {error}
                </div>
            ) : null}
        </div>
    );
}
