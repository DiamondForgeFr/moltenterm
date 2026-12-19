// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Brokk's Agents panel by workspace (FR-BOSS-009, AC121 to AC130, #2091), on invented agents, drawn by the real panel from
// the real model: five workspaces (the window's own, one with a failure, three at rest), main agents on two lines with
// their sub-agents folded, a launch in line, the search and the state filter.
// ?lang=fr the interface language, ?theme=light, ?bw= the panel's width (420), ?bh= its tallest height (1100),
// ?q= a search, ?f=waiting,failed the states filtered, ?open=Clara,Hugo the agents whose sub-agents are open (by first
// name), ?focus=Clara the agent that holds the keyboard, ?fold=Atelier:folded,Site:open the workspaces' remembered
// choice, ?scene=default|empty|queue (only a launch, no agent).

import { mockObjectForPreview } from "@/app/store/wos";
import { PreviewWindowId, PreviewWorkspaceId } from "@/preview/mock/mockwaveenv";
import { useEffect, useMemo, useState } from "react";
import type { QueueLaunch } from "../../moltenterm-shell/agent-queue/agent-queue-model";
import { AgentQueue } from "../../moltenterm-shell/agent-queue/agent-queue-store";
import type { AgentStateInfo } from "../../moltenterm-shell/agent-state-model";
import { AgentStates } from "../../moltenterm-shell/agent-state-store";
import { AgentsFoldMetaKey } from "../../moltenterm-shell/boss/brokk-agents-fold";
import type { Bucket } from "../../moltenterm-shell/boss/brokk-agents-model";
import { AgentsPanel, type AgentsInitial } from "../../moltenterm-shell/boss/brokk-agents-panel";
import type { BrokkActions } from "../../moltenterm-shell/boss/use-brokk-actions";
import { I18nModel } from "../../moltenterm-shell/i18n/i18n";
import type { DurableSession } from "../../moltenterm-shell/sessions/sessions-model";
import { DurableSessions } from "../../moltenterm-shell/sessions/sessions-store";
import { installPreviewRpc } from "../mock/preview-rpc";

import "../../moltenterm-shell/boss/brokk-group.css";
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
const Scene = query.get("scene") ?? "default";
const Width = Number(query.get("bw")) || 420;
const Height = Number(query.get("bh")) || 1100;
const list = (name: string) => (query.get(name) ?? "").split(",").filter((p) => p !== "");

const Min = 60 * 1000;
const Atelier = "/projects/atelier";
const Billing = "/projects/billing";
const Site = "w-site";
const Notes = "w-notes";
const Own = PreviewWorkspaceId;
const Bill = "w-billing";

const Folds: Record<string, string> = Object.fromEntries(
    list("fold").map((entry) => entry.split(":") as [string, string])
);

type Agent = {
    first: string;
    cli: "claude" | "codex" | "kimi";
    state: string;
    workspace: string;
    ticket?: number;
    title?: string;
    parent?: string;
    work?: string[];
    subagents?: number;
    message?: string;
};

const CliNames = { claude: "Claude Code", codex: "Codex", kimi: "Kimi Code" };

const Agents: Agent[] = [
    {
        first: "Basile",
        cli: "codex",
        state: "waiting",
        workspace: Own,
        ticket: 415,
        title: "Retry the upload of a large file",
        work: ["#415 resume after a lost connection"],
    },
    {
        first: "Clara",
        cli: "claude",
        state: "working",
        workspace: Own,
        ticket: 412,
        title: "Release line in the Project panel",
        work: ["#412 plan the freeze record", "#412 review of the line sync"],
    },
    {
        first: "Mathis",
        cli: "claude",
        state: "done",
        workspace: Own,
        ticket: 412,
        title: "Mockup of the release card",
        parent: "Clara",
    },
    { first: "Inès", cli: "claude", state: "working", workspace: Own, ticket: 407, title: "Invoice as a PDF" },
    {
        first: "Léonie",
        cli: "codex",
        state: "waiting",
        workspace: Bill,
        ticket: 91,
        title: "Credit notes in the export",
    },
    {
        first: "Hugo",
        cli: "claude",
        state: "error",
        workspace: Bill,
        ticket: 88,
        title: "VAT rounding on small amounts",
        message: "Local CI failed: 2 tests in pkg/vat",
    },
    {
        first: "Jade",
        cli: "claude",
        state: "error",
        workspace: Bill,
        ticket: 88,
        title: "Fix the vat tests",
        parent: "Hugo",
    },
    {
        first: "Noé",
        cli: "claude",
        state: "done",
        workspace: Bill,
        ticket: 88,
        title: "Review of the VAT change",
        parent: "Hugo",
    },
    { first: "Maël", cli: "kimi", state: "working", workspace: Bill, ticket: 93, title: "Monthly statement e-mail" },
    { first: "Anaïs", cli: "claude", state: "idle", workspace: Site, ticket: 12, title: "Footer links" },
    { first: "Bastien", cli: "codex", state: "done", workspace: Site, ticket: 14, title: "Sitemap" },
    { first: "Camille", cli: "claude", state: "idle", workspace: Site },
    { first: "Damien", cli: "kimi", state: "done", workspace: Site, ticket: 9, title: "Contact form" },
    { first: "Élise", cli: "claude", state: "idle", workspace: Notes },
    { first: "Florian", cli: "codex", state: "done", workspace: Notes, ticket: 3, title: "Export to Markdown" },
];

const WorkspaceNames: Record<string, string> = {
    [Own]: "Atelier",
    [Bill]: "Billing",
    [Site]: "Site",
    [Notes]: "Notes",
};
const WorkspaceColors: Record<string, string> = {
    [Own]: "#d9822b",
    [Bill]: "#4c8fd9",
    [Site]: "#5fae6e",
    [Notes]: "#a77bd4",
};

