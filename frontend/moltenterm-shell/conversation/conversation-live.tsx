// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The state of the agent, always in view (FR-CONV-002, #3069, AC-3, AC-10): working and for how long, waiting for the
// developer, idle, or stopped, and its sub-agents one line each with their state. Under the list, never in it, so that it
// stays when the developer reads back; scrolled up, the same line is a small control that goes back to the end, with the
// step the agent is on. It says what the agent's state says and no more.

import { cn } from "@/util/util";
import { ArrowDown } from "lucide-react";
import { AgentStateInfo } from "../agent-state-model";
import { useT } from "../i18n/i18n";
import { serverText } from "../i18n/server-text";
import { MoltenButton } from "../suite/button";
import { StatusDot, StatusDotState } from "../suite/labels";
import { DoneMark } from "../suite/step-timeline";
import { DominoLoader } from "../suite/suite";
import { duration } from "../time-format";
import { ConvSubagent, ConvTurn } from "./conversation-model";
import { LiveTime, waitingOf } from "./conversation-step";
import { plannedTurn } from "./conversation-steps";

// The agent's prompt takes a message when it is idle, done or stopped; it works or waits for the developer otherwise.
export function agentWorks(agent: AgentStateInfo): boolean {
    return agent == null || agent.state === "working" || agent.state === "waiting";
}

// What of the last turn is on screen while the end of the list is in view.
export type TurnInView = {
    // The steps of a block are listed: the developer may fold them in one line, which counts them and no more.
    listed: (workKey: string) => boolean;
    // The line of the step in progress is within the list's box: what stands under it (its unfolded detail, a long message
    // that waits for the agent) can be taller than the box.
    stepShown: boolean;
};

// The turn on screen says the agent works itself, so the strip under the list does not say it a second time (#3159): its step
// in progress carries the loader and its time, in the place the answer will be written, and a turn with no such step has a line
// of its own there (conversation-turn.tsx). A step that waits for the developer says that, not work. The background work is
// another thing (its own words), and a turn that is not the last one never says it.
export function turnSaysWorking(last: ConvTurn, ended: boolean, agent: AgentStateInfo, inView: TurnInView): boolean {
    if (last == null || last.ended || ended || agent?.state !== "working" || agent.background) {
        return false;
    }
    const plan = plannedTurn(last, true);
    if (plan.idle || !inView.stepShown) {
        return plan.idle;
    }
    return plan.blocks.some(
        (block) =>
            block.kind === "work" &&
            inView.listed(block.key) &&
            block.steps.some((step) => step.status === "doing" && step.start != null && waitingOf(step) == null)
    );
}

type Span = { top: number; bottom: number };

// Whether one of the lines is whole within the box, to the pixel. No line is one that is not drawn, which says nothing.
export function lineShown(lines: Span[], box: Span): boolean {
    return lines.length === 0 || lines.some((line) => line.top >= box.top - 1 && line.bottom <= box.bottom + 1);
}

// The last turn does not say the agent works while it waits for the developer: its state says so (a question in its
// terminal), or a card of its question or request is open in the field's place (asking). MoltenTerm holds that request then,
// and the agent's state still says it works (G of the third round of #3097).
export function turnWaits(agent: AgentStateInfo, asking: boolean): boolean {
    return agent?.state === "waiting" || asking === true;
}

// The agent's last call is a question nobody has answered yet: what it waits for is the developer's answer, whatever its own
// notification says (it asks for "permission to use" the tool).
export function questionWaiting(last: ConvTurn, ended: boolean): boolean {
    if (last == null || last.ended || ended) {
        return false;
    }
    const item = last.items?.[last.items.length - 1];
    return item?.kind === "tool" && item.tool?.family === "question" && !item.tool.done && !item.tool.error;
}

// words: what wavesrv says runs in the background (subagentsInfo, pkg/molten/attention/subagents.go), sub-agents, commands or
// both; said in place of the key's words, which name neither.
type Say = { mark: "loader" | "done" | StatusDotState; key: string; words?: string; timed: boolean; detail: string };

// answer: it waits for the answer to a question. asking: a card of the message field's place says what it waits for.
function sayOf(agent: AgentStateInfo, answer: boolean, asking: boolean): Say {
    const detail = agent.message && !answer && !asking ? serverText(agent.messagetext, agent.message) : "";
    switch (agent.state) {
        case "working":
            if (agent.background) {
                const words = serverText(agent.messagetext, agent.message);
                return { mark: "loader", key: "background", words, timed: true, detail: "" };
            }
            return { mark: "loader", key: "working", timed: true, detail: "" };
        case "waiting":
            return { mark: "waiting", key: answer ? "waitingAnswer" : "waiting", timed: true, detail };
        case "error":
            return { mark: "blocked", key: "stopped", timed: false, detail };
        case "done":
            return { mark: "done", key: "done", timed: false, detail: "" };
        default:
            return { mark: "draft", key: "idle", timed: false, detail: "" };
    }
}

