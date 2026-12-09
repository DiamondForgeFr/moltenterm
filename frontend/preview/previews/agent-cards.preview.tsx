// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The agent cards of the side panel (#2908, FR-SHELL-163) on invented agents, as the validated mockup draws them: a
// medallion, a sentence on the heat scale, the selected card raised and ringed, and an unfolded card with what it works on,
// its sub-agents and the agents it is linked to. ?theme=light shows the light theme, ?lang=fr French, ?w= the panel's width
// (268 by default, the sidebar's), ?unfold=<first names, comma separated>|all|none unfolds cards (Clara by default),
// ?selected=<first name>|none picks the selected card (Augustin by default), ?set=states shows one agent in each state,
// ?tint=1 stands the panel on a tinted sidebar, ?clear=1 on a see-through one over a busy desktop (a translucent window,
// html.mt-translucent): a card with a surface of its own, or a mark cut out of a guessed colour, shows there as a slab or
// a halo (#2920). Today's view rows stand above the cards, one of them selected, to compare their fills (?views=0 hides
// them).

import { globalStore } from "@/app/store/jotaiStore";
import { cn } from "@/util/util";
import { mockObjectForPreview } from "@/app/store/wos";
import { TabRpcClient } from "@/app/store/wshrpcutil";
import { Provider } from "jotai";
import { FileCode, GitPullRequest, SquareTerminal } from "lucide-react";
import { AgentInfoModel } from "../../moltenterm-shell/agent-info/agent-info-store";
import { HandoffHistoryCommand, type HandoffHistoryEntry } from "../../moltenterm-shell/agent-links/agent-links-model";
import { AgentStatesCommand, type AgentStateInfo } from "../../moltenterm-shell/agent-state-model";
import { AgentStates } from "../../moltenterm-shell/agent-state-store";
import { CompanionOpenCommand, type CompanionView } from "../../moltenterm-shell/companion/companion-model";
import { I18nModel } from "../../moltenterm-shell/i18n/i18n";
import { AgentsSection } from "../../moltenterm-shell/sidebar/sidebar-agents";
import type { WorkspaceProjectEntry } from "../../moltenterm-shell/sidebar/workspace-projects";
import { installPreviewRpc } from "../mock/preview-rpc";

import "../../moltenterm-shell/molten-button.css";
import "../../moltenterm-shell/moltenterm-shell.css";
import "../../moltenterm-shell/sidebar/sidebar.css";
import "../../moltenterm-shell/suite/button.css";

const params = new URLSearchParams(globalThis.location?.search);
const language = params.get("lang");
if (language) {
    I18nModel.getInstance().setLanguageSetting(language);
}
if (params.get("theme") === "light") {
    globalThis.document?.documentElement.classList.add("mt-light", "df-light");
}
const french = language === "fr";
const text = (en: string, fr: string) => (french ? fr : en);

const PanelWidth = Number(params.get("w")) || 268;
const SelectedName = params.get("selected") ?? "Augustin";
const Unfold = (params.get("unfold") ?? "Clara").split(",").map((s) => s.trim());
const States = params.get("set") === "states";
const Tinted = params.get("tint") === "1";
const Clear = params.get("clear") === "1";
const ShowViews = params.get("views") !== "0";
// The see-through window lets 55 % of the sidebar's surface through, over a desktop of bright, uneven colours.
const SidebarSurface = Clear ? "color-mix(in srgb, var(--mt-surface-0) 55%, transparent)" : "var(--mt-surface-0)";
const Ground = Tinted
    ? `linear-gradient(color-mix(in srgb, var(--mt-state-ready) 22%, transparent), color-mix(in srgb, var(--mt-state-ready) 22%, transparent)), ${SidebarSurface}`
    : SidebarSurface;
const Desktop = Clear
    ? "linear-gradient(135deg, var(--mt-state-info) 0%, var(--mt-state-waiting) 35%, var(--mt-state-running) 65%, var(--mt-state-ready) 100%)"
    : "none";

installPreviewRpc("preview-agent-cards-tab");

const Now = Date.now();
const Minute = 60_000;

const Base = { tabid: "tab-other", workspaceid: "ws-preview", version: 1 };

function agent(firstname: string, more: Partial<AgentStateInfo>): AgentStateInfo {
    return {
        ...Base,
        blockid: firstname.toLowerCase(),
        tabid: `tab-${firstname.toLowerCase()}`,
        agent: "claude",
        agentname: "Claude Code",
        firstname,
        ...more,
    };
}

const Story: AgentStateInfo[] = [
    agent("Augustin", {
        state: "working",
        message: text("fixing the tests of #2812", "répare les tests de #2812"),
    }),
    agent("Basile", { state: "waiting", message: text("waiting for your answer", "attend votre réponse") }),
    agent("Clara", {
        agent: "codex",
        agentname: "Codex",
        state: "working",
        background: true,
        subagents: 2,
        model: "gpt-5.5",
        effort: "high",
        message: text("2 sub-agents at work", "2 sous-agents au travail"),
    }),
    agent("Eva", {
        state: "working",
        background: true,
        subagents: 3,
        message: text("3 sub-agents at work", "3 sous-agents au travail"),
    }),
    agent("Denis", {
        state: "idle",
        message: text("idle · finished #2809 an hour ago", "inactif · a terminé #2809 il y a une heure"),
    }),
];

