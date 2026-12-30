// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The share menu with "Reconnect and share" and "Restart and share" (#2724, FR-BRW-011): one row per agent in each link
// state, the action it offers, what stays as it was (the hookup settings, a connected agent's Share and Share and tell),
// and what the menu says while a request runs, which the rows read from atoms.

import { atom, createStore, type PrimitiveAtom } from "jotai";
import { describe, expect, it } from "vitest";
import type { AgentIntegrationRun } from "../agent-integration-runs";
import type { BlockLinks, LinkState } from "../agent-links/agent-links-model";
import type { AgentStateInfo } from "../agent-state-model";
import { resolveLiveItems } from "../menu/menu-live";
import type { AgentTab } from "./browser-agent";
import type { ReconnectRequestView } from "./browser-reconnect";
import {
    browserLinkInfos,
    shareAgents,
    shareMenuItems,
    type ReconnectLive,
    type ShareActions,
    type ShareAgent,
    type ShareIntegration,
} from "./browser-share";

const titles: Record<string, string> = { "term-a": "Atelier", "term-b": "API", "term-c": "Tests", "term-d": "Docs" };
const paneTitle = (id: string) => titles[id] ?? "";
const tab = { id: "t1", url: "https://docs.example.dev/guide", title: "Guide" };

function agentState(blockid: string, agent: string, firstname: string, state = "idle"): AgentStateInfo {
    return {
        blockid,
        agent,
        agentname: agent === "claude" ? "Claude Code" : agent === "codex" ? "Codex" : "Kimi Code",
        firstname,
        state: state as AgentStateInfo["state"],
        version: 1,
        workspaceid: "ws1",
    };
}

const run = (
    blockid: string,
    agent: string,
    browser: AgentIntegrationRun["browser"],
    code?: string
): AgentIntegrationRun => ({
    blockid,
    agent,
    integration: "on",
    browser,
    browserreason: code ? "your own launch argument" : undefined,
    browserreasontext: code ? { code } : undefined,
});

function harness(integration: ShareIntegration, states: AgentStateInfo[], sessions = []) {
    const store = createStore();
    const calls: string[] = [];
    const lives = new Map<string, PrimitiveAtom<ReconnectLive>>();
    const holder = atom<AgentTab>(null) as PrimitiveAtom<AgentTab>;
    const live = (blockId: string) => {
        if (!lives.has(blockId)) {
            lives.set(blockId, atom<ReconnectLive>({}) as PrimitiveAtom<ReconnectLive>);
        }
        return lives.get(blockId);
    };
    const actions: ShareActions = {
        share: (agent, tell) => calls.push(`${tell ? "tell" : "share"} ${agent.blockId}`),
        stopSharing: () => calls.push("stop"),
        openAgentSettings: () => calls.push("settings"),
        holder,
        reconnect: {
            start: (agent, plan) => calls.push(`start ${agent.blockId} ${plan}`),
            cancel: (agent) => calls.push(`cancel ${agent.blockId}`),
            accept: (agent, losses) => calls.push(`accept ${agent.blockId} ${losses?.join(" ")}`),
            tell: (agent, sessionId) => calls.push(`reconnect-tell ${agent.blockId} ${sessionId}`),
            live,
        },
    };
    const agents = shareAgents(states, sessions, paneTitle, integration);
    const menu = shareMenuItems(tab, null, agents, "", actions);
    return {
        calls,
        agents,
        menu,
        actions,
        entries: menu.find((i) => i.type === "submenu").submenu,
        // The submenu as the surface draws it now: every live row as its atom says, a hidden one left out.
        drawn: () =>
            resolveLiveItems(menu.find((i) => i.type === "submenu").submenu, (source) => store.get(source)).filter(
                (i) => i.visible !== false
            ),
        root: () => resolveLiveItems(menu, (source) => store.get(source)).filter((i) => i.visible !== false),
        setRequest: (blockId: string, request: Partial<ReconnectRequestView>, agentState?: string) =>
            store.set(live(blockId), {
                request: { blockId, plan: "restart", state: "queued", targets: [], ...request },
                agentState,
            }),
        setHolder: (value: AgentTab) => store.set(holder, value),
        store,
    };
}

const labels = (items: ContextMenuItem[]) => items.map((i) => (i.type === "separator" ? "---" : i.label));

