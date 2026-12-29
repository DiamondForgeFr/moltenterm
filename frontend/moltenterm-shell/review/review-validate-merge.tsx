// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The Validate window's second step (FR-REV-038 AC5, AC6): the branch joining its base, one sentence that names both, the
// merge method, one line for the checks that unfolds to the list, and what the merge is doing once it was clicked. Nothing
// here merges: the click is Merge's, in the footer, on the head the plan read. The plan's own words and the merge's
// outcomes are the five-step stepper's (review-stepper.ts), kept as they were.

import { cn } from "@/util/util";
import { ArrowRight, Check, Minus, TriangleAlert, X } from "lucide-react";
import { useState } from "react";
import { useT } from "../i18n/i18n";
import type { BatchItem } from "../reviews/reviews-batch-model";
import { Callout } from "../suite/labels";
import { DominoLoader } from "../suite/suite";
import { MergeMethodPicker } from "./merge-method-picker";
import type { ReviewMergeMethod, ReviewMergePlan, ReviewMergeRecord } from "./review-client";
import { releaseMethodNote } from "./review-merge";
import type { StepState, ValidateStep } from "./review-stepper";
import type { AfterMerge, PlanNotes, RebaseSaid } from "./review-validate-flow";
import type { ReviewValidateModel } from "./review-validate-model";
import "./review-validate.css";

export type MergeStepProps = {
    model: ReviewValidateModel;
    headref: string;
    baseref: string;
    plan?: ReviewMergePlan;
    record: ReviewMergeRecord | null;
    method: ReviewMergeMethod;
    override: boolean;
    // A merge is under way, queued or just clicked: the choices are fixed.
    locked: boolean;
    // The plan has warnings, or a release method, the developer must confirm.
    confirms: boolean;
    overrideText: string;
    checks: ValidateStep;
    merge: ValidateStep;
    notes: PlanNotes;
    stacked: string;
    held: "held" | "in" | null;
    queued: BatchItem | null;
    queueText: string;
    queueStep: string;
    // The plan waits only for the CI: Validate puts the PR in the merge queue.
    whenGreen: boolean;
    reason: { text: string; waiting: boolean } | null;
    rebaseSaid?: RebaseSaid | null;
    // What comes after the merge (the cleanup plan), one line that unfolds.
    after?: AfterMerge | null;
    headingRef: React.RefObject<HTMLHeadingElement>;
};

