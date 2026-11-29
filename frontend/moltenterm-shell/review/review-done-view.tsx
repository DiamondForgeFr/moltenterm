// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The Review tab's header once its PR is finished (#686): a calm state in place of Validate, never a call to action.
// Validated (merged from MoltenTerm) reopens the Validate sheet's result; Merged on GitHub and Closed without merge only
// say what happened.

import { cn } from "@/util/util";
import { useAtomValue } from "jotai";
import { useEffect, useRef } from "react";
import { useLocale, useT } from "../i18n/i18n";
import { MoltenButton } from "../suite/button";
import { MergedFooter, ReviewDone, reviewDoneDetail, reviewDoneLabel, reviewMergedBanner } from "./review-done";
import type { ReviewTabModel } from "./review-tab-model";
import type { ReviewValidateModel } from "./review-validate-model";

const DoneChip = "flex h-6 items-center gap-1.5 rounded-4 border px-2 text-12 whitespace-nowrap";

function doneTone(done: ReviewDone): string {
    return done.kind === "closed" ? "border-border text-secondary" : "border-success/40 bg-success/10 text-success";
}

export function ReviewDoneState({ model }: { model: ReviewTabModel }) {
    const t = useT();
    const locale = useLocale();
    const done = useAtomValue(model.doneAtom);
    const label = reviewDoneLabel(t, done);
    const title = reviewDoneDetail(t, done, locale);
    const icon = done.kind === "closed" ? "fa-circle-minus" : "fa-circle-check";
    if (done.kind === "merged") {
        return (
            <button
                type="button"
                className={cn(DoneChip, doneTone(done), "cursor-pointer hover:bg-success/15")}
                onClick={() => model.validator.openValidateResult()}
                data-tip={title}
                data-testid="review-done"
                data-state={done.kind}
            >
                <i className={cn("fa fa-solid text-11", icon)} />
                {label}
            </button>
        );
    }
    return (
        <span
            className={cn(DoneChip, doneTone(done))}
            data-tip={title}
            role="status"
            data-testid="review-done"
            data-state={done.kind}
        >
            <i className={cn("fa fa-solid text-11", icon)} />
            {label}
        </span>
    );
}

// The line over a Review tab whose PR merged (#898): who merged it, when and into which branch, and Close in place of
// Validate, so no validation starts again on a merged PR.
export function ReviewMergedBanner({ model }: { model: ReviewTabModel }) {
    const t = useT();
    const locale = useLocale();
    const done = useAtomValue(model.doneAtom);
    const text = reviewMergedBanner(t, done, locale);
    if (!text) {
        return null;
    }
    return (
        <div
            className="flex items-center gap-2 border-b border-success/30 bg-success/10 px-3 py-1.5 text-12 text-primary"
            role="status"
            data-testid="review-merged-banner"
            data-state={done.kind}
        >
            <i className="fa fa-solid fa-code-merge text-11 text-success" />
            <span className="min-w-0 flex-1 truncate" data-tip={text}>
                {text}
            </span>
            <MoltenButton
                variant="primary"
                type="button"
                className="flex shrink-0 items-center gap-1.5 rounded-4 py-1 whitespace-nowrap"
                onClick={() => model.validator.closeValidateAndTab()}
                data-tip={t("review.done.closeTab")}
                data-testid="review-merged-close"
            >
                {t("review.done.close")}
            </MoltenButton>
        </div>
    );
}

// The Validate result's footer once the PR is merged (#686): the tab has done its job, so closing it is the primary
// action, focused so Enter takes it; Keep it open only closes the sheet. With no Review tab (a Reviews row's Validate,
// #707), there is no tab to ask about: Done closes the sheet.
export function MergedFooterButtons({ model, footer }: { model: ReviewValidateModel; footer: MergedFooter }) {
    const t = useT();
    const closeRef = useRef<HTMLButtonElement>(null);
    useEffect(() => {
        closeRef.current?.focus();
    }, []);
    if (!model.host.inTab) {
        return (
            <>
                <span
                    className="mr-auto min-w-0 text-12 text-secondary"
                    data-testid="review-merged-line"
                    data-state={footer}
                >
                    {t(`review.done.footerSheet.${footer}`)}
                </span>
                <MoltenButton
                    variant="primary"
                    ref={closeRef}
                    type="button"
                    className="flex shrink-0 items-center gap-1.5 rounded-4 py-1 whitespace-nowrap"
                    onClick={() => model.closeValidate()}
                    data-testid="review-merged-done"
                >
                    {t("review.done.done")}
                </MoltenButton>
            </>
        );
    }
    return (
        <>
            <span
                className="mr-auto min-w-0 text-12 text-secondary"
                data-testid="review-merged-line"
                data-state={footer}
            >
                {t(`review.done.footer.${footer}`)}
            </span>
            <MoltenButton
                variant="secondary"
                type="button"
                className="shrink-0 rounded-4 px-2 py-1 whitespace-nowrap"
                onClick={() => model.closeValidate()}
                data-testid="review-keep-tab"
            >
                {t("review.done.keepOpen")}
            </MoltenButton>
            <MoltenButton
                variant="primary"
                ref={closeRef}
                type="button"
                className="flex shrink-0 items-center gap-1.5 rounded-4 py-1 whitespace-nowrap"
                onClick={() => model.closeValidateAndTab()}
                data-testid="review-close-tab"
            >
                {t("review.done.closeTab")}
            </MoltenButton>
        </>
    );
}
