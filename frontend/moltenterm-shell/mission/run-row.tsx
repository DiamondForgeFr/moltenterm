// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The look of a run (FR-MC-024, #2188, #2694, #2747): one row, with a state mark, the run's name with the tag that says where
// it is, its context, one thin bar of its steps (the suite's StepBar) with one line under it that names the step that runs,
// or says why the run stopped, its time and its actions. The bar carries no label per step: those are in the steps the row
// unfolds (RunSteps, the suite's StepTimeline), across the row's width, with the log beside them from 72 rem and under them
// below. What a row unfolds sits under it without a frame of its own: the band's border is the only one. A run that ended or
// waits is a compact row: one line, with how long it took, when and one action.

import { cn, fireAndForget } from "@/util/util";
import { ReactNode, Ref, useEffect, useRef, useState } from "react";
import { useT, useTCount } from "../i18n/i18n";
import { StateMark } from "../state-mark";
import { stepMark } from "../step-mark";
import { MoltenButton } from "../suite/button";
import { StepBar, type StepBarStep, type StepStatus, StepTimeline, type TimelineStep } from "../suite/step-timeline";
import { DominoLoader } from "../suite/suite";
import { useCopiedFlash } from "../suite/use-copied-flash";
import { duration } from "../time-format";
import { PhaseWhereTrail } from "./cicd-where";
import { logTail } from "./mission-model";
import type { PhaseStatus } from "./release-run";
import { BandRow, RowPhase, RowTone, saysOf } from "./run-row-model";

const TailLines = 10;

// The heat scale's tokens, one state colour per row: running amber, waiting violet, failure ember.
const ToneText: Record<RowTone, string> = {
    working: "text-[var(--mt-state-running)]",
    waiting: "text-[var(--mt-state-waiting)]",
    failed: "text-danger",
};

// A phase of a run is a step of the suite's timeline: to do is pending, running is in progress, done is completed.
const PhaseStep: Record<PhaseStatus, StepStatus> = {
    todo: "pending",
    running: "in_progress",
    waiting: "waiting",
    done: "completed",
    failed: "failed",
};

// Under a row, the unfolded area starts under the run's name, after the mark.
export const RowInsetClass = "mr-4 ml-[38px]";

export function RowMark({ tone }: { tone: RowTone }) {
    if (tone === "working") {
        return <DominoLoader className="mt-dominos-icon text-[var(--mt-state-running)]" />;
    }
    return <StateMark kind={tone === "waiting" ? "waiting" : "blocked"} />;
}

// The step the row is at: the one that runs, or else the one that waits or failed. A run that goes on past a failed job has
// both, and the one that runs is where it is; the failed one shows in the bar, in its own colour.
function currentPhase(row: BandRow): RowPhase | undefined {
    return row.phases.find((p) => p.current && p.status === "running") ?? row.phases.find((p) => p.current);
}

// What the step that runs says under the bar: its name and its progress ("Vitest · 1 min 51", "Backend · 62 %"), or why the
// run stopped. A failed step says so whatever the row's tone: a CI run that goes on has a failed job in the failure colour
// (#2613).
function currentLine(row: BandRow): { text: string; tone: "failed" | "step" | "plain" } {
    const current = currentPhase(row);
    if (row.tone === "failed" && row.note) {
        return { text: row.note, tone: "failed" };
    }
    if (current == null) {
        return { text: row.note, tone: "plain" };
    }
    const text = current.progress ? `${current.label} · ${current.progress}` : current.label;
    return { text, tone: current.status === "failed" ? "failed" : "step" };
}

// The step a row's bar had picked (a release's phase), when it is not the one the run is at: the line names it, so the
// pressed segment is told in words, not by its mark alone ("Cut · done").
function pickedLine(row: BandRow, picked: string | undefined): string {
    const current = currentPhase(row);
    const phase = picked == null || picked === current?.id ? undefined : row.phases.find((p) => p.id === picked);
    return phase == null ? "" : `${phase.label} · ${phase.progress || phase.says}`;
}

