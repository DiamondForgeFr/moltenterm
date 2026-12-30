// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Invented agents for the tests of the "@" and for its page in the preview server: who runs, in which workspace, doing what
// (#842). The writer is in "Docs", and writes to Jules. Their tools are invented too: nothing here depends on one of them, and
// a test that looks at a logo names its tool itself.

import { PresetColourChoices } from "../../workspace-colour";
import type { MentionAgent, MentionAgents } from "./composer-agents";

const [DocsColour, ShopColour] = PresetColourChoices;
const Docs = { workspaceid: "ws-docs", workspace: "Docs", colour: DocsColour, own: true };
const Shop = { workspaceid: "ws-shop", workspace: "Demo shop", colour: ShopColour, own: false };

export function person(name: string, patch: Partial<MentionAgent> = {}): MentionAgent {
    return {
        blockid: `block-${name.toLowerCase()}`,
        agent: "anvil",
        tool: "Anvil",
        name,
        project: "docs-site",
        doing: "",
        state: "idle",
        started: 100,
        ...Docs,
        listed: true,
        ...patch,
    };
}

export const Jules = person("Jules", { listed: false, state: "working" });
export const Marius = person("Marius", {
    agent: "bellows",
    tool: "Bellows",
    doing: "wants to run the tests",
    state: "waiting",
});
export const Ines = person("Inès", { doing: "wrote the release notes", state: "done" });
export const Zoe = person("Zoé", { ...Shop, project: "demo-shop", doing: "fixing the cart", state: "working" });
export const Manon = person("Manon", { ...Shop, project: "demo-shop", state: "" });

export function crew(...agents: MentionAgent[]): MentionAgents {
    return { known: true, agents };
}

export const Everyone = crew(Marius, Ines, Jules, Zoe, Manon);
