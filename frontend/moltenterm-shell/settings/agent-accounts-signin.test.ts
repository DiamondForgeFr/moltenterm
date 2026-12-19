// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Sign in on an agent account (FR-ACCT-002, #2688, #2904): the terminal that runs the agent's own sign-in, and the browser
// pane its page loads in, are two hidden blocks of the tab that the sign-in sheet hosts. wavesrv confirms the sign-in at the
// end of the command (or, for an agent with no status command, as soon as its credentials file is there), and the lists
// everywhere follow. MoltenTerm never sees the credential. No wall clock is read: the timers are the test's.

import { globalStore } from "@/app/store/jotaiStore";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
    procStatus: "running" as string,
    blockGone: false,
    deleted: [] as string[],
    created: [] as any[],
    createFails: false,
    metas: [] as { oref: string; meta: any }[],
    tabBlocks: [] as string[],
    blocks: {} as Record<string, any>,
    lines: [] as string[],
    // Blocks the test makes show up in the tab as they are created, and the kind of block whose creation is held until the
    // test lets it return: the block exists, the window does not know its id yet.
    register: false,
    holdOn: null as string,
    hold: null as Promise<void>,
    // The next read of the tab waits for this, then lists the blocks the tab holds by then.
    holdTab: null as Promise<void>,
}));

vi.mock("@/app/store/global", async () => {
    const { atom } = await import("jotai");
    return {
        atoms: { staticTabId: atom("tab1") },
        getBlockComponentModel: () => ({
            viewModel: {
                termRef: {
                    current: {
                        terminal: {
                            buffer: {
                                active: {
                                    get length() {
                                        return m.lines.length;
                                    },
                                    getLine: (i: number) => ({
                                        isWrapped: false,
                                        translateToString: () => m.lines[i],
                                    }),
                                },
                            },
                        },
                    },
                },
            },
        }),
    };
});
vi.mock("@/app/store/wos", () => ({ makeORef: (otype: string, oid: string) => `${otype}:${oid}` }));
vi.mock("@/app/store/services", () => ({
    BlockService: { GetControllerStatus: async () => ({ shellprocstatus: m.procStatus }) },
    ObjectService: {
        CreateBlock: async (def: any, rtopts: any) => {
            if (m.createFails) {
                throw new Error("no room");
            }
            m.created.push({ def, rtopts });
            const n = m.created.length;
            if (!m.register) {
                return n % 2 === 1 ? `term${n}` : `pane${n}`;
            }
            const kind = def.meta.view === "molten-browser" ? "pane" : "term";
            const id = `${kind}${n}`;
            m.blocks[id] = { meta: def.meta };
            m.tabBlocks.push(id);
            if (m.holdOn === kind) {
                await m.hold;
            }
            return id;
        },
        GetObject: async (oref: string) => {
            if (oref === "tab:tab1") {
                const held = m.holdTab;
                m.holdTab = null;
                if (held != null) {
                    await held;
                }
                return { blockids: m.tabBlocks };
            }
            const id = oref.replace("block:", "");
            if (m.blocks[id] != null) {
                return m.blocks[id];
            }
            return m.blockGone && id.startsWith("term") ? null : { oid: id };
        },
        DeleteBlock: async (blockId: string) => {
            m.deleted.push(blockId);
        },
    },
}));
vi.mock("@/app/store/wshclientapi", () => ({
    RpcApi: {
        SetMetaCommand: async (_client: unknown, data: { oref: string; meta: any }) => {
            m.metas.push(data);
        },
    },
}));
vi.mock("@/app/store/wshrpcutil", () => ({ TabRpcClient: {} }));
// The scheduler of the view's activity is stood in for by timers of the test, so fake time drives the code watcher.
vi.mock("../tab-activity", () => ({
    TabActivity: {
        getInstance: () => ({
            every: (policy: { active: number }, run: () => void) => {
                const timer = setInterval(run, policy.active);
                return () => clearInterval(timer);
            },
        }),
    },
    whileShown: (ms: number) => ({ active: ms }),
}));
vi.mock("@/util/util", () => ({
    fireAndForget: (f: () => Promise<void>) => {
        void f();
    },
}));

