// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The windows' side of the agent accounts (#2688): one list read from wavesrv's route, every write one call to it, and a
// fresh read after each write so every surface shows what it did.

import { globalStore } from "@/app/store/jotaiStore";
import { PrimitiveAtom } from "jotai";
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
    settings: null as any,
}));

vi.mock("@/app/store/global", async () => {
    const { atom: makeAtom } = await import("jotai");
    m.settings = makeAtom(null);
    return { getSettingsKeyAtom: () => m.settings };
});
vi.mock("@/app/store/wshrpcutil", () => ({
    TabRpcClient: { wshRpcCall: () => Promise.reject(new Error("no backend")) },
}));
vi.mock("@/util/util", () => ({
    fireAndForget: (f: () => Promise<void>) => {
        void f();
    },
}));

import {
    AccountAddCommand,
    AccountBindCommand,
    AccountPaneCommand,
    AccountRemoveCommand,
    AccountRenameCommand,
    AccountReopenCommand,
    AccountsListCommand,
    AccountTerminalCommand,
    AgentAccountsRoute,
} from "./agent-accounts-model";
import { AgentAccounts, callAccounts, setAccountsTransport } from "./agent-accounts-store";

type Call = { command: string; data: any };

const calls: Call[] = [];
let answers: Record<string, any> = {};
let listFails = false;
let listSequence: any[] = [];

function transport(command: string, data: any): Promise<any> {
    calls.push({ command, data });
    if (command === AccountsListCommand) {
        if (listFails) {
            return Promise.reject(new Error("down"));
        }
        return Promise.resolve(listSequence.length > 1 ? listSequence.shift() : listSequence[0]);
    }
    const answer = answers[command];
    return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer);
}

const claude = {
    id: "claude",
    name: "Claude Code",
    var: "CLAUDE_CONFIG_DIR",
    defaultfolder: "/h/.claude",
    accounts: 1,
    active: false,
};
const perso = {
    id: "perso",
    agent: "claude",
    agentname: "Claude Code",
    name: "Perso",
    folder: "",
    var: "X",
    defaultfolder: true,
    state: "signedin",
    usedby: {},
};

const listCalls = () => calls.filter((c) => c.command === AccountsListCommand).length;

async function idle() {
    await vi.waitFor(() => expect(AgentAccounts.getInstance().inFlight).toBeNull());
}

beforeEach(() => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    AgentAccounts.resetInstance();
    calls.length = 0;
    answers = {};
    listFails = false;
    listSequence = [{ agents: [claude], accounts: [perso] }];
    globalStore.set(m.settings as PrimitiveAtom<any>, null);
    setAccountsTransport(transport);
});

describe("the list of accounts", () => {
    it("is read from the route and held with what the surfaces need", async () => {
        const model = AgentAccounts.getInstance();
        await model.load();
        expect(globalStore.get(model.listAtom)).toEqual({
            agents: [claude],
            accounts: [perso],
            ignored: [],
            unreadable: false,
            credentialvars: [],
        });
        expect(globalStore.get(model.loadedAtom)).toBe(true);
        expect(AgentAccountsRoute).toBe("molten:agentaccounts");
    });

    it("keeps what it had when the read fails, and says it is not loaded", async () => {
        listFails = true;
        const model = AgentAccounts.getInstance();
        await model.load();
        expect(globalStore.get(model.loadedAtom)).toBe(false);
        expect(globalStore.get(model.listAtom).accounts).toEqual([]);
        listFails = false;
        await model.load();
        expect(globalStore.get(model.listAtom).accounts).toEqual([perso]);
        listFails = true;
        await model.load();
        expect(globalStore.get(model.listAtom).accounts).toEqual([perso]);
    });

    it("tolerates an answer with no list", async () => {
        listSequence = [null];
        const model = AgentAccounts.getInstance();
        await model.load();
        expect(globalStore.get(model.listAtom)).toMatchObject({ agents: [], accounts: [] });
    });

    it("reads once for the surfaces that only need it loaded", async () => {
        const model = AgentAccounts.getInstance();
        await model.ensureLoaded();
        await model.ensureLoaded();
        expect(listCalls()).toBe(1);
    });

    it("runs one read at a time, and reads again once if one was asked while it ran", async () => {
        const model = AgentAccounts.getInstance();
        const first = model.load();
        void model.load();
        void model.load();
        await first;
        await idle();
        await vi.waitFor(() => expect(listCalls()).toBe(2));
    });

    it("follows the setting: a hand edit, or another window, reads the list again", async () => {
        const model = AgentAccounts.getInstance();
        await model.load();
        expect(listCalls()).toBe(1);
        globalStore.set(m.settings as PrimitiveAtom<any>, [{ id: "x" }]);
        await vi.waitFor(() => expect(listCalls()).toBe(2));
    });
});

