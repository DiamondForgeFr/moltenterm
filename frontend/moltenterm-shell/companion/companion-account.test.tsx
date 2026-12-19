// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// FR-ACCT-015 (#2906), the companion's hero: the account the main agent runs on, its tag and its name after the provider,
// and, when it is not the account of its workspace, a warning that says so with the one way out, a button that reopens the
// terminal and does nothing by itself. Synthetic accounts only.

import { atoms } from "@/app/store/global";
import { initGlobalAtoms } from "@/app/store/global-atoms";
import { globalStore } from "@/app/store/jotaiStore";
import * as WOS from "@/app/store/wos";
import { Provider } from "jotai";
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentStateInfo } from "../agent-state-model";
import type { AccountInfo, AccountsList } from "../settings/agent-accounts-model";
import { AgentAccounts } from "../settings/agent-accounts-store";
import { CompanionHero } from "./companion-hero";
import type { CompanionView } from "./companion-model";

vi.mock("@/app/store/wps", () => ({ waveEventSubscribeSingle: () => () => {} }));
vi.mock("@/app/store/wshrpcutil", () => ({ TabRpcClient: { wshRpcCall: vi.fn() } }));
vi.mock("@/app/store/client-model", () => ({ ClientModel: { getInstance: () => ({ clientAtom: null }) } }));
vi.mock("@/util/fetchutil", () => ({ fetch: () => new Promise(() => {}) }));

const Css = readFileSync(new URL("./companion-dashboard.css", import.meta.url), "utf8");

beforeAll(() => {
    initGlobalAtoms({ tabId: "tab-a", windowId: "win-a", clientId: "c", platform: "darwin" } as any);
});

const claude = {
    id: "claude",
    name: "Claude Code",
    var: "CLAUDE_CONFIG_DIR",
    defaultfolder: "/h/.claude",
    accounts: 2,
    active: true,
};

const account = (id: string, name: string, over: Partial<AccountInfo> = {}): AccountInfo => ({
    id,
    agent: "claude",
    agentname: "Claude Code",
    name,
    folder: id === "perso" ? "" : `/h/.claude-${id}`,
    var: "X",
    defaultfolder: id === "perso",
    color: "1",
    label: name.slice(0, 1).toUpperCase(),
    state: "signedin",
    usedby: {},
    ...over,
});

const perso = account("perso", "Personal");
const work = account("work", "Work", { color: "2" });

function setAccounts(accounts: AccountInfo[]) {
    globalStore.set(atoms.fullConfigAtom, {
        settings: { "agent:accounts": accounts.map((a) => ({ id: a.id, agent: a.agent, name: a.name })) },
    } as any);
    AgentAccounts.resetInstance();
    globalStore.set(AgentAccounts.getInstance().listAtom, { agents: [claude], accounts } as AccountsList);
}

function seed(otype: string, oid: string, meta: Record<string, unknown>) {
    globalStore.get(WOS.getWaveObjectAtom(WOS.makeORef(otype, oid)));
    WOS.setObjectValue({ otype, oid, version: 1, meta } as any);
}

function pane(own: string, space: string) {
    seed("workspace", "ws1", { "molten:accounts": { claude: space } });
    seed("block", "h1", { "molten:account": { claude: own } });
}

const working = {
    blockid: "h1",
    tabid: "tab-a",
    workspaceid: "ws1",
    agent: "claude",
    agentname: "Claude Code",
    firstname: "Clara",
    state: "working",
    version: 1,
} as AgentStateInfo;

const view = { blockid: "h1", version: 1, status: "live", agent: "claude", agentname: "Claude Code" } as CompanionView;

function hero(): string {
    const noop = () => {};
    return renderToStaticMarkup(
        <Provider store={globalStore}>
            <CompanionHero
                view={view}
                agentState={working}
                provider=""
                arranging={false}
                onArrange={noop}
                onLeaveArranging={noop}
                integrationDetails={false}
                persistentIntegration={false}
                onIntegration={noop}
                onHistory={noop}
                onBackToCurrent={noop}
            />
        </Provider>
    );
}

beforeEach(() => {
    setAccounts([perso, work]);
});

describe("the account the main agent runs on (AC-8)", () => {
    it("is its tag and its name, after the provider, on the line of its name", () => {
        pane("work", "work");
        const html = hero();
        const line = html.slice(html.indexOf('class="mt-cdash-name-line"'));
        expect(line).toContain('data-testid="companion-agent-main"');
        expect(line.indexOf("mt-cdash-name")).toBeLessThan(line.indexOf('data-testid="companion-account"'));
        expect(html).toMatch(
            /<span[^>]*class="df-acct-named mt-cdash-account"[^>]*><span aria-label="Account: Work" class="df-acct-tag"[^>]*data-acct="2"[^>]*>W<\/span><span class="df-acct-name">Work<\/span><\/span>/
        );
    });

    it("carries no warning on the account of its workspace", () => {
        pane("perso", "perso");
        const html = hero();
        expect(html).not.toContain("df-acct-off");
        expect(html).not.toContain("companion-account-mismatch");
        expect(html).not.toContain("companion-account-reopen");
    });

    it("draws nothing while no agent has two accounts", () => {
        setAccounts([perso]);
        pane("perso", "perso");
        const html = hero();
        expect(html).not.toContain("df-acct");
        expect(html).not.toContain("companion-account");
    });
});

describe("an agent on another account than its workspace (AC-8)", () => {
    it("says so as a warning, with the account it runs on and the one its workspace uses", () => {
        pane("work", "perso");
        const html = hero();
        expect(html).toMatch(/class="df-callout mt-cdash-account-callout" data-tone="warning" data-compact=""/);
        expect(html).toContain("This agent runs on Work. This workspace uses Personal.");
        expect(html).toContain('aria-label="Not the account of this workspace" class="df-acct-off"');
    });

    it("offers the reopening as a secondary button, named after the account of the workspace", () => {
        pane("work", "perso");
        const html = hero();
        expect(html).toMatch(
            /<button class="molten-btn-secondary molten-btn-sm[^"]*"[^>]*data-testid="companion-account-reopen"[^>]*>Reopen on Personal<\/button>/
        );
    });

    it("never reopens by itself: the button is the only thing wired to the reopening", () => {
        const source = readFileSync(new URL("./companion-hero.tsx", import.meta.url), "utf8");
        expect(source.match(/reopenOnAccount\(/g)).toHaveLength(1);
        expect(source).toMatch(/onClick=\{\(\) =>\s*reopenOnAccount\(/);
        expect(source).not.toMatch(/useEffect\([^)]*reopenOnAccount/);
    });
});

describe("the hero's stylesheet for the account", () => {
    it("keeps the account in the provider's size, in tokens", () => {
        const start = Css.indexOf("\n.mt-cdash-account {");
        expect(start).toBeGreaterThanOrEqual(0);
        const rule = Css.slice(start, Css.indexOf("}", start));
        expect(rule).toContain("font-size: var(--mt-text-11);");
        expect(rule).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/);
    });
});
