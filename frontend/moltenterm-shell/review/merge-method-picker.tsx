// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The merge method of every sheet that merges (FR-REV-012 AC2, FR-REV-025, #957): Validate and the batch modal show
// the same picker, preselected on the repository's remembered method, say the choice is the repository's default, and
// announce a remembered method GitHub no longer allows instead of replacing it silently. A release pull request's sheet
// says its method is the release's (#2562), and note carries what the sheet adds about release pull requests.

import { useT } from "../i18n/i18n";
import { SegmentedControl } from "../suite/controls";
import { Callout } from "../suite/labels";
import { ReviewMergeMethod } from "./review-client";
import { mergeMethodNotes } from "./review-merge";

export function MergeMethodPicker({
    methods,
    defaultMethod,
    method,
    refused,
    queue,
    release,
    note,
    says,
    onSelect,
    testId,
}: {
    methods: ReviewMergeMethod[];
    defaultMethod: ReviewMergeMethod;
    method: ReviewMergeMethod;
    refused?: ReviewMergeMethod;
    queue?: boolean;
    release?: boolean;
    note?: string;
    // What the method does, in a sentence under the picker, the repository's default or the queue's setting after it
    // (#3128); without it the setting stays beside the picker, as the batch modal has it.
    says?: string;
    onSelect?: (method: ReviewMergeMethod) => void;
    testId: string;
}) {
    const t = useT();
    const notes = mergeMethodNotes(defaultMethod, method, refused, queue ?? false, release, !!says);
    const choosable = !queue && onSelect != null && (methods?.length ?? 0) > 1;
    const segments = (methods ?? []).map((m) => ({
        value: m,
        label: t(`review.validate.method.${m}`),
        title: t(`review.validate.methodTitle.${m}`),
    }));
    return (
        <div className="mt-1 mb-1 flex flex-col gap-1" data-testid={testId} data-method={method}>
            <div className="flex flex-wrap items-center gap-2">
                <span className="text-12 text-secondary">{t("review.validate.methodLabel")}</span>
                {choosable ? (
                    <SegmentedControl
                        label={t("review.validate.methodLabel")}
                        segments={segments}
                        selected={method}
                        onSelect={onSelect}
                    />
                ) : (
                    <span
                        className="text-12 font-medium text-primary"
                        data-tip={t(`review.validate.methodTitle.${method}`)}
                    >
                        {t(`review.validate.method.${method}`)}
                    </span>
                )}
                {says ? null : (
                    <span className="text-11 text-muted" data-testid={`${testId}-hint`}>
                        {notes.hint}
                    </span>
                )}
            </div>
            {says ? (
                <p className="m-0 text-12 leading-[18px] break-words text-muted" data-testid={`${testId}-says`}>
                    {says} <span data-testid={`${testId}-hint`}>{/[.!?…]$/.test(notes.hint) ? notes.hint : `${notes.hint}.`}</span>
                </p>
            ) : null}
            {notes.refused ? (
                <Callout tone="warning" compact flat role="status" data-testid={`${testId}-refused`}>
                    {notes.refused}
                </Callout>
            ) : null}
            {note ? (
                <Callout tone="warning" compact flat role="status" data-testid={`${testId}-release`}>
                    {note}
                </Callout>
            ) : null}
        </div>
    );
}
