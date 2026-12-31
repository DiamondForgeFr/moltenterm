// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Where the main agent works, in its card (#3159, #3199): one line of facts over an invented folder, each with its click and
// either a popover, when it has more to say, or an ordinary tip for a value that is cut; what the popovers say; and the
// portrait the card shares with the side panel. The facts themselves are in companion-place-model.test.ts.

import { globalStore } from "@/app/store/jotaiStore";
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AgentPortrait } from "../agent-portrait";
import { runComponent } from "../component-fixture";
import { type TermTree, treeParts } from "../header/term-tree";
import { t } from "../i18n/i18n";
import type { PaneAccountView } from "../settings/agent-accounts-model";
import type { TreeMarker } from "../worktree-model";
import { CompanionPlace } from "./companion-place";
import type { BranchDetail, PlaceDetail } from "./companion-place-model";
import { PlaceTipBody } from "./companion-place-tip";

const m = vi.hoisted(() => ({
    tree: null as TermTree,
    account: null as PaneAccountView,
    runContextClick: vi.fn(),
}));

vi.mock("react", async (original) => (await import("../component-fixture")).withHooks(await original<object>()));
vi.mock("jotai", async (original) => (await import("../component-fixture")).withAtoms(await original<object>()));
vi.mock("../header/term-tree", async (original) => ({ ...(await original<object>()), useTermTree: () => m.tree }));
vi.mock("../settings/agent-accounts-view", async (original) => ({
    ...(await original<object>()),
    useScopedAccount: () => m.account,
}));
vi.mock("../header/context-click", () => ({ runContextClick: m.runContextClick }));
vi.mock("../tab-identity-ui", async (original) => ({ ...(await original<object>()), getHomeDir: () => "/home/demo" }));

const Folder = "/home/demo/shop/agent-51";
const Css = readFileSync(new URL("./companion-dashboard.css", import.meta.url), "utf8");

// The folder of an agent's terminal, as its probe answers it.
function tree(over: Partial<TermTree["pane"]> = {}, marker: Partial<TreeMarker> = { kind: "worktree" }): TermTree {
    return {
        folder: Folder,
        offer: "",
        marker: { label: "agent-51", title: `Worktree ${Folder}`, branch: "", path: Folder, ...marker } as TreeMarker,
        pane: {
            folder: Folder,
            projectName: "demo-shop",
            projectTitle: "/home/demo/shop",
            branch: "fix/51-code-promo",
            branchTitle: "fix/51-code-promo, 2 commits to push",
            sha: "0123456789abcdef",
            ahead: 2,
            behind: 0,
            upstream: "origin/fix/51-code-promo",
            dirty: true,
            ci: { status: "failure", label: "CI failed" },
            pr: { number: 51, url: "https://example.test/pull/51", title: "Promo code", draft: true },
            ...over,
        } as TermTree["pane"],
    };
}

const Clean = { ahead: 0, dirty: false, ci: null, pr: null } as Partial<TermTree["pane"]>;

type Drawn = { tag: string; words: string };

const textIn = (html: string) =>
    html
        .replace(/<[^>]*>/g, " ")
        .replace(/\s+/g, " ")
        .trim();

// The facts the companion draws, by key: the opening tag and the words in it.
function drawnFacts(): Map<string, Drawn> {
    const html = renderToStaticMarkup(<CompanionPlace blockId="b1" branch="other" />);
    return new Map(
        [...html.matchAll(/<(span|button)[^>]*data-testid="companion-place-(\w+)"[^>]*>/g)].map((match) => {
            const [tag, name, key] = match;
            const rest = html.slice(match.index + tag.length);
            const ends = name === "button" ? rest.indexOf("</button>") : rest.search(/<button|$/);
            return [key, { tag, words: textIn(rest.slice(0, ends)) }];
        })
    );
}

