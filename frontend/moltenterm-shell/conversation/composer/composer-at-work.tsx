// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The agents at work, beside Context at the foot of the message field (#3211): how many the conversation's agent has at work,
// every one counted, as the companion's Agents block counts them (companion/subagents-at-work.ts). One that waits for the
// developer, or that failed, shows here without opening anything; the mark of a failure goes once it was seen. A click opens
// the companion at that very block. Nothing is drawn when there is nothing to say.

import type { Atom } from "jotai";
import { useAtomValue } from "jotai";
import { Bot } from "lucide-react";
import type { AgentStateInfo } from "../../agent-state-model";
import { atWorkCounts, readFailuresSeen, type SubagentFacts } from "../../companion/subagents-at-work";
import { useT, useTCount } from "../../i18n/i18n";
import { MoltenButton } from "../../suite/button";
import { StatusDot } from "../../suite/labels";
import "./composer-at-work.css";

// What the element needs of the window (composer-at-work-window.ts in the app).
export type AtWorkDeps = {
    agent: Atom<AgentStateInfo>;
    // The failures the developer saw, as they are kept (readFailuresSeen).
    seen: Atom<unknown>;
    // Brings the companion's Agents block into view.
    show: () => void;
};

type AgentsButtonProps = { subagents: SubagentFacts[]; ended: boolean };

function Mark({ state, text }: { state: "waiting" | "blocked"; text: string }) {
    return (
        <span className="mt-composer-agents-mark" data-state={state}>
            <StatusDot state={state} />
            <span className="mt-composer-agents-say">{text}</span>
        </span>
    );
}

function AgentsButtonOf({ deps, subagents, ended }: AgentsButtonProps & { deps: AtWorkDeps }) {
    const t = useT();
    const tCount = useTCount();
    const agent = useAtomValue(deps.agent);
    const seen = useAtomValue(deps.seen);
    const { working, asking, failed } = atWorkCounts(subagents, ended, agent, readFailuresSeen(seen));
    if (working === 0 && failed === 0) {
        return null;
    }
    const waits = asking > 0 ? tCount("conversation.composer.agentsAsking", asking) : "";
    const fails = failed > 0 ? tCount("conversation.composer.agentsFailed", failed) : "";
    const facts = [working > 0 ? tCount("conversation.composer.agentsWorking", working) : "", waits, fails]
        .filter((s) => !!s)
        .join(", ");
    const label = t("conversation.composer.agentsLabel", { facts });
    const word = t("conversation.composer.agentsWord");
    return (
        <MoltenButton
            type="button"
            variant="ghost"
            size="sm"
            className="mt-composer-context mt-composer-agents"
            aria-label={label}
            data-tip={label}
            onClick={deps.show}
            data-testid="composer-agents"
            data-working={working}
        >
            <Bot size={16} aria-hidden />
            <span>
                <span className="mt-composer-agents-word">{working > 0 ? `${word} ` : word}</span>
                {working > 0 ? working : null}
            </span>
            {waits ? <Mark state="waiting" text={waits} /> : null}
            {fails ? <Mark state="blocked" text={fails} /> : null}
        </MoltenButton>
    );
}

// A field given no window (a test of the field alone) has no such element.
export function AgentsButton({ deps, ...props }: AgentsButtonProps & { deps?: AtWorkDeps }) {
    return deps == null ? null : <AgentsButtonOf deps={deps} {...props} />;
}
