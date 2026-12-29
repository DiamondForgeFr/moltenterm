// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The launches in line next to the real agents (FR-MC-056, #2995), on invented projects, drawn by the real components
// from the real model: the Project view's Now card and Brokk's Agents panel, over a small fake of the engine that answers
// the queue's commands (move, remove, start now) and starts a launch for real: its row turns into the agent's.
// ?scene=line (default) five launches of the Atelier project and one of Billing, ?scene=failures starts that did not work,
// ?scene=many eight launches (the card folds past five), ?scene=only no agent yet, ?scene=starting a launch being
// started, ?scene=empty nothing in line. ?surface=both|now|brokk, ?lang=fr, ?theme=light, ?nw= the card's width (460),
// ?bw= the panel's (420), ?load=loaded|memory|agentlimit|none what Start now answers (the engine's reason; none starts
// it at once), ?slow=N lengthens the transition N times, ?reduced=1 turns the motion off.

import { TabRpcClient } from "@/app/store/wshrpcutil";
import { useEffect, useMemo, useState } from "react";
import {
    AgentQueueListCommand,
    AgentQueueMoveCommand,
    AgentQueueRemoveCommand,
    AgentQueueStartNowCommand,
    needsHand,
    sameProject,
    type QueueLaunch,
} from "../../moltenterm-shell/agent-queue/agent-queue-model";
import { AgentQueue } from "../../moltenterm-shell/agent-queue/agent-queue-store";
import type { AgentStateInfo } from "../../moltenterm-shell/agent-state-model";
import { AgentStates } from "../../moltenterm-shell/agent-state-store";
import { AgentsPanel } from "../../moltenterm-shell/boss/brokk-agents-panel";
import type { BrokkActions } from "../../moltenterm-shell/boss/use-brokk-actions";
import { I18nModel } from "../../moltenterm-shell/i18n/i18n";
import { BuiltinProjectCards } from "../../moltenterm-shell/project/project-builtin-cards";
import type { ProjectCardProps } from "../../moltenterm-shell/project/project-context";
import { CardSlot } from "../../moltenterm-shell/project/project-view";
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
const Scene = query.get("scene") ?? "line";
const Surface = query.get("surface") ?? "both";
const NowWidth = Number(query.get("nw")) || 460;
const BrokkWidth = Number(query.get("bw")) || 420;
const Load = query.get("load") ?? "loaded";
const Slow = Number(query.get("slow")) || 1;
if (query.get("reduced") === "1") {
    globalThis.document?.documentElement.classList.add("prefers-reduced-motion");
}
if (Slow !== 1) {
    const root = globalThis.document?.documentElement;
    root?.style.setProperty("--mt-duration-fast", `${120 * Slow}ms`);
    root?.style.setProperty("--mt-duration-base", `${180 * Slow}ms`);
    root?.style.setProperty("--mt-duration-slow", `${240 * Slow}ms`);
}

const Min = 60 * 1000;
const Atelier = "/projects/atelier";
const Billing = "/projects/billing";
const StartDelayMs = 900;

function launch(id: string, ticket: number, title: string, over: Partial<QueueLaunch> = {}): QueueLaunch {
    return {
        id,
        dir: Atelier,
        ticket,
        title,
        ticketurl: `https://example.test/issues/${ticket}`,
        provider: "claude",
        agentname: "Claude Code",
        branch: `feature/${ticket}-change`,
        priority: "normal",
        state: "waiting",
        why: "queue",
        ...over,
    };
}

const RawError = "git worktree add: exit status 128: fatal: could not create work tree dir";