import {
    AccountInfo,
    AccountSignInCancelCommand,
    AccountSignInCommand,
    AccountSignInDoneCommand,
    AccountsListCommand,
} from "./agent-accounts-model";
import { AccountSignIn } from "./agent-accounts-signin";
import { AgentAccounts, setAccountsTransport } from "./agent-accounts-store";

type Call = { command: string; data: any };
const calls: Call[] = [];
let done: any = null;
let procedure: any = { kind: "command", opens: "browser", command: "claude auth login" };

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
    color: "1",
    label: "P",
    state: "notsignedin",
    usedby: {},
};
const work: AccountInfo = { ...pro, id: "work", name: "Work", folder: "/h/.claude-work" };

function transport(command: string, data: any): Promise<any> {
    calls.push({ command, data });
    switch (command) {
        case AccountsListCommand:
            return Promise.resolve({ agents: [claude], accounts: [pro, work] });
        case AccountSignInCommand:
            return Promise.resolve({
                meta: { controller: "cmd", cmd: "claude auth login", "molten:agentsigninaccount": data.id },
                procedure,
            });
        case AccountSignInDoneCommand:
            return Promise.resolve(done);
    }
    return Promise.resolve(null);
}

const doneCalls = () => calls.filter((c) => c.command === AccountSignInDoneCommand);
const cancelCalls = () => calls.filter((c) => c.command === AccountSignInCancelCommand);

beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(console, "log").mockImplementation(() => {});
    AgentAccounts.resetInstance();
    AccountSignIn.resetInstance();
    calls.length = 0;
    done = null;
    procedure = { kind: "command", opens: "browser", command: "claude auth login" };
    m.procStatus = "running";
    m.blockGone = false;
    m.deleted = [];
    m.created = [];
    m.createFails = false;
    m.metas = [];
    m.tabBlocks = [];
    m.blocks = {};
    m.lines = [];
    m.register = false;
    m.holdOn = null;
    m.hold = null;
    m.holdTab = null;
    setAccountsTransport(transport);
});

afterEach(() => {
    AccountSignIn.resetInstance();
    vi.useRealTimers();
    setAccountsTransport(null);
});

// Starts the sign-in and lets the sheet's first poll run. The run is boxed: an async function returning it would wait for it.
async function startAndPoll(model: AccountSignIn, opts?: { workspaceId?: string }): Promise<{ run: Promise<void> }> {
    const run = model.start(pro, opts);
    await vi.advanceTimersByTimeAsync(2000);
    return { run };
}

// Starts the sign-in, lets the terminal run a poll, then ends its command.
async function signInUntilEnd(model: AccountSignIn, opts?: { workspaceId?: string }): Promise<void> {
    const run = model.start(pro, opts);
    await vi.advanceTimersByTimeAsync(2000);
    m.procStatus = "done";
    await vi.advanceTimersByTimeAsync(2000);
    await run;
}

