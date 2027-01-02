// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The companion of an agent that has no session to show (FR-CONV-001, #3159): the bar of its terminal names neither its branch,
// its checks, its pull request nor its folder, so they are here from the first second, whatever the companion says of the
// session. The real panel over wavesrv's answer, an invented folder and an invented agent.

import { ClientModel } from "@/app/store/client-model";
import { initGlobalAtoms } from "@/app/store/global-atoms";
import { globalStore } from "@/app/store/jotaiStore";
import { atom, Provider } from "jotai";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { agentStateMark, type AgentStateInfo } from "../agent-state-model";
import { runComponent, type RunningComponent } from "../component-fixture";
import type { TermTree } from "../header/term-tree";
import { t } from "../i18n/i18n";
import { CompanionOpenCommand, type CompanionStatus, type CompanionView } from "./companion-model";
import { CompanionPanel } from "./companion-view";
import type { CompanionViewModel } from "./companion-view-model";

const m = vi.hoisted(() => ({ agent: null as unknown, open: vi.fn() }));

vi.mock("react", async (original) => (await import("../component-fixture")).withHooks(await original<object>()));
vi.mock("jotai", async (original) => (await import("../component-fixture")).withAtoms(await original<object>()));
vi.mock("@/util/fetchutil", () => ({ fetch: () => new Promise(() => {}) }));
vi.mock("@/app/store/wps", () => ({ waveEventSubscribeSingle: () => () => {} }));
vi.mock("@/app/store/wshrpcutil", () => ({
    TabRpcClient: {
        wshRpcCall: (command: string) => (command === CompanionOpenCommand ? m.open() : new Promise(() => {})),
    },
}));
vi.mock("../agent-state-ui", async (original) => ({
    ...(await original<object>()),
    useBlockAgentState: () => m.agent,
}));
vi.mock("../header/term-tree", async (original) => ({
    ...(await original<object>()),
    useTermTree: (): TermTree => ({
        folder: "/tmp/demo/agent-51",
        offer: "",
        marker: { kind: "worktree", label: "agent-51", title: "/tmp/demo/agent-51" } as TermTree["marker"],
        pane: {
            projectName: "demo-shop",
            branch: "fix/51-code-promo",
            sha: "0123456789abcdef",
            ahead: 0,
            dirty: false,
            ci: { status: "failure", label: "CI failed" },
            pr: { number: 51, url: "https://example.test/pull/51", title: "Promo code" },
        } as TermTree["pane"],
    }),
}));

const Blk = "b1";
const Wait = { timeout: 30000 };
const Rows = ["project", "worktree", "branch", "ci", "pr"].map((key) => `companion-place-${key}`);

const jules: AgentStateInfo = {
    blockid: Blk,
    agent: "claude",
    agentname: "Claude Code",
    firstname: "Jules",
    state: "idle",
    version: 1,
};

let running: RunningComponent[] = [];

function run<P>(component: (props: P) => unknown, props: P): RunningComponent {
    const rtn = runComponent(component, props, globalStore);
    running.push(rtn);
    return rtn;
}

// The panel as the page draws it, once wavesrv answered and its parts are loaded.
function companion(answer: () => Promise<Partial<CompanionView>>): () => string {
    m.open.mockImplementation(answer);
    const model = {
        blockId: "companion",
        targetAtom: atom(Blk),
        historyAtom: atom(false),
        integrationAtom: atom(false),
        arrangeAtom: atom(false),
    } as unknown as CompanionViewModel;
    const panel = run(CompanionPanel, { model } as unknown as ViewComponentProps<CompanionViewModel>);
    const body = panel.one((el) => (el.props as { model?: unknown }).model === model && typeof el.type === "function");
    const drawn = run(body.type as (props: object) => unknown, body.props);
    return () => renderToStaticMarkup(<Provider store={globalStore}>{drawn.tree() as ReactNode}</Provider>);
}

const answering = (status: CompanionStatus, over: Partial<CompanionView> = {}) =>
    companion(async () => ({ blockid: Blk, version: 1, status, agent: "claude", agentname: "Claude Code", ...over }));

