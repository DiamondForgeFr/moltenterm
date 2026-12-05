// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// A failed release step's ways out (#945, FR-MC-016), as the Reviews' failed CI has them (reviews-ci-actions.tsx):
// Rerun failed jobs (the GitHub runs the step names, after a confirmation in the card), Analyze and resolve (a work
// agent out of sight, under the release's rules, that reports by notification) and Investigate together (a tab, shown,
// with the failing logs beside an agent primed with the failure). Nothing starts before the developer's click.

import { fireAndForget } from "@/util/util";
import { useEffect, useMemo, useState } from "react";
import { AgentStartConfirm } from "../agent-start/agent-start-confirm";
import { mayStart, StartPrompt } from "../agent-start/agent-start-model";
import { useT } from "../i18n/i18n";
import { serverErrorText, serverText } from "../i18n/server-text";
import type { AgentMode, ReviewRestartResult } from "../review/review-client";
import { MoltenButton } from "../suite/button";
import { DominoLoader } from "../suite/suite";
import { useCardLock } from "./pending-action";
import type { FailedRun, Phase } from "./release-run";

export type ReleaseResolveActions = {
    rerunRuns: (runs: FailedRun[]) => Promise<void>;
    resolve: (phase: Phase, mode: AgentMode) => Promise<{ result: ReviewRestartResult; tab: string }>;
};

type Busy = "" | "rerun" | AgentMode;

const LockPrefix = "resolve:";

type Translate = (key: string, vars?: Record<string, string | number>) => string;

// What the card says after a click, worded at render: the interface language can change while it shows.
type Said = { word: (t: Translate) => { text: string; error: boolean } };

// resolveText: what the card says once wavesrv answered a start.
export function resolveText(
    t: Translate,
    result: ReviewRestartResult,
    mode: AgentMode,
    step: string,
    tab: string
): { text: string; error: boolean } {
    const name = result?.agentname || t("agentChoice.yourAgent");
    if (result?.status === "started") {
        return mode === "together"
            ? { text: t("mc.releaseRun.resolve.startedTogether", { name, tab }), error: false }
            : { text: t("mc.releaseRun.resolve.started", { name, step }), error: false };
    }
    const message = serverText(result?.messagetext, result?.message ?? "");
    return { text: t("mc.releaseRun.resolve.failed", { message }), error: true };
}

