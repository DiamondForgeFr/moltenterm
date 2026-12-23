// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Agent states (FR-SHELL-011, DS-SHELL-011): wavesrv keeps the coding agent of each terminal and its state
// (pkg/molten/attention/agentstate.go); the windows show them in the pane header, on the tab and on the workspace
// icon of the rail. Kept apart from the components so the rules can be tested without the app.

import { t } from "./i18n/i18n";
import { serverText, ServerText } from "./i18n/server-text";
import type { StateMarkKind } from "./state-mark";

// must match pkg/molten/agentstate.go
export const AgentStateEvent = "molten:agentstate";
export const AgentStatesRoute = "molten:agents";
export const AgentStatesCommand = "moltenagentstates";
export const AgentStateSeenCommand = "moltenagentstateseen";
export const AgentStopSettleCommand = "moltenagentstopsettle";
export const AgentUseCommand = "moltenagentuse";
// How loaded this computer is, read while the activity popover is open (#2502).
export const MachineLoadCommand = "moltenmachineload";
// Whether one more agent may start without going past what this computer takes (#2770), read before MoltenTerm starts one.
export const AgentStartAdviceCommand = "moltenagentstartadvice";

// must match BackgroundJob in pkg/molten/agentwork.go: a command a sub-agent left running in the background (#2502),
// named by its kind in plain words (activity/job-words.ts); arg is the one word a kind may carry; since is when it
// started, in Unix milliseconds.
export type BackgroundJob = { kind: string; arg?: string; since?: number };

// must match SubagentWork in pkg/molten/agentwork.go: a sub-agent of the agent's session that works now, with the jobs
// it waits for (#2502).
export type SubagentWork = {
    id: string;
    description?: string;
    kind?: string;
    started?: number;
    waiting?: boolean;
    jobs?: BackgroundJob[];
};

// must match Reading in pkg/molten/machineload/machineload.go
export type MachineLoad = { known: boolean; load1?: number; cores?: number; percore?: number; loaded?: boolean };

// What this computer takes (#2766, #2767, FR-SHELL-161): the companion's Resources block and the activity popover's strip
// read it, only while they show.
export const ResourcesCommand = "moltenresources";

// The developer gives back the heavy-work slot of a command that did nothing for long (#3063, FR-MC-058). Answered to a window
// only: an agent or a terminal that asks is refused.
export const SlotFreeCommand = "moltenslotfree";

// must match FreeResult in pkg/molten/resources/idle.go: what freeing a slot did. reason says why not: "gone" (no such slot
// any more: its command ended or it was freed) or "active" (its command works again). run is the command whose slot was
// given back, next the run that got it, when one did.
export type SlotFreeResult = {
    freed: boolean;
    reason?: "gone" | "active";
    run?: ResourcesHeavyRun;
    next?: ResourcesHeavyRun;
};

// must match HeavyRun in pkg/molten/resources/view.go: a heavy command that holds a place, waits for one or runs outside
// the queue. Only the fields that mean something for its list are set; since is when it started or began to waiting
// (Unix ms), cores and mem what its process tree takes now (cores busy, bytes resident).
export type ResourcesHeavyRun = {
    id?: string;
    agent?: string;
    ticket?: number;
    kind?: string;
    branch?: string;
    // The workspace of the terminal the command runs in, read from the caller's own token: absent when wavesrv does not
    // know that terminal.
    workspaceid?: string;
    // The developer chose to run it anyway (#2768), so it holds a place over the ceiling (holders only).
    over?: boolean;
    since?: number;
    position?: number;
    cores?: number;
    mem?: number;
    // Since when the process tree of a held place did almost nothing (Unix ms, #3063): absent while it works, and when it
    // could not be read over the whole period (holders only).
    idlesince?: number;
    // The place of this command was given back while it runs, so it runs with none (outside only, #3063).
    freed?: boolean;
};

// must match Machine in pkg/molten/resources/view.go: a number the system did not give is absent, never guessed.
export type ResourcesMachine = {
    known: boolean;
    cores: number;
    perfcores?: number;
    load1?: number;
    load5?: number;
    percore?: number;
    cpubusy?: number;
    cpupressure?: number;
    memtotal?: number;
    memavailable?: number;
    swapused?: number;
    pressure: "normal" | "warn" | "critical" | "unknown";
    loaded: boolean;
};

// must match Slots in pkg/molten/resources/view.go
export type ResourcesSlots = {
    max: number;
    ceiling: number;
    inuse: number;
    threads: number;
    open: boolean;
    reason?: string;
    holders: ResourcesHeavyRun[];
    queued: ResourcesHeavyRun[];
    outside: ResourcesHeavyRun[];
    // What the run times say of a wider slot, by kind of heavy command (#2773): advice only.
    width?: ResourcesWidthNote[];
};

