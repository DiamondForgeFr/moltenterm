// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The account of a pane in its header (FR-ACCT-007, #2688): after the agent's name, in the title's own text, framed when the
// pane is not on the account its workspace names.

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

import { PaneAccountView } from "../settings/agent-accounts-model";
import { AgentAccounts } from "../settings/agent-accounts-store";
import { HeaderAccount } from "./header-account";

const claude = { id: "claude", name: "Claude Code", var: "X", defaultfolder: "/h/.claude", accounts: 2, active: true };

const view = (over: Partial<PaneAccountView> = {}): PaneAccountView => ({
    agent: "claude",
    agentName: "Claude Code",
    accountId: "pro",
    name: "Pro",
    framed: false,
    spaceAccountId: "pro",
    spaceName: "Pro",
    title: "Claude Code account of this terminal: Pro",
    ...over,
});

function header(account: PaneAccountView, agents = [claude]): string {
    globalStore.set(AgentAccounts.getInstance().listAtom, { agents, accounts: [] } as any);
    return renderToStaticMarkup(
        <Provider store={globalStore}>
            <HeaderAccount blockId="b1" account={account} />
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
            /<button type="button" class="molten-header-account"[^>]*aria-haspopup="menu"[^>]*>Pro<\/button>/
        );
        expect(html).toContain('data-testid="molten-header-account"');
    });

    it("is plain text on the account its workspace names, and framed on another", () => {
        expect(header(view())).not.toContain("data-framed");
        const framed = header(
            view({
                name: "Perso",
                framed: true,
                title: "This terminal uses Perso; the Claude Code account of this workspace is Pro",
            })
        );
        expect(framed).toContain('data-framed=""');
        expect(framed).toContain(">Perso</button>");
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

    it("is not drawn for an agent the list does not know", () => {
        expect(header(view(), [])).toBe("");
    });
});
