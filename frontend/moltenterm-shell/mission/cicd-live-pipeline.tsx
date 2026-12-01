// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The Pipeline block of the CI/CD panel's "En direct" tab (#2696, epic #2693, mockup v5): the project's pipeline as one suite
// block, its activity said in the pill on its line, and under the line what runs on this computer and on GitHub, what waits
// and what ended lately. Everything is composed from the suite's kit (SectionBlock, GroupHeader band, RunRow, StepTimeline,
// EmptyLine); nothing here draws a mark, a band or a bar. The data comes in as props and the commands through
// CicdLiveEnv, so the preview server and the tests draw the block without wavesrv.
//
// The block's line has room for the pipeline's actions (#2697): `actions` is the bar's content (BarTools), and while the
// developer has them unfolded (`actionsOpen`) their section is `actionsSection`, above the runs, and the runs take an EN
// COURS band back, since they no longer sit right under the line.

import { fireAndForget } from "@/util/util";
import {
    Cloud,
    ExternalLink,
    GitPullRequest,
    Laptop,
    Moon,
    RotateCcw,
    Square,
    Ticket,
    Workflow,
    X,
} from "lucide-react";
import { createContext, ReactNode, useContext, useState } from "react";
import { useT } from "../i18n/i18n";
import { serverErrorText } from "../i18n/server-text";
import { BlockTag } from "../settings/settings-scope";
import { StateMark } from "../state-mark";
import { MoltenButton } from "../suite/button";
import { EmptyLine } from "../suite/empty-line";
import { GroupHeader } from "../suite/group-header";
import { Callout, Tag } from "../suite/labels";
import { BlockRows, DominoLoader, LoadingState, SectionBlock } from "../suite/suite";
import { ago } from "../time-format";
import type { CicdLive, CicdRun } from "./cicd-live-client";
import type { CicdRunLog } from "./cicd-live-log";
import {
    cicdBandRow,
    CicdCompactRow,
    cicdCompactRow,
    cicdEmptyText,
    cicdIsGoing,
    cicdIsRed,
    cicdLiveView,
    CicdPill,
    cicdPillTip,
    cicdRunLink,
    cicdStepsTitle,
} from "./cicd-live-model";
import { usePendingLock } from "./pending-action";
import { LogToggle, RowMark, RunLogArea, RunRow, RunSteps, RunUnfolded } from "./run-row";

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

// The column a run row's text stands on, after its state mark (px): the band heads put their name on it too.
const RunInset = 38;

// What the pipeline is doing, in the block's count pill: the runs going in the running heat, a red run held in the failed
// one, waiting runs alone in the waiting one, else at rest in the quiet text. The heat scale's slots and the muted text
// only. The pill gives way below 40 rem of the panel: the bar's tools carry each action's state and the chip keeps its room.
function ActivityPill({ pill, now }: { pill: CicdPill; now: number }) {
    const t = useT();
    return (
        <BlockTag
            data-tip={cicdPillTip(pill)}
            data-testid="cicd-live-activity"
            data-kind={pill.kind}
            className="hidden @min-[40rem]:inline-flex"
        >
            {pill.kind === "rest" ? (
                <>
                    <Moon className={`${Icon} text-muted`} aria-hidden />
                    <span className="text-muted">{t("mc.cicd.live.pill.rest")}</span>
                    {pill.lastendat > 0 ? (
                        <span className="text-muted">
                            {t("mc.cicd.live.pill.restSince", { ago: ago(pill.lastendat, now, "compact") })}
                        </span>
                    ) : null}
                </>
            ) : pill.kind === "waiting" ? (
                <>
                    <StateMark kind="waiting" />
                    <span className="tabular-nums text-[var(--df-state-waiting)]">
                        {t("mc.cicd.live.pill.waiting", { count: pill.queued })}
                    </span>
                </>
            ) : (
                <>
                    {pill.running > 0 ? (
                        <>
                            <RowMark tone="working" />
                            <span className="tabular-nums text-[var(--df-state-running)]">
                                {t("mc.cicd.live.pill.running", { count: pill.running })}
                            </span>
                        </>
                    ) : null}
                    {pill.running > 0 && pill.failed > 0 ? <span className="text-muted">·</span> : null}
                    {pill.failed > 0 ? (
                        <>
                            <StateMark kind="blocked" />
                            <span className="tabular-nums text-[var(--df-state-blocked-text)]">
                                {t("mc.cicd.live.pill.failed", { count: pill.failed })}
                            </span>
                        </>
                    ) : null}
                </>
            )}
        </BlockTag>
    );
}

