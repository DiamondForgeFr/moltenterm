// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The small portrait of a real agent in a list (FR-MC-056, #2995): the side panel's brass medallion (PersonPortrait, 20 px)
// with its state on its edge, in the column where a launch in line has its empty seat. An agent that was a launch in
// line a moment ago comes in over the seat's outline (ArrivalSeat): the line turned into the agent in its place.

import { PersonPortrait } from "../sidebar/sidebar-agent-card";
import { initialOf } from "../sidebar/sidebar-agent-card-model";
import "../sidebar/sidebar-agents.css";
import type { StatusDotState } from "../suite/labels";
import { ArrivalSeat } from "./waiting-launch";

export function AgentMini({
    name,
    mark,
    arrival,
    heat,
}: {
    name: string;
    mark: StatusDotState;
    arrival?: boolean;
    // The portrait takes this state of the heat scale instead of the brass: a failed agent's is blocked (#2091).
    heat?: "blocked";
}) {
    return (
        <span
            className="mt-q-slot"
            data-arrived={arrival ? "" : undefined}
            data-tile-heat={heat}
            data-testid="agent-mini"
        >
            {arrival ? <ArrivalSeat /> : null}
            <PersonPortrait initial={initialOf(name)} mark={mark} />
        </span>
    );
}
