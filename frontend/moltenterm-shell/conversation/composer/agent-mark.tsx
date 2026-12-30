// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// An agent at its place in the text of a message (FR-CONT-020, FR-CONV-003, #842), after the validated mockup of #3159: its
// tool's logo on a tile, over the colour of its workspace, and its name. The pointer on it, or the arrows of the field, show who
// it is above it: what it does, its tool, its state and its workspace. One that left, or whose name is another's too, is dimmed
// and says so. Only presentation: who the agent is now is the caller's (composer-agents.ts).

import { type CSSProperties, useId, useState } from "react";
import { AgentPortrait } from "../../agent-portrait";
import { agentStateLabel, agentStateMark } from "../../agent-state-model";
import { useT } from "../../i18n/i18n";
import { ProviderMark } from "../../provider-marks/provider-mark";
import { markOf } from "../../provider-marks/provider-marks";
import { initialOf, upperFirst } from "../../sidebar/sidebar-agent-card-model";
import { SidebarGlyph } from "../../sidebar/sidebar-icons";
import { TipSurface } from "../../suite/tips";
import { colourStops } from "../../workspace-colour";
import "./agent-mark.css";
import { type Mention, type MentionAgent, type MentionFate, mentionWords } from "./composer-agents";

const PreviewWidth = 320;
const LogoSlot = 12;

type Say = (key: string, vars?: Record<string, unknown>) => string;

// The colour of an agent's workspace, for the rule that draws it (--mt-agent-place); none for a workspace without one.
export function placeStyle(colour: string): CSSProperties {
    const stops = colourStops(colour);
    return stops.length === 0 ? undefined : ({ "--mt-agent-place": stops[0] } as CSSProperties);
}

// The logo of an agent's tool. A tool with none, and one whose logo may not be drawn that small, take the generic glyph.
export function AgentLogo({ agent, slot }: { agent: string; slot: number }) {
    const logo = markOf(agent);
    return logo != null && logo.minHeight <= slot ? (
        <ProviderMark agent={agent} slot={slot} />
    ) : (
        <SidebarGlyph name="agents" size={slot} />
    );
}

// The state in words: one MoltenTerm does not know is said to be unknown, never shown as rest.
export function stateWords(t: Say, state: string): string {
    return state === "" ? t("conversation.composer.agentStateUnknown") : agentStateLabel(state);
}

const FateKeys: Record<Exclude<MentionFate, "here">, string> = {
    gone: "conversation.composer.agentGoneShort",
    taken: "conversation.composer.agentTakenShort",
    shared: "conversation.composer.agentSharedShort",
};

// Where the agent stands, on one line: its tool, its state and its workspace, or why its name says nothing any more.
export function standsWords(t: Say, { agent, fate }: Pick<Mention, "agent" | "fate">): string {
    if (fate !== "here") {
        return t(FateKeys[fate], { name: agent.name });
    }
    const state = stateWords(t, agent.state);
    return agent.workspace === ""
        ? t("conversation.composer.agentStands", { tool: agent.tool, state })
        : t("conversation.composer.agentStandsIn", { tool: agent.tool, state, workspace: agent.workspace });
}

export function AgentPreview({ mention }: { mention: Mention }) {
    const t = useT();
    const { agent, fate } = mention;
    const here = fate === "here" || fate === "shared";
    return (
        <span className="mt-agent-preview" data-testid="agent-mark-preview">
            <AgentPortrait
                initial={initialOf(agent.name)}
                agent={agent.agent}
                mark={here ? agentStateMark(agent.state) : "draft"}
            />
            <span className="mt-agent-preview-text">
                <span className="mt-agent-preview-name">{agent.name}</span>
                {here && agent.doing !== "" ? (
                    <span className="mt-agent-preview-line">{upperFirst(agent.doing)}</span>
                ) : null}
                <span className="mt-agent-preview-line">{standsWords(t, mention)}</span>
            </span>
        </span>
    );
}

export function AgentMark({
    mention,
    picked = false,
    onPlace,
}: {
    mention: Mention;
    // The mark is the selection of the field it is written in.
    picked?: boolean;
    // The mark is drawn over the text of a field, which keeps the keyboard: a click on it puts the caret beside it.
    onPlace?: () => void;
}) {
    const previewId = useId();
    const [mark, setMark] = useState<HTMLSpanElement>(null);
    const [over, setOver] = useState(false);
    const { agent, fate } = mention;
    return (
        <>
            <span
                ref={setMark}
                className="mt-agent-mark"
                style={placeStyle(agent.colour)}
                data-picked={picked ? "" : undefined}
                data-fate={fate === "here" ? undefined : fate}
                onMouseDown={onPlace == null ? undefined : (e) => e.preventDefault()}
                onClick={onPlace}
                onPointerEnter={() => setOver(true)}
                onPointerLeave={() => setOver(false)}
                data-testid="agent-mark"
            >
                <span className="mt-agent-mark-tile" aria-hidden>
                    <AgentLogo agent={agent.agent} slot={LogoSlot} />
                </span>
                <span className="mt-agent-mark-label">{mentionWords(agent)}</span>
            </span>
            {mark != null && (over || picked) ? (
                <TipSurface element={mark} id={previewId} kind="picture" placement="top-start" maxWidth={PreviewWidth}>
                    <AgentPreview mention={mention} />
                </TipSurface>
            ) : null}
        </>
    );
}

// How wide the name is drawn in its mark, so that the blank of the text is made for it. 0 outside a page.
export function measureAgentLabel(label: string): number {
    if (typeof document === "undefined") {
        return 0;
    }
    const probe = document.createElement("span");
    probe.className = "mt-agent-mark-label mt-agent-mark-probe";
    probe.textContent = label;
    document.body.append(probe);
    const width = probe.getBoundingClientRect().width;
    probe.remove();
    return width;
}

// What the arrows say of a mark they stop on: who it is, and how it goes.
export function pickedAgentWords(t: Say, mention: Mention): string {
    return t("conversation.composer.agentPicked", {
        name: mentionWords(mention.agent),
        stands: standsWords(t, mention),
    });
}

// What an agent's row says it does: its tool alone when the agent says nothing.
export function doingWords(t: Say, agent: MentionAgent): string {
    return agent.doing === ""
        ? agent.tool
        : t("conversation.composer.agentDoes", { tool: agent.tool, doing: agent.doing });
}
