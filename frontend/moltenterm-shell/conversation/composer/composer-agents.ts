// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The agents an "@" names in a message (FR-CONT-020, FR-CONV-003, #842): who runs, in which workspace, doing what, and what
// became of the ones a message names already. Pure: the window's copy of wavesrv's agents and workspaces comes from the caller
// (composer-agents-window.ts), so that the order, the search and the checks before a message leaves are tested without a window.
//
// A mention is an agent, not a word: it follows its terminal's agent through a change of name, and says so when that agent left
// or when its name could be read as another's. What a message says of it is its first name alone, "@Zoé", which is what
// MoltenTerm finds an agent by.

import {
    AgentStateMarks,
    agentStateMessage,
    agentToolName,
    type AgentStateInfo,
    type AgentStatesData,
} from "../../agent-state-model";
import { workspaceAgents } from "../../sidebar/sidebar-agents-model";
import { pathBaseName } from "../../workspace-project";
import { agentMarkOf, AgentMarkSlots, AgentMarkStep, AgentMarkWidths } from "./composer-marks";
import { plainWord } from "./composer-picker";

export type MentionAgent = {
    // The terminal it runs in, which is who it is while its name may change.
    blockid: string;
    // Its tool's id, for the logo, and its name ("Claude Code").
    agent: string;
    tool: string;
    name: string;
    // The folder's name of the project it works in, "" for none.
    project: string;
    // What it says it is doing, "" when it says nothing: never made up.
    doing: string;
    // One of the states MoltenTerm knows, "" when it does not know this one.
    state: string;
    started: number;
    // Its workspace: "" when the window knows no such workspace.
    workspaceid: string;
    workspace: string;
    colour: string;
    // The workspace the writer is in.
    own: boolean;
    // The "@" offers it. The agent of this very conversation is not, nor one of another context than the window's: they are here
    // because a name is only plain while nobody else has it.
    listed: boolean;
};

// agents: in the order of the list, workspace by workspace. known: false until the window has read who runs and where.
export type MentionAgents = { known: boolean; agents: MentionAgent[] };

// What a window without the agents gives: there is none to name, and nothing is waited for.
export const NoAgents: MentionAgents = { known: true, agents: [] };

export type MentionPlace = { id: string; name: string; colour: string; own: boolean; listed: boolean };

function mentionAgentOf(info: AgentStateInfo, place: MentionPlace, blockId: string): MentionAgent {
    return {
        blockid: info.blockid,
        agent: info.agent ?? "",
        tool: agentToolName(info),
        name: (info.firstname ?? "").trim(),
        project: info.project ? pathBaseName(info.project) : "",
        doing: agentStateMessage(info).trim(),
        state: AgentStateMarks[info.state] != null ? info.state : "",
        started: info.started ?? 0,
        workspaceid: place?.id ?? "",
        workspace: place?.name ?? "",
        colour: place?.colour ?? "",
        own: place?.own === true,
        listed: place?.listed !== false && info.blockid !== blockId,
    };
}

// The agents of the places, in the places' order and in the one of the side panel in each, then those that run in a workspace the
// window knows nothing of (another window's, that nobody named). An agent without a first name has nothing to be called by.
export function mentionAgentsOf(data: AgentStatesData, places: MentionPlace[], blockId: string): MentionAgent[] {
    const placed = new Set(places.map((place) => place.id));
    const elsewhere = Object.values(data?.states ?? {})
        .filter((info) => !placed.has(info.workspaceid) && !!(info.agent || info.agentname))
        .sort((a, b) => (a.started ?? Infinity) - (b.started ?? Infinity) || a.blockid.localeCompare(b.blockid));
    return [
        ...[...places]
            .sort((a, b) => Number(b.own) - Number(a.own))
            .flatMap((place) => workspaceAgents(data, place.id).map((info) => mentionAgentOf(info, place, blockId))),
        ...elsewhere.map((info) => mentionAgentOf(info, null, blockId)),
    ].filter((agent) => agent.name !== "");
}

function sameAgent(a: MentionAgent, b: MentionAgent): boolean {
    const keys = Object.keys(a) as (keyof MentionAgent)[];
    return keys.length === Object.keys(b).length && keys.every((key) => a[key] === b[key]);
}

// The same agents saying the same things: every event of every agent makes a new list, and a reader renders for what changed.
export function sameMentionAgents(a: MentionAgents, b: MentionAgents): boolean {
    return (
        a.known === b.known &&
        a.agents.length === b.agents.length &&
        a.agents.every((agent, i) => sameAgent(agent, b.agents[i]))
    );
}