function escapeRegExp(text: string): string {
    return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// The names a sentence is about stand out. Both come from the plan and are put in the sentence as text, never as markup.
function Emphasised({ text, words }: { text: string; words: string[] }) {
    const named = words.filter((w) => !!w);
    if (named.length === 0) {
        return <>{text}</>;
    }
    const parts = text.split(new RegExp(`(${named.map(escapeRegExp).join("|")})`));
    return (
        <>
            {parts.map((part, i) =>
                i % 2 === 1 ? (
                    <b key={i} className="font-semibold">
                        {part}
                    </b>
                ) : (
                    part
                )
            )}
        </>
    );
}

// The branch leaves the base, runs on its own, and joins it again. Decorative: the sentence under it says the same. The
// drawing shrinks with the window and the names do not: the wrapper adds the room the names need above and under it
// (review-validate.css, .mt-vroute-room), so a name never touches the line or a node of the drawing, whatever the width.
function Route({ headref, baseref }: { headref: string; baseref: string }) {
    const t = useT();
    return (
        <div
            className="mt-vroute-room relative w-full"
            role="img"
            aria-label={t("review.validate.route", { head: headref, base: baseref })}
            data-testid="validate-route"
        >
            <div className="relative aspect-[584/112] w-full">
                <svg className="mt-vroute" viewBox="0 0 584 112" aria-hidden>
                    <line className="trunk" x1="16" y1="84" x2="568" y2="84" />
                    <path className="branch" d="M92 84 C128 84 128 34 166 34 L330 34" />
                    <path className="join" d="M330 34 C392 34 392 84 444 84" />
                    <path
                        className="drawn"
                        pathLength="1"
                        d="M92 84 C128 84 128 34 166 34 L330 34 C392 34 392 84 444 84"
                    />
                    <circle className="start" cx="92" cy="84" r="6" />
                    <circle className="tip" cx="248" cy="34" r="6" />
                    <circle className="end" cx="444" cy="84" r="8" />
                </svg>
            </div>
            <span className="absolute top-0 left-[28.4%] max-w-[60%] truncate text-12 font-semibold text-primary">
                {headref}
            </span>
            <span className="absolute bottom-0 left-[2.7%] max-w-[40%] truncate text-12 font-semibold text-primary">
                {baseref}
            </span>
        </div>
    );
}

function StatusMark({ state, className }: { state: StepState; className?: string }) {
    const size = cn("h-3.5 w-3.5 shrink-0", className);
    switch (state) {
        case "running":
            return <DominoLoader className={cn("mt-0.5", className)} />;
        case "done":
            return <Check className={cn(size, "text-success")} aria-hidden />;
        case "failed":
            return <X className={cn(size, "text-danger")} aria-hidden />;
        case "needs":
            return <TriangleAlert className={cn(size, "text-warning")} aria-hidden />;
        case "skipped":
            return <Minus className={cn(size, "text-muted")} aria-hidden />;
    }
    return <span className={cn("h-1.5 w-1.5 shrink-0 rounded-full bg-current text-muted", className)} aria-hidden />;
}

function ChecksLine({ props }: { props: MergeStepProps }) {
    const t = useT();
    const { checks, notes, plan } = props;
    // A check that failed or needs the developer shows its list; one that passes folds until asked.
    const [shown, setShown] = useState<boolean>(null);
    const open = shown ?? (checks.state === "failed" || checks.state === "needs");
    if (plan == null) {
        return (
            <div className="flex items-start gap-2.5 text-13 leading-5" data-testid="validate-checks">
                <DominoLoader className="mt-0.5" />
                <span>{checks.lines[0]}</span>
            </div>
        );
    }
    return (
        <div data-testid="validate-checks" data-state={checks.state}>
            <div className="flex items-start gap-2.5 text-13 leading-5">
                <StatusMark state={checks.state} className="mt-[3px]" />
                <span className="min-w-0 flex-1 break-words">
                    {checks.lines[0]}
                    <button
                        type="button"
                        className="ml-2 cursor-pointer rounded-4 p-0 text-12 text-accent hover:underline"
                        aria-expanded={open}
                        onClick={() => setShown(!open)}
                        data-testid="validate-checks-toggle"
                    >
                        {open ? t("review.validate.checks.hide") : t("review.validate.checks.show")}
                    </button>
                </span>
            </div>
            {open ? (
                <ul className="mt-2 mb-0 ml-6 flex list-none flex-col gap-1 p-0 text-12 leading-5 text-secondary">
                    {checks.rows.map((row) => (
                        <li key={row.id} className="flex items-start gap-2" data-row={row.id} data-state={row.state}>
                            <StatusMark state={row.state} className="mt-[3px]" />
                            <span className="min-w-0 break-words">
                                <span className={cn(row.state === "failed" ? "text-danger" : "text-primary")}>
                                    {row.label}
                                </span>
                                {row.lines.map((line, i) => (
                                    <span key={i} className="block text-secondary">
                                        {line}
                                    </span>
                                ))}
                            </span>
                        </li>
                    ))}
                    {notes.details.map((line, i) => (
                        <li key={`n${i}`} className="break-words text-muted">
                            {line}
                        </li>
                    ))}
                </ul>
            ) : null}
        </div>
    );
}

// What the merge is doing, or did, in its own words: a running state with its dominoes, the merge's outcome, the error
// git or GitHub gave.
function MergeStatus({ merge }: { merge: ValidateStep }) {
    const [first, ...more] = merge.lines;
    return (
        <div data-testid="validate-merge-status" data-state={merge.state}>
            <div className="flex items-start gap-2.5 text-13 leading-5">
                <StatusMark state={merge.state} className="mt-[3px]" />
                <span className={cn("min-w-0 flex-1 break-words", merge.state === "failed" && "text-danger")}>{first}</span>
            </div>
            {more.map((line, i) => (
                <div key={i} className="mt-1 ml-6 text-12 break-words text-secondary">
                    {line}
                </div>
            ))}
            {merge.error ? (
                <Callout tone="danger" compact flat className="mt-2 ml-6">
                    <pre className="max-h-24 overflow-auto font-mono whitespace-pre-wrap break-words">{merge.error}</pre>
                </Callout>
            ) : null}
        </div>
    );
}

// What the line says of Rebase with the agent: the same pieces as the footer's outcome, in the step.
function RebaseLine({ said }: { said: RebaseSaid }) {
    return (
        <div className="flex items-start gap-2.5 text-13 leading-5" data-testid="validate-rebase-status" data-phase={said.phase}>
            <StatusMark state={said.state} className="mt-[3px]" />
            <span className={cn("min-w-0 flex-1 break-words", said.state === "failed" && "text-danger")}>{said.text}</span>
        </div>
    );
}

// What comes after the merge, in one line that unfolds to the full plan with the sentences of the five-step stepper
// (FR-REV-038): the promise that nothing is lost, said before the merge, not only after it.
function AfterLine({ after }: { after: AfterMerge }) {
    const t = useT();
    const [open, setOpen] = useState(false);
    return (
        <div data-testid="validate-after" data-open={open ? "true" : "false"}>
            <div className="flex items-start gap-2.5 text-12 leading-5 text-secondary">
                <ArrowRight className="mt-[3px] h-3.5 w-3.5 shrink-0 text-muted" aria-hidden />
                <span className="min-w-0 flex-1 break-words" data-testid="validate-after-line">
                    {after.line}
                    <button
                        type="button"
                        className="ml-2 cursor-pointer rounded-4 p-0 text-12 text-accent hover:underline"
                        aria-expanded={open}
                        onClick={() => setOpen(!open)}
                        data-testid="validate-after-toggle"
                    >
                        {open ? t("review.validate.details.hide") : t("review.validate.details.show")}
                    </button>
                </span>
            </div>
            {open ? (
                <ul className="mt-2 mb-0 ml-6 flex list-none flex-col gap-1 p-0 text-12 leading-5 text-secondary" data-testid="validate-after-plan">
                    {after.details.map((d) => (
                        <li key={d.id} className="break-words">
                            <span className="text-primary">{d.label}</span>
                            {d.lines.map((line, i) => (
                                <span key={i} className="block text-secondary">
                                    {line}
                                </span>
                            ))}
                        </li>
                    ))}
                </ul>
            ) : null}
        </div>
    );
}

export function MergeStep(props: MergeStepProps) {
    const t = useT();
    const { model, headref, baseref, plan, record, method, override, locked, confirms, headingRef } = props;
    const sentence = t("review.validate.say.will", { head: headref, base: baseref });
    return (
        <div className="mt-arrive flex flex-col gap-3" data-testid="validate-step-merge">
            <h2 ref={headingRef} tabIndex={-1} className="sr-only outline-none">
                {t("review.validate.node.merge", { n: 2 })}
            </h2>
            <Route headref={headref} baseref={baseref} />
            <p className="m-0 text-15 leading-[23px]" data-testid="validate-say">
                <Emphasised text={sentence} words={[headref, baseref]} />
            </p>
            {record == null && plan != null && !locked ? (
                <div className="flex flex-col gap-1">
                    {(plan.methods?.length ?? 0) > 0 ? (
                        <MergeMethodPicker
                            methods={plan.methods}
                            defaultMethod={plan.method}
                            method={method}
                            refused={plan.methodrefused}
                            queue={plan.queue}
                            release={plan.release != null}
                            note={releaseMethodNote(plan)}
                            says={t(`review.validate.methodSays.${method}`, { base: baseref })}
                            onSelect={(m) => model.setValidateMethod(m)}
                            testId="validate-method"
                        />
                    ) : null}
                    {props.notes.inline.map((line, i) => (
                        <div key={i} className="text-12 break-words text-muted" data-testid="validate-plan-note">
                            {line}
                        </div>
                    ))}
                </div>
            ) : null}
            <div className="border-t border-line pt-3.5">
                {record != null ? <MergeStatus merge={props.merge} /> : <ChecksLine props={props} />}
            </div>
            {record == null && props.rebaseSaid != null ? <RebaseLine said={props.rebaseSaid} /> : null}
            {record == null && props.after != null ? <AfterLine after={props.after} /> : null}
            {confirms && record == null ? (
                <label
                    className={cn(
                        "flex items-start gap-2 border-l-[3px] border-warning py-1.5 pl-2.5 text-12 leading-[18px] text-secondary",
                        locked ? "opacity-60" : "cursor-pointer"
                    )}
                >
                    <input
                        type="checkbox"
                        className="mt-0.5 cursor-pointer"
                        checked={override}
                        disabled={locked}
                        onChange={(e) => model.setValidateOverride(e.target.checked)}
                        data-testid="validate-override"
                    />
                    <span>{props.overrideText}</span>
                </label>
            ) : null}
            {props.stacked ? (
                <Callout tone="warning" compact flat plain data-testid="validate-stacked">
                    {props.stacked}
                </Callout>
            ) : null}
            {props.held != null ? (
                <Callout tone="warning" compact flat plain data-testid="validate-group-held" data-hold={props.held}>
                    {t(props.held === "in" ? "reviews.validate.inGroup" : "reviews.validate.groupRunning", {
                        base: baseref,
                    })}
                </Callout>
            ) : null}
            {props.queued != null ? (
                <Callout tone="info" compact flat plain data-testid="validate-queued" data-state={props.queued.state}>
                    <span className="font-medium text-primary">{props.queueText}</span> {props.queueStep}
                </Callout>
            ) : record == null && props.whenGreen ? (
                <div className="text-12 text-secondary" data-testid="validate-whengreen">
                    {t("review.validate.whenGreenNote", { number: model.pr()?.number ?? 0, base: baseref })}
                </div>
            ) : record == null && props.reason != null ? (
                <div
                    className={cn("text-12", props.reason.waiting ? "text-secondary" : "text-danger")}
                    data-testid="validate-reason"
                >
                    {props.reason.text}
                </div>
            ) : null}
        </div>
    );
}
