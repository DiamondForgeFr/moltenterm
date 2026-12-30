// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The bar of a panel that runs an agent (FR-CONV-001, #3159): the agent's name, its model and effort in one button, its
// state in a few words when it matters, and what is unusual. Nothing else.

import { initGlobalAtoms } from "@/app/store/global-atoms";
import { globalStore } from "@/app/store/jotaiStore";
import type { NodeModel } from "@/layout/index";
import { readFileSync } from "fs";
import { atom, Provider } from "jotai";
import path from "path";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { AgentStateInfo } from "../agent-state-model";
import { ciVerdictView } from "../status-bar-model";
import { AgentBarEnd } from "./agent-bar";
import { agentBarModelPart, agentBarNameTip, agentBarPill, waitsForApproval } from "./agent-bar-model";
import { agentErrorPill, missingWorktreePill, remotePill, termContextParts, waitingPill } from "./header-model";
import { MoltenHeaderLead, type MoltenHeaderState } from "./panel-header";

vi.mock("@/util/fetchutil", () => ({ fetch: () => new Promise(() => {}) }));

beforeAll(() => {
    initGlobalAtoms({ tabId: "tab-a", windowId: "win-a", clientId: "c", platform: "darwin" } as any);
});

const jules: AgentStateInfo = {
    blockid: "blk-1",
    agent: "claude",
    agentname: "Claude Code",
    firstname: "Jules",
    state: "idle",
    version: 1,
    model: "claude-opus-5-6",
    modelname: "Opus 5.6",
    effort: "high",
};

function context(ci?: string) {
    return termContextParts({
        folder: "/code/demo-shop",
        projectName: "demo-shop",
        branch: "fix/51-promo-code",
        marker: null,
        sha: "3f9c2a1d5e7b8c04a6f1d2e3b4c5d6e7f8091a2b",
        ahead: 2,
        dirty: true,
        ci: ci ? ciVerdictView(ci) : undefined,
        pr: { number: 51, title: "Promo code", url: "https://example.test/pull/51" },
    });
}

function lead(fields: Partial<MoltenHeaderState>) {
    const state: MoltenHeaderState = {
        blockId: "blk-1",
        title: "Jules · Claude Code",
        lockedFor: "",
        lockedName: "",
        local: true,
        remoteConnection: "",
        remoteTitle: "",
        context: context("running"),
        agentBar: true,
        agent: jules,
        project: "demo-shop",
        branch: "fix/51-promo-code",
        pill: null,
        working: false,
        termHeader: true,
        preview: false,
        openConnection: () => {},
        ...fields,
    };
    return renderToStaticMarkup(
        <Provider store={globalStore}>
            <MoltenHeaderLead
                state={state}
                iconElem={<i data-icon />}
                iconName="terminal"
                iconColor=""
                manageConnection={true}
                localHostName="demo"
                connBtnRef={{ current: null }}
                preIcon={null}
            />
        </Provider>
    );
}

const texts = (html: string) =>
    html
        .replace(/<[^>]*>/g, "|")
        .split("|")
        .map((s) => s.trim())
        .filter((s) => s !== "");

describe("what the bar says", () => {
    it("names the agent, its model and its effort, and nothing of where it works", () => {
        expect(texts(lead({}))).toEqual(["Jules", "Opus 5.6", "· high"]);
        expect(lead({})).not.toContain("data-icon");
    });

    it("tells the project and the branch in the name's tip, whose click opens the companion", () => {
        expect(agentBarNameTip(jules, "demo-shop", "fix/51-promo-code", "⌘⇧C")).toBe(
            "Jules, in demo-shop, on fix/51-promo-code\nClick for the agent companion (⌘⇧C)"
        );
        expect(agentBarNameTip(jules, "demo-shop", "", "⌘⇧C")).toMatch(/^Jules, in demo-shop\n/);
        expect(agentBarNameTip(jules, "", "", "⌘⇧C")).toMatch(/^Jules\n/);
        expect(lead({})).toContain('data-tip="Jules, in demo-shop, on fix/51-promo-code');
    });

    it("has one button for the model and the effort, which says that it opens a choice", () => {
        const html = lead({});
        const model = /<button[^>]*data-testid="molten-header-model"[^>]*>/.exec(html)[0];
        expect(model).toContain('aria-haspopup="dialog"');
        expect(model).toContain('aria-expanded="false"');
        expect(model).toContain("Opus 5.6 (claude-opus-5-6)");
        expect(model).toContain("Click to choose the model and the effort");
    });
});

describe("the model and the effort", () => {
    it("says the model alone without an effort, and keeps the choice open before the agent said its model", () => {
        expect(agentBarModelPart({ ...jules, effort: "" })).toMatchObject({ label: "Opus 5.6", effort: "" });
        expect(agentBarModelPart({ ...jules, model: "", modelname: "" })).toMatchObject({
            label: "Model",
            effort: "",
            chooses: true,
        });
    });

    it("keeps an effort MoltenTerm has no word for as the agent writes it", () => {
        expect(agentBarModelPart({ ...jules, effort: "xhigh" }).effort).toBe("very high");
        expect(agentBarModelPart({ ...jules, effort: "turbo" }).effort).toBe("turbo");
    });

    it("is plain text for an agent MoltenTerm cannot command, and says where it is chosen", () => {
        const other = { ...jules, agent: "other-cli", agentname: "Other CLI" };
        expect(agentBarModelPart(other)).toMatchObject({ label: "Opus 5.6", chooses: false });
        expect(agentBarModelPart(other).tip).toContain("Other CLI is told its model in its terminal");
        expect(lead({ agent: other })).toMatch(/<span[^>]*data-testid="molten-header-model"/);
        expect(agentBarModelPart({ ...other, model: "", modelname: "" })).toBeNull();
    });

    it("says that the account cannot use the model, which is the way out (#2076)", () => {
        const part = agentBarModelPart({ ...jules, modelunavailable: true });
        expect(part.unavailable).toBe(true);
        expect(part.tip).toMatch(/^Opus 5\.6 is not available with this sign-in/);
        expect(lead({ agent: { ...jules, modelunavailable: true } })).toContain('data-unavailable="true"');
    });
});