// The log of an unfolded run: this computer's runs as they go, a GitHub run's once it ended; while a GitHub job runs the
// row says when its log will be there.
function RunLog({ run, bare }: { run: CicdRun; bare?: boolean }) {
    const t = useT();
    const log = useCicdEnv().useLog(run);
    if (!log.shown) {
        return (
            <p className="text-12 text-muted" data-testid="cicd-live-no-log">
                {t("mc.cicd.live.noLog")}
            </p>
        );
    }
    return <RunLogArea log={log.text} testId="cicd-live-log" bare={bare} />;
}

function PlaceTag({ place }: { place: CicdRun["place"] }) {
    const t = useT();
    return (
        <Tag icon={place === "local" ? Laptop : Cloud}>
            {place === "local" ? t("mc.cicd.live.here") : t("mc.cicd.live.github")}
        </Tag>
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
    return (
        <RunRow
            row={row}
            now={now}
            testId="cicd-live-run"
            stepsUnfolded={open && hasSteps}
            phasesLabel={t("mc.run.steps.label", { name: row.name })}
            actions={
                <>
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
                error ? (
                    <p className="mt-2 mr-4 text-right text-12 text-danger" role="alert">
                        {error}
                    </p>
                ) : null
            }
        >
            {open ? (
                <RunUnfolded
                    steps={hasSteps ? <RunSteps row={row} title={cicdStepsTitle(run)} /> : null}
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
            place={<PlaceTag place={line.place} />}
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

export type CicdPipelineProps = {
    // The live answer, null until the first one.
    live: CicdLive;
    now: number;
    // The repository's address, to link a run's ticket.
    github: string;
    // The bar of the block's line (#2697): the pipeline's actions as BarTools, which the block fits to its line.
    actions?: ReactNode;
    // The actions are unfolded: `actionsSection` stands above the runs, which take an EN COURS band back.
    actionsOpen?: boolean;
    actionsSection?: ReactNode;
    // Run ids unfolded at first (the preview and the tests); the developer opens the others with Journal.
    unfolded?: readonly string[];
};

export function CicdPipeline({ live, now, github, actions, actionsOpen, actionsSection, unfolded }: CicdPipelineProps) {
    const t = useT();
    const env = useCicdEnv();
    const view = cicdLiveView(live);
    const bandFirst = actionsOpen && actionsSection == null;
    return (
        <SectionBlock
            title={t("mc.cicd.live.title")}
            icon={Workflow}
            count={live == null ? null : <ActivityPill pill={view.pill} now={now} />}
            actions={actions}
            data-testid="cicd-live-pipeline"
        >
            {live == null ? (
                <LoadingState height={132} testId="cicd-live-loading" />
            ) : (
                <>
                    {actionsOpen ? actionsSection : null}
                    {actionsOpen ? (
                        <GroupHeader
                            form="band"
                            title={t("mc.cicd.live.band.running")}
                            count={view.runs.length}
                            inset={RunInset}
                            first={bandFirst}
                            data-testid="cicd-live-band-running"
                        />
                    ) : null}
                    {view.empty ? (
                        <BlockRows>
                            <EmptyLine pad="block" loose data-testid="cicd-live-empty">
                                <span className="block text-secondary">{cicdEmptyText(view)}</span>
                                {actions != null ? (
                                    <span className="block text-muted">{t("mc.cicd.live.emptyHint")}</span>
                                ) : null}
                            </EmptyLine>
                        </BlockRows>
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
                    {view.queued.length > 0 ? (
                        <>
                            <GroupHeader
                                form="band"
                                title={t("mc.cicd.live.band.waiting")}
                                count={view.queued.length}
                                inset={RunInset}
                                data-testid="cicd-live-band-waiting"
                            />
                            <BlockRows>
                                {view.queued.map((run) => (
                                    <CompactLine key={run.id} line={cicdCompactRow(run, now)} now={now} />
                                ))}
                            </BlockRows>
                        </>
                    ) : null}
                    {view.recent.length > 0 ? (
                        <>
                            <GroupHeader
                                form="band"
                                title={t("mc.cicd.live.band.recent")}
                                count={view.recent.length}
                                inset={RunInset}
                                actions={
                                    <MoltenButton
                                        variant="link"
                                        type="button"
                                        onClick={() => env.showHistory()}
                                        data-testid="cicd-live-history"
                                    >
                                        {t("mc.cicd.live.band.history")}
                                    </MoltenButton>
                                }
                                data-testid="cicd-live-band-recent"
                            />
                            <BlockRows>
                                {view.recent.map((run) => (
                                    <CompactLine key={run.id} line={cicdCompactRow(run, now)} now={now} />
                                ))}
                            </BlockRows>
                        </>
                    ) : null}
                </>
            )}
        </SectionBlock>
    );
}
