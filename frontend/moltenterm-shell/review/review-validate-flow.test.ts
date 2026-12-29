// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from "vitest";
import { translate } from "../i18n/i18n-core";
import type { ReviewCleanupResult, ReviewCleanupStepResult } from "./review-cleanup";
import type { ReviewMergeCheck, ReviewMergePlan, ReviewMergeRecord } from "./review-client";
import type { ExplainFacts, ExplainParent, ExplainTicket } from "./review-explain-facts";
import {
    activeStep,
    cleanupHeading,
    cleanupRows,
    FlowState,
    footerKind,
    lineFill,
    mergeProblem,
    navLocked,
    nodeViews,
    parentLine,
    planNotes,
} from "./review-validate-flow";
import { buildValidateSteps, Translate } from "./review-stepper";

const en: Translate = (key, vars) => translate("en", key, vars);
const fr: Translate = (key, vars) => translate("fr", key, vars);

const okChecks: ReviewMergeCheck[] = [
    { id: "open", state: "ok" },
    { id: "ci", state: "ok", code: "passed", count: 3 },
    { id: "conflict", state: "ok", base: "develop" },
];

function plan(over: Partial<ReviewMergePlan> = {}): ReviewMergePlan {
    return {
        id: "p1",
        repo: "o/n",
        number: 415,
        dir: "/p",
        ticket: 414,
        headref: "feature/414-pdf-logo",
        baseref: "develop",
        headoid: "a".repeat(40),
        prstate: "OPEN",
        checks: okChecks,
        steps: [{ id: "merge" }],
        cleanup: [
            { id: "pr", state: "planned" },
            { id: "ticket-close", state: "planned", ticket: 414 },
            { id: "ticket-done", state: "planned", ticket: 414 },
            { id: "review-worktree", state: "planned", code: "noreviewtree" },
            { id: "agent-worktree", state: "planned", code: "willremove", path: "/w/414", branch: "feature/414-pdf-logo" },
            { id: "local-branch", state: "planned", branch: "feature/414-pdf-logo", base: "develop" },
            { id: "remote-branch", state: "planned", branch: "feature/414-pdf-logo", base: "develop" },
            { id: "other-prs", state: "planned", base: "develop" },
        ],
        canmerge: true,
        warnings: [],
        createdat: 1,
        ...over,
    };
}

function record(state: ReviewMergeRecord["state"], over: Partial<ReviewMergeRecord> = {}): ReviewMergeRecord {
    return { planid: "p1", method: "rebase", planhead: "a".repeat(40), state, startedat: 1, ...over };
}

const merged = record("merged", { code: "merged", head: "a".repeat(40), endedat: 2 });

function flow(over: Partial<FlowState> = {}): FlowState {
    return { plan: plan(), record: null, queued: false, clicked: false, ...over };
}

type StepOver = Partial<Record<string, ReviewCleanupStepResult>>;

function cleanup(over: StepOver = {}): ReviewCleanupResult {
    const steps: ReviewCleanupStepResult[] = [
        { id: "pr", state: "done", code: "merged", base: "develop" },
        { id: "ticket-close", state: "done", code: "closed", ticket: 414 },
        { id: "ticket-done", state: "done", code: "moveddone", ticket: 414 },
        { id: "review-worktree", state: "skipped", code: "noreviewtree" },
        { id: "agent-worktree", state: "done", code: "removed", path: "/w/414" },
        { id: "local-branch", state: "done", code: "deleted", branch: "feature/414-pdf-logo" },
        { id: "remote-branch", state: "done", code: "deletedbymerge", branch: "feature/414-pdf-logo" },
        { id: "local-trunk", state: "done", code: "updated", base: "develop", count: 2 },
        { id: "other-prs", state: "done", code: "otherprs", base: "develop", unaffected: 9, conflicting: 0, prs: [] },
    ].map((s) => over[s.id] ?? (s as ReviewCleanupStepResult));
    return { repo: "o/n", number: 415, branch: "feature/414-pdf-logo", base: "develop", startedat: 3, endedat: 4, steps };
}

