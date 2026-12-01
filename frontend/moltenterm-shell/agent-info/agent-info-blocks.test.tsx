// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { globalStore } from "@/app/store/jotaiStore";
import { Provider } from "jotai";
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/app/store/global", async (importOriginal) => ({
    ...(await importOriginal<object>()),
    getBlockMetaKeyAtom: (await import("./block-meta-fake")).fakeBlocks.getBlockMetaKeyAtom,
}));
vi.mock("@/app/store/wshclientapi", async () => ({ RpcApi: (await import("./block-meta-fake")).fakeBlocks.rpc }));

import type { AgentStateInfo } from "../agent-state-model";
import { LinkedBlock, PagesBlock, ToolkitBlock, type AgentInfoContext } from "./agent-info-window";

// #2641: the "Everything about" window's sections are the suite's blocks. A block that opens on rows or a band opens with
// its summary; one that holds a tag list, a text or a single row starts at the block's padding.

const Info = { blockid: "b1", state: "idle", agent: "claude" } as AgentStateInfo;
const Ctx = { blockId: "b1", info: Info, close: () => {} } as unknown as AgentInfoContext;

function render(node: React.ReactNode): string {
    return renderToStaticMarkup(<Provider store={globalStore}>{node}</Provider>);
}

const Linked = [
    { blockId: "x", dir: "out" as const, name: "Grace", goal: "reviews the index", at: 1, count: 1 },
    { blockId: "y", dir: "in" as const, name: "Linus", goal: "", at: 1, count: 2 },
];

describe("the blocks of an agent's window (#2641)", () => {
    it("draws the linked agents as a block: a count pill, its summary, then the rows", () => {
        const html = render(<LinkedBlock rows={Linked} name="Ada" ctx={Ctx} />);
        expect(html).toContain('class="df-block"');
        expect(html).toContain('<span class="df-count">2</span>');
        expect(html).toContain("Ada asked 1 agent for work · 1 agent handed work to Ada");
        expect(html.indexOf("df-block-summary")).toBeLessThan(html.indexOf("df-block-rows"));
        expect(html.match(/data-testid="agent-info-link"/g)).toHaveLength(2);
        expect(html).not.toContain("<h5");
    });

    it("draws nothing for a block with no row", () => {
        expect(render(<LinkedBlock rows={[]} name="Ada" ctx={Ctx} />)).toBe("");
        expect(render(<PagesBlock pages={[]} name="Ada" ctx={Ctx} />)).toBe("");
    });

    it("says what was shared with the agent and what it opened on its own", () => {
        const html = render(
            <PagesBlock
                pages={[
                    {
                        panelBlockId: "p",
                        tabId: "t",
                        browserTabId: "1",
                        title: "Checklist",
                        url: "https://x.test",
                        shared: true,
                    },
                ]}
                name="Ada"
                ctx={Ctx}
            />
        );
        expect(html).toContain("1 page you shared · none opened by Ada on its own");
        expect(html.indexOf("df-block-summary")).toBeLessThan(html.indexOf("df-block-rows"));
    });

    it("draws what the agent can use as bands over rows, the read-only sentence in the summary's tip", () => {
        const html = render(
            <ToolkitBlock
                name="Ada"
                tool="Claude Code"
                servers={[{ name: "browser", origin: "molten", state: "connected" }]}
                load={{
                    status: "ready",
                    toolkit: {
                        supported: true,
                        skills: [{ name: "test-plan", scope: "user" }],
                        plugins: [{ name: "kit", scope: "user", enabled: true }],
                    },
                }}
            />
        );
        expect(html).toContain("1 MCP server, all connected · 1 skill · 1 plugin · read only");
        expect(html).toContain(
            'data-tip="1 MCP server, all connected · 1 skill · 1 plugin · read only. Read from its configuration files, nothing is changed."'
        );
        expect(html.match(/class="df-group-header"[^>]*data-form="band"/g)).toHaveLength(3);
        expect(html).not.toContain("<h6");
        expect(html.indexOf("df-block-summary")).toBeLessThan(html.indexOf("df-group-header"));
    });

    it("starts what has nothing to say at the block's padding: no summary over a note", () => {
        const html = render(<ToolkitBlock name="Ada" tool="Claude Code" servers={[]} load={{ status: "loading" }} />);
        expect(html).not.toContain("df-block-summary");
        expect(html).toContain("Reading its configuration…");
    });

    it("keeps the window's own sources free of the old section title and of hand-divided rows", () => {
        for (const file of ["agent-info-window.tsx", "subagents-section.tsx", "subagent-info-window.tsx"]) {
            const source = readFileSync(new URL(`./${file}`, import.meta.url), "utf8");
            expect(source, file).not.toMatch(/SectionTitle|<h5|<h6|last:border-b-0|divide-y/);
        }
    });
});
