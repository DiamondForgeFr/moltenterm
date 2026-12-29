// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The Reviews view's side of wavesrv (FR-REV-001, NFR-REV-002): it asks while it is shown and adds no poller. Mission
// Control's frame already asks the collector every 15 s while the view shows (whileShown); the review list is asked
// again when that snapshot changes, when the window gets the focus, on the reports event, and after a review action.
// Every answer lands in one store per project (#688), which the rail's Reviews counts read too: the rail asks
// passively (wavesrv reads GitHub every 2 min, only for a GitHub project whose gh works), the view keeps it fresher.

import { globalStore } from "@/app/store/jotaiStore";
import { waveEventSubscribeSingle } from "@/app/store/wps";
import { TabRpcClient } from "@/app/store/wshrpcutil";
import { fireAndForget } from "@/util/util";
import { useAtomValue } from "jotai";
import { useCallback, useEffect, useMemo, useState } from "react";
import { errorPhrase, Phrase, useWordPhrase } from "../i18n/phrase";
import { MissionRouteId, MissionUpdateEvent } from "../mission/mission-client";
import { MissionSnapshot } from "../mission/mission-model";
import { makeShownAsk, useAskWhenShown } from "../shown-ask";
import { TabActivity, whileShown } from "../tab-activity";
import { ReviewsMerges, withLocalMerges } from "./reviews-merges";
import { ReviewsAnswer } from "./reviews-model";
import type { SecurityScanAnswer } from "./reviews-security-model";
import { SharedReviewsAnswersAtom } from "./reviews-state-atoms";

// must match the names in pkg/molten/mission/reviews.go and reviews_rerun.go
export const ReviewsCommand = "moltenmissionreviews";
export const ReviewsEvent = "molten:mission:reviews";
export const ReviewsRerunCommand = "moltenmissionreviewsrerun";
export const ReviewsSecurityCommand = "moltenmissionsecurityscan";

const ReviewsRpcTimeoutMs = 15000;
// reviews_rerun.go's rerunTimeout, plus a margin.
const ReviewsRerunTimeoutMs = 50000;

// must match ReviewsRerunResult in pkg/molten/mission/reviews_rerun.go
export type ReviewsRerunResult = { runs: number[]; checks: string[] };

// Reruns the failed jobs of a PR's failed checks (#797), once the developer confirmed in its row; wavesrv names the runs.
export function reviewsRerunFailed(dir: string, number: number): Promise<ReviewsRerunResult> {
    return TabRpcClient.wshRpcCall(
        ReviewsRerunCommand,
        { dir, number },
        { route: MissionRouteId, timeout: ReviewsRerunTimeoutMs }
    );
}
// The developer's answer about a check that looks like the project's security scan (FR-REV-036 AC2): confirm it is the
// scan, say it is not, or take the answer back. wavesrv keeps it in its own data, never in the repository, and answers
// with the list as it reads then.
export async function reviewsAnswerSecurityScan(
    dir: string,
    check: string,
    answer: SecurityScanAnswer
): Promise<ReviewsAnswer> {
    const next: ReviewsAnswer = await TabRpcClient.wshRpcCall(
        ReviewsSecurityCommand,
        { dir, check, answer },
        { route: MissionRouteId, timeout: ReviewsRpcTimeoutMs }
    );
    if (next?.dir === dir) {
        ReviewsAnswers.getInstance().store(next);
    }
    return next;
}

// The rail's ask while the window shows; wavesrv decides whether GitHub is due (railGithubInterval).
const RailPollMs = 60000;

// The latest review answer of each project, whoever asked.
export class ReviewsAnswers {
    private static instance: ReviewsAnswers = null;

    answersAtom = SharedReviewsAnswersAtom;

    private constructor() {}

    static getInstance(): ReviewsAnswers {
        if (ReviewsAnswers.instance == null) {
            ReviewsAnswers.instance = new ReviewsAnswers();
        }
        return ReviewsAnswers.instance;
    }

    static resetInstance(): void {
        ReviewsAnswers.instance = null;
    }

    store(answer: ReviewsAnswer) {
        if (!answer?.dir) {
            return;
        }
        const answers = globalStore.get(this.answersAtom);
        if (answers[answer.dir] === answer) {
            return;
        }
        globalStore.set(this.answersAtom, { ...answers, [answer.dir]: answer });
    }
}

// passive: the rail's counts (#688). From a window, wavesrv also starts the reports query once per pull request and head
// for a pull request that waits on the read of its threads alone, so it is ready to merge with the panel closed
// (FR-REV-039); the ships and the security scans are the panel's, never the rail's.
export async function reviewsGet(dir: string, force?: boolean, passive?: boolean): Promise<ReviewsAnswer> {
    const answer: ReviewsAnswer = await TabRpcClient.wshRpcCall(
        ReviewsCommand,
        { dir, force: force || undefined, passive: passive || undefined },
        { route: MissionRouteId, timeout: ReviewsRpcTimeoutMs }
    );
    if (answer?.dir === dir) {
        ReviewsAnswers.getInstance().store(answer);
    }
    return answer;
}

