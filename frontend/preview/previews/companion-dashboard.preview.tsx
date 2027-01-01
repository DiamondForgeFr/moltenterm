// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The agent companion as the main agent's dashboard (#2441, FR-SHELL-018) on invented data, in one frame as wide as the
// companion. The frame holds the real dashboard: hero, flow, blocks and arranging mode.
// ?w=420|760|1200 the width, ?theme=light, ?agents=N more sub-agents, ?agent=waiting|idle, ?arrange=1, ?lang=fr,
// ?usage=minimal|attached the plan usage's form (#2450), ?h=N a frame N px high holding the dashboard in the scroller the
// app gives it (?scroll=end scrolled to the bottom), ?images=1 the messages name pasted images "[Image #N]" (#2455; the
// chips read a small synthetic image drawn here, ?images=none gives them none), ?tip=<test id>[&tipat=N] (or
// ?tipsel=<css selector>) a popover held open on the Nth such element (the screenshots' way of hovering),
// ?usage-agent=kimi|kimi-stale Kimi's usage (#2451, #2532: ?month-elapsed=N&month-used=N&month-worth=N the month's days
// gone, its use and what a session is worth), ?usage-labels=short|long the width of the label column
// (#2458; ?usage-labels=fable is Claude's session, week and the week of a model, ?usage-labels=nosession the same
// without the session, #2473; ?usage-session=72 the share the session's ring fills), ?rows-hidden=session,month the usage rows the
// layout starts with hidden for the provider shown (#2462), ?hide=answer,files the sections the layout starts with
// hidden and ?without=milestone,task,usage the blocks that have nothing to show (#2467: their ghosts, while arranging),
// ?files=29 the session's changed files, ?answer=long a long latest answer and ?unfold=files the blocks the layout starts
// with unfolded (#2477), ?resources=busy|loaded|calm|unknown the reading the Resources block draws (#2769; ?hide=resources
// leaves the block out), ?account=ok|mismatch the agent's account tag, and the warning when it is not the workspace's
// (#2906), ?place=<state> where the agent works, on one line (#3159, #3199): 1, failed, passed, clean, simple, behind, forked, many,
// untracked, detached, nobranch, missing or long (PlaceStates),
// ?status=searching|unsupportedagent|unsupportedformat|error the panel of an agent without a session (#3159).
// ?context=<state> the Context block (#3041): full, unasked, waiting, stopped, codex, kimi, silent, untold, long, kept, plugin,
// outside, unsure, danger, loading, error, restarting, compact, ask, clearing, question, lost, lostmore, restarted, compacted,
// cleared, noreport or refused (companion-context-mock.ts), &ctxopen=skills,servers the rows that start open and &reveal=1 the block
// asked for by the message field's figure.

import { ClientModel } from "@/app/store/client-model";
import { getApi } from "@/app/store/global";
import { globalStore } from "@/app/store/jotaiStore";
import { mockObjectForPreview } from "@/app/store/wos";
import { TabRpcClient } from "@/app/store/wshrpcutil";
import { atom } from "jotai";
import { useEffect, useRef, useState } from "react";
import type { AgentStateInfo, ResourcesView } from "../../moltenterm-shell/agent-state-model";
import { AgentStates } from "../../moltenterm-shell/agent-state-store";
import {
    setSectionHidden,
    setSectionUnfolded,
    setUsageAttached,
    setUsageMinimal,
} from "../../moltenterm-shell/companion/companion-arrange-model";
import { requestBlock } from "../../moltenterm-shell/companion/companion-block-request";
import type { ContextRowKey } from "../../moltenterm-shell/companion/companion-context-model";
import { CompanionDashboard } from "../../moltenterm-shell/companion/companion-dashboard";
import { CompanionUsageInfo, gaugesView } from "../../moltenterm-shell/companion/companion-gauges-model";
import {
    agentState as leadState,
    panelOn,
    reviewsOf,
    statesOf,
    subagent,
    ThisWorkspace,
    upcomingOf,
} from "../../moltenterm-shell/companion/companion-holds-fixture";
import {
    CompanionLayout,
    CompanionSectionId,
    DefaultCompanionLayout,
} from "../../moltenterm-shell/companion/companion-layout";
import { MilestonesView } from "../../moltenterm-shell/companion/companion-milestone-model";
import {
    CompanionOpenCommand,
    CompanionSubagent,
    CompanionView,
} from "../../moltenterm-shell/companion/companion-model";
import type { PermitState } from "../../moltenterm-shell/companion/companion-permit-model";
import { PermitModel } from "../../moltenterm-shell/companion/companion-permit-store";
import {
    busyReading,
    calmReading,
    loadedReading,
    ResourcesStates,
    unknownReading,
} from "../../moltenterm-shell/companion/companion-resources-fixture";
import { TaskView } from "../../moltenterm-shell/companion/companion-task-model";
import { CompanionTips } from "../../moltenterm-shell/companion/companion-tips";
import type { CompanionImage } from "../../moltenterm-shell/companion/companion-tips-model";
import { setUsageRowHidden } from "../../moltenterm-shell/companion/companion-usage-rows-model";
import { CompanionPanel } from "../../moltenterm-shell/companion/companion-view";
import type { CompanionViewModel } from "../../moltenterm-shell/companion/companion-view-model";
import { I18nModel, useT } from "../../moltenterm-shell/i18n/i18n";
import { EmptyKeepAwakeState } from "../../moltenterm-shell/keepawake-model";
import { KeepAwakeModel } from "../../moltenterm-shell/keepawake-store";
import { MissionPaneCommand } from "../../moltenterm-shell/pane-status";
import type { PaneState } from "../../moltenterm-shell/status-bar-model";
import { WorktreeMetaKey } from "../../moltenterm-shell/worktree-model";
import { installAgentAccountsMock } from "../mock/agent-accounts-mock";
import { contextPreviewModel } from "../mock/companion-context-mock";
import { installPreviewRpc } from "../mock/preview-rpc";

