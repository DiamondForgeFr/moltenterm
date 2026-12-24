// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The state of the agent, always in view (FR-CONV-002, #3069, AC-3, AC-10): working and for how long, waiting for the
// developer, idle, or stopped, and its sub-agents one line each with their state. Under the list, never in it, so that it
// stays when the developer reads back; scrolled up, the same line is a small control that goes back to the end, with the
// step the agent is on. It says what the agent's state says and no more.

import { ArrowDown } from "lucide-react";
import { AgentStateInfo } from "../agent-state-model";
import { useT } from "../i18n/i18n";
import { serverText } from "../i18n/server-text";
import { MoltenButton } from "../suite/button";
import { StatusDot, StatusDotState } from "../suite/labels";
import { DoneMark } from "../suite/step-timeline";
import { DominoLoader } from "../suite/suite";
import { duration } from "../time-format";
import { ConvSubagent } from "./conversation-model";
import { LiveTime } from "./conversation-step";

// The agent's prompt takes a message when it is idle, done or stopped; it works or waits for the developer otherwise.
export function agentWorks(agent: AgentStateInfo): boolean {
    return agent == null || agent.state === "working" || agent.state === "waiting";
}

type Say = { mark: "loader" | "done" | StatusDotState; key: string; timed: boolean; detail: string };

function sayOf(agent: AgentStateInfo): Say {
    const detail = agent.message ? serverText(agent.messagetext, agent.message) : "";
    switch (agent.state) {
        case "working":
            return { mark: "loader", key: agent.background ? "background" : "working", timed: true, detail: "" };
        case "waiting":
            return { mark: "waiting", key: "waiting", timed: true, detail };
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
    scrolledUp,
    onEnd,
}: {
    agent?: AgentStateInfo;
    subagents?: ConvSubagent[];
    // The step the agent is on, said on the control that goes back to the end.
    step?: string;
    scrolledUp: boolean;
    onEnd: () => void;
}) {
    const t = useT();
    const subs = subagents ?? [];
    if (agent?.state == null && subs.length === 0) {
        return null;
    }
    const say = agent?.state == null ? null : sayOf(agent);
    const content =
        say == null ? null : (
            <>
                <span className="mt-conv-step-mark">
                    <Mark mark={say.mark} label={t(`conversation.state.${say.key}`)} />
                </span>
                <span className="mt-conv-state-text">{t(`conversation.state.${say.key}`)}</span>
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
