// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The live blocks of the CI/CD panel's "En direct" tab (#2696, #2747, epic #2693): what runs now (EN COURS), what waits (EN
// ATTENTE, only while something does) and what ended lately (TERMINÉS RÉCEMMENT), each one the Integration panel's section
// (ReviewsSection: brass tile, folding chip, count, summary line, its own action on the line), and the host's Actions block
// last. Everything is composed from the suite's kit (RunRow, StepTimeline, BlockEmpty, BarTool); nothing here draws a mark, a
// band, a bar or a block of its own. The data comes in as props, the folds through `folds` and the commands through
// CicdLiveEnv, so the preview server and the tests draw the blocks without wavesrv.

import { fireAndForget } from "@/util/util";
import { CircleCheckBig, ExternalLink, GitPullRequest, History, RotateCcw, Square, Ticket, X } from "lucide-react";
import { createContext, ReactNode, useContext, useState } from "react";
import { useT, useTCount } from "../i18n/i18n";
import { serverErrorText } from "../i18n/server-text";
import { ReviewsSection } from "../reviews/reviews-section";
import { StateMark } from "../state-mark";
import { BarTool } from "../suite/bar-tool";
import { MoltenButton } from "../suite/button";
import { BlockEmpty } from "../suite/empty-line";
import { Callout } from "../suite/labels";
import { BlockRows, DominoLoader, LoadingState, type SuiteIcon } from "../suite/suite";
import { suiteIcon } from "../suite/suite-icons";
import type { CicdLive, CicdRun } from "./cicd-live-client";
import type { CicdLiveBlockId, CicdLiveFoldState } from "./cicd-live-folds";
import type { CicdRunLog } from "./cicd-live-log";
import {
    cicdBandRow,
    CicdCompactRow,
    cicdCompactRow,
    cicdEmptyText,
    cicdIsGoing,
    cicdIsRed,
    cicdLiveView,
    cicdRecentSummary,
    cicdRunLink,
    cicdRunningSummary,
    cicdStepsTitle,
    cicdWaitingSummary,
} from "./cicd-live-model";
import { RemoteRunLink, RunPlaceTags, RunWhyLines } from "./cicd-where";
import { failedRemotePage, failedRemoteRunner, placeName, runIsMixed, waitsForRemote } from "./cicd-where-model";
import { usePendingLock } from "./pending-action";
import { LogToggle, RowInsetClass, RunLogArea, RunRow, RunSteps, RunUnfolded } from "./run-row";

// What the block asks of its host: the commands a row can start and the log it reads. useLog is called while a row is
// rendered, so it is a hook.
export type CicdLiveEnv = {
    useLog: (run: CicdRun) => CicdRunLog;
    cancel: (run: CicdRun) => Promise<void>;
    dismiss: (run: CicdRun) => Promise<void>;
    rerunFailed: (run: CicdRun) => Promise<void>;
    open: (url: string) => void;
    followRelease: () => void;
    showHistory: () => void;
};

const CicdLiveEnvContext = createContext<CicdLiveEnv>(null);

export const CicdLiveEnvProvider = CicdLiveEnvContext.Provider;

function useCicdEnv(): CicdLiveEnv {
    return useContext(CicdLiveEnvContext);
}

const Icon = "size-3.5 shrink-0";
const ActionLayout = "inline-flex items-center gap-1.5 rounded-4";

// The log of an unfolded run: this computer's runs as they go, a GitHub run's once it ended; while a GitHub job runs the
// row says when its log will be there.
function RunLog({ run, bare }: { run: CicdRun; bare?: boolean }) {
    const t = useT();
    const env = useCicdEnv();
    const log = env.useLog(run);
    if (!log.shown) {
        return (
            <p className="text-12 text-muted" data-testid="cicd-live-no-log">
                {t("mc.cicd.live.noLog")}
            </p>
        );
    }
    const step = log.job ? run.steps?.find((s) => s.id === log.job) : undefined;
    return (
        <RunLogArea
            log={log.text}
            testId="cicd-live-log"
            bare={bare}
            more={step ? <RemoteRunLink step={step} open={env.open} /> : undefined}
        />
    );
}

