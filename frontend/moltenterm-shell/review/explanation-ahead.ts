// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The explanations written before any window opens (FR-REV-039, #3140). MoltenTerm tells wavesrv which pull requests of
// the followed projects are ready to merge, and in which language the interface shows, and wavesrv writes their
// explanations in the background. It lives here because the two facts it needs are known to the window alone: the panel's
// own rule for "ready to merge" (its cards are judged against the agents, the batch runs and the security blocks the
// window reads) and the language the interface really shows, "follow the system" included.
//
// It reads nothing of GitHub and adds no poller or timer: it hangs on the answers MoltenTerm already holds (the rail asks
// every project passively while the window shows, reviews-followed.ts) and speaks when what they say changed. A pull
// request is ready only once its review threads were read at its head, and the rail's own ask has wavesrv read them once
// per pull request and head (pkg/molten/mission/reviews_passive.go), the panel open or not; what becomes ready while the
// window is hidden is told when it shows again. wavesrv owns what it will write: the setting, the one text per pull
// request, head and language, the caps, the order, the forks. This side only tells, and tells again when a pull request
// was left waiting, on the next answer of the rail.
// The module loads after the window is up (explanation-ahead-boot.ts), never with the startup.

import { globalStore } from "@/app/store/jotaiStore";
import { fireAndForget } from "@/util/util";
import type { Atom } from "jotai";
import { AgentStates } from "../agent-state-store";
import { getLocale, I18nModel, t } from "../i18n/i18n";
import { makeCardContext } from "../reviews/reviews-agent-bar";
import { BatchRuns } from "../reviews/reviews-batch-client";
import { ReviewsAnswers } from "../reviews/reviews-client";
import { followedDirsOf } from "../reviews/reviews-followed";
import { ReviewsMerges, withLocalMerges } from "../reviews/reviews-merges";
import { ReviewsModel } from "../reviews/reviews-store";
import { UpcomingAnswers } from "../reviews/reviews-upcoming-client";
import { subscribeWorkspaceSources } from "../workspace-sources";
import { AheadInput, makeExplanationAhead } from "./explanation-ahead-model";
import { askExplanationAhead } from "./explanation-client";

// What the panel reads, from the stores it reads, for the projects followed.
export function readAheadInput(dirs: readonly string[]): AheadInput {
    const answers = globalStore.get(ReviewsAnswers.getInstance().answersAtom);
    const merges = globalStore.get(ReviewsMerges.getInstance().mergesAtom);
    const upcomings = globalStore.get(UpcomingAnswers.getInstance().answersAtom);
    const states = globalStore.get(AgentStates.getInstance().dataAtom);
    const runs = globalStore.get(BatchRuns.getInstance().runsAtom);
    const model = ReviewsModel.getInstance();
    const now = Date.now();
    return {
        lang: getLocale(),
        projects: dirs.map((dir) => {
            const answer = withLocalMerges(answers[dir] ?? null, merges, now);
            return { dir, answer, ctx: makeCardContext(dir, t, upcomings[dir] ?? null, states, now, runs, answer) };
        }),
        readied: globalStore.get(model.readiedAtom),
        asks: globalStore.get(model.rebaseAsksAtom),
    };
}

// startExplanationAhead: follows the projects the rail follows, what the panel reads of them and the language of the
// interface; returns how it stops. Several changes in one turn make one check.
export function startExplanationAhead(): () => void {
    let dirs: string[] = [];
    let stopped = false;
    let scheduled = false;
    let retry = false;
    const writer = makeExplanationAhead({ read: () => readAheadInput(dirs), send: askExplanationAhead });
    const schedule = (isAnswer: boolean) => {
        retry ||= isAnswer;
        if (scheduled || stopped) {
            return;
        }
        scheduled = true;
        queueMicrotask(() => {
            scheduled = false;
            const wanted = retry;
            retry = false;
            if (!stopped) {
                fireAndForget(() => writer.check(wanted));
            }
        });
    };
    const stops: (() => void)[] = [];
    const watch = (source: Atom<unknown>, isAnswer = false) => {
        stops.push(globalStore.sub(source, () => schedule(isAnswer)));
    };
    // Only a new answer of the rail repeats an ask that left pull requests waiting: the others (an agent's state, a clock)
    // change too often to be a reason to ask again.
    watch(ReviewsAnswers.getInstance().answersAtom, true);
    watch(ReviewsMerges.getInstance().mergesAtom);
    watch(UpcomingAnswers.getInstance().answersAtom);
    watch(AgentStates.getInstance().dataAtom);
    watch(BatchRuns.getInstance().runsAtom);
    watch(ReviewsModel.getInstance().readiedAtom);
    watch(ReviewsModel.getInstance().rebaseAsksAtom);
    watch(I18nModel.getInstance().localeAtom);
    stops.push(
        subscribeWorkspaceSources((sources) => {
            dirs = followedDirsOf(sources);
            schedule(false);
        })
    );
    return () => {
        stopped = true;
        stops.forEach((stop) => stop());
        stops.length = 0;
    };
}
