// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Which pull requests have their explanation written before any window opens on them (FR-REV-039, #3140). "Ready to merge"
// is not a second rule: it is the card the Integration panel draws for the pull request, and the section it lists it in
// (the turn "ready", the same the sidebar's status dots count), computed from the answers MoltenTerm already holds. This
// module only reads them; it asks GitHub for nothing, and holds no timer.

import type { ReadiedPrs, RebaseAsk, ReviewPr, ReviewsAnswer } from "../reviews/reviews-model";
import { rebaseAskKey, splitReviews } from "../reviews/reviews-model";
import { CardContext, cardStates } from "../reviews/reviews-sections-model";
import type { AheadAnswer, AheadItem, AheadRequest } from "./explanation-client";
import { knownTickets } from "./review-explanation-source";

// One followed project as the panel reads it: the answer as it lists the pull requests (the ones known merged left out)
// and the context its cards are judged in.
export type AheadProject = { dir: string; answer: ReviewsAnswer; ctx: CardContext };

// The pull requests of a project that its panel lists as ready to merge. Nothing while GitHub could not be read, as for
// the dots: a pull request is never judged ready from an answer that says it could not be listed.
export function readyToMerge(project: AheadProject, readied: ReadiedPrs, asks: Record<string, RebaseAsk>): ReviewPr[] {
    const { dir, answer, ctx } = project;
    if (answer?.state !== "ok") {
        return [];
    }
    const split = splitReviews(answer, readied);
    const listed = [...split.ready, ...split.drafts];
    const cards = cardStates(listed, asks, (n) => rebaseAskKey(dir, n), ctx);
    return listed.filter((pr) => cards[pr.number]?.turn === "ready");
}

// What the route is told of a pull request: what Mission Control read, as it read it. A pull request with no repository,
// no head or no number is left out, as is a fork, which Mission Control does not list (reviews.go, BuildReviews) and
// wavesrv refuses again. The tickets are the panel's own, the pull request's.
export function aheadItems(
    projects: readonly AheadProject[],
    readied: ReadiedPrs,
    asks: Record<string, RebaseAsk>
): AheadItem[] {
    const items: AheadItem[] = [];
    for (const project of projects) {
        const repo = project.answer?.repo ?? "";
        for (const pr of readyToMerge(project, readied, asks)) {
            if (repo === "" || !(pr.number > 0) || !pr.headoid) {
                continue;
            }
            items.push({
                dir: project.dir,
                repo,
                number: pr.number,
                headoid: pr.headoid,
                updatedat: pr.updatedat ?? "",
                tickets: knownTickets(pr.ticket),
            });
        }
    }
    return items;
}

// What makes an ask worth sending again: the language, and which pull request is ready at which head. The time of the last
// update and the tickets are left out, so a comment on a pull request is no new ask; what an edit of the tickets changes is
// read by the window when it opens.
export function aheadKey(lang: string, items: readonly AheadItem[]): string {
    const heads = items.map((item) => `${item.dir}\u0000${item.repo}#${item.number}@${item.headoid}`).sort();
    return JSON.stringify([lang, heads]);
}

export type AheadInput = {
    lang: string;
    projects: AheadProject[];
    readied: ReadiedPrs;
    asks: Record<string, RebaseAsk>;
};

export type AheadDeps = {
    read: () => AheadInput;
    // A route that did not answer is null.
    send: (request: AheadRequest) => Promise<AheadAnswer>;
};

export type ExplanationAhead = {
    // retry: the trigger is a new answer of the rail, so a pull request left waiting is told again even when nothing else
    // changed. A call while another runs is folded into the one that follows it.
    check: (retry: boolean) => Promise<void>;
};

// makeExplanationAhead: tells wavesrv what is ready when it changed, and nothing else. What it sent last is kept: the same
// pull requests at the same heads in the same language are not sent again. An ask that left pull requests waiting (the
// cap, two runs going, the setting off, no agent, a failure whose wait is not over), that started runs (one may fail) or
// that wavesrv could not take is repeated on the next answer of the rail, never in a loop of its own: the rail's answers
// come once a minute at most, and only while the window shows. wavesrv holds the rest: it answers with nothing waiting when
// every pull request has its text or will not get one, and the repeating stops there.
export function makeExplanationAhead(deps: AheadDeps): ExplanationAhead {
    let sent = "";
    let waiting = false;
    let running: Promise<void> = null;
    let again: { retry: boolean } = null;

    const once = async (retry: boolean): Promise<void> => {
        const input = deps.read();
        const items = aheadItems(input.projects, input.readied, input.asks);
        if (items.length === 0) {
            // Whatever was ready is no more: when it is again, wavesrv is asked again, and it answers from what it holds.
            sent = "";
            waiting = false;
            return;
        }
        const key = aheadKey(input.lang, items);
        if (key === sent && !(waiting && retry)) {
            return;
        }
        let answer: AheadAnswer = null;
        try {
            answer = await deps.send({ lang: input.lang, items });
        } catch (e) {
            console.log("explanation: the pull requests ready to merge could not be told", e);
        }
        sent = key;
        waiting = answer == null || answer.waiting > 0 || answer.started > 0;
    };

    const check = (retry: boolean): Promise<void> => {
        if (running != null) {
            again = { retry: retry || again?.retry === true };
            return running;
        }
        running = (async () => {
            let next = { retry };
            while (next != null) {
                again = null;
                try {
                    await once(next.retry);
                } catch (e) {
                    console.log("explanation: what is ready to merge could not be read", e);
                }
                next = again;
            }
        })().finally(() => {
            running = null;
        });
        return running;
    };
    return { check };
}