function rowsOf(
    t: Translate,
    o: {
        record?: ReviewMergeRecord | null;
        cleanup?: ReviewCleanupResult | null;
        facts?: ExplainFacts | null;
        plan?: ReviewMergePlan;
    } = {}
) {
    const rec = o.record === undefined ? merged : o.record;
    const clean = o.cleanup === undefined ? cleanup() : o.cleanup;
    const p = o.plan ?? plan();
    const steps = buildValidateSteps(t, { plan: p, record: rec, cleanup: clean, headref: "x", baseref: "develop" });
    return cleanupRows(t, {
        steps,
        source: clean?.steps ?? p.cleanup ?? [],
        record: rec,
        cleanup: clean,
        facts: o.facts ?? null,
        baseref: "develop",
    });
}

function row(rows: ReturnType<typeof rowsOf>, id: string) {
    return rows.find((r) => r.id === id);
}

function ticket(over: Partial<ExplainTicket> = {}): ExplainTicket {
    return { number: 414, title: "PDF logo", state: "open", type: "sf-task", closes: true, ...over };
}

function facts(tickets: ExplainTicket[], closing = [414]): ExplainFacts {
    return {
        number: 415,
        title: "Put the logo on the PDF",
        state: "open",
        headoid: "a".repeat(40),
        headref: "feature/414-pdf-logo",
        baseref: "develop",
        files: 3,
        additions: 71,
        deletions: 6,
        top: [],
        closing,
        ticket: closing[0],
        tickets,
        ticketsread: true,
    };
}

const parent: ExplainParent = {
    number: 410,
    title: "Export invoices",
    state: "open",
    type: "sf-story",
    parts: [
        { number: 413, state: "closed" },
        { number: 414, state: "open" },
        { number: 416, state: "open" },
    ],
};

describe("which step the window shows (AC1)", () => {
    it("opens on Explanation, whatever the plan says", () => {
        expect(activeStep(flow())).toBe("explain");
        expect(activeStep(flow({ plan: undefined }))).toBe("explain");
    });

    it("goes where the developer went, as long as no merge is under way", () => {
        expect(activeStep(flow({ chosen: "merge" }))).toBe("merge");
        expect(activeStep(flow({ chosen: "explain", record: record("refused", { refused: "check" }) }))).toBe("explain");
    });

    it("reopens on Merge after a merge that ended without merging", () => {
        expect(activeStep(flow({ record: record("refused", { refused: "check" }) }))).toBe("merge");
        expect(activeStep(flow({ record: record("failed") }))).toBe("merge");
        expect(activeStep(flow({ record: record("cancelled") }))).toBe("merge");
    });

    it("reopens on the step a running, queued or just clicked merge is at", () => {
        for (const state of ["checking", "updating", "waitingci", "merging", "queued"] as const) {
            expect(activeStep(flow({ record: record(state), chosen: "explain" }))).toBe("merge");
        }
        expect(activeStep(flow({ queued: true }))).toBe("merge");
        expect(activeStep(flow({ clicked: true, chosen: "explain" }))).toBe("merge");
    });

    it("reopens on Cleanup once merged, and the cleanup takes the window by itself", () => {
        expect(activeStep(flow({ record: merged }))).toBe("cleanup");
        expect(activeStep(flow({ record: merged, chosen: "explain", queued: true }))).toBe("cleanup");
        expect(activeStep(flow({ record: record("merging"), chosen: "merge" }))).toBe("merge");
    });

    it("locks the nodes once the merge is under way or done", () => {
        expect(navLocked(flow())).toBe(false);
        expect(navLocked(flow({ record: record("refused", { refused: "check" }) }))).toBe(false);
        expect(navLocked(flow({ record: record("merging") }))).toBe(true);
        expect(navLocked(flow({ record: merged }))).toBe(true);
        expect(navLocked(flow({ queued: true }))).toBe(true);
        expect(navLocked(flow({ clicked: true }))).toBe(true);
    });

    it("fills the line up to the step the window is at", () => {
        expect(lineFill("explain")).toEqual([false, false]);
        expect(lineFill("merge")).toEqual([true, false]);
        expect(lineFill("cleanup")).toEqual([true, true]);
    });
});