// A run that goes, or a red one held: its row, with its steps and its log unfolded under it.
function RunningRow({
    run,
    now,
    github,
    open: initiallyOpen,
}: {
    run: CicdRun;
    now: number;
    github: string;
    open: boolean;
}) {
    const t = useT();
    const env = useCicdEnv();
    const [open, setOpen] = useState(initiallyOpen);
    // A cancel holds until the run reads stopped: the process takes a moment to end.
    const lock = usePendingLock(run.state);
    const [error, setError] = useState<string>(null);
    const locked = lock.pending !== "";
    const act = (key: string, fn: () => Promise<void>, holds?: boolean) =>
        fireAndForget(async () => {
            setError(null);
            try {
                await lock.run(key, async () => {
                    await fn();
                    return holds;
                });
            } catch (e) {
                setError(serverErrorText(e));
            }
        });
    const row = cicdBandRow(run, now);
    const link = cicdRunLink(run, github);
    const red = cicdIsRed(run);
    const hasSteps = row.phases.length > 0;
    const mixed = runIsMixed(run);
    const remotePage = red ? failedRemotePage(run) : "";
    return (
        <RunRow
            row={row}
            now={now}
            testId="cicd-live-run"
            place={mixed ? undefined : <RunPlaceTags run={run} />}
            places={mixed ? <RunPlaceTags run={run} /> : undefined}
            stepsUnfolded={open && hasSteps}
            phasesLabel={t("mc.run.steps.label", { name: row.name })}
            actions={
                <>
                    {remotePage ? (
                        <MoltenButton
                            variant="secondary"
                            type="button"
                            className={ActionLayout}
                            data-tip={t("mc.cicd.live.action.remoteLogTip", {
                                place: placeName(failedRemoteRunner(run)),
                            })}
                            onClick={() => env.open(remotePage)}
                            data-testid="cicd-live-remote-log"
                        >
                            <ExternalLink className={Icon} aria-hidden />
                            {t("mc.cicd.live.action.remoteLog")}
                        </MoltenButton>
                    ) : null}
                    {red && run.rerun ? (
                        <MoltenButton
                            variant="secondary"
                            type="button"
                            className={ActionLayout}
                            disabled={locked}
                            aria-busy={lock.pending === "rerun"}
                            data-tip={t("mc.cicd.live.action.rerunFailedTip")}
                            onClick={() => act("rerun", () => env.rerunFailed(run))}
                            data-testid="cicd-live-rerun"
                        >
                            <RotateCcw className={Icon} aria-hidden />
                            {t("mc.cicd.live.action.rerunFailed")}
                        </MoltenButton>
                    ) : null}
                    {link ? (
                        <MoltenButton
                            variant="secondary"
                            type="button"
                            className={ActionLayout}
                            data-tip={t(
                                link.kind === "pr" ? "mc.cicd.live.action.prTip" : "mc.cicd.live.action.ticketTip",
                                {
                                    number: link.number,
                                }
                            )}
                            onClick={() => env.open(link.url)}
                            data-testid="cicd-live-link"
                        >
                            {link.kind === "pr" ? (
                                <GitPullRequest className={Icon} aria-hidden />
                            ) : (
                                <Ticket className={Icon} aria-hidden />
                            )}
                            {t(link.kind === "pr" ? "mc.cicd.live.action.pr" : "mc.cicd.live.action.ticket", {
                                number: link.number,
                            })}
                        </MoltenButton>
                    ) : null}
                    {run.source === "release" ? (
                        <MoltenButton
                            variant="secondary"
                            type="button"
                            className={ActionLayout}
                            data-tip={t("mc.cicd.live.action.followReleaseTip")}
                            onClick={() => env.followRelease()}
                            data-testid="cicd-live-follow-release"
                        >
                            {t("mc.cicd.live.action.followRelease")}
                        </MoltenButton>
                    ) : null}
                    <LogToggle open={open} onToggle={() => setOpen(!open)} />
                    {run.cancel && run.source !== "release" ? (
                        <MoltenButton
                            variant="secondary"
                            type="button"
                            className={ActionLayout}
                            disabled={locked}
                            aria-busy={lock.pending === "cancel"}
                            onClick={() => act("cancel", () => env.cancel(run), true)}
                            data-testid="cicd-live-cancel"
                        >
                            {lock.pending === "cancel" ? <DominoLoader /> : <Square className={Icon} aria-hidden />}
                            {lock.pending === "cancel" ? t("mc.run.cancelling") : t("common.cancel")}
                        </MoltenButton>
                    ) : null}
                    {run.pinned ? (
                        <MoltenButton
                            variant="icon"
                            type="button"
                            disabled={locked}
                            aria-label={t("mc.cicd.live.action.dismiss")}
                            data-tip={t("mc.cicd.live.action.dismissTip")}
                            onClick={() => act("dismiss", () => env.dismiss(run))}
                            data-testid="cicd-live-dismiss"
                        >
                            <X className={Icon} aria-hidden />
                        </MoltenButton>
                    ) : run.place === "github" && run.url ? (
                        <MoltenButton
                            variant="icon"
                            type="button"
                            aria-label={t("mc.cicd.live.action.openGithub")}
                            data-tip={t("mc.cicd.live.action.openGithub")}
                            onClick={() => env.open(run.url)}
                            data-testid="cicd-live-open-github"
                        >
                            <ExternalLink className={Icon} aria-hidden />
                        </MoltenButton>
                    ) : null}
                </>
            }
            extra={
                <>
                    <RunWhyLines run={run} className={RowInsetClass} />
                    {error ? (
                        <p className="mt-2 mr-4 text-right text-12 text-danger" role="alert">
                            {error}
                        </p>
                    ) : null}
                </>
            }
        >
            {open ? (
                <RunUnfolded
                    steps={
                        hasSteps ? (
                            <RunSteps
                                row={row}
                                title={cicdStepsTitle(run)}
                                hold={
                                    waitsForRemote(run)
                                        ? t("mc.cicd.live.step.waitingRemote", { place: placeName() })
                                        : undefined
                                }
                            />
                        ) : null
                    }
                    log={<RunLog run={run} bare={hasSteps} />}
                />
            ) : null}
        </RunRow>
    );
}