// The jobs that failed while the run goes on: the line names them first, with the blocked mark, so a failure is read in
// words and in a shape, never in the bar's colour alone (#2613). A run that stopped says why in its own line instead.
function failedBesideCurrent(row: BandRow): RowPhase[] {
    const current = currentPhase(row);
    if (row.tone === "failed" || current == null || current.status === "failed") {
        return [];
    }
    return row.phases.filter((p) => p.status === "failed");
}

function barSteps(phases: RowPhase[], testIdPrefix?: string): StepBarStep[] {
    return phases.map((phase) => ({
        id: phase.id,
        status: PhaseStep[phase.status],
        label: `${phase.label}: ${phase.says}`,
        current: phase.current,
        testId: testIdPrefix ? `${testIdPrefix}${phase.id}` : undefined,
    }));
}

// The bar of a row and the one line under it. The phases can be picked (a release's), each a segment of the bar.
function RowSteps({
    row,
    label,
    picked,
    onPick,
    testIdPrefix,
    bar = true,
}: {
    row: BandRow;
    label: string;
    picked?: string;
    onPick?: (id: string) => void;
    testIdPrefix?: string;
    bar?: boolean;
}) {
    const t = useT();
    const line = currentLine(row);
    const pickedText = pickedLine(row, picked);
    const failed = failedBesideCurrent(row);
    const shown = pickedText || line.text;
    // The phase's own description (what it does as the project declares it) is the line's tip: the line itself stays one.
    const tip = pickedText ? line.text : row.note && row.note !== line.text ? row.note : line.text;
    return (
        <div className="flex min-w-0 flex-col gap-1.5">
            {bar && row.phases.length > 0 ? (
                <StepBar
                    steps={barSteps(row.phases, testIdPrefix)}
                    label={label}
                    picked={picked}
                    onPick={onPick}
                    data-testid="run-row-phases"
                />
            ) : null}
            {shown ? (
                <div className="flex min-w-0 items-center gap-1.5 text-12">
                    {failed.length > 0 && !pickedText ? (
                        <>
                            <span
                                className="inline-flex max-w-[60%] min-w-0 shrink-0 items-center gap-1 font-semibold text-danger"
                                data-tip={failed.map((p) => p.label).join(", ")}
                                data-testid="run-row-failed-jobs"
                            >
                                <StateMark kind="blocked" label={t("mc.run.steps.failedMark")} />
                                <span className="truncate">
                                    {failed[0].label}
                                    {failed.length > 1 ? ` +${failed.length - 1}` : ""}
                                </span>
                            </span>
                            <span className="text-muted" aria-hidden>
                                ·
                            </span>
                        </>
                    ) : null}
                    <span
                        className={cn(
                            "block min-w-0 truncate",
                            pickedText
                                ? "font-semibold text-primary"
                                : line.tone === "plain"
                                  ? "text-muted"
                                  : line.tone === "failed"
                                    ? "text-danger"
                                    : null,
                            !pickedText && line.tone === "step" && cn("font-semibold", ToneText[row.tone]),
                            !pickedText && line.tone === "failed" && row.tone !== "failed" && "font-semibold"
                        )}
                        data-tip={tip}
                        data-picked={pickedText ? "" : undefined}
                        data-testid="run-row-current"
                    >
                        {shown}
                    </span>
                </div>
            ) : null}
        </div>
    );
}

export function RowTime({ row, now }: { row: BandRow; now: number }) {
    const t = useT();
    if (!(row.startedat > 0)) {
        return null;
    }
    return (
        <span className="text-13 whitespace-nowrap text-primary tabular-nums" data-testid="run-row-time">
            {duration((row.endedat > 0 ? row.endedat : now) - row.startedat)}
            {row.estimateMs > 0 ? (
                <span className="text-muted">
                    {" "}
                    {t("project.band.ofEstimate", { estimate: duration(row.estimateMs) })}
                </span>
            ) : null}
        </span>
    );
}

