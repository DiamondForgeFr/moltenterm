// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { beforeEach, describe, expect, it, vi } from "vitest";

// What the sign-ins do, as the tests read it. Nothing real runs: no agent, no terminal, no sign-in.
const m = vi.hoisted(() => ({
    accountStarts: [] as string[],
    accountRun: { state: "signedin" } as { state: string } | undefined,
    accountHold: null as Promise<void> | null,
    cardStarts: [] as string[],
    cardRun: { state: "signedin" } as { state: string },
    list: { agents: [], accounts: [] } as any,
    cards: [] as { id: string; name: string; signin?: unknown }[],
    sections: [] as string[],
}));

vi.mock("@/app/store/jotaiStore", async () => ({ globalStore: (await import("jotai")).createStore() }));
vi.mock("../settings/agent-accounts-store", () => ({
    AgentAccounts: { getInstance: () => ({ ensureLoaded: async () => {}, list: () => m.list }) },
}));
vi.mock("../settings/agent-accounts-signin", () => ({
    AccountSignIn: {
        getInstance: () => ({
            start: async (account: { id: string }) => {
                m.accountStarts.push(account.id);
                await m.accountHold;
            },
            run: () => m.accountRun,
        }),
    },
}));
vi.mock("../../moltenterm-onboarding/onboarding-client", () => ({
    listOnboardingAgents: async () => ({ agents: m.cards }),
}));
vi.mock("../../moltenterm-onboarding/onboarding-signin", async () => {
    const { atom } = await import("jotai");
    const runsAtom = atom({});
    return {
        AgentSignInModel: {
            getInstance: () => ({
                runsAtom,
                start: async (card: { id: string }) => {
                    m.cardStarts.push(card.id);
                    const { globalStore } = await import("@/app/store/jotaiStore");
                    globalStore.set(runsAtom, { [card.id]: m.cardRun });
                },
            }),
        },
    };
});
vi.mock("../settings/settings-open", () => ({
    openSettingsSection: async (section: string) => void m.sections.push(section),
}));

import type { BrokkSession } from "./brokk-session";
import { onSignedInAgain, rememberSent, signInAgain, signInRouteOf, takeResend, UsualAccount } from "./brokk-signin";
import { IdleTalk, type TalkState } from "./brokk-talk-model";

type Target = { agent?: string; agentname?: string; profile?: string; account?: string };

// His session as the sign-in sees it: what wavesrv names for the account, and the calls it gets.
function session(target: Target) {
    const calls = { signedIn: 0 };
    const fake = {
        signInTarget: async () => target,
        signedIn: async () => {
            calls.signedIn++;
            return true;
        },
    } as unknown as BrokkSession;
    return { fake, calls };
}

const account = (id: string, agent: string, over: Record<string, unknown> = {}) => ({
    id,
    agent,
    agentname: agent,
    name: id,
    folder: over.defaultfolder ? "" : `/x/${id}`,
    defaultfolder: false,
    ...over,
});

const signedOut: TalkState = { ...IdleTalk, phase: "failed", reason: "signedout", agentName: "Claude Code" };

beforeEach(() => {
    m.accountStarts.length = 0;
    m.cardStarts.length = 0;
    m.sections.length = 0;
    m.accountRun = { state: "signedin" };
    m.accountHold = null;
    m.cardRun = { state: "signedin" };
    m.list = { agents: [], accounts: [] };
    m.cards = [];
});

describe("which sign-in serves his agent (FR-BOSS-018, AC-3)", () => {
    it("takes an account of the list, the usual folder, or nothing it cannot tell", () => {
        const claude = { agent: "claude", profile: "claude-code" };
        expect(signInRouteOf({ ...claude, account: "acct-2" }, true)).toBe("account");
        expect(signInRouteOf({ ...claude, account: UsualAccount }, true)).toBe("account");
        expect(signInRouteOf({ ...claude, account: UsualAccount }, false)).toBe("usual");
        // An account no list holds (removed since) is never replaced by another or by the usual folder.
        expect(signInRouteOf({ ...claude, account: "acct-9" }, false)).toBe("settings");
        expect(signInRouteOf({ ...claude, account: "" }, false)).toBe("settings");
        expect(signInRouteOf({ ...claude }, false)).toBe("settings");
        expect(signInRouteOf({}, false)).toBe("settings");
        expect(signInRouteOf({ agent: "claude", account: UsualAccount }, false)).toBe("settings");
    });
});