import "../../moltenterm-shell/molten-button.css";
import "../../moltenterm-shell/moltenterm-shell.css";
import "../../moltenterm-shell/suite/button.css";

const Min = 60 * 1000;
const Hour = 60 * Min;
const Now = Date.now();

const query = new URLSearchParams(globalThis.location?.search);
if (query.get("lang")) {
    I18nModel.getInstance().setLanguageSetting(query.get("lang"));
}
if (query.get("theme") === "light") {
    globalThis.document?.documentElement.classList.add("mt-light", "df-light");
}
const Width = Number(query.get("w")) || 760;
const Extra = Number(query.get("agents")) || 0;
const AgentMode = query.get("agent") ?? "running";
const UsageForm = query.get("usage");
const FrameHeight = Number(query.get("h")) || 0;
const Images = query.get("images");
const HeldTip = query.get("tip");
const HeldSelector = query.get("tipsel");
const HeldTipAt = Number(query.get("tipat")) || 0;

// A small synthetic picture (a drawing of a settings page) for the chips of ?images=1: nothing of anyone's.
function syntheticImage(n: number): Promise<CompanionImage> {
    if (Images === "none") {
        return Promise.reject(new Error("no such image"));
    }
    const canvas = document.createElement("canvas");
    canvas.width = 640;
    canvas.height = 400;
    const ctx = canvas.getContext("2d");
    const fill = ctx.createLinearGradient(0, 0, 640, 400);
    fill.addColorStop(0, "#27303f");
    fill.addColorStop(1, "#4a3a5c");
    ctx.fillStyle = fill;
    ctx.fillRect(0, 0, 640, 400);
    ctx.fillStyle = "rgba(255,255,255,0.12)";
    ctx.fillRect(24, 24, 160, 352);
    for (let i = 0; i < 6; i++) {
        ctx.fillStyle = i === n % 6 ? "rgba(255,170,90,0.85)" : "rgba(255,255,255,0.35)";
        ctx.fillRect(40, 48 + i * 40, 128, 14);
        ctx.fillStyle = "rgba(255,255,255,0.22)";
        ctx.fillRect(216, 48 + i * 40, 280 + ((i * 53) % 120), 14);
    }
    ctx.fillStyle = "rgba(255,255,255,0.8)";
    ctx.font = "20px sans-serif";
    ctx.fillText(`Synthetic screenshot #${n}`, 216, 352);
    return Promise.resolve({ mime: "image/png", data: canvas.toDataURL("image/png").split(",")[1] });
}

const imagesOn = Images != null;

// ?rows-hidden=session,month (#2462): the usage rows the layout starts with hidden, for the provider of the usage shown.
const RowsHidden = (query.get("rows-hidden") ?? "").split(",").filter((id) => id !== "");

// ?hide=answer,files (#2467): the sections the layout starts with hidden; ?without=milestone,task,usage: the blocks that
// have nothing to show.
const HiddenSections = (query.get("hide") ?? "").split(",").filter((id) => id !== "") as CompanionSectionId[];
const Without = (query.get("without") ?? "").split(",").filter((id) => id !== "");
// ?unfold=files,topics (#2477): the blocks the layout starts with unfolded (a block taller than 500 px is capped until then);
// ?files=29 the changed files the session holds (the ten of the fixture, then files outside the project).
const UnfoldedSections = (query.get("unfold") ?? "").split(",").filter((id) => id !== "") as CompanionSectionId[];
const FileCount = Number(query.get("files")) || 0;
const ContextFixture = {
    model: contextPreviewModel(query.get("context") ?? "full", Now),
    open: (query.get("ctxopen") ?? "").split(",").filter((key) => key !== "") as ContextRowKey[],
    now: Now,
};

function startLayout(): CompanionLayout {
    const base =
        UsageForm === "attached"
            ? setUsageAttached(setUsageMinimal(DefaultCompanionLayout, true), true)
            : setUsageMinimal(DefaultCompanionLayout, UsageForm === "minimal");
    const reported = usageFixture().snapshot.windows.map((w) => w.id);
    const rows = RowsHidden.reduce((layout, id) => setUsageRowHidden(layout, UsageProvider, id, true, reported), base);
    const hidden = HiddenSections.reduce((layout, id) => setSectionHidden(layout, id, true), rows);
    return UnfoldedSections.reduce((layout, id) => setSectionUnfolded(layout, id, true), hidden);
}