// How the build was verified, under the line for the whole run (#2277).
function RowNote({ text, testId }: { text: string; testId: string }) {
    if (!text) {
        return null;
    }
    return (
        <p className="mt-1.5 min-w-0 truncate text-12 text-muted" data-tip={text} data-testid={testId}>
            {text}
        </p>
    );
}

// A run's name and, right after it, the tag that says where it is (#2747). The name gives way first and keeps its tip.
function RunName({ name, place, className }: { name: string; place?: ReactNode; className: string }) {
    return (
        <div className="flex min-w-0 items-center gap-2">
            <span className={cn("min-w-0 truncate", className)} data-tip={name} data-testid="run-row-name">
                {name}
            </span>
            {place != null ? (
                <span className="inline-flex shrink-0" data-testid="run-row-place">
                    {place}
                </span>
            ) : null}
        </div>
    );
}

export type RunRowProps = {
    row: BandRow;
    now: number;
    phasesLabel: string;
    actions: ReactNode;
    // What the row unfolds under itself: a log, a release phase's detail, the steps with the log (RunUnfolded).
    children?: ReactNode;
    picked?: string;
    onPick?: (id: string) => void;
    phaseTestIdPrefix?: string;
    testId?: string;
    // Under the actions' line, an error of an action.
    extra?: ReactNode;
    // The row unfolds its steps under itself (RunUnfolded, #2696): the timeline's own bar takes the place of the row's bar
    // and its line, and the column stays so the time and the actions keep theirs.
    stepsUnfolded?: boolean;
    // compact: a run that ended or waits, on one line (#2694). The row's own steps are not drawn: they are what it unfolds.
    density?: "comfortable" | "compact";
    // Where the run is (a Tag, #2747): right after its name, so it reads before the bar, in both densities. A full row that
    // has one gives its first column more room, so a long name still keeps some.
    place?: ReactNode;
    // Full only: the Tags of a run that runs in more than one place (#2984), on a line of their own under the context, where
    // `place` would not leave the name room.
    places?: ReactNode;
    // Compact only: the mark in place of the tone's (a finished run is ready), how long it took when the row's times do not
    // say it ("waiting", "2nd"), and when it ended or was asked, as words.
    mark?: ReactNode;
    timeText?: string;
    age?: string;
    // Compact only: the row's own element, for a caller that brings it into view (#2740).
    rowRef?: Ref<HTMLDivElement>;
};

export function RunRow(props: RunRowProps) {
    return props.density === "compact" ? <CompactRunRow {...props} /> : <FullRunRow {...props} />;
}

