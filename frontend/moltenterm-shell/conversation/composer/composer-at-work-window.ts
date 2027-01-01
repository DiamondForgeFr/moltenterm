// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What the agents element of the message field reads of the window (composer-at-work.tsx, #3211).

import { AgentStates } from "../../agent-state-store";
import { failuresSeenAtom } from "../../companion/failures-seen";
import type { AtWorkDeps } from "./composer-at-work";

export function windowAtWorkDeps(blockId: string): AtWorkDeps {
    return {
        agent: AgentStates.getInstance().blockAtom(blockId),
        seen: failuresSeenAtom(blockId),
        // Loaded with the click, as what shows the context.
        show: () => void import("../../companion/companion-open").then((m) => m.showAgents(blockId)),
    };
}
