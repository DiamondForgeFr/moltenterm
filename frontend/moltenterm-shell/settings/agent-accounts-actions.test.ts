// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What a click on an account does outside a form (#2688): a terminal that starts on the account and keeps it, a terminal
// reopened on another account (asking first while an agent works in it), and a toast when something fails.

import { globalStore } from "@/app/store/jotaiStore";
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
    created: [] as any[],
    createFails: false,
    typed: [] as [string, string][],
    toasts: [] as any[],
}));

vi.mock("@/app/store/global", () => ({
    createBlock: async (def: any) => {
        if (m.createFails) {
            throw new Error("no room");
        }
        m.created.push(def);
        return "b9";
    },
    getSettingsKeyAtom: () => {
        throw new Error("no settings in a test");
    },
}));
vi.mock("@/app/store/wshrpcutil", () => ({
    TabRpcClient: { wshRpcCall: () => Promise.reject(new Error("no backend")) },
}));
vi.mock("@/util/util", () => ({
    fireAndForget: (f: () => Promise<void>) => {
        void f();
    },
}));
vi.mock("../palette/palette-actions", () => ({
    typeCommandWhenReady: async (blockId: string, command: string) => {
        m.typed.push([blockId, command]);
        return true;
    },
}));
vi.mock("../toast-store", () => ({
    showToast: (toast: any) => {
        m.toasts.push(toast);
        return "t1";
    },
}));

import {
    AccountsDialogs,
    closeAddAccount,
    openAddAccount,
    openTerminalOnAccount,
    reopenOnAccount,
} from "./agent-accounts-actions";
import { AccountAgent, AccountInfo, AccountReopenCommand, AccountTerminalCommand } from "./agent-accounts-model";
import { AgentAccounts, setAccountsTransport } from "./agent-accounts-store";

const claude: AccountAgent = {
    id: "claude",
    name: "Claude Code",
    var: "X",
    defaultfolder: "/h/.claude",
    accounts: 2,
    active: true,
};
const pro = { id: "pro", agent: "claude", name: "Pro" } as AccountInfo;

type Call = { command: string; data: any };
const calls: Call[] = [];
let answers: Record<string, any[]> = {};

function transport(command: string, data: any): Promise<any> {
    calls.push({ command, data });
    const next = answers[command]?.shift();
    return next instanceof Error ? Promise.reject(next) : Promise.resolve(next ?? null);
}

beforeEach(() => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    AgentAccounts.resetInstance();
    AccountsDialogs.resetInstance();
    calls.length = 0;
    answers = {};
    m.created = [];
    m.createFails = false;
    m.typed = [];
    m.toasts = [];
    setAccountsTransport(transport);
});

describe("a terminal that starts on an account (FR-ACCT-003)", () => {
    it("is a shell terminal carrying the meta wavesrv answers, which wavesrv reads again at each restart", async () => {
        answers[AccountTerminalCommand] = [{ meta: { "molten:account": { claude: "pro" } } }];
        openTerminalOnAccount(claude, pro);
        await vi.waitFor(() => expect(m.created).toHaveLength(1));
        expect(calls[0]).toEqual({ command: AccountTerminalCommand, data: { choices: { claude: "pro" } } });
        expect(m.created[0].meta).toEqual({ view: "term", controller: "shell", "molten:account": { claude: "pro" } });
        expect(m.typed).toEqual([]);
    });

    it("starts the agent in it when a command is given, once its shell runs", async () => {
        answers[AccountTerminalCommand] = [{ meta: { "molten:account": { claude: "pro" } } }];
        openTerminalOnAccount(claude, pro, "claude --continue");
        await vi.waitFor(() => expect(m.typed).toEqual([["b9", "claude --continue"]]));
    });

    it("says it with a toast when the account cannot be used, and opens nothing", async () => {
        answers[AccountTerminalCommand] = [new Error("This account no longer exists.")];
        openTerminalOnAccount(claude, pro);
        await vi.waitFor(() => expect(m.toasts).toHaveLength(1));
        expect(m.toasts[0]).toMatchObject({ kind: "error" });
        expect(m.toasts[0].title).toContain("That did not work");
        expect(m.created).toEqual([]);
    });
});

describe("a terminal reopened on another account (FR-ACCT-003)", () => {
    it("reopens at once when no agent works in it", async () => {
        answers[AccountReopenCommand] = [{ reopened: true }];
        reopenOnAccount("b1", claude, pro);
        await vi.waitFor(() => expect(calls).toHaveLength(1));
        expect(calls[0]).toEqual({
            command: AccountReopenCommand,
            data: { blockid: "b1", choices: { claude: "pro" }, confirmed: false },
        });
        expect(globalStore.get(AccountsDialogs.getInstance().reopenAtom)).toBeNull();
    });

    it("asks first when an agent works in it, as closing a pane does, and reopens on a yes", async () => {
        answers[AccountReopenCommand] = [
            { reopened: false, needsconfirm: true, agent: "claude", agentstate: "working" },
            { reopened: true },
        ];
        reopenOnAccount("b1", claude, pro);
        const model = AccountsDialogs.getInstance();
        await vi.waitFor(() => expect(globalStore.get(model.reopenAtom)).not.toBeNull());
        expect(globalStore.get(model.reopenAtom)).toMatchObject({ agentName: "Claude Code", accountName: "Pro" });
        expect(calls).toHaveLength(1);
        globalStore.get(model.reopenAtom).answer(true);
        await vi.waitFor(() => expect(calls).toHaveLength(2));
        expect(calls[1].data).toEqual({ blockid: "b1", choices: { claude: "pro" }, confirmed: true });
        expect(globalStore.get(model.reopenAtom)).toBeNull();
    });

    it("changes nothing on a no", async () => {
        answers[AccountReopenCommand] = [{ reopened: false, needsconfirm: true }, { reopened: true }];
        reopenOnAccount("b1", claude, pro);
        const model = AccountsDialogs.getInstance();
        await vi.waitFor(() => expect(globalStore.get(model.reopenAtom)).not.toBeNull());
        globalStore.get(model.reopenAtom).answer(false);
        await vi.waitFor(() => expect(globalStore.get(model.reopenAtom)).toBeNull());
        expect(calls).toHaveLength(1);
        expect(m.toasts).toEqual([]);
    });

    it("says it with a toast when the reopening is refused", async () => {
        answers[AccountReopenCommand] = [new Error("This terminal is gone.")];
        reopenOnAccount("b1", claude, pro);
        await vi.waitFor(() => expect(m.toasts).toHaveLength(1));
    });
});

describe("the form that adds an account, as a dialog", () => {
    it("is asked for an agent, with the workspace that takes the account, and closes", () => {
        const model = AccountsDialogs.getInstance();
        openAddAccount("claude", "w1");
        expect(globalStore.get(model.addAtom)).toEqual({ agent: "claude", workspaceId: "w1" });
        closeAddAccount();
        expect(globalStore.get(model.addAtom)).toBeNull();
    });
});
