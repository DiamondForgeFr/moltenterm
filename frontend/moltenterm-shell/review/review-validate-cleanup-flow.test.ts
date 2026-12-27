// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// FR-REV-038: what the Cleanup step says when the cleanup did not do all it was meant to (the independent review of the
// first delivery): a merge GitHub did not confirm, a branch kept for later pushes, a ticket closed but not moved to
// Done, the merge's own outcome, and the plan told before the merge. Invented data, both languages where a sentence is
// worded for each.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { translate } from "../i18n/i18n-core";
import type { ReviewCleanupResult, ReviewCleanupStepResult } from "./review-cleanup";
import { CleanupFates, fateOf, knownCleanupCode } from "./review-cleanup-codes";
import { mergedFooter } from "./review-done";
import type { ReviewMergePlan, ReviewMergeRecord } from "./review-client";
import type { ExplainFacts, ExplainTicket } from "./review-explain-facts";
import { buildValidateSteps, Translate } from "./review-stepper";
import {
    afterMerge,
    boardOf,
    cleanupHeading,
    cleanupOutcome,
    cleanupRows,
    nodeViews,
    notRunOf,
    planNotes,
} from "./review-validate-flow";

const en: Translate = (key, vars) => translate("en", key, vars);
const fr: Translate = (key, vars) => translate("fr", key, vars);
const Head = "a".repeat(40);
const Branch = "feature/414-pdf-logo";

function plan(over: Partial<ReviewMergePlan> = {}): ReviewMergePlan {
    return {
        id: "p1",
        repo: "o/n",
        number: 415,
        dir: "/p",
        ticket: 414,
        headref: Branch,
        baseref: "develop",
        headoid: Head,
        prstate: "OPEN",
        checks: [],
        steps: [{ id: "merge" }],
        cleanup: [
            { id: "pr", state: "planned" },
            { id: "ticket-close", state: "planned", ticket: 414 },
            { id: "ticket-done", state: "planned", ticket: 414 },
            { id: "review-worktree", state: "planned", code: "noreviewtree" },
            { id: "agent-worktree", state: "planned", code: "willremove", path: "/w/414", branch: Branch },
            { id: "local-branch", state: "planned", branch: Branch, base: "develop" },
            { id: "remote-branch", state: "planned", branch: Branch, base: "develop" },
            { id: "other-prs", state: "planned", base: "develop" },
        ],
        canmerge: true,
        warnings: [],
        createdat: 1,
        ...over,
    };
}

const merged: ReviewMergeRecord = {
    planid: "p1",
    method: "rebase",
    planhead: Head,
    state: "merged",
    code: "merged",
    head: Head,
    startedat: 1,
    endedat: 2,
};

type StepOver = Partial<Record<string, ReviewCleanupStepResult>>;

function cleanup(over: StepOver = {}): ReviewCleanupResult {
    const steps = [
        { id: "pr", state: "done", code: "merged", base: "develop" },
        { id: "ticket-close", state: "done", code: "closed", ticket: 414 },
        { id: "ticket-done", state: "done", code: "moveddone", ticket: 414 },
        { id: "review-worktree", state: "skipped", code: "noreviewtree" },
        { id: "agent-worktree", state: "done", code: "removed", path: "/w/414" },
        { id: "local-branch", state: "done", code: "deleted", branch: Branch },
        { id: "remote-branch", state: "done", code: "deletedbymerge", branch: Branch },
        { id: "local-trunk", state: "done", code: "updated", base: "develop", count: 2 },
        { id: "other-prs", state: "done", code: "otherprs", base: "develop", unaffected: 9, conflicting: 0, prs: [] },
    ].map((s) => over[s.id] ?? (s as ReviewCleanupStepResult));
    return { repo: "o/n", number: 415, branch: Branch, base: "develop", startedat: 3, endedat: 4, steps };
}

function input(t: Translate, c: ReviewCleanupResult | null, rec: ReviewMergeRecord | null = merged, facts?: ExplainFacts) {
    const p = plan();
    const steps = buildValidateSteps(t, { plan: p, record: rec, cleanup: c, headref: Branch, baseref: "develop" });
    return { steps, source: c?.steps ?? p.cleanup ?? [], record: rec, cleanup: c, facts: facts ?? null, baseref: "develop" };
}

