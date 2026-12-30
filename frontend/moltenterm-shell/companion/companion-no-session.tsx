// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The companion of an agent that has no session to show (FR-CONV-001, #3159): every new one until its first message, and
// always one MoltenTerm cannot read. Who the agent is and where it works do not wait for a session, and no bar names them
// any more: the main agent's card says them here too, above what the companion says of the session. Loaded on demand, out
// of the startup bundle (companion-view.tsx).

import { makeIconClass } from "@/util/util";
import type { AgentStateInfo } from "../agent-state-model";
import { AiIcon } from "../ai-icon";
import { useT } from "../i18n/i18n";
import { AgentAccountScope } from "../settings/agent-accounts-view";
import { GlowRing } from "../suite/suite";
import { CompanionBlock } from "./companion-block";
import "./companion-dashboard.css";
import { HeroAccountMismatch, heroAgent, HeroIdentity, heroState } from "./companion-hero";
import type { CompanionView } from "./companion-model";
import { CompanionPlace } from "./companion-place";
import { mainAgentRow } from "./companion-recap-model";

export function CompanionNoSession({
    view,
    agentState,
    usage,
    children,
}: {
    // Null while wavesrv has not answered, or when it did not.
    view: CompanionView;
    agentState: AgentStateInfo;
    // The plan usage, which shows while the companion looks for the session.
    usage?: React.ReactNode;
    // What the companion says of the session: it is being looked for, it cannot be read.
    children: React.ReactNode;
}) {
    const t = useT();
    const row = mainAgentRow(view, agentState);
    const agent = heroAgent(heroState(row));
    return (
        <div className="flex h-full min-h-0 w-full flex-col overflow-y-auto" data-testid="companion-no-session">
            <div className="mt-cdash">
                <AgentAccountScope info={agentState}>
                    <CompanionBlock
                        className="mt-cdash-hero"
                        heading="h2"
                        label={t("companion.dash.mainAgent")}
                        icon={<i className={makeIconClass(AiIcon, true)} aria-hidden="true" />}
                        data-agent={agent}
                    >
                        <GlowRing on={agent === "running"} />
                        <span className="mt-cdash-heat" aria-hidden="true" />
                        <div className="mt-cdash-hero-grid">
                            <div className="mt-cdash-id">
                                <HeroIdentity row={row} agent={agentState.agent} />
                                <HeroAccountMismatch blockId={agentState.blockid} />
                            </div>
                            <CompanionPlace blockId={agentState.blockid} branch={view?.session?.branch} />
                        </div>
                    </CompanionBlock>
                </AgentAccountScope>
                {usage}
                <div className="flex flex-1 flex-col justify-center">{children}</div>
            </div>
        </div>
    );
}
