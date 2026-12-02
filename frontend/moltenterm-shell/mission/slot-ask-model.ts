// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The question a run of the developer's own asks when no heavy-work slot is free (#2768, FR-SHELL-161): the local CI and a
// build never queue silently behind the agents' runs, so the window asks once, naming who holds the slots. The developer
// either goes first in line (the run waits for the next free slot, ahead of the agents') or runs anyway (one slot over what
// this computer takes). Pure over the interface's translation, so a test drives it with data.

import { jobLabel } from "../activity/job-words";
import { t, tCount } from "../i18n/i18n";

// must match HeavyRun in pkg/molten/resources/view.go, as much as the question needs
export type SlotHolder = {
    id?: string;
    agent?: string;
    ticket?: number;
    kind?: string;
    branch?: string;
    over?: boolean;
};

// must match SlotBusy in pkg/molten/mission/slots.go
export type SlotBusy = {
    holders: SlotHolder[];
    inuse: number;
    ceiling: number;
    // false: this computer is busy, so no slot is granted before it calms down, even a free one
    open: boolean;
};

// The developer's answers, as the commands take them (CiRunRequest.Place, RunRequest.Place).
export type SlotAnswer = "first" | "anyway";

export type SlotChoice = { answer: SlotAnswer; label: string; hint: string };

export type SlotAskView = {
    // What is asked: why the run would wait.
    question: string;
    // Who holds the slots, "" when nobody is named.
    holders: string;
    choices: SlotChoice[];
};

// "Hilda #2758 tests (vitest)": the agent, its ticket and what it runs, as much as is known; a run nobody named is "a heavy
// run".
export function slotHolderName(holder: SlotHolder): string {
    const parts: string[] = [];
    if (holder?.agent) {
        parts.push(holder.agent);
    }
    if (holder?.ticket > 0) {
        parts.push(`#${holder.ticket}`);
    }
    if (holder?.kind) {
        parts.push(jobLabel(t, { kind: holder.kind }));
    }
    return parts.length > 0 ? parts.join(" ") : t("mc.slotAsk.unnamed");
}

export function slotAskView(busy: SlotBusy): SlotAskView {
    const holders = (busy?.holders ?? []).map(slotHolderName).join(", ");
    const question =
        busy?.open === false ? t("mc.slotAsk.busy") : tCount("mc.slotAsk.taken", Math.max(busy?.ceiling ?? 1, 1));
    return {
        question,
        holders: holders ? t("mc.slotAsk.holders", { holders }) : "",
        choices: [
            { answer: "first", label: t("mc.slotAsk.first"), hint: t("mc.slotAsk.firstHint") },
            { answer: "anyway", label: t("mc.slotAsk.anyway"), hint: t("mc.slotAsk.anywayHint") },
        ],
    };
}