describe("the agent's state, when it matters", () => {
    const waiting = (message: string): AgentStateInfo => ({ ...jules, state: "waiting", message });

    it("tells an approval from an answer by what the agent says it needs", () => {
        expect(waitsForApproval("Claude needs your permission to use Bash")).toBe(true);
        expect(waitsForApproval("Codex wants your approval to run npm test")).toBe(true);
        expect(waitsForApproval("Claude needs your permission to use AskUserQuestion")).toBe(false);
        expect(waitsForApproval("Claude is waiting for your input")).toBe(false);
        expect(waitsForApproval(undefined)).toBe(false);
    });

    it("says it in a few words, the whole question in the tip, and one word in a narrow panel", () => {
        const agent = waiting("Claude needs your permission to use Bash");
        const pill = agentBarPill(agent, waitingPill(agent));
        expect(pill.label).toBe("waits for your approval");
        expect(pill.short).toBe("waits");
        expect(pill.title).toBe("Jules asks: Claude needs your permission to use Bash\nClick to go to its question");
        const html = lead({ agent, pill: waitingPill(agent) });
        expect(html).toMatch(/<button[^>]*data-testid="molten-pill-waiting"[^>]*data-short=""/);
        expect(html).toContain('<span class="molten-pill-short">waits</span>');
        const answer = waiting("");
        expect(agentBarPill(answer, waitingPill(answer)).label).toBe("waits for your answer");
    });

    it("says an error in one word, its message in the tip", () => {
        const agent: AgentStateInfo = { ...jules, state: "error", message: "Exited with code 2" };
        const pill = agentBarPill(agent, agentErrorPill(agent));
        expect(pill.label).toBe("Error");
        expect(pill.title).toContain("Exited with code 2");
    });

    it("keeps what else can be wrong with the panel as the header says it", () => {
        const missing = missingWorktreePill({ kind: "missing", title: "gone", icon: "x" } as any);
        expect(agentBarPill(jules, missing)).toBe(missing);
        expect(agentBarPill(jules, null)).toBeNull();
        const remote = remotePill("me@host", false, null);
        expect(agentBarPill(jules, remote)).toBe(remote);
    });
});

describe("what is unusual comes up", () => {
    it("names the other computer, and only then", () => {
        expect(lead({})).not.toContain("molten-header-connection");
        const html = lead({
            local: false,
            remoteConnection: "me@server-demo",
            remoteTitle: "Connected to me@server-demo",
        });
        expect(html).toMatch(/<button[^>]*data-testid="molten-header-connection"[^>]*>me@server-demo</);
    });

    it("shows a check that failed, never one that runs or that passed", () => {
        expect(lead({ context: context("running") })).not.toContain("molten-header-ci");
        expect(lead({ context: context("success") })).not.toContain("molten-header-ci");
        expect(lead({ context: context("failure") })).toContain('data-testid="molten-header-ci"');
    });
});

describe("the buttons at the end of the bar", () => {
    const node = (magnified: boolean, leafs = 2) =>
        ({
            blockId: "blk-1",
            isMagnified: atom(magnified),
            isEphemeral: atom(false),
            numLeafs: atom(leafs),
        }) as unknown as NodeModel;
    const end = (magnified: boolean, leafs?: number) =>
        renderToStaticMarkup(
            <Provider store={globalStore}>
                <AgentBarEnd blockId="blk-1" nodeModel={node(magnified, leafs)} />
            </Provider>
        );
    const names = (html: string) => [...html.matchAll(/<button[^>]*aria-label="([^"\n]*)/g)].map((m) => m[1]);

    it("are Commands and options, enlarge and close, each with its name and its tip", () => {
        const html = end(false);
        expect(names(html)).toHaveLength(3);
        expect(names(html)[0]).toMatch(/^Commands and options/);
        expect(names(html).slice(1)).toEqual(["Magnify", "Close"]);
        expect(html).not.toContain(" title=");
        for (const button of html.match(/<button[^>]*>/g)) {
            expect(button).toContain("data-tip=");
        }
    });

    it("drop the close button of a magnified panel, as every header does (#939)", () => {
        expect(names(end(true)).slice(1)).toEqual(["Minimize"]);
    });

    it("keep enlarge in place but off for a panel alone in its view", () => {
        expect(end(false, 1)).toMatch(
            /<button[^>]*disabled=""[^>]*aria-label="Magnify"|aria-label="Magnify"[^>]*disabled=""/
        );
    });
});

describe("a narrow bar", () => {
    const css = readFileSync(path.join(__dirname, "agent-bar.css"), "utf8");

    it("keeps one word of the state under 460 px of panel and drops the effort under 420 px", () => {
        expect(css).toMatch(
            /@container molten-header \(max-width: 444px\) \{\s*\.mt-bar-lead \.molten-pill\[data-short\] > \.molten-pill-label \{\s*display: none;/
        );
        expect(css).toMatch(/@container molten-header \(max-width: 404px\) \{\s*\.mt-bar-effort \{\s*display: none;/);
    });
});