describe("the blocks of an account's sign-in sheet", () => {
    it("opens the terminal wavesrv describes and the pane of its page, both hidden, titled with the provider and the account", async () => {
        const model = AccountSignIn.getInstance();
        done = { ended: true, exitcode: 0, signedin: true, checkedby: "status" };
        await signInUntilEnd(model);
        const asked = calls.find((c) => c.command === AccountSignInCommand);
        expect(asked.data.id).toBe("pro");
        expect(asked.data.note).toBe("Signing in the Claude account Pro, in the folder ~/.claude-pro.");
        expect(m.created).toHaveLength(2);
        expect(m.created[0].def.meta).toMatchObject({
            "molten:agentsigninaccount": "pro",
            "frame:title": "Sign in · Claude · Pro",
            "frame:text": "~/.claude-pro",
            "molten:hidden": true,
        });
        expect(m.created[1].def.meta).toMatchObject({
            view: "molten-browser",
            "molten:hidden": true,
            "molten:browser:signinsheet": "term1",
        });
    });

    it("pairs the terminal with its pane, so only the account's terminal sends its pane a page", async () => {
        const model = AccountSignIn.getInstance();
        const run = model.start(pro);
        await vi.advanceTimersByTimeAsync(10);
        const sheet = model.sheet("pro");
        expect(sheet.terminalId).toBe("term1");
        expect(m.metas).toContainEqual({
            oref: "block:term1",
            meta: { "molten:agentsigninpane": sheet.paneId },
        });
        m.blockGone = true;
        await vi.advanceTimersByTimeAsync(2000);
        await run;
    });

    it("adds nothing to the layout: the blocks are made by the object service, never by a layout node", async () => {
        const model = AccountSignIn.getInstance();
        const run = model.start(pro);
        await vi.advanceTimersByTimeAsync(10);
        expect(m.created.every((c) => c.def.meta["molten:hidden"] === true)).toBe(true);
        m.blockGone = true;
        await vi.advanceTimersByTimeAsync(2000);
        await run;
    });

    it("keeps the sheet open on its terminal while it runs, with the procedure of the agent's catalog", async () => {
        const model = AccountSignIn.getInstance();
        procedure = { kind: "slash", opens: "device", slash: "/login", command: "kimi" };
        const { run } = await startAndPoll(model);
        expect(model.sheet("pro")).toMatchObject({
            accountId: "pro",
            agentName: "Claude Code",
            folder: "~/.claude-pro",
            procedure: { kind: "slash", opens: "device", slash: "/login" },
            shown: true,
            termOpen: null,
            confirming: false,
        });
        expect(globalStore.get(model.runsAtom).pro.state).toBe("running");
        m.blockGone = true;
        await vi.advanceTimersByTimeAsync(2000);
        await run;
    });
});

describe("where the sheet sits", () => {
    it("is a dialog when no Settings screen holds the dock", async () => {
        const model = AccountSignIn.getInstance();
        const { run } = await startAndPoll(model);
        expect(model.sheet("pro").placement).toBe("dialog");
        m.blockGone = true;
        await vi.advanceTimersByTimeAsync(2000);
        await run;
    });

    it("is docked beside Settings when a screen holds the dock", async () => {
        const model = AccountSignIn.getInstance();
        expect(model.claimDock("settings1")).toBe(true);
        const { run } = await startAndPoll(model);
        expect(model.sheet("pro").placement).toBe("docked");
        m.blockGone = true;
        await vi.advanceTimersByTimeAsync(2000);
        await run;
    });

    it("gives the dock to one screen at a time, so a terminal is never drawn twice", () => {
        const model = AccountSignIn.getInstance();
        expect(model.claimDock("settings1")).toBe(true);
        expect(model.claimDock("settings2")).toBe(false);
        model.releaseDock("settings2", "gone");
        expect(globalStore.get(model.dockAtom)).toBe("settings1");
    });

    it("becomes a dialog, still shown, when the window narrows", async () => {
        const model = AccountSignIn.getInstance();
        model.claimDock("settings1");
        const { run } = await startAndPoll(model);
        model.releaseDock("settings1", "narrow");
        expect(model.sheet("pro")).toMatchObject({ placement: "dialog", shown: true });
        m.blockGone = true;
        await vi.advanceTimersByTimeAsync(2000);
        await run;
    });

    it("is put away when Settings closes, and comes back with the dock", async () => {
        const model = AccountSignIn.getInstance();
        model.claimDock("settings1");
        const { run } = await startAndPoll(model);
        model.releaseDock("settings1", "gone");
        expect(model.sheet("pro")).toMatchObject({ placement: "dialog", shown: false });
        expect(globalStore.get(model.runsAtom).pro.state).toBe("running");
        model.claimDock("settings2");
        expect(model.sheet("pro")).toMatchObject({ placement: "docked", shown: true });
        m.blockGone = true;
        await vi.advanceTimersByTimeAsync(2000);
        await run;
    });

    it("ignores a screen that does not hold the dock when it leaves", async () => {
        const model = AccountSignIn.getInstance();
        model.claimDock("settings1");
        const { run } = await startAndPoll(model);
        model.releaseDock("settings2", "gone");
        expect(model.sheet("pro")).toMatchObject({ placement: "docked", shown: true });
        m.blockGone = true;
        await vi.advanceTimersByTimeAsync(2000);
        await run;
    });

    it("comes back where it can be seen when the row says Show", async () => {
        const model = AccountSignIn.getInstance();
        model.claimDock("settings1");
        const { run } = await startAndPoll(model);
        model.releaseDock("settings1", "gone");
        model.show("pro");
        expect(model.sheet("pro")).toMatchObject({ placement: "dialog", shown: true });
        m.blockGone = true;
        await vi.advanceTimersByTimeAsync(2000);
        await run;
    });
});