// What is typed looks like a place in the project: the files come before the agents.
export function readsAsPath(query: string): boolean {
    return /[./]/.test(query);
}

const NoMatch = 3;

function matchRank(agent: MentionAgent, wanted: string): number {
    const name = plainWord(agent.name);
    if (name.startsWith(wanted)) {
        return 0;
    }
    if (name.includes(wanted)) {
        return 1;
    }
    return plainWord(agent.project).includes(wanted) ? 2 : NoMatch;
}

// The agents a typed word leaves, by their first name or their project, whatever the case and the accents. They stay in their
// workspace, where the ones whose name starts with the word come first.
export function visibleAgents(agents: MentionAgent[], query: string): MentionAgent[] {
    const wanted = plainWord(query);
    const listed = agents.filter((agent) => agent.listed);
    if (wanted === "") {
        return listed;
    }
    const places = [...new Set(listed.map((agent) => agent.workspaceid))];
    return places.flatMap((id) =>
        listed
            .filter((agent) => agent.workspaceid === id && matchRank(agent, wanted) < NoMatch)
            .sort((a, b) => matchRank(a, wanted) - matchRank(b, wanted))
    );
}

// The first agent whose name starts with what was typed, -1 for none: a name is what an "@" and a word mean, wherever its
// workspace stands in the list.
export function namedFirst(agents: MentionAgent[], query: string): number {
    const wanted = plainWord(query);
    return wanted === "" ? -1 : agents.findIndex((agent) => matchRank(agent, wanted) === 0);
}

// An agent of the draft: the mark that names it, and what was known of it when the writer chose it.
export type HeldMention = { mark: string; agent: MentionAgent };

// here: the agent runs, under this name. gone: it left, or its terminal runs another agent. taken: it left, and another agent has
// its name now. shared: another agent that runs has the same name.
export type MentionFate = "here" | "gone" | "taken" | "shared";

// A mention as things stand: the agent as it is now (its name and its state may have changed), else as it was last known.
export type Mention = HeldMention & { fate: MentionFate };

function sameName(a: string, b: string): boolean {
    return a.normalize("NFC").toLowerCase() === b.normalize("NFC").toLowerCase();
}

// The same agent in the same terminal: its run goes on, whatever its name, or it was started again there under its name.
function isStill(held: MentionAgent, now: MentionAgent): boolean {
    if (now.blockid !== held.blockid || now.agent !== held.agent) {
        return false;
    }
    return (held.started > 0 && now.started === held.started) || sameName(now.name, held.name);
}

export function mentionNow(held: HeldMention, now: MentionAgents): Mention {
    if (!now.known) {
        return { ...held, fate: "here" };
    }
    const agent = now.agents.find((candidate) => isStill(held.agent, candidate));
    if (agent == null) {
        const taken = now.agents.some((candidate) => sameName(candidate.name, held.agent.name));
        return { ...held, fate: taken ? "taken" : "gone" };
    }
    const shared = now.agents.some((other) => other.blockid !== agent.blockid && sameName(other.name, agent.name));
    return { mark: held.mark, agent, fate: shared ? "shared" : "here" };
}

// How a message calls an agent.
export function mentionWords(agent: MentionAgent): string {
    return `@${agent?.name ?? ""}`;
}

// The width of a letter when nothing can measure one.
const LetterPx = 8;

// The mark for an agent whose name is drawn labelWidth pixels wide (0 when nothing measured it): the one it has already at that
// width, else a free one, a little wider when every one of its width is another agent's. "" when none is left, and the name is
// then a plain word of the message.
export function markForAgent(held: HeldMention[], agent: MentionAgent, labelWidth: number): string {
    const label = labelWidth > 0 ? labelWidth : Array.from(mentionWords(agent)).length * LetterPx;
    const holder = new Map(held.map((mention) => [mention.mark, mention.agent]));
    for (let wider = 0; wider < AgentMarkWidths; wider++) {
        const marks = Array.from({ length: AgentMarkSlots }, (_, slot) =>
            agentMarkOf(label + wider * AgentMarkStep, slot)
        );
        const own = marks.find((mark) => holder.has(mark) && isStill(holder.get(mark), agent));
        const free = own ?? marks.find((mark) => !holder.has(mark));
        if (free != null) {
            return free;
        }
    }
    return "";
}