// must match WidthNote in pkg/molten/resources/learn.go: the narrowest and the widest width a kind of heavy command ran at,
// their median run times in ms, and whether the wider one was clearly faster.
export type ResourcesWidthNote = {
    kind: string;
    narrow: number;
    wide: number;
    narrowms: number;
    widems: number;
    helps: boolean;
};

// Where a share of the budget comes from (pkg/molten/resources FromDefault, FromMeasured, FromLearned): the formula's own
// default, the agents at work now, or what this computer learned of its own agents.
export type ResourcesShareFrom = "default" | "measured" | "learned";

// must match Agents in pkg/molten/resources/view.go
export type ResourcesAgents = {
    working: number;
    max: number;
    available: number;
    reason?: string;
    // The limit that refuses an agent, with reason "machinebusy": "memory" (a critical pressure, or the memory available under
    // its floor) or "load" (the 5-minute load at 10 per core or more) (#3066). A warning pressure or a loaded computer alone
    // refuse nothing.
    cause?: "memory" | "load";
    perslot: number;
    permem: number;
    // Where those two come from, and since when what was learned was taken (Unix ms, absent unless learned) (#2773).
    permemfrom?: ResourcesShareFrom;
    permemsince?: number;
    perslotfrom?: ResourcesShareFrom;
    perslotsince?: number;
    measured: number;
    mem?: number;
};

// must match Setting in pkg/molten/resources/settings.go: whether the developer's number is in force, what is in use and what
// automatic gives with the other settings as they are. The memory is in bytes.
export type ResourcesSetting = { set: boolean; value: number; auto: number };

// must match Switch in pkg/molten/resources/settings.go: a setting that is on or off (#3063).
export type ResourcesSwitch = { set: boolean; value: boolean; auto: boolean };

// must match SettingsView in pkg/molten/resources/settings.go (#2773)
export type ResourcesSettings = {
    reservecores: ResourcesSetting;
    reservemem: ResourcesSetting;
    slots: ResourcesSetting;
    agents: ResourcesSetting;
    // An idle slot is freed by itself when another run waits: on unless the developer turned it off (#3063).
    freeidle?: ResourcesSwitch;
};

// must match Disk in pkg/molten/resources/disk.go: the volume the data lives on, absent when it could not be read.
export type ResourcesDisk = { data?: { free: number; total: number }; low: boolean };

// must match View in pkg/molten/resources/view.go
export type ResourcesView = {
    at: number;
    machine: ResourcesMachine;
    reserve: { cores: number; mem: number };
    slots: ResourcesSlots;
    agents: ResourcesAgents;
    settings?: ResourcesSettings;
    disk?: ResourcesDisk;
    advice?: string;
};

// How long a done agent's pane must stay in view, unfocused, before it counts as seen (#784).
export const AgentSeenDwellMs = 1500;

export type AgentStateName = "working" | "waiting" | "done" | "error" | "idle";

// must match AgentStateInfo in pkg/molten/agentstate.go
export type AgentStateInfo = {
    blockid: string;
    tabid?: string;
    workspaceid?: string;
    agent?: string;
    agentname?: string;
    // The session's first name, unique among the app's active agents (FR-CONT-014).
    firstname?: string;
    // The project folder the agent's terminal belongs to, absent for a terminal in none or a remote one; and the
    // project folder its first name is locked for (#2324), absent when it is not locked.
    project?: string;
    namelockedfor?: string;
    state?: AgentStateName;
    message?: string;
    // message's code when MoltenTerm holds the state (#896): "fixing the CI of #12", "waiting for the CI of #12".
    messagetext?: ServerText;
    since?: number;
    // When the agent's run started (Unix ms): the tab names its longest-running agent (#1033).
    started?: number;
    version: number;
    hooked?: boolean;
    // The run's model and effort level as the agent last reported them (#549), absent when unknown.
    model?: string;
    modelname?: string;
    effort?: string;
    // #2076: the agent refused its latest turn because the signed-in account cannot use model.
    modelunavailable?: boolean;
    // FR-AGC-008: the host the run talks to when it is not its agent's own provider, its name ("GLM", else the host)
    // and the agent's own provider ("Anthropic"), whose plan gauges, models and effort levels do not apply then.
    provider?: string;
    providername?: string;
    nativeprovider?: string;
    // How many sub-agents of the session run (#1092). background: state is working only because of them; the main
    // session's prompt is idle and takes a message.
    subagents?: number;
    background?: boolean;
    // The sub-agents at work as their own files say (#2502), with the background jobs they wait for: those that wait
    // on their own tests or build after the lead's turn ended are in it, and counted by subagents.
    work?: SubagentWork[];
    // The services the session left running in the background (#2583): a dev server, a daemon. One entry each, in the
    // order they started: the words the agent gave it, "" when it gave none. A service is not work: state is never
    // working because of one.
    services?: string[];
    cleared?: boolean;
    // The block is Brokk's own session (FR-BOSS-009, AC26): no list of agents shows it, his face alone shows it works.
    own?: boolean;
    // #1876: the agent stopped for a decision and someone settled it; state is idle then.
    settled?: AgentSettled;
};

