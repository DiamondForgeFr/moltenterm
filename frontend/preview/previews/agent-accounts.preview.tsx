// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The agent accounts (#2688) with the app's own components on invented data, to compare with the validated mockup
// (pr-assets/mockups/1828/mockup-1828-v2.html) frame by frame. One surface per page (Settings › Agents is the standard
// host's: ?preview=block-surfaces&surface=settings&section=agents&accounts=multi):
//   ?surface=sheet            the workspace sheet (&state=none|single: unchanged, the block is not drawn)
//   ?surface=contexts         Manage contexts, the AI accounts block beside the folder's
//   ?surface=plus             the + menu with "New terminal … with the account…"
//   ?surface=dialog           the form that adds an account, as the dialog the + menu and a pane's header open
//   ?surface=header           the account in a pane's header: unchanged, on the space's account, on another one (&w= its width)
// &state=none|single|multi|signing picks the accounts (multi: Claude Code has three), &auto=menu|add|submenu opens what
// the mockup shows open, &theme=light and &lang=fr as everywhere. Nothing is saved: there is no backend here.

import { ContextMenuModel } from "@/app/store/contextmenu";
import { mockObjectForPreview } from "@/app/store/wos";
import { PreviewClientId, PreviewTabId, PreviewWindowId, PreviewWorkspaceId } from "@/preview/mock/mockwaveenv";
import { useEffect, useRef, useState } from "react";
import "../../app/block/block.scss";
import { MoltentermBrowserView } from "../../moltenterm-shell/browser/browser-model";
import { ManageContextsDialog } from "../../moltenterm-shell/contexts/manage-contexts";
import { MoltenHeaderLead, type MoltenHeaderState } from "../../moltenterm-shell/header/panel-header";
import { I18nModel, t, useT } from "../../moltenterm-shell/i18n/i18n";
import { anchoredMenuEvent, buttonMenuAnchor } from "../../moltenterm-shell/menu/menu-anchor";
import { MenuHost } from "../../moltenterm-shell/menu/menu-host";
import "../../moltenterm-shell/molten-button.css";
import "../../moltenterm-shell/moltenterm-shell.css";
import { openAddAccount } from "../../moltenterm-shell/settings/agent-accounts-actions";
import { AgentAccountsHost } from "../../moltenterm-shell/settings/agent-accounts-host";
import { newTerminalAccountItems } from "../../moltenterm-shell/settings/agent-accounts-menu";
import {
    type AccountsList,
    multiAccountAgents,
    paneAccountView,
    spaceAccountIds,
} from "../../moltenterm-shell/settings/agent-accounts-model";
import { useAgentAccounts } from "../../moltenterm-shell/settings/agent-accounts-store";
import { plusMenuItems } from "../../moltenterm-shell/sidebar/plus-menu-model";
import { MoltenButton } from "../../moltenterm-shell/suite/button";
import "../../moltenterm-shell/suite/button.css";
import { WorkspaceEditSheet } from "../../moltenterm-shell/workspace-edit-sheet";
import type { WorkspaceRailEntry } from "../../moltenterm-shell/workspace-rail-model";
import { type AccountsScenario, installAgentAccountsMock } from "../mock/agent-accounts-mock";

const query = new URLSearchParams(globalThis.location?.search);
if (query.get("lang")) {
    I18nModel.getInstance().setLanguageSetting(query.get("lang"));
}
if (query.get("theme") === "light") {
    globalThis.document?.documentElement.classList.add("mt-light", "df-light");
}
const Surface = query.get("surface") ?? "sheet";
const Scenario = (query.get("state") ?? "multi") as AccountsScenario;
const Auto = query.get("auto") ?? "";
const HeaderWidth = Number(query.get("w")) || 780;

installAgentAccountsMock(Scenario);

// The first context is the one the dialog opens on before the client object has loaded, and the id the default context has.
const Contexts = [
    { id: "workshop", name: "Studio", description: "", emblem: "code-xml", shape: "arrow" },
    {
        id: "orbe",
        name: "Client Orbe",
        description: "",
        emblem: "briefcase",
        shape: "swallowtail",
        folder: "~/Clients/Orbe",
        accounts: { claude: "pro" },
    },
];

const WorkspaceMeta = { "molten:context": "orbe", "molten:folder": "/Users/example/Clients/Orbe/portail" };

