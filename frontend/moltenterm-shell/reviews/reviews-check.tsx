// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Check the agents (#954, FR-REV-022 AC8): on the developer's click only, the agent on each listed PR with something
// left (conflicts, red CI, requested changes, no test report) is asked to verify the PR against its ticket and finish
// it; the others are skipped and a busy agent is left alone. The PRs whose agent is gone wait for one confirmation
// before a new agent starts on each, out of sight. A line reports the count, and each row's agent line then follows its
// task (working, done, stuck). The button sits on the heading of the "In progress" section (#1061, #1876), its report and
// offer under that heading.

import { fireAndForget } from "@/util/util";
import { useState } from "react";
import { useT, useTCount } from "../i18n/i18n";
import { MoltenButton } from "../suite/button";
import { Callout } from "../suite/labels";
import { DominoLoader } from "../suite/suite";
import type { ReviewPr } from "./reviews-model";
import type { ScopeLabel } from "./reviews-owners-model";
import { ReviewsModel } from "./reviews-store";
import { CheckReport, checkReportText } from "./reviews-task-model";

export type CheckAgents = {
    busy: boolean;
    report: CheckReport;
    check: () => void;
    start: () => void;
    skip: () => void;
};

export function useCheckAgents(dir: string, repo: string, prs: ReviewPr[]): CheckAgents {
    const [busy, setBusy] = useState(false);
    const [report, setReport] = useState<CheckReport>(null);
    const model = ReviewsModel.getInstance();
    const run = (fn: () => Promise<CheckReport>) => {
        if (busy) {
            return;
        }
        setBusy(true);
        fireAndForget(async () => {
            try {
                setReport(await fn());
            } finally {
                setBusy(false);
            }
        });
    };
    return {
        busy,
        report,
        check: () => run(() => model.checkAgents(dir, repo, prs)),
        start: () => run(() => model.startOffers(dir, repo, report)),
        skip: () => setReport(report == null ? null : { ...report, offers: [] }),
    };
}

// scope: the view's filter and the number of pull requests it leaves in the list (FR-REV-034 AC8): the button then names
// whose agents it asks and how many pull requests it covers.
export function CheckAgentsButton({ check, scope, count }: { check: CheckAgents; scope?: ScopeLabel; count?: number }) {
    const t = useT();
    const tc = useTCount();
    const label =
        scope != null
            ? tc("reviews.check.buttonScoped", count ?? 0, { count: count ?? 0, names: scope.names.join(", ") })
            : t("reviews.check.button");
    return (
        <MoltenButton
            variant="secondary"
            size="sm"
            type="button"
            onClick={check.check}
            onKeyDown={(e) => e.stopPropagation()}
            aria-busy={check.busy || undefined}
            className="flex shrink-0 items-center gap-1.5 px-1.5 leading-4 font-normal"
            data-tip={t("reviews.check.buttonTitle")}
            data-testid="reviews-check-button"
        >
            {check.busy ? <DominoLoader /> : <i className="fa fa-solid fa-list-check text-10" aria-hidden />}
            {check.busy ? t("reviews.check.checking") : label}
        </MoltenButton>
    );
}

export function CheckAgentsReport({ check }: { check: CheckAgents }) {
    const t = useT();
    const tCount = useTCount();
    const report = check.report;
    if (report == null) {
        return null;
    }
    const offers = report.offers ?? [];
    return (
        <div className="flex flex-col gap-1.5" data-testid="reviews-check">
            <span className="min-w-0 text-11 text-muted" role="status" data-testid="reviews-check-report">
                {checkReportText(tCount, report)}
            </span>
            {offers.length > 0 ? (
                <Callout tone="warning" plain data-testid="reviews-check-offers">
                    <div className="flex flex-wrap items-center gap-2">
                        <span className="min-w-0 grow">
                            {t("reviews.check.offers", { list: offers.map((pr) => `#${pr.number}`).join(", ") })}
                        </span>
                        <MoltenButton
                            variant="primary"
                            size="sm"
                            type="button"
                            onClick={check.start}
                            data-testid="reviews-check-start"
                        >
                            {tCount("reviews.check.start", offers.length)}
                        </MoltenButton>
                        <MoltenButton
                            variant="secondary"
                            size="sm"
                            type="button"
                            onClick={check.skip}
                            className="flex shrink-0 items-center gap-1.5 px-1.5 leading-4 font-normal"
                            data-testid="reviews-check-skip"
                        >
                            {t("reviews.check.notNow")}
                        </MoltenButton>
                    </div>
                </Callout>
            ) : null}
        </div>
    );
}
