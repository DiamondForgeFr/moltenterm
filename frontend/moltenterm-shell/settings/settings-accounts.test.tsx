// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The AI accounts block of Settings › Agents (FR-ACCT-001, FR-ACCT-002, #2688): the accounts grouped by agent, each row with
// its folder, its sign-in, where it is used and its actions, and the one discreet way in to a second account.

import { globalStore } from "@/app/store/jotaiStore";
import { Provider } from "jotai";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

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
vi.mock("../dialog-frame", () => ({ DialogFrame: () => null }));

import { AccountsList } from "./agent-accounts-model";
import { AccountSignIn } from "./agent-accounts-signin";
import { AgentAccounts } from "./agent-accounts-store";
import { AgentAccountsCard } from "./settings-accounts";

const Home = "/Users/me";
const agents = [
    { id: "claude", name: "Claude Code", var: "CLAUDE_CONFIG_DIR", defaultfolder: `${Home}/.claude` },
    { id: "codex", name: "Codex", var: "CODEX_HOME", defaultfolder: `${Home}/.codex` },
    { id: "kimi", name: "Kimi Code", var: "KIMI_CODE_HOME", defaultfolder: `${Home}/.kimi-code` },
];
const account = (id: string, agent: string, name: string, folder: string, over: Record<string, any> = {}) => ({
    id,
    agent,
    agentname: agents.find((a) => a.id === agent).name,
    name,
    folder,
    var: "X",
    defaultfolder: folder === "",
    state: "signedin",
    usedby: {},
    ...over,
});

function listOf(accounts: any[], extra: Partial<AccountsList> = {}): AccountsList {
    return {
        agents: agents.map((a) => ({ ...a, accounts: accounts.filter((x) => x.agent === a.id).length, active: false })),
        accounts,
        ...extra,
    } as AccountsList;
}

const multi = [
    account("perso", "claude", "Perso", ""),
    account("pro", "claude", "Pro", `${Home}/.claude-pro`, {
        usedby: { contexts: [{ id: "c", name: "Client Orbe" }] },
    }),
    account("orbe", "claude", "Orbe", `${Home}/.claude-orbe`, { state: "notsignedin" }),
    account("main", "codex", "Principal", ""),
    account("kimi", "kimi", "Perso", ""),
];

function card(list: AccountsList): string {
    globalStore.set(AgentAccounts.getInstance().listAtom, list);
    return renderToStaticMarkup(
        <Provider store={globalStore}>
            <AgentAccountsCard />
        </Provider>
    );
}

beforeEach(() => {
    AgentAccounts.resetInstance();
    AccountSignIn.resetInstance();
});

