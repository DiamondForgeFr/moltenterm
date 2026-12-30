// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What the companion's Context block shows (FR-LRN-009, #3041): the answer of wavesrv (pkg/molten/companion/contextview.go)
// worked out as rows. A room the agent did not tell is said as such, never worked out from another figure. Pure, so it is
// tested without a window.

import type { ServerText } from "../i18n/server-text";

// must match pkg/molten/companion/contextview.go and pkg/molten/agentchoices/switches.go
export const CompanionContextCommand = "moltencompanioncontext";
export const CompanionContextSwitchCommand = "moltencompanioncontextswitch";
export const CompanionContextUndoCommand = "moltencompanioncontextundo";

export type ContextTells = {
    total?: boolean;
    detail?: boolean;
    files?: boolean;
    skillsused?: "all" | "named";
};

export type ContextRow = { name: string; source?: string; tokens: number };

export type ContextRoom = {
    at?: number;
    used: number;
    window: number;
    conversation: number;
    instructions: number;
    skills: number;
    servers: number;
    own: number;
    files?: ContextRow[];
};

export type ContextTool = { name: string; used?: boolean };

export type ContextPartKind = "skill" | "server";

export type ContextPart = {
    kind: ContextPartKind;
    name: string;
    plugin?: string;
    scope?: string;
    transport?: string;
    description?: string;
    path?: string;
    // off: the running agent was started without it. wantoff: the developer turned it off for this agent. waiting: the two
    // differ until the next start.
    off?: boolean;
    wantoff?: boolean;
    waiting?: boolean;
    noswitch?: "agent" | "plugin" | "config" | "approval" | "unknown" | "alias" | "name" | "unlisted";
    kepton?: string;
    keptontext?: ServerText;
    used?: boolean;
    tools?: ContextTool[];
    tokens?: number;
};

export type ContextView = {
    blockid: string;
    rev: string;
    agent?: string;
    agentname?: string;
    // Which start of the agent the lists are of: a change says it, and is refused once another one runs.
    run?: number;
    running?: boolean;
    tells: ContextTells;
    percent?: number;
    room?: ContextRoom;
    reads?: string[];
    readsbefore?: number;
    compactions?: number;
    listed?: boolean;
    online?: boolean;
    skills?: ContextPart[];
    servers?: ContextPart[];
    noswitch?: "agent" | "launcher" | "stepaside";
    noswitchby?: string;
    noswitchtext?: ServerText;
    waiting?: number;
};

export type ContextRowKey = "conversation" | "files" | "instructions" | "skills" | "servers" | "own";

// How a row's room is said: a share, what the agent did not tell, what it tells once it is asked, or that it is part of the
// conversation's.
export type ContextValue =
    | { kind: "share"; tokens: number; share: number; bar: number }
    | { kind: "untold" }
    | { kind: "unmeasured" }
    | { kind: "inconversation" };

export type ContextRowView = { key: ContextRowKey; value: ContextValue };

const RowRoom: Record<Exclude<ContextRowKey, "files">, keyof ContextRoom> = {
    conversation: "conversation",
    instructions: "instructions",
    skills: "skills",
    servers: "servers",
    own: "own",
};

export const ContextRowKeys: ContextRowKey[] = ["conversation", "files", "instructions", "skills", "servers", "own"];

export function shareOf(tokens: number, room: ContextRoom): number {
    return room?.window > 0 ? (100 * tokens) / room.window : 0;
}

export function contextRows(view: ContextView): ContextRowView[] {
    const { room, tells } = view;
    const largest = room == null ? 0 : Math.max(...Object.values(RowRoom).map((key) => room[key] as number));
    return ContextRowKeys.map((key) => {
        if (key === "files") {
            return { key, value: { kind: tells.files ? "inconversation" : "untold" } };
        }
        if (room == null) {
            return { key, value: { kind: tells.detail ? "unmeasured" : "untold" } };
        }
        const tokens = room[RowRoom[key]] as number;
        return {
            key,
            value: {
                kind: "share",
                tokens,
                share: shareOf(tokens, room),
                bar: largest > 0 ? (100 * tokens) / largest : 0,
            },
        };
    });
}

// What the agent does not tell, in one sentence: a key of companion.context.untold, "" when it tells everything.
export function untoldKey(tells: ContextTells): "" | "all" | "files" | "total" {
    if (tells.total && tells.detail) {
        return "";
    }
    if (tells.total) {
        return "files";
    }
    return tells.files ? "total" : "all";
}

export function partKey(part: Pick<ContextPart, "kind" | "name" | "plugin">): string {
    return [part.kind, part.plugin ?? "", part.name].join("\u0000");
}

// Only the parts known to run count as on.
export function onCount(parts: ContextPart[]): number {
    return (parts ?? []).filter((p) => !p.off && p.noswitch !== "unknown").length;
}

// The parts in the order the block lists them: the ones used in this conversation, then the others, each in the order
// wavesrv gave. Turning one off never moves it under the pointer.
export function orderedParts(parts: ContextPart[]): ContextPart[] {
    const list = parts ?? [];
    return [...list.filter((p) => p.used), ...list.filter((p) => !p.used)];
}

// How many rows of a list show before "Show all".
export const ContextListLimit = 8;

// The rows a folded list shows. One row more than the limit is shown whole: a "Show all · 1 more" line would take its place.
export function shownCount(total: number, open: boolean): number {
    return open || total <= ContextListLimit + 1 ? total : ContextListLimit;
}

// The line under a part's name, by what matters most: the change that waits, why it is still on, why it has no switch, that
// it is off; else what it is.
export type PartLine =
    | { kind: "goesoff" | "comeson" | "off" }
    | { kind: "kept"; text: ServerText; fallback: string }
    | { kind: "noswitch"; reason: string }
    | { kind: "description"; text: string }
    | { kind: "tools"; used: number; listed: number };

export function partLine(view: ContextView, part: ContextPart): PartLine {
    if (part.waiting) {
        return { kind: part.wantoff ? "goesoff" : "comeson" };
    }
    if (part.kepton) {
        return { kind: "kept", text: part.keptontext, fallback: part.kepton };
    }
    if (part.noswitch && part.noswitch !== "agent") {
        return { kind: "noswitch", reason: part.noswitch };
    }
    if (part.off) {
        return { kind: "off" };
    }
    if (part.kind === "server") {
        const tools = part.tools ?? [];
        return { kind: "tools", used: tools.filter((tool) => tool.used).length, listed: tools.length };
    }
    return { kind: "description", text: part.description ?? "" };
}

// The part can be turned off or on again for this agent, here.
export function hasSwitch(view: ContextView, part: ContextPart): boolean {
    return !view.noswitch && !part.noswitch;
}

// The position of its switch: what the developer chose, which the next start applies.
export function switchedOn(part: ContextPart): boolean {
    return !part.wantoff;
}