describe("Sign in again (FR-BOSS-018, AC-3, AC-4, AC-5)", () => {
    it("opens the sign-in of the account his agent runs on, and tells wavesrv once it is confirmed", async () => {
        m.list = {
            agents: [],
            accounts: [account("acct-1", "claude"), account("acct-2", "claude"), account("acct-2", "codex")],
        };
        const { fake, calls } = session({ agent: "claude", profile: "claude-code", account: "acct-2" });
        const told: string[] = [];
        const stop = onSignedInAgain(() => told.push("told"));
        const outcome = await signInAgain(fake);
        stop();
        expect(outcome).toBe("signedin");
        expect(m.accountStarts).toEqual(["acct-2"]);
        expect(m.cardStarts).toEqual([]);
        expect(calls.signedIn).toBe(1);
        expect(told).toEqual(["told"]);
    });

    it("tells nobody when the sign-in was cancelled or not finished: the text stays where it is", async () => {
        m.list = { agents: [], accounts: [account("acct-2", "claude")] };
        const { fake, calls } = session({ agent: "claude", profile: "claude-code", account: "acct-2" });
        const told: string[] = [];
        const stop = onSignedInAgain(() => told.push("told"));
        for (const run of [undefined, { state: "notfinished" }, { state: "failed" }, { state: "ended" }]) {
            m.accountRun = run;
            expect(await signInAgain(fake)).toBe("notsignedin");
        }
        stop();
        expect(calls.signedIn).toBe(0);
        expect(told).toEqual([]);
    });

    it("signs in the agent's usual folder through the card's sign-in when no account names it", async () => {
        m.cards = [{ id: "claude-code", name: "Claude Code", signin: { kind: "firstrun" } }];
        const { fake, calls } = session({ agent: "claude", profile: "claude-code", account: UsualAccount });
        expect(await signInAgain(fake)).toBe("signedin");
        expect(m.cardStarts).toEqual(["claude-code"]);
        expect(m.accountStarts).toEqual([]);
        expect(calls.signedIn).toBe(1);

        m.cardRun = { state: "notfinished" };
        expect(await signInAgain(fake)).toBe("notsignedin");
        expect(calls.signedIn).toBe(1);
    });

    it("guesses no account: one it cannot tell, or one no list holds, opens Settings and starts nothing", async () => {
        m.list = { agents: [], accounts: [account("acct-1", "claude")] };
        for (const target of [
            { agent: "claude", profile: "claude-code", account: "" },
            { agent: "claude", profile: "claude-code", account: "acct-9" },
            {},
        ]) {
            const { fake, calls } = session(target);
            expect(await signInAgain(fake)).toBe("settings");
            expect(calls.signedIn).toBe(0);
        }
        expect(m.sections).toEqual(["agents", "agents", "agents"]);
        expect(m.accountStarts).toEqual([]);
        expect(m.cardStarts).toEqual([]);
    });

    it("opens one sign-in at a time: a second click joins the first", async () => {
        m.list = { agents: [], accounts: [account("acct-2", "claude")] };
        let release: () => void;
        m.accountHold = new Promise<void>((resolve) => (release = resolve));
        const { fake, calls } = session({ agent: "claude", profile: "claude-code", account: "acct-2" });
        const first = signInAgain(fake);
        const second = signInAgain(fake);
        expect(second).toBe(first);
        await vi.waitFor(() => expect(m.accountStarts).toEqual(["acct-2"]));
        release();
        expect(await first).toBe("signedin");
        expect(m.accountStarts).toEqual(["acct-2"]);
        expect(calls.signedIn).toBe(1);
        m.accountHold = null;
        expect(await signInAgain(fake)).toBe("signedin");
        expect(m.accountStarts).toEqual(["acct-2", "acct-2"]);
    });
});

describe("the message that was refused goes once after a confirmed sign-in (FR-BOSS-018, AC-4)", () => {
    it("goes once, only when the field still holds it and the talk still says it was the sign-in", () => {
        rememberSent("clean the old branches");
        expect(takeResend("clean the old branches", signedOut)).toBe("clean the old branches");
        // The memory is used up: a second sign-in sends nothing.
        expect(takeResend("clean the old branches", signedOut)).toBe("");
    });

    it("sends nothing when the developer wrote or sent something else, or emptied the field", () => {
        for (const field of ["", "clean the old branches, please", "something else"]) {
            rememberSent("clean the old branches");
            expect(takeResend(field, signedOut), JSON.stringify(field)).toBe("");
        }
        rememberSent("clean the old branches");
        expect(takeResend("clean the old branches", IdleTalk)).toBe("");
        rememberSent("clean the old branches");
        expect(takeResend("clean the old branches", { ...signedOut, phase: "sending" })).toBe("");
        rememberSent("clean the old branches");
        expect(takeResend("clean the old branches", { ...signedOut, reason: "gone" })).toBe("");
        // Used up by the refusals above too: an old message is never sent by a sign-in made later.
        expect(takeResend("clean the old branches", signedOut)).toBe("");
    });

    it("sends the message once whoever asked for the sign-in, however many windows listen", async () => {
        m.list = { agents: [], accounts: [account("acct-2", "claude")] };
        const { fake } = session({ agent: "claude", profile: "claude-code", account: "acct-2" });
        const sent: string[] = [];
        const hear = () => {
            const message = takeResend("clean the old branches", signedOut);
            if (message !== "") {
                sent.push(message);
            }
        };
        const stops = [onSignedInAgain(hear), onSignedInAgain(hear)];
        rememberSent("clean the old branches");
        await signInAgain(fake);
        stops.forEach((stop) => stop());
        expect(sent).toEqual(["clean the old branches"]);
    });
});
