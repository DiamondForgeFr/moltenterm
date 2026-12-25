// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The compatibility matrix (FR-AGC-001, DS-AGC-002): how each MoltenTerm feature works with each coding agent, held by
// wavesrv's agent adapters (pkg/molten/agentcontinuity/features.go). The interface reads it here instead of keeping
// its own agent lists (FR-AGC-003, #1684): which agents a surface offers an action to, their names and how they call
// a guide. An agent the matrix does not know offers nothing; before wavesrv answers, the build's matrix stands.

import { globalStore } from "@/app/store/jotaiStore";
import { fireAndForget } from "@/util/util";
import { atom, PrimitiveAtom, useAtomValue } from "jotai";
import { useEffect } from "react";
import BuiltMatrixJson from "./agent-features.json";

// must match pkg/molten/agentcontinuity/featuresroute.go
const RouteId = "molten:agentfeatures";
const GetCommand = "moltenagentfeatures";
const GetTimeoutMs = 8000;
const RetryMs = 5000;

// must match pkg/molten/agentcontinuity/features.go
export type FeatureLevel = "native" | "adapted" | "process-only" | "none";
export type FeatureReason =
    | "noadapter"
    | "nohooks"
    | "nomcp"
    | "noskills"
    | "notdetected"
    | "agentspecific"
    | "modelunverified"
    | "provider";
export type FeatureInfo = { id: string; name: string; requires?: string[] };
export type FeatureSupport = {
    level: FeatureLevel;
    reason?: FeatureReason;
    note?: string;
    adapter?: string;
    issue?: string;
};
// profile: the agent's guide and catalog profile id ("claude-code"); command: the program that starts it; guidecall:
// how it calls a guide, {name} the guide's name ("${name}"); tried: how much it has been tried with MoltenTerm
// ("daily", "tested" or "little", #2167), dated by the matrix's triedasof.
export type AgentFeatures = {
    id: string;
    name: string;
    adapter: boolean;
    profile?: string;
    command?: string;
    guidecall?: string;
    tried?: string;
    features: Record<string, FeatureSupport>;
};
// providers: an agent run behind another provider (FR-AGC-008), apart from the agents so that no list offers it.
export type ProviderFeatures = {
    agent: string;
    provider: string;
    name: string;
    features: Record<string, FeatureSupport>;
};
export type FeatureMatrix = {
    asof: string;
    triedasof?: string;
    features: FeatureInfo[];
    agents: AgentFeatures[];
    providers?: ProviderFeatures[];
};

const Unknown: FeatureSupport = { level: "none", reason: "noadapter" };
// The call of an agent whose row gives none: the slash command most agents use.
const DefaultGuideCall = "/{name}";

// The RPC client is loaded when the matrix is read: the command tables and the models that read the matrix are
// themselves part of the graph wshrpcutil pulls in, and a static import would load them half defined.
export async function fetchFeatureMatrix(): Promise<FeatureMatrix> {
    const { TabRpcClient } = await import("@/app/store/wshrpcutil");
    return TabRpcClient.wshRpcCall(GetCommand, null, { route: RouteId, timeout: GetTimeoutMs });
}

export function agentRow(matrix: FeatureMatrix, agent: string): AgentFeatures {
    if (!agent) {
        return null;
    }
    return matrix?.agents?.find((a) => a.id === agent) ?? null;
}

// The row of a catalog or guide profile id (the onboarding's "claude-code"), or of an agent id.
export function agentRowByProfile(matrix: FeatureMatrix, profile: string): AgentFeatures {
    if (!profile) {
        return null;
    }
    return matrix?.agents?.find((a) => a.profile === profile) ?? agentRow(matrix, profile);
}

// The row of the program a launcher preset runs ("claude --model opus", "/usr/local/bin/codex"), or null.
export function agentRowByCommand(matrix: FeatureMatrix, command: string): AgentFeatures {
    const program = (command ?? "").trim().split(/\s+/)[0]?.split("/").pop();
    if (!program) {
        return null;
    }
    return matrix?.agents?.find((a) => a.command === program) ?? null;
}

// agentFeature is one cell; an agent or a feature the matrix does not know works as none, never as supported.
export function agentFeature(matrix: FeatureMatrix, agent: string, feature: string): FeatureSupport {
    return agentRow(matrix, agent)?.features?.[feature] ?? Unknown;
}

