// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The Queue view of Brokk's Agents panel (FR-MC-055, #2986), on invented projects, drawn by the real panel from the real
// model, over a small fake of the engine that answers the queue manager's commands: it ranks the tasks under the developer's
// priorities, writes them, places a priority's tasks, works out a proposal and drafts a first list.
// ?scene=queue (default) the full queue of the validated mockup, ?scene=agents the panel's own view with the switch,
// ?scene=edit the priority editor open, ?scene=draft no priorities yet and the editor opened on Brokk's draft,
// ?scene=none no priorities and a question to ask, ?scene=single one project and nothing to ask, ?scene=talk Brokk's
// proposal shown before it is confirmed, ?scene=empty nothing waits, ?scene=unreachable the engine does not answer,
// ?scene=many a long queue. ?surface=brokk (default)|links the companion's Resources block and the Project view's Agents at
// work with their "See the queue" rows. ?lang=fr, ?theme=light, ?bw= the panel's width (420), ?bh= its tallest height (1100).

import { globalStore } from "@/app/store/jotaiStore";
import { TabRpcClient } from "@/app/store/wshrpcutil";
import { useEffect, useMemo, useRef, useState } from "react";
import type { QueueLaunch } from "../../moltenterm-shell/agent-queue/agent-queue-model";
import { AgentQueue } from "../../moltenterm-shell/agent-queue/agent-queue-store";
import {
    AskNone,
    AskPriorities,
    EmptyManager,
    MaxSharePercent,
    QueueDismissCommand,
    QueueDraftCommand,
    QueueListCommand,
    QueuePinCommand,
    QueueProposeCommand,
    QueueRoute,
    QueueSetCommand,
    type Priorities,
    type PriorityEntry,
    type QueueManagerSnapshot,
    type QueueProposal,
    type QueueQuestion,
    type QueueRow,
    type RunningRow,
    type ShownProposal,
} from "../../moltenterm-shell/agent-queue/queue-model";
import { QueueManager } from "../../moltenterm-shell/agent-queue/queue-store";
import type { AgentStateInfo } from "../../moltenterm-shell/agent-state-model";
import { AgentStates } from "../../moltenterm-shell/agent-state-store";
import { AgentsPanel, type AgentsInitial } from "../../moltenterm-shell/boss/brokk-agents-panel";
import { AgentsViewModel } from "../../moltenterm-shell/boss/brokk-agents-view";
import { QueueTalkCard } from "../../moltenterm-shell/boss/brokk-queue-card";
import { BrokkTipBubble } from "../../moltenterm-shell/boss/brokk-tip-bubble";
import type { BrokkActions } from "../../moltenterm-shell/boss/use-brokk-actions";
import type { BrokkTip } from "../../moltenterm-shell/boss/use-brokk-tip";
import { ResourcesSection } from "../../moltenterm-shell/companion/companion-resources";
import { busyReading } from "../../moltenterm-shell/companion/companion-resources-fixture";
import { I18nModel } from "../../moltenterm-shell/i18n/i18n";
import { BuiltinProjectCards } from "../../moltenterm-shell/project/project-builtin-cards";
import type { ProjectCardProps } from "../../moltenterm-shell/project/project-context";
import { CardSlot } from "../../moltenterm-shell/project/project-view";
import type { DurableSession } from "../../moltenterm-shell/sessions/sessions-model";
import { DurableSessions } from "../../moltenterm-shell/sessions/sessions-store";
import { installPreviewRpc } from "../mock/preview-rpc";

import "../../moltenterm-shell/agent-queue/agent-queue.css";
import "../../moltenterm-shell/boss/brokk-group.css";
import "../../moltenterm-shell/companion/companion-dashboard.css";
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
const Scene = query.get("scene") ?? "queue";
const Surface = query.get("surface") ?? "brokk";
const Width = Number(query.get("bw")) || 420;
const Height = Number(query.get("bh")) || 1100;

const PrioritiesQuestion: QueueQuestion = { ask: "priorities", dir: "", ticket: 0, projects: 3, tasks: 9 };
const ProjectQuestion: QueueQuestion = {
    ask: "project:/projects/notes",
    dir: "/projects/notes",
    ticket: 12,
    projects: 1,
    tasks: 1,
};

