// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// An agent slot (FR-SHELL-080): a view pinned everywhere opens in each workspace with its own agent, so the terminal
// that held an agent when the view was pinned opens empty, in the project's folder, and offers to start one. Nothing
// starts unasked; the line goes once an agent runs there.
//
// A terminal reopened with the agent it held (FR-SHELL-088) resumes it: ../reopen/resume-agent.tsx.

import { fireAndForget } from "@/util/util";
import { useAtomValue } from "jotai";
import { useEffect, useState } from "react";
import { AgentStates } from "../agent-state-store";
import { useT } from "../i18n/i18n";
import { ResumeAgentMetaKey } from "../reopen/reopen-model";
import { ResumeAgentHost } from "../reopen/resume-agent";
import { MoltenButton } from "../suite/button";
import { PanelToolbar } from "../suite/panel-toolbar";
import { AgentSlotAgentMetaKey } from "../workspace-views/view-suggestions";
import { AgentSlotMetaKey } from "./view-pins-model";
import { startAgentInSlot } from "./view-pins-store";

// The name of the agent the first launch picked for this slot (FR-ONB-009), from the agent catalog; null when the slot
// names none, so it offers any agent.
function useSlotAgentName(value: unknown): string {
    const id = typeof value === "string" ? value : "";
    const [name, setName] = useState<string>(null);
    useEffect(() => {
        setName(null);
        if (!id) {
            return;
        }
        let live = true;
        fireAndForget(async () => {
            const { listOnboardingAgents } = await import("../../moltenterm-onboarding/onboarding-client");
            const agent = ((await listOnboardingAgents())?.agents ?? []).find((a) => a.id === id && a.found);
            if (live && agent != null) {
                setName(agent.name);
            }
        });
        return () => {
            live = false;
        };
    }, [id]);
    return name;
}

export function AgentSlotBanner({ blockId, meta }: { blockId: string; meta: Record<string, any> }) {
    return (
        <>
            <ResumeAgentHost blockId={blockId} value={meta?.[ResumeAgentMetaKey]} />
            <AgentSlotOffer blockId={blockId} meta={meta} />
        </>
    );
}

function AgentSlotOffer({ blockId, meta }: { blockId: string; meta: Record<string, any> }) {
    const t = useT();
    const agent = useAtomValue(AgentStates.getInstance().blockAtom(blockId));
    const [starting, setStarting] = useState(false);
    const picked = useSlotAgentName(meta?.[AgentSlotAgentMetaKey]);
    if (meta?.[AgentSlotMetaKey] !== true || agent != null) {
        return null;
    }
    return (
        <PanelToolbar
            tone="note"
            density="tight"
            size="meta"
            className="leading-4"
            data-testid="agent-slot"
            role="note"
        >
            <span className="min-w-0 flex-1 truncate">{t("sidebar.pins.slot.text")}</span>
            <MoltenButton
                type="button"
                variant="primary"
                size="sm"
                data-tip={t("sidebar.pins.slot.startTitle")}
                disabled={starting}
                data-testid="agent-slot-start"
                onClick={() => {
                    setStarting(true);
                    startAgentInSlot(blockId).finally(() => setStarting(false));
                }}
            >
                {picked ? t("sidebar.pins.slot.startAgent", { agent: picked }) : t("sidebar.pins.slot.start")}
            </MoltenButton>
        </PanelToolbar>
    );
}
