// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// FR-ACCT-015 (#2906), the agent's card in the side panel: the account's tag after the first name, the Account row of the
// unfolded card, and, when the agent runs on another account than its workspace names, the warning mark, the sentence that
// says so and the way to reopen it, never done unasked. Synthetic accounts only.

import { atoms } from "@/app/store/global";
import { initGlobalAtoms } from "@/app/store/global-atoms";
import { globalStore } from "@/app/store/jotaiStore";
import * as WOS from "@/app/store/wos";
import { Provider } from "jotai";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentStateInfo } from "../agent-state-model";
import { loadAccountSurfaces } from "../settings/agent-accounts-lazy";
import type { AccountInfo, AccountsList } from "../settings/agent-accounts-model";
import { AgentAccounts } from "../settings/agent-accounts-store";
import { AgentsSection } from "./sidebar-agents";

vi.mock("@/util/fetchutil", () => ({ fetch: () => new Promise(() => {}) }));

// The account parts of the card load on demand: a render waits for them, as the window does once the chunk has arrived.
beforeAll(async () => {
    initGlobalAtoms({ tabId: "tab-a", windowId: "win-a", clientId: "c", platform: "darwin" } as any);
    await loadAccountSurfaces();
});

const claude = {
    id: "claude",
    name: "Claude Code",
    var: "CLAUDE_CONFIG_DIR",
    defaultfolder: "/h/.claude",
    accounts: 2,
    active: true,
};
const codex = { id: "codex", name: "Codex", var: "CODEX_HOME", defaultfolder: "/h/.codex", accounts: 1, active: false };

const account = (id: string, agent: string, name: string, over: Partial<AccountInfo> = {}): AccountInfo => ({
    id,
    agent,
    agentname: agent === "claude" ? "Claude Code" : "Codex",
    name,
    folder: id === "perso" || id === "main" ? "" : `/h/.${agent}-${id}`,
    var: "X",
    defaultfolder: id === "perso" || id === "main",
    color: "1",
    label: name.slice(0, 1).toUpperCase(),
    state: "signedin",
    usedby: {},
    ...over,
});

const perso = account("perso", "claude", "Personal", { color: "1" });
const work = account("work", "claude", "Work", { color: "2", icon: "briefcase" });
const main = account("main", "codex", "Principal");

function setAccounts(accounts: AccountInfo[], agents = [claude, codex]) {
    globalStore.set(atoms.fullConfigAtom, {
        settings: { "agent:accounts": accounts.map((a) => ({ id: a.id, agent: a.agent, name: a.name })) },
    } as any);
    AgentAccounts.resetInstance();
    globalStore.set(AgentAccounts.getInstance().listAtom, { agents, accounts } as AccountsList);
}

function seed(otype: string, oid: string, meta: Record<string, unknown>) {
    globalStore.get(WOS.getWaveObjectAtom(WOS.makeORef(otype, oid)));
    WOS.setObjectValue({ otype, oid, version: 1, meta } as any);
}

function agent(blockid: string, firstname: string, more: Partial<AgentStateInfo> = {}) {
    return {
        blockid,
        tabid: "tab-a",
        workspaceid: "ws1",
        agent: "claude",
        agentname: "Claude Code",
        firstname,
        state: "idle",
        version: 1,
        ...more,
    } as AgentStateInfo;
}

function card(info: AgentStateInfo): string {
    const html = renderToStaticMarkup(
        <Provider store={globalStore}>
            <AgentsSection agents={[info]} activeTabId="tab-a" />
        </Provider>
    );
    const start = html.indexOf(`data-block-id="${info.blockid}"`);
    expect(start, info.blockid).toBeGreaterThanOrEqual(0);
    return html.slice(start);
}

// A pane that runs on `own`, in a workspace whose account for Claude Code is `space`.
function pane(blockid: string, own: string, space: string, open = false) {
    seed("workspace", "ws1", { "molten:accounts": { claude: space } });
    seed("block", blockid, {
        "molten:account": { claude: own },
        ...(open ? { "molten:agenttree": { open: true } } : {}),
    });
}

beforeEach(() => {
    setAccounts([perso, work, main]);
});

