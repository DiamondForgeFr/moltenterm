// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The Open pull requests block of the Integration view when no pull request is listed (#2831): none is open into the
// trunk, or the view's filter hides the ones that are. It keeps the form every section has, the tile, the chip and its
// count (0), with the empty text inside, as Upcoming and the others do. The single-project view and All projects draw it
// from here, each with its own words.

import { useAtomValue } from "jotai";
import type { ReactNode } from "react";
import { useT } from "../i18n/i18n";
import { BlockEmpty } from "../suite/empty-line";
import { suiteIcon } from "../suite/suite-icons";
import { ReviewsFolds, sectionOpen } from "./reviews-order-store";
import { ReviewsSection } from "./reviews-section";

// The section's fold key: shared by every project and view, like the other sections' (ReviewsFolds).
export const NoneOpenFold = "open";

// dir: the project's folder, "" for All projects (the session's folds are by project).
export function NoneOpenBlock({ dir, children }: { dir: string; children: ReactNode }) {
    const t = useT();
    const folds = useAtomValue(ReviewsFolds.getInstance().foldsAtom);
    const open = sectionOpen(folds, dir, NoneOpenFold, true);
    return (
        <ReviewsSection
            icon={suiteIcon("review")}
            title={t("reviews.sections.open")}
            count={0}
            open={open}
            onToggle={() => ReviewsFolds.getInstance().set(NoneOpenFold, !open)}
            testId="reviews-none-open-toggle"
            data-testid="reviews-none-open"
        >
            {open ? (
                <BlockEmpty as="p" data-testid="reviews-none-open-empty">
                    {children}
                </BlockEmpty>
            ) : null}
        </ReviewsSection>
    );
}