const Min = 60 * 1000;
const Atelier = "/projects/atelier";
const Billing = "/projects/billing";
const Site = "/projects/site";

let at = 1000;
let tasks: QueueRow[] = [];
let held: QueueRow[] = [];
let running: RunningRow[] = [];
let pinned: string[] = [];
let prio: Priorities = { version: 1, entries: [], updatedat: 1 };
let ask = AskNone;
let shown: ShownProposal = null;
let reachable = true;

function agentTask(id: string, ticket: number, title: string, over: Partial<QueueRow> = {}): QueueRow {
    return {
        id,
        source: "agentqueue",
        resource: "agentroom",
        kind: "agent",
        dir: Atelier,
        ticket,
        title,
        ticketurl: `https://example.test/issues/${ticket}`,
        milestone: "2.4.0",
        provider: "claude",
        class: 0,
        by: "rest",
        etams: -1,
        ...over,
    };
}

function slotTask(id: string, kind: string, ticket: number, over: Partial<QueueRow> = {}): QueueRow {
    return {
        id,
        source: "slot",
        resource: "slot",
        kind,
        dir: Atelier,
        ticket,
        milestone: "2.4.0",
        agent: "Hugo",
        class: 0,
        by: "rest",
        etams: -1,
        ...over,
    };
}

function scene(): void {
    const full: QueueRow[] = [
        slotTask("t1", "moltenci", 412, { title: "Release line in the Project panel", finishing: true }),
        agentTask("t2", 418, "Export the usage as CSV"),
        agentTask("t3", 421, "Rename a workspace from its dot", { wait: "after", waitingfor: 412 }),
        agentTask("t4", 93, "Monthly statement e-mail", { dir: Billing, provider: "codex", milestone: "1.3.0" }),
        slotTask("t5", "gotest", 88, { dir: Billing, agent: "Basile", milestone: "1.3.0" }),
        agentTask("t6", 57, "Pricing page", { dir: Site, provider: "codex", milestone: "" }),
        slotTask("t7", "vitest", 61, { dir: Site, agent: "Clara", milestone: "" }),
        agentTask("t8", 423, "Keyboard order of the side panel"),
        agentTask("t9", 89, "Receipts in the export", { dir: Billing, milestone: "1.3.0" }),
    ];
    running = [
        { id: "r1", kind: "vitest", dir: Atelier, ticket: 407, agent: "Inès", since: Date.now() - 3 * Min },
        { id: "r2", kind: "moltenci", dir: Billing, ticket: 90, agent: "Hugo", since: Date.now() - 7 * Min },
    ];
    held = [
        {
            ...agentTask("h1", 95, "Credit notes in the export", {
                dir: Billing,
                provider: "codex",
                milestone: "1.3.0",
            }),
            state: "failed",
            errorcode: "noagent",
        },
    ];
    prio = {
        version: 1,
        updatedat: 1,
        entries: [
            { kind: "milestone", dir: Atelier, milestone: "2.4.0", share: 60 },
            { kind: "ticket", dir: Billing, ticket: 93 },
        ],
    };
    ask = AskNone;
    tasks = full;
    switch (Scene) {
        case "empty":
            tasks = [];
            held = [];
            running = [];
            break;
        case "none":
            prio = { version: 1, entries: [], updatedat: 0 };
            ask = AskPriorities;
            break;
        case "draft":
            prio = { version: 1, entries: [], updatedat: 0 };
            ask = AskPriorities;
            break;
        case "single":
            prio = { version: 1, entries: [], updatedat: 0 };
            tasks = full.filter((row) => row.dir === Atelier);
            held = [];
            running = running.slice(0, 1);
            break;
        case "many":
            tasks = [
                ...full,
                ...Array.from({ length: 39 }, (_, i) =>
                    agentTask(`m${i}`, 500 + i, `Small change number ${i + 1}`, {
                        dir: [Atelier, Billing, Site][i % 3],
                        provider: i % 2 === 0 ? "claude" : "codex",
                    })
                ),
            ];
            break;
        case "unreachable":
            reachable = false;
            break;
    }
}