function visible(): Agent[] {
    return Scene === "default" ? Agents : [];
}

function seedWorkspaces() {
    mockObjectForPreview<WaveWindow>(`window:${PreviewWindowId}`, {
        otype: "window",
        oid: PreviewWindowId,
        version: 1,
        workspaceid: PreviewWorkspaceId,
        pos: { x: 0, y: 0 },
        winsize: { width: 1100, height: 720 },
        lastfocusts: 0,
        meta: {},
    });
    mockObjectForPreview<Workspace>(`workspace:${PreviewWorkspaceId}`, {
        otype: "workspace",
        oid: PreviewWorkspaceId,
        version: 1,
        name: "Atelier",
        icon: "fire",
        color: WorkspaceColors[Own],
        tabids: [],
        activetabid: "",
        meta: { "molten:project": Atelier } as MetaType,
    });
}

function publish() {
    const agents = visible();
    const states: AgentStateInfo[] = agents.map((a, i) => ({
        blockid: `blk-${a.first}`,
        tabid: `tab-${a.first}`,
        workspaceid: a.workspace,
        agent: a.cli,
        agentname: CliNames[a.cli],
        firstname: a.first,
        state: a.state as AgentStateInfo["state"],
        since: Date.now() - (6 + i) * Min,
        version: 100 + i,
        message: a.message,
        subagents: a.work?.length,
        work: a.work?.map((description, n) => ({ id: `${a.first}-${n}`, description, started: Date.now() - 3 * Min })),
    }));
    AgentStates.getInstance().apply(states);
    const sessions: DurableSession[] = agents.map((a, i) => ({
        id: a.first,
        shortid: a.first,
        connection: "",
        connstate: "connected",
        workspaceorder: a.workspace === Own ? 1 : a.workspace === Bill ? 2 : a.workspace === Site ? 3 : 4,
        shown: true,
        canshow: true,
        canend: true,
        workspaceid: a.workspace,
        workspacename: WorkspaceNames[a.workspace],
        startedat: Date.now() - (12 + i * 5) * Min,
        agent: a.cli,
        agentname: CliNames[a.cli],
        firstname: a.first,
        agentstate: a.state,
        modelname: a.cli === "claude" ? "Opus 5.5" : a.cli === "codex" ? "GPT-5.5" : "Kimi K3",
        blockid: `blk-${a.first}`,
        tabid: `tab-${a.first}`,
        parentid: a.parent,
        context: a.ticket ? { ticket: a.ticket, prtitle: a.title, branch: `feature/${a.ticket}-change` } : undefined,
    })) as DurableSession[];
    DurableSessions.getInstance().apply({ sessions, runningagents: sessions.length, version: 1 });
    const launches: QueueLaunch[] =
        Scene === "empty"
            ? []
            : [
                  {
                      id: "l418",
                      dir: Atelier,
                      ticket: 418,
                      title: "Export the usage as CSV",
                      ticketurl: "https://example.test/issues/418",
                      provider: "claude",
                      agentname: "Claude Code",
                      branch: "feature/418-export",
                      priority: "normal",
                      state: "waiting",
                      why: "loaded",
                      position: 1,
                      projectposition: 1,
                  },
              ];
    AgentQueue.getInstance().apply({ at: 2000, available: 0, launches });
}

const Actions = {
    busyId: null,
    problem: "",
    goToSession: () => {},
    runTodo: () => {},
    openIntegration: () => {},
    reconnect: () => {},
    archive: () => async () => {},
} as unknown as BrokkActions;

function workspaces(): Map<string, Workspace> {
    const meta = (name: string, extra: Record<string, unknown> = {}) => {
        const choice = Folds[name];
        return { ...extra, ...(choice ? { [AgentsFoldMetaKey]: choice } : {}) } as MetaType;
    };
    return new Map<string, Workspace>(
        Object.keys(WorkspaceNames).map((id) => [
            id,
            {
                oid: id,
                name: WorkspaceNames[id],
                color: WorkspaceColors[id],
                meta: meta(
                    WorkspaceNames[id],
                    id === Own ? { "molten:project": Atelier } : id === Bill ? { "molten:project": Billing } : {}
                ),
            } as Workspace,
        ])
    );
}

function initial(): AgentsInitial {
    return {
        query: query.get("q") ?? "",
        filters: list("f") as Bucket[],
        open: list("open"),
        focus: query.get("focus") ? `a:${query.get("focus")}` : "",
    };
}

export function BrokkAgentsPreview() {
    const [ready, setReady] = useState(false);
    useEffect(() => {
        installPreviewRpc("preview:brokk-agents");
        seedWorkspaces();
        publish();
        I18nModel.getInstance()
            .whenReady()
            .then(() => setReady(true));
    }, []);
    const map = useMemo(workspaces, []);
    const start = useMemo(initial, []);
    if (!ready) {
        return null;
    }
    return (
        <div
            className="flex items-start gap-10 bg-(--block-bg-color) p-8 text-foreground"
            data-testid="brokk-agents-preview"
        >
            <div
                className="mt-brokk-gpanel"
                style={{
                    position: "relative",
                    opacity: 1,
                    transform: "none",
                    pointerEvents: "auto",
                    width: Width,
                    maxHeight: Height,
                }}
                data-testid="preview-brokk"
            >
                <AgentsPanel now={Date.now()} workspaces={map} actions={Actions} onClose={() => {}} initial={start} />
            </div>
        </div>
    );
}