// A run that waits or ended, on one line: the log opens under it with Journal, a waiting GitHub run opens on GitHub.
function CompactLine({ line, now }: { line: CicdCompactRow; now: number }) {
    const t = useT();
    const env = useCicdEnv();
    const [open, setOpen] = useState(false);
    const waiting = cicdIsGoing(line.run);
    return (
        <RunRow
            row={line.row}
            now={now}
            density="compact"
            phasesLabel=""
            testId={waiting ? "cicd-live-waiting" : "cicd-live-recent"}
            mark={<StateMark kind={line.mark} />}
            place={<RunPlaceTags run={line.run} />}
            timeText={line.timeText}
            age={line.age}
            actions={
                waiting ? (
                    line.run.url ? (
                        <MoltenButton variant="ghost" size="sm" type="button" onClick={() => env.open(line.run.url)}>
                            {t("mc.cicd.live.action.github")}
                        </MoltenButton>
                    ) : null
                ) : (
                    <MoltenButton
                        variant="ghost"
                        size="sm"
                        type="button"
                        aria-expanded={open}
                        onClick={() => setOpen(!open)}
                        data-testid="cicd-live-recent-log"
                    >
                        {t("mc.run.log")}
                    </MoltenButton>
                )
            }
        >
            {open ? <RunLog run={line.run} /> : null}
        </RunRow>
    );
}

const AllOpen: CicdLiveFoldState = { isOpen: () => true, onToggle: () => {} };

// The three live blocks fold by their chip, the way Integration's sections do: `folds` says which are open and keeps the
// developer's click. A folded block that has a run going shows the dominoes beside its count.
function LiveBlock({
    id,
    title,
    icon,
    count,
    summary,
    folds,
    working,
    actions,
    children,
}: {
    id: CicdLiveBlockId;
    title: string;
    icon: SuiteIcon;
    count?: number;
    summary?: string;
    folds: CicdLiveFoldState;
    working?: string;
    actions?: ReactNode;
    children: ReactNode;
}) {
    const open = folds.isOpen(id);
    return (
        <ReviewsSection
            icon={icon}
            title={title}
            count={count}
            summary={summary}
            open={open}
            onToggle={() => folds.onToggle(id, !open)}
            testId={`cicd-live-block-${id}-toggle`}
            working={working}
            actions={actions}
            data-testid={`cicd-live-block-${id}`}
        >
            {open ? children : null}
        </ReviewsSection>
    );
}

