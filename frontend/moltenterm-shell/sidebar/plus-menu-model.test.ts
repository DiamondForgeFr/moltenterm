// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it, vi } from "vitest";
import { layoutMenuItems } from "../menu/menu-model";
import { PrivatePageEntryId } from "../browser/private-page";
import type { PaletteEntry } from "../palette/palette-model";
import { agentCommandOf, PlusMenuActions, plusMenuItems } from "./plus-menu-model";

const t = (key: string, vars?: Record<string, any>) => (vars?.name != null ? `${key}:${vars.name}` : key);

const widget = (id: string, label: string): PaletteEntry => ({
    id,
    group: "panels",
    label,
    icon: "x",
    run: { kind: "widget", blockdef: { meta: { view: id } } },
});
const agent = (id: string, label: string): PaletteEntry => ({
    id: `agent:${id}`,
    group: "agents",
    label,
    icon: "robot",
    run: { kind: "agent", command: id },
});
const projectTab: PaletteEntry = {
    id: "action:projecttab",
    group: "actions",
    label: "Project",
    icon: "gauge",
    run: { kind: "projecttab" },
};

function actions(choices: PaletteEntry[]): PlusMenuActions {
    return {
        workspace: "Acme",
        choices,
        onOpenHere: vi.fn(),
        onNewView: vi.fn(),
        newViewKeys: "Command+T",
        onAddProject: vi.fn(),
        onNewWorkspace: vi.fn(),
    };
}

const shown = (items: ContextMenuItem[]) =>
    layoutMenuItems(items).map((i) =>
        i.type === "header" ? `# ${i.label}` : i.type === "submenu" ? `${i.label} ›` : i.label
    );

describe("the + menu (FR-SHELL-107)", () => {
    const choices = [
        widget("panel:defwidget@terminal", "Terminal panel"),
        widget("panel:defwidget@web", "Web"),
        widget("panel:sessions", "Sessions"),
        agent("claude", "Claude Code"),
        agent("codex", "Codex"),
        projectTab,
    ];

    it("offers In this view, In «workspace» and Workspaces", () => {
        expect(shown(plusMenuItems(actions(choices), t))).toEqual([
            "# sidebar.plus.inThisView",
            "sidebar.plus.terminal",
            "sidebar.plus.webPage",
            "sidebar.plus.agent ›",
            "sidebar.plus.otherPanel ›",
            "# sidebar.plus.inWorkspace:Acme",
            "sidebar.plus.newView",
            "sidebar.project.addMenu",
            "# sidebar.plus.workspaces",
            "sidebar.plus.newWorkspace",
        ]);
    });

    it("offers a private page right after the web page, and keeps it out of the other panels (#2727)", () => {
        const withPrivate = [...choices];
        withPrivate.splice(2, 0, { ...widget(PrivatePageEntryId, "New private page"), icon: "user-secret" });
        const menu = actions(withPrivate);
        const items = plusMenuItems(menu, t);
        expect(shown(items).slice(0, 5)).toEqual([
            "# sidebar.plus.inThisView",
            "sidebar.plus.terminal",
            "sidebar.plus.webPage",
            "browser.private.plusItem",
            "sidebar.plus.agent ›",
        ]);
        const entry = items.find((i) => i.label === "browser.private.plusItem");
        expect(entry.sublabel).toBe("browser.private.plusHint");
        expect(entry.icon).toBe("user-secret");
        entry.click();
        expect(menu.onOpenHere).toHaveBeenCalledWith(withPrivate[2]);
        const others = items.find((i) => i.label === "sidebar.plus.otherPanel");
        expect(others.submenu.map((i) => i.label)).toEqual(["Sessions"]);
    });

    it("lists every agent preset and the other panels, never the Project view, and opens a pick in this view", () => {
        const menu = actions(choices);
        const items = plusMenuItems(menu, t);
        const agents = items.find((i) => i.label === "sidebar.plus.agent");
        expect(agents.submenu.map((i) => i.label)).toEqual(["Claude Code", "Codex"]);
        const others = items.find((i) => i.label === "sidebar.plus.otherPanel");
        expect(others.submenu.map((i) => i.label)).toEqual(["Sessions"]);
        agents.submenu[1].click();
        expect(menu.onOpenHere).toHaveBeenCalledWith(choices[4]);
        items.find((i) => i.label === "sidebar.plus.terminal").click();
        expect(menu.onOpenHere).toHaveBeenLastCalledWith(choices[0]);
    });

    it("names a lone agent instead of a submenu, and drops what the setup lacks", () => {
        const items = plusMenuItems(actions([widget("panel:defwidget@terminal", "T"), agent("codex", "Codex")]), t);
        const lone = items.find((i) => i.label === "sidebar.plus.agent");
        expect(lone.type).toBeUndefined();
        expect(lone.sublabel).toBe("Codex");
        expect(items.some((i) => i.label === "sidebar.plus.webPage")).toBe(false);
        expect(items.some((i) => i.label === "sidebar.plus.otherPanel")).toBe(false);
    });
});

describe("the + menu's new terminal with an account (#2688)", () => {
    const choices = [
        widget("panel:defwidget@terminal", "Terminal panel"),
        widget("panel:defwidget@web", "Web"),
        agent("claude", "Claude Code"),
    ];
    const accountEntry: ContextMenuItem = {
        label: "accounts.plus.newTerminal",
        icon: "key",
        type: "submenu",
        submenu: [{ label: "Pro" }],
    };

    it("is as it was while no agent has two accounts", () => {
        expect(shown(plusMenuItems(actions(choices), t))).toEqual(
            shown(plusMenuItems({ ...actions(choices), terminalAccounts: [] }, t))
        );
        expect(shown(plusMenuItems(actions(choices), t))).not.toContain("accounts.plus.newTerminal ›");
    });

    it("puts the entry of each agent right after Terminal, in the same section", () => {
        const items = plusMenuItems({ ...actions(choices), terminalAccounts: [accountEntry] }, t);
        expect(shown(items).slice(0, 5)).toEqual([
            "# sidebar.plus.inThisView",
            "sidebar.plus.terminal",
            "accounts.plus.newTerminal ›",
            "sidebar.plus.webPage",
            "sidebar.plus.agent",
        ]);
        expect(items.find((i) => i.label === "accounts.plus.newTerminal").section).toBe("sidebar.plus.inThisView");
    });

    it("adds nothing when the setup has no terminal to put it after", () => {
        const items = plusMenuItems(
            { ...actions([agent("claude", "Claude Code")]), terminalAccounts: [accountEntry] },
            t
        );
        expect(items.some((i) => i.label === "accounts.plus.newTerminal")).toBe(false);
    });

    it("starts the agent with the command of its preset, else with its own name", () => {
        const claude = agent("claude", "Claude Code");
        const flagged = { ...claude, run: { kind: "agent", command: "claude --model opus" } } as PaletteEntry;
        expect(agentCommandOf([widget("w", "W"), flagged], "claude")).toBe("claude --model opus");
        expect(agentCommandOf([widget("w", "W")], "claude")).toBe("claude");
        expect(agentCommandOf([agent("codex", "Codex")], "kimi")).toBe("kimi");
        const byMark = {
            ...agent("my-claude", "Mine"),
            agent: "claude",
            run: { kind: "agent", command: "claude-w" },
        } as PaletteEntry;
        expect(agentCommandOf([byMark], "claude")).toBe("claude-w");
    });
});