// featureWorks: MoltenTerm can offer the feature with that agent (native or adapted).
export function featureWorks(matrix: FeatureMatrix, agent: string, feature: string): boolean {
    const level = agentFeature(matrix, agent, feature).level;
    return level === "native" || level === "adapted";
}

// The agents a feature works with, in the matrix's order.
export function agentsWith(matrix: FeatureMatrix, feature: string): string[] {
    return (matrix?.agents ?? []).filter((a) => featureWorks(matrix, a.id, feature)).map((a) => a.id);
}

// The agent's own name from its row; its id when the matrix does not know it.
export function agentDisplayName(matrix: FeatureMatrix, agent: string): string {
    if (!agent) {
        return "";
    }
    return agentRow(matrix, agent)?.name || agent;
}

// How the agent calls a molten guide ("$mt-morph" in Codex).
export function guideCall(matrix: FeatureMatrix, agent: string, guide: string): string {
    return (agentRow(matrix, agent)?.guidecall || DefaultGuideCall).replace("{name}", guide);
}

// The guide's call for every agent the guides work with, the agents sharing a call grouped in the matrix's order.
export function guideCalls(matrix: FeatureMatrix, guide: string): { agents: string[]; call: string }[] {
    const rtn: { agents: string[]; call: string }[] = [];
    for (const id of agentsWith(matrix, "guides")) {
        const call = guideCall(matrix, id, guide);
        const group = rtn.find((g) => g.call === call);
        const name = agentDisplayName(matrix, id);
        if (group != null) {
            group.agents.push(name);
        } else {
            rtn.push({ agents: [name], call });
        }
    }
    return rtn;
}

// The matrix shipped in the build: the interface offers what it offered before from the first render, the route only
// refreshes it (TestMatrixGoldenForInterface keeps this file equal to the route's answer).
export const BuiltMatrix = BuiltMatrixJson as FeatureMatrix;

// The matrix wavesrv answered, read once: it is static data (no poller, no event). Read again after a failure; until
// then the build's matrix stands.
export class AgentFeaturesModel {
    private static instance: AgentFeaturesModel = null;

    matrixAtom = atom(BuiltMatrix) as PrimitiveAtom<FeatureMatrix>;
    refreshed = false;
    loading = false;
    retryAt = 0;

    private constructor() {}

    static getInstance(): AgentFeaturesModel {
        if (AgentFeaturesModel.instance == null) {
            AgentFeaturesModel.instance = new AgentFeaturesModel();
        }
        return AgentFeaturesModel.instance;
    }

    // current answers the matrix it has and asks wavesrv's once; surfaces that render read matrixAtom.
    current(): FeatureMatrix {
        this.load();
        return globalStore.get(this.matrixAtom);
    }

    setMatrix(matrix: FeatureMatrix) {
        this.refreshed = true;
        globalStore.set(this.matrixAtom, matrix);
    }

    load() {
        if (this.refreshed || this.loading || Date.now() < this.retryAt) {
            return;
        }
        this.loading = true;
        fireAndForget(async () => {
            try {
                const matrix = await fetchFeatureMatrix();
                // An empty answer would leave every agent without features: the build's matrix stands instead.
                if (!matrix?.agents?.length) {
                    throw new Error("empty matrix");
                }
                this.setMatrix(matrix);
            } catch (e) {
                this.retryAt = Date.now() + RetryMs;
                console.log("[agent-features] the matrix could not be read", e);
            } finally {
                this.loading = false;
            }
        });
    }
}

export function currentFeatureMatrix(): FeatureMatrix {
    return AgentFeaturesModel.getInstance().current();
}

// The matrix the window holds now, without asking wavesrv for it: for the rules that run on every render and in the stores, which
// read one cell and never wait for an answer (the build's matrix equals wavesrv's, TestMatrixGoldenForInterface).
export function matrixNow(): FeatureMatrix {
    return globalStore.get(AgentFeaturesModel.getInstance().matrixAtom);
}

export function useFeatureMatrix(): FeatureMatrix {
    const model = AgentFeaturesModel.getInstance();
    const matrix = useAtomValue(model.matrixAtom, { store: globalStore });
    useEffect(() => {
        model.load();
    }, []);
    return matrix;
}