function classify(row: QueueRow, entries: readonly PriorityEntry[]): Pick<QueueRow, "class" | "by"> {
    const index = entries.findIndex((e) => {
        if (e.dir !== row.dir) {
            return false;
        }
        if (e.kind === "ticket") {
            return e.ticket === row.ticket;
        }
        return e.kind === "project" || e.milestone === row.milestone;
    });
    return index < 0 ? { class: entries.length, by: "rest" } : { class: index, by: entries[index].kind };
}

function ranked(entries: readonly PriorityEntry[]): QueueRow[] {
    const arrival = new Map(tasks.map((row, i) => [row.id, i] as const));
    const order = (row: QueueRow) => {
        const pin = pinned.indexOf(row.id);
        return pin >= 0 ? pin - pinned.length : row.finishing ? 0 : 1 + (arrival.get(row.id) ?? 0);
    };
    const sorted = tasks
        .map((row) => ({ ...row, ...classify(row, entries), pinned: pinned.includes(row.id) }))
        .sort((a, b) => a.class - b.class || order(a) - order(b));
    return sorted.map((row, i) => ({
        ...row,
        position: i + 1,
        etams: row.wait === "after" ? -1 : i === 0 ? 0 : (i + 1) * 3 * Min,
        why: row.pinned
            ? "pin"
            : row.finishing
              ? "finishing"
              : (entries[row.class]?.share ?? 0) > 0 && i === sorted.findIndex((r) => r.class === row.class)
                ? "share"
                : "order",
    }));
}

function snapshot(): QueueManagerSnapshot {
    return {
        ...EmptyManager,
        at: ++at,
        priorities: prio,
        room: {
            slots: { max: 2, ceiling: 2, inuse: running.length, open: true },
            agents: { working: 3, max: 3, available: 0, reason: "loaded" },
        },
        running,
        waiting: ranked(prio.entries),
        yours: held.map((row) => ({ ...row, ...classify(row, prio.entries) })),
        ask,
        proposed: shown == null ? null : { ...shown, base: prio.updatedat },
    };
}

function proposal(entries: PriorityEntry[]): QueueProposal {
    const now = ranked(prio.entries);
    const next = ranked(entries);
    return {
        priorities: { ...prio, entries },
        order: next.map((row, i) => ({ task: { id: row.id }, merged: i + 1, class: row.class, by: row.by })),
        moves: next.flatMap((row, i) => {
            const from = now.findIndex((r) => r.id === row.id) + 1;
            return from === i + 1
                ? []
                : [
                      {
                          id: row.id,
                          kind: row.kind,
                          dir: row.dir ?? "",
                          ticket: row.ticket,
                          from,
                          to: i + 1,
                          fromclass: 0,
                          toclass: row.class,
                          classlabel: "",
                      },
                  ];
        }),
    };
}

function queueAnswer(command: string, data: any): unknown {
    if (!reachable) {
        throw new Error("the queue does not answer");
    }
    switch (command) {
        case QueueListCommand:
            return snapshot();
        case QueueSetCommand: {
            const next: Priorities = data.priorities;
            if (data.base !== prio.updatedat) {
                return { status: "conflict", priorities: prio };
            }
            const total = next.entries.reduce((sum, e) => sum + (e.share ?? 0), 0);
            if (total > MaxSharePercent) {
                return {
                    status: "invalid",
                    code: "shares",
                    args: { total: String(total), max: String(MaxSharePercent) },
                    priorities: prio,
                };
            }
            prio = { ...next, updatedat: prio.updatedat + 1 };
            ask = AskNone;
            shown = null;
            return { status: "saved", priorities: prio };
        }
        case QueueDismissCommand:
            shown = null;
            return {};
        case QueuePinCommand:
            pinned = [...pinned.filter((id) => !data.ids.includes(id)), ...data.ids];
            return { pinned: data.ids.length };
        case QueueProposeCommand:
            return proposal(data.priorities.entries);
        case QueueDraftCommand:
            return proposal([
                { kind: "milestone", dir: Atelier, milestone: "2.4.0" },
                { kind: "milestone", dir: Billing, milestone: "1.3.0" },
                { kind: "project", dir: Site },
            ]);
        default:
            return null;
    }
}

function publish() {
    const manager = QueueManager.getInstance();
    manager.apply(snapshot());
    globalStore.set(manager.loadedAtom, true);
}