const Names = ["Jade", "Noah", "Lou", "Ines", "Arthur", "Lena", "Sacha", "Mael", "Rose", "Hugo"];
const Tasks = [
    "Read the labels in English again",
    "Time the filter over 400 options",
    "Fix the order of imported sections",
    "Add the search's keyboard shortcuts",
    "Check the contrast in the light theme",
    "Write the search's documentation",
    "Clean the old settings up",
    "Test the import of a broken file",
    "Translate the options' descriptions",
    "Profile the page's first render",
];

const subagents: CompanionSubagent[] = [
    {
        id: "olivia",
        description: "#815 Wire the filter into the page",
        kind: "general-purpose",
        model: "claude-sonnet-4-5",
        effort: "medium",
        branch: "feature/815-settings-filter",
        state: "running",
        started: Now - 9 * Min,
    },
    {
        id: "malo",
        description: "Find the labels without a translation",
        kind: "Explore",
        model: "claude-haiku-4-5",
        effort: "low",
        background: true,
        state: "running",
        started: Now - 2 * Min,
    },
    { id: "ines", description: "Read the settings page", state: "done", started: Now - 30 * Min, ended: Now - 8 * Min },
    ...Array.from({ length: Extra }, (_, i): CompanionSubagent => {
        const linked = i % 2 === 0;
        return {
            id: `extra-${i}`,
            description: `${linked ? `#${850 + i} ` : ""}${Tasks[i % Tasks.length]}`,
            kind: i % 3 === 0 ? "Explore" : "general-purpose",
            model: i % 2 ? "claude-haiku-4-5" : "claude-sonnet-4-5",
            effort: i % 2 ? "low" : "medium",
            branch: linked ? `feature/${850 + i}-${Names[i % Names.length].toLowerCase()}` : undefined,
            background: i % 3 === 0,
            state: "running",
            started: Now - (i + 1) * Min,
        };
    }),
];

const ticket = (number: number, title: string) => ({
    number,
    title,
    url: `https://github.com/example/lantern/issues/${number}`,
});

const milestones: MilestonesView = {
    dir: "/work/lantern",
    state: "ok",
    milestones: [
        {
            number: 4,
            title: "1.4.0",
            url: "https://github.com/example/lantern/milestone/4",
            open: 12 + Math.ceil(Extra / 2),
            closed: 34,
            due: Now - 2 * 24 * Hour,
            remaining: 12 + Math.ceil(Extra / 2),
            loaded: true,
            tickets: [
                ticket(812, "Search the settings"),
                ticket(815, "The filter folds the sections without a match"),
                ...Array.from({ length: Math.ceil(Extra / 2) }, (_, i) => ticket(850 + 2 * i, Tasks[(2 * i) % 10])),
                ticket(821, "The search shortcut puts the cursor in the field"),
                ticket(824, "Imported settings keep their order"),
                ticket(827, "An unknown setting shows read-only"),
                ticket(829, "The search ignores accents"),
                { ...ticket(830, "A deep link opens one option"), status: "In review" },
                // In progress on the board with nobody at work on it: idle (#2454). wavesrv already left the epics out.
                { ...ticket(833, "Recent options come first"), status: "In progress" },
                ticket(818, "Export the settings to a file"),
            ],
        },
        { number: 5, title: "1.5.0", open: 8, closed: 0, remaining: 8, tickets: [] },
    ],
};

// ?usage-session=72 (#2473): the share of the session the ring fills, which then resets in 1 h 48 min (35 %, in 3 h, without).
const SessionUsed = Number(query.get("usage-session")) || 0;

const usage: CompanionUsageInfo = {
    blockid: "preview-terminal",
    agent: "claude",
    pageurl: "https://claude.ai/settings/usage",
    pagename: "Claude usage",
    hasgauges: true,
    gauges: "enabled",
    sourcename: "Claude Code status line",
    snapshot: {
        agent: "claude",
        source: "claude-statusline",
        readat: Now - 2 * Min,
        windows: [
            {
                id: "session",
                label: "Current session",
                usedpercent: SessionUsed || 35,
                resetsat: Now + (SessionUsed ? 108 * Min : 3 * Hour),
                windowmins: 300,
            },
            { id: "week", label: "This week", usedpercent: 63, resetsat: Now + 4 * 24 * Hour, windowmins: 10080 },
            { id: "opus", label: "Opus this week", usedpercent: 12, resetsat: Now + 4 * 24 * Hour, windowmins: 10080 },
        ],
    },
};

// ?usage-agent=kimi|kimi-stale (#2451): Kimi's managed usage, a 5-hour window and the month, which reads like a week, one
// calendar week at a time (#2532); kimi-stale is the same reading kept 40 min after its token expired. The month is
// ?month-elapsed=N days after its reset (10 by default), ?month-used=N percent used (31) and, with ?month-worth=N (what a
// full session is worth in percent of the month), the share the sessions left can no longer use is lost.
const UsageAgent = query.get("usage-agent") ?? "";
// The provider whose plan the usage shows, the key of the rows the layout hides (#2462).
const UsageProvider = UsageAgent.startsWith("kimi") ? "kimi" : "claude";
const MonthReset = (() => {
    const elapsed = Number(query.get("month-elapsed") ?? 10);
    const d = new Date(Now - elapsed * 24 * Hour);
    d.setHours(1, 0, 0, 0);
    d.setMonth(d.getMonth() + 1);
    return d.getTime();
})();
const MonthUsed = Number(query.get("month-used") ?? 31);
const MonthWorth = Number(query.get("month-worth") ?? 0);

