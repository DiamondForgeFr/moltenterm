// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The facts of where the main agent works (#3159, #3199): what each one shows, its name in words, which ones have more to say
// in a popover, and the drawing of a branch's commits.

import { describe, expect, it } from "vitest";
import type { HeaderContextPart } from "../header/header-model";
import { t, tCount } from "../i18n/i18n";
import type { TreeMarker } from "../worktree-model";
import { type BranchDetail, commitDrawing, placeFacts, withBranch } from "./companion-place-model";

const Sha = "0123456789abcdef";
const Path = "/tmp/demo/agent-51";

const branchPart: HeaderContextPart = { key: "branch", text: "fix/51-code-promo", sha: Sha, click: "overview" };

const Full: HeaderContextPart[] = [
    { key: "project", text: "demo-shop", title: "The project's folder" },
    { key: "worktree", text: "agent-51", marker: { kind: "worktree", path: Path } as TreeMarker },
    { ...branchPart, ahead: 2, dirty: true, upstream: "origin/fix/51-code-promo" },
    { key: "ci", text: "CI", sha: Sha, ci: { status: "failure", label: "CI", iconClass: "" }, click: "ci" },
    { key: "pr", text: "#51", pr: { number: 51, url: "u", title: "Promo code", draft: true }, click: "pr" },
];

const factsOf = (parts: HeaderContextPart[]) => placeFacts(parts, t, tCount);
const branchOf = (over: Partial<HeaderContextPart>) => factsOf([{ ...branchPart, ...over }])[0].detail as BranchDetail;

describe("the facts of where the agent works", () => {
    it("say the project, the folder, the branch, the checks and the pull request, in that order", () => {
        expect(factsOf(Full).map((fact) => [fact.key, fact.value])).toEqual([
            ["project", "demo-shop"],
            ["worktree", "agent-51"],
            ["branch", "fix/51-code-promo"],
            ["ci", "failed"],
            ["pr", "#51"],
        ]);
    });

    it("carry their name and their marks in words, since the line shows an icon", () => {
        expect(factsOf(Full).map((fact) => fact.name)).toEqual([
            "Project: demo-shop",
            "Folder: agent-51",
            "Branch: fix/51-code-promo, 2 commits to push, not committed",
            "Checks: failed",
            "Pull request: #51, draft",
        ]);
        expect(factsOf([{ ...branchPart, behind: 1 }])[0].name).toBe(
            "Branch: fix/51-code-promo, behind: 1 commit to pull"
        );
    });

    it("mark a check that failed and a folder that is gone, and nothing else", () => {
        const gone = factsOf([{ key: "worktree", text: "x", marker: { kind: "missing", path: Path } as TreeMarker }]);
        expect(gone[0]).toMatchObject({ wrong: true, detail: { kind: "worktree", path: Path, missing: true } });
        expect(
            factsOf(Full)
                .filter((fact) => fact.wrong)
                .map((fact) => fact.key)
        ).toEqual(["ci"]);
    });

    it("say where a terminal went that left its worktree, in the fact's name and its detail", () => {
        const marker = { kind: "worktree", path: Path, outside: true, outsideDir: "/tmp/demo/theme" } as TreeMarker;
        const [fact] = factsOf([{ key: "worktree", text: "agent-51", marker }]);
        expect(fact.name).toBe("Folder: agent-51, This terminal is now in /tmp/demo/theme, outside its worktree.");
        expect(fact.detail).toMatchObject({ path: Path, outsideDir: "/tmp/demo/theme" });
    });

    it("keep the click a part has in a header, and give none to the others", () => {
        const clicked = factsOf(Full).filter((fact) => fact.part != null);
        expect(clicked.map((fact) => fact.key)).toEqual(["branch", "ci", "pr"]);
        expect(clicked.map((fact) => fact.part)).toEqual(Full.slice(2));
    });
});

