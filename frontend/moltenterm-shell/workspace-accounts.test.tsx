// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The AI accounts block of the workspace sheet (FR-ACCT-003, #2688): drawn only once an agent has two accounts, one menu per
// agent that has, with what "like the context" names, and the callout that says what a choice does.

import { globalStore } from "@/app/store/jotaiStore";
import { Provider } from "jotai";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ context: { id: "orbe", name: "Client Orbe", accounts: { claude: "pro" } } as any }));

vi.mock("@/app/store/global", () => ({
    createBlock: async () => "b1",
    getSettingsKeyAtom: () => {
        throw new Error("no settings in a test");
    },
}));
vi.mock("@/app/store/wshrpcutil", () => ({
    TabRpcClient: { wshRpcCall: () => Promise.reject(new Error("no backend")) },
}));
vi.mock("@/app/store/services", () => ({ BlockService: {}, ObjectService: {} }));
vi.mock("./contexts/context-store", () => ({ useContextOf: () => m.context }));

import { AccountSignIn } from "./settings/agent-accounts-signin";
import { AgentAccounts } from "./settings/agent-accounts-store";
import { WorkspaceAccountsPart } from "./workspace-accounts";

const agents = [
    { id: "claude", name: "Claude Code", var: "X", defaultfolder: "/h/.claude" },
    { id: "codex", name: "Codex", var: "Y", defaultfolder: "/h/.codex" },
];
const account = (id: string, agent: string, name: string, folder: string, state = "signedin") => ({
    id,
    agent,
    agentname: agent,
    name,
    folder,
    var: "X",
    defaultfolder: folder === "",
    color: "1",
    label: name.slice(0, 1).toUpperCase(),
    state,
    usedby: {},
});
const perso = account("perso", "claude", "Perso", "");
const pro = account("pro", "claude", "Pro", "/h/.claude-pro");
const orbe = account("orbe", "claude", "Orbe", "/h/.claude-orbe", "notsignedin");
const main = account("main", "codex", "Principal", "");

function sheetPart(accounts: any[], meta: Record<string, any> = {}): string {
    globalStore.set(AgentAccounts.getInstance().listAtom, {
        agents: agents.map((a) => ({ ...a, accounts: accounts.filter((x) => x.agent === a.id).length, active: false })),
        accounts,
    } as any);
    return renderToStaticMarkup(
        <Provider store={globalStore}>
            <WorkspaceAccountsPart ws={{ oid: "w1", name: "Portal", meta } as any as Workspace} />
        </Provider>
    );
}

beforeEach(() => {
    AgentAccounts.resetInstance();
    AccountSignIn.resetInstance();
    m.context = { id: "orbe", name: "Client Orbe", accounts: { claude: "pro" } };
});

describe("the sheet's AI accounts block", () => {
    it("is not drawn while no agent has two accounts: the sheet is as it was", () => {
        expect(sheetPart([perso, main])).toBe("");
        expect(sheetPart([perso])).toBe("");
        expect(sheetPart([])).toBe("");
    });

    it("is a block for this workspace once an agent has two accounts", () => {
        const html = sheetPart([perso, pro, orbe, main]);
        expect(html).toContain('data-block="aiaccounts"');
        expect(html).toMatch(/<h3 id="[^"]+"[^>]*>AI accounts<\/h3>/);
        expect(html).toContain('data-scope="workspace"');
    });

    it("has one line for each agent that has two accounts or more, and none for one that has one", () => {
        const html = sheetPart([perso, pro, orbe, main]);
        expect(html.match(/data-testid="workspace-account-line"/g)).toHaveLength(1);
        expect(html).toContain("Default Claude Code account of this workspace");
        const both = sheetPart([perso, pro, main, account("b", "codex", "Pro", "/h/.codex-pro")]);
        expect(
            [...both.matchAll(/data-testid="workspace-account-line" data-agent="([a-z]+)"/g)].map((x) => x[1])
        ).toEqual(["claude", "codex"]);
    });

    it("shows what the context names when the workspace names nothing, in grey after the account", () => {
        const html = sheetPart([perso, pro, orbe, main]);
        expect(html).toMatch(/workspace-account-select[\s\S]*?Pro[\s\S]*?df-select-note[^>]*>· like the context</);
        expect(html).toContain('aria-haspopup="menu"');
    });

    it("shows the workspace's own account without the suffix", () => {
        const html = sheetPart([perso, pro, orbe, main], { "molten:accounts": { claude: "perso" } });
        expect(html).toMatch(/workspace-account-select[\s\S]*?Perso/);
        expect(html).not.toContain("· like the context");
    });

    it("shows the tag of the account before its name in the choice, named for assistive technology (FR-ACCT-015)", () => {
        const html = sheetPart([perso, { ...pro, color: "2", label: "PR" }, orbe, main]);
        expect(html).toMatch(
            /workspace-account-select[\s\S]*?<span[^>]*class="df-acct-tag"[^>]*data-acct="2"[^>]*>PR<\/span><span class="min-w-0 truncate">Pro<\/span>/
        );
        expect(html).toContain('aria-label="Account: Pro"');
    });

    it("shows no tag for what no account names: the choice of 'like the context' alone", () => {
        m.context = { id: "orbe", name: "Client Orbe" };
        expect(sheetPart([perso, pro, orbe, main])).not.toContain("df-acct-tag");
    });

    it("says 'like the context' alone when no level names an account", () => {
        m.context = { id: "orbe", name: "Client Orbe" };
        const html = sheetPart([perso, pro, orbe, main]);
        expect(html).toMatch(/workspace-account-select[\s\S]*?Like the context/);
        expect(html).not.toContain("df-select-note");
    });

    it("says a sign-in that runs where the choice is, with the domino loader", () => {
        const html = sheetPart([perso, pro, { ...orbe, state: "checking" }, main]);
        expect(html).toMatch(/workspace-account-select[\s\S]*?df-domino-loader[\s\S]*?Signing in…/);
    });

    it("explains the precedence in a callout: the new terminals of this workspace, and the + menu for another account", () => {
        const html = sheetPart([perso, pro, orbe, main]);
        expect(html).toContain("Default for the new terminals of this workspace.");
        expect(html).toContain("from the + menu");
        expect(html).toContain('data-testid="workspace-account-callout"');
    });

    it("never calls an account default", () => {
        const html = sheetPart([perso, pro, orbe, main]);
        expect(html).not.toMatch(/>\s*default\s*</i);
    });
});