// must match AgentSettled in pkg/molten/agentstate.go: by is the settler's first name, "" for the developer.
export type AgentSettled = { by?: string; note?: string; at: number };

// must match AgentStopSettleResult in pkg/molten/agentstate.go
export type AgentStopSettleStatus = "settled" | "none" | "ownprompt";

// The main session's prompt (#1092): what typing into it depends on. A pane working only through its sub-agents
// shows working, but its prompt is idle.
export function agentPromptState(info: AgentStateInfo): string {
    if (info?.background) {
        return "idle";
    }
    return info?.state;
}

// A session idle or done while sub-agents of it work is working in the background (#2294): wavesrv's state says so
// itself when the session's hooks reported its sub-agents (#1092), and a list that read them from the session's files
// must say the same, so that one screen never says "finished" over sub-agents at work. running: how many the list found.
export function stateWithSubagents(info: AgentStateInfo, running: number): AgentStateInfo {
    if (info == null || !(running > 0) || (info.state !== "idle" && info.state !== "done")) {
        return info;
    }
    return { ...info, state: "working", background: true, subagents: Math.max(info.subagents ?? 0, running) };
}

export type AgentStatesData = {
    states: Record<string, AgentStateInfo>;
    // The last version seen per block, cleared ones included: an older event must not bring a closed agent back.
    versions: Record<string, number>;
};

export const EmptyAgentStates: AgentStatesData = { states: {}, versions: {} };

const Urgency: Record<string, number> = { waiting: 4, error: 3, working: 2, done: 1, idle: 0 };

export function agentStateUrgency(state: string): number {
    return Urgency[state] ?? 0;
}

// Applies events or a snapshot; returns the same object when nothing changes, so atoms do not re-render.
export function applyAgentStates(data: AgentStatesData, infos: AgentStateInfo[]): AgentStatesData {
    let next: AgentStatesData = null;
    for (const info of infos ?? []) {
        if (!info?.blockid) {
            continue;
        }
        const current = (next ?? data).versions[info.blockid] ?? 0;
        if (info.version <= current) {
            continue;
        }
        if (next == null) {
            next = { states: { ...data.states }, versions: { ...data.versions } };
        }
        next.versions[info.blockid] = info.version;
        if (info.cleared) {
            delete next.states[info.blockid];
        } else {
            next.states[info.blockid] = info;
        }
    }
    return next ?? data;
}

// Brokk's own session is kept apart (FR-BOSS-009, AC26, #2033): every list of agents reads `data`, which never holds it,
// and his ring reads `own`. A state that says it is his goes to `own`, and takes the block out of `data` when an event
// that came before its location put it there; the end of his session, which does not say it, goes to both.
export function splitOwnStates(
    infos: AgentStateInfo[],
    data: AgentStatesData,
    own: AgentStatesData
): { shared: AgentStateInfo[]; own: AgentStateInfo[] } {
    const rtn = { shared: [] as AgentStateInfo[], own: [] as AgentStateInfo[] };
    for (const info of infos ?? []) {
        if (info?.own) {
            rtn.own.push(info);
            if (data.states[info.blockid] != null) {
                rtn.shared.push({ blockid: info.blockid, version: info.version, cleared: true });
            }
        } else if (info?.cleared && own.versions[info.blockid] != null) {
            rtn.own.push(info);
            rtn.shared.push(info);
        } else {
            rtn.shared.push(info);
        }
    }
    return rtn;
}

// Applies a snapshot read again after a reconnect (#1949): it also drops the agents it no longer lists, whose end was
// published while the window followed no event. Only those the window held when it asked (before: their versions then)
// and that no event changed since: an agent that started while the snapshot travelled is not in it, yet is live.
export function reconcileAgentStates(
    data: AgentStatesData,
    before: Record<string, number>,
    snapshot: AgentStateInfo[]
): AgentStatesData {
    let next = applyAgentStates(data, snapshot);
    const listed = new Set((snapshot ?? []).map((info) => info?.blockid));
    for (const [blockId, version] of Object.entries(before ?? {})) {
        if (listed.has(blockId) || next.states[blockId] == null || next.versions[blockId] !== version) {
            continue;
        }
        if (next === data) {
            next = { states: { ...data.states }, versions: { ...data.versions } };
        }
        delete next.states[blockId];
    }
    return next;
}

