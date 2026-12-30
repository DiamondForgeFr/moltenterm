// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// An agent's portrait (FR-SHELL-163, DS-SHELL-160), the same face wherever the agent stands (#3159): the side panel's card
// and, a third larger, the companion's. The brass tile's recipe (the --df-tile-* slots, no colour of its own), the first
// letter of its name, its tool's logo at its foot and its state on its edge, in the heat scale. Decorative: the text
// beside it says the name, the tool and the state.

import { cn } from "@/util/util";
import "./agent-portrait.css";
import { ProviderMark } from "./provider-marks/provider-mark";
import { markOf } from "./provider-marks/provider-marks";
import { SidebarGlyph } from "./sidebar/sidebar-icons";
import { StateMark } from "./state-mark";
import type { StatusDotState } from "./suite/labels";

// The logo's side in the portrait's own pixels. A tool whose logo may not be drawn that small, and an agent with none, take
// the generic agent glyph.
const LogoSlot = 9;
// must match .mt-sb-portrait.is-lg in agent-portrait.css
const LargeZoom = 4 / 3;

export function AgentPortrait({
    initial,
    agent,
    mark,
    size = "md",
}: {
    initial: string;
    agent?: string;
    mark: StatusDotState;
    // md: 30 px, a card of the side panel. lg: 40 px, the companion's.
    size?: "md" | "lg";
}) {
    const logo = markOf(agent);
    const drawn = LogoSlot * (size === "lg" ? LargeZoom : 1);
    return (
        <span
            className={cn("mt-sb-portrait", size === "lg" && "is-lg")}
            aria-hidden
            data-testid="sidebar-agent-portrait"
            data-mark={mark}
        >
            {initial}
            <span className="mt-sb-portrait-pm" data-testid="sidebar-agent-provider">
                {logo != null && logo.minHeight <= drawn ? (
                    <ProviderMark agent={agent} slot={LogoSlot} />
                ) : (
                    <SidebarGlyph name="agents" size={LogoSlot} />
                )}
            </span>
            <span className="mt-sb-portrait-state">
                <StateMark kind={mark} />
            </span>
        </span>
    );
}