function kimiUsage(stale: boolean, monthReset = MonthReset): CompanionUsageInfo {
    return {
        blockid: "preview-terminal",
        agent: "kimi",
        pageurl: "https://www.kimi.ai/code/console",
        pagename: "Kimi usage",
        hasgauges: true,
        gauges: "enabled",
        sourcename: "Kimi Code managed usage endpoint",
        snapshot: {
            agent: "kimi",
            source: "kimi-oauth",
            readat: Now - (stale ? 40 : 2) * Min,
            stale: stale ? "tokenexpired" : undefined,
            windows: [
                {
                    id: "session",
                    label: "Current session",
                    usedpercent: SessionUsed || 0.15,
                    resetsat: Now + (SessionUsed ? 108 * Min : Hour + 20 * Min),
                    windowmins: 300,
                },
                {
                    id: "month",
                    label: "This month",
                    usedpercent: MonthUsed,
                    resetsat: monthReset,
                    sessionworth: MonthWorth || undefined,
                    sessionmins: MonthWorth ? 300 : undefined,
                },
            ],
        },
    };
}

// ?usage-labels=short|long (#2458): the label column of Claude's rows. short is the week alone, the shortest label there
// is; long adds a window whose label is longer than the column's cap, which cuts it.
const UsageLabels = query.get("usage-labels") ?? "";

function usageFixture(): CompanionUsageInfo {
    if (UsageAgent === "kimi" || UsageAgent === "kimi-stale") {
        return kimiUsage(UsageAgent === "kimi-stale");
    }
    if (UsageLabels === "fable" || UsageLabels === "nosession") {
        const [session, week] = usage.snapshot.windows;
        return {
            ...usage,
            snapshot: {
                ...usage.snapshot,
                windows: [
                    ...(UsageLabels === "fable" ? [session] : []),
                    week,
                    {
                        id: "model:fable",
                        label: "This week (Fable)",
                        usedpercent: 12,
                        resetsat: Now + 4 * 24 * Hour,
                        windowmins: 10080,
                    },
                ],
            },
        };
    }
    if (UsageLabels === "short") {
        return {
            ...usage,
            snapshot: { ...usage.snapshot, windows: usage.snapshot.windows.filter((w) => w.id === "week") },
        };
    }
    if (UsageLabels === "long") {
        return {
            ...usage,
            snapshot: {
                ...usage.snapshot,
                windows: [
                    ...usage.snapshot.windows.slice(0, 2),
                    {
                        id: "model:extended",
                        label: "This week (Extended Opus limits)",
                        usedpercent: 28,
                        resetsat: Now + 4 * 24 * Hour,
                        windowmins: 10080,
                    },
                ],
            },
        };
    }
    return usage;
}

const task: TaskView = {
    workspaceid: "ws-preview",
    path: "/work/lantern/.molten/task.md",
    exists: true,
    updated: Now - 40 * Min,
    versions: 2,
    redactions: 0,
    transcript: { agent: "claude", session: "s0", path: "/work/sessions/s0.jsonl" },
    sections: [
        {
            name: "Goal",
            owner: "auto",
            text: "Ship the settings search (#812) before the 1.4.0 freeze, without breaking the settings import.",
        },
        { name: "Plan and progress", owner: "auto", text: "- [x] a\n- [x] b\n- [x] c\n- [ ] d\n- [ ] e" },
        { name: "Next steps", owner: "auto", text: "- Write the filter's tests" },
        { name: "Last transcript", owner: "auto", text: "- Agent: Claude Code" },
    ],
} as TaskView;

// ?resources=busy|loaded|calm|unknown (#2769): the reading of this computer the Resources block draws, on the invented
// numbers of the validated mockup: busy (both heavy-work slots taken, one by an agent of another workspace, one run queued
// and one outside the queue), loaded (the computer is loaded and the agents are at their ceiling), calm (nothing taken) and
// unknown (the system tells too little).
const ResourcesReadings: Record<string, (now: number) => ResourcesView> = {
    busy: busyReading,
    loaded: loadedReading,
    calm: calmReading,
    unknown: unknownReading,
};
const ResourcesReading = (ResourcesReadings[query.get("resources") ?? "busy"] ?? busyReading)(Now);

// Another lead of the workspace, whose sub-agent holds #818: the milestone's "Taken by others" group.
const bastien = leadState("bastien", "claude", "Claude Code", "Bastien");
const holds = {
    upcoming: upcomingOf([panelOn(bastien, "develop"), subagent(bastien, 818)]),
    states: statesOf(bastien),
    // #830 is In review with its open pull request: the "To review" group (#2454).
    reviews: reviewsOf({
        number: 912,
        ticket: 830,
        branch: "feature/830-deep-link",
        url: "https://github.com/example/lantern/pull/912",
    }),
};

const agentState: AgentStateInfo = {
    blockid: "preview-terminal",
    agent: "claude",
    agentname: "Claude Code",
    firstname: "Hazel",
    workspaceid: ThisWorkspace,
    state: AgentMode === "waiting" ? "waiting" : AgentMode === "idle" ? "idle" : "working",
    model: "claude-opus-4-5",
    modelname: "Opus",
    effort: "high",
    version: 1,
};