function FullRunRow({
    row,
    now,
    phasesLabel,
    actions,
    children,
    picked,
    onPick,
    phaseTestIdPrefix,
    testId,
    extra,
    stepsUnfolded,
    place,
    places,
}: RunRowProps) {
    const t = useT();
    // Unfolded steps keep one line of the row: why a run stopped, which the timeline does not say.
    const failureLine = !!stepsUnfolded && row.tone === "failed" && !!row.note;
    const hasBar = (!stepsUnfolded && (row.phases.length > 0 || !!row.note)) || failureLine || !!row.verification;
    return (
        <div className="flex flex-col py-3" data-testid={testId ?? "run-row"} data-kind={row.kind} data-tone={row.tone}>
            {/* One column on a narrow pane (name, bar, time, actions), then the actions beside the name and the time
                beside the bar, then four columns like the mockup: the bar takes the room the name and the time do not.
                The place tag after the name takes 5 rem of the first column. */}
            <div
                className={cn(
                    "grid grid-cols-1 gap-x-6 gap-y-2.5 px-4 @min-[34rem]:grid-cols-[minmax(0,1fr)_auto] @min-[34rem]:items-center",
                    place == null && places == null
                        ? "@min-[56rem]:grid-cols-[minmax(0,13rem)_minmax(9rem,1fr)_auto_auto]"
                        : "@min-[56rem]:grid-cols-[minmax(0,18rem)_minmax(9rem,1fr)_auto_auto]"
                )}
            >
                <div className="flex min-w-0 items-center gap-2.5">
                    <span
                        className="flex w-3 shrink-0 items-center justify-center"
                        data-tip={saysOf(toneStatus(row.tone))}
                    >
                        <RowMark tone={row.tone} />
                    </span>
                    <div className="flex min-w-0 flex-col">
                        <RunName name={row.name} place={place} className="text-15 font-semibold text-primary" />
                        {row.context ? (
                            <span className="truncate text-12 text-muted" data-tip={row.context}>
                                {row.context}
                            </span>
                        ) : null}
                        {places != null ? (
                            <div className="mt-1.5 flex flex-wrap items-center gap-2" data-testid="run-row-places">
                                {places}
                            </div>
                        ) : null}
                    </div>
                </div>
                <div
                    className={cn(
                        "min-w-0 @min-[34rem]:col-start-1 @min-[34rem]:row-start-2 @min-[56rem]:col-start-auto @min-[56rem]:row-start-auto",
                        !hasBar && "hidden @min-[56rem]:block"
                    )}
                >
                    {stepsUnfolded && !failureLine ? null : (
                        <RowSteps
                            row={row}
                            label={phasesLabel}
                            picked={picked}
                            onPick={onPick}
                            testIdPrefix={phaseTestIdPrefix}
                            bar={!stepsUnfolded}
                        />
                    )}
                    <RowNote text={row.verification} testId="run-row-verification" />
                </div>
                <div
                    className={cn(
                        "@min-[34rem]:col-start-2 @min-[34rem]:self-start @min-[56rem]:col-start-auto @min-[56rem]:row-start-auto @min-[56rem]:self-center @min-[56rem]:text-right",
                        hasBar ? "@min-[34rem]:row-start-2" : "@min-[34rem]:row-start-1"
                    )}
                >
                    <RowTime row={row} now={now} />
                </div>
                <div
                    className={cn(
                        "flex-wrap items-center justify-start gap-2 @min-[34rem]:col-start-2 @min-[34rem]:row-start-1 @min-[34rem]:justify-end @min-[56rem]:col-start-auto @min-[56rem]:row-start-auto",
                        actions == null ? "hidden @min-[56rem]:flex" : "flex"
                    )}
                    data-testid="run-row-actions"
                    aria-label={t("project.band.actionsOf", { name: row.name })}
                    role="group"
                >
                    {actions}
                </div>
            </div>
            {extra}
            {children}
        </div>
    );
}

// A run that ended or waits, on one line: its mark, its name and what it ran on, where it ran, how long it took, when, and
// one action. The time and the age give way under 40 rem of the row's container.
function CompactRunRow({
    row,
    now,
    actions,
    children,
    testId,
    extra,
    mark,
    place,
    timeText,
    age,
    rowRef,
}: RunRowProps) {
    const t = useT();
    const took = timeText ?? (row.startedat > 0 ? duration((row.endedat > 0 ? row.endedat : now) - row.startedat) : "");
    return (
        <div
            ref={rowRef}
            className="flex flex-col"
            data-testid={testId ?? "run-row"}
            data-kind={row.kind}
            data-tone={row.tone}
            data-density="compact"
        >
            <div className="flex items-center gap-3 px-4 py-2.5">
                <span
                    className="flex w-3 shrink-0 items-center justify-center"
                    data-tip={mark == null ? saysOf(toneStatus(row.tone)) : undefined}
                >
                    {mark ?? <RowMark tone={row.tone} />}
                </span>
                <div className="flex min-w-0 flex-1 flex-col">
                    <RunName name={row.name} place={place} className="text-13 font-medium text-primary" />
                    {row.context ? (
                        <span className="truncate text-12 text-muted" data-tip={row.context}>
                            {row.context}
                        </span>
                    ) : null}
                </div>
                {took ? (
                    <span
                        className="hidden w-20 shrink-0 text-right text-12 text-secondary tabular-nums @min-[40rem]:inline"
                        data-testid="run-row-time"
                    >
                        {took}
                    </span>
                ) : null}
                {age ? (
                    <span className="hidden w-24 shrink-0 text-right text-12 text-muted @min-[40rem]:inline">
                        {age}
                    </span>
                ) : null}
                <div
                    className="flex shrink-0 items-center gap-2"
                    data-testid="run-row-actions"
                    aria-label={t("project.band.actionsOf", { name: row.name })}
                    role="group"
                >
                    {actions}
                </div>
            </div>
            {extra}
            {children}
        </div>
    );
}