describe("Settings › Agents › AI accounts", () => {
    it("is a block of its own, titled AI accounts, for the whole app", () => {
        const html = card(listOf(multi));
        expect(html).toContain('data-block="accounts"');
        expect(html).toMatch(/<h3 id="[^"]+"[^>]*>AI accounts<\/h3>/);
        expect(html).toContain("For the whole app");
        expect(html).toContain("One account per AI service.");
    });

    it("groups the accounts by agent, each with the variable of its folder as a tag", () => {
        const html = card(listOf(multi));
        const groups = [...html.matchAll(/data-testid="account-group" data-agent="([a-z]+)"/g)].map((m) => m[1]);
        expect(groups).toEqual(["claude", "codex", "kimi"]);
        for (const v of ["CLAUDE_CONFIG_DIR", "CODEX_HOME", "KIMI_CODE_HOME"]) {
            expect(html).toContain(v);
        }
        expect(html.match(/data-testid="account-row"/g)).toHaveLength(5);
    });

    it("shows each account's name, its folder, the agent's own folder as the usual one, and where it is used", () => {
        const html = card(listOf(multi));
        expect(html).toContain("~/.claude-pro");
        expect(html).toMatch(/Perso<\/span>[\s\S]*?~\/\.claude[\s\S]*?usual folder/);
        expect(html).toContain("Everywhere else");
        expect(html).toContain("Context Client Orbe");
        expect(html).toContain("No workspace");
    });

    it("says whether each account is signed in, and offers Sign in on the one that is not", () => {
        const html = card(listOf(multi));
        expect(html.match(/Connected</g)).toHaveLength(4);
        expect(html.match(/Not connected</g)).toHaveLength(1);
        expect(html.match(/Sign in</g)).toHaveLength(1);
        expect(html).toMatch(/data-account="orbe" data-state="notsignedin"[\s\S]*?Sign in/);
    });

    it("gives every row a menu named after its account, to rename or remove it", () => {
        const html = card(listOf(multi));
        expect(html).toContain('aria-label="More actions for Pro"');
        expect(html).toContain('data-tip="More actions for Orbe"');
    });

    it("offers a second account on the line of an agent that has one, and an extra one on the head of one that has several", () => {
        const html = card(listOf(multi));
        expect(html.match(/data-testid="account-add-second"/g)).toHaveLength(2);
        expect(html.match(/data-testid="account-add-more"/g)).toHaveLength(1);
        expect(html).toContain("Add a Claude account…");
        expect(html).toContain("Add a second account…");
    });

    it("is the only way in while no agent has two accounts: a second account on every line, no extra one on any head", () => {
        const single = [
            account("perso", "claude", "Perso", ""),
            account("main", "codex", "Principal", ""),
            account("kimi", "kimi", "Perso", ""),
        ];
        const html = card(listOf(single));
        expect(html.match(/data-testid="account-add-second"/g)).toHaveLength(3);
        expect(html).not.toContain('data-testid="account-add-more"');
    });

    it("shows the usual folder of an agent that has no account yet, with the way to add a second one", () => {
        const html = card(listOf([]));
        expect(html.match(/data-testid="account-row-usual"/g)).toHaveLength(3);
        expect(html).toContain("Usual folder");
        expect(html).toContain("~/.kimi-code");
        expect(html.match(/data-testid="account-add-second"/g)).toHaveLength(3);
        expect(html).not.toContain('data-testid="account-row"');
    });

    it("ends on the note that MoltenTerm never sees a credential", () => {
        expect(card(listOf(multi))).toContain("never reads, keeps or types your credentials");
    });

    it("says a sign-in that runs with the domino loader, not a state dot", () => {
        const running = [...multi.slice(0, 2), { ...multi[2], state: "checking" }, ...multi.slice(3)];
        const html = card(listOf(running));
        expect(html).toMatch(/data-account="orbe" data-state="checking"[\s\S]*?df-domino-loader[\s\S]*?Signing in…/);
        expect(html).not.toMatch(/data-account="orbe" data-state="checking"[\s\S]*?>Sign in</);
    });

    describe("while its sign-in has a sheet (#2904)", () => {
        const orbe = { ...multi[2], state: "checking" };
        const running = [...multi.slice(0, 2), orbe, ...multi.slice(3)];
        const sheet = (patch: Record<string, any>) => ({
            accountId: "orbe",
            account: orbe,
            agentId: "claude",
            agentName: "Claude Code",
            folder: "~/.claude-orbe",
            terminalId: "term1",
            paneId: "pane1",
            procedure: { kind: "command", opens: "browser", command: "claude auth login" },
            placement: "docked",
            shown: true,
            termOpen: null,
            code: null,
            confirming: false,
            ...patch,
        });
        function rowWith(sheetPatch: Record<string, any>): string {
            const signIn = AccountSignIn.getInstance();
            globalStore.set(signIn.runsAtom, { orbe: { state: "running" } } as any);
            globalStore.set(signIn.sheetsAtom, { orbe: sheet(sheetPatch) } as any);
            return card(listOf(running));
        }

        it("marks the row that signs in, and says the sheet is on the right while it is docked", () => {
            const html = rowWith({});
            expect(html).toMatch(/data-account="orbe"[^>]*data-signing=""/);
            expect(html).toContain("Signing in, on the right");
            expect(html).not.toContain('data-testid="account-show-signin"');
        });

        it("offers to show the sheet again when it was put away, and says only that it signs in", () => {
            const html = rowWith({ shown: false, placement: "dialog" });
            expect(html).toContain('data-testid="account-show-signin"');
            expect(html).toMatch(/data-testid="account-show-signin"[^>]*>Show</);
            expect(html).not.toContain("Signing in, on the right");
        });

        it("says that it signs in, with no mention of the right, when the sheet is a dialog", () => {
            const html = rowWith({ placement: "dialog" });
            expect(html).toMatch(/data-account="orbe"[^>]*data-signing=""/);
            expect(html).not.toContain("Signing in, on the right");
            expect(html).not.toContain('data-testid="account-show-signin"');
        });

        it("marks no other row as signing in", () => {
            const html = rowWith({});
            expect(html.match(/data-signing=""/g)).toHaveLength(1);
        });
    });

    it("tags a folder that is not what it should be, with its reason on hover", () => {
        const html = card(listOf([{ ...multi[1], problem: "otherscanread" }, multi[0], multi[2]]));
        expect(html).toContain("Others can read");
        expect(html).toContain("Other users of this computer can read this folder.");
    });

    it("warns, without refusing, of what could not be read, an entry not used and a credential in the environment", () => {
        const html = card(
            listOf(multi, {
                unreadable: true,
                ignored: [{ index: 3, id: "x", agent: "claude", name: "Dup", code: "duplicatename" }],
                credentialvars: ["ANTHROPIC_API_KEY"],
            })
        );
        expect(html).toContain("the settings file is unreadable");
        expect(html).toContain("An entry of the accounts list is not used:");
        expect(html).toContain("Dup (claude): name already used");
        expect(html).toContain("MoltenTerm was started with ANTHROPIC_API_KEY set");
        expect(card(listOf(multi))).not.toContain("accounts-ignored");
    });

    it("calls no account default", () => {
        const html = card(listOf(multi));
        expect(html.toLowerCase()).not.toMatch(/>\s*default\s*</);
    });
});