// The versions of the agents a window holds, for reconcileAgentStates.
export function heldAgentVersions(data: AgentStatesData): Record<string, number> {
    const rtn: Record<string, number> = {};
    for (const blockId of Object.keys(data?.states ?? {})) {
        rtn[blockId] = data.versions[blockId] ?? 0;
    }
    return rtn;
}

// The state a tab or a workspace shows: the most urgent of its panes' (waiting, error, working, done); idle shows
// nothing.
export function mostUrgentAgentState(infos: AgentStateInfo[]): AgentStateInfo {
    let best: AgentStateInfo = null;
    for (const info of infos) {
        if (info == null || agentStateUrgency(info.state) === 0) {
            continue;
        }
        if (best == null || agentStateUrgency(info.state) > agentStateUrgency(best.state)) {
            best = info;
        }
    }
    return best;
}

// How many agents of the workspace work (#1943). A pane held up only by its sub-agents already reads working (#1092),
// so the main session and the background sub-agents are counted by the one state; waiting, error and done are not work.
export function workingAgentCount(infos: AgentStateInfo[]): number {
    return (infos ?? []).filter((info) => info?.state === "working").length;
}

export function agentStatesOfBlocks(data: AgentStatesData, blockIds: string[]): AgentStateInfo[] {
    return (blockIds ?? []).map((id) => data.states[id]).filter((s) => s != null);
}

export function agentStatesOfWorkspace(data: AgentStatesData, workspaceId: string): AgentStateInfo[] {
    return Object.values(data.states).filter((s) => s.workspaceid === workspaceId);
}

// What a tab view shows the user (#784): active when it is the tab on screen in the focused window.
export type AgentSeenView = {
    active: boolean;
    blockIds: string[];
    focusedBlockId: string;
    // The project folders whose pull requests an Integration panel of the view lists (#2166).
    prDirs?: string[];
};

// Done means finished and not seen yet (#784). In an active view, a done agent in the focused pane is seen at once,
// one in another pane of the tab once it stayed in view for AgentSeenDwellMs. Waiting and error are never seen away:
// only the agent moving on ends them.
export function doneAgentsInView(
    data: AgentStatesData,
    view: AgentSeenView
): { focused: AgentStateInfo[]; shown: AgentStateInfo[] } {
    const rtn = { focused: [] as AgentStateInfo[], shown: [] as AgentStateInfo[] };
    if (!view?.active) {
        return rtn;
    }
    for (const info of agentStatesOfBlocks(data, view.blockIds)) {
        if (info.state !== "done") {
            continue;
        }
        if (info.blockid === view.focusedBlockId) {
            rtn.focused.push(info);
        } else {
            rtn.shown.push(info);
        }
    }
    return rtn;
}

const StateNames = ["working", "waiting", "done", "error", "idle"];

export function agentStateLabel(state: string): string {
    if (StateNames.includes(state)) return t(`agent.state.${state}`);
    return state ?? "";
}

// The agent's state on the heat scale (FR-SHELL-116), drawn by StateMark: working is an incandescent 270° arc, like the
// tab's mark, which turns on the working beat and stays apart from waiting's haloed violet dot when it stands still
// (#473); an idle agent is a hollow dot.
export const AgentStateMarks: Record<string, StateMarkKind> = {
    waiting: "waiting",
    error: "blocked",
    working: "running",
    done: "ready",
    idle: "draft",
};

export function agentStateMark(state: string): StateMarkKind {
    return AgentStateMarks[state] ?? AgentStateMarks.idle;
}

// How a list or a title names a session's agent (FR-CONT-014): "Jérôme · Claude Code", the agent's name alone without
// a first name. Must match AgentLabel in pkg/molten/agentstate.go.
export function agentLabel(info: AgentStateInfo, fallback = "Agent"): string {
    const kind = info?.agentname || info?.agent || fallback;
    const first = (info?.firstname ?? "").trim();
    return first ? `${first} · ${kind}` : kind;
}

// The provider a run talks to when it is not its agent's own (FR-AGC-008), "" otherwise.
export function agentProviderName(info: AgentStateInfo): string {
    if (!info?.provider) {
        return "";
    }
    return (info.providername || info.provider).trim();
}