function toneStatus(tone: RowTone): PhaseStatus {
    return tone === "working" ? "running" : tone === "waiting" ? "waiting" : "failed";
}

function timelineTime(current: RowPhase | undefined, t: ReturnType<typeof useT>): string {
    if (current == null) {
        return "";
    }
    if (current.status === "failed") {
        return t("mc.run.steps.failed");
    }
    if (current.status === "waiting") {
        return t("mc.run.steps.waiting");
    }
    return current.progress
        ? t("mc.run.steps.inProgressFor", { progress: current.progress })
        : t("mc.run.steps.inProgress");
}

// A run's steps as the suite's step timeline (#2694): the head ("CI LOCALE · 3 / 6" and how long the step has gone), the
// bar, the done steps folded into one line, the step that runs washed in its state, and the ones to come. title is the
// head's word, the run's name by default. A run that goes says what only its running step has to say (its progress); a run
// that ended says how long each of its steps took, when its phases carry it (fullMeta, #2699: the trunk's CI jobs).
export function RunSteps({
    row,
    title,
    fullMeta,
    hold,
}: {
    row: BandRow;
    title?: string;
    fullMeta?: boolean;
    // What the run waits for with nothing of it started (#2984): said in the head in the quiet colour, since it is not the
    // developer's turn.
    hold?: string;
}) {
    const t = useT();
    const tc = useTCount();
    // A run that handed a job over or took one back keeps its done steps listed: the place of each one is what the run says.
    const handed = row.phases.some((phase) => phase.where?.kind === "remote" || phase.where?.kind === "back");
    const steps = row.phases.map(
        (phase): TimelineStep => ({
            text: phase.lane ? `${phase.label} · ${phase.lane}` : phase.label,
            status: PhaseStep[phase.status],
            meta:
                phase.meta ?? (!fullMeta && (phase.status === "done" || phase.status === "todo") ? "" : phase.progress),
            trail: phase.where ? <PhaseWhereTrail where={phase.where} /> : undefined,
        })
    );
    return (
        <StepTimeline
            title={title ?? row.name}
            label={t("mc.run.steps.label", { name: row.name })}
            steps={steps}
            time={hold ?? timelineTime(currentPhase(row), t)}
            timeQuiet={hold != null}
            doneShown={handed ? row.phases.length : undefined}
            timeTone={
                currentPhase(row)?.status === "failed"
                    ? "failed"
                    : currentPhase(row)?.status === "waiting"
                      ? "waiting"
                      : "running"
            }
            words={{
                done: t("mc.run.steps.done"),
                current: t("mc.run.steps.current"),
                todo: t("mc.run.steps.todo"),
                waiting: t("mc.run.steps.waitingMark"),
                failed: t("mc.run.steps.failedMark"),
                folded: (count) => tc("mc.run.steps.folded", count, { count }),
                head: (title, done, total) => t("suite.stepTimeline.head", { title, done, total }),
            }}
            mark={stepMark}
            data-testid="run-row-steps"
            testIds={{ step: "run-row-step", fold: "run-row-steps-fold" }}
        />
    );
}