const rowsOf = (t: Translate, c: ReviewCleanupResult | null, rec: ReviewMergeRecord | null = merged) =>
    cleanupRows(t, input(t, c, rec));

const row = (rows: ReturnType<typeof rowsOf>, id: string) => rows.find((r) => r.id === id);

function facts(over: Partial<ExplainFacts> = {}): ExplainFacts {
    const ticket: ExplainTicket = { number: 414, title: "PDF logo", state: "open", type: "sf-task", closes: true };
    return {
        number: 415,
        title: "Put the logo on the PDF",
        state: "open",
        headoid: Head,
        headref: Branch,
        baseref: "develop",
        files: 3,
        additions: 71,
        deletions: 6,
        top: [],
        closing: [414],
        ticket: 414,
        tickets: [ticket],
        ticketsread: true,
        ...over,
    };
}

const GoCodes = (() => {
    const dir = join(process.cwd(), "pkg/molten/review");
    const codes: string[] = [];
    for (const file of ["cleanup.go", "trunksync.go"]) {
        const text = readFileSync(join(dir, file), "utf8");
        for (const m of text.matchAll(/^\s*CleanupCode\w+\s*=\s*"([a-z]+)"/gm)) {
            codes.push(m[1]);
        }
    }
    return codes;
})();

describe("every code of the cleanup is told for what it did (FR-REV-038)", () => {
    it("reads the codes of wavesrv, so a new one fails here until it is classified", () => {
        expect(GoCodes.length).toBeGreaterThan(40);
        const unclassified = GoCodes.filter((c) => !knownCleanupCode(c));
        expect(unclassified).toEqual([]);
        expect(Object.keys(CleanupFates).filter((c) => !GoCodes.includes(c))).toEqual([]);
    });

    it("tells a code that is not known as not done, never as removed or as nothing to do", () => {
        expect(fateOf({ id: "agent-worktree", state: "skipped", code: "somethingnew" })).toBe("kept");
        expect(fateOf({ id: "remote-branch", state: "skipped" })).toBe("kept");
        const c = cleanup({ "agent-worktree": { id: "agent-worktree", state: "skipped", code: "somethingnew", path: "/w/414" } });
        const folders = row(rowsOf(en, c), "folders");
        expect(folders.state).toBe("needs");
        expect(folders.title).not.toBe("Nothing to remove");
        expect(folders.lines.join(" ")).toContain("Not done");
        expect(cleanupHeading(rowsOf(en, c))).toBe("needs");
    });

    // The folders and branches: what each skipped code leaves in place.
    const Kept: [string, string, string][] = [
        ["agent-worktree", "refusedhome", "Left as it is"],
        ["agent-worktree", "refusedrepo", "Left as it is"],
        ["agent-worktree", "locked", "Left as it is"],
        ["agent-worktree", "lockheld", "Left as it is"],
        ["agent-worktree", "kept", "Kept"],
        ["agent-worktree", "inuse", "Kept"],
        ["review-worktree", "notaworktree", "Left as it is"],
        ["local-branch", "treefailed", "Kept"],
        ["local-branch", "inkepttree", "Kept"],
        ["local-branch", "inmaincheckout", "Kept"],
        ["local-branch", "moved", "Kept"],
        ["remote-branch", "pushedafter", "Kept"],
        ["remote-branch", "localfirst", "Kept"],
    ];

    it.each(Kept)("%s %s is kept and says why, never removed and never nothing to remove", (id, code, start) => {
        const nothing = cleanup({
            "agent-worktree": { id: "agent-worktree", state: "skipped", code: "noagenttree" },
            "local-branch": { id: "local-branch", state: "skipped", code: "nolocalbranch" },
            "remote-branch": { id: "remote-branch", state: "skipped", code: "localfirst" },
        });
        expect(row(rowsOf(en, nothing), "folders").title).toBe("Nothing was removed");
        const c = cleanup({
            [id]: { id, state: "skipped", code, path: "/w/414", branch: Branch } as ReviewCleanupStepResult,
        });
        for (const lang of [en, fr]) {
            const folders = row(rowsOf(lang, c), "folders");
            expect(folders.state).toBe("needs");
            expect(folders.title).not.toMatch(/Nothing to remove|Folder and branches removed|Rien à supprimer|supprimés$/);
            expect(folders.lines.length).toBeGreaterThan(0);
            expect(folders.lines.join(" ")).not.toMatch(/^\s*$/);
        }
        expect(row(rowsOf(en, c), "folders").lines.join(" ")).toContain(start);
        expect(cleanupHeading(rowsOf(en, c))).toBe("needs");
    });

    it("says what was removed and what is kept when a folder is removed and a branch is not", () => {
        const c = cleanup({ "remote-branch": { id: "remote-branch", state: "skipped", code: "pushedafter", branch: Branch } });
        const folders = row(rowsOf(en, c), "folders");
        expect(folders.title).toBe("Part of it was put away, part was kept");
        expect(folders.lines).toContain("/w/414 removed.");
        expect(folders.lines.join(" ")).toContain(`Kept: origin/${Branch} has commits pushed after the merge.`);
        expect(cleanupHeading(rowsOf(en, c))).not.toBe("done");
    });

    it("never closes the window's footer on 'cleaned up' while a branch is kept", () => {
        const kept = cleanup({ "remote-branch": { id: "remote-branch", state: "skipped", code: "pushedafter", branch: Branch } });
        expect(mergedFooter(merged, kept)).toBe("needs");
        expect(mergedFooter(merged, cleanup())).toBe("done");
        for (const lang of ["en", "fr"]) {
            const kind = mergedFooter(merged, kept);
            expect(translate(lang, `review.done.footerSheet.${kind}`)).not.toMatch(/nettoyée|cleaned up/);
            expect(translate(lang, `review.done.footer.${kind}`)).not.toMatch(/nettoyée|cleaned up/);
        }
    });

    it("says everything is put away only when every step is done or truly had nothing to do", () => {
        expect(cleanupHeading(rowsOf(en, cleanup()))).toBe("done");
        const nothing = cleanup({
            "agent-worktree": { id: "agent-worktree", state: "skipped", code: "noagenttree" },
            "local-branch": { id: "local-branch", state: "skipped", code: "nolocalbranch" },
            "remote-branch": { id: "remote-branch", state: "done", code: "deletedbymerge" },
        });
        expect(row(rowsOf(en, nothing), "folders").state).toBe("done");
        const allNothing = cleanup({
            "agent-worktree": { id: "agent-worktree", state: "skipped", code: "noagenttree" },
            "local-branch": { id: "local-branch", state: "skipped", code: "nolocalbranch" },
            "remote-branch": { id: "remote-branch", state: "skipped", code: "alreadygone" },
        });
        const folders = row(rowsOf(en, allNothing), "folders");
        expect(folders.title).toBe("Nothing to remove");
        expect(cleanupHeading(rowsOf(en, allNothing))).toBe("done");
    });
});

