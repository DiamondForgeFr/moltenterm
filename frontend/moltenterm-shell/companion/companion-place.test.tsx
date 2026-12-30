// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Where the main agent works, in its card (#3159): what the header of its terminal said in one line, a row each, with the
// click it had there. Pure rows over an invented folder, and the portrait the card shares with the side panel.

import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AgentPortrait } from "../agent-portrait";
import { type HeaderContextPart, termContextParts } from "../header/header-model";
import { t } from "../i18n/i18n";
import { placeRows, withBranch } from "./companion-place";

const Full: HeaderContextPart[] = [
    { key: "project", text: "demo-shop", title: "The project's folder" },
    { key: "worktree", text: "agent-51", title: "/tmp/demo/agent-51", marker: { kind: "worktree" } as never },
    { key: "branch", text: "fix/51-code-promo", ahead: 2, dirty: true, click: { kind: "branch" } as never },
    { key: "ci", text: "", sha: "0123456789abcdef", ci: { status: "failure", label: "CI" } as never },
    { key: "pr", text: "#51", pr: { number: 51, url: "", title: "", draft: true }, click: { kind: "pr" } as never },
];

describe("the rows of where the agent works", () => {
    it("say the project, the folder, the branch, the checks and the pull request, in that order, each with its name", () => {
        const rows = placeRows(Full, t);
        expect(rows.map((row) => [row.label, row.value])).toEqual([
            ["Project", "demo-shop"],
            ["Folder", "agent-51"],
            ["Branch", "fix/51-code-promo"],
            ["Checks", t("companion.place.checks.failure")],
            ["Pull request", "#51"],
        ]);
    });

    it("say at their end what qualifies them: the commits not pushed, the commit that was checked, a draft", () => {
        const rows = placeRows(Full, t);
        expect(rows.map((row) => row.meta)).toEqual([undefined, "worktree", "↑2", "0123456", "draft"]);
        expect(rows.find((row) => row.key === "branch").dirty).toBe(true);
    });

    it("mark a check that failed and a folder that is gone, and nothing else", () => {
        const gone = placeRows([{ key: "worktree", text: "agent-51", marker: { kind: "missing" } as never }], t);
        expect(gone[0]).toMatchObject({ wrong: true, meta: undefined });
        expect(
            placeRows(Full, t)
                .filter((row) => row.wrong)
                .map((row) => row.key)
        ).toEqual(["ci"]);
    });

    it("keep the click a part has in a header, and give none to the others", () => {
        const rows = placeRows(Full, t);
        expect(rows.filter((row) => row.part != null).map((row) => row.key)).toEqual(["branch", "pr"]);
    });

    it("are the parts of a terminal's header and no other, so that nothing the header said is lost", () => {
        const parts = termContextParts({
            folder: "/tmp/demo",
            projectName: "demo-shop",
            projectTitle: "/tmp/demo",
            branch: "main",
            branchTitle: "main",
            marker: null,
            sha: "0123456789abcdef",
            ahead: 0,
            dirty: false,
            ci: { status: "success", label: "CI" } as never,
            pr: { number: 51, url: "https://example.test/51", title: "The cart" } as never,
        });
        expect(placeRows(parts, t).map((row) => row.key)).toEqual(parts.map((part) => part.key));
    });
});

describe("the branch the session names", () => {
    it("is a row when the folder gives none, a terminal that is not on this computer for instance", () => {
        const rows = withBranch([], "main", t);
        expect(rows).toEqual([{ key: "branch", label: "Branch", value: "main" }]);
    });

    it("never stands beside the folder's own, and says nothing when the session names none", () => {
        const rows = placeRows(Full, t);
        expect(withBranch(rows, "other", t)).toBe(rows);
        expect(withBranch([], "", t)).toEqual([]);
    });
});

describe("the agent's portrait, the same in the side panel and in the companion", () => {
    const draw = (props: Partial<Parameters<typeof AgentPortrait>[0]>) =>
        renderToStaticMarkup(<AgentPortrait initial="J" agent="claude" mark="running" {...props} />);

    it("is the first letter, the tool's logo and the state, larger in the companion and otherwise the same", () => {
        const card = draw({});
        const companion = draw({ size: "lg" });
        expect(companion).toContain("is-lg");
        expect(companion.replace(" is-lg", "")).toBe(card);
        expect(card).toContain('data-testid="sidebar-agent-provider"');
        expect(card).toContain('data-mark="running"');
    });

    it("draws the agent glyph for a tool that has no logo, and is said by the text beside it", () => {
        const html = draw({ agent: "unheard-of" });
        expect(html).toContain('data-testid="sidebar-agent-provider"');
        expect(html).toMatch(/^<span[^>]*aria-hidden="true"/);
    });
});