describe("the tag after the first name (AC-3)", () => {
    it("is drawn for an agent with two accounts or more, in its account's colour, named for assistive technology", () => {
        pane("a1", "work", "work");
        const html = card(agent("a1", "Clara"));
        expect(html).toMatch(
            /<span class="mt-sb-agent-nm">Clara<\/span><span aria-label="Account: Work"[^>]*data-testid="sidebar-agent-account-tag" class="df-acct-tag" role="img" data-acct="2">/
        );
    });

    it("draws the icon of the account in place of its label when it has one", () => {
        pane("a2", "work", "work");
        const html = card(agent("a2", "Clara"));
        const tag = html.slice(html.indexOf('data-testid="sidebar-agent-account-tag"'));
        expect(tag.slice(0, tag.indexOf("</span>"))).toContain("<svg");
    });

    it("tells the account in its tip, with the agent's own name and the provider", () => {
        pane("a3", "perso", "perso");
        expect(card(agent("a3", "Clara"))).toContain('data-tip="Clara runs on Claude Code · Personal"');
    });

    it("is drawn for no agent while no agent has two accounts, and leaves the name alone", () => {
        setAccounts([perso, main]);
        seed("block", "a4", {});
        const html = card(agent("a4", "Clara"));
        expect(html).not.toContain("df-acct");
        expect(html).toContain('<span class="mt-sb-acard-l1"><span class="mt-sb-agent-nm">Clara</span></span>');
    });

    it("is drawn for no agent that has fewer than two accounts, Codex here, while another has several", () => {
        seed("block", "a5", {});
        const html = card(agent("a5", "Basile", { agent: "codex", agentname: "Codex" }));
        expect(html).not.toContain("df-acct");
    });

    it("has no warning mark on the account of its workspace", () => {
        pane("a6", "work", "work");
        expect(card(agent("a6", "Clara"))).not.toContain("df-acct-off");
    });
});

describe("an agent on another account than its workspace (AC-7)", () => {
    it("carries the warning mark after the tag, and tells so in the state line, in the warning tone", () => {
        pane("m1", "work", "perso");
        const html = card(agent("m1", "Clara", { state: "working", message: "fixing the tests" }));
        expect(html).toContain('aria-label="Not the account of this workspace" class="df-acct-off"');
        expect(html).toContain(
            '<span class="mt-sb-acard-ss mt-sb-agent-ss" data-tone="warning">On Work · this workspace uses Personal</span>'
        );
        expect(html).not.toContain("Fixing the tests");
    });

    it("keeps the sentence of what the agent does while it is on the account of its workspace", () => {
        pane("m2", "perso", "perso");
        const html = card(agent("m2", "Clara", { state: "working", message: "fixing the tests" }));
        expect(html).toContain('mt-sb-agent-ss">Fixing the tests</span>');
        expect(html).not.toContain("data-tone");
    });

    it("offers to reopen on the account of the workspace, in the unfolded card, as a button that does nothing by itself", () => {
        pane("m3", "work", "perso", true);
        const html = card(agent("m3", "Clara"));
        const acts = html.slice(html.indexOf('class="mt-sb-acard-acts"'));
        expect(acts).toContain('data-testid="sidebar-agent-reopen"');
        expect(acts).toContain("Reopen on Personal");
        expect(acts.indexOf("sidebar-agent-terminal")).toBeLessThan(acts.indexOf("sidebar-agent-reopen"));
        expect(acts.indexOf("sidebar-agent-reopen")).toBeLessThan(acts.indexOf("sidebar-agent-everything"));
    });

    it("offers no reopening on the account of its workspace, nor when the card is folded", () => {
        pane("m4", "perso", "perso", true);
        expect(card(agent("m4", "Clara"))).not.toContain("sidebar-agent-reopen");
        pane("m5", "work", "perso");
        expect(card(agent("m5", "Clara"))).not.toContain("sidebar-agent-reopen");
    });
});

describe("the Account row of the unfolded card (AC-3)", () => {
    it("names the account with its tag, among the facts of the card", () => {
        pane("r1", "work", "work", true);
        const html = card(agent("r1", "Clara"));
        expect(html).toContain('data-testid="sidebar-agent-account"');
        expect(html).toMatch(
            /<dt>Account<\/dt><dd><span class="df-acct-named"><span aria-label="Account: Work" class="df-acct-tag"[^>]*>[\s\S]*?<\/span><span class="df-acct-name">Work<\/span><\/span><\/dd>/
        );
    });

    it("has no row for an agent with fewer than two accounts", () => {
        seed("block", "r2", { "molten:agenttree": { open: true } });
        const html = card(agent("r2", "Basile", { agent: "codex", agentname: "Codex" }));
        expect(html).not.toContain("sidebar-agent-account");
    });
});