const view: CompanionView = {
    blockid: "preview-terminal",
    version: 1,
    status: "live",
    agent: UsageProvider,
    agentname: "Claude Code",
    usage: { pageurl: "https://claude.ai/settings/usage", pagename: "Claude usage" } as CompanionView["usage"],
    session: {
        path: "/work/sessions/s1.jsonl",
        linkedby: "hook",
        branch: "feature/812-settings-search",
        started: Now - 52 * Min,
        lastprompt: Now - 12 * Min,
        title: "Redo the settings page: each option says what it changes, a search filters the options as you type, and the translations follow in both languages.",
    },
    earlier: [{ path: "/work/sessions/s0.jsonl" }, { path: "/work/sessions/sa.jsonl" }] as CompanionView["earlier"],
    todos: [
        { text: "Read the current settings page", status: "completed", at: Now - 45 * Min },
        { text: "Write requirement FR-SET-021", status: "completed", at: Now - 32 * Min },
        { text: "Build the search index", status: "completed", at: Now - 19 * Min },
        { text: "Write the search filter's tests", status: "in_progress", at: Now - 6 * Min },
        { text: "#815 Wire the filter into the page", status: "in_progress", at: Now - 9 * Min },
        { text: "Translate the new labels", status: "pending" },
        { text: "Review and open the pull request", status: "pending" },
    ],
    todosAt: Now - Min,
    subagents,
    pending:
        AgentMode === "waiting"
            ? [
                  {
                      id: "p1",
                      tool: "Bash",
                      args: '{"command":"npm run test -- src/settings/__tests__/search-index.test.ts --reporter=verbose"}',
                  },
              ]
            : undefined,
    topics: [
        {
            text: "Write the filter's tests: case, accents, synonyms, and a hidden option that never shows.",
            files: 4,
            last: Now - 3 * Min,
        },
        {
            text: "Build the index from the labels and the descriptions, in both languages.",
            files: 3,
            last: Now - 22 * Min,
        },
        { text: "Write the search requirement before coding.", files: 1, last: Now - 34 * Min },
        { text: "Redo the settings page: each option says what it changes…", last: Now - 40 * Min },
        { text: "Show me the settings without a description.", last: Now - 55 * Min },
        { text: "List the 1.4.0 tickets that touch the settings.", last: Now - 62 * Min },
    ],
    answers: [
        { index: 1, preview: "" },
        { index: 2, preview: "" },
        { index: 3, preview: "" },
    ],
    latest: {
        index: 3,
        markdown:
            "I built the settings' search index (`search-index.ts`): each option is indexed by its label, its description and its keywords, in both languages.\n\nThe tests cover case, accents and synonyms. The filter still has to be wired into the page.\n\n**What changes for you**\n\n- The search field filters the options as you type.\n- A section without a match folds, its title stays visible.\n- The shortcut puts the cursor in the field.\n- A hidden option never shows in the results.\n\nNext: Olivia wires the filter (#815) while I write the last tests. I will show you the page once both are green.",
    },
    files: [
        { path: "/work/lantern/src/settings/settings-page.tsx", kind: "update", added: 84, removed: 31, edits: 3 },
        { path: "/work/lantern/src/settings/search-index.ts", kind: "add", added: 142, removed: 0, edits: 2 },
        {
            path: "/work/lantern/src/settings/__tests__/search-index.test.ts",
            kind: "add",
            added: 96,
            removed: 0,
            edits: 1,
        },
        { path: "/work/lantern/locales/fr.json", kind: "update", added: 12, removed: 2, edits: 1 },
        { path: "/work/lantern/locales/en.json", kind: "update", added: 12, removed: 2, edits: 1 },
        { path: "/work/lantern/docs/settings.md", kind: "update", added: 18, removed: 4, edits: 1 },
        { path: "/work/lantern/src/settings/legacy-filter.ts", kind: "delete", added: 0, removed: 57, edits: 1 },
        { path: "/tmp/lantern-fixture/seed.json", kind: "add", added: 40, removed: 0, edits: 1 },
        {
            path: "/private/tmp/agent-501/-work-lantern/1f0c2a9e-4b7d-4c1e-9a52-7d3e8f60b1c4/scratchpad/ticket-usage-slim.md",
            kind: "add",
            added: 31,
            removed: 0,
            edits: 1,
        },
        {
            path: "/home/dev/.agent/projects/-work-lantern-settings/memory/settings-search-decisions.md",
            kind: "update",
            added: 6,
            removed: 2,
            edits: 1,
        },
    ],
};

// ?files=29 (#2477): files outside the project, as a session that wrote notes and fixtures in the agent's folders leaves.
const OutsideFolders = ["scratchpad", "contexts-mock/project", "approve-mock/project", "usage-ring-mock/project"];
const OutsideNames = ["ticket-search.md", "Main.dc.html", "canvas.json", "settings-notes.md", "fixture.json"];

function moreFiles(total: number): CompanionView["files"] {
    const rows = view.files.slice(0, Math.min(total, view.files.length));
    return rows.concat(
        Array.from({ length: Math.max(0, total - rows.length) }, (_, i) => ({
            path: `/private/tmp/agent-501/-work-lantern/1f0c2a9e/${OutsideFolders[i % OutsideFolders.length]}/${i}-${OutsideNames[i % OutsideNames.length]}`,
            kind: "add",
            added: 20 + ((i * 37) % 160),
            removed: 0,
            edits: 1,
        }))
    );
}

