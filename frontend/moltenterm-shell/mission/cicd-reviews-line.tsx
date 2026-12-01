// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The pull requests live in Integration (#836): at the top of the CI/CD panel's Live tab, one line says how many wait for a
// review and opens the panel that lists them (#2699: it was the CI remote tab's first line). A button of the suite, beside the
// panel it is in unless Shift is held.

import { fireAndForget } from "@/util/util";
import { ArrowRight, GitPullRequest } from "lucide-react";
import { useT, useTCount } from "../i18n/i18n";
import { useNewViewHint, usePanelOrigin } from "../panel-cta";
import { ReviewsModel } from "../reviews/reviews-store";
import { MoltenButton } from "../suite/button";
import { waitingReviewCount } from "./branch-ci";
import type { MissionGithub } from "./mission-model";

export function ReviewsLine({ github, target, dir }: { github: MissionGithub; target: string; dir: string }) {
    const t = useT();
    const tCount = useTCount();
    const origin = usePanelOrigin();
    const hint = useNewViewHint();
    if (github == null || github.errors?.prs) {
        return null;
    }
    const count = waitingReviewCount(github.prs, target);
    return (
        <MoltenButton
            variant="secondary"
            type="button"
            onClick={(e) =>
                fireAndForget(() => ReviewsModel.getInstance().openReviews(dir, undefined, undefined, origin(e)))
            }
            className="flex items-center gap-2 self-start"
            data-tip={hint(t("mc.remote.toReviewsTitle"))}
            data-testid="ci-remote-reviews-line"
            data-count={count}
        >
            <GitPullRequest className="size-3.5 shrink-0 text-muted" aria-hidden />
            {count === 0 ? t("mc.remote.noReviewWaiting") : tCount("mc.remote.reviewsWaiting", count, { count })}
            <span className="flex items-center gap-1 text-primary">
                <ArrowRight className="size-3.5 shrink-0" aria-hidden />
                {t("mc.remote.toReviews")}
            </span>
        </MoltenButton>
    );
}