function subscribeReviewsEvent(dir: string): () => void {
    return waveEventSubscribeSingle({
        eventType: ReviewsEvent as WaveEventName,
        scope: dir,
        handler: (event) => {
            const next = event.data as ReviewsAnswer;
            if (next?.dir === dir) {
                ReviewsAnswers.getInstance().store(next);
            }
        },
    });
}

export function useReviewsAnswer(dir: string): ReviewsAnswer {
    const answers = useAtomValue(ReviewsAnswers.getInstance().answersAtom);
    return dir ? answers[dir] : null;
}

// The answer as the list shows it (#898): without the PRs known merged, MoltenTerm's merges in Recently merged.
export function useListedReviewsAnswer(dir: string): ReviewsAnswer {
    const answer = useReviewsAnswer(dir);
    const merges = useAtomValue(ReviewsMerges.getInstance().mergesAtom);
    return useMemo(() => withLocalMerges(answer, merges), [answer, merges]);
}

export type ReviewsState = {
    answer: ReviewsAnswer;
    error: string;
    // Forced: the collector reads GitHub again (at most every 10 s) and the reports with it; what a review action
    // (publish, merge, restart work) calls once it is done.
    refresh: () => void;
};

export function useReviews(dir: string, snapshot: MissionSnapshot): ReviewsState {
    const stored = useListedReviewsAnswer(dir);
    // The view shows only what it asked since it opened on this project: the rail's earlier answer may lack the
    // reports a view's ask brings.
    const [asked, setAsked] = useState<string>(null);
    const word = useWordPhrase();
    const [error, setError] = useState<Phrase>(null);
    const ask = useCallback(
        (force: boolean) => {
            if (!dir) {
                return;
            }
            fireAndForget(async () => {
                try {
                    const next = await reviewsGet(dir, force);
                    if (next?.dir === dir) {
                        setAsked(dir);
                        setError(null);
                    }
                } catch (e) {
                    setError(errorPhrase(e));
                }
            });
        },
        [dir]
    );
    useEffect(() => {
        setAsked(null);
        setError(null);
        if (!dir) {
            return;
        }
        const unsubscribe = subscribeReviewsEvent(dir);
        const onFocus = () => ask(false);
        window.addEventListener("focus", onFocus);
        return () => {
            unsubscribe();
            window.removeEventListener("focus", onFocus);
        };
    }, [dir, ask]);
    // The frame's snapshot changed (a collector refresh, or its 15 s ask while shown): the list follows it. A view that
    // is not on screen asks once when it shows again (#2154).
    const githubAt = snapshot?.githubat ?? 0;
    const refreshing = snapshot?.refreshing ?? false;
    useAskWhenShown(() => ask(false), [ask, githubAt, refreshing]);
    const refresh = useCallback(() => ask(true), [ask]);
    const answer = useMemo(() => (asked === dir ? stored : null), [asked, dir, stored]);
    return { answer, error: error == null ? null : word(error), refresh };
}

type RailActivity = Pick<TabActivity, "stateAtom" | "every">;

type SharedRailWatch = { users: number; stop: () => void };

// The watches of a page, by project: the sidebar watches the projects of its workspace and Brokk watches those of every
// workspace (reviews-followed.ts), so a project both want is watched once.
const SharedRailWatches = new WeakMap<RailActivity, Map<string, SharedRailWatch>>();

// The rail's Reviews counts (#688) of a project: a passive ask now, every RailPollMs while the window shows, on the
// window's focus, and when the collector or the reports move. A view that is not on screen makes none of these asks: it
// makes one when it shows again (#2154). A project several readers watch is asked once for all of them.
export function watchReviewsRail(dir: string, activity: RailActivity = TabActivity.getInstance()): () => void {
    let watches = SharedRailWatches.get(activity);
    if (watches == null) {
        watches = new Map();
        SharedRailWatches.set(activity, watches);
    }
    let shared = watches.get(dir);
    if (shared == null) {
        shared = { users: 0, stop: startReviewsRailWatch(dir, activity) };
        watches.set(dir, shared);
    }
    shared.users++;
    const held = shared;
    const kept = watches;
    let released = false;
    return () => {
        if (released) {
            return;
        }
        released = true;
        held.users--;
        if (held.users > 0) {
            return;
        }
        held.stop();
        kept.delete(dir);
    };
}

function startReviewsRailWatch(dir: string, activity: RailActivity): () => void {
    const ask = () => {
        reviewsGet(dir, false, true).catch(() => {});
    };
    const shown = makeShownAsk(ask, activity);
    const unsubscribeReviews = subscribeReviewsEvent(dir);
    // A git read that just named a GitHub origin makes GitHub due: ask again at once.
    const unsubscribeMission = waveEventSubscribeSingle({
        eventType: MissionUpdateEvent as WaveEventName,
        scope: dir,
        handler: shown.event,
    });
    window.addEventListener("focus", shown.event);
    shown.event();
    const stop = activity.every(whileShown(RailPollMs), ask, "reviews-rail");
    return () => {
        unsubscribeReviews();
        unsubscribeMission();
        window.removeEventListener("focus", shown.event);
        shown.stop();
        stop();
    };
}

export function useReviewsRailWatch(dir: string) {
    useEffect(() => (dir ? watchReviewsRail(dir) : undefined), [dir]);
}
