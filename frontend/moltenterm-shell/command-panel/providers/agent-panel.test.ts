// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What left the bar of an agent's panel for its Commands and options (FR-CONV-001, #3159): every action is still there,
// under the agent or under "This panel".

import { atom } from "jotai";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
    links: null as unknown,
    entries: [] as unknown[],
    accounts: null as unknown,
    view360: null as unknown,
    openConnection: vi.fn(),
    openLinks: vi.fn(),
    openCarpet: vi.fn(),
    accountMenu: vi.fn(),
    split: vi.fn(async () => {}),
    button: {} as Element,
}));

vi.mock("@/util/fetchutil", () => ({ fetch: () => new Promise(() => {}) }));
vi.mock("@/app/store/global", async (original) => ({
    ...(await original<typeof import("@/app/store/global")>()),
    getBlockComponentModel: () => ({ openSwitchConnection: h.openConnection }),
}));
vi.mock("@/layout/index", async (original) => ({
    ...(await original<typeof import("@/layout/index")>()),
    getLayoutModelForStaticTab: () => ({ moltenView360: h.view360 }),
}));
vi.mock("../../agent-links/agent-links-store", async () => {
    const { atom: make } = await import("jotai");
    return { AgentLinks: { getInstance: () => ({ blockAtom: () => make(() => h.links) }) } };
});
vi.mock("../../agent-links/agent-links-button", () => ({ openAgentConnections: h.openLinks }));
vi.mock("../../notifications-store", async () => {
    const { atom: make } = await import("jotai");
    return { MoltentermNotifications: { getInstance: () => ({ entriesAtom: make(() => h.entries) }) } };
});
vi.mock("../../settings/agent-accounts-store", () => ({ currentAccounts: () => h.accounts }));
vi.mock("../../settings/agent-accounts-pane", () => ({ requestAccountMenu: h.accountMenu }));
vi.mock("../../split/split", () => ({ splitPanel: h.split }));
vi.mock("../../view360/view360-places", async () => {
    const { headerPlacement } =
        await vi.importActual<typeof import("../../view360/view360-places")>("../../view360/view360-places");
    return { headerPlacement, openCarpetChooser: h.openCarpet };
});
vi.mock("../command-panel-store", () => ({ optionsButtonOf: () => h.button }));

import { collectPanel } from "../panel-registry";
import type { PanelAction, PanelContext, PanelFeedback, PanelItem } from "../panel-types";
import { AgentConnectionsProvider, hasAgentBar, ThisPanelProvider } from "./agent-panel";

const jules = {
    blockid: "b1",
    agent: "claude",
    agentname: "Claude Code",
    firstname: "Jules",
    state: "idle",
    version: 1,
};
const restart = vi.fn(async () => {});

function ctx(extra: Partial<PanelContext> = {}, model: Record<string, unknown> = {}): PanelContext {
    return {
        blockId: "b1",
        view: "term",
        meta: {},
        viewModel: { useTermHeader: atom(true), forceRestartController: restart, ...model } as any,
        capabilities: new Set(["view:term", "terminal", "agent", "agent:claude"]),
        agent: jules as any,
        kindLabel: "terminals",
        panelName: "Terminal",
        ...extra,
    };
}

function items(context: PanelContext, id: string): PanelItem[] {
    const panel = collectPanel(context, [AgentConnectionsProvider, ThisPanelProvider]);
    return panel.sections.find((s) => s.id === id)?.items ?? [];
}

function row(list: PanelItem[], id: string): PanelAction {
    return list.find((i) => i.id === id) as PanelAction;
}

function view360(placements: Record<string, unknown>) {
    return {
        activeAtom: atom(true),
        placementsAtom: atom(placements),
        rolesAtom: atom({ b1: "carpet" }),
        unpin: vi.fn(),
    };
}

beforeEach(() => {
    vi.clearAllMocks();
    h.links = null;
    h.entries = [];
    h.accounts = null;
    h.view360 = null;
});

describe("which panels have it", () => {
    it("is every panel that wears the agent's bar, in the terminal's look and in the conversation's", () => {
        expect(hasAgentBar(ctx())).toBe(true);
        expect(hasAgentBar(ctx({ agent: null }))).toBe(false);
        expect(hasAgentBar(ctx({}, { useTermHeader: atom(false) }))).toBe(false);
        expect(hasAgentBar(ctx({ view: "preview" }))).toBe(false);
    });
});