describe("the nodes of the stepper (AC1, AC10)", () => {
    const steps = (p: ReviewMergePlan) =>
        buildValidateSteps(en, { plan: p, record: null, cleanup: null, headref: "x", baseref: "develop" });

    it("says the step it is at, the steps done and the steps to come", () => {
        const nodes = nodeViews(en, flow(), "none", null);
        expect(nodes.map((n) => [n.id, n.tone, n.current])).toEqual([
            ["explain", "todo", true],
            ["merge", "todo", false],
            ["cleanup", "todo", false],
        ]);
        expect(nodes.map((n) => n.label)).toEqual(["1. Explanation", "2. Merge", "3. Cleanup"]);
        expect(nodes[0].stateText).toBe("Current step");
        expect(nodes[1].stateText).toBe("to come");
        const onMerge = nodeViews(en, flow({ chosen: "merge" }), "none", null);
        expect(onMerge.map((n) => [n.tone, n.current])).toEqual([
            ["done", false],
            ["todo", true],
            ["todo", false],
        ]);
        expect(onMerge[0].stateText).toBe("done");
    });

    it("leads to a step that is reached or reachable, never to Cleanup before the merge", () => {
        const nodes = nodeViews(en, flow(), "none", null);
        expect(nodes.map((n) => n.enabled)).toEqual([false, true, false]);
        const onMerge = nodeViews(en, flow({ chosen: "merge" }), "none", null);
        expect(onMerge.map((n) => n.enabled)).toEqual([true, false, false]);
    });

    it("leads nowhere once the merge is under way or done", () => {
        expect(nodeViews(en, flow({ record: record("waitingci") }), "none", null).map((n) => n.enabled)).toEqual([
            false,
            false,
            false,
        ]);
        expect(nodeViews(en, flow({ record: merged }), "none", []).map((n) => n.enabled)).toEqual([false, false, false]);
    });

    it("marks the Merge node from Explanation when a check fails or the branch conflicts", () => {
        const failing = plan({
            canmerge: false,
            checks: [...okChecks.slice(0, 2), { id: "conflict", state: "fail", code: "conflicting", base: "develop" }],
        });
        const problem = mergeProblem(steps(failing), failing, false, false);
        expect(problem).toBe("bad");
        const nodes = nodeViews(en, flow({ plan: failing }), problem, null);
        expect(nodes[1].tone).toBe("bad");
        expect(nodes[1].stateText).toBe("problem");
        expect(nodes[0].current).toBe(true);
    });

    it("marks it as needing attention for a warning, until the developer ticks the confirmation", () => {
        const warn = plan({
            warnings: ["ci"],
            checks: [...okChecks.slice(0, 1), { id: "ci", state: "warn", code: "failingoptional", count: 1, names: ["e2e"] }],
        });
        expect(mergeProblem(steps(warn), warn, false, false)).toBe("warn");
        expect(mergeProblem(steps(warn), warn, false, true)).toBe("none");
        expect(nodeViews(en, flow({ plan: warn }), "warn", null)[1].stateText).toBe("needs your attention");
    });

    it("marks a branch GitHub cannot rebase as needing attention even when the warnings are ticked", () => {
        const cannot = plan({
            canmerge: false,
            checks: [...okChecks, { id: "rebase", state: "warn", code: "mergecommit", base: "develop" }],
        });
        expect(mergeProblem(steps(cannot), cannot, false, true)).toBe("warn");
    });

    it("marks a pull request built on an open one as needing attention", () => {
        expect(mergeProblem(steps(plan()), plan(), true, false)).toBe("warn");
    });

    it("says nothing of a plan that is not read yet", () => {
        expect(mergeProblem([], undefined, false, false)).toBe("none");
    });

    it("shows a merge that waits for CI as running, not as a problem", () => {
        const waiting = plan({
            canmerge: false,
            checks: [...okChecks.slice(0, 1), { id: "ci", state: "pending", code: "running", count: 1, names: ["build"] }],
        });
        expect(mergeProblem(steps(waiting), waiting, false, false)).toBe("none");
    });

    it("follows the merge: running, then done, and bad when it ended without merging", () => {
        expect(nodeViews(en, flow({ record: record("merging") }), "none", null)[1].tone).toBe("running");
        expect(nodeViews(en, flow({ queued: true }), "none", null)[1].tone).toBe("running");
        expect(nodeViews(en, flow({ record: merged }), "none", null)[1].tone).toBe("done");
        expect(nodeViews(en, flow({ record: record("refused", { refused: "check" }) }), "none", null)[1].tone).toBe("bad");
        expect(nodeViews(en, flow({ record: record("failed") }), "none", null)[1].tone).toBe("bad");
        expect(nodeViews(en, flow({ record: record("cancelled") }), "none", null)[1].tone).toBe("todo");
    });

    it("marks the Cleanup node by what its rows say", () => {
        const tone = (rows: ReturnType<typeof rowsOf>) => nodeViews(en, flow({ record: merged }), "none", rows)[2].tone;
        expect(tone(rowsOf(en))).toBe("done");
        expect(tone(rowsOf(en, { cleanup: null }))).toBe("running");
        expect(
            tone(rowsOf(en, { cleanup: cleanup({ "agent-worktree": { id: "agent-worktree", state: "skipped", code: "kept", path: "/w/414" } }) }))
        ).toBe("warn");
        expect(
            tone(rowsOf(en, { cleanup: cleanup({ "ticket-close": { id: "ticket-close", state: "failed", ticket: 414, error: "boom" } }) }))
        ).toBe("bad");
    });

    it("tells the step to assistive technology in the language of the interface", () => {
        const nodes = nodeViews(fr, flow(), "none", null);
        expect(nodes.map((n) => n.label)).toEqual(["1. Explication", "2. Fusion", "3. Nettoyage"]);
        expect(nodes[0].stateText).toBe("Étape en cours");
        expect(nodeViews(fr, flow({ record: { planid: "p1", method: "rebase", planhead: "a", state: "waitingci", startedat: 1 } }), "none", null)[1].stateText).toBe(
            "Étape en cours, en cours"
        );
    });
});