describe("a row per link state (#2724)", () => {
    const states = [agentState("term-a", "claude", "Albane"), agentState("term-b", "codex", "Gaspard")];

    it("offers Restart and share to an agent that started without the browser, Claude Code and Codex alike", () => {
        const h = harness({ runs: [run("term-a", "claude", "none"), run("term-b", "codex", "none")] }, states);
        expect(h.agents.map((a) => [a.agentName, a.link, a.reconnect])).toEqual([
            ["Albane", "without", "restart"],
            ["Gaspard", "without", "restart"],
        ]);
        expect(labels(h.entries)).toEqual([
            "Albane · Claude Code — Atelier",
            "Share and tell Albane",
            "---",
            "Gaspard · Codex — API",
            "Share and tell Gaspard",
        ]);
        const [albane] = h.drawn();
        expect(albane).toMatchObject({
            label: "Albane · Claude Code — Atelier",
            sublabel: "Started without MoltenTerm's browser",
            tone: "muted",
            stays: true,
            action: { label: "Restart and share", kind: "primary" },
        });
        expect(h.drawn().map((i) => i.label)).not.toContain("Share and tell Albane");
        albane.click();
        expect(h.calls).toEqual(["start term-a restart"]);
    });

    it("offers Reconnect and share to a Claude Code session that lost its server, and a restart to a Codex one", () => {
        const links: Record<string, BlockLinks> = {
            "term-a": {
                blockid: "term-a",
                version: "1",
                agents: [
                    {
                        links: [
                            {
                                key: "molten-browser:42",
                                server: "molten-browser",
                                state: "broken" as LinkState,
                                clientversion: "2.1.333",
                            },
                        ],
                    },
                ],
            },
        };
        const h = harness(
            {
                runs: [run("term-a", "claude", "added"), run("term-b", "codex", "added")],
                links: { "term-a": "broken" },
                linkInfos: browserLinkInfos(links),
            },
            states
        );
        expect(h.agents.map((a) => [a.agentName, a.link, a.reconnect])).toEqual([
            ["Albane", "lost", "mcpreconnect"],
            ["Gaspard", "lost", "restart"],
        ]);
        const [albane, , gaspard] = h.drawn();
        expect(albane).toMatchObject({
            sublabel: "Lost its connection to the browser",
            action: { label: "Reconnect and share", icon: "plug" },
        });
        expect(gaspard).toMatchObject({
            sublabel: "Lost its connection to the browser",
            action: { label: "Restart and share", icon: "rotate" },
        });
    });

    it("offers MoltenTerm's own reconnect for a link the developer stopped, with its key", () => {
        const links: Record<string, BlockLinks> = {
            "term-a": {
                blockid: "term-a",
                version: "1",
                agents: [
                    {
                        links: [
                            {
                                key: "molten-browser:42",
                                server: "molten-browser",
                                state: "stopped" as LinkState,
                                controllable: true,
                            },
                        ],
                    },
                ],
            },
        };
        const h = harness(
            {
                runs: [run("term-a", "claude", "added")],
                links: { "term-a": "stopped" },
                linkInfos: browserLinkInfos(links),
            },
            states.slice(0, 1)
        );
        expect(h.agents[0]).toMatchObject({ reconnect: "linkreconnect", linkKey: "molten-browser:42" });
        expect(h.drawn()[0].action.label).toBe("Reconnect and share");
    });

    it("offers a restart when the launch arguments left the browser out, and keeps today's row for the other reasons", () => {
        const curable = harness(
            { runs: [run("term-a", "claude", "skipped", "integration.reason.strictmcp")] },
            states.slice(0, 1)
        );
        expect(curable.agents[0].reconnect).toBe("restart");
        expect(curable.drawn()[0].action.label).toBe("Restart and share");

        const managed = harness(
            { runs: [run("term-a", "claude", "skipped", "integration.reason.managedmcp")] },
            states.slice(0, 1)
        );
        expect(managed.agents[0].reconnect).toBeUndefined();
        expect(managed.entries).toEqual([
            {
                label: "Albane · Claude Code — Atelier",
                enabled: false,
                sublabel:
                    "Albane started without MoltenTerm's browser: your organization's managed MCP configuration decides which servers run",
            },
        ]);
    });

    it("keeps the settings path when the hookup is off, and no action", () => {
        const runs = [run("term-a", "claude", "added"), run("term-b", "codex", "added")];
        const agentOff = harness({ runs, settings: { "agent:integrateoff": ["codex"] } }, states);
        expect(agentOff.agents.map((a) => [a.link, a.reconnect])).toEqual([
            ["lost", "restart"],
            ["offagent", undefined],
        ]);
        const entries = agentOff.entries;
        expect(entries[entries.length - 1].label).toBe("Agent hookup settings…");
        expect(entries.find((i) => i.label === "Gaspard · Codex — API")).toMatchObject({ enabled: false });
        entries[entries.length - 1].click();
        expect(agentOff.calls).toEqual(["settings"]);

        const allOff = harness({ runs, settings: { "agent:integrate": false } }, states);
        expect(allOff.agents.map((a) => [a.link, a.reconnect])).toEqual([
            ["offall", undefined],
            ["offall", undefined],
        ]);
        expect(allOff.entries.some((i) => i.action != null)).toBe(false);
    });

    it("keeps today's disabled row where a restart would not help", () => {
        const runs = [run("term-a", "claude", "added"), run("term-b", "codex", "added")];
        const reconnecting = harness({ runs, links: { "term-a": "reconnecting" } }, states.slice(0, 1));
        expect(reconnecting.agents[0]).toMatchObject({ link: "reconnecting" });
        expect(reconnecting.agents[0].reconnect).toBeUndefined();
        expect(reconnecting.entries[0]).toMatchObject({ enabled: false });
        const unanswered = harness({ runs, listFailure: "unanswered" }, states);
        expect(unanswered.agents.map((a) => a.reconnect)).toEqual([undefined, undefined]);
        const updated = harness({ runs, listFailure: "updated" }, states);
        expect(updated.agents.map((a) => a.reconnect)).toEqual([undefined, undefined]);
        const unknown = harness({ runs: [] }, states);
        expect(unknown.agents.map((a) => [a.link, a.reconnect])).toEqual([
            ["unknown", undefined],
            ["unknown", undefined],
        ]);
    });

    it("gives an agent MoltenTerm's browser is not built for no action", () => {
        const h = harness({ runs: [run("term-a", "kimi", "none")] }, [agentState("term-a", "kimi", "Hector")]);
        expect(h.agents[0].reconnect).toBeUndefined();
        expect(h.entries[0]).toMatchObject({ enabled: false });
    });

    it("keeps Share and Share and tell for a connected agent, next to the rows that reconnect", () => {
        const h = harness(
            { runs: [run("term-b", "codex", "none")] },
            [agentState("term-a", "claude", "Albane"), agentState("term-b", "codex", "Gaspard")],
            [{ sessionid: "s-a", blockid: "term-a", agentname: "Claude Code" }]
        );
        expect(h.agents.map((a) => [a.agentName, a.sessionId ?? "", a.reconnect ?? ""])).toEqual([
            ["Albane", "s-a", ""],
            ["Gaspard", "", "restart"],
        ]);
        expect(labels(h.entries)).toEqual([
            "Albane · Claude Code — Atelier",
            "Share and tell Albane",
            "---",
            "Gaspard · Codex — API",
            "Share and tell Gaspard",
        ]);
        expect(h.entries[0].action).toBeUndefined();
        h.entries[0].click();
        h.entries[1].click();
        expect(h.calls).toEqual(["share term-a", "tell term-a"]);
    });

    it("draws today's disabled row for an agent with an action when the menu has no reconnect to run it", () => {
        const agents = shareAgents(states.slice(0, 1), [], paneTitle, { runs: [run("term-a", "claude", "none")] });
        expect(agents[0].reconnect).toBe("restart");
        const items = shareMenuItems(tab, null, agents, "", {
            share: () => {},
            stopSharing: () => {},
            openAgentSettings: () => {},
        });
        expect(items[1].submenu).toEqual([
            {
                label: "Albane · Claude Code — Atelier",
                enabled: false,
                sublabel: "Albane started without MoltenTerm's browser: restart its session to give it the browser",
            },
        ]);
        expect(items.map((i) => i.label)).toEqual(["Not shared with an agent", "Share with…"]);
        expect(items[0].live).toBeUndefined();
    });
});