describe("This panel", () => {
    it("holds the connection, the two splits and the restart, in the mockup's order", () => {
        const list = items(ctx(), "panel");
        expect(list.map((i) => [i.label, i.detail ?? ""])).toEqual([
            ["Connection", "local"],
            ["Split right", ""],
            ["Split down", ""],
            ["Restart the terminal", "ends Jules"],
        ]);
    });

    it("names the other computer, and opens the connection's own chooser", async () => {
        const connection = row(items(ctx({ meta: { connection: "me@server-demo" } }), "panel"), "panel:connection");
        expect(connection.detail).toBe("me@server-demo");
        expect(await connection.run()).toBe("away");
        expect(h.openConnection).toHaveBeenCalledOnce();
    });

    it("splits the panel both ways", async () => {
        const list = items(ctx(), "panel");
        await row(list, "panel:split-right").run();
        await row(list, "panel:split-down").run();
        expect(h.split.mock.calls).toEqual([
            ["b1", "right"],
            ["b1", "down"],
        ]);
    });

    it("stores the panel on the carpet through the whole chooser, under the button that was clicked", async () => {
        h.view360 = view360({ b1: "carpet" });
        const carpet = row(items(ctx(), "panel"), "panel:carpet");
        expect(carpet.label).toBe("Store on the carpet");
        await carpet.run();
        expect(h.openCarpet).toHaveBeenCalledWith("b1", h.button);
    });

    it("asks before it restarts the terminal, since that ends the agent", async () => {
        const asked = (await row(items(ctx(), "panel"), "panel:relaunch").run()) as PanelFeedback;
        expect(restart).not.toHaveBeenCalled();
        expect(asked.role).toBe("alertdialog");
        expect(asked.message).toContain("Jules runs in this terminal");
        expect(asked.actions.map((a) => a.label)).toEqual(["Cancel", "Restart"]);
        expect(await asked.actions[0].run()).toBe("dismiss");
        expect(restart).not.toHaveBeenCalled();
        expect(await asked.actions[1].run()).toBe("close");
        expect(restart).toHaveBeenCalledOnce();
    });

    it("keeps the terminal's own rare buttons, under the title each had", async () => {
        const click = vi.fn();
        const buttons = atom([
            { elemtype: "iconbutton", icon: "sparkles", title: "Shell integration is ready", click },
            { elemtype: "iconbutton", icon: "square" },
        ]);
        const list = items(ctx({}, { endIconButtons: buttons }), "panel");
        expect(list.map((i) => i.label)).toContain("Shell integration is ready");
        expect(list).toHaveLength(5);
        await row(list, "panel:view:0").run();
        expect(click).toHaveBeenCalledOnce();
    });
});

describe("the agent's group", () => {
    it("opens its connections, and says how many ask for the developer", async () => {
        const quiet = row(items(ctx(), "agent"), "agent:connections");
        expect(quiet.label).toBe("Agent connections");
        expect(quiet.detail).toBeUndefined();
        h.links = { blockid: "b1", version: "", agents: [{ links: [{ key: "k", server: "s", state: "broken" }] }] };
        const broken = row(items(ctx(), "agent"), "agent:connections");
        expect(broken.detail).toBe("1 to look at");
        expect(await broken.run()).toBe("away");
        expect(h.openLinks).toHaveBeenCalledWith("b1");
    });

    it("offers another account only when this agent has two", async () => {
        expect(row(items(ctx(), "agent"), "agent:account")).toBeUndefined();
        const account = (id: string, agent: string) => ({ id, agent, name: id });
        const agents = [
            { id: "claude", name: "Claude Code", supported: true },
            { id: "codex", name: "Codex", supported: true },
        ];
        h.accounts = { agents, accounts: [account("pro", "claude"), account("perso", "claude")] };
        const change = row(items(ctx(), "agent"), "agent:account");
        expect(change.label).toBe("Change account");
        await change.run();
        expect(h.accountMenu).toHaveBeenCalledWith("b1", h.button);
        h.accounts = { agents, accounts: [account("pro", "codex"), account("perso", "codex")] };
        expect(row(items(ctx(), "agent"), "agent:account")).toBeUndefined();
    });
});
