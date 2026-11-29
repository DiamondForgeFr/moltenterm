// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The Reviews panel's sort (FR-REV-001 AC13, #1061) and each card's rank in the suggested merge order (FR-REV-024):
// the header's segmented control (by state, or by merge order). The merge queue itself, with its cost, is
// reviews-queue.tsx's (#1062); the order is reviews-order-model.ts's.

import { useAtomValue } from "jotai";
import { useT } from "../i18n/i18n";
import { SegmentedControl } from "../suite/controls";
import { ReviewsSortPref } from "./reviews-order-store";
import type { ReviewsSort } from "./reviews-sections-model";

// "To learn" joins with the learning grades (#788, #1064).
const Sorts: { sort: ReviewsSort; label: string; title: string }[] = [
    { sort: "state", label: "reviews.sort.state", title: "reviews.sort.stateTitle" },
    { sort: "merge", label: "reviews.sort.merge", title: "reviews.order.suggestedTitle" },
];

export function useReviewsSort(): ReviewsSort {
    return useAtomValue(ReviewsSortPref.getInstance().sortAtom);
}

// The header's segmented sort control; it replaces the order bar above the list.
export function SortControl({ sort }: { sort: ReviewsSort }) {
    const t = useT();
    return (
        <SegmentedControl<ReviewsSort>
            label={t("reviews.sort.aria")}
            size="sm"
            data-testid="reviews-sort"
            segments={Sorts.map((s) => ({
                value: s.sort,
                label: t(s.label),
                title: t(s.title),
                testId: `reviews-sort-${s.sort}`,
            }))}
            selected={sort}
            onSelect={(next) => ReviewsSortPref.getInstance().set(next)}
        />
    );
}

// A card's rank in the merge queue; none for a PR the queue does not hold.
export function MergeOrderRank({ rank }: { rank: number }) {
    const t = useT();
    if (rank == null) {
        return null;
    }
    return (
        <span
            className="mr-1.5 inline-flex h-4 min-w-4 items-center justify-center rounded-4 border border-accent/50 bg-accent/10 px-1 align-[1px] text-10 leading-none font-semibold text-accent tabular-nums"
            data-tip={t("reviews.order.rankTitle", { rank })}
            data-testid="reviews-order-rank"
        >
            {rank}
        </span>
    );
}