describe("the menu while a request runs (#2724)", () => {
    const states = [agentState("term-a", "claude", "Albane")];
    const make = () => harness({ runs: [run("term-a", "claude", "none")] }, states);

    it("follows the request on the agent's row", () => {
        const h = make();
        h.setRequest("term-a", { state: "queued", busy: "working" }, "working");
        expect(h.drawn()[0]).toMatchObject({
            dot: "running",
            sublabel: "Working: restarts at the end of its turn",
            action: { label: "Cancel", kind: "secondary" },
        });
        h.drawn()[0].click();
        expect(h.calls).toEqual(["cancel term-a"]);
        h.setRequest("term-a", { state: "restarting" });
        expect(h.drawn()[0]).toMatchObject({
            sublabel: "Restarting its session…",
            action: { kind: "busy" },
        });
        h.setRequest("term-a", { state: "waitingsession" });
        expect(h.drawn()[0].sublabel).toBe("Waiting for its browser…");
        h.setRequest("term-a", { state: "failed", failure: { kind: "timeout", seconds: 60 } });
        expect(h.drawn()[0]).toMatchObject({
            tone: "danger",
            sublabel: "Albane did not come back with the browser within 60 s",
            action: { label: "Try again" },
        });
    });

    it("brings Share and tell back under the row once the tab is shared, as Share and tell is today", () => {
        const h = make();
        expect(h.drawn()).toHaveLength(1);
        h.setRequest("term-a", { state: "shared", sessionId: "s-new" }, "idle");
        const [row, tell] = h.drawn();
        expect(row).toMatchObject({ sublabel: "Tab shared", action: { label: "Shared", kind: "done" } });
        expect(tell).toMatchObject({ label: "Share and tell Albane" });
        expect(tell.enabled).not.toBe(false);
        tell.click();
        expect(h.calls).toEqual(["reconnect-tell term-a s-new"]);
    });

    it("holds Share and tell back while the agent works or waits, with the reason it always gave", () => {
        const h = make();
        h.setRequest("term-a", { state: "shared", sessionId: "s-new" }, "working");
        expect(h.drawn()[1]).toMatchObject({ enabled: false, sublabel: "Albane is working" });
        h.setRequest("term-a", { state: "shared", sessionId: "s-new" }, "waiting");
        expect(h.drawn()[1]).toMatchObject({ enabled: false, sublabel: "Albane is waiting for your answer" });
    });

    it("shows the tab's holder in its first rows: Not shared turns to Shared with Albane, and Stop sharing appears", () => {
        const h = make();
        // The stop row is part of the menu from the start and hidden while the tab is not shared.
        expect(h.menu.map((i) => i.label.split(" ").slice(0, 2).join(" "))).toEqual([
            "Not shared",
            "Stop sharing",
            "Share with…",
        ]);
        expect(labels(h.root())).toEqual(["Not shared with an agent", "Share with…"]);
        h.setHolder({
            browsertabid: "t1",
            agentname: "Albane",
            origin: "shared",
            state: "active",
        });
        expect(labels(h.root())).toEqual(["Shared with Albane", "Stop sharing with Albane", "Share with…"]);
        expect(h.root()[0]).toMatchObject({ icon: "share-nodes", enabled: false });
        h.root()[1].click();
        expect(h.calls).toEqual(["stop"]);
    });

    it("leaves the first rows as they were for a menu with no row that reconnects", () => {
        const { menu } = harness(
            { runs: [] },
            [agentState("term-a", "claude", "Albane")],
            [{ sessionid: "s-a", blockid: "term-a", agentname: "Claude Code" }]
        );
        expect(labels(menu)).toEqual(["Not shared with an agent", "Share with…"]);
        expect(menu[0].live).toBeUndefined();
    });

    it("reads the agent's row for a native menu as it is when the menu opens", () => {
        const h = make();
        h.setRequest("term-a", { state: "waitingsession" });
        const native = resolveLiveItems(h.menu, (source) => h.store.get(source));
        const rows = native[native.length - 1].submenu.filter((i) => i.visible !== false);
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({ sublabel: "Waiting for its browser…", action: { kind: "busy" } });
    });

    it("tells apart a stale agent object: the row's click starts the plan it was built with", () => {
        const h = make();
        const agent: ShareAgent = h.agents[0];
        h.drawn()[0].click();
        expect(h.calls).toEqual([`start ${agent.blockId} ${agent.reconnect}`]);
    });
});

