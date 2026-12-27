// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What each code of the cleanup (pkg/molten/review/cleanup.go, trunksync.go) means for the window: whether the step did
// what it was meant to (done), had nothing to do (nothing), left something as it was and says why (kept), or did not run
// (notrun). The Cleanup step tells "removed" only for done, "nothing to remove" only for nothing, and never "everything is
// put away" while a step is kept or did not run. A code this table does not know is told as not done: a new code of
// wavesrv shows as kept until it is classified here (review-validate-cleanup-flow.test.ts reads cleanup.go and trunksync.go and fails on it).

import type { ReviewCleanupStepResult } from "./review-cleanup";

export type CleanupFate = "done" | "nothing" | "kept" | "notrun";

export const CleanupFates: Record<string, CleanupFate> = {
    // The merged pull request itself, and what is read of it.
    merged: "done",
    notmerged: "notrun",
    prunconfirmed: "notrun",
    // The ticket.
    noticket: "nothing",
    notclosing: "nothing",
    closed: "done",
    alreadyclosed: "nothing",
    nosfworkflow: "nothing",
    moveddone: "done",
    alreadydone: "nothing",
    // The working folders.
    noreviewtree: "nothing",
    notaworktree: "kept",
    noagenttree: "nothing",
    refusedhome: "kept",
    refusedrepo: "kept",
    locked: "kept",
    kept: "kept",
    inuse: "kept",
    alreadygone: "nothing",
    removed: "done",
    leftoversremoved: "done",
    leftover: "kept",
    willremove: "done",
    // The branches.
    nolocalbranch: "nothing",
    treefailed: "kept",
    inkepttree: "kept",
    inmaincheckout: "kept",
    moved: "kept",
    deleted: "done",
    deletedbymerge: "done",
    pushedafter: "kept",
    localfirst: "kept",
    // The other open pull requests, a security fix's unblocked ones, and the Leftovers' own.
    noother: "nothing",
    otherprs: "done",
    unblocked: "done",
    closedpr: "nothing",
    lockheld: "kept",
    copieskept: "kept",
    // The local working branch (trunksync.go).
    updated: "done",
    uptodate: "nothing",
    nolocaltrunk: "nothing",
    noremotetrunk: "nothing",
    localcommits: "kept",
    changes: "kept",
    inprogress: "kept",
};

// fateOf: a step that failed is neither; a planned step is not told (it has not run); a skipped or done step has its
// code's fate, and a code the table does not know, or none, is kept (not done) when the step was skipped.
export function fateOf(step: ReviewCleanupStepResult): CleanupFate | "failed" | "planned" {
    if (step == null || step.state === "planned") {
        return "planned";
    }
    if (step.state === "failed") {
        return "failed";
    }
    const fate = CleanupFates[step.code ?? ""];
    if (fate != null) {
        return fate;
    }
    return step.state === "done" ? "done" : "kept";
}

export function knownCleanupCode(code: string): boolean {
    return CleanupFates[code] != null;
}