const EveryState: AgentStateInfo[] = [
    agent("Augustin", { state: "working", message: text("fixing the tests of #2812", "répare les tests de #2812") }),
    agent("Basile", { state: "waiting", message: text("waiting for your answer", "attend votre réponse") }),
    agent("Clara", {
        agent: "codex",
        agentname: "Codex",
        state: "error",
        message: text("the build is red", "la compilation est rouge"),
    }),
    agent("Denis", { state: "idle" }),
    agent("Eva", { state: "done", message: text("finished #2790", "a terminé #2790") }),
];

const Agents = States ? EveryState : Story;

const Companions: Record<string, CompanionView> = {
    clara: {
        blockid: "clara",
        version: 1,
        status: "ok",
        session: {
            path: "/preview/clara.jsonl",
            linkedby: "hook",
            ticket: 2814,
            name: text("A search filter for the settings", "Un filtre de recherche pour les réglages"),
        },
        subagents: [
            {
                id: "s1",
                description: text("#2815 Wire the filter into the page", "#2815 Brancher le filtre dans la page"),
                kind: "general-purpose",
                state: "running",
                started: Now - 9 * Minute,
            },
            {
                id: "s2",
                description: text("#2816 Translate the new labels", "#2816 Traduire les nouveaux libellés"),
                kind: "general-purpose",
                state: "running",
                started: Now - 4 * Minute,
            },
            {
                id: "s3",
                description: text("Find the labels without a translation", "Trouver les libellés sans traduction"),
                kind: "explore",
                state: "done",
                started: Now - 6 * Minute,
                ended: Now - Minute,
            },
        ],
    } as unknown as CompanionView,
};

const History: HandoffHistoryEntry[] = [
    {
        fromblockid: "clara",
        toblockid: "augustin",
        from: "Clara",
        to: "Augustin",
        goal: text("#2812 the search tests", "#2812 les tests de recherche"),
        at: Now - 20 * Minute,
    },
    {
        fromblockid: "eva",
        toblockid: "clara",
        from: "Eva",
        to: "Clara",
        goal: text("#2810 review the plan", "#2810 relire le plan"),
        at: Now - 40 * Minute,
    },
];

// The preview has no wavesrv: the companion's open call, the agents' snapshot and the hand-off history answer with the
// invented data.
function answer(command: string, data: { blockid?: string }): unknown {
    switch (command) {
        case CompanionOpenCommand:
            return Companions[data?.blockid ?? ""] ?? null;
        case AgentStatesCommand:
            return Agents;
        case HandoffHistoryCommand:
            return { entries: History };
        default:
            return null;
    }
}

Object.assign(TabRpcClient, {
    wshRpcCall: (command: string, data: { blockid?: string }) => Promise.resolve(answer(command, data)),
});

// Two projects in the workspace, and the agents in one of them: the list stays flat and each of those cards carries the
// project chip after its name.
const Projects: WorkspaceProjectEntry[] = [
    { id: "p-website", type: "website", dir: "/preview/website", branch: "main" },
    { id: "p-desktop", type: "desktop", dir: "/preview/desktop", branch: "main" },
];
const InProject = new Set(["Augustin", "Basile"]);

for (const info of Agents) {
    const open = Unfold.includes("all") || Unfold.includes(info.firstname);
    const meta: Record<string, unknown> = { "molten:agenttree": { open } };
    if (InProject.has(info.firstname)) {
        meta["cmd:cwd"] = "/preview/website";
    }
    mockObjectForPreview<Block>(`block:${info.blockid}`, {
        otype: "block",
        oid: info.blockid,
        version: 1,
        meta: meta as MetaType,
    } as Block);
}
AgentStates.getInstance().apply(Agents);
AgentInfoModel.getInstance().load();

const ActiveTabId = Agents.find((a) => a.firstname === SelectedName)?.tabid ?? "tab-none";

// Today's view rows, drawn with ViewRow's own classes (sidebar-views.tsx), which needs the workspace's objects: the
// selected one carries the liseré on a 15 % veil, the others take 8 % on hover.
const ViewRowClass =
    "mt-sb-row relative flex min-h-[30px] w-full shrink-0 cursor-pointer items-center gap-2 rounded-6 px-2 text-left text-12 transition-colors duration-120 ease-mt";

const Views = [
    { icon: SquareTerminal, name: text("Terminal", "Terminal"), active: false },
    { icon: GitPullRequest, name: text("Review #2812", "Revue #2812"), active: true },
    { icon: FileCode, name: text("settings.tsx", "settings.tsx"), active: false },
];

function PreviewViewRows() {
    return (
        <div className="flex flex-col gap-0.5" data-testid="agent-cards-preview-views">
            {Views.map((v) => (
                <div
                    key={v.name}
                    className={cn(
                        ViewRowClass,
                        v.active
                            ? "mt-selected bg-veil/15 text-primary"
                            : "text-secondary hover:bg-veil/[0.08] hover:text-primary"
                    )}
                >
                    <v.icon className="h-3.5 w-3.5 min-w-4" aria-hidden="true" />
                    <span className="min-w-0 shrink truncate">{v.name}</span>
                </div>
            ))}
        </div>
    );
}

export function AgentCardsPreview() {
    return (
        <Provider store={globalStore}>
            <div className={cn(Clear && "p-10")} style={{ background: Desktop }}>
                <div className="p-6" style={{ background: Ground }}>
                    <div
                        className="mt-sb mt-sb-page flex flex-col gap-2"
                        style={{ width: PanelWidth }}
                        data-testid="agent-cards-preview"
                    >
                        {ShowViews ? <PreviewViewRows /> : null}
                        <AgentsSection agents={Agents} activeTabId={ActiveTabId} projects={Projects} />
                    </div>
                </div>
            </div>
        </Provider>
    );
}