describe("how the sign-in ends", () => {
    it("closes the sheet, deletes both blocks and focuses the row when wavesrv confirms the sign-in", async () => {
        const model = AccountSignIn.getInstance();
        done = { ended: true, exitcode: 0, signedin: true, checkedby: "status" };
        await signInUntilEnd(model);
        expect(m.deleted).toEqual(["term1", "pane2"]);
        expect(model.sheet("pro")).toBeUndefined();
        expect(globalStore.get(model.runsAtom).pro.state).toBe("signedin");
        expect(globalStore.get(model.focusAtom)).toBe("pro");
        expect(calls.filter((c) => c.command === AccountsListCommand).length).toBeGreaterThan(1);
    });

    it("keeps the sheet open on an error code, so the terminal's last words stay readable", async () => {
        done = { ended: true, exitcode: 1, signedin: false };
        const model = AccountSignIn.getInstance();
        await signInUntilEnd(model);
        expect(m.deleted).toEqual([]);
        expect(model.sheet("pro")).toBeDefined();
        expect(globalStore.get(model.runsAtom).pro).toMatchObject({ state: "notfinished", exitCode: 1 });
        expect(globalStore.get(model.focusAtom)).toBeNull();
    });

    it("closes the sheet of an error on Close, and says nothing about it afterwards", async () => {
        done = { ended: true, exitcode: 1, signedin: false };
        const model = AccountSignIn.getInstance();
        await signInUntilEnd(model);
        model.requestClose("pro");
        await vi.advanceTimersByTimeAsync(10);
        expect(m.deleted).toEqual(["term1", "pane2"]);
        expect(model.sheet("pro")).toBeUndefined();
        expect(globalStore.get(model.runsAtom).pro).toBeUndefined();
        expect(cancelCalls()).toHaveLength(0);
    });

    it("starts the same sign-in again, in new blocks, on Try again", async () => {
        done = { ended: true, exitcode: 1, signedin: false };
        const model = AccountSignIn.getInstance();
        await signInUntilEnd(model);
        m.procStatus = "running";
        const again = model.retry("pro");
        await vi.advanceTimersByTimeAsync(10);
        expect(m.deleted).toEqual(["term1", "pane2"]);
        expect(m.created).toHaveLength(4);
        expect(globalStore.get(model.runsAtom).pro.state).toBe("running");
        expect(calls.filter((c) => c.command === AccountSignInCommand)).toHaveLength(2);
        m.blockGone = true;
        await vi.advanceTimersByTimeAsync(2000);
        await again;
    });

    it("asks wavesrv again while the command runs, and closes once a credentials file is seen twice", async () => {
        const model = AccountSignIn.getInstance();
        done = { ended: false, exitcode: 0, signedin: true, checkedby: "credentials" };
        const run = model.start(pro);
        await vi.advanceTimersByTimeAsync(2000);
        expect(doneCalls()).toHaveLength(1);
        // Seen once: the lists follow, the sheet stays, the agent may still be writing the sign-in.
        expect(m.deleted).toEqual([]);
        expect(model.sheet("pro")).toBeDefined();
        await vi.advanceTimersByTimeAsync(2000);
        await run;
        expect(m.deleted).toEqual(["term1", "pane2"]);
        expect(globalStore.get(model.runsAtom).pro.state).toBe("signedin");
        expect(globalStore.get(model.focusAtom)).toBe("pro");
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

    it("says it when the terminal did not open, closes what it opened, and runs nothing", async () => {
        m.createFails = true;
        const model = AccountSignIn.getInstance();
        await model.start(pro);
        expect(globalStore.get(model.runsAtom).pro.state).toBe("failed");
        expect(globalStore.get(model.runsAtom).pro.error).toBeTruthy();
        expect(model.sheet("pro")).toBeUndefined();
        expect(doneCalls()).toHaveLength(0);
        expect(cancelCalls()).toHaveLength(1);
    });

    it("does not open a second sheet while one runs for the account, and brings the one that runs into view", async () => {
        const model = AccountSignIn.getInstance();
        model.claimDock("settings1");
        const first = model.start(pro);
        await vi.advanceTimersByTimeAsync(10);
        model.releaseDock("settings1", "gone");
        await model.start(pro);
        expect(m.created).toHaveLength(2);
        expect(model.sheet("pro").shown).toBe(true);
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
        expect(model.sheet("pro")).toBeUndefined();
        expect(doneCalls()).toHaveLength(0);
    });
});

describe("closing a sign-in that runs", () => {
    it("asks before it stops anything, and goes on when the developer keeps signing in", async () => {
        const model = AccountSignIn.getInstance();
        const { run } = await startAndPoll(model);
        model.requestClose("pro");
        expect(model.sheet("pro").confirming).toBe(true);
        expect(m.deleted).toEqual([]);
        model.keepSigningIn("pro");
        expect(model.sheet("pro").confirming).toBe(false);
        expect(globalStore.get(model.runsAtom).pro.state).toBe("running");
        m.blockGone = true;
        await vi.advanceTimersByTimeAsync(2000);
        await run;
    });

    it("stops the agent on confirmation: the blocks go, wavesrv is told, and nothing is recorded", async () => {
        const model = AccountSignIn.getInstance();
        done = { ended: false, exitcode: 0, signedin: false };
        const { run } = await startAndPoll(model);
        const checked = doneCalls().length;
        model.requestClose("pro");
        await model.cancel("pro");
        await vi.advanceTimersByTimeAsync(2000);
        await run;
        expect(m.deleted).toEqual(["term1", "pane2"]);
        expect(cancelCalls()).toHaveLength(1);
        expect(cancelCalls()[0].data).toEqual({ id: "pro" });
        expect(model.sheet("pro")).toBeUndefined();
        expect(globalStore.get(model.runsAtom).pro).toBeUndefined();
        // Nothing follows the terminal any more.
        await vi.advanceTimersByTimeAsync(10000);
        expect(doneCalls()).toHaveLength(checked);
    });
});

describe("a device code in the terminal", () => {
    it("reads the code and its page from the terminal's last lines, for an agent that signs in that way", async () => {
        const model = AccountSignIn.getInstance();
        procedure = { kind: "slash", opens: "device", slash: "/login", command: "kimi" };
        const run = model.start(pro);
        await vi.advanceTimersByTimeAsync(10);
        expect(model.sheet("pro").code).toBeNull();
        m.lines = ["Open https://sign-in.example/device and enter the code", "", "  WDJB-MJHT"];
        await vi.advanceTimersByTimeAsync(500);
        expect(model.sheet("pro").code).toEqual({ code: "WDJB-MJHT", url: "https://sign-in.example/device" });
        m.blockGone = true;
        await vi.advanceTimersByTimeAsync(2000);
        await run;
    });

    it("reads nothing for an agent that opens a page by itself", async () => {
        const model = AccountSignIn.getInstance();
        const run = model.start(pro);
        await vi.advanceTimersByTimeAsync(10);
        m.lines = ["Open https://sign-in.example/device and enter the code", "WDJB-MJHT"];
        await vi.advanceTimersByTimeAsync(1000);
        expect(model.sheet("pro").code).toBeNull();
        m.blockGone = true;
        await vi.advanceTimersByTimeAsync(2000);
        await run;
    });
});

const staleBlocks = () => {
    m.tabBlocks = ["stale-term", "stale-pane", "someone-elses", "plain"];
    m.blocks = {
        "stale-term": { meta: { "molten:hidden": true, "molten:agentsigninaccount": "old" } },
        "stale-pane": { meta: { "molten:hidden": true, "molten:browser:signinsheet": "stale-term" } },
        "someone-elses": { meta: { "molten:hidden": true, view: "term" } },
        plain: { meta: { view: "term", "molten:agentsigninaccount": "old" } },
    };
};

describe("what a window reload leaves behind", () => {
    it("closes the hidden sign-in blocks no window follows, and tells wavesrv those accounts no longer sign in", async () => {
        const model = AccountSignIn.getInstance();
        await vi.advanceTimersByTimeAsync(0);
        staleBlocks();
        await model.sweep();
        expect(m.deleted).toEqual(["stale-term", "stale-pane"]);
        expect(cancelCalls().map((c) => c.data)).toEqual([{ id: "old" }]);
    });

    it("does it once when the model first loads, with no account excepted, and reads the list again", async () => {
        staleBlocks();
        AccountSignIn.getInstance();
        await vi.advanceTimersByTimeAsync(0);
        expect(m.deleted).toEqual(["stale-term", "stale-pane"]);
        expect(cancelCalls().map((c) => c.data)).toEqual([{ id: "old" }]);
        expect(calls.filter((c) => c.command === AccountsListCommand)).toHaveLength(1);
        AccountSignIn.getInstance();
        await vi.advanceTimersByTimeAsync(0);
        expect(m.deleted).toEqual(["stale-term", "stale-pane"]);
        expect(cancelCalls()).toHaveLength(1);
    });

    it("leaves the tab alone when it holds no sign-in", async () => {
        AccountSignIn.getInstance();
        await vi.advanceTimersByTimeAsync(0);
        expect(m.deleted).toEqual([]);
        expect(cancelCalls()).toHaveLength(0);
        expect(calls).toHaveLength(0);
    });

    // Both blocks of an account's sign-in exist before its sheet does: another sign-in that starts then must not take them
    // for blocks nobody follows.
    async function endBoth(first: Promise<void>, second: Promise<void>) {
        await vi.advanceTimersByTimeAsync(2000);
        m.procStatus = "done";
        await vi.advanceTimersByTimeAsync(2000);
        await Promise.all([first, second]);
    }

    it("keeps the blocks of two sign-ins started back to back", async () => {
        m.register = true;
        const model = AccountSignIn.getInstance();
        await vi.advanceTimersByTimeAsync(0);
        const first = model.start(pro);
        const second = model.start(work);
        await vi.advanceTimersByTimeAsync(10);
        expect(m.created).toHaveLength(4);
        expect(m.deleted).toEqual([]);
        for (const id of ["pro", "work"]) {
            expect(model.sheet(id)?.terminalId).toMatch(/^term/);
            expect(model.sheet(id)?.paneId).toMatch(/^pane/);
            expect(model.run(id)?.state).toBe("running");
        }
        expect(cancelCalls()).toHaveLength(0);
        await endBoth(first, second);
    });

    it.each(["term", "pane"])(
        "keeps the %s of a sign-in that exists, but whose creation has not returned, when another one starts",
        async (kind) => {
            m.register = true;
            m.holdOn = kind;
            let release: () => void;
            m.hold = new Promise<void>((resolve) => {
                release = resolve;
            });
            const model = AccountSignIn.getInstance();
            await vi.advanceTimersByTimeAsync(0);
            const first = model.start(pro);
            await vi.advanceTimersByTimeAsync(10);
            expect(m.tabBlocks).toContain(kind === "term" ? "term1" : "pane2");
            expect(model.sheet("pro")).toBeUndefined();
            m.holdOn = null;
            const second = model.start(work);
            await vi.advanceTimersByTimeAsync(10);
            expect(m.deleted).toEqual([]);
            release();
            await vi.advanceTimersByTimeAsync(10);
            expect(m.deleted).toEqual([]);
            expect(model.sheet("pro")).toBeDefined();
            expect(model.sheet("work")).toBeDefined();
            await endBoth(first, second);
        }
    );

    // The other race: a sweep has read nothing yet when another sign-in starts and creates both of its blocks, so what the
    // sweep lists afterwards holds blocks that its first look at the window's sign-ins did not know.
    it("keeps both blocks of a sign-in that starts while another one's sweep is still reading the tab", async () => {
        m.register = true;
        const model = AccountSignIn.getInstance();
        await vi.advanceTimersByTimeAsync(0);
        let release: () => void;
        m.holdTab = new Promise<void>((resolve) => {
            release = resolve;
        });
        const first = model.start(pro);
        await vi.advanceTimersByTimeAsync(10);
        expect(m.created).toHaveLength(0);
        expect(m.holdTab).toBeNull();
        const second = model.start(work);
        await vi.advanceTimersByTimeAsync(10);
        expect(m.created).toHaveLength(2);
        expect(model.sheet("work")).toBeDefined();
        release();
        await vi.advanceTimersByTimeAsync(10);
        expect(m.deleted).toEqual([]);
        expect(cancelCalls()).toHaveLength(0);
        expect(model.sheet("pro")).toBeDefined();
        expect(model.sheet("work")).toBeDefined();
        await endBoth(first, second);
    });

    // The same race, with the pane of the sign-in that starts still being created: it is in the tab, and the window knows
    // its terminal (the pane names it) but not its own id yet.
    it("keeps the pane of a sign-in whose creation has not returned when a sweep reads the tab only now", async () => {
        m.register = true;
        m.holdOn = "pane";
        let releaseCreate: () => void;
        m.hold = new Promise<void>((resolve) => {
            releaseCreate = resolve;
        });
        const model = AccountSignIn.getInstance();
        await vi.advanceTimersByTimeAsync(0);
        let releaseTab: () => void;
        m.holdTab = new Promise<void>((resolve) => {
            releaseTab = resolve;
        });
        const reading = model.sweep();
        await vi.advanceTimersByTimeAsync(10);
        const first = model.start(pro);
        await vi.advanceTimersByTimeAsync(10);
        expect(m.tabBlocks).toEqual(["term1", "pane2"]);
        expect(model.sheet("pro")).toBeUndefined();
        releaseTab();
        await reading;
        expect(m.deleted).toEqual([]);
        releaseCreate();
        await vi.advanceTimersByTimeAsync(10);
        expect(m.deleted).toEqual([]);
        expect(model.sheet("pro")).toBeDefined();
        await vi.advanceTimersByTimeAsync(2000);
        m.procStatus = "done";
        await vi.advanceTimersByTimeAsync(2000);
        await first;
    });

    it("sweeps before it starts, but not the account it is starting", async () => {
        const model = AccountSignIn.getInstance();
        await vi.advanceTimersByTimeAsync(0);
        m.tabBlocks = ["stale-term"];
        m.blocks = { "stale-term": { meta: { "molten:hidden": true, "molten:agentsigninaccount": "pro" } } };
        const run = model.start(pro);
        await vi.advanceTimersByTimeAsync(10);
        expect(m.deleted).toEqual(["stale-term"]);
        expect(cancelCalls()).toHaveLength(0);
        m.blockGone = true;
        await vi.advanceTimersByTimeAsync(2000);
        await run;
    });
});
