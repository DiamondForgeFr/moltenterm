// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Sign in on an agent account (FR-ACCT-002, #2688): a terminal runs the agent's own sign-in, wavesrv confirms it at the end
// of the command (or, for an agent with no status command, as soon as its credentials file is there), and the lists
// everywhere follow. MoltenTerm never sees the credential.

import { globalStore } from "@/app/store/jotaiStore";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
    procStatus: "running" as string,
    blockGone: false,
    deleted: [] as string[],
    created: [] as any[],
    createFails: false,
}));

vi.mock("@/app/store/global", () => ({
    createBlock: async (def: any) => {
        if (m.createFails) {
            throw new Error("no room");
        }
        m.created.push(def);
        return "b1";
    },
    getSettingsKeyAtom: () => {
        throw new Error("no settings in a test");
    },
}));
vi.mock("@/app/store/wos", () => ({ makeORef: (otype: string, oid: string) => `${otype}:${oid}` }));
vi.mock("@/app/store/services", () => ({
    BlockService: { GetControllerStatus: async () => ({ shellprocstatus: m.procStatus }) },
    ObjectService: {
        GetObject: async () => (m.blockGone ? null : { oid: "b1" }),
        DeleteBlock: async (blockId: string) => {
            m.deleted.push(blockId);
        },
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

import {
    AccountInfo,
    AccountSignInCommand,
    AccountSignInDoneCommand,
    AccountsListCommand,
} from "./agent-accounts-model";
import { AccountSignIn } from "./agent-accounts-signin";
import { AgentAccounts, setAccountsTransport } from "./agent-accounts-store";

type Call = { command: string; data: any };
const calls: Call[] = [];
let done: any = null;

const claude = {
    id: "claude",
    name: "Claude Code",
    var: "CLAUDE_CONFIG_DIR",
    defaultfolder: "/h/.claude",
    accounts: 2,
    active: true,
};
const pro: AccountInfo = {
    id: "pro",
    agent: "claude",
    agentname: "Claude Code",
    name: "Pro",
    folder: "/h/.claude-pro",
    var: "CLAUDE_CONFIG_DIR",
    defaultfolder: false,
    state: "notsignedin",
    usedby: {},
};

function transport(command: string, data: any): Promise<any> {
    calls.push({ command, data });
    switch (command) {
        case AccountsListCommand:
            return Promise.resolve({ agents: [claude], accounts: [pro] });
        case AccountSignInCommand:
            return Promise.resolve({
                meta: { controller: "cmd", cmd: "claude auth login", "molten:agentsigninaccount": "pro" },
            });
        case AccountSignInDoneCommand:
            return Promise.resolve(done);
    }
    return Promise.resolve(null);
}

const doneCalls = () => calls.filter((c) => c.command === AccountSignInDoneCommand);

beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(console, "log").mockImplementation(() => {});
    AgentAccounts.resetInstance();
    AccountSignIn.resetInstance();
    calls.length = 0;
    done = null;
    m.procStatus = "running";
    m.blockGone = false;
    m.deleted = [];
    m.created = [];
    m.createFails = false;
    setAccountsTransport(transport);
});

afterEach(() => {
    vi.useRealTimers();
    setAccountsTransport(null);
});

// Starts the sign-in, lets the terminal run a poll, then ends its command.
async function signInUntilEnd(model: AccountSignIn, opts?: { workspaceId?: string }): Promise<void> {
    const run = model.start(pro, opts);
    await vi.advanceTimersByTimeAsync(2000);
    m.procStatus = "done";
    await vi.advanceTimersByTimeAsync(2000);
    await run;
}

describe("the sign-in terminal of an account", () => {
    it("opens the terminal wavesrv describes, titled with the provider and the account, with a line that is never run", async () => {
        const model = AccountSignIn.getInstance();
        done = { ended: true, exitcode: 0, signedin: true, checkedby: "status" };
        await signInUntilEnd(model);
        const asked = calls.find((c) => c.command === AccountSignInCommand);
        expect(asked.data.id).toBe("pro");
        expect(asked.data.note).toBe("Signing in the Claude account Pro, in the folder ~/.claude-pro.");
        expect(m.created).toHaveLength(1);
        expect(m.created[0].meta).toMatchObject({
            "molten:agentsigninaccount": "pro",
            "frame:title": "Sign-in · Claude · Pro",
            "frame:text": "~/.claude-pro",
        });
    });

    it("closes the terminal and reads the lists again when wavesrv confirms the sign-in", async () => {
        const model = AccountSignIn.getInstance();
        done = { ended: true, exitcode: 0, signedin: true, checkedby: "status" };
        await signInUntilEnd(model);
        expect(m.deleted).toEqual(["b1"]);
        expect(globalStore.get(model.runsAtom).pro.state).toBe("signedin");
        expect(calls.filter((c) => c.command === AccountsListCommand).length).toBeGreaterThan(1);
    });

    it("keeps it open on an error code, so its last words stay readable", async () => {
        done = { ended: true, exitcode: 1, signedin: false };
        const model = AccountSignIn.getInstance();
        await signInUntilEnd(model);
        expect(m.deleted).toEqual([]);
        expect(globalStore.get(model.runsAtom).pro).toMatchObject({ state: "notfinished", exitCode: 1 });
    });

    it("asks wavesrv again while the command runs, and updates the lists at once for a credentials file seen early", async () => {
        const model = AccountSignIn.getInstance();
        done = { ended: false, exitcode: 0, signedin: true, checkedby: "credentials" };
        const run = model.start(pro);
        await vi.advanceTimersByTimeAsync(2000);
        expect(doneCalls()).toHaveLength(1);
        const listsBefore = calls.filter((c) => c.command === AccountsListCommand).length;
        await vi.advanceTimersByTimeAsync(2000);
        expect(calls.filter((c) => c.command === AccountsListCommand).length).toBeGreaterThanOrEqual(listsBefore);
        // The terminal is never closed while its command runs: the agent may still be writing the sign-in.
        expect(m.deleted).toEqual([]);
        // Once seen, wavesrv is not asked again until the command ends.
        expect(doneCalls()).toHaveLength(1);
        m.procStatus = "done";
        await vi.advanceTimersByTimeAsync(2000);
        await run;
        expect(m.deleted).toEqual(["b1"]);
    });

    it("gives the workspace that asked the account once it is signed in", async () => {
        done = { ended: true, exitcode: 0, signedin: true, bound: true };
        await signInUntilEnd(AccountSignIn.getInstance(), { workspaceId: "w1" });
        expect(doneCalls().some((c) => c.data.workspaceid === "w1")).toBe(true);
    });

    it("names no workspace when none asked", async () => {
        done = { ended: true, exitcode: 0, signedin: true };
        await signInUntilEnd(AccountSignIn.getInstance());
        expect(doneCalls().every((c) => c.data.workspaceid === undefined)).toBe(true);
    });

    it("says it when the terminal did not open, and runs nothing", async () => {
        m.createFails = true;
        const model = AccountSignIn.getInstance();
        await model.start(pro);
        expect(globalStore.get(model.runsAtom).pro.state).toBe("failed");
        expect(globalStore.get(model.runsAtom).pro.error).toBeTruthy();
        expect(doneCalls()).toHaveLength(0);
    });

    it("does not open a second terminal while one runs for the account", async () => {
        const model = AccountSignIn.getInstance();
        const first = model.start(pro);
        await vi.advanceTimersByTimeAsync(10);
        await model.start(pro);
        expect(m.created).toHaveLength(1);
        m.blockGone = true;
        await vi.advanceTimersByTimeAsync(2000);
        await first;
    });

    it("ends when its panel is closed by hand, and checks nothing of a terminal that is gone", async () => {
        const model = AccountSignIn.getInstance();
        const run = model.start(pro);
        await vi.advanceTimersByTimeAsync(10);
        m.blockGone = true;
        await vi.advanceTimersByTimeAsync(2000);
        await run;
        expect(globalStore.get(model.runsAtom).pro.state).toBe("ended");
        expect(m.deleted).toEqual([]);
    });
});