function scene(): QueueLaunch[] {
    switch (Scene) {
        case "empty":
            return [];
        case "starting":
            return [
                launch("l418", 418, "Export the usage as CSV", { state: "starting", why: "starting" }),
                launch("l419", 419, "Sort the materials by date", { why: "loaded" }),
            ];
        case "only":
            return [
                launch("l418", 418, "Export the usage as CSV", { why: "loaded" }),
                launch("l419", 419, "Sort the materials by date", { priority: "high", why: "queue" }),
            ];
        case "failures":
            return [
                launch("l421", 421, "Rename a workspace from its dot", {
                    state: "held",
                    why: "failed",
                    errorcode: "branchleft",
                    branch: "fix/421-rename-workspace",
                    error: RawError,
                    tries: 3,
                }),
                launch("l425", 425, "Dark tooltip on the light theme", {
                    agentname: "Codex",
                    provider: "codex",
                    state: "held",
                    why: "failed",
                    errorcode: "worktree",
                    error: RawError,
                    tries: 3,
                }),
                launch("l426", 426, "Group the downloads by day", {
                    why: "retry",
                    errorcode: "worktree",
                    retryat: Date.now() + 4 * Min,
                    error: RawError,
                    tries: 1,
                }),
                launch("l427", 427, "Faster search in the materials", {
                    why: "retry",
                    errorcode: "noworkspace",
                    retryat: Date.now() + 9 * Min,
                    tries: 1,
                }),
                launch("l428", 428, "Pin a view from the palette", {
                    agentname: "Codex",
                    provider: "codex",
                    errorcode: "noagent",
                    why: "retry",
                    tries: 1,
                }),
            ];
        case "many":
            return [
                launch("l418", 418, "Export the usage as CSV", { why: "loaded" }),
                launch("l419", 419, "Sort the materials by date", { priority: "high", why: "memory" }),
                launch("l421", 421, "Rename a workspace from its dot", { why: "after", waitingfor: 412 }),
                launch("l423", 423, "Keyboard order of the side panel"),
                launch("l424", 424, "Fold the release notes by default", { why: "agentlimit" }),
                launch("l425", 425, "Show the branch in the tab title"),
                launch("l426", 426, "Group the downloads by day"),
                launch("l427", 427, "Faster search in the materials", { why: "ticket" }),
            ];
        default:
            return [
                launch("l418", 418, "Export the usage as CSV", { why: "loaded" }),
                launch("b93", 93, "Credit notes in the export", { dir: Billing }),
                launch("l419", 419, "Sort the materials by date", { priority: "high", why: "memory" }),
                launch("l421", 421, "Rename a workspace from its dot", { why: "after", waitingfor: 412 }),
                launch("l423", 423, "Keyboard order of the side panel"),
                launch("l424", 424, "Fold the release notes by default", { why: "agentlimit" }),
            ];
    }
}

// The fake of wavesrv's queue: the start order is the array's, a project's order is read within it.
let rows: QueueLaunch[] = [];
let at = 1000;
let version = 1;

function numbered(): QueueLaunch[] {
    let position = 0;
    const perProject = new Map<string, number>();
    return rows.map((row) => {
        if (row.state !== "waiting") {
            return { ...row, position: 0, projectposition: 0 };
        }
        const key = row.dir.replace(/\/+$/, "");
        const inProject = (perProject.get(key) ?? 0) + 1;
        perProject.set(key, inProject);
        return { ...row, position: ++position, projectposition: inProject };
    });
}

function publish() {
    AgentQueue.getInstance().apply({ at: ++at, available: 0, launches: numbered() });
}

type Agent = {
    blockid: string;
    first: string;
    agent: "claude" | "codex";
    state: string;
    workspace: string;
    ticket: number;
    branch: string;
    model: string;
};

const agents: Agent[] = [
    {
        blockid: "a1",
        first: "Clara",
        agent: "claude",
        state: "working",
        workspace: "w1",
        ticket: 412,
        branch: "feature/412-release-line",
        model: "opus 5.5",
    },
    {
        blockid: "a2",
        first: "Basile",
        agent: "codex",
        state: "waiting",
        workspace: "w1",
        ticket: 415,
        branch: "fix/415-upload-retry",
        model: "gpt-5.5",
    },
    {
        blockid: "a4",
        first: "Hugo",
        agent: "claude",
        state: "working",
        workspace: "w2",
        ticket: 88,
        branch: "fix/88-vat-rounding",
        model: "opus 5.5",
    },
];

function agentLabel(a: Agent): string {
    return a.agent === "claude" ? "Claude Code" : "Codex";
}

function publishAgents() {
    if (Surface !== "brokk") {
        const states: AgentStateInfo[] = agents
            .filter((a) => a.workspace === "w1")
            .map((a) => ({
                blockid: a.blockid,
                tabid: `t-${a.blockid}`,
                workspaceid: a.workspace,
                agent: a.agent,
                agentname: agentLabel(a),
                firstname: a.first,
                state: a.state as AgentStateInfo["state"],
                since: Date.now() - 12 * Min,
                version: ++version,
            }));
        AgentStates.getInstance().apply(states);
    }
    const sessions: DurableSession[] = agents.map((a, i) => ({
        id: `s-${a.blockid}`,
        shortid: `s-${a.blockid}`,
        connection: "",
        connstate: "connected",
        workspaceorder: a.workspace === "w1" ? 1 : 2,
        shown: true,
        canshow: true,
        canend: true,
        workspaceid: a.workspace,
        workspacename: a.workspace === "w1" ? "Atelier" : "Billing",
        startedat: Date.now() - (14 + i * 7) * Min,
        agent: a.agent,
        agentname: agentLabel(a),
        firstname: a.first,
        agentstate: a.state,
        modelname: a.model,
        blockid: a.blockid,
        tabid: `t-${a.blockid}`,
        context: { ticket: a.ticket, branch: a.branch },
    }));
    DurableSessions.getInstance().apply({ sessions, runningagents: sessions.length, version: ++version });
}

