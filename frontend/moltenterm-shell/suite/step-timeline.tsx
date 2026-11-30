// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The suite's step timeline (#2430, moved from the companion's plan in #2694): the steps of something that runs, an
// agent's plan or a pipeline's run. StepBar is the bar of one segment per step (a run's row shows it alone, folded);
// StepTimeline is the head, the bar and the steps on a rail (what the row unfolds, the companion's plan). Plain React over
// step-timeline.css and the --df-* slots, no app import and no Tailwind class. Every word and every formatted time comes
// from the caller, which also owns what is drawn beside a step (a chip for who works on it) and the state mark when the app
// wants its own (MoltenTerm's turns while it runs).

import { type CSSProperties, type HTMLAttributes, type ReactNode, useState } from "react";
import { StatusDot, type StatusDotState } from "./labels";
import {
    type StepRowKind,
    type StepStatus,
    stepCounts,
    stepRailStop,
    stepStrip,
    stepView,
} from "./step-timeline-model";
import "./step-timeline.css";
import { joinClasses } from "./suite";

export type { StepRowKind, StepStatus } from "./step-timeline-model";

export type TimelineStep = {
    text: string;
    status: StepStatus;
    // On the right of the step: when a done step ended, how long the one that runs has gone. The caller formats it.
    meta?: string;
    // Beside the step's text, before its meta: who works on it (a chip), the arrow tag of a step handed on.
    trail?: ReactNode;
    // More attributes of the step's row (data-* the caller reads).
    attrs?: Record<`data-${string}`, string | undefined>;
};

export type StepTimelineWords = {
    // The accessible names of the marks. A step that waits or failed says it too; without those, it says `current`.
    done: string;
    current: string;
    todo: string;
    waiting?: string;
    failed?: string;
    // The fold line's text for that many done steps ("3 steps done").
    folded: (count: number) => string;
};

const MarkStates: Record<Exclude<StepRowKind, "done">, StatusDotState> = {
    current: "running",
    waiting: "waiting",
    failed: "blocked",
    todo: "draft",
};

function MarkWord(kind: StepRowKind, words: StepTimelineWords): string {
    switch (kind) {
        case "done":
            return words.done;
        case "todo":
            return words.todo;
        case "waiting":
            return words.waiting ?? words.current;
        case "failed":
            return words.failed ?? words.current;
        default:
            return words.current;
    }
}

export function DoneMark({ label }: { label: string }) {
    return (
        <svg className="df-step-check" width="12" height="12" viewBox="0 0 12 12" role="img" aria-label={label}>
            <circle cx="6" cy="6" r="5.5" />
            <path d="m3.6 6.1 1.6 1.6 3.2-3.3" />
        </svg>
    );
}

// The mark of a step: a check when it is done, else the state's shape (StatusDot). An app that animates its state mark
// passes its own through `mark`.
export type StepMarkRenderer = (kind: StepRowKind, label: string) => ReactNode;

function defaultMark(kind: StepRowKind, label: string): ReactNode {
    if (kind === "done") {
        return <DoneMark label={label} />;
    }
    return <StatusDot state={MarkStates[kind]} label={label} />;
}

export type StepBarStep = {
    status: StepStatus;
    // The step's name: its accessible name and its tip, since the bar draws no label of its own. A bar with no name on its
    // steps is decorative.
    label?: string;
    id?: string;
    testId?: string;
    // The step the run is at: aria-current.
    current?: boolean;
};

export type StepBarProps = {
    steps: StepBarStep[];
    // Names the bar for assistive technologies (the steps of what run); without it the bar is decorative.
    label?: string;
    // Segments are buttons (the release's phases): which one is chosen, and what a click does.
    picked?: string;
    onPick?: (id: string) => void;
    className?: string;
    "data-testid"?: string;
};

// One thin segmented bar: a segment per step, done in the ready colour, the step that runs in the running colour, a step
// that waits or failed in its own, and what is left dim. It says no word: the line under it (the caller's) names the step
// that runs, and the unfolded StepTimeline names them all.
export function StepBar({ steps, label, picked, onPick, className, "data-testid": testId }: StepBarProps) {
    const named = label != null;
    if (!named) {
        return (
            <div className={joinClasses("df-step-bar", className)} aria-hidden data-testid={testId}>
                {steps.map((step, i) => (
                    <span key={step.id ?? i} className="df-step-seg" data-state={step.status} />
                ))}
            </div>
        );
    }
    return (
        <ol className={joinClasses("df-step-bar", className)} aria-label={label} data-testid={testId}>
            {steps.map((step, i) => {
                const seg = <span className="df-step-seg" data-state={step.status} />;
                return (
                    <li key={step.id ?? i} data-status={step.status} data-current={step.current ? "true" : "false"}>
                        {onPick && step.id != null ? (
                            <button
                                type="button"
                                className="df-step-pick"
                                onClick={() => onPick(step.id)}
                                aria-current={step.current ? "step" : undefined}
                                aria-pressed={picked === step.id}
                                aria-label={step.label}
                                data-tip={step.label}
                                data-status={step.status}
                                data-testid={step.testId}
                            >
                                {seg}
                            </button>
                        ) : (
                            <span className="df-step-item" data-tip={step.label}>
                                <span className="df-sr-only">{step.label}</span>
                                {seg}
                            </span>
                        )}
                    </li>
                );
            })}
        </ol>
    );
}

