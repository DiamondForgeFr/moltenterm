// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The account tag (FR-ACCT-015, #2906) with the app's own components on invented data, to compare with the validated
// mockup of 2026-12-19 (the sheet of tags, the agent card). The other surfaces have their standard hosts: Settings
// (?preview=block-surfaces&surface=settings&section=agents&accounts=multi), the pane header, the + menu, the sheet and
// Manage contexts (?preview=agent-accounts&surface=header|plus|sheet|contexts), the companion
// (?preview=companion-dashboard&account=ok|mismatch). One surface per page:
//   ?surface=tags    the eight colours, the icons, both sizes, the name, the warning mark and the editor's swatches
//   ?surface=card    the agent cards of the side panel: on the workspace's account, on another one, one account only
// ?theme=light shows the light theme, ?lang=fr French, ?w= the card panel's width (268 by default, the sidebar's).

import { globalStore } from "@/app/store/jotaiStore";
import { mockObjectForPreview } from "@/app/store/wos";
import { Provider } from "jotai";
import { AgentStateInfo } from "../../moltenterm-shell/agent-state-model";
import { AgentStates } from "../../moltenterm-shell/agent-state-store";
import { I18nModel } from "../../moltenterm-shell/i18n/i18n";
import { AgentsSection } from "../../moltenterm-shell/sidebar/sidebar-agents";
import { AccountColors, AccountIconNames } from "../../moltenterm-shell/suite/account-palette";
import { AccountNamed, AccountSwatch, AccountTag } from "../../moltenterm-shell/suite/account-tag";
import { installAgentAccountsMock } from "../mock/agent-accounts-mock";
import { installPreviewRpc } from "../mock/preview-rpc";

import "../../moltenterm-shell/molten-button.css";
import "../../moltenterm-shell/moltenterm-shell.css";
import "../../moltenterm-shell/sidebar/sidebar.css";
import "../../moltenterm-shell/suite/button.css";

const query = new URLSearchParams(globalThis.location?.search);
if (query.get("lang")) {
    I18nModel.getInstance().setLanguageSetting(query.get("lang"));
}
if (query.get("theme") === "light") {
    globalThis.document?.documentElement.classList.add("mt-light", "df-light");
}
const Surface = query.get("surface") ?? "tags";
const PanelWidth = Number(query.get("w")) || 268;
const Workspace = "ws-account-preview";

installPreviewRpc("preview-account-tag-tab");

// Aster runs on Pro, the account the workspace names; Basile runs on Perso, which it does not; Clara runs Codex, which has
// one account, so her card carries no tag.
installAgentAccountsMock("multi", {
    aster: { agent: "claude", accountid: "pro" },
    basile: { agent: "claude", accountid: "perso" },
    clara: { agent: "codex", accountid: "main" },
});

function agent(firstname: string, more: Partial<AgentStateInfo>): AgentStateInfo {
    return {
        blockid: firstname.toLowerCase(),
        tabid: `tab-${firstname.toLowerCase()}`,
        workspaceid: Workspace,
        version: 1,
        agent: "claude",
        agentname: "Claude Code",
        firstname,
        ...more,
    };
}

const Agents: AgentStateInfo[] = [
    agent("Aster", { state: "working", message: "fixing the tests of #2812" }),
    agent("Basile", { state: "waiting", message: "waiting for your answer" }),
    agent("Clara", { agent: "codex", agentname: "Codex", state: "idle", message: "idle · finished #2809" }),
];

mockObjectForPreview<Workspace>(`workspace:${Workspace}`, {
    otype: "workspace",
    oid: Workspace,
    version: 1,
    name: "Portail Orbe",
    icon: "briefcase",
    color: "#5b8def",
    tabids: [],
    activetabid: "",
    meta: { "molten:accounts": { claude: "pro" } } as MetaType,
});
for (const info of Agents) {
    mockObjectForPreview<Block>(`block:${info.blockid}`, {
        otype: "block",
        oid: info.blockid,
        version: 1,
        meta: { "molten:agenttree": { open: info.firstname === "Basile" } } as MetaType,
    } as Block);
}
AgentStates.getInstance().apply(Agents);

const Words = ["W", "Pro", "Perso", "Lab", "A", "QA", "dev", "Ø"];

function Row({ title, children }: { title: string; children: React.ReactNode }) {
    return (
        <div className="flex items-center gap-4 border-b border-border py-2.5 text-12" data-testid="account-tag-row">
            <div className="w-40 shrink-0 text-secondary">{title}</div>
            <div className="flex flex-wrap items-center gap-3">{children}</div>
        </div>
    );
}

function TagsSurface() {
    return (
        <div className="mt-sb-page w-[720px] bg-surface-0 p-6 text-primary" data-testid="account-tag-sheet">
            <Row title="the palette, small">
                {AccountColors.map((c, i) => (
                    <AccountTag key={c} color={c} label={Words[i]} aria-label={`Account: ${Words[i]}`} />
                ))}
            </Row>
            <Row title="the palette, medium">
                {AccountColors.map((c, i) => (
                    <AccountTag key={c} size="md" color={c} label={Words[i]} aria-label={`Account: ${Words[i]}`} />
                ))}
            </Row>
            <Row title="the icons, small">
                {AccountIconNames.map((icon, i) => (
                    <AccountTag
                        key={icon}
                        color={AccountColors[i]}
                        label=""
                        icon={icon}
                        aria-label={`Account: ${icon}`}
                    />
                ))}
            </Row>
            <Row title="the icons, medium">
                {AccountIconNames.map((icon, i) => (
                    <AccountTag
                        key={icon}
                        size="md"
                        color={AccountColors[i]}
                        label=""
                        icon={icon}
                        aria-label={`Account: ${icon}`}
                    />
                ))}
            </Row>
            <Row title="with its name">
                <AccountNamed name="Work" color="1" label="W" aria-label="Account: Work" />
                <AccountNamed name="Personal" color="2" label="P" aria-label="Account: Personal" />
                <AccountNamed
                    name="Studio"
                    color="3"
                    label=""
                    icon="briefcase"
                    aria-label="Account: Studio"
                    off={{ label: "This workspace uses Work" }}
                />
            </Row>
            <Row title="in a line of text">
                <span className="text-12 text-secondary">
                    Claude Code <AccountTag color="1" label="W" aria-label="Account: Work" /> Work
                </span>
            </Row>
            <Row title="the editor's swatches">
                {AccountColors.map((c, i) => (
                    <AccountSwatch key={c} color={c} checked={i === 1} used={i === 3} aria-label={`Colour ${c}`} />
                ))}
            </Row>
        </div>
    );
}

function CardSurface() {
    return (
        <Provider store={globalStore}>
            <div className="bg-surface-0 p-6">
                <div
                    className="mt-sb mt-sb-page flex flex-col gap-2"
                    style={{ width: PanelWidth }}
                    data-testid="account-tag-cards"
                >
                    <AgentsSection agents={Agents} activeTabId="tab-aster" projects={[]} />
                </div>
            </div>
        </Provider>
    );
}

export function AccountTagPreview() {
    return Surface === "card" ? <CardSurface /> : <TagsSurface />;
}
