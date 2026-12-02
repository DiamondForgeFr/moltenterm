// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// A project's adapter steps (FR-MC-018): the project-specific actions its pipeline declares under `steps`, each shown in
// the section it names, run through the trust rule, with its last run's state and last lines.

import { cn, fireAndForget } from "@/util/util";
import { createContext, useContext, useState } from "react";
import { useT } from "../i18n/i18n";
import { MoltenButton } from "../suite/button";
import { ago } from "../time-format";
import { useConfirmedDeploy } from "./deploy-menu";
import { deployRevision, deployTarget } from "./deploy-model";
import { missionCancel, missionClose } from "./mission-client";
import { failureReason, logTail, MissionGit, PipelineDef, RunLogMode, RunRecord, runStale } from "./mission-model";
import { RunStateBadge, useRunLog, useStartRun } from "./runs-view";

// must match PipelineSections in pkg/molten/pipeline.go
export type PipelineSection = "timeline" | "cilocal" | "ciremote" | "cd";

// How a step's log is read: wavesrv's in the app, invented lines in the preview server and the tests.
export type StepLogReader = (run: RunRecord) => string;

const StepLogContext = createContext<StepLogReader>(useRunLog);

export const StepLogProvider = StepLogContext.Provider;

// The step's last lines, or the whole log, in a sunk area with no frame: the block around it is the frame (#2753).
// RunLogArea draws the same for the band's rows, but run-row stays out of the entry bundle this file is part of.
function StepLog({ run, full }: { run: RunRecord; full: boolean }) {
    const useLog = useContext(StepLogContext);
    const lines = logTail(useLog(run), full ? 2000 : 6);
    if (lines.length === 0) {
        return null;
    }
    return (
        <pre
            className={cn(
                "overflow-auto rounded-4 bg-[color-mix(in_srgb,var(--mt-sink)_40%,transparent)] px-3 py-2 font-mono text-11 leading-relaxed break-all whitespace-pre-wrap text-secondary",
                full ? "max-h-[50vh]" : "max-h-32"
            )}
            data-testid="adapter-step-log"
        >
            {lines.join("\n")}
        </pre>
    );
}

// Why the step failed (#2756), in its own last words, the whole line in the tip; its log says the rest. A failure left
// alone long ago keeps its reason, quieter.
function StepReason({ run, stale }: { run: RunRecord; stale: boolean }) {
    const t = useT();
    const useLog = useContext(StepLogContext);
    const reason = failureReason(useLog(run));
    const text = reason || (run.exit != null ? t("mc.run.endedWithCode", { code: run.exit }) : t("mc.run.noOutput"));
    return (
        <span
            className={cn("min-w-0 truncate text-12", stale ? "text-danger/75" : "text-danger")}
            data-tip={text}
            data-testid="adapter-step-reason"
        >
            {text}
        </span>
    );
}

function lastRun(runs: RunRecord[], stepId: string): RunRecord {
    return (runs ?? []).find((r) => r.kind === "step" && r.stepid === stepId) ?? null;
}

function StepRow({
    step,
    last,
    runs,
    busy,
    onRun,
}: {
    step: { id: string; title: string; description?: string };
    last: RunRecord;
    runs: RunRecord[];
    busy: boolean;
    onRun: () => void;
}) {
    const t = useT();
    const [logMode, setLogMode] = useState<RunLogMode>("auto");
    const running = last?.state === "running";
    const full = logMode === "full";
    const failed = last != null && !running && last.state !== "success" && last.state !== "cancelled";
    // The log area opens on a click, and by itself while the step runs; a failure says why in one line instead.
    const showLog = last != null && (full || (logMode === "auto" && running));
    const showReason = failed && !full && logMode !== "hidden" && !last.closed;
    const when = last ? ago(last.startedat) : "";
    const hide = () => {
        setLogMode("hidden");
        if (last.state !== "running") {
            fireAndForget(() => missionClose(last.dir, last.id));
        }
    };
    const logButtons = last ? (
        <>
            <MoltenButton
                variant="secondary"
                type="button"
                className="px-2 py-1"
                onClick={() => setLogMode(full ? "hidden" : "full")}
            >
                {full ? t("mc.run.less") : t("mc.run.log")}
            </MoltenButton>
            {showLog && !full ? (
                <MoltenButton variant="secondary" type="button" className="px-2 py-1" onClick={hide}>
                    {t("mc.run.hide")}
                </MoltenButton>
            ) : null}
        </>
    ) : null;
    const runButton = running ? (
        <MoltenButton
            variant="secondary"
            type="button"
            className="px-2 py-1"
            onClick={() => fireAndForget(() => missionCancel(last.dir, last.id))}
        >
            {t("common.cancel")}
        </MoltenButton>
    ) : (
        <MoltenButton variant="primary" type="button" disabled={busy} onClick={onRun} className="px-2 py-1">
            {t("mc.run.run")}
        </MoltenButton>
    );
    return (
        <div
            className="flex flex-col gap-1.5 border-b border-border py-2.5 first:pt-0 last:border-b-0 last:pb-0"
            data-testid={`adapter-step-${step.id}`}
        >
            <div className="flex min-w-0 flex-col gap-0.5">
                <div className="flex min-w-0 items-center gap-2">
                    <span className="min-w-0 flex-1 truncate text-13 text-primary" data-tip={step.title}>
                        {step.title}
                    </span>
                    {last ? <RunStateBadge state={last.state} /> : null}
                </div>
                {step.description ? (
                    <span
                        className="line-clamp-2 min-w-0 text-12 text-secondary"
                        data-tip={step.description}
                        data-testid="adapter-step-description"
                    >
                        {step.description}
                    </span>
                ) : null}
                {showReason ? <StepReason run={last} stale={runStale(last, runs, Date.now())} /> : null}
            </div>
            <div className="flex min-w-0 flex-wrap items-center justify-end gap-1.5">
                <span className="min-w-0 flex-1 basis-16 truncate text-12 text-muted">
                    {last ? when : t("mc.run.notRunYet")}
                </span>
                {logButtons}
                {runButton}
            </div>
            {showLog ? <StepLog run={last} full={full} /> : null}
        </div>
    );
}

export function AdapterSteps({
    dir,
    projectName,
    pipeline,
    runs,
    section,
    git,
}: {
    dir: string;
    projectName: string;
    pipeline: PipelineDef;
    runs: RunRecord[];
    section: PipelineSection;
    // What a deploy takes, named when a step's environment asks first (#559).
    git?: MissionGit;
}) {
    const { start, prompt, error, clearError } = useStartRun(dir, projectName);
    const { deploy, dialog } = useConfirmedDeploy(deployRevision(git), (stepId) => start("step", stepId));
    const steps = (pipeline?.steps ?? []).filter((s) => s.section === section);
    if (steps.length === 0) {
        return null;
    }
    const anyRunning = (runs ?? []).some((r) => r.kind === "step" && r.state === "running");
    return (
        <section className="flex flex-col gap-2">
            <div className="overflow-hidden">
                {steps.map((step) => (
                    <StepRow
                        key={`${step.id}:${lastRun(runs, step.id)?.id ?? ""}`}
                        step={step}
                        last={lastRun(runs, step.id)}
                        runs={runs}
                        busy={anyRunning}
                        onRun={() => deploy(deployTarget(step, runs))}
                    />
                ))}
            </div>
            {error ? (
                <MoltenButton variant="link" type="button" onClick={clearError} className="text-left text-danger">
                    {error}
                </MoltenButton>
            ) : null}
            {prompt}
            {dialog}
        </section>
    );
}