// The agent's tool with the provider behind it: "Claude Code via GLM", the tool alone without one.
export function agentToolName(info: AgentStateInfo, fallback = ""): string {
    const tool = (info?.agentname || info?.agent || fallback).trim();
    const provider = agentProviderName(info);
    if (!tool || !provider) {
        return tool;
    }
    return t("agent.viaProvider", { agent: tool, provider });
}

// What the tool's name shows on hover behind another provider: where the requests go.
export function agentProviderTitle(info: AgentStateInfo): string {
    if (!agentProviderName(info)) {
        return "";
    }
    const agent = (info.agentname || info.agent || "").trim();
    if (!info.nativeprovider) {
        return t("agent.providerHostTitle", { agent, host: info.provider });
    }
    return t("agent.providerTitle", { agent, host: info.provider, native: info.nativeprovider });
}

// agentLabel with the provider behind the run (FR-AGC-008): "Jérôme · Claude Code via GLM".
export function agentProviderLabel(info: AgentStateInfo, fallback = "Agent"): string {
    const kind = agentToolName(info, fallback) || fallback;
    const first = (info?.firstname ?? "").trim();
    return first ? `${first} · ${kind}` : kind;
}

// What names an agent in a sentence: a session's state, or a page an agent holds (which has no first name).
export type AgentCallNameSource = { firstname?: string; agentname?: string; agent?: string };

// How a sentence names a session's agent: its first name, else the agent's name ("Shared with Jérôme").
export function agentCallName(info: AgentCallNameSource, fallback = "Agent"): string {
    return (info?.firstname ?? "").trim() || (info?.agentname ?? "").trim() || (info?.agent ?? "").trim() || fallback;
}

export function agentStateTitle(info: AgentStateInfo): string {
    if (info == null) {
        return "";
    }
    const name = agentLabel(info);
    const line = t("agent.stateLine", { name, state: agentStateLabel(info.state) });
    const message = agentStateMessage(info);
    return message ? `${line}\n${message}` : line;
}

// What the state says beside its name: MoltenTerm's words in the interface language when it holds the state (#896),
// else the agent's own message.
export function agentStateMessage(info: AgentStateInfo): string {
    // A refused model stops every turn until another one is chosen (#2076): it outranks the agent's own message.
    const unavailable = agentModelUnavailableLine(info);
    if (unavailable) {
        return unavailable;
    }
    if (info?.messagetext != null) {
        return serverText(info.messagetext, info.message);
    }
    return info?.message ?? "";
}

// The model and effort the header and the companion show beside the agent ("Opus · high", #549): only what the agent
// reported, so an unknown effort shows the model alone and an unknown model nothing.
export function agentModelEffortLabel(info: AgentStateInfo): string {
    const model = (info?.modelname || info?.model || "").trim();
    if (!model) {
        return "";
    }
    const effort = (info?.effort ?? "").trim();
    return effort ? `${model} · ${effort}` : model;
}

// The header's two click targets (#573): the model, which opens the Model choice, and the effort, which opens Effort;
// "" for a part the agent did not report.
export function agentModelPart(info: AgentStateInfo): string {
    return (info?.modelname || info?.model || "").trim();
}

export function agentEffortPart(info: AgentStateInfo): string {
    if (!agentModelPart(info)) {
        return "";
    }
    return (info?.effort ?? "").trim();
}

// The one calm line of a model the signed-in account cannot use (#2076), "" otherwise.
export function agentModelUnavailableLine(info: AgentStateInfo): string {
    const model = agentModelPart(info);
    if (!info?.modelunavailable || !model) {
        return "";
    }
    return t("agent.modelUnavailable", { model });
}

export function agentModelTitle(info: AgentStateInfo): string {
    const label = agentModelPart(info);
    if (!label) {
        return "";
    }
    if (info.modelunavailable) {
        return [agentModelUnavailableLine(info), t("agent.modelUnavailableClick")].join("\n");
    }
    const model =
        info.model && info.modelname && info.model !== info.modelname ? `${info.modelname} (${info.model})` : label;
    return [t("agent.modelTitle", { model }), t("agent.modelClick")].join("\n");
}

export function agentEffortTitle(info: AgentStateInfo): string {
    const effort = agentEffortPart(info);
    if (!effort) {
        return "";
    }
    return [t("agent.effortTitle", { effort }), t("agent.effortClick")].join("\n");
}

// What the header says next to the agent: project and branch, when the pane's folder is known.
export function agentHeaderParts(info: AgentStateInfo, projectName: string, branch: string): string[] {
    if (info == null) {
        return [];
    }
    return [agentLabel(info), projectName, branch].filter((s) => !!s);
}