describe("the writes", () => {
    it("adds an account with the request as it is, then reads the list again", async () => {
        answers[AccountAddCommand] = { account: perso };
        const model = AgentAccounts.getInstance();
        const req = { agent: "claude", name: "Pro", defaultname: "Perso", restrict: true };
        const rtn = await model.add(req);
        expect(rtn).toEqual({ account: perso });
        expect(calls.map((c) => c.command)).toEqual([AccountAddCommand, AccountsListCommand]);
        expect(calls[0].data).toEqual(req);
    });

    it("reads the list again even when the write is refused, and passes the refusal on", async () => {
        answers[AccountAddCommand] = new Error("name taken");
        const model = AgentAccounts.getInstance();
        await expect(model.add({ agent: "claude", name: "Pro" })).rejects.toThrow("name taken");
        expect(calls.map((c) => c.command)).toEqual([AccountAddCommand, AccountsListCommand]);
    });

    it("renames by id", async () => {
        await AgentAccounts.getInstance().rename("pro", "Work");
        expect(calls[0]).toEqual({ command: AccountRenameCommand, data: { id: "pro", name: "Work" } });
    });

    it("removes with a replacement only when one is named", async () => {
        answers[AccountRemoveCommand] = { removed: true };
        const model = AgentAccounts.getInstance();
        await model.remove("pro");
        await model.remove("pro", "inherit");
        const removes = calls.filter((c) => c.command === AccountRemoveCommand);
        expect(removes[0].data).toEqual({ id: "pro" });
        expect(removes[1].data).toEqual({ id: "pro", replacement: "inherit" });
    });

    it("binds a workspace or a context, one scope at a time", async () => {
        answers[AccountBindCommand] = { paneskept: 2 };
        const model = AgentAccounts.getInstance();
        expect(await model.bindWorkspace("w1", "claude", "pro")).toEqual({ paneskept: 2 });
        await model.bindContext("c1", "claude", "");
        const binds = calls.filter((c) => c.command === AccountBindCommand);
        expect(binds[0].data).toEqual({ workspaceid: "w1", agent: "claude", value: "pro" });
        expect(binds[1].data).toEqual({ contextid: "c1", agent: "claude", value: "" });
    });
});

describe("the terminals", () => {
    it("asks for the meta a terminal is created with, and has none when the route says none", async () => {
        answers[AccountTerminalCommand] = { meta: { "molten:account": { claude: "pro" } } };
        const model = AgentAccounts.getInstance();
        expect(await model.terminalMeta({ claude: "pro" })).toEqual({ "molten:account": { claude: "pro" } });
        expect(calls[0]).toEqual({ command: AccountTerminalCommand, data: { choices: { claude: "pro" } } });
        answers[AccountTerminalCommand] = null;
        expect(await model.terminalMeta({ claude: "pro" })).toEqual({});
    });

    it("reopens a terminal, and sends the confirmation only when it was given", async () => {
        answers[AccountReopenCommand] = { reopened: true };
        const model = AgentAccounts.getInstance();
        await model.reopen("b1", { claude: "pro" });
        await model.reopen("b1", { claude: "pro" }, true);
        expect(calls.map((c) => c.data)).toEqual([
            { blockid: "b1", choices: { claude: "pro" }, confirmed: false },
            { blockid: "b1", choices: { claude: "pro" }, confirmed: true },
        ]);
        expect(calls[0].command).toBe(AccountReopenCommand);
    });

    it("asks the account a pane's agent runs on", async () => {
        answers[AccountPaneCommand] = { blockid: "b1", agent: "claude", accountid: "pro" };
        expect(await AgentAccounts.getInstance().pane("b1")).toEqual({
            blockid: "b1",
            agent: "claude",
            accountid: "pro",
        });
        expect(calls[0]).toEqual({ command: AccountPaneCommand, data: { blockid: "b1" } });
    });
});

describe("the transport", () => {
    it("goes to wavesrv's route unless a stand-in is given, which a null takes away", async () => {
        setAccountsTransport(null);
        await expect(callAccounts(AccountsListCommand)).rejects.toThrow("no backend");
        setAccountsTransport(transport);
        listSequence = [{ agents: [], accounts: [] }];
        await expect(callAccounts(AccountsListCommand)).resolves.toBeDefined();
    });
});