describe("where the agent works, as the companion draws it", () => {
    beforeEach(() => {
        m.tree = tree();
        m.runContextClick.mockClear();
    });

    it("says on one line all that the header of its terminal said: its words, its marks and its click", () => {
        const parts = treeParts(m.tree);
        expect(parts.map((part) => part.key)).toEqual(["project", "worktree", "branch", "ci", "pr"]);
        const facts = drawnFacts();
        expect([...facts.keys()]).toEqual(parts.map((part) => part.key));
        expect(Object.fromEntries([...facts].map(([key, fact]) => [key, fact.words]))).toEqual({
            project: "demo-shop",
            worktree: "agent-51",
            branch: "fix/51-code-promo ↑2 ●",
            ci: "failed",
            pr: "#51 draft",
        });
        const html = renderToStaticMarkup(<CompanionPlace blockId="b1" />);
        expect(html.match(/class="mt-cdash-place-line"/g)).toHaveLength(1);
        expect(html).toContain(`role="img" aria-label="${t("shell.header.dirty")}"`);
    });

    it("gives the name of each fact to assistive technology, and an icon to the eye", () => {
        for (const [key, fact] of drawnFacts()) {
            expect(fact.tag, key).toMatch(new RegExp(`aria-label="${t(`companion.place.${key}`)}: `));
        }
        const html = renderToStaticMarkup(<CompanionPlace blockId="b1" />);
        expect(html.match(/<svg[^>]*aria-hidden="true"/g)).toHaveLength(5);
    });

    it("opens a popover on the facts with more to say, which the keyboard reaches, and on no other", () => {
        const facts = drawnFacts();
        for (const [key, fact] of facts) {
            const more = key !== "project";
            expect(fact.tag.includes("data-popover"), key).toBe(more);
            expect(fact.tag.startsWith("<button"), key).toBe(more);
            // Never both: the page's tip and the popover would open one over the other.
            expect(fact.tag.includes("data-tip"), key).toBe(!more);
        }
        m.tree = tree(Clean, { kind: "main" });
        const plain = drawnFacts();
        expect([...plain.keys()]).toEqual(["project", "branch"]);
        for (const [key, fact] of plain) {
            expect(fact.tag, key).not.toContain("data-popover");
        }
        // The value itself, which the page's tip shows only when it is cut on screen.
        expect(plain.get("project").tag).toContain('data-tip="demo-shop"');
        expect(plain.get("branch").tag).toContain('data-tip="fix/51-code-promo"');
    });

    it("says a worktree that is gone, and nothing of a tree that is clean and pushed", () => {
        m.tree = tree(Clean, { kind: "missing", label: "missing worktree" });
        const facts = drawnFacts();
        expect([...facts.keys()]).toEqual(["project", "worktree", "branch"]);
        expect(facts.get("worktree").words).toBe("missing worktree");
        expect(facts.get("worktree").tag).toContain('data-wrong=""');
        expect(facts.get("branch").words).toBe("fix/51-code-promo");
    });

    it("takes from the probe what only the popover of the branch says", () => {
        const probed = {
            behind: 3,
            upstream: "origin/x",
            detached: true,
            detachedBranch: "develop",
            sha: "0123456789",
        };
        m.tree = tree({ ...Clean, ...probed });
        expect(treeParts(m.tree).find((part) => part.key === "branch")).toMatchObject(probed);
        expect(drawnFacts().get("branch").tag).toContain("behind: 3 commits to pull");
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

    it("draws no line for a terminal whose folder says nothing", () => {
        m.tree = { folder: "", pane: null, marker: null, offer: "" };
        expect(renderToStaticMarkup(<CompanionPlace blockId="b1" />)).toBe("");
        expect(renderToStaticMarkup(<CompanionPlace blockId="b1" branch="main" />)).toContain(
            'data-testid="companion-place-branch"'
        );
    });

    it("wraps between the facts and never inside one: a value too long is cut", () => {
        const rule = (selector: string) => Css.slice(Css.indexOf(`\n${selector} {`)).split("}")[0];
        expect(rule(".mt-cdash-place-line")).toContain("flex-wrap: wrap");
        expect(rule(".mt-cdash-place-fact")).toContain("max-width: 100%");
        expect(rule(".mt-cdash-place-v")).toMatch(/overflow: hidden;\s*text-overflow: ellipsis;\s*white-space: nowrap/);
        expect(rule(".mt-cdash-place-fact.is-account")).toContain("margin-left: auto");
    });
});

describe("the account at the end of the line", () => {
    const account = (framed: boolean) =>
        ({ name: "Work", framed, title: "Work: Claude Code. This workspace uses Personal." }) as PaneAccountView;
    const accountFact = (framed: boolean) => {
        m.account = account(framed);
        return drawnFacts().get("account").tag;
    };

    afterEach(() => {
        m.account = null;
    });

    it("has no popover, and says nothing on hover but a name that is cut", () => {
        m.tree = tree();
        expect(accountFact(false)).toContain('data-tip="Work"');
        expect(accountFact(false)).not.toContain("data-popover");
    });

    it("keeps its warning on hover when it is not the account of the workspace", () => {
        expect(accountFact(true)).toContain('data-tip="Work: Claude Code. This workspace uses Personal."');
        expect(accountFact(true)).toContain(`aria-label="Account: Work, ${t("accounts.tag.off")}"`);
    });
});

describe("what a popover says", () => {
    const draw = (detail: PlaceDetail) => renderToStaticMarkup(<PlaceTipBody detail={detail} />);
    const branch = (over: Partial<BranchDetail>): BranchDetail => ({
        kind: "branch",
        name: "fix/51-code-promo",
        copy: "fix/51-code-promo",
        copiesCommit: false,
        detachedAt: "",
        tracked: true,
        ahead: 0,
        behind: 0,
        dirty: false,
        ...over,
    });

    it("is the whole path of a worktree, with its copy button, and that it is gone", () => {
        const html = draw({ kind: "worktree", path: Folder, missing: false, outsideDir: "" });
        expect(textIn(html)).toBe("Working folder ~/shop/agent-51");
        expect(html).toContain('aria-label="Copy the path"');
        expect(textIn(draw({ kind: "worktree", path: Folder, missing: true, outsideDir: "" }))).toBe(
            "Missing working folder ~/shop/agent-51 It was removed outside MoltenTerm."
        );
    });

    it("warns that the terminal left its worktree, after the worktree's path", () => {
        const outsideDir = "/home/demo/shop/theme";
        const html = draw({ kind: "worktree", path: Folder, missing: false, outsideDir });
        expect(textIn(html)).toBe(
            "Working folder ~/shop/agent-51 This terminal is now in ~/shop/theme, outside its worktree."
        );
        expect(html).toMatch(/data-warning="">This terminal/);
        expect(Css).toMatch(/\.mt-cplace-sub\[data-warning\] \{\s*color: var\(--mt-state-warning\);/);
    });

    it("keeps its clicks: they reach no handler of the companion through the portal", () => {
        const body = runComponent(
            PlaceTipBody,
            { detail: { kind: "worktree", path: Folder, missing: false, outsideDir: "" } },
            globalStore
        );
        const stopPropagation = vi.fn();
        body.one((el) => el.props.className === "mt-cplace-tip").props.onClick?.({ stopPropagation });
        expect(stopPropagation).toHaveBeenCalledTimes(1);
        body.unmount();
    });

    it("is the branch and its commits in words, the drawing being hidden from assistive technology", () => {
        const html = draw(branch({ ahead: 2, dirty: true }));
        expect(textIn(html)).toBe("fix/51-code-promo sent 2 commits to push not committed");
        expect(html).toContain('aria-label="Copy the branch name"');
        expect(html).toMatch(/<svg class="mt-cplace-commits"[^>]*aria-hidden="true"/);
        expect(textIn(draw(branch({ behind: 3 })))).toBe("fix/51-code-promo behind: 3 commits to pull sent");
    });

    it("never says sent of a branch that follows none", () => {
        const html = draw(branch({ tracked: false, ahead: 1 }));
        expect(textIn(html)).toBe("fix/51-code-promo 1 commit to push");
        expect(html).not.toContain('data-commit="sent"');
    });

    it("says a detached HEAD, with the commit to copy when it stands for no branch", () => {
        const html = draw(
            branch({ name: "detached at 0123456", detachedAt: "0123456", copiesCommit: true, tracked: false })
        );
        expect(textIn(html)).toBe("detached at 0123456 On commit 0123456, not on a branch");
        expect(html).toContain('aria-label="Copy the commit"');
        expect(html).not.toContain("mt-cplace-commits");
    });

    it.each([
        ["failure", "Checks failed On commit 0123456 Click to see what failed"],
        ["success", "Checks passed On commit 0123456 Click to see the checks"],
        ["running", "Checks running On commit 0123456 Click to see the checks"],
    ])("is the verdict of the checks, their commit and what a click opens (%s)", (status, words) => {
        expect(textIn(draw({ kind: "ci", status, sha: "0123456" }))).toBe(words);
    });

    it("is the title of the pull request, its number, whether it is a draft, and what a click opens", () => {
        const pr = { kind: "pr", number: 51, title: "Promo code" } as const;
        expect(textIn(draw({ ...pr, draft: true }))).toBe("Promo code Pull request #51, draft Click to open it");
        expect(textIn(draw({ ...pr, draft: false }))).toBe("Promo code Pull request #51 Click to open it");
    });

    it("draws the commits with no motion when motion is reduced: its duration is a token that is 0 then", () => {
        expect(Css).toContain("animation: mt-cplace-draw var(--mt-duration-flow)");
        const tokens = readFileSync(new URL("../tokens.css", import.meta.url), "utf8");
        expect(tokens.match(/--mt-duration-flow: 0ms/g)).toHaveLength(2);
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