beforeAll(() => {
    initGlobalAtoms({ tabId: "tab-a", windowId: "win-a", clientId: "c", platform: "darwin" } as never);
    ClientModel.getInstance().initialize("c");
});

beforeEach(() => {
    m.agent = jules;
});

afterEach(() => {
    running.forEach((component) => component.unmount());
    running = [];
});

describe("an agent that runs and has no session to show", () => {
    const never = () => new Promise<Partial<CompanionView>>(() => {});
    const failing = () => Promise.reject(new Error("unreachable"));

    // Each with what the companion says of the session then, which stays, under the card.
    it.each<[string, () => () => string, string]>([
        ["wavesrv has not answered yet", () => companion(never), t("companion.status.loading")],
        [
            "its session is looked for",
            () => answering("searching"),
            t("companion.status.searching", { name: "Claude Code" }),
        ],
        [
            "MoltenTerm has no adapter for it",
            () => answering("unsupportedagent"),
            t("companion.status.unsupportedAgent", { name: "Claude Code" }),
        ],
        [
            "its session is in a format it cannot read",
            () => answering("unsupportedformat"),
            t("companion.status.unsupportedFormat"),
        ],
        ["its terminal is not on this computer", () => answering("remote"), t("companion.status.remote")],
        ["its session could not be read", () => answering("error"), t("companion.status.error")],
        ["wavesrv does not answer", () => companion(failing), t("companion.unavailable")],
    ])("says who it is and where it works while %s", async (_name, open, words) => {
        const html = open();
        await vi.waitFor(() => {
            expect(html()).toContain(`>${words}<`);
            expect(html()).toContain('data-testid="companion-no-session"');
        }, Wait);
        for (const row of Rows) {
            expect(html(), row).toContain(`data-testid="${row}"`);
        }
        expect(html()).toMatch(/data-testid="companion-agent-main"[^>]*>Jules</);
        expect(html().indexOf(`>${words}<`)).toBeGreaterThan(html().indexOf(`data-testid="${Rows[Rows.length - 1]}"`));
    });

    // #3238: an agent at work, whose session is not read yet, drew an error in the companion's place.
    it.each<[string, () => () => string]>([
        ["has not answered yet", () => companion(never)],
        ["does not answer", () => companion(failing)],
    ])("draws its card in every state of the agent while wavesrv %s", async (_name, open) => {
        for (const state of ["working", "waiting", "idle", "done", "error", "exited"]) {
            m.agent = { ...jules, state };
            const html = open();
            await vi.waitFor(() => expect(html()).toContain('data-testid="companion-no-session"'), Wait);
            const mark = agentStateMark(state);
            expect(html(), state).toMatch(new RegExp(`data-state="${mark}"[^>]*data-testid="companion-agent-state"`));
        }
    });

    it("says on its card that it waits, and still offers to choose the session", async () => {
        m.agent = { ...jules, state: "waiting" };
        const html = answering("searching");
        await vi.waitFor(() => {
            expect(html()).toContain('data-testid="companion-history-open"');
            expect(html()).toContain('data-testid="companion-no-session"');
        }, Wait);
        expect(html()).toMatch(/<section[^>]*data-agent="waiting"[^>]*class="[^"]*mt-cdash-hero/);
        expect(html()).toMatch(/data-state="waiting"[^>]*data-testid="companion-agent-state"/);
    });
});

describe("a terminal without an agent", () => {
    it("draws no card: the companion offers to start one", async () => {
        m.agent = null;
        const html = answering("noagent", { agent: "", agentname: "" });
        await vi.waitFor(() => expect(html()).toContain('data-testid="companion-noagent"'), Wait);
        expect(html()).not.toContain("companion-no-session");
        expect(html()).not.toContain("companion-place");
    });

    it("draws no card for a session that is looked for after the agent left", async () => {
        m.agent = null;
        const html = answering("searching");
        await vi.waitFor(() => expect(html()).toContain('data-testid="companion-history-open"'), Wait);
        expect(html()).not.toContain("companion-no-session");
    });
});
