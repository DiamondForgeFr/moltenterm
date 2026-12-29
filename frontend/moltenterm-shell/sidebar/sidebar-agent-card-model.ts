// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The agent card of the side panel (FR-SHELL-163, DS-SHELL-160): what a card says and the rules behind it, pure so they
// are tested without a window. A card is a person's, not a view's: a medallion with the agent's initial, a first name, a
// state told as a sentence, and, unfolded, what it works on and the people around it.

import { agentFactsLine, agentRunFacts } from "../agent-facts";
import { subagentKindKey, type SubagentRow, type SubagentRowState } from "../agent-info/agent-info-model";
import type { AgentStateInfo } from "../agent-state-model";
import type { CompanionView } from "../companion/companion-model";
import type { TFunction } from "../i18n/i18n";
import type { StatusDotState } from "../suite/labels";
import { duration } from "../time-format";

// The first letter of a text in capitals, the rest as it is: the server's and the agents' words start in lower case
// ("fixing the CI of #12"), and the card says a sentence.
export function upperFirst(text: string): string {
    const chars = Array.from(text ?? "");
    if (chars.length === 0) {
        return "";
    }
    return chars[0].toLocaleUpperCase() + chars.slice(1).join("");
}

// What the medallion of a person shows: the first letter of the name, in capitals.
export function initialOf(name: string): string {
    return (Array.from((name ?? "").trim())[0] ?? "?").toLocaleUpperCase();
}

// The sentence under the first name (AC-3): what the agent says it does, else its state, in capitals.
export function agentCardSentence(doing: string): string {
    return upperFirst((doing ?? "").trim());
}

// What the agent works on, under the head of its unfolded card (AC-4): the ticket and the name its session states ("#2814
// A search filter for the settings"), the ticket alone or the name alone; "" when it states neither, and the row is left
// out. The companion's view is the one the card follows while it is open.
export function agentWorkingOn(view: CompanionView): string {
    const session = view?.session;
    const ticket = (session?.ticket ?? 0) > 0 ? `#${session.ticket}` : "";
    const name = (session?.name || session?.title || "").trim();
    return [ticket, name].filter(Boolean).join(" ");
}

// The provider, model and effort the run reported, "Claude Code · Opus 5.5 · high": a part the agent did not report is
// left out, and "" when it reported none.
export function agentRuns(info: AgentStateInfo): string {
    return agentFactsLine(agentRunFacts(info));
}

// The line under a sub-agent's description: its kind ("General purpose"), then how long it has run, in whole minutes, while
// it works, or how it ended (finished, failed, quiet). A kind that only repeats the description is left out.
export function subagentCardLine(t: TFunction, row: SubagentRow, now: number): string {
    const kindKey = subagentKindKey(row.kind);
    const kind = kindKey ? t(kindKey) : row.kind !== row.name ? row.kind : "";
    const since =
        row.state === "working"
            ? row.started
                ? duration(now - row.started, "coarse")
                : ""
            : t(`agentInfo.subState.${row.state}`);
    return [kind, since].filter(Boolean).join(" · ");
}

// A sub-agent's state mark on its small portrait's edge: working is the running arc, quiet a hollow dot, finished the
// patina dot and failed the ember diamond.
export function subagentStateMark(state: SubagentRowState): StatusDotState {
    switch (state) {
        case "working":
            return "running";
        case "done":
            return "ready";
        case "error":
            return "blocked";
    }
    return "draft";
}