const Launches: QueueLaunch[] = [
    {
        id: "h1",
        dir: Billing,
        ticket: 95,
        title: "Credit notes in the export",
        provider: "codex",
        agentname: "Codex",
        branch: "feature/95-credit-notes",
        priority: "normal",
        state: "held",
        why: "failed",
        errorcode: "noagent",
        tries: 3,
    },
    ...[418, 421, 423].map(
        (ticket, i): QueueLaunch => ({
            id: `l${ticket}`,
            dir: Atelier,
            ticket,
            title: `Change number ${ticket}`,
            provider: "claude",
            agentname: "Claude Code",
            branch: `feature/${ticket}-change`,
            priority: "normal",
            state: "waiting",
            why: "loaded",
            position: i === 0 ? 2 : i === 1 ? 5 : 6,
            projectposition: i + 1,
        })
    ),
    ...(
        [
            [93, Billing, "Monthly statement e-mail", "codex", 1, 1],
            [57, Site, "Pricing page", "codex", 3, 1],
            [89, Billing, "Receipts in the export", "claude", 4, 2],
        ] as const
    ).map(
        ([ticket, dir, title, provider, position, projectposition]): QueueLaunch => ({
            id: `l${ticket}`,
            dir,
            ticket,
            title,
            provider,
            agentname: provider === "claude" ? "Claude Code" : "Codex",
            branch: `feature/${ticket}-change`,
            priority: "normal",
            state: "waiting",
            why: "loaded",
            position,
            projectposition,
        })
    ),
];

type Agent = {
    blockid: string;
    first: string;
    agent: "claude" | "codex";
    state: string;
    ticket: number;
    title: string;
};

const Agents: Agent[] = [
    { blockid: "a1", first: "Clara", agent: "claude", state: "working", ticket: 407, title: "Release line" },
    { blockid: "a2", first: "Basile", agent: "codex", state: "working", ticket: 415, title: "Retry the upload" },
    { blockid: "a3", first: "Hugo", agent: "claude", state: "working", ticket: 90, title: "Statement e-mail" },
];

function publishAgents() {
    const states: AgentStateInfo[] = Agents.map((a, i) => ({
        blockid: a.blockid,
        tabid: `t-${a.blockid}`,
        workspaceid: i < 2 ? "w1" : "w2",
        agent: a.agent,
        agentname: a.agent === "claude" ? "Claude Code" : "Codex",
        firstname: a.first,
        state: a.state as AgentStateInfo["state"],
        since: Date.now() - 12 * Min,
        version: 10 + i,
    }));
    AgentStates.getInstance().apply(states);
    const sessions: DurableSession[] = Agents.map((a, i) => ({
        id: `s-${a.blockid}`,
        shortid: `s-${a.blockid}`,
        connection: "",
        connstate: "connected",
        workspaceorder: i < 2 ? 1 : 2,
        shown: true,
        canshow: true,
        canend: true,
        workspaceid: i < 2 ? "w1" : "w2",
        workspacename: i < 2 ? "Atelier" : "Billing",
        startedat: Date.now() - (14 + i * 7) * Min,
        agent: a.agent,
        agentname: a.agent === "claude" ? "Claude Code" : "Codex",
        firstname: a.first,
        agentstate: a.state,
        modelname: a.agent === "claude" ? "opus 5.5" : "gpt-5.5",
        blockid: a.blockid,
        tabid: `t-${a.blockid}`,
        context: { ticket: a.ticket, branch: `feature/${a.ticket}-x` },
    }));
    DurableSessions.getInstance().apply({ sessions, runningagents: sessions.length, version: 20 });
}

