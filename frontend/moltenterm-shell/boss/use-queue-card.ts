// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Whether Brokk's talk window has something about the queue to show (FR-MC-055, #2986): a proposal before the developer, a
// question about a project that joined it, or what he said of the last answer. The card itself (brokk-queue-card.tsx) loads
// the first time one of them is there; this is all the window reads up front.

import { globalStore } from "@/app/store/jotaiStore";
import { useAtomValue } from "jotai";
import { QueueManager } from "../agent-queue/queue-store";
import { AgentsViewModel } from "./brokk-agents-view";

export function useQueueCardShown(): boolean {
    const proposed = useAtomValue(QueueManager.getInstance().proposedAtom, { store: globalStore });
    const question = useAtomValue(AgentsViewModel.getInstance().questionAtom, { store: globalStore });
    const note = useAtomValue(AgentsViewModel.getInstance().noteAtom, { store: globalStore });
    return proposed != null || question != null || note != null;
}
