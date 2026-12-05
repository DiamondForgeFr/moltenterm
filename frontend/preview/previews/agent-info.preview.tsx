// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// An agent's "Everything about" window as the suite's blocks (#2641) on invented data: the linked agents, the pages shared
// with it, its commands, what it can use, its sub-agents, drawn by the window's own blocks inside the suite dialog frame
// and its two columns. ?lang=fr shows French, ?theme=light the light theme, ?w= the dialog's width (1080 by default; under
// 900 the columns stack), ?connections=1 opens the Connections block's place.

import { globalStore } from "@/app/store/jotaiStore";
import { Provider } from "jotai";
import {
    LinkedBlock,
    PagesBlock,
    ToolkitBlock,
    type AgentInfoContext,
} from "../../moltenterm-shell/agent-info/agent-info-window";
import { serverRows } from "../../moltenterm-shell/agent-info/agent-toolkit-model";
import { SubagentsSection } from "../../moltenterm-shell/agent-info/subagents-section";
import type { BlockLinks } from "../../moltenterm-shell/agent-links/agent-links-model";
import type { AgentStateInfo } from "../../moltenterm-shell/agent-state-model";
import type { CompanionView } from "../../moltenterm-shell/companion/companion-model";
import { DialogFrame } from "../../moltenterm-shell/dialog-frame";
import { I18nModel } from "../../moltenterm-shell/i18n/i18n";
import { Tag } from "../../moltenterm-shell/suite/labels";
import { SectionBlock } from "../../moltenterm-shell/suite/suite";
import { suiteIcon } from "../../moltenterm-shell/suite/suite-icons";

import "../../moltenterm-shell/molten-button.css";
import "../../moltenterm-shell/moltenterm-shell.css";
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
// Literal classes, so Tailwind finds them: ?w=760 is the narrow dialog.
const WidthClass = params.get("w") === "760" ? "w-[760px]" : "w-[1080px]";

const Now = Date.now();
const Hour = 3_600_000;

const Info = { blockid: "ada", state: "idle", agent: "claude", firstname: "Ada" } as AgentStateInfo;
const Ctx = { blockId: "ada", info: Info, close: () => {} } as unknown as AgentInfoContext;

const Linked = [
    {
        blockId: "grace",
        dir: "out" as const,
        name: "Grace",
        goal: text("reviews the search index", "relit l'index de recherche"),
        at: Now,
        count: 1,
        workspaceId: "w1",
    },
    {
        blockId: "linus",
        dir: "in" as const,
        name: "Linus",
        goal: text("handed work to this agent", "lui a confié du travail"),
        at: Now,
        count: 2,
        workspaceId: "w1",
    },
];

const Pages = [
    {
        panelBlockId: "b1",
        tabId: "t1",
        browserTabId: "p1",
        title: text("Release checklist", "Liste de sortie"),
        url: "https://example.test/checklist",
        shared: true,
    },
];

const Toolkit = {
    status: "ready" as const,
    toolkit: {
        supported: true,
        servers: [],
        skills: [
            {
                name: "release-notes",
                description: text("Writes the notes of a release", "Écrit les notes d'une version"),
                scope: "user" as const,
            },
            {
                name: "test-plan",
                description: text("Plans the tests of a change", "Planifie les tests d'un changement"),
                scope: "project" as const,
            },
        ],
        plugins: [{ name: "kit", scope: "user" as const, enabled: true }],
    },
};

// The MoltenTerm MCP servers the agent's terminal is linked to, all connected.
const Links = {
    blockid: "ada",
    version: "1",
    agents: [
        {
            links: ["filesystem", "browser", "issues"].map((server) => ({ server, state: "connected" })),
        },
    ],
} as unknown as BlockLinks;

const Companion = {
    blockid: "ada",
    version: 1,
    status: "ok",
    subagents: [
        {
            id: "s1",
            description: text("Index the notes", "Indexer les notes"),
            kind: "worker",
            state: "running",
            started: Now - Hour,
            ended: 0,
        },
        {
            id: "s2",
            description: text("Check the build", "Vérifier la build"),
            kind: "worker",
            state: "done",
            started: Now - 2 * Hour,
            ended: Now - Hour,
        },
    ],
} as unknown as CompanionView;

export function AgentInfoPreview() {
    return (
        <Provider store={globalStore}>
            <div data-testid="agent-info-preview">
                <DialogFrame
                    role="agent-info-preview"
                    title={text("Everything about Ada", "Tout sur Ada")}
                    widthClass={WidthClass}
                    suite
                    onBackdrop={() => {}}
                    onEscape={() => {}}
                    buttons={<span className="text-12 text-muted">{text("Connections", "Connexions")}</span>}
                >
                    <div className="flex flex-col pb-1">
                        <div className="grid grid-cols-1 gap-x-6 min-[900px]:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
                            <div className="min-w-0">
                                <SubagentsSection blockId="ada" info={Info} companion={Companion} />
                                <LinkedBlock rows={Linked} name="Ada" ctx={Ctx} />
                                <PagesBlock pages={Pages} name="Ada" ctx={Ctx} />
                                <SectionBlock
                                    icon={suiteIcon("companion")}
                                    title={text("Commands used", "Commandes utilisées")}
                                >
                                    <div className="flex flex-wrap gap-1">
                                        <Tag className="font-mono">/review</Tag>
                                        <Tag className="font-mono">
                                            /test <span className="text-muted">3</span>
                                        </Tag>
                                    </div>
                                </SectionBlock>
                            </div>
                            <div className="min-w-0">
                                <ToolkitBlock
                                    name="Ada"
                                    tool="Claude Code"
                                    servers={serverRows(Links, Toolkit.toolkit)}
                                    load={Toolkit}
                                />
                            </div>
                        </div>
                    </div>
                </DialogFrame>
            </div>
        </Provider>
    );
}
