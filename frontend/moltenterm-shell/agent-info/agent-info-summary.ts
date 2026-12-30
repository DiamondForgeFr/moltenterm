// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The summary line of the blocks of an agent's "Everything about" window (#2641): what a block holds in a few words, from
// data the window already has (summary-line.ts holds the rule: a part with nothing to say is left out, a block with
// nothing to say has none). The words are keys (agentInfo.summary.*).

import { summaryLine, type SummaryWords } from "../summary-line";
import type { ServerRow } from "./agent-toolkit-model";

// Linked agents: how many the agent asked for work, how many handed it work.
export function linkedSummary(w: SummaryWords, name: string, rows: { dir: "in" | "out" }[]): string | undefined {
    const asked = rows.filter((r) => r.dir === "out").length;
    const handed = rows.filter((r) => r.dir === "in").length;
    return summaryLine([
        asked > 0 && w.tc("agentInfo.summary.out", asked, { name }),
        handed > 0 && w.tc("agentInfo.summary.in", handed, { name }),
    ]);
}

// Pages shared: how many the developer shared with the agent, how many it opened on its own.
export function pagesSummary(w: SummaryWords, name: string, pages: { shared: boolean }[]): string | undefined {
    const shared = pages.filter((p) => p.shared).length;
    const opened = pages.length - shared;
    return summaryLine([
        shared > 0 && w.tc("agentInfo.summary.shared", shared),
        opened > 0
            ? w.tc("agentInfo.summary.opened", opened, { name })
            : shared > 0 && w.t("agentInfo.summary.openedNone", { name }),
    ]);
}

const NotConnected = new Set(["reconnecting", "broken", "stopped", "needsapproval", "off", "unknown"]);

// What the agent can use: its MCP servers and whether MoltenTerm's own are all connected, its skills and plugins, and that
// the window only reads them. A server only configured has no live state to vouch for, so it says nothing of connection.
export function toolkitSummary(
    w: SummaryWords,
    servers: Pick<ServerRow, "origin" | "state">[],
    skills: number,
    plugins: number,
    supported: boolean
): string | undefined {
    const down = servers.filter((s) => NotConnected.has(s.state)).length;
    const live = servers.every((s) => s.origin === "molten");
    const connection =
        down > 0 ? w.tc("agentInfo.summary.notConnected", down) : live && w.t("agentInfo.summary.allConnected");
    return summaryLine([
        servers.length > 0 &&
            [w.tc("agentInfo.summary.servers", servers.length), connection].filter(Boolean).join(", "),
        skills > 0 && w.tc("agentInfo.summary.skills", skills),
        plugins > 0 && w.tc("agentInfo.summary.plugins", plugins),
        supported && w.t("agentInfo.summary.readOnly"),
    ]);
}

// Sub-agents: how many are at work, how many are done.
export function subagentsSummary(w: SummaryWords, working: number, done: number): string | undefined {
    return summaryLine([
        working > 0 && w.tc("agentInfo.summary.subWorking", working),
        done > 0 && w.tc("agentInfo.summary.subDone", done),
    ]);
}