describe("the footer (AC5, AC6)", () => {
    it("holds Continue on Explanation, whatever the merge", () => {
        expect(footerKind("explain", flow(), null)).toBe("explain");
        expect(footerKind("explain", flow({ record: record("refused", { refused: "check" }) }), null)).toBe("explain");
    });

    it("keeps today's footers on Merge", () => {
        expect(footerKind("merge", flow(), null)).toBe("plan");
        expect(footerKind("merge", flow({ queued: true }), null)).toBe("queued");
        expect(footerKind("merge", flow({ record: record("refused", { refused: "headmoved" }) }), null)).toBe("headmoved");
        expect(footerKind("merge", flow({ record: record("refused", { refused: "check" }) }), null)).toBe("record");
        expect(footerKind("merge", flow({ record: record("waitingci") }), null)).toBe("record");
    });

    it("holds the merged footer on Cleanup, whatever the cleanup says", () => {
        expect(footerKind("cleanup", flow({ record: merged }), null)).toBe("merged");
        expect(footerKind("cleanup", flow({ record: merged }), cleanup())).toBe("merged");
    });
});

describe("what the Merge step keeps of today's plan (AC5)", () => {
    it("says how the merge is made and the head it is bound to, with the checks on demand", () => {
        const notes = planNotes(en, plan(), "develop", "rebase");
        expect(notes.details).toEqual([
            "feature/414-pdf-logo will be rebased and merged into develop, then deleted on GitHub.",
            `Bound to head ${"a".repeat(7)}: anything pushed after this plan makes the merge refuse.`,
        ]);
        expect(notes.inline).toEqual([]);
    });

    it("says what the plan did to the choice of method, and what the merge does first", () => {
        const notes = planNotes(en, plan({ methodrule: "linear", behind: true }), "develop", "rebase");
        expect(notes.inline).toEqual([
            "develop requires a linear history: no merge commit.",
            "GitHub will first rebase feature/414-pdf-logo on develop, then wait for CI to pass again on the new head.",
            "Bound to head aaaaaaa: anything pushed after this plan makes the merge refuse.",
        ]);
        expect(planNotes(en, plan({ behind: true }), "develop", "merge").inline).toEqual([
            "GitHub will first merge develop into feature/414-pdf-logo, then wait for CI to pass again on the new head.",
            "Bound to head aaaaaaa: anything pushed after this plan makes the merge refuse.",
        ]);
    });

    it("tells a merge queue, which sets the method itself and updates the branch", () => {
        const notes = planNotes(en, plan({ queue: true, behind: true, method: "squash" }), "develop", "squash");
        expect(notes.details[0]).toMatch(/joins the merge queue/);
        expect(notes.inline.join(" ")).not.toMatch(/GitHub will first/);
    });

    it("says nothing before the plan is read", () => {
        expect(planNotes(en, undefined, "develop", "rebase")).toEqual({ inline: [], details: [] });
    });
});

