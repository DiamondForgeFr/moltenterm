// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What paints the panel of a terminal that runs an agent (FR-CONV-001, #3159). A terminal paints its whole panel with its
// own theme, header included, so its bar was dark in the light theme and the conversation, drawn over it, wore the
// terminal's background instead of the one of the panels beside it. An agent's panel paints like any other: its bar
// stands on the app's surface in both appearances, the conversation too, and the terminal's background, with the dark
// island of the light theme (dark-surface.ts), goes down to the terminal itself. A terminal without an agent is unchanged.

import type { TermViewModel } from "@/app/view/term/term-model";
import { NullAtom, useAtomValueSafe } from "@/util/util";
import { type Atom, useAtomValue } from "jotai";
import type { CSSProperties } from "react";
import type { AgentStateInfo } from "../agent-state-model";
import { AgentStates } from "../agent-state-store";
import type { Look, LookState } from "../conversation/look-model";
import { groundLook, LookPours, type Pour } from "../conversation/look-pour";
import { LookStore } from "../conversation/look-store";
import { isDarkSurface } from "../dark-surface";

const NullLookAtom = NullAtom as Atom<LookState>;
const NullAgentAtom = NullAtom as Atom<AgentStateInfo>;
const NullPourAtom = NullAtom as Atom<Pour>;

export type FrameGround = {
    // The background the frame paints under the header and the view, null for the app's own surface.
    bg: MetaType;
    // The whole panel stays dark in the light theme.
    dark: boolean;
};

export type TermGround = {
    style: CSSProperties;
    dark: boolean;
};

// A terminal with MoltenTerm's own header (not a command, not a Wave app) that runs an agent wears the agent's bar.
export function wearsAgentBar(termHeader: boolean, agent: AgentStateInfo, preview: boolean): boolean {
    return termHeader && agent != null && !preview;
}

// The terminal's background is see-through (term:transparency), so under the terminal the frame paints nothing: what shows
// through it stays what it was.
export function frameGround(viewBg: MetaType, agentBar: boolean, look: Look): FrameGround {
    if (!agentBar) {
        return { bg: viewBg, dark: isDarkSurface(viewBg?.bg) };
    }
    return { bg: look === "conversation" ? null : { bg: "transparent" }, dark: false };
}

export function termGround(viewBg: MetaType, agentBar: boolean, look: Look): TermGround {
    if (!agentBar || look === "conversation" || !viewBg?.bg) {
        return { style: undefined, dark: false };
    }
    return { style: { "--mt-term-ground": viewBg.bg } as CSSProperties, dark: isDarkSurface(viewBg.bg) };
}

export function useFrameGround(
    blockId: string,
    viewModel: ViewModel,
    viewBg: MetaType,
    agent: AgentStateInfo,
    preview: boolean
): FrameGround {
    const termHeader = useAtomValueSafe(viewModel?.useTermHeader) === true;
    const agentBar = wearsAgentBar(termHeader, agent, preview);
    const look = useAtomValue(agentBar ? LookStore.getInstance().stateAtom(blockId) : NullLookAtom);
    const pour = useAtomValue(agentBar ? LookPours.getInstance().pourAtom(blockId) : NullPourAtom);
    return frameGround(viewBg, agentBar, groundLook(look?.displayed ?? "terminal", pour));
}

export function useTermGround(blockId: string, model: TermViewModel, look: Look): TermGround {
    const termHeader = useAtomValueSafe(model.useTermHeader) === true;
    const agent = useAtomValue(termHeader ? AgentStates.getInstance().blockAtom(blockId) : NullAgentAtom);
    const viewBg = useAtomValue(model.blockBg);
    const agentBar = wearsAgentBar(termHeader, agent, false);
    const pour = useAtomValue(agentBar ? LookPours.getInstance().pourAtom(blockId) : NullPourAtom);
    return termGround(viewBg, agentBar, groundLook(look, pour));
}

// The ground the terminal of an agent has when it is in front, whatever is in front now.
export function useTerminalGround(model: TermViewModel): TermGround {
    return termGround(useAtomValue(model.blockBg), true, "terminal");
}