describe("the molten-browser link of each pane", () => {
    it("keeps the link's key, whether MoltenTerm can reconnect it and its client's version, a connected one first", () => {
        const link = (state: LinkState, more = {}) => ({
            key: `molten-browser:${state}`,
            server: "molten-browser",
            state,
            ...more,
        });
        expect(
            browserLinkInfos({
                "term-a": {
                    blockid: "term-a",
                    version: "1",
                    agents: [
                        {
                            links: [
                                link("stopped", { controllable: true }),
                                link("broken", { clientversion: "2.1.2" }),
                            ],
                        },
                    ],
                },
                "term-b": {
                    blockid: "term-b",
                    version: "1",
                    agents: [
                        {
                            links: [
                                { key: "k", server: "molten-review", state: "connected" as LinkState },
                                link("connected", { clientversion: "2.1.333" }),
                            ],
                        },
                    ],
                },
                "term-c": { blockid: "term-c", version: "1", agents: [{ links: [] }] },
            })
        ).toEqual({
            "term-a": {
                key: "molten-browser:stopped",
                state: "stopped",
                controllable: true,
                clientversion: undefined,
            },
            "term-b": {
                key: "molten-browser:connected",
                state: "connected",
                controllable: undefined,
                clientversion: "2.1.333",
            },
        });
        expect(browserLinkInfos(null)).toEqual({});
    });
});