describe("the ticket row of the Cleanup (AC7)", () => {
    it("says a ticket is closed and moved to Done", () => {
        const r = row(rowsOf(en), "ticket");
        expect(r.state).toBe("done");
        expect(r.title).toBe("Ticket #414 finished");
        expect(r.lines).toEqual(["Closed and moved to Done."]);
    });

    it("says a sub-ticket is closed while the parent stays open and what it misses", () => {
        const f = facts([ticket({ parent })]);
        const r = row(rowsOf(en, { facts: f }), "ticket");
        expect(r.title).toBe("Ticket #414 finished");
        expect(r.lines).toEqual(["Closed and moved to Done.", "Ticket #410 stays open: it misses a part, Ticket #416."]);
    });

    it("lists the parts a parent still misses", () => {
        const many: ExplainParent = {
            ...parent,
            parts: [...parent.parts, { number: 417, state: "open" }, { number: 418, state: "open" }],
        };
        expect(parentLine(en, [414], facts([ticket({ parent: many })]))).toBe(
            "Ticket #410 stays open: it misses 3 parts, Ticket #416, Ticket #417 and Ticket #418."
        );
    });

    it("says all the parts of a parent are done, and that it stays open", () => {
        const last: ExplainParent = { ...parent, parts: [{ number: 413, state: "closed" }, { number: 414, state: "open" }] };
        expect(parentLine(en, [414], facts([ticket({ parent: last })]))).toBe(
            "Ticket #410 stays open: all its parts are done."
        );
    });

    it("says nothing of a parent that is closed, an Epic, or listed in part", () => {
        expect(parentLine(en, [414], facts([ticket({ parent: { ...parent, state: "closed" } })]))).toBe("");
        expect(parentLine(en, [414], facts([ticket({ parent: { ...parent, type: "sf-epic" } })]))).toBe("");
        const partial: ExplainParent = { ...parent, parts: [{ number: 414, state: "open" }], total: 60 };
        expect(parentLine(en, [414], facts([ticket({ parent: partial })]))).toBe("");
        expect(parentLine(en, [414], null)).toBe("");
        expect(parentLine(en, [414, 415], facts([ticket({ parent })]))).toBe("");
    });

    it("tells in French what is true of the parent", () => {
        expect(parentLine(fr, [414], facts([ticket({ parent })]))).toBe(
            "Ticket #410 reste ouvert : il lui manque une partie, Ticket #416."
        );
    });

    it("says several tickets closed by one pull request", () => {
        const f = facts([ticket({ number: 419 }), ticket({ number: 420 })], [419, 420]);
        const r = row(
            rowsOf(en, {
                facts: f,
                cleanup: cleanup({ "ticket-close": { id: "ticket-close", state: "done", code: "closed", ticket: 419 } }),
            }),
            "ticket"
        );
        expect(r.title).toBe("Ticket #419 and Ticket #420 finished");
        expect(r.lines).toEqual(["Closed and moved to Done."]);
    });

    it("keeps open a ticket the pull request only takes part in", () => {
        const r = row(
            rowsOf(en, {
                cleanup: cleanup({
                    "ticket-close": { id: "ticket-close", state: "skipped", code: "notclosing", ticket: 410 },
                    "ticket-done": { id: "ticket-done", state: "skipped", code: "notclosing", ticket: 410 },
                }),
            }),
            "ticket"
        );
        expect(r.title).toBe("Ticket #410 stays open");
        expect(r.lines).toEqual(["This PR delivers only a part of it. It keeps its column."]);
    });

    it("says there is no ticket to close", () => {
        const r = row(
            rowsOf(en, {
                cleanup: cleanup({
                    "ticket-close": { id: "ticket-close", state: "skipped", code: "noticket" },
                    "ticket-done": { id: "ticket-done", state: "skipped", code: "noticket" },
                }),
            }),
            "ticket"
        );
        expect(r.title).toBe("No ticket to close");
        expect(r.lines).toEqual(["This PR is not linked to any ticket."]);
    });

    it("tells a ticket that was closed already, and a project with no board", () => {
        const r = row(
            rowsOf(en, {
                cleanup: cleanup({
                    "ticket-close": { id: "ticket-close", state: "skipped", code: "alreadyclosed", ticket: 414 },
                    "ticket-done": { id: "ticket-done", state: "skipped", code: "alreadydone", ticket: 414 },
                }),
            }),
            "ticket"
        );
        expect(r.lines).toEqual(["Already closed. Already in Done."]);
        const noBoard = row(
            rowsOf(en, {
                cleanup: cleanup({ "ticket-done": { id: "ticket-done", state: "skipped", code: "nosfworkflow", ticket: 414 } }),
            }),
            "ticket"
        );
        expect(noBoard.lines).toEqual(["Closed."]);
    });

    it("says it failed, with the step's own words", () => {
        const r = row(
            rowsOf(en, { cleanup: cleanup({ "ticket-close": { id: "ticket-close", state: "failed", ticket: 414, error: "boom" } }) }),
            "ticket"
        );
        expect(r.state).toBe("failed");
        expect(r.title).toBe("Ticket #414 could not be closed");
        expect(r.error).toBe("boom");
    });

    it("waits while the cleanup runs, and names the ticket when it knows it", () => {
        const r = row(rowsOf(en, { cleanup: null, record: record("merged", { cleanuprunning: true }) }), "ticket");
        expect(r.state).toBe("running");
        expect(r.title).toBe("Closing Ticket #414");
        expect(r.lines).toEqual(["It is closed, then moved to Done."]);
    });

    it("tells what the plan already knows: no ticket to close while the cleanup runs", () => {
        const p = plan({
            cleanup: [
                { id: "ticket-close", state: "planned", code: "noticket" },
                { id: "ticket-done", state: "planned", code: "noticket" },
            ],
        });
        const r = row(rowsOf(en, { plan: p, cleanup: null, record: record("merged", { cleanuprunning: true }) }), "ticket");
        expect(r.title).toBe("No ticket to close");
    });
});