// What a row unfolds: the run's steps across the row's width, with the log beside them from 72 rem of the container and
// under them below. Without steps (a run that has none) the log keeps its own place under the row. The log is a
// RunLogArea with `bare`, whose margins are the grid's.
export function RunUnfolded({ steps, log }: { steps?: ReactNode; log?: ReactNode }) {
    if (steps == null) {
        return <>{log}</>;
    }
    return (
        <div
            className={cn(
                "mt-3 grid min-w-0 grid-cols-1 items-start gap-4 @min-[72rem]:grid-cols-2 @min-[72rem]:gap-8",
                RowInsetClass
            )}
            data-testid="run-row-unfolded"
        >
            <div className="min-w-0">{steps}</div>
            {log != null ? <div className="min-w-0">{log}</div> : null}
        </div>
    );
}

// The last lines of a run's log as they come, in a dark area without a frame under the run's row, with the whole log
// and a copy of it a click away. bare: it sits in a cell of RunUnfolded, which gives it its place.
export function RunLogArea({
    log,
    testId,
    bare,
    more,
}: {
    log: string;
    testId?: string;
    bare?: boolean;
    // After Copy, on the footer's line: a link the run has (the remote run its job ran as, #2984).
    more?: ReactNode;
}) {
    const t = useT();
    const [whole, setWhole] = useState(false);
    const [copied, flashCopied] = useCopiedFlash();
    const area = useRef<HTMLDivElement>(null);
    const lines = logTail(log, whole ? 2000 : TailLines);
    useEffect(() => {
        const el = area.current;
        if (el != null) {
            el.scrollTop = el.scrollHeight;
        }
    }, [log, whole]);
    const copy = () =>
        fireAndForget(async () => {
            await navigator.clipboard.writeText(logTail(log, Number.MAX_SAFE_INTEGER).join("\n"));
            flashCopied();
        });
    return (
        <div
            className={cn("flex flex-col gap-2", !bare && cn("mt-3", RowInsetClass))}
            data-testid={testId ?? "run-row-log"}
        >
            <div
                ref={area}
                className={cn(
                    "flex flex-col rounded-4 bg-[color-mix(in_srgb,var(--mt-sink)_40%,transparent)] px-3.5 py-3 font-mono text-12 leading-[1.7] break-all whitespace-pre-wrap text-secondary",
                    whole ? "max-h-[50vh] overflow-auto" : "max-h-[13.5rem] justify-end overflow-hidden"
                )}
                tabIndex={0}
                aria-label={t("project.band.logOf")}
            >
                {lines.length === 0 ? (
                    <span className="text-muted">{t("mc.run.noOutput")}</span>
                ) : (
                    lines.map((line, i) => (
                        <span key={i} className={i === lines.length - 1 ? "text-primary" : undefined}>
                            {line}
                        </span>
                    ))
                )}
            </div>
            <div className="flex items-center gap-4 text-12 text-muted">
                <span className="min-w-0 flex-1 truncate">{whole ? "" : t("project.band.logFollows")}</span>
                <MoltenButton
                    variant="link"
                    type="button"
                    onClick={() => setWhole(!whole)}
                    aria-pressed={whole}
                    data-testid="run-row-log-whole"
                >
                    {whole ? t("mc.run.less") : t("mc.run.wholeLog")}
                </MoltenButton>
                <MoltenButton variant="link" type="button" onClick={copy} data-testid="run-row-log-copy">
                    {copied ? t("mc.frame.copied") : t("project.band.copyLog")}
                </MoltenButton>
                {more}
            </div>
        </div>
    );
}

// The Log button of a row: it opens and closes the area under the row.
export function LogToggle({ open, onToggle }: { open: boolean; onToggle: () => void }) {
    const t = useT();
    return (
        <MoltenButton
            variant="secondary"
            type="button"
            onClick={onToggle}
            aria-expanded={open}
            active={open}
            className="inline-flex items-center gap-1.5 rounded-4"
            data-testid="run-row-log-toggle"
        >
            {t("mc.run.log")}
            <i className={cn("fa fa-solid text-11", open ? "fa-chevron-up" : "fa-chevron-down")} aria-hidden />
        </MoltenButton>
    );
}