describe("the facts that have more to say", () => {
    it("are the worktree, the checks and the pull request, and never the project", () => {
        const details = Object.fromEntries(factsOf(Full).map((fact) => [fact.key, fact.detail]));
        expect(details.project).toBeUndefined();
        expect(details.worktree).toEqual({ kind: "worktree", path: Path, missing: false, outsideDir: "" });
        expect(details.ci).toEqual({ kind: "ci", status: "failure", sha: "0123456" });
        expect(details.pr).toEqual({ kind: "pr", number: 51, title: "Promo code", draft: true });
    });

    it("are not a clean branch with nothing to push or to pull", () => {
        expect(branchOf({ ahead: 0, behind: 0, dirty: false, upstream: "origin/x" })).toBeUndefined();
        expect(branchOf({})).toBeUndefined();
    });

    it.each<[string, Partial<HeaderContextPart>]>([
        ["changes that are not committed", { dirty: true }],
        ["commits to push", { ahead: 1 }],
        ["commits to pull", { behind: 1 }],
        ["a detached HEAD", { detached: true }],
    ])("are a branch with %s", (_name, over) => {
        expect(branchOf(over)).toMatchObject({ kind: "branch", name: "fix/51-code-promo" });
    });

    it("say whether the branch follows one of a remote, without which nothing was sent", () => {
        expect(branchOf({ ahead: 1, upstream: "origin/x" }).tracked).toBe(true);
        expect(branchOf({ ahead: 1, upstream: "" }).tracked).toBe(false);
    });

    it("copy the branch, the one a detached HEAD stands for, or else its commit", () => {
        expect(branchOf({ dirty: true })).toMatchObject({ copy: "fix/51-code-promo", copiesCommit: false });
        const named = { text: "detached at develop", detached: true, detachedBranch: "develop" };
        expect(branchOf(named)).toMatchObject({ copy: "develop", copiesCommit: false, detachedAt: "0123456" });
        expect(branchOf({ text: "detached at 0123456", detached: true })).toMatchObject({
            copy: Sha,
            copiesCommit: true,
        });
    });
});

describe("the branch the session names", () => {
    it("is a fact when the folder gives none, a terminal that is not on this computer for instance", () => {
        expect(withBranch([], "main", t)).toEqual([{ key: "branch", name: "Branch: main", value: "main" }]);
    });

    it("never stands beside the folder's own, and says nothing when the session names none", () => {
        const facts = factsOf(Full);
        expect(withBranch(facts, "other", t)).toBe(facts);
        expect(withBranch([], "", t)).toEqual([]);
    });
});

describe("the drawing of a branch's commits", () => {
    const branch = (over: Partial<BranchDetail>): BranchDetail => ({
        kind: "branch",
        name: "b",
        copy: "b",
        copiesCommit: false,
        detachedAt: "",
        tracked: true,
        ahead: 0,
        behind: 0,
        dirty: false,
        ...over,
    });
    const kinds = (over: Partial<BranchDetail>) => commitDrawing(branch(over)).main.map((dot) => dot.kind);

    it("goes from what was sent to what is to push, then to what is not committed", () => {
        const drawing = commitDrawing(branch({ ahead: 2, dirty: true }));
        expect(drawing.main).toEqual([
            { x: 50, kind: "sent" },
            { x: 102, kind: "sent" },
            { x: 156, kind: "push" },
            { x: 206, kind: "push" },
            { x: 260, kind: "dirty" },
        ]);
        expect(drawing).toMatchObject({ width: 276, height: 34, mainY: 17, mainEnd: 270, pull: [] });
    });

    it("draws no commit as sent on a branch that follows none", () => {
        expect(kinds({ tracked: false, ahead: 1 })).toEqual(["push"]);
        expect(kinds({ tracked: false, dirty: true })).toEqual(["dirty"]);
    });

    it("draws a few dots however many commits there are, inside its frame and never on each other", () => {
        for (const count of [1, 2, 3, 5000]) {
            const drawing = commitDrawing(branch({ ahead: count, behind: count, dirty: true }));
            const commits = (dots: typeof drawing.main) => dots.filter((dot) => dot.kind !== "more");
            expect(commits(drawing.main).length).toBeLessThanOrEqual(5);
            expect(commits(drawing.pull).length).toBeLessThanOrEqual(2);
            for (const line of [drawing.main, drawing.pull]) {
                const xs = line.map((dot) => dot.x);
                expect(xs).toEqual([...new Set(xs)].sort((a, b) => a - b));
                expect(Math.max(...xs)).toBeLessThan(drawing.width);
            }
        }
        expect(kinds({ ahead: 3 })).toEqual(["sent", "sent", "push", "more", "more", "more", "push"]);
    });

    it("draws the commits to pull on a line of their own, above, from the last one sent", () => {
        const drawing = commitDrawing(branch({ behind: 1 }));
        expect(drawing.pull).toEqual([{ x: 260, kind: "pull" }]);
        expect(drawing.pullFrom).toBe(102);
        expect(drawing.pullY).toBeLessThan(drawing.mainY);
        expect(drawing.main.map((dot) => dot.kind)).toEqual(["sent", "sent"]);
    });

    it("draws nothing for a detached HEAD whose commit is already on a remote", () => {
        expect(commitDrawing(branch({ tracked: false, detachedAt: "0123456" }))).toBeNull();
    });
});