describe("a cleanup that did not run says so (FR-REV-038)", () => {
    const Skipped = (id: ReviewCleanupStepResult["id"], over: Partial<ReviewCleanupStepResult> = {}): ReviewCleanupStepResult => ({
        id,
        state: "skipped",
        code: "prunconfirmed",
        ...over,
    });
    const notConfirmed = cleanup({
        pr: { id: "pr", state: "failed", code: "notmerged", error: "gh: pull request not merged" },
        "ticket-close": Skipped("ticket-close", { ticket: 414 }),
        "ticket-done": Skipped("ticket-done", { ticket: 414 }),
        "review-worktree": Skipped("review-worktree"),
        "agent-worktree": Skipped("agent-worktree"),
        "local-branch": Skipped("local-branch"),
        "remote-branch": Skipped("remote-branch"),
        "local-trunk": Skipped("local-trunk"),
        "other-prs": Skipped("other-prs"),
    });

    it("never says everything is put away, nothing to remove, or nothing to do", () => {
        for (const lang of [en, fr]) {
            const rows = rowsOf(lang, notConfirmed);
            expect(cleanupHeading(rows, cleanupOutcome(lang, input(lang, notConfirmed)).notRun)).toBe("notrun");
            expect(rows.map((r) => r.state)).toEqual(["skipped", "skipped", "skipped", "skipped"]);
        }
        const rows = rowsOf(en, notConfirmed);
        expect(row(rows, "folders").title).toBe("Not touched: the cleanup did not run");
        expect(row(rows, "ticket").title).toBe("The ticket was not closed");
        expect(row(rows, "trunk").title).toBe("develop was not updated here");
        expect(row(rows, "others").title).toBe("The other open PRs were not checked");
        expect(rows.flatMap((r) => r.lines)).toEqual([]);
        expect(translate("en", "review.validate.cleanupHeading.notrun")).toBe("Merged, but the cleanup did not run");
    });

    it("marks the Cleanup node and the footer as not done, never as done", () => {
        const rows = rowsOf(en, notConfirmed);
        const outcome = cleanupOutcome(en, input(en, notConfirmed));
        const flow = { plan: plan(), record: merged, queued: false, clicked: true };
        expect(nodeViews(en, flow, "none", rows)[2].tone).toBe("done");
        expect(nodeViews(en, flow, "none", rows, outcome)[2].tone).toBe("bad");
        const onlyCodes = cleanup(notConfirmedSteps());
        expect(mergedFooter(merged, notConfirmed)).toBe("failed");
        expect(mergedFooter(merged, onlyCodes)).toBe("failed");
        expect(mergedFooter(merged, cleanup())).toBe("done");
    });

    it("says why once, in the outcome block, and the four rows only say what was not touched", () => {
        const outcome = cleanupOutcome(en, input(en, notConfirmed));
        expect(outcome.lines.filter((l) => l.includes("the cleanup did not run"))).toHaveLength(1);
        expect(rowsOf(en, notConfirmed).flatMap((r) => r.lines)).toEqual([]);
    });

    // The first row of the Cleanup told "Rebased and merged into develop at abc1234" in red with a cross over a merge GitHub
    // did not show: it says what is true, with the warning mark, and keeps GitHub's error under it.
    it("says GitHub does not show the merge yet, in a warning, never a merge it cannot confirm", () => {
        for (const [lang, head, said] of [
            [en, "GitHub does not show the merge yet", "Rebased and merged"],
            [fr, "GitHub n'indique pas encore la fusion", "Rebasée et fusionnée"],
        ] as const) {
            const out = cleanupOutcome(lang, input(lang, notConfirmed));
            expect(out.state).toBe("needs");
            expect(out.lines[0]).toBe(head);
            expect(out.lines.join(" ")).not.toContain(said);
            expect(out.error).toContain("gh: pull request not merged");
        }
        const unreadable = cleanup({ ...notConfirmedSteps(), pr: { id: "pr", state: "failed", code: "unreadable", error: "boom" } });
        expect(cleanupOutcome(en, input(en, unreadable)).lines[0]).toBe("GitHub's answer about the merge could not be read");
        const onlyCodes = cleanup(notConfirmedSteps());
        expect(cleanupOutcome(en, input(en, onlyCodes)).lines[0]).toBe("The merge is not confirmed yet");
        expect(cleanupOutcome(en, input(en, onlyCodes)).state).toBe("needs");
    });

    it("keeps the Cleanup node and the heading as not done while the first row is a warning", () => {
        const rows = rowsOf(en, notConfirmed);
        const outcome = cleanupOutcome(en, input(en, notConfirmed));
        const flow = { plan: plan(), record: merged, queued: false, clicked: true };
        expect(nodeViews(en, flow, "none", rows, outcome)[2].tone).toBe("bad");
        expect(cleanupHeading(rows, outcome.notRun)).toBe("notrun");
    });

    it("keeps today's sentence and the error of the merge it could not confirm", () => {
        const out = cleanupOutcome(en, input(en, notConfirmed));
        expect(out.notRun).toBe(true);
        expect(out.lines).toContain("GitHub does not show the pull request as merged: the cleanup did not run.");
        expect(out.error).toContain("gh: pull request not merged");
        const unreadable = cleanup({ ...notConfirmedSteps(), pr: { id: "pr", state: "failed", code: "unreadable", error: "boom" } });
        expect(cleanupOutcome(en, input(en, unreadable)).lines).toContain(
            "The merged pull request could not be read: the cleanup did not run."
        );
        const onlyCodes = cleanup(notConfirmedSteps());
        expect(notRunOf(onlyCodes.steps, true)).toEqual({ kind: "unconfirmed" });
        expect(cleanupOutcome(en, input(en, onlyCodes)).lines).toContain("Not run: the merge could not be confirmed.");
    });

    function notConfirmedSteps(): StepOver {
        const ids: ReviewCleanupStepResult["id"][] = [
            "ticket-close",
            "ticket-done",
            "review-worktree",
            "agent-worktree",
            "local-branch",
            "remote-branch",
            "local-trunk",
            "other-prs",
        ];
        return Object.fromEntries(ids.map((id) => [id, Skipped(id)]));
    }

    it("is not a cleanup that did not run when nothing says so", () => {
        expect(notRunOf(cleanup().steps, true)).toBeNull();
        expect(notRunOf(cleanup().steps, false)).toBeNull();
        expect(cleanupOutcome(en, input(en, cleanup())).notRun).toBe(false);
    });
});

