// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The account of a pane in its header (FR-ACCT-007, FR-ACCT-015, #2688, #2906): after the agent's name, its tag then its name,
// and a warning mark when the pane is not on the account its workspace names.

import { globalStore } from "@/app/store/jotaiStore";
import { Provider } from "jotai";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/app/store/global", async () => {
    const { atom } = await import("jotai");
    return {
        atoms: { workspace: atom({ oid: "w1", meta: {} }) },
        createBlock: async () => "b1",
        getSettingsKeyAtom: () => {
            throw new Error("no settings in a test");
        },
    };
});
vi.mock("@/app/store/wshrpcutil", () => ({
    TabRpcClient: { wshRpcCall: () => Promise.reject(new Error("no backend")) },
}));
vi.mock("@/app/store/services", () => ({ BlockService: {}, ObjectService: {} }));
vi.mock("../newview/new-view", () => ({ currentNewViewChoices: () => [] }));
vi.mock("../workspace-edit", () => ({ openWorkspaceEditor: () => {} }));

import { AccountInfo, PaneAccountView } from "../settings/agent-accounts-model";
import { AgentAccounts } from "../settings/agent-accounts-store";
import { HeaderAccount } from "./header-account";

const claude = { id: "claude", name: "Claude Code", var: "X", defaultfolder: "/h/.claude", accounts: 2, active: true };

const pro: AccountInfo = {
    id: "pro",
    agent: "claude",
    agentname: "Claude Code",
    name: "Pro",
    folder: "/h/.claude-pro",
    var: "X",
    defaultfolder: false,
    color: "2",
    label: "P",
    state: "signedin",
    usedby: {},
};

const view = (over: Partial<PaneAccountView> = {}): PaneAccountView => ({
    agent: "claude",
    agentName: "Claude Code",
    accountId: "pro",
    name: "Pro",
    framed: false,
    spaceAccountId: "pro",
    spaceName: "Pro",
    account: pro,
    spaceAccount: pro,
    title: "Claude Code account of this terminal: Pro",
    ...over,
});

function header(account: PaneAccountView, agents = [claude], onlyOff = false): string {
    globalStore.set(AgentAccounts.getInstance().listAtom, { agents, accounts: [] } as any);
    return renderToStaticMarkup(
        <Provider store={globalStore}>
            <HeaderAccount blockId="b1" account={account} onlyOff={onlyOff} />
        </Provider>
    );
}

beforeEach(() => {
    AgentAccounts.resetInstance();
});

describe("the account in a pane's header", () => {
    it("runs on from the agent's name: a dot, then the account as a button that opens the pane's menu", () => {
        const html = header(view());
        expect(html).toContain('class="molten-header-account-run"');
        expect(html).toMatch(
            /<span class="molten-header-title molten-header-account-dot" aria-hidden="true">·<\/span>/
        );
        expect(html).toMatch(
            /<button type="button" class="molten-header-account"[^>]*aria-haspopup="menu"[^>]*><span[^>]*class="df-acct-tag"[^>]*>P<\/span><span class="df-acct-name">Pro<\/span><\/button>/
        );
        expect(html).toContain('data-testid="molten-header-account"');
    });

    it("shows the account as its tag, then its name, the tag named for assistive technology (FR-ACCT-015)", () => {
        const html = header(view());
        expect(html).toMatch(/<span aria-label="Account: Pro" class="df-acct-tag" role="img" data-acct="2">P<\/span>/);
        expect(html).toContain('data-tagged=""');
    });

    it("draws the tag of the account's colour and its icon in place of the label when it has one", () => {
        const html = header(view({ account: { ...pro, color: "5", icon: "flask" } }));
        expect(html).toContain('data-acct="5"');
        expect(html).toContain("<svg");
        expect(html).not.toMatch(/data-acct="5"[^>]*>P</);
    });

    it("carries no warning mark on the account its workspace names, and a warning mark after the name on another", () => {
        expect(header(view())).not.toContain("data-framed");
        expect(header(view())).not.toContain("df-acct-off");
        const framed = header(
            view({
                name: "Perso",
                framed: true,
                title: "This terminal uses Perso; the Claude Code account of this workspace is Pro",
            })
        );
        expect(framed).toContain('data-framed=""');
        expect(framed).toMatch(
            /<span class="df-acct-name">Perso<\/span><span aria-label="Not the account of this workspace" class="df-acct-off" role="img">/
        );
    });

    it("keeps the name alone, with no tag, for a folder that matches no account", () => {
        const html = header(view({ account: undefined, name: "work-folder", framed: true }));
        expect(html).not.toContain("df-acct-tag");
        expect(html).not.toContain("data-tagged");
        expect(html).toContain(">work-folder</span>");
    });

    it("says why, in its tooltip and for assistive technology", () => {
        const html = header(
            view({ framed: true, title: "This terminal uses Perso; the Claude Code account of this workspace is Pro" })
        );
        expect(html).toContain('data-tip="This terminal uses Perso; the Claude Code account of this workspace is Pro"');
        expect(html).toContain(
            'aria-label="This terminal uses Perso; the Claude Code account of this workspace is Pro"'
        );
    });

    it("comes up on an agent's bar only when it is not the account its workspace names (FR-CONV-001, #3159)", () => {
        expect(header(view(), [claude], true)).toBe("");
        const framed = header(view({ name: "Perso", framed: true }), [claude], true);
        expect(framed).toContain('data-testid="molten-header-account"');
        expect(framed).toContain(">Perso</span>");
        expect(framed).toContain('data-framed=""');
    });

    it("is not drawn for an agent the list does not know", () => {
        expect(header(view(), [])).toBe("");
    });
});