function engineAnswer(command: string, data: any): unknown {
    switch (command) {
        case AgentQueueListCommand:
            return { at: ++at, available: 0, launches: numbered() };
        case AgentQueueMoveCommand: {
            const from = rows.findIndex((r) => r.id === data.id);
            const step = data.where === "up" ? -1 : 1;
            for (let i = from + step; i >= 0 && i < rows.length; i += step) {
                if (rows[i].state === "waiting" && sameProject(rows[i].dir, rows[from].dir)) {
                    [rows[from], rows[i]] = [rows[i], rows[from]];
                    break;
                }
            }
            publish();
            return {};
        }
        case AgentQueueRemoveCommand:
            rows = rows.filter((r) => r.id !== data.id);
            publish();
            return {};
        case AgentQueueStartNowCommand:
            return startNow(data.id, !!data.confirmed);
        default:
            return null;
    }
}

async function startNow(id: string, confirmed: boolean) {
    const row = rows.find((r) => r.id === id);
    if (row == null) {
        return { status: "failed", errorcode: "other" };
    }
    if (needsHand(row)) {
        return { status: "failed", errorcode: row.errorcode || "other", launch: row };
    }
    if (!confirmed && Load !== "none") {
        return { status: "confirm", reason: Load };
    }
    row.state = "starting";
    row.why = "starting";
    publish();
    await new Promise((resolve) => setTimeout(resolve, StartDelayMs));
    const workspace = sameProject(row.dir, Billing) ? "w2" : "w1";
    row.state = "started";
    row.blockid = `blk-${row.id}`;
    row.startedat = Date.now();
    row.workspaceid = workspace;
    row.tabid = `t-${row.blockid}`;
    agents.push({
        blockid: row.blockid,
        first: "Inès",
        agent: row.provider === "codex" ? "codex" : "claude",
        state: "working",
        workspace,
        ticket: row.ticket,
        branch: row.branch,
        model: "opus 5.5",
    });
    publishAgents();
    publish();
    return { status: "started", launch: { ...row } };
}

function installEngine() {
    installPreviewRpc("preview:agent-queue");
    TabRpcClient.wshRpcCall = ((command: string, data: any) =>
        Promise.resolve(engineAnswer(command, data))) as typeof TabRpcClient.wshRpcCall;
    rows = scene();
    publishAgents();
    publish();
}

const Actions: BrokkActions = {
    busyId: null,
    problem: "",
    goToSession: () => {},
    runTodo: () => {},
    openIntegration: () => {},
    reconnect: () => {},
    archive: () => async () => {},
} as unknown as BrokkActions;

function workspaces(): Map<string, Workspace> {
    return new Map<string, Workspace>([
        ["w1", { oid: "w1", name: "Atelier", color: "#ff7c0d", meta: { "molten:project": Atelier } } as any],
        ["w2", { oid: "w2", name: "Billing", color: "#4cc38a", meta: { "molten:project": Billing } } as any],
    ]);
}

const NowCardDef = BuiltinProjectCards.find((card) => card.id === "moltenterm:now");

function cardProps(): ProjectCardProps {
    return {
        project: { workspace: { oid: "w1" } as Workspace, dir: Atelier, facts: null },
        projectName: "atelier",
        snapshot: null,
        refresh: () => {},
        pipeline: null,
        runs: [],
        ci: { runs: [], branches: [] },
        reloadCi: () => {},
        release: null,
        reloadRelease: () => {},
        releaseFollow: { run: null },
        startBuild: async () => "",
        startStep: () => {},
        runCi: () => {},
        showRuns: () => {},
        group: null,
    } as unknown as ProjectCardProps;
}

export function AgentQueuePreview() {
    const [ready, setReady] = useState(false);
    const [now, setNow] = useState(Date.now());
    useEffect(() => {
        installEngine();
        I18nModel.getInstance()
            .whenReady()
            .then(() => setReady(true));
        const timer = setInterval(() => setNow(Date.now()), 5000);
        return () => clearInterval(timer);
    }, []);
    const props = useMemo(cardProps, []);
    const map = useMemo(workspaces, []);
    if (!ready) {
        return null;
    }
    return (
        <div
            className="flex flex-wrap items-start gap-10 bg-(--block-bg-color) p-8 text-foreground"
            data-testid="agent-queue-preview"
        >
            {Surface !== "brokk" && NowCardDef ? (
                <div className="df-tile-room min-w-0 py-3" style={{ width: NowWidth }} data-testid="preview-now">
                    <CardSlot card={NowCardDef as any} props={props} />
                </div>
            ) : null}
            {Surface !== "now" ? (
                <div
                    className="mt-brokk-gpanel"
                    style={{
                        position: "relative",
                        opacity: 1,
                        transform: "none",
                        pointerEvents: "auto",
                        width: BrokkWidth,
                        maxHeight: 1100,
                    }}
                    data-testid="preview-brokk"
                >
                    <AgentsPanel now={now} workspaces={map} actions={Actions} onClose={() => {}} />
                </div>
            ) : null}
        </div>
    );
}