export type CicdLiveBlocksProps = {
    // The live answer, null until the first one.
    live: CicdLive;
    now: number;
    // The repository's address, to link a run's ticket.
    github: string;
    // The Actions block, drawn by the host (it knows the plan) and shown last, after the live blocks.
    actions?: ReactNode;
    // Run ids unfolded at first (the preview and the tests); the developer opens the others with Journal.
    unfolded?: readonly string[];
    // Which blocks are open: every one while the host gives none.
    folds?: CicdLiveFoldState;
};

export function CicdLiveBlocks({ live, now, github, actions, unfolded, folds = AllOpen }: CicdLiveBlocksProps) {
    const t = useT();
    const tCount = useTCount();
    const env = useCicdEnv();
    const view = cicdLiveView(live);
    const words = { t, tc: tCount };
    if (live == null) {
        return (
            <div className="flex flex-col">
                <LiveBlock id="running" title={t("mc.cicd.live.band.running")} icon={suiteIcon("ci")} folds={folds}>
                    <LoadingState height={132} testId="cicd-live-loading" />
                </LiveBlock>
            </div>
        );
    }
    return (
        <div className="flex flex-col" data-testid="cicd-live-blocks">
            <LiveBlock
                id="running"
                title={t("mc.cicd.live.band.running")}
                icon={suiteIcon("ci")}
                count={view.runs.length > 0 ? view.runs.length : undefined}
                summary={cicdRunningSummary(words, view, now)}
                folds={folds}
                working={view.runs.some((run) => run.state === "running") ? t("mc.cicd.live.working") : undefined}
            >
                {view.empty ? (
                    <BlockEmpty data-testid="cicd-live-empty">
                        <span className="block text-secondary">{cicdEmptyText(view)}</span>
                        {actions != null ? (
                            <span className="block text-muted">{t("mc.cicd.live.emptyHint")}</span>
                        ) : null}
                    </BlockEmpty>
                ) : (
                    <BlockRows data-testid="cicd-live-runs">
                        {view.runs.map((run) => (
                            <RunningRow
                                key={run.id}
                                run={run}
                                now={now}
                                github={github}
                                open={unfolded?.includes(run.id) ?? false}
                            />
                        ))}
                    </BlockRows>
                )}
                {view.githubNote ? (
                    <BlockRows>
                        <div className="px-4 py-3">
                            <Callout tone="info" data-testid="cicd-live-github-note">
                                {view.githubNote}
                            </Callout>
                        </div>
                    </BlockRows>
                ) : null}
            </LiveBlock>
            {view.queued.length > 0 ? (
                <LiveBlock
                    id="waiting"
                    title={t("mc.cicd.live.band.waiting")}
                    icon={suiteIcon("schedule")}
                    count={view.queued.length}
                    summary={cicdWaitingSummary(words, view, now)}
                    folds={folds}
                >
                    <BlockRows>
                        {view.queued.map((run) => (
                            <CompactLine key={run.id} line={cicdCompactRow(run, now)} now={now} />
                        ))}
                    </BlockRows>
                </LiveBlock>
            ) : null}
            <LiveBlock
                id="recent"
                title={t("mc.cicd.live.band.recent")}
                icon={CircleCheckBig}
                count={view.recent.length > 0 ? view.recent.length : undefined}
                summary={cicdRecentSummary(words, view, now)}
                folds={folds}
                actions={
                    <BarTool
                        label={t("mc.cicd.live.band.history")}
                        icon={History}
                        text={t("mc.cicd.live.band.history")}
                        onClick={() => env.showHistory()}
                        onKeyDown={(e) => e.stopPropagation()}
                        testId="cicd-live-history"
                    />
                }
            >
                {view.recent.length === 0 ? (
                    <BlockEmpty as="p" data-testid="cicd-live-recent-empty">
                        {t("mc.cicd.live.recentEmpty")}
                    </BlockEmpty>
                ) : (
                    <BlockRows>
                        {view.recent.map((run) => (
                            <CompactLine key={run.id} line={cicdCompactRow(run, now)} now={now} />
                        ))}
                    </BlockRows>
                )}
            </LiveBlock>
            {actions}
        </div>
    );
}