describe("the merge's own outcome, told with the cleanup (FR-REV-038)", () => {
    it("says how it merged, the head, and that GitHub updated the branch first", () => {
        const rec = { ...merged, head: "b".repeat(40) };
        const out = cleanupOutcome(en, input(en, cleanup(), rec));
        expect(out.state).toBe("done");
        expect(out.lines).toEqual([
            expect.stringMatching(/^Rebased and merged into develop at bbbbbbb/),
            "GitHub updated the branch first: merged head bbbbbbb.",
        ]);
        const fr1 = cleanupOutcome(fr, input(fr, cleanup(), rec));
        expect(fr1.lines[1]).toContain("bbbbbbb");
    });

    it("keeps the failed fetch with its error", () => {
        const c = cleanup({ pr: { id: "pr", state: "done", code: "merged", error: "fatal: unable to access origin" } });
        const out = cleanupOutcome(en, input(en, c));
        expect(out.state).toBe("needs");
        expect(out.lines).toContain("The fetch after the merge failed: the branches were checked against what this computer already had.");
        expect(out.error).toContain("unable to access origin");
    });

    it("says nothing of the merge before it merged", () => {
        expect(cleanupOutcome(en, input(en, null, { ...merged, state: "merging" }))).toBeNull();
    });

    it("gives every failing step its error, not only the first", () => {
        const c = cleanup({
            "agent-worktree": { id: "agent-worktree", state: "failed", error: "git: worktree is dirty" },
            "local-branch": { id: "local-branch", state: "failed", error: "git: branch is checked out" },
        });
        const folders = row(rowsOf(en, c), "folders");
        expect(folders.state).toBe("failed");
        expect(folders.error).toContain("worktree is dirty");
        expect(folders.error).toContain("branch is checked out");
        const failing = rowsOf(en, c).flatMap((r) => r.details).filter((d) => d.state === "failed");
        expect(failing.map((d) => d.error)).toEqual(["git: worktree is dirty", "git: branch is checked out"]);
    });
});

