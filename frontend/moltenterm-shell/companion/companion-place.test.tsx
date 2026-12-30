// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Where the main agent works, in its card (#3159): what the header of its terminal said in one line, a row each, with the
// click it had there. The rows over an invented folder, the card's own drawing of them, and the portrait the card shares with
// the side panel.

import { globalStore } from "@/app/store/jotaiStore";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AgentPortrait } from "../agent-portrait";
import { runComponent } from "../component-fixture";
import type { HeaderContextPart } from "../header/header-model";
import { type TermTree, treeParts } from "../header/term-tree";
import { t } from "../i18n/i18n";
import type { TreeMarker } from "../worktree-model";
import { CompanionPlace, placeRows, withBranch } from "./companion-place";

const m = vi.hoisted(() => ({ tree: null as TermTree, runContextClick: vi.fn() }));

vi.mock("react", async (original) => (await import("../component-fixture")).withHooks(await original<object>()));
vi.mock("jotai", async (original) => (await import("../component-fixture")).withAtoms(await original<object>()));
vi.mock("../header/term-tree", async (original) => ({ ...(await original<object>()), useTermTree: () => m.tree }));
vi.mock("../header/context-click", () => ({ runContextClick: m.runContextClick }));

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
});

// The folder of an agent's terminal, as its probe answers it.
function tree(over: Partial<TermTree["pane"]> = {}, marker: Partial<TreeMarker> = { kind: "worktree" }): TermTree {
    return {
        folder: "/tmp/demo/agent-51",
        offer: "",
        marker: { label: "agent-51", title: "Worktree /tmp/demo/agent-51", branch: "", ...marker } as TreeMarker,
        pane: {
            folder: "/tmp/demo/agent-51",
            projectName: "demo-shop",
            projectTitle: "/tmp/demo",
            branch: "fix/51-code-promo",
            branchTitle: "fix/51-code-promo, 2 commits to push",
            sha: "0123456789abcdef",
            ahead: 2,
            dirty: true,
            ci: { status: "failure", label: "CI failed" },
            pr: { number: 51, url: "https://example.test/pull/51", title: "Promo code", draft: true },
            ...over,
        } as TermTree["pane"],
    };
}

// The rows the companion draws, by the part of the header each one says: its opening tag and the words in it.
function drawnRows(): Map<string, { tag: string; words: string }> {
    const html = renderToStaticMarkup(<CompanionPlace blockId="b1" branch="other" />);
    const rows = [...html.matchAll(/<(div|button)([^>]*) data-testid="companion-place-(\w+)">([^]*?)<\/\1>/g)];
    return new Map(rows.map(([, name, props, key, body]) => [key, { tag: `<${name}${props}>`, words: textIn(body) }]));
}

const textIn = (html: string) => html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ");
const attribute = (text: string) => text.replace(/&/g, "&amp;").replace(/"/g, "&quot;");

describe("where the agent works, as the companion draws it", () => {
    beforeEach(() => {
        m.tree = tree();
        m.runContextClick.mockClear();
    });

    it("says all that the header of its terminal said: its words, its marks, its tip and its click, a row each", () => {
        const parts = treeParts(m.tree);
        expect(parts.map((part) => part.key)).toEqual(["project", "worktree", "branch", "ci", "pr"]);
        const rows = drawnRows();
        expect([...rows.keys()]).toEqual(parts.map((part) => part.key));
        for (const part of parts) {
            const row = rows.get(part.key);
            expect(row.words, part.key).toContain(part.ci != null ? "failed" : part.text);
            expect(row.tag, part.key).toContain(`data-tip="${attribute(part.title)}"`);
            expect(row.tag.startsWith("<button"), part.key).toBe(part.click != null);
        }
        expect(rows.get("branch").words).toContain("↑2");
        expect(rows.get("branch").words).toContain("●");
        expect(rows.get("ci").words).toContain("0123456");
        expect(rows.get("pr").words).toContain("draft");
        expect(renderToStaticMarkup(<CompanionPlace blockId="b1" />)).toContain(
            `role="img" data-tip="${t("shell.header.dirty")}" aria-label="${t("shell.header.dirty")}"`
        );
    });

    it("says a worktree that is gone, and nothing of a tree that is clean and pushed", () => {
        m.tree = tree({ ahead: 0, dirty: false, ci: null, pr: null }, { kind: "missing", label: "missing worktree" });
        const html = renderToStaticMarkup(<CompanionPlace blockId="b1" />);
        expect([...drawnRows().keys()]).toEqual(["project", "worktree", "branch"]);
        expect(html).toMatch(/data-wrong="">missing worktree</);
        expect(textIn(html)).not.toMatch(/↑|●/);
    });

    it("opens with a click what the same part of the header opens", () => {
        const parts = treeParts(m.tree);
        const place = runComponent(CompanionPlace, { blockId: "b1" }, globalStore);
        const click = { stopPropagation: () => {}, currentTarget: null as Element };
        const clicked = ["branch", "ci", "pr"].map((key) => {
            place.one((el) => el.props.testId === `companion-place-${key}`).props.onClick(click);
            return key;
        });
        expect(m.runContextClick.mock.calls.map(([part]) => part)).toEqual(
            clicked.map((key) => parts.find((part) => part.key === key))
        );
        place.unmount();
    });

    it("draws no block for a terminal whose folder says nothing", () => {
        m.tree = { folder: "", pane: null, marker: null, offer: "" };
        expect(renderToStaticMarkup(<CompanionPlace blockId="b1" />)).toBe("");
        expect(renderToStaticMarkup(<CompanionPlace blockId="b1" branch="main" />)).toContain(
            'data-testid="companion-place-branch"'
        );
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
