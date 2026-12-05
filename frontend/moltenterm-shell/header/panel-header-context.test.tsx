// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The context of a terminal's header (#2740, FR-SHELL-160): the CI verdict is a Tag that says CI in its state's tone of the
// heat scale, and it and the yellow dot carry a tip of their own, which is also their name for assistive technologies.

import { initGlobalAtoms } from "@/app/store/global-atoms";
import { globalStore } from "@/app/store/jotaiStore";
import { Provider } from "jotai";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { ciVerdictView } from "../status-bar-model";
import { termContextParts } from "./header-model";
import { MoltenHeaderLead, type MoltenHeaderState } from "./panel-header";

vi.mock("@/util/fetchutil", () => ({ fetch: () => new Promise(() => {}) }));

beforeAll(() => {
    initGlobalAtoms({ tabId: "tab-a", windowId: "win-a", clientId: "c", platform: "darwin" } as any);
});

const Sha = "3f9c2a1d5e7b8c04a6f1d2e3b4c5d6e7f8091a2b";

function context(input: { ci?: string; ahead?: number; dirty?: boolean }) {
    return termContextParts({
        folder: "/code/shop-web",
        projectName: "shop-web",
        branch: "feature/42-cart",
        branchTitle: "feature/42-cart at 3f9c2a1",
        marker: null,
        sha: Sha,
        ahead: input.ahead,
        dirty: input.dirty,
        ci: input.ci ? ciVerdictView(input.ci) : undefined,
        pr: { number: 128, title: "Cart", url: "https://example.test/pull/128" },
    });
}

function render(parts: ReturnType<typeof context>) {
    const state: MoltenHeaderState = {
        blockId: "blk-1",
        title: "Terminal",
        titleHint: "",
        agentTitle: false,
        lockedFor: "",
        lockedName: "",
        local: true,
        remoteConnection: "",
        remoteTitle: "",
        context: parts,
        model: "",
        modelTitle: "",
        modelUnavailable: false,
        effort: "",
        effortTitle: "",
        pill: null,
        working: false,
        termHeader: true,
        preview: false,
        openConnection: () => {},
    };
    return renderToStaticMarkup(
        <Provider store={globalStore}>
            <MoltenHeaderLead
                state={state}
                iconElem={<i />}
                iconName="terminal"
                iconColor=""
                manageConnection={false}
                localHostName=""
                connBtnRef={{ current: null }}
                preIcon={null}
            />
        </Provider>
    );
}

function button(html: string, testId: string): string {
    return new RegExp(`<button[^>]*data-testid="${testId}"[^>]*>.*?</button>`, "s").exec(html)?.[0] ?? "";
}

function attr(markup: string, name: string): string {
    return new RegExp(`${name}="([^"]*)"`).exec(markup)?.[1] ?? "";
}

describe("the CI verdict in a terminal's header (#2740)", () => {
    it.each([
        ["success", "success"],
        ["failure", "danger"],
    ])("is a Tag with the word CI and the state's icon for a %s, in the %s tone, not a bare icon", (status, tone) => {
        const ci = button(render(context({ ci: status })), "molten-header-ci");
        expect(ci).toContain('class="df-tag molten-header-ci-tag"');
        expect(ci).toContain(`data-tone="${tone}"`);
        expect(ci).toMatch(/<svg[^>]*aria-hidden="true"/);
        expect(ci).toContain('<span class="molten-header-ci-word">CI</span>');
        expect(ci).not.toContain("fa-circle");
        expect(ci).not.toContain("df-domino-loader");
    });

    it("is a running-toned Tag with the dominoes while the CI runs", () => {
        const ci = button(render(context({ ci: "running" })), "molten-header-ci");
        expect(ci).toContain('data-tone="running"');
        expect(ci).toContain("df-domino-loader");
        expect(ci).toContain('<span class="molten-header-ci-word">CI</span>');
        expect(ci).not.toMatch(/<svg/);
    });

    it.each([
        ["success", "Local CI passed on this commit (3f9c2a1)\nOpen the local CI"],
        ["failure", "Local CI failed on this commit (3f9c2a1)\nOpen the local CI"],
        ["running", "Local CI running on this commit (3f9c2a1)\nOpen the local CI"],
    ])("says the %s verdict in its tip, which is also the name of its button", (status, tip) => {
        const ci = button(render(context({ ci: status })), "molten-header-ci");
        expect(attr(ci, "data-tip")).toBe(tip);
        expect(attr(ci, "aria-label")).toBe(tip);
        expect(ci).not.toContain(" title=");
    });

    it("keeps its own place: its button never shrinks, after the branch and before the pull request", () => {
        const html = render(context({ ci: "success" }));
        expect(button(html, "molten-header-ci")).toMatch(/^<button[^>]*class="[^"]*\bis-ci\b/);
        expect(button(html, "molten-header-ci")).not.toContain("px-1");
        expect(html.indexOf("molten-header-branch")).toBeLessThan(html.indexOf("molten-header-ci"));
        expect(html.indexOf("molten-header-ci")).toBeLessThan(html.indexOf("molten-header-pr"));
    });

    it("is not drawn without a verdict", () => {
        expect(button(render(context({})), "molten-header-ci")).toBe("");
    });
});

describe("the yellow dot of a branch with uncommitted changes (#2740)", () => {
    it("has a tip of its own, which names it for assistive technologies", () => {
        const branch = button(render(context({ dirty: true, ahead: 2 })), "molten-header-branch");
        const dot = /<span[^>]*>●<\/span>/.exec(branch)?.[0] ?? "";
        expect(dot).toContain('role="img"');
        expect(attr(dot, "data-tip")).toBe("Uncommitted changes");
        expect(attr(dot, "aria-label")).toBe("Uncommitted changes");
        expect(dot).toContain("text-warning");
        expect(dot).not.toContain(" title=");
    });

    it("leaves the branch's own tip on the branch, and shows no dot on a clean tree", () => {
        const dirty = button(render(context({ dirty: true })), "molten-header-branch");
        expect(attr(dirty, "data-tip")).toBe("shop-web\nfeature/42-cart at 3f9c2a1");
        const clean = button(render(context({})), "molten-header-branch");
        expect(clean).not.toContain("●");
    });
});
