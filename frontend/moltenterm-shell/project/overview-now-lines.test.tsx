// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Every line of the project overview's Now names what it is and stays inside its block (#2756): the state text is capped
// so the name keeps its room, the actions sit in a group of their own that wraps under the line when the block is narrow,
// and a sub-agent's ticket and branch get a line of their own instead of squeezing its name, the whole of it in the tip.
// The pixels are measured in the preview by scripts/moltenterm-project-cards-sweep.mjs. Invented data only.

import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentStateInfo } from "../agent-state-model";
import type { CompanionView } from "../companion/companion-model";
import type { RunRecord } from "../mission/mission-model";

const Day = 24 * 60 * 60 * 1000;

const m = vi.hoisted(() => ({
    states: {} as Record<string, unknown>,
    view: null as unknown,
}));

vi.mock("../agent-state-store", async () => {
    const { atom } = await import("jotai");
    return {
        AgentStates: {
            getInstance: () => ({ dataAtom: atom(() => ({ states: m.states, versions: {} })) }),
        },
    };
});
vi.mock("../companion/companion-follow", () => ({ useCompanionFollow: () => m.view }));
vi.mock("@/app/store/wos", async (importOriginal) => ({
    ...(await importOriginal<object>()),
    useWaveObjectValue: () => [null, false],
}));
vi.mock("../pane-status", () => ({ usePaneStatus: () => null }));
vi.mock("../reviews/reviews-batch-client", () => ({ useBatchRun: () => null }));
vi.mock("../mission/runs-view", async (importOriginal) => ({
    ...(await importOriginal<object>()),
    useDeliveredManifest: () => ({ commit: "9b79731abcdef", builtAt: new Date().toISOString() }),
}));

import { NowCard } from "./overview-cards";
import type { ProjectCardProps } from "./project-context";

const gold: RunRecord = {
    id: "b0",
    dir: "/p",
    kind: "build",
    stepid: "gold",
    title: "Gold",
    command: "task gold",
    artifact: "/builds/gold/Orbit Notes.app",
    startedat: Date.now() - 13 * Day,
    finishedat: Date.now() - 13 * Day + 9 * 60_000,
    state: "success",
    phases: [],
    commit: "9b79731abcdef",
    logsize: 0,
};

const props = {
    project: { dir: "/p", workspace: { oid: "ws1" } },
    pipeline: { schema: 1, name: "orbit-notes", builds: [{ id: "gold", title: "Gold", run: "task gold" }] },
    runs: [{ ...gold, startedat: Date.now() - 13 * Day }],
    ci: null,
    startBuild: () => {},
    snapshot: null,
    releaseFollow: null,
} as unknown as ProjectCardProps;

const render = () => renderToStaticMarkup(<NowCard {...props} />);

function element(html: string, testId: string): string {
    const at = html.indexOf(`data-testid="${testId}"`);
    return at < 0 ? "" : html.slice(html.lastIndexOf("<", at), html.indexOf(">", at) + 1);
}

beforeEach(() => {
    m.states = {};
    m.view = null;
});

describe("the project overview's Now lines (#2756)", () => {
    it("names the build line, and caps its state so the name keeps its room", () => {
        const html = render();
        const line = html.slice(html.indexOf('data-testid="project-now-build"'));
        expect(element(html, "project-now-build-label")).toContain("flex-1");
        expect(line).toContain(">Gold<");
        expect(element(html, "project-now-build-state")).toMatch(/max-w-\[\d+%\]/);
        expect(element(html, "project-now-build-state")).toContain("truncate");
    });

    it("puts the actions in a group of their own that wraps under the line", () => {
        const html = render();
        expect(html).toContain('data-testid="project-now-build-folder"');
        expect(html).toContain('data-testid="project-now-build-rebuild"');
        expect(element(html, "project-now-build")).toContain("flex-wrap");
        const actions = element(html, "project-now-build-actions");
        expect(actions).toContain("flex-wrap");
        const name = html.indexOf('data-testid="project-now-build-name"');
        expect(name).toBeGreaterThan(0);
        // The name part holds no action: it is what the line keeps on its first row.
        const namePart = html.slice(name, html.indexOf('data-testid="project-now-build-actions"'));
        expect(namePart).not.toContain("project-now-build-rebuild");
    });

    it("gives a sub-agent's ticket and branch their own line, and the whole row to its tip", () => {
        m.states = {
            lead: {
                blockid: "lead",
                tabid: "t1",
                workspaceid: "ws1",
                agent: "claude",
                agentname: "Claude Code",
                firstname: "Flore",
                state: "working",
                version: 1,
            } as AgentStateInfo,
        };
        m.view = {
            blockid: "lead",
            status: "ready",
            subagents: [
                {
                    id: "s0",
                    kind: "general-purpose",
                    description: "Examine review of the merge queue's rebase",
                    state: "running",
                    background: true,
                    started: Date.now() - 60_000,
                    ticket: 1328,
                    complexity: "bug",
                    branch: "feature/1328-merge-queue-rebase",
                },
            ],
        } as unknown as CompanionView;
        const html = render();
        const row = element(html, "project-subagent");
        expect(row).toContain("Examine review of the merge queue");
        const meta = element(html, "project-subagent-meta");
        expect(meta).toContain("truncate");
        expect(html).toContain("#1328");
        expect(row).toMatch(/data-tip="[^"]*#1328[^"]*feature\/1328-merge-queue-rebase/);
        const name = element(html, "project-subagent-name");
        expect(name).toContain("flex-1");
        const sub = html.slice(html.indexOf('data-testid="project-subagent"'));
        expect(sub.indexOf('data-testid="project-subagent-meta"')).toBeGreaterThan(
            sub.indexOf('data-testid="project-subagent-name"')
        );
    });
});