describe("the ticket row tells what happened to the ticket (FR-REV-038)", () => {
    it("tells a ticket closed but not moved to Done as that, never as one that could not be closed", () => {
        const c = cleanup({ "ticket-done": { id: "ticket-done", state: "failed", ticket: 414, error: "board: no such column" } });
        for (const [lang, title] of [
            [en, "Ticket #414 was closed, but could not be moved to Done"],
            [fr, "Le ticket #414 est fermé, mais n'a pas pu passer en Done"],
        ] as const) {
            const ticket = row(rowsOf(lang, c), "ticket");
            expect(ticket.state).toBe("failed");
            expect(ticket.title).toBe(title);
            expect(ticket.title).not.toMatch(/could not be closed|n'a pas pu être fermé/);
            expect(ticket.error).toBe("board: no such column");
        }
        const notClosed = cleanup({ "ticket-close": { id: "ticket-close", state: "failed", ticket: 414, error: "gh: 502" } });
        expect(row(rowsOf(en, notClosed), "ticket").title).toBe("Ticket #414 could not be closed");
    });

    it("says it is closed, then moved to Done, only when the ticket is known and the project has a board", () => {
        const waiting = (p: ReviewMergePlan, t: Translate = en) => {
            const steps = buildValidateSteps(t, { plan: p, record: merged, cleanup: null, headref: Branch, baseref: "develop" });
            return cleanupRows(t, {
                steps,
                source: p.cleanup,
                record: { ...merged, cleanuprunning: true },
                cleanup: null,
                facts: null,
                baseref: "develop",
            });
        };
        expect(row(waiting(plan()), "ticket").lines).toEqual(["It is closed, then moved to Done."]);
        const noBoard = plan({
            cleanup: plan().cleanup.map((s) => (s.id === "ticket-done" ? { ...s, code: "nosfworkflow" } : s)),
        });
        expect(row(waiting(noBoard), "ticket").lines).toEqual([
            "It is closed. This project has no workflow board, so nothing moves to Done.",
        ]);
        const unknown = plan({
            ticket: undefined,
            cleanup: plan().cleanup.map((s) => (s.id.startsWith("ticket") ? { ...s, ticket: undefined } : s)),
        });
        expect(row(waiting(unknown), "ticket").lines).toEqual(["The ticket this pull request closes, if any, is closed."]);
        expect(row(waiting(noBoard, fr), "ticket").lines[0]).toContain("rien ne passe en Done");
    });
});

// A project with no `.saasfoundry.json` has no ticket-done step in its plan: that is no board, not a board (the review of
// 48e6757c7). The three moments the window tells the ticket: before the merge, while the cleanup runs, and reopened.
describe("a project with no board never promises Done (FR-REV-038)", () => {
    const withoutDone = () => plan({ cleanup: plan().cleanup.filter((s) => s.id !== "ticket-done") });
    const rowOf = (p: ReviewMergePlan | undefined, source: ReviewMergePlan["cleanup"], t: Translate = en) => {
        const steps = buildValidateSteps(t, { plan: p, record: merged, cleanup: null, headref: Branch, baseref: "develop" });
        return row(
            cleanupRows(t, {
                steps,
                source,
                record: { ...merged, cleanuprunning: true },
                cleanup: null,
                facts: facts(),
                baseref: "develop",
            }),
            "ticket"
        );
    };

    it("before the merge: the Then line closes the ticket and moves nothing", () => {
        const p = withoutDone();
        for (const [t, closed, done] of [
            [en, "Ticket #414 is closed,", "moved to Done"],
            [fr, "le ticket #414 est fermé,", "passé en Done"],
        ] as const) {
            const line = afterMerge(t, p, buildValidateSteps(t, { plan: p, record: null, cleanup: null, headref: Branch, baseref: "develop" }), null)
                .line;
            expect(line).toContain(closed);
            expect(line).not.toContain(done);
        }
        const board = plan();
        const told = afterMerge(
            en,
            board,
            buildValidateSteps(en, { plan: board, record: null, cleanup: null, headref: Branch, baseref: "develop" }),
            null
        );
        expect(told.line).toContain("Ticket #414 is closed and moved to Done");
    });

    it("while the cleanup runs: the ticket row says there is no board", () => {
        const p = withoutDone();
        expect(rowOf(p, p.cleanup).lines).toEqual(["It is closed. This project has no workflow board, so nothing moves to Done."]);
        expect(rowOf(p, p.cleanup, fr).lines[0]).toContain("rien ne passe en Done");
        const known = plan();
        expect(rowOf(known, known.cleanup).lines).toEqual(["It is closed, then moved to Done."]);
    });

    it("reopened with no plan: says nothing is known of a board, and never promises Done", () => {
        const lines = rowOf(undefined, []).lines;
        expect(lines).toEqual(["It is closed, then moved to Done if this project has a workflow board."]);
        expect(lines.join(" ")).not.toContain("no workflow board");
        expect(rowOf(undefined, [], fr).lines[0]).toContain("si le projet a un tableau de workflow");
    });

    it("a ticket nobody knows is closed, if any, and the line does not move it to Done", () => {
        const unknown = plan({
            ticket: undefined,
            cleanup: plan().cleanup.map((s) => (s.id.startsWith("ticket") ? { ...s, ticket: undefined } : s)),
        });
        const t = en;
        const steps = buildValidateSteps(t, { plan: unknown, record: merged, cleanup: null, headref: Branch, baseref: "develop" });
        const noFacts = row(
            cleanupRows(t, {
                steps,
                source: unknown.cleanup,
                record: { ...merged, cleanuprunning: true },
                cleanup: null,
                facts: null,
                baseref: "develop",
            }),
            "ticket"
        );
        expect(noFacts.lines).toEqual(["The ticket this pull request closes, if any, is closed."]);
    });

    it("names the three states of the board by the steps the project's plan holds", () => {
        expect(boardOf([])).toBe("unknown");
        expect(boardOf(withoutDone().cleanup)).toBe("no");
        expect(boardOf(plan().cleanup.map((s) => (s.id === "ticket-done" ? { ...s, code: "nosfworkflow" } : s)))).toBe("no");
        expect(boardOf(plan().cleanup)).toBe("yes");
    });
});

describe("a ticket list that could not be read is not told as one ticket (FR-REV-038)", () => {
    const line = (f: ExplainFacts | null, failed = false, t: Translate = en) => {
        const p = plan();
        const steps = buildValidateSteps(t, { plan: p, record: null, cleanup: null, headref: Branch, baseref: "develop" });
        return afterMerge(t, p, steps, f, failed).line;
    };

    it("tells the general wording when GitHub did not answer for the tickets", () => {
        const unread = facts({ ticketsread: false, tickets: [], closing: [414, 415] });
        expect(line(unread)).toContain("the tickets this pull request closes, if any, are closed and moved to Done");
        expect(line(unread)).not.toContain("Ticket #414");
        expect(line(unread, false, fr)).toContain("les tickets que cette PR ferme, s'il y en a, sont fermés puis passés en Done");
    });

    it("tells it when the facts could not be read at all, and keeps no promise of Done without a board", () => {
        expect(line(null, true)).toContain("the tickets this pull request closes, if any, are closed and moved to Done");
        const p = plan({ cleanup: plan().cleanup.filter((s) => s.id !== "ticket-done") });
        const steps = buildValidateSteps(en, { plan: p, record: null, cleanup: null, headref: Branch, baseref: "develop" });
        const noBoard = afterMerge(en, p, steps, null, true).line;
        expect(noBoard).toContain("the tickets this pull request closes, if any, are closed,");
        expect(noBoard).not.toContain("Done");
    });

    it("names the ticket when the list was read, or when there was nothing to read", () => {
        expect(line(facts())).toContain("Ticket #414 is closed and moved to Done");
        expect(line(null)).toContain("Ticket #414 is closed and moved to Done");
        const none = facts({ ticketsread: false, tickets: [], closing: [], ticket: 0 });
        expect(line(none)).toContain("Ticket #414 is closed and moved to Done");
    });
});

describe("the plan after the merge, told in the Merge step (FR-REV-038)", () => {
    const steps = (p: ReviewMergePlan) =>
        buildValidateSteps(en, { plan: p, record: null, cleanup: null, headref: Branch, baseref: "develop" });
    const line = (p: ReviewMergePlan, t: Translate = en, f: ExplainFacts | null = null) =>
        afterMerge(t, p, buildValidateSteps(t, { plan: p, record: null, cleanup: null, headref: Branch, baseref: "develop" }), f)?.line;

    it("says what is closed and what is removed, in one line of the same form", () => {
        expect(line(plan())).toBe(
            "Then: Ticket #414 is closed and moved to Done, the working folder and its branches are removed unless one holds work."
        );
        expect(line(plan(), fr)).toBe(
            "Ensuite\u00a0: le ticket #414 est fermé puis passé en Done, le dossier de travail et ses branches sont supprimés sauf si l'un contient du travail."
        );
    });

    it("is true for a pull request that keeps its ticket open, has none, closes several, or has no board", () => {
        const keeps = plan({
            cleanup: plan().cleanup.map((s) =>
                s.id === "ticket-close" || s.id === "ticket-done" ? { ...s, code: "notclosing" } : s
            ),
        });
        expect(line(keeps)).toContain("Ticket #414 stays open (this pull request does not close it)");
        const none = plan({
            ticket: undefined,
            cleanup: plan().cleanup.map((s) =>
                s.id === "ticket-close" || s.id === "ticket-done" ? { ...s, code: "noticket", ticket: undefined } : s
            ),
        });
        expect(line(none)).toContain("no ticket is closed (none is linked)");
        expect(line(plan(), en, facts({ closing: [414, 415] }))).toContain(
            "Ticket #414 and Ticket #415 are closed and moved to Done"
        );
        const noBoard = plan({
            cleanup: plan().cleanup.map((s) => (s.id === "ticket-done" ? { ...s, code: "nosfworkflow" } : s)),
        });
        expect(line(noBoard)).toContain("Ticket #414 is closed,");
        expect(line(noBoard)).not.toContain("moved to Done");
    });

    it("says only the branches when no working folder is left, and nothing when no branch is", () => {
        const noFolder = plan({
            cleanup: plan().cleanup.map((s) => (s.id === "agent-worktree" ? { ...s, code: "noagenttree" } : s)),
        });
        expect(line(noFolder)).toContain("its branches are removed unless one holds work");
        const nothing = plan({
            cleanup: plan().cleanup.map((s) =>
                s.id === "agent-worktree"
                    ? { ...s, code: "noagenttree" }
                    : s.id.endsWith("-branch")
                      ? { ...s, code: "nolocalbranch" }
                      : s
            ),
        });
        expect(line(nothing)).toContain("nothing is removed");
    });

    it("keeps the full plan with today's sentences, the other pull requests included", () => {
        const after = afterMerge(en, plan(), steps(plan()), null);
        const told = after.details.flatMap((d) => d.lines).join("\n");
        expect(told).toContain("The worktrees and branches will be removed, unless one holds work that is not in the merged pull request");
        expect(told).toContain("Ticket #414 will be closed.");
        expect(told).toContain("Ticket #414 will move to Done.");
        expect(told).toContain("/w/414 will be removed.");
        expect(told).toContain("The other open pull requests on develop are left as they are");
    });

    it("says nothing when the plan carries no cleanup, and nothing after the merge", () => {
        expect(afterMerge(en, plan({ cleanup: [] }), [], null)).toBeNull();
        expect(afterMerge(en, undefined, [], null)).toBeNull();
    });
});

describe("what matters about the merge is readable without unfolding the checks (FR-REV-038)", () => {
    it("puts the head the merge is bound to among the notes under the method when the branch is updated first", () => {
        const behind = planNotes(en, plan({ behind: true }), "develop", "merge");
        expect(behind.inline.join(" ")).toContain("Bound to head aaaaaaa");
        expect(behind.details.join(" ")).not.toContain("Bound to head");
    });

    it("does the same for a refused method, and keeps it with the details otherwise", () => {
        const refused = planNotes(en, plan({ methodrefused: "squash" }), "develop", "rebase");
        expect(refused.inline.join(" ")).toContain("Bound to head aaaaaaa");
        const plain = planNotes(en, plan(), "develop", "rebase");
        expect(plain.inline.join(" ")).not.toContain("Bound to head");
        expect(plain.details.join(" ")).toContain("Bound to head aaaaaaa");
    });

    it("says a branch GitHub cannot rebase before the checks are unfolded", () => {
        const cannot = planNotes(en, plan({ cannotrebase: true }), "develop", "rebase");
        expect(cannot.inline.join(" ")).toContain("Bound to head aaaaaaa");
    });
});
