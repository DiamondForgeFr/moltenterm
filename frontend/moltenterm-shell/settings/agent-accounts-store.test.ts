// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The windows' side of the agent accounts (#2688): one list read from wavesrv's route, every write one call to it, and a
// fresh read after each write so every surface shows what it did.

import { globalStore } from "@/app/store/jotaiStore";
import { PrimitiveAtom } from "jotai";
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
    settings: null as any,
    store: null as any,
}));

vi.mock("@/app/store/global", async () => {
    const { atom: makeAtom } = await import("jotai");
    m.settings = makeAtom(null);
    return { getSettingsKeyAtom: () => m.settings };
});
// The hooks are called as plain functions, as a surface that mounts calls them: an effect runs at once, and an atom is read
// from the window's store.
vi.mock("react", async (original) => ({
    ...(await original<typeof import("react")>()),
    useEffect: (effect: () => void) => {
        effect();
    },
}));
vi.mock("jotai", async (original) => {
    const actual = await original<typeof import("jotai")>();
    return { ...actual, useAtomValue: (a: any) => m.store.get(a) };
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
    AccountIdentityCommand,
    AccountPaneCommand,
    AccountRemoveCommand,
    AccountRenameCommand,
    AccountReopenCommand,
    AccountsListCommand,
    AccountTerminalCommand,
    AgentAccountsRoute,
} from "./agent-accounts-model";
import {
    AgentAccounts,
    callAccounts,
    setAccountsTransport,
    settingHasMultiAccount,
    useAccountsActive,
    useAgentAccounts,
} from "./agent-accounts-store";

m.store = globalStore;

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
    color: "1",
    label: "P",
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

const entry = (id: string, agent: string) => ({ id, agent, name: id, folder: "" });
const twoClaude = () => [entry("perso", "claude"), entry("pro", "claude")];

// A window opens: its own store of accounts, then the headers of its panes and its + menu mount, each asking for the list
// as a surface that only needs it loaded.
function openWindow(headers: number) {
    AgentAccounts.resetInstance();
    for (let i = 0; i < headers; i++) {
        if (useAccountsActive()) {
            useAgentAccounts();
        }
    }
    useAgentAccounts();
}

// Every read the surfaces started has ended.
async function settled() {
    await vi.waitFor(() => expect(AgentAccounts.getInstance().inFlight).toBeNull());
    await Promise.resolve();
    await vi.waitFor(() => expect(AgentAccounts.getInstance().inFlight).toBeNull());
}

describe("when the list is read (#2702)", () => {
    it.each([
        ["no setting", null],
        ["an empty list", []],
        ["one account per agent", [entry("perso", "claude"), entry("cpro", "codex")]],
    ])("with %s, opening windows asks for no list", async (_name, setting) => {
        globalStore.set(m.settings as PrimitiveAtom<any>, setting);
        for (let w = 0; w < 4; w++) {
            openWindow(6);
            expect(useAccountsActive()).toBe(false);
        }
        await settled();
        expect(listCalls()).toBe(0);
    });

    it("with an agent of two accounts, the headers that mount together cause one read", async () => {
        globalStore.set(m.settings as PrimitiveAtom<any>, twoClaude());
        openWindow(8);
        expect(useAccountsActive()).toBe(true);
        await settled();
        expect(listCalls()).toBe(1);
        expect(globalStore.get(AgentAccounts.getInstance().listAtom).accounts).toEqual([perso]);
        // A header that mounts later finds the list held.
        useAgentAccounts();
        await settled();
        expect(listCalls()).toBe(1);
    });

    it("a settings reload that leaves the accounts as they were reads nothing, and a change reads once", async () => {
        globalStore.set(m.settings as PrimitiveAtom<any>, twoClaude());
        openWindow(3);
        await settled();
        expect(listCalls()).toBe(1);
        globalStore.set(m.settings as PrimitiveAtom<any>, twoClaude());
        globalStore.set(m.settings as PrimitiveAtom<any>, structuredClone(twoClaude()));
        await settled();
        expect(listCalls()).toBe(1);
        globalStore.set(m.settings as PrimitiveAtom<any>, [...twoClaude(), entry("cpro", "codex")]);
        await vi.waitFor(() => expect(listCalls()).toBe(2));
        await settled();
        expect(listCalls()).toBe(2);
    });

    it("a change of the setting before any surface asked for the list reads nothing", async () => {
        AgentAccounts.getInstance();
        globalStore.set(m.settings as PrimitiveAtom<any>, [entry("perso", "claude")]);
        await settled();
        expect(listCalls()).toBe(0);
    });

    it("an accounts screen reads the list when it opens, whatever the setting holds", async () => {
        AgentAccounts.getInstance();
        useAgentAccounts({ refresh: true });
        await settled();
        expect(listCalls()).toBe(1);
        useAgentAccounts({ refresh: true });
        await settled();
        expect(listCalls()).toBe(2);
    });

    it("ensureLoaded waits for the read in flight instead of queuing another", async () => {
        const model = AgentAccounts.getInstance();
        const first = model.load();
        await Promise.all([model.ensureLoaded(), model.ensureLoaded(), first]);
        await settled();
        expect(listCalls()).toBe(1);
        expect(globalStore.get(model.loadedAtom)).toBe(true);
    });

    it("after a failed read, the surfaces wait before they ask again, longer each time, and a success resets it", async () => {
        let clock = 1000;
        const model = AgentAccounts.getInstance();
        model.now = () => clock;
        listFails = true;
        await model.ensureLoaded();
        expect(listCalls()).toBe(1);
        for (let i = 0; i < 5; i++) {
            await model.ensureLoaded();
        }
        expect(listCalls()).toBe(1);
        clock += 2000;
        await model.ensureLoaded();
        expect(listCalls()).toBe(2);
        clock += 2000;
        await model.ensureLoaded();
        expect(listCalls()).toBe(2);
        clock += 2000;
        await model.ensureLoaded();
        expect(listCalls()).toBe(3);
        // An explicit read (an accounts screen, a write) does not wait.
        await model.load();
        expect(listCalls()).toBe(4);
        listFails = false;
        clock += 60000;
        await model.ensureLoaded();
        expect(listCalls()).toBe(5);
        expect(globalStore.get(model.loadedAtom)).toBe(true);
        expect(model.retryAt).toBe(0);
    });
});

describe("whether the setting gives an agent two accounts", () => {
    it.each([
        [null, false],
        ["not a list", false],
        [[], false],
        [[entry("a", "claude")], false],
        [[entry("a", "claude"), entry("b", "codex")], false],
        [[entry("a", "claude"), { id: "b" }, null], false],
        [[entry("a", "claude"), entry("b", "claude")], true],
        [[entry("a", "codex"), entry("b", "claude"), entry("c", "codex")], true],
    ])("%j → %s", (setting, want) => {
        expect(settingHasMultiAccount(setting)).toBe(want);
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

    it("sets the identity of an account by id, with an empty icon when it has none, then reads the list again (FR-ACCT-015)", async () => {
        answers[AccountIdentityCommand] = { ...perso, color: "3", label: "PRO" };
        const model = AgentAccounts.getInstance();
        await model.setIdentity({ id: "perso", color: "3", label: "PRO" });
        await model.setIdentity({ id: "perso", color: "4", label: "P", icon: "star" });
        const writes = calls.filter((c) => c.command === AccountIdentityCommand);
        expect(writes[0].data).toEqual({ id: "perso", color: "3", label: "PRO", icon: "" });
        expect(writes[1].data).toEqual({ id: "perso", color: "4", label: "P", icon: "star" });
        expect(calls.map((c) => c.command)).toEqual([
            AccountIdentityCommand,
            AccountsListCommand,
            AccountIdentityCommand,
            AccountsListCommand,
        ]);
    });

    it("passes the refusal of an identity on, and still reads the list again", async () => {
        answers[AccountIdentityCommand] = new Error("accounts.badLabel");
        await expect(
            AgentAccounts.getInstance().setIdentity({ id: "perso", color: "1", label: "TOOLONG" })
        ).rejects.toThrow("accounts.badLabel");
        expect(calls.map((c) => c.command)).toEqual([AccountIdentityCommand, AccountsListCommand]);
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