// ?permit=held|codex|settings|denylist|restart|unavailable (#2474): the agent waits on a permission request the companion holds
// (held: Claude Code, 1:52 left; codex: 0:12 left; denylist: a force push, terminal only, with the reason), on one the
// transcript shows of a run that cannot be held (restart, with ?agent=waiting), or its session cannot be set to approve
// (unavailable). ?autonomy=15m|hour|tonight|always: the session approves its own requests (7 so far), the main agent block
// in steel blue. ?autolist=1 opens the list of what it approved, ?menu=1 the Permissions menu.
const PermitFixture = query.get("permit") ?? "";
const AutonomyFixture = query.get("autonomy") ?? "";

function seedPermit() {
    const model = PermitModel.getInstance();
    const block = "preview-terminal";
    const requests: PermitState["requests"] = [];
    const command = "npm run test -- src/settings/__tests__/search-index.test.ts --reporter=verbose";
    if (PermitFixture === "held" || PermitFixture === "codex") {
        requests.push({
            id: "r1",
            blockid: block,
            sessionid: "s1",
            agent: PermitFixture === "codex" ? "codex" : "claude",
            tool: "Bash",
            toolinput: { command },
            cwd: "/work/lantern",
            at: Now,
            state: "held",
            deadline: Now + (PermitFixture === "codex" ? 12_000 : 112_000),
        });
    }
    // settings (#3217): a change of an agent's own settings, left by an automatic mode.
    if (PermitFixture === "settings") {
        requests.push({
            id: "r3",
            blockid: block,
            sessionid: "s1",
            agent: "claude",
            tool: "Edit",
            toolinput: { file_path: ".claude/settings.json", old_string: '"deny": ["Bash"]', new_string: '"deny": []' },
            cwd: "/work/lantern",
            at: Now,
            state: "held",
            automatic: true,
            reason: "may change an agent's own protections: .claude/settings.json",
            reasontext: { code: "keepawake.deny.protection", vars: { detail: ".claude/settings.json" } },
        });
    }
    if (PermitFixture === "denylist") {
        requests.push({
            id: "r2",
            blockid: block,
            sessionid: "s1",
            agent: "claude",
            tool: "Bash",
            toolinput: { command: "git push --force origin main" },
            cwd: "/work/lantern",
            at: Now,
            state: "terminal",
            reason: "force push or deletion of a main branch: main",
            reasontext: { code: "keepawake.deny.forcepush", vars: { detail: "main" } },
        });
    }
    const period: Record<string, number> = { "15m": 15 * Min, hour: Hour, tonight: 7 * Hour, always: 0 };
    const autonomy: PermitState["autonomy"] = [];
    if (AutonomyFixture in period) {
        const always = AutonomyFixture === "always";
        // Half a minute over the whole minutes, so that the chip reads "52 min left" for a minute after the page loads.
        const until = always ? undefined : Now + (AutonomyFixture === "15m" ? 12 * Min : 52 * Min) + 30_000;
        autonomy.push({
            blockid: block,
            sessionid: "s1",
            agent: "claude",
            mode: always ? "always" : "for",
            since: always ? Now - 38 * Min : until - period[AutonomyFixture],
            until,
            approved: 7,
        });
    }
    globalStore.set(model.stateAtom, { version: 1, requests, autonomy });
    const unavailable = PermitFixture === "unavailable";
    globalStore.set(model.watchesAtom, {
        [block]: {
            blockid: block,
            available: !unavailable,
            holds: PermitFixture !== "restart" && !unavailable,
            reason: unavailable ? "it was started outside MoltenTerm's launcher" : undefined,
            reasontext: unavailable ? { code: "keepawake.session.nolauncher" } : undefined,
        },
    });
    const approvals = [
        "npm run test",
        "git status",
        "rg -n search src",
        "npm run lint",
        "git diff --stat",
        "ls src",
        "cat package.json",
    ];
    globalStore.set(KeepAwakeModel.getInstance().stateAtom, {
        ...EmptyKeepAwakeState,
        version: 1,
        approvals: approvals.map((detail, i) => ({
            id: `p${i}`,
            at: Now - (i + 1) * 40_000,
            blockid: block,
            sessionid: "s1",
            agent: "claude",
            tool: "Bash",
            detail,
            outcome: "approved" as const,
            source: "autonomous" as const,
        })),
    });
}

if (PermitFixture || AutonomyFixture) {
    seedPermit();
}

// ?account=ok|mismatch (#2906): Claude Code has three accounts and the workspace names Pro; the agent runs on Pro (ok) or on
// Perso (mismatch), which adds the warning and its "Reopen on Pro" button under the line of the agent.
const AccountFixture = query.get("account") ?? "";

function seedAccounts() {
    installAgentAccountsMock("multi", {
        "preview-terminal": { agent: "claude", accountid: AccountFixture === "mismatch" ? "perso" : "pro" },
    });
    mockObjectForPreview<Workspace>(`workspace:${ThisWorkspace}`, {
        otype: "workspace",
        oid: ThisWorkspace,
        version: 1,
        name: "Lantern",
        icon: "briefcase",
        color: "#5b8def",
        tabids: [],
        activetabid: "",
        meta: { "molten:accounts": { claude: "pro" } } as MetaType,
    });
}

