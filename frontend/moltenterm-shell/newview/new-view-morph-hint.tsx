// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The launcher's way forward when nothing matches (FR-SHELL-089, #1672): ask the workspace's agent for the tool with
// /mt-morph, or, with no agent in the workspace, show the agents that can start. Mounted only on an empty result, so the
// agents' state changes re-render nothing else of the launcher.

import { atoms } from "@/app/store/global";
import { fireAndForget } from "@/util/util";
import { useAtomValue } from "jotai";
import type React from "react";
import { useEffect, useMemo } from "react";
import { actionGate, gateMessage, morphWorks } from "../agent-info/agent-action-gate";
import { useFeatureMatrix } from "../agent-info/agent-features-model";
import { agentCallName, type AgentStateInfo } from "../agent-state-model";
import { AgentStates } from "../agent-state-store";
import { useT } from "../i18n/i18n";
import { morphCall, morphCallText, workspaceMorphChoice } from "../morph/morph-call-model";
import { MoltenButton } from "../suite/button";

type NewViewMorphHintProps = {
    query: string;
    onAsk: (agent: AgentStateInfo, request: string) => Promise<void>;
    onStartAgent: () => void;
    // Enter on the empty result runs the hint's one action: the launcher reads it here.
    actionRef: React.RefObject<() => void>;
};

export function NewViewMorphHint({ query, onAsk, onStartAgent, actionRef }: NewViewMorphHintProps) {
    const t = useT();
    const data = useAtomValue(AgentStates.getInstance().dataAtom);
    const wsId = useAtomValue(atoms.workspaceId);
    const tabId = useAtomValue(atoms.staticTabId);
    const matrix = useFeatureMatrix();
    const { agent, unable } = useMemo(
        () => workspaceMorphChoice(data, wsId, tabId, (id) => morphWorks(matrix, id)),
        [data, wsId, tabId, matrix]
    );
    const ask = () => fireAndForget(() => onAsk(agent, query));
    const action = agent ? ask : onStartAgent;
    useEffect(() => {
        actionRef.current = action;
        return () => {
            actionRef.current = null;
        };
    });
    if (agent) {
        const name = agentCallName(agent);
        return (
            <div className="flex flex-col gap-2 px-3.5 pb-3" data-testid="new-view-morph">
                <MoltenButton
                    type="button"
                    variant="primary"
                    className="self-start rounded-4 px-2.5 py-1"
                    data-testid="new-view-morph-ask"
                    data-tip={t("newView.morph.askTitle", { text: morphCallText(agent.agent, query), agent: name })}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={ask}
                >
                    {morphCall(agent.agent)
                        ? t("newView.morph.ask", { agent: name, morph: morphCall(agent.agent) })
                        : t("newView.morph.askPlain", { agent: name })}
                </MoltenButton>
            </div>
        );
    }
    return (
        <div className="flex flex-col gap-2 px-3.5 pb-3" data-testid="new-view-morph">
            <span className="text-12 text-muted" data-testid={unable ? "new-view-morph-unable" : undefined}>
                {unable
                    ? gateMessage(actionGate(matrix, unable.agent, "morph"), unable.agentname)
                    : t("newView.morph.noAgent")}
            </span>
            <MoltenButton
                type="button"
                variant="primary"
                className="self-start rounded-4 px-2.5 py-1"
                data-testid="new-view-morph-start"
                data-tip={t("newView.morph.startTitle")}
                onMouseDown={(e) => e.preventDefault()}
                onClick={onStartAgent}
            >
                {unable ? t("newView.morph.startOther") : t("newView.morph.start")}
            </MoltenButton>
        </div>
    );
}