function install() {
    installPreviewRpc("preview:brokk-queue");
    TabRpcClient.wshRpcCall = ((command: string, data: any, opts: { route?: string }) =>
        opts?.route === QueueRoute
            ? Promise.resolve().then(() => queueAnswer(command, data))
            : Promise.resolve(null)) as typeof TabRpcClient.wshRpcCall;
    scene();
    publishAgents();
    AgentQueue.getInstance().apply({ at: ++at, available: 0, launches: Scene === "empty" ? [] : Launches });
    publish();
    if (Scene === "unreachable") {
        globalStore.set(QueueManager.getInstance().unreachableAtom, true);
    }
    if (Scene === "talk") {
        const entries: PriorityEntry[] = [
            { kind: "project", dir: Site },
            { kind: "milestone", dir: Atelier, milestone: "2.4.0", share: 60 },
        ];
        shown = { ...proposal(entries), at, base: prio.updatedat, by: "Maëlle" };
        publish();
    }
    if (Scene === "project") {
        globalStore.set(AgentsViewModel.getInstance().questionAtom, ProjectQuestion);
    }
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
        ["w3", { oid: "w3", name: "Site", color: "#3b82f6", meta: { "molten:project": Site } } as any],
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

function initialOf(): AgentsInitial {
    if (Scene === "agents") {
        return { view: "agents" };
    }
    return { view: "queue", edit: Scene === "edit" || Scene === "draft" };
}

// The bubble of Brokk's question under his face in the title bar (frames 1 and 1b of the mockup).
function AskBubble({ question }: { question: QueueQuestion }) {
    const anchor = useRef<HTMLButtonElement>(null);
    const [open, setOpen] = useState(false);
    useEffect(() => setOpen(true), []);
    const tip: BrokkTip = {
        bubble: open ? { kind: "ask", question } : null,
        dismiss: () => setOpen(false),
        answer: () => setOpen(false),
        turnOff: () => {},
    };
    return (
        <div
            className="flex h-9 items-center justify-end gap-3 px-3"
            style={{ width: 640, background: "var(--mt-surface-1)" }}
        >
            <button
                ref={anchor}
                type="button"
                className="size-7 rounded-full bg-accent text-primary"
                aria-label="Brokk"
                data-testid="preview-brokk-face"
            >
                B
            </button>
            <BrokkTipBubble tip={tip} anchor={anchor} name="Brokk" />
        </div>
    );
}

// His talk window with the question about a project and the priorities he proposed (frames 1b and 5).
function TalkWindow() {
    return (
        <div
            className="mt-brokk-gpanel"
            style={{ position: "relative", opacity: 1, transform: "none", pointerEvents: "auto", width: 420 }}
        >
            <div className="mt-brokk-field" data-open="true" data-convo="true" data-testid="preview-talk">
                <div className="mt-brokk-convo">
                    <div className="mt-brokk-convo-inner">
                        <QueueTalkCard name="Brokk" />
                    </div>
                </div>
            </div>
        </div>
    );
}

export function BrokkQueuePreview() {
    const [ready, setReady] = useState(false);
    const [now, setNow] = useState(Date.now());
    useEffect(() => {
        install();
        I18nModel.getInstance()
            .whenReady()
            .then(() => setReady(true));
        const timer = setInterval(() => setNow(Date.now()), 5000);
        return () => clearInterval(timer);
    }, []);
    const map = useMemo(workspaces, []);
    const props = useMemo(cardProps, []);
    if (!ready) {
        return null;
    }
    return (
        <div
            className="flex flex-wrap items-start gap-10 bg-(--block-bg-color) p-8 text-foreground"
            data-testid="brokk-queue-preview"
        >
            {Surface === "ask" ? (
                <AskBubble question={Scene === "project" ? ProjectQuestion : PrioritiesQuestion} />
            ) : Surface === "card" ? (
                <>
                    <TalkWindow />
                    {Scene === "talk" ? (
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
                            <AgentsPanel
                                now={now}
                                workspaces={map}
                                actions={Actions}
                                onClose={() => {}}
                                initial={initialOf()}
                            />
                        </div>
                    ) : null}
                </>
            ) : Surface === "links" ? (
                <>
                    <div className="df-tile-room min-w-0 py-3" style={{ width: 460 }} data-testid="preview-resources">
                        <ResourcesSection workspaceId="w1" fixture={busyReading(Date.now())} />
                    </div>
                    {NowCardDef ? (
                        <div className="df-tile-room min-w-0 py-3" style={{ width: 460 }} data-testid="preview-now">
                            <CardSlot card={NowCardDef as any} props={props} />
                        </div>
                    ) : null}
                </>
            ) : (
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
                    <AgentsPanel
                        now={now}
                        workspaces={map}
                        actions={Actions}
                        onClose={() => {}}
                        initial={initialOf()}
                    />
                </div>
            )}
        </div>
    );
}