if (AccountFixture) {
    seedAccounts();
}

// ?place=1 (#3159): the terminal's folder answers its probe, a linked worktree with its branch, checks and pull request, so the
// card says where the agent works; the other states are what differs from that answer.
const PlaceFixture = query.get("place") ?? "";
const Clean: Partial<PaneState> = { ahead: 0, dirty: false };
const PlaceStates: Record<string, Partial<PaneState>> = {
    failed: { ci: "failure" },
    passed: { ci: "success", pr: { number: 816, title: "Settings: search the options", url: "" }, ...Clean },
    clean: { ci: "", pr: null, ...Clean },
    simple: { ci: "", pr: null, worktree: false, branch: "develop", ...Clean },
    behind: { ...Clean, behind: 3 },
    forked: { behind: 1 },
    many: { ahead: 128, behind: 47 },
    untracked: { upstream: "", ahead: 1, dirty: false },
    detached: { branch: "", detached: true, detachedbranch: "develop", upstream: "", ahead: 0, dirty: false },
    nobranch: { branch: "", detached: true, upstream: "", ahead: 2 },
    missing: { worktree: false, linked: { path: "", missing: true } },
    outside: {
        dir: "/home/demo/Projects/lantern/packages/theme",
        worktree: false,
        linked: { path: "", branch: "feature/812-settings-search", inside: false },
    },
    long: {
        name: "lantern-settings-and-preferences-for-every-workspace-of-the-team",
        branch: "feature/812-settings-search-with-a-name-that-says-everything-it-changes-in-the-settings-page",
        pr: null,
    },
};

// ?status=searching|unsupportedagent|unsupportedformat|error (#3159): the real panel over that answer of wavesrv, an agent that
// runs and has no session to show, under its card and where it works.
const StatusFixture = query.get("status") ?? "";

function seedPlace() {
    const home = "/home/demo";
    const cwd = `${home}/Projects/lantern/.worktrees/settings-search`;
    (getApi() as { getHomeDir: () => string }).getHomeDir = () => home;
    mockObjectForPreview<Block>("block:preview-terminal", {
        otype: "block",
        oid: "preview-terminal",
        version: 1,
        meta: {
            view: "term",
            "cmd:cwd": PlaceStates[PlaceFixture]?.dir ?? cwd,
            ...(PlaceStates[PlaceFixture]?.linked != null ? { [WorktreeMetaKey]: cwd } : {}),
        } as MetaType,
    } as Block);
    installPreviewRpc("preview-companion-tab");
    const pane: PaneState = {
        dir: cwd,
        root: cwd,
        project: "/work/lantern",
        name: "lantern",
        branch: "feature/812-settings-search",
        sha: "4be1c0de9a51",
        upstream: "origin/feature/812-settings-search",
        ahead: 2,
        dirty: true,
        worktree: true,
        ci: "running",
        pr: { number: 816, title: "Settings: search the options", url: "https://example.test/pull/816", draft: true },
        prknown: true,
        ...PlaceStates[PlaceFixture],
    };
    TabRpcClient.wshRpcCall = async (command: string) => {
        switch (command) {
            case MissionPaneCommand:
                return pane;
            case CompanionOpenCommand:
                return { blockid: "preview-terminal", version: 1, status: StatusFixture, agentname: "Claude Code" };
            default:
                return null;
        }
    };
}

if (PlaceFixture || StatusFixture) {
    seedPlace();
}

const noSessionModel = {
    blockId: "preview-companion",
    targetAtom: atom("preview-terminal"),
    historyAtom: atom(false),
    integrationAtom: atom(false),
    arrangeAtom: atom(false),
} as unknown as CompanionViewModel;

if (StatusFixture) {
    mockObjectForPreview<Client>("client:preview", { otype: "client", oid: "preview", version: 1, meta: {} } as Client);
    ClientModel.getInstance().initialize("preview");
    AgentStates.getInstance().apply([agentState]);
}

function NoSessionPreview() {
    return (
        <div className="p-4" data-testid="companion-dashboard-preview">
            <div
                className="flex flex-col overflow-hidden rounded-6 border border-border"
                style={{ width: Width, height: FrameHeight > 0 ? FrameHeight : 620 }}
                data-testid="companion-frame"
            >
                <CompanionPanel {...({ model: noSessionModel } as ViewComponentProps<CompanionViewModel>)} />
            </div>
        </div>
    );
}

// ?images=1: the messages the companion shows name pasted images.
function withImages(v: CompanionView): CompanionView {
    return {
        ...v,
        session: {
            ...v.session,
            title: "Redo the settings page like [Image #1]: each option says what it changes, and a search filters them as you type.",
        },
        topics: v.topics.map((topic, i) =>
            i === 0
                ? {
                      ...topic,
                      text: "Write the filter's tests, then compare the page with [Image #2] and [Image #3].",
                      at: Now - 3 * Min,
                  }
                : topic
        ),
        latest: {
            ...v.latest,
            at: Now - Min,
            markdown: v.latest.markdown
                .replace("I built", "As in [Image #2], I built")
                .replace(
                    "- The search field filters the options as you type.",
                    "- The search field filters the options as you type, as in [Image #3]."
                ),
        },
    };
}