function seed() {
    mockObjectForPreview<Client>(`client:${PreviewClientId}`, {
        otype: "client",
        oid: PreviewClientId,
        version: 1,
        windowids: [PreviewWindowId],
        meta: { "molten:contexts": Contexts } as MetaType,
    } as Client);
    mockObjectForPreview<WaveWindow>(`window:${PreviewWindowId}`, {
        otype: "window",
        oid: PreviewWindowId,
        version: 1,
        workspaceid: PreviewWorkspaceId,
        pos: { x: 0, y: 0 },
        winsize: { width: 1280, height: 900 },
        lastfocusts: 0,
        meta: {},
    });
    mockObjectForPreview<Workspace>(`workspace:${PreviewWorkspaceId}`, {
        otype: "workspace",
        oid: PreviewWorkspaceId,
        version: 1,
        name: "Portail Orbe",
        icon: "briefcase",
        color: "#5b8def",
        tabids: [PreviewTabId],
        activetabid: PreviewTabId,
        meta: WorkspaceMeta as MetaType,
    });
}

seed();

// Clicks what the mockup shows opened, once it is on the page: the menu is the app's own, drawn by the MenuHost.
function useAuto(selectors: string[]) {
    useEffect(() => {
        let cancelled = false;
        const wait = (selector: string) =>
            new Promise<Element>((resolve) => {
                const poll = () => {
                    const found = document.querySelector(selector);
                    if (found != null || cancelled) {
                        resolve(found);
                        return;
                    }
                    requestAnimationFrame(poll);
                };
                poll();
            });
        void (async () => {
            for (const selector of selectors) {
                const element = (await wait(selector)) as HTMLElement;
                if (element == null || cancelled) {
                    return;
                }
                element.click();
                await new Promise((resolve) => setTimeout(resolve, 200));
            }
        })();
        return () => {
            cancelled = true;
        };
    }, []);
}

function SheetSurface() {
    useAuto(
        Auto === "add"
            ? [
                  '[data-testid="workspace-account-select"]',
                  '[data-context-menu-item="Add a Claude account…"], [data-context-menu-item="Ajouter un compte Claude…"]',
              ]
            : Auto === "menu"
              ? ['[data-testid="workspace-account-select"]']
              : []
    );
    return <WorkspaceEditSheet workspaceId={PreviewWorkspaceId} closable onClose={() => {}} />;
}

const Entries: WorkspaceRailEntry[] = [
    ["Portail Orbe", "#5b8def", "orbe"],
    ["Facturation", "#e8d24a", "orbe"],
    ["Site", "#c9d65a", "workshop"],
].map(([name, color, contextId], i) => ({
    id: `preview-acc-ws-${i}`,
    name,
    icon: "fire",
    color,
    saved: true,
    active: i === 0,
    open: i === 0,
    contextId,
}));

function ContextsSurface() {
    // The dialog opens on the context of the window's workspace: here, Client Orbe, the second of the list.
    useAuto([
        'nav [data-testid="context-list-item"]:nth-of-type(2)',
        ...(Auto === "menu" ? ['[data-testid="context-account-select"]'] : []),
    ]);
    return <ManageContextsDialog entries={Entries} onClose={() => {}} />;
}

// The add form as the dialog a menu opens (the + menu's and the pane's "Add a Claude account…").
function DialogSurface() {
    useEffect(() => openAddAccount("claude"), []);
    return <AgentAccountsHost />;
}

// Drawn once the list is read, as the sidebar's button has had it since the window opened. The preview has no settings to
// give an agent two accounts, so it asks for the list as an accounts screen does.
function PlusSurface() {
    const list = useAgentAccounts({ refresh: true });
    const text = useT();
    // The menu is built when its button is clicked, which the page does as soon as the button shows: after the words are loaded.
    const loaded = text("sidebar.plus.label") !== "sidebar.plus.label";
    return list.accounts.length === 0 || !loaded ? null : <PlusMenuButton list={list} />;
}

