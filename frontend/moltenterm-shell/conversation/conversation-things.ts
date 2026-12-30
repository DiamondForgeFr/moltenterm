// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The pull requests and tickets of the project a conversation can name (FR-CONV-009, #3172), gathered from what the
// Integration panel already read. Nothing is asked of GitHub here: what no list holds is not known, and a state nobody read is
// not said. Pure.

import type { MergedHistoryAnswer } from "../reviews/merged-history-model";
import type { ReviewMergedPr } from "../reviews/reviews-merged-model";
import { type LocalMerges, withLocalMerges } from "../reviews/reviews-merges";
import {
    mergeableNow,
    type ReadiedPrs,
    type ReviewPr,
    type ReviewsAnswer,
    splitReviews,
} from "../reviews/reviews-model";
import type { UpcomingAnswer } from "../reviews/reviews-upcoming-model";
import { checkAbsolutePath, checkPathInside } from "../workspace-project";
import type { LinkProject, ProjectThing, ThingKind, ThingState } from "./conversation-links";

export type ProjectReads = {
    reviews: ReviewsAnswer;
    readied?: ReadiedPrs;
    merges?: LocalMerges;
    upcoming?: UpcomingAnswer;
    history?: MergedHistoryAnswer;
};

// Whether a terminal's numbers are the project's: an agent that works in another folder, or on another computer, speaks of
// other pull requests. dir is the project's folder, repo its repository.
export function speaksOfProject(
    place: { cwd: string; connection: string },
    project: { dir: string; repo: string },
    worktrees: string[]
): boolean {
    if (!project.repo || (place.connection !== "" && place.connection !== "local")) {
        return false;
    }
    if (!checkAbsolutePath(place.cwd)) {
        return true;
    }
    return (
        place.cwd === project.dir || [project.repo, ...worktrees].some((folder) => checkPathInside(place.cwd, folder))
    );
}

export function worktreesOf(upcoming: UpcomingAnswer): string[] {
    const places = [...(upcoming?.branches ?? []), ...(upcoming?.agents ?? []), ...(upcoming?.prbranches ?? [])];
    return [...new Set(places.map((place) => place.worktree).filter((worktree) => worktree))];
}

const States: Record<string, ThingState> = { open: "open", closed: "closed", merged: "merged" };

function stateOf(state: string): ThingState {
    return States[(state ?? "").toLowerCase()];
}

export function projectThings(reads: ProjectReads): LinkProject {
    const answer = withLocalMerges(reads.reviews, reads.merges);
    const home = (answer?.url ?? "").replace(/\/+$/, "");
    if (!/^https:\/\/[^/]+\/[^/]+\/[^/]+/.test(home)) {
        return null;
    }
    const things = new Map<number, ProjectThing>();
    // What is read later completes what was read before, and never blanks it.
    const put = (kind: ThingKind, number: number, facts: Partial<ProjectThing>) => {
        const url = `${home}/${kind === "pr" ? "pull" : "issues"}/${number}`;
        // A pull request can close a ticket of another repository, whose number is not the project's.
        if (!(number > 0) || (facts.url && facts.url.toLowerCase() !== url.toLowerCase())) {
            return;
        }
        const known = things.get(number);
        const thing: ProjectThing = { ...(known?.kind === kind ? known : null), kind, number, url };
        for (const [key, value] of Object.entries(facts)) {
            if (key !== "url" && value != null && value !== "") {
                Object.assign(thing, { [key]: value });
            }
        }
        things.set(number, thing);
    };
    const putMerged = (pr: ReviewMergedPr) =>
        put("pr", pr.number, { url: pr.url, title: pr.title, state: "merged", mergedat: pr.mergedat });

    for (const pr of reads.history?.prs ?? []) {
        putMerged(pr);
        if (pr.ticketurl) {
            put("ticket", pr.ticket, { url: pr.ticketurl, title: pr.tickettitle });
        }
    }
    for (const leftover of reads.upcoming?.leftovers ?? []) {
        put("pr", leftover.pr, {
            title: leftover.title,
            state: leftover.state ?? "merged",
            mergedat: leftover.mergedat,
        });
    }
    const statuses = new Map<number, string>();
    for (const branch of reads.upcoming?.branches ?? []) {
        if (branch.url) {
            put("ticket", branch.ticket, { url: branch.url, title: branch.title, status: branch.status });
        }
        put("pr", branch.afterpr, { state: branch.afterstate });
    }
    for (const draft of reads.upcoming?.drafts ?? []) {
        statuses.set(draft.ticket, draft.status);
    }
    (answer.merged ?? []).forEach(putMerged);

    const split = splitReviews(answer, reads.readied);
    const open: ReviewPr[] = [...split.drafts, ...split.ready];
    for (const pr of open) {
        if (pr.ticketurl) {
            put("ticket", pr.ticket, {
                url: pr.ticketurl,
                title: pr.tickettitle,
                status: statuses.get(pr.ticket),
            });
        }
        for (const wait of pr.waitson ?? []) {
            if (wait.kind != null && wait.url) {
                put(wait.kind === "pr" ? "pr" : "ticket", wait.number, {
                    url: wait.url,
                    title: wait.title,
                    state: stateOf(wait.state),
                });
            }
        }
    }
    for (const ticket of answer.ticketparts ?? []) {
        put("ticket", ticket.number, { url: ticket.url, title: ticket.title, state: stateOf(ticket.state) });
        for (const part of ticket.parts ?? []) {
            put("ticket", part.number, { url: part.url, title: part.title, state: stateOf(part.state) });
        }
    }
    // Last, since they are what GitHub says now.
    for (const pr of open) {
        put("pr", pr.number, {
            url: pr.url,
            title: pr.title,
            state: pr.draft ? "draft" : mergeableNow(pr) ? "ready" : "open",
            checks: pr.ci?.state === "success" ? pr.ci.success : undefined,
            listed: true,
        });
    }
    return { url: home, things };
}

export function sameProject(a: LinkProject, b: LinkProject): boolean {
    if (a == null || b == null) {
        return a == b;
    }
    return a.url === b.url && JSON.stringify([...a.things]) === JSON.stringify([...b.things]);
}