export function ReleaseFailureActions({ phase, actions }: { phase: Phase; actions: ReleaseResolveActions }) {
    const t = useT();
    // The release card's lock (#952): while one of these starts, no action of the card can be clicked.
    const lock = useCardLock();
    const busy: Busy = lock.pending.startsWith(LockPrefix) ? (lock.pending.slice(LockPrefix.length) as Busy) : "";
    const locked = lock.pending !== "";
    const [confirming, setConfirming] = useState(false);
    const [said, setSaid] = useState<Said>(null);
    // Past what this computer takes, the agent's start asks first (#2770): Start anyway starts it as the click would have.
    const startPrompt = useMemo(() => new StartPrompt(), []);
    useEffect(() => () => startPrompt.answer(false), [startPrompt]);
    const failure = phase.failure;
    if (phase.status !== "failed" || failure == null) {
        return null;
    }
    const runs = failure.runs ?? [];
    const names = runs.map((r) => r.name).join(", ");
    // The build's own action already reruns the release workflow's failed jobs.
    const rerunnable = runs.length > 0 && phase.action?.kind !== "rerun";
    const worded = said?.word(t);
    const rerun = () =>
        fireAndForget(async () => {
            try {
                await lock.run(LockPrefix + "rerun", async () => {
                    setSaid(null);
                    await actions.rerunRuns(runs);
                    setConfirming(false);
                    setSaid({
                        word: (tt) => ({ text: tt("mc.releaseRun.resolve.rerunStarted", { names }), error: false }),
                    });
                });
            } catch (e) {
                setSaid({ word: () => ({ text: serverErrorText(e), error: true }) });
            }
        });
    const start = (mode: AgentMode) =>
        fireAndForget(async () => {
            if (!(await mayStart(startPrompt))) {
                return;
            }
            try {
                await lock.run(LockPrefix + mode, async () => {
                    setSaid(null);
                    setConfirming(false);
                    const { result, tab } = await actions.resolve(phase, mode);
                    setSaid({ word: (tt) => resolveText(tt, result, mode, failure.step, tab) });
                });
            } catch (e) {
                setSaid({
                    word: (tt) => ({
                        text: tt("mc.releaseRun.resolve.failed", { message: serverErrorText(e) }),
                        error: true,
                    }),
                });
            }
        });
    return (
        <div className="mt-3 flex flex-col gap-2" data-testid="release-run-resolve">
            <div className="flex flex-wrap justify-end gap-2">
                {rerunnable ? (
                    <MoltenButton
                        variant="secondary"
                        type="button"
                        className="flex shrink-0 items-center gap-1.5 px-2 py-1"
                        disabled={locked}
                        aria-expanded={confirming}
                        data-tip={t("mc.releaseRun.resolve.rerunTitle", { names })}
                        onClick={() => setConfirming(true)}
                        data-testid="release-run-rerun-failed"
                    >
                        {busy === "rerun" ? <DominoLoader /> : <i className="fa fa-solid fa-rotate-right text-11" />}
                        {busy === "rerun" ? t("mc.releaseRun.resolve.rerunning") : t("mc.releaseRun.resolve.rerun")}
                    </MoltenButton>
                ) : null}
                <MoltenButton
                    variant="secondary"
                    type="button"
                    className="flex shrink-0 items-center gap-1.5 px-2 py-1"
                    disabled={locked}
                    data-tip={t("mc.releaseRun.resolve.analyzeTitle", { step: failure.step })}
                    onClick={() => start("background")}
                    data-testid="release-run-analyze"
                >
                    {busy === "background" ? (
                        <DominoLoader />
                    ) : (
                        <i className="fa fa-solid fa-screwdriver-wrench text-11" />
                    )}
                    {busy === "background" ? t("mc.releaseRun.resolve.asking") : t("mc.releaseRun.resolve.analyze")}
                </MoltenButton>
                <MoltenButton
                    variant="secondary"
                    type="button"
                    className="flex shrink-0 items-center gap-1.5 px-2 py-1"
                    disabled={locked}
                    data-tip={t("mc.releaseRun.resolve.togetherTitle", { step: failure.step })}
                    onClick={() => start("together")}
                    data-testid="release-run-together"
                >
                    {busy === "together" ? <DominoLoader /> : <i className="fa fa-solid fa-terminal text-11" />}
                    {busy === "together" ? t("mc.releaseRun.resolve.asking") : t("mc.releaseRun.resolve.together")}
                </MoltenButton>
            </div>
            <AgentStartConfirm prompt={startPrompt} />
            {confirming ? (
                <div
                    className="flex flex-wrap items-center gap-2 py-1.5 text-12 text-secondary"
                    role="status"
                    data-testid="release-run-rerun-confirm"
                >
                    <span className="min-w-0 flex-1">{t("mc.releaseRun.resolve.rerunConfirm", { names })}</span>
                    <MoltenButton
                        variant="secondary"
                        type="button"
                        className="px-2 py-1"
                        disabled={locked}
                        onClick={() => setConfirming(false)}
                    >
                        {t("common.cancel")}
                    </MoltenButton>
                    <MoltenButton
                        variant="primary"
                        type="button"
                        className="flex items-center gap-1.5 px-2.5 py-1"
                        disabled={locked}
                        aria-busy={busy === "rerun"}
                        onClick={rerun}
                        data-testid="release-run-rerun-yes"
                    >
                        {busy === "rerun" ? <DominoLoader /> : null}
                        {busy === "rerun" ? t("mc.releaseRun.resolve.rerunning") : t("mc.releaseRun.resolve.rerunYes")}
                    </MoltenButton>
                </div>
            ) : null}
            {worded ? (
                <p
                    className={worded.error ? "text-right text-12 text-danger" : "text-right text-12 text-secondary"}
                    role={worded.error ? "alert" : "status"}
                    data-testid="release-run-resolve-said"
                >
                    {worded.text}
                </p>
            ) : null}
        </div>
    );
}