function Mark({ mark, label }: { mark: Say["mark"]; label: string }) {
    if (mark === "loader") {
        return <DominoLoader className="mt-dominos-icon" label={label} />;
    }
    if (mark === "done") {
        return <DoneMark label={label} />;
    }
    return <StatusDot state={mark} label={label} />;
}

const SubagentMarks: Record<string, Say["mark"]> = {
    running: "loader",
    done: "done",
    failed: "blocked",
    stopped: "blocked",
    quiet: "draft",
};

function SubagentLine({ sub }: { sub: ConvSubagent }) {
    const t = useT();
    const running = sub.state === "running";
    const key = running && sub.waiting ? "waiting" : sub.state;
    const word = t(
        `conversation.subagent.${["running", "waiting", "done", "failed", "stopped", "quiet"].includes(key) ? key : "quiet"}`
    );
    const name = sub.description || sub.kind || t("conversation.subagent.unnamed");
    const since = running ? (sub.since ?? sub.started) : undefined;
    return (
        <li className="mt-conv-sub" data-state={sub.state} data-testid="conversation-subagent">
            <span className="mt-conv-step-mark">
                <Mark mark={running && sub.waiting ? "waiting" : (SubagentMarks[sub.state] ?? "draft")} label={word} />
            </span>
            <span className="mt-conv-sub-name" data-tip={name}>
                {name}
            </span>
            <span className="mt-conv-sub-state">{word}</span>
            {running ? (
                <LiveTime since={since} />
            ) : sub.started != null && sub.ended != null && sub.ended >= sub.started ? (
                <span className="mt-conv-time">{duration(sub.ended - sub.started, "precise")}</span>
            ) : null}
        </li>
    );
}

export function LiveStrip({
    agent,
    subagents,
    step,
    inTurn = false,
    answer = false,
    asking = false,
    scrolledUp,
    onEnd,
}: {
    agent?: AgentStateInfo;
    subagents?: ConvSubagent[];
    // The step the agent is on, said on the control that goes back to the end.
    step?: string;
    // The turn on screen says the agent works (turnSaysWorking), by its step in progress or its own line: this one is left out
    // while the end of the list is in view. Scrolled up, the control that goes back to the end says it.
    inTurn?: boolean;
    // The last call is a question that waits for the developer's answer: the line says so in its own words.
    answer?: boolean;
    // A card in the message field's place holds the question or the request (composer-ask.ts, cardInSlot): it says what the
    // agent waits for, so the line does not say it again above it. Scrolled up, the control that goes back to the end stays,
    // with the step and with no repeated words.
    asking?: boolean;
    scrolledUp: boolean;
    onEnd: () => void;
}) {
    const t = useT();
    const subs = subagents ?? [];
    const said = (inTurn || asking) && !scrolledUp;
    if ((agent?.state == null || said) && subs.length === 0) {
        return null;
    }
    const say = agent?.state == null || said ? null : sayOf(agent, answer, asking);
    const words = say == null ? "" : say.words || t(`conversation.state.${say.key}`);
    const content =
        say == null ? null : (
            <>
                <span className="mt-conv-step-mark">
                    <Mark mark={say.mark} label={words} />
                </span>
                <span className={cn("mt-conv-state-text", say.words && "min-w-0 truncate")}>{words}</span>
                {say.timed ? <LiveTime since={agent.since} /> : null}
                {say.detail !== "" ? <span className="mt-conv-state-detail">{say.detail}</span> : null}
                {scrolledUp && step ? <span className="mt-conv-state-detail">{step}</span> : null}
            </>
        );
    return (
        <div className="mt-conv-strip" data-testid="conversation-strip" data-state={agent?.state}>
            {content == null ? null : scrolledUp ? (
                <MoltenButton
                    type="button"
                    variant="secondary"
                    size="sm"
                    className="mt-conv-pill"
                    onClick={onEnd}
                    aria-label={t("conversation.backToEnd")}
                    data-tip={t("conversation.backToEnd")}
                    data-testid="conversation-pill"
                >
                    {content}
                    <ArrowDown size={14} aria-hidden />
                </MoltenButton>
            ) : (
                <div className="mt-conv-state" data-testid="conversation-state">
                    {content}
                </div>
            )}
            {subs.length > 0 ? (
                <ul className="mt-conv-subs" aria-label={t("conversation.subagent.list")}>
                    {subs.map((sub) => (
                        <SubagentLine key={sub.id} sub={sub} />
                    ))}
                </ul>
            ) : null}
        </div>
    );
}
