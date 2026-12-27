// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The Validate window's third step (FR-REV-038 AC7, AC8, AC9): what the merge left to put away, in four rows (the ticket,
// the working folders and branches, the base branch on this computer, the other open PRs), each from waiting to done. A row
// that needs the developer says so and holds its buttons; the paths, branches and commits are under Show details. The
// rules of the cleanup are wavesrv's, unchanged: this only tells what it did.

import { cn } from "@/util/util";
import { BrushCleaning, Check, TriangleAlert } from "lucide-react";
import { useState } from "react";
import { useT } from "../i18n/i18n";
import { CleanupHeading, CleanupRow } from "./review-validate-flow";
import { ErrorText, KeptActions, KeptButtons, Row, RowTones, StartAgentFn, StateIcon } from "./review-stepper-view";

export type CleanupStepProps = {
    rows: CleanupRow[];
    heading: CleanupHeading;
    kept: KeptActions;
    onStartAgent: StartAgentFn;
    headingRef: React.RefObject<HTMLHeadingElement>;
};

function HeadingMark({ heading }: { heading: CleanupHeading }) {
    const tone = heading === "done" ? "bg-success/14 text-success" : heading === "running" ? "bg-accent/14 text-accent" : "bg-warning/14 text-warning";
    return (
        <span className={cn("grid h-9 w-9 shrink-0 place-items-center rounded-full", tone)} aria-hidden>
            {heading === "done" ? (
                <Check className="h-[18px] w-[18px]" />
            ) : heading === "running" ? (
                <BrushCleaning className="h-[18px] w-[18px]" />
            ) : (
                <TriangleAlert className="h-[18px] w-[18px]" />
            )}
        </span>
    );
}

function CleanupItem({ row, kept, onStartAgent }: { row: CleanupRow; kept: KeptActions; onStartAgent: StartAgentFn }) {
    const t = useT();
    return (
        <li className="border-t border-line py-2.5 first:border-t-0" data-testid={`validate-row-${row.id}`} data-state={row.state}>
            <div className="flex items-start gap-2.5 text-13 leading-5">
                <span
                    className={cn("mt-[3px] flex w-3.5 shrink-0 justify-center", RowTones[row.state])}
                    data-tip={t(`review.validate.state.${row.state}`)}
                >
                    <StateIcon state={row.state} />
                </span>
                <div className="min-w-0 flex-1">
                    <div className="font-semibold break-words text-primary" data-testid={`validate-row-${row.id}-title`}>
                        {row.title}
                    </div>
                    {row.lines.map((line, i) => (
                        <div
                            key={i}
                            className={cn("text-12 leading-[18px] break-words", row.state === "failed" ? "text-danger" : "text-secondary")}
                        >
                            {line}
                        </div>
                    ))}
                    <ErrorText error={row.error} />
                    {row.id === "folders" ? <KeptButtons actions={kept} /> : null}
                    {row.prs.length > 0 ? (
                        <div className="mt-2 flex flex-col gap-2 text-12" data-testid="validate-others-prs">
                            {row.prs.map((pr) => (
                                <Row key={pr.id} row={pr} onStartAgent={onStartAgent} />
                            ))}
                        </div>
                    ) : null}
                </div>
            </div>
        </li>
    );
}

export function CleanupStep({ rows, heading, kept, onStartAgent, headingRef }: CleanupStepProps) {
    const t = useT();
    const [details, setDetails] = useState(false);
    const detailRows = rows.filter((r) => r.id !== "others").flatMap((r) => r.details);
    return (
        <div className="mt-arrive" data-testid="validate-step-cleanup" data-heading={heading}>
            <div className="mb-2 flex items-center gap-3">
                <HeadingMark heading={heading} />
                <h2
                    ref={headingRef}
                    tabIndex={-1}
                    className="m-0 text-20 font-semibold text-primary outline-none [text-wrap:balance]"
                    data-testid="validate-cleanup-heading"
                >
                    {t(`review.validate.cleanupHeading.${heading}`)}
                </h2>
            </div>
            <ul className="m-0 mt-3 list-none p-0" aria-live="polite" data-testid="validate-rows">
                {rows.map((row) => (
                    <CleanupItem key={row.id} row={row} kept={kept} onStartAgent={onStartAgent} />
                ))}
            </ul>
            {detailRows.length > 0 ? (
                <div className="mt-1">
                    <button
                        type="button"
                        className="cursor-pointer rounded-4 p-0 text-12 text-accent hover:underline"
                        aria-expanded={details}
                        onClick={() => setDetails(!details)}
                        data-testid="validate-details-toggle"
                    >
                        {details ? t("review.validate.details.hide") : t("review.validate.details.show")}
                    </button>
                    {details ? (
                        <ul className="m-0 mt-2 flex list-none flex-col gap-1 p-0 text-12 leading-5 text-secondary" data-testid="validate-details">
                            {detailRows.map((d) => (
                                <li key={d.id} className="break-words">
                                    <span className="text-primary">{d.label}</span>
                                    {d.lines.map((line, i) => (
                                        <span key={i} className="font-mono text-11">
                                            {" "}
                                            {line}
                                        </span>
                                    ))}
                                </li>
                            ))}
                        </ul>
                    ) : null}
                </div>
            ) : null}
        </div>
    );
}