export type StepTimelineProps = Omit<HTMLAttributes<HTMLElement>, "title"> & {
    // The head's word ("Plan" for an agent, the run's name for a pipeline): the head reads "<title> · 3 / 7".
    title: string;
    steps: TimelineStep[];
    // The section's accessible name.
    label: string;
    words: StepTimelineWords;
    // The head's right side: how long the run has gone (in the running colour), or, quiet, when it was last touched. The
    // colour follows the state of the step it speaks of: running by default, waiting, or failed.
    time?: string;
    timeQuiet?: boolean;
    timeTone?: "running" | "waiting" | "failed";
    timeTip?: string;
    // How many done steps stay listed while the fold is closed; the earlier ones fold into one line that opens. 0 folds
    // them all.
    doneShown?: number;
    mark?: StepMarkRenderer;
    // The test ids of the parts a surface's tests and scripts find them by (the section's own is a plain data-testid).
    testIds?: { time?: string; fold?: string; step?: string };
};

// The head, the bar and the steps of a run. The done steps fold into one line that opens; the step that runs is washed
// in its state's colour with its time at the right; the rail turns from done to to do at it.
export function StepTimeline({
    title,
    steps,
    label,
    words,
    time,
    timeQuiet,
    timeTone,
    timeTip,
    doneShown = 0,
    mark = defaultMark,
    testIds,
    className,
    ...rest
}: StepTimelineProps) {
    const [unfolded, setUnfolded] = useState(false);
    if (steps == null || steps.length === 0) {
        return null;
    }
    const { done, total } = stepCounts(steps);
    const view = stepView(steps, unfolded ? total : doneShown);
    const stop = stepRailStop(view);
    const strip = stepStrip(steps);
    const showFold = done > 0 && (view.folded > 0 || unfolded);
    return (
        <section {...rest} className={joinClasses("df-steps", className)} aria-label={label}>
            <div className="df-steps-head">
                <span className="df-steps-title">{`${title} · ${done} / ${total}`}</span>
                {time ? (
                    <span
                        className="df-steps-time"
                        data-quiet={timeQuiet ? "" : undefined}
                        data-tone={timeTone === "running" ? undefined : timeTone}
                        data-tip={timeTip}
                        data-testid={testIds?.time}
                    >
                        {time}
                    </span>
                ) : null}
            </div>
            <StepBar steps={strip.map((status) => ({ status }))} />
            <ol className="df-steps-list" style={{ "--df-steps-stop": `${stop}%` } as CSSProperties}>
                {showFold ? (
                    <li>
                        <StepFold
                            open={unfolded}
                            label={words.folded(done)}
                            onToggle={() => setUnfolded(!unfolded)}
                            testId={testIds?.fold}
                        />
                    </li>
                ) : null}
                {view.rows.map((row) => (
                    <li
                        key={row.index}
                        className="df-step"
                        data-state={row.kind}
                        data-testid={testIds?.step}
                        {...row.step.attrs}
                    >
                        <span className="df-step-mark">{mark(row.kind, MarkWord(row.kind, words))}</span>
                        <span className="df-step-text" data-tip={row.step.text}>
                            {row.step.text}
                        </span>
                        {row.step.trail}
                        {row.step.meta ? <span className="df-step-meta">{row.step.meta}</span> : null}
                    </li>
                ))}
            </ol>
        </section>
    );
}

function StepFold({
    open,
    label,
    onToggle,
    testId,
}: {
    open: boolean;
    label: string;
    onToggle: () => void;
    testId?: string;
}) {
    return (
        <button
            type="button"
            className="df-steps-fold"
            aria-expanded={open}
            onClick={(e) => {
                e.stopPropagation();
                onToggle();
            }}
            data-testid={testId}
        >
            <span>{label}</span>
            <i className={`fa fa-solid fa-chevron-${open ? "up" : "down"}`} aria-hidden="true" />
        </button>
    );
}