describe("the other rows of the Cleanup (AC7, AC8)", () => {
    it("says the folder and branches are removed", () => {
        const r = row(rowsOf(en), "folders");
        expect(r.state).toBe("done");
        expect(r.title).toBe("Folder and branches removed");
        expect(r.lines).toEqual(["The working folder and its branch, here and on GitHub."]);
    });

    it("keeps today's actions' data for a folder kept: its lines and its step", () => {
        const kept: ReviewCleanupStepResult = {
            id: "agent-worktree",
            state: "skipped",
            code: "kept",
            path: "/w/414",
            branch: "feature/414-pdf-logo",
            loss: { changes: ["notes.md", "try.ts"], changecount: 2, commits: [], commitcount: 0, ignored: [], ignoredcount: 0 },
            confirm: { sha: "b".repeat(40), changecount: 2, unpushed: 0, ignoredfilecount: 0 },
        };
        const r = row(rowsOf(en, { cleanup: cleanup({ "agent-worktree": kept }) }), "folders");
        expect(r.state).toBe("needs");
        expect(r.title).toBe("The working folder is kept");
        expect(r.lines.join(" ")).toMatch(/2 uncommitted files would be lost: notes\.md, try\.ts/);
        expect(r.details.map((d) => d.id)).toContain("agent-worktree");
    });

    it("says a folder failed", () => {
        const failed: ReviewCleanupStepResult = { id: "agent-worktree", state: "failed", error: "busy" };
        const r = row(rowsOf(en, { cleanup: cleanup({ "agent-worktree": failed }) }), "folders");
        expect(r.state).toBe("failed");
        expect(r.title).toBe("The folder or a branch could not be removed");
        expect(r.error).toBe("busy");
    });

    it("says a branch kept for later pushes is kept, never that there was nothing to remove (review of 2b0b7127b)", () => {
        const kept = cleanup({
            "agent-worktree": { id: "agent-worktree", state: "skipped", code: "noagenttree" },
            "local-branch": { id: "local-branch", state: "skipped", code: "nolocalbranch" },
            "remote-branch": { id: "remote-branch", state: "skipped", code: "pushedafter" },
        });
        const folders = row(rowsOf(en, { cleanup: kept }), "folders");
        expect(folders.title).toBe("Nothing was removed");
        expect(folders.state).toBe("needs");
        expect(folders.lines.join(" ")).toContain("Kept: origin/");
    });

    it("says there was nothing to remove only when no folder or branch was left", () => {
        const none = cleanup({
            "agent-worktree": { id: "agent-worktree", state: "skipped", code: "noagenttree" },
            "local-branch": { id: "local-branch", state: "skipped", code: "nolocalbranch" },
            "remote-branch": { id: "remote-branch", state: "skipped", code: "alreadygone" },
        });
        expect(row(rowsOf(en, { cleanup: none }), "folders").title).toBe("Nothing to remove");
    });

    it("waits while the cleanup runs", () => {
        const rows = rowsOf(en, { cleanup: null, record: record("merged", { cleanuprunning: true }) });
        expect(rows.map((r) => [r.id, r.state])).toEqual([
            ["ticket", "running"],
            ["folders", "running"],
            ["trunk", "running"],
            ["others", "running"],
        ]);
        expect(row(rows, "folders").title).toBe("Removing the folder and branches");
        expect(cleanupHeading(rows)).toBe("running");
    });

    it("says the base branch is up to date here, or left as it was", () => {
        const done = row(rowsOf(en), "trunk");
        expect(done.state).toBe("done");
        expect(done.title).toBe("develop is up to date here");
        const kept = row(
            rowsOf(en, {
                cleanup: cleanup({ "local-trunk": { id: "local-trunk", state: "skipped", code: "localcommits", base: "develop", ahead: 2 } }),
            }),
            "trunk"
        );
        expect(kept.state).toBe("needs");
        expect(kept.title).toBe("develop was left as it was here");
        expect(kept.lines[0]).toMatch(/has 2 commits origin does not have/);
        const nothing = row(
            rowsOf(en, { cleanup: cleanup({ "local-trunk": { id: "local-trunk", state: "skipped", code: "nolocaltrunk", base: "develop" } }) }),
            "trunk"
        );
        expect(nothing.title).toBe("Nothing to update here");
        const upToDate = row(
            rowsOf(en, { cleanup: cleanup({ "local-trunk": { id: "local-trunk", state: "skipped", code: "uptodate", base: "develop" } }) }),
            "trunk"
        );
        expect(upToDate.title).toBe("develop is up to date here");
    });

    it("says no other PR is troubled", () => {
        const r = row(rowsOf(en), "others");
        expect(r.state).toBe("done");
        expect(r.title).toBe("Other open PRs");
        expect(r.lines).toEqual(["9 PRs checked, none is troubled by this merge."]);
        expect(r.prs).toEqual([]);
    });

    it("names each PR to rebase: the agent asked, or Start an agent when none works on it, and Open", () => {
        const others: ReviewCleanupStepResult = {
            id: "other-prs",
            state: "done",
            code: "otherprs",
            base: "develop",
            unaffected: 7,
            conflicting: 2,
            prs: [
                { number: 3105, branch: "feature/3105-x", state: "done", flag: "rebase-asked", agent: "Augustin", url: "https://x/3105" },
                { number: 3102, branch: "fix/3102-y", state: "skipped", flag: "needs-agent", url: "https://x/3102" },
            ],
        };
        const r = row(rowsOf(en, { cleanup: cleanup({ "other-prs": others }) }), "others");
        expect(r.state).toBe("needs");
        expect(r.title).toBe("2 other PRs must be rebased");
        expect(r.prs.map((p) => [p.id, p.state, p.url, p.startAgent?.number])).toEqual([
            ["pr-3105", "done", "https://x/3105", undefined],
            ["pr-3102", "needs", "https://x/3102", 3102],
        ]);
        expect(r.prs[0].lines[0]).toBe("Conflicts with develop → rebase asked to Augustin.");
        expect(r.lines[0]).toMatch(/7 unaffected/);
    });

    it("counts a PR GitHub has not finished checking as listed, not as one to rebase", () => {
        const others: ReviewCleanupStepResult = {
            id: "other-prs",
            state: "done",
            code: "otherprs",
            base: "develop",
            unaffected: 3,
            checking: 1,
            prs: [{ number: 3101, branch: "feature/3101", state: "skipped", flag: "checking" }],
        };
        const r = row(rowsOf(en, { cleanup: cleanup({ "other-prs": others }) }), "others");
        expect(r.title).toBe("Other open PRs");
        expect(r.prs).toHaveLength(1);
    });

    it("says the list of the other PRs failed", () => {
        const others: ReviewCleanupStepResult = { id: "other-prs", state: "failed", error: "nope", prs: [] };
        const r = row(rowsOf(en, { cleanup: cleanup({ "other-prs": others }) }), "others");
        expect(r.state).toBe("failed");
        expect(r.title).toBe("The other open PRs could not be checked");
    });

    it("has no rows before the PR is merged", () => {
        expect(rowsOf(en, { record: record("merging"), cleanup: null })).toBeNull();
        expect(rowsOf(en, { record: null, cleanup: null })).toBeNull();
    });

    it("titles the step: it says when a row needs the developer, or failed", () => {
        expect(cleanupHeading(rowsOf(en))).toBe("done");
        const kept = cleanup({ "agent-worktree": { id: "agent-worktree", state: "skipped", code: "inuse", path: "/w/414" } });
        expect(cleanupHeading(rowsOf(en, { cleanup: kept }))).toBe("needs");
        const failed = cleanup({ "ticket-close": { id: "ticket-close", state: "failed", ticket: 414, error: "x" } });
        expect(cleanupHeading(rowsOf(en, { cleanup: failed }))).toBe("failed");
    });

    it("words the rows in French through the same keys", () => {
        const rows = rowsOf(fr);
        expect(row(rows, "ticket").title).toBe("Ticket #414 terminé");
        expect(row(rows, "ticket").lines).toEqual(["Fermé et passé en Done."]);
        expect(row(rows, "folders").title).toBe("Dossier et branches supprimés");
        expect(row(rows, "trunk").title).toBe("develop est à jour ici");
        expect(row(rows, "others").lines).toEqual(["9 PR vérifiées, aucune n'est gênée par cette fusion."]);
    });
});