const withImagesView = imagesOn ? withImages(view) : view;
const withFilesView = FileCount > 0 ? { ...withImagesView, files: moreFiles(FileCount) } : withImagesView;
// ?answer=long (#2477): an answer five times as long, which the block's cap folds behind a plain "Show all".
const withAnswerView: CompanionView =
    query.get("answer") === "long"
        ? {
              ...withFilesView,
              latest: {
                  ...withFilesView.latest,
                  markdown: Array.from({ length: 5 }, () => withFilesView.latest.markdown).join("\n\n---\n\n"),
              },
          }
        : withFilesView;
const shownView: CompanionView = Without.includes("usage") ? { ...withAnswerView, usage: undefined } : withAnswerView;

export function CompanionDashboardPreview() {
    return StatusFixture ? <NoSessionPreview /> : <DashboardPreview />;
}

function DashboardPreview() {
    const [layout, setLayout] = useState<CompanionLayout>(startLayout);
    const [arranging, setArranging] = useState(query.get("arrange") === "1");
    const arrangeRef = useRef<HTMLButtonElement>(null);
    const scrollRef = useRef<HTMLDivElement>(null);
    const none = () => {};
    // The usage reads its words when the language is loaded.
    useT();
    // The blocks are placed after the first paint: the bottom is looked for until it stops moving.
    useEffect(() => {
        const scroller = scrollRef.current;
        if (scroller == null || query.get("scroll") !== "end") {
            return;
        }
        const timer = setInterval(() => {
            scroller.scrollTop = scroller.scrollHeight;
        }, 100);
        return () => clearInterval(timer);
    }, []);
    // ?menu=1 opens the Permissions menu, ?autolist=1 the list of what the session approved (#2474).
    useEffect(() => {
        const opens = [
            query.get("menu") === "1" && "companion-permit-tool",
            query.get("autolist") === "1" && "companion-autoline-toggle",
        ].filter(Boolean);
        if (opens.length === 0) {
            return;
        }
        let tries = 0;
        const timer = setInterval(() => {
            const buttons = opens.map((id) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`));
            if (buttons.every((b) => b != null)) {
                buttons.forEach((b) => b.click());
                clearInterval(timer);
            } else if (++tries > 100) {
                clearInterval(timer);
            }
        }, 150);
        return () => clearInterval(timer);
    }, []);
    // ?reveal=1|agents: the context's figure, or the agents, of the message field is pressed once the dashboard is drawn.
    useEffect(() => {
        const reveal = query.get("reveal");
        if (reveal !== "1" && reveal !== "agents") {
            return;
        }
        const section = reveal === "agents" ? "agents" : "context";
        const timer = setTimeout(() => requestBlock("preview-terminal", section), 500);
        return () => clearTimeout(timer);
    }, []);
    // ?tip=<test id>: the pointer rests on the element once the blocks are placed, as a screenshot needs it.
    useEffect(() => {
        if (!HeldTip && !HeldSelector) {
            return;
        }
        let tries = 0;
        const timer = setInterval(() => {
            const element = document.querySelectorAll(HeldSelector || `[data-testid="${HeldTip}"]`)[HeldTipAt];
            if (element != null) {
                element.dispatchEvent(new PointerEvent("pointerover", { bubbles: true, pointerType: "mouse" }));
                clearInterval(timer);
            } else if (++tries > 100) {
                clearInterval(timer);
            }
        }, 150);
        return () => clearInterval(timer);
    }, []);
    return (
        <div className="p-4" data-testid="companion-dashboard-preview">
            <div
                className="flex flex-col overflow-hidden rounded-6 border border-border"
                style={{ width: Width, height: FrameHeight > 0 ? FrameHeight : undefined }}
                data-testid="companion-frame"
            >
                <div
                    ref={scrollRef}
                    className={
                        FrameHeight > 0
                            ? "flex h-full min-h-0 w-full flex-col overflow-y-auto"
                            : "flex min-h-0 w-full flex-col"
                    }
                    data-testid="companion-scroll"
                >
                    <CompanionTips target="preview-terminal" session="s1" loadImage={syntheticImage}>
                        <CompanionDashboard
                            view={shownView}
                            target="preview-terminal"
                            companionId="preview-companion"
                            agentState={agentState}
                            provider=""
                            dir=""
                            folder="/work/lantern"
                            layout={layout}
                            onSaveLayout={setLayout}
                            arranging={arranging}
                            onArrange={() => setArranging(true)}
                            onLeaveArranging={() => setArranging(false)}
                            arrangeRef={arrangeRef}
                            integrationDetails={true}
                            persistentIntegration={false}
                            onIntegration={none}
                            onHistory={none}
                            onBackToCurrent={none}
                            fixtures={{
                                milestones: Without.includes("milestone")
                                    ? { dir: "/work/lantern", state: "none" }
                                    : milestones,
                                holds,
                                usage: Without.includes("usage") ? undefined : gaugesView(usageFixture(), Now),
                                task: Without.includes("task") ? undefined : task,
                                resources: { view: ResourcesReading, states: ResourcesStates },
                                context: ContextFixture,
                            }}
                        />
                    </CompanionTips>
                </div>
            </div>
        </div>
    );
}
