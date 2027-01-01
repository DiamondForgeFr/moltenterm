// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The state of the agent, always in view (FR-CONV-002, #3069, AC-3, AC-10): working and for how long, waiting for the
// developer, idle, or stopped. Under the list, never in it, so that it stays when the developer reads back; scrolled up, the
// same line is a small control that goes back to the end, with the step the agent is on. It says what the agent's state says
// and no more: its sub-agents are in the message field's foot (composer/composer-at-work.tsx, #3211).

import { cn } from "@/util/util";
import { ArrowDown } from "lucide-react";
import { AgentStateInfo } from "../agent-state-model";
import { useT } from "../i18n/i18n";
import { serverText } from "../i18n/server-text";
import { MoltenButton } from "../suite/button";
import { StatusDot, StatusDotState } from "../suite/labels";
import { DoneMark } from "../suite/step-timeline";
import { DominoLoader } from "../suite/suite";
import { ConvTurn } from "./conversation-model";
import { callsWait, LiveTime, waitingOf } from "./conversation-step";
import { plannedTurn, WorkBlock } from "./conversation-steps";

// The agent's prompt takes a message when it is idle, done or stopped; it works or waits for the developer otherwise.
export function agentWorks(agent: AgentStateInfo): boolean {
    return agent == null || agent.state === "working" || agent.state === "waiting";
}

// What of the last turn is on screen while the end of the list is in view.
export type TurnInView = {
    // The steps of a block are listed: folded in one line, they are counted and no more.
    listed: (block: WorkBlock) => boolean;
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
    const held = callsWait(plan.blocks);
    return plan.blocks.some(
        (block) =>
            block.kind === "work" &&
            !(held && block.source === "plan") &&
            inView.listed(block) &&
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

// words: the commands wavesrv says run in the background (subagentsInfo, pkg/molten/attention/subagents.go), in place of the
// key's words, which do not name them. While sub-agents run its words count them, which the agents element of the message field
// does (#3211): the key's words then.
type Say = { mark: "loader" | "done" | StatusDotState; key: string; words?: string; timed: boolean; detail: string };

// answer: it waits for the answer to a question. asking: a card of the message field's place says what it waits for.
function sayOf(agent: AgentStateInfo, answer: boolean, asking: boolean): Say {
    const detail = agent.message && !answer && !asking ? serverText(agent.messagetext, agent.message) : "";
    switch (agent.state) {
        case "working":
            if (agent.background) {
                const words = agent.subagents > 0 ? "" : serverText(agent.messagetext, agent.message);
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

export function LiveStrip({
    agent,
    step,
    inTurn = false,
    answer = false,
    asking = false,
    scrolledUp,
    onEnd,
}: {
    agent?: AgentStateInfo;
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
    const said = (inTurn || asking) && !scrolledUp;
    if (agent?.state == null || said) {
        return null;
    }
    const say = sayOf(agent, answer, asking);
    const words = say.words || t(`conversation.state.${say.key}`);
    const content = (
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
        <div className="mt-conv-strip" data-testid="conversation-strip" data-state={agent.state}>
            {scrolledUp ? (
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
        </div>
    );
}