function PlusMenuButton({ list }: { list: AccountsList }) {
    const button = useRef<HTMLButtonElement>(null);
    const open = (e: React.MouseEvent<HTMLButtonElement>) => {
        const entry = (id: string, label: string, group: string, run: any) => ({ id, group, label, icon: "x", run });
        const choices = [
            entry("panel:defwidget@terminal", "Terminal panel", "panels", {
                kind: "widget",
                blockdef: { meta: { view: "term" } },
            }),
            entry("panel:defwidget@web", "Web", "panels", {
                kind: "widget",
                blockdef: { meta: { view: MoltentermBrowserView } },
            }),
            entry("panel:sessions", "Sessions", "panels", { kind: "widget", blockdef: { meta: { view: "sessions" } } }),
            entry("agent:claude", "Claude Code", "agents", { kind: "agent", command: "claude" }),
            entry("agent:codex", "Codex", "agents", { kind: "agent", command: "codex" }),
        ] as any;
        const items = plusMenuItems(
            {
                workspace: "Portail Orbe",
                choices,
                terminalAccounts: newTerminalAccountItems({
                    list,
                    agents: multiAccountAgents(list),
                    spaceAccounts: spaceAccountIds(list, WorkspaceMeta, Contexts[1].accounts),
                    open: () => {},
                    actions: { signIn: () => {}, add: () => {} },
                    t,
                }),
                onOpenHere: () => {},
                onNewView: () => {},
                newViewKeys: "Command+T",
                onAddProject: () => {},
                onNewWorkspace: () => {},
            },
            t
        );
        ContextMenuModel.getInstance().showContextMenu(items, anchoredMenuEvent(e, buttonMenuAnchor(e.currentTarget)));
    };
    useAuto(['[data-testid="plus-preview"]']);
    return (
        <div className="flex min-h-[480px] w-[640px] items-start gap-2 rounded-6 border border-border p-3">
            <MoltenButton ref={button} variant="secondary" type="button" data-testid="plus-preview" onClick={open}>
                {t("sidebar.plus.label")}
            </MoltenButton>
        </div>
    );
}

function PaneHeader({ name, state }: { name: string; state: Partial<MoltenHeaderState> }) {
    const full: MoltenHeaderState = {
        blockId: "preview-block",
        title: `${name} · Claude Code`,
        lockedFor: "",
        lockedName: "",
        local: true,
        remoteConnection: "",
        remoteTitle: "",
        context: [
            { key: "project", text: "MoltenTerm" },
            { key: "branch", text: "develop", ahead: 0, dirty: true },
        ],
        agentBar: true,
        agent: {
            blockid: "preview-block",
            agent: "claude",
            agentname: "Claude Code",
            firstname: name,
            state: "idle",
            version: 1,
            model: "claude-opus-5-5",
            modelname: "Opus 5.5",
            effort: "medium",
        },
        project: "MoltenTerm",
        branch: "develop",
        pill: null,
        working: false,
        termHeader: false,
        preview: false,
        openConnection: () => {},
        ...state,
    };
    return (
        // Focused, so the bar shows the model; an unfocused panel fades it, and keeps an account that is not its workspace's.
        <div className="block block-frame-default block-focused" style={{ width: HeaderWidth, height: 66 }}>
            <div className="block-frame-default-inner">
                <div className="block-frame-default-header" data-mt-agent-bar>
                    <MoltenHeaderLead
                        state={full}
                        iconElem={
                            <i
                                className="fa fa-solid fa-sparkles block-frame-icon"
                                style={{ color: "var(--mt-kind-agent)" }}
                            />
                        }
                        iconName="sparkles"
                        iconColor=""
                        manageConnection={false}
                        localHostName=""
                        connBtnRef={{ current: null }}
                        preIcon={null}
                    />
                    <div className="flex-1" />
                </div>
                <div
                    className="block-content flex-1"
                    style={{ background: "var(--mt-surface-term)", color: "var(--mt-action-text)" }}
                >
                    ›
                </div>
            </div>
        </div>
    );
}

function HeaderSurface() {
    const list = useAgentAccounts({ refresh: true });
    const view = (accountid: string, workspaceMeta: Record<string, any>, over: Record<string, any> = {}) =>
        paneAccountView({
            list,
            runningAgent: "claude",
            pane: { blockid: "b", agent: "claude", accountid },
            blockMeta: {},
            workspaceMeta,
            contextAccounts: {},
            t,
            ...over,
        });
    useAuto(Auto === "menu" ? ['[data-testid="molten-header-account"]'] : []);
    const space = { "molten:accounts": { claude: "pro" } };
    return (
        <div className="flex flex-col gap-4 pb-48">
            <PaneHeader name="Aster" state={{ account: null }} />
            <PaneHeader name="Aster" state={{ account: view("pro", space) }} />
            <PaneHeader name="Basile" state={{ account: view("perso", space) }} />
        </div>
    );
}

export function AgentAccountsPreview() {
    const [ready, setReady] = useState(false);
    useEffect(() => setReady(true), []);
    if (!ready) {
        return null;
    }
    return (
        <>
            <MenuHost />
            {Surface === "sheet" ? <SheetSurface /> : null}
            {Surface === "contexts" ? <ContextsSurface /> : null}
            {Surface === "plus" ? <PlusSurface /> : null}
            {Surface === "dialog" ? <DialogSurface /> : null}
            {Surface === "header" ? <HeaderSurface /> : null}
        </>
    );
}
