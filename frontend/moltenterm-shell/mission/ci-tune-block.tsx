// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The Tune block at the top of the CI/CD panel's Jobs tab (#2983, FR-MC-052, DS-MC-035): what to change, given what the last
// runs, the repository and this computer say. Three bands (where the jobs run, this computer's budget, this computer's
// settings), a row for each proposal with its reason, its gain and its cost, and nothing applied but by a click in the row's
// own confirmation, one proposal at a time. The words and the figures are wavesrv's (the one engine of pkg/molten/tune): the
// block shows its answer and works nothing out. A system setting is only opened, never changed.

import { cn, fireAndForget } from "@/util/util";
import { Check, ExternalLink, FileCode, Gauge, RefreshCw, TrendingDown, Undo2, X } from "lucide-react";
import { Fragment, useCallback, useRef, useState } from "react";
import { tCount, useT, type TFunction } from "../i18n/i18n";
import { serverErrorText, serverText } from "../i18n/server-text";
import { BlockTag } from "../settings/settings-scope";
import { StateMark } from "../state-mark";
import { BarTool } from "../suite/bar-tool";
import { MoltenButton } from "../suite/button";
import { GroupHeader } from "../suite/group-header";
import { Callout, Tag } from "../suite/labels";
import { BlockRows, DominoLoader, SectionBlock } from "../suite/suite";
import { openFileInPreview } from "../term-copy/term-copy";
import { ago, unit } from "../time-format";
import { projectFilePath } from "../workspace-project";
import { ciTuneApply, ciTuneOpen, ciTuneSettle } from "./ci-tune-client";
import {
    bandKey,
    openCount,
    opensSettings,
    placeKey,
    proposalsOf,
    settingValue,
    settledOf,
    shownBands,
    tooFewRuns,
    tuneKeyOf,
    TuneMinRuns,
    type TuneAction,
    type TuneBand,
    type TuneProposal,
    type TuneRead,
    type TuneResult,
    type TuneSettled,
} from "./ci-tune-model";
import { useCiTune, type CiTuneState } from "./ci-tune-state";

const IconClass = "size-3.5 shrink-0";
const PipelineFile = ".molten/project.json";

function runnerStateKey(state: string): string {
    switch (state) {
        case "online":
        case "busy":
        case "offline":
            return `mc.tune.read.runnerState.${state}`;
    }
    return "mc.tune.read.runnerState.unknown";
}

// The one line that says what was read (AC-1): the runs, the repository, the project's own machines, this computer's budget.
export function readSummary(t: TFunction, read: TuneRead): string {
    const parts = [t("mc.tune.read.runs", { runs: read.runs, span: unit(Math.max(read.days, 1), "day") })];
    switch (read.visibility) {
        case "public":
        case "private":
        case "internal":
            parts.push(t(`mc.tune.read.visibility.${read.visibility}`));
            break;
        case "":
        case undefined:
            break;
        default:
            parts.push(t("mc.tune.read.visibility.unknown"));
    }
    if (!read.runnersknown) {
        parts.push(t("mc.tune.read.runnersUnknown"));
    } else if (read.runners.length === 0) {
        parts.push(t("mc.tune.read.noRunners"));
    } else {
        const list = read.runners
            .map((r) => t("mc.tune.read.runner", { label: r.label, state: t(runnerStateKey(r.state)) }))
            .reduce((head, tail) => t("mc.tune.read.runnerJoin", { head, tail }));
        parts.push(tCount("mc.tune.read.runners", read.runners.length, { list }));
    }
    parts.push(
        t("mc.tune.read.computer", {
            slots: tCount("mc.tune.read.slots", read.slots),
            agents: tCount("mc.tune.read.agents", read.agents),
        })
    );
    return parts.join(" · ");
}

type RowLead = "ready" | "draft" | "blocked";

function Lines({ p }: { p: TuneProposal }) {
    const t = useT();
    const why = serverText(p.whytext, p.why);
    const gain = serverText(p.gaintext, p.gain);
    const cost = p.cost ? serverText(p.costtext, p.cost) : "";
    return (
        <>
            <div className="text-(length:--df-text-row) text-secondary" data-testid="tune-why">
                <span className="font-semibold text-primary">{t("mc.tune.label.why")}</span> {why}
            </div>
            <div className="text-(length:--df-text-row) text-secondary" data-testid="tune-gain">
                <span className="font-semibold text-primary">{t("mc.tune.label.gain")}</span> {gain}
            </div>
            {cost ? (
                <div className="text-(length:--df-text-row) text-secondary" data-testid="tune-cost">
                    <span className="font-semibold text-primary">{t("mc.tune.label.cost")}</span> {cost}
                </div>
            ) : null}
        </>
    );
}

// From → To, where a job goes now and where it is proposed to go, or the number a setting has and would have.
function ChangeTags({ p }: { p: TuneProposal }) {
    const t = useT();
    if (p.kind === "place") {
        const to = p.runner && p.to === "remote" ? p.runner : t(placeKey(p.to));
        return (
            <>
                <Tag>{t(placeKey(p.from))}</Tag>
                <span className="text-muted" aria-hidden>
                    →
                </span>
                <Tag>{to}</Tag>
            </>
        );
    }
    if (p.kind === "devtools" || p.kind === "indexing") {
        return p.kind === "indexing" && p.folders?.length ? <Tag>{p.folders.join(", ")}</Tag> : null;
    }
    const before = p.before ?? 0;
    const text =
        p.kind === "agents"
            ? t("mc.tune.change.agents", { before, after: t("mc.tune.change.auto") })
            : tCount(`mc.tune.change.${p.kind}`, p.after ?? 0, { before, after: p.after ?? 0 });
    return <Tag data-testid="tune-change">{text}</Tag>;
}

type RowProps = {
    // The companion's form: a tighter row, its words in one line.
    compact?: boolean;
    lead: React.ReactNode;
    title: React.ReactNode;
    meta?: React.ReactNode;
    body?: React.ReactNode;
    status?: React.ReactNode;
    actions?: React.ReactNode;
    "data-testid"?: string;
    "data-state"?: string;
};

// A flat row of the block: what it is on the left, its figure and its actions on the right, wrapping under it when the
// panel is narrow.
function TuneRow({ compact, lead, title, meta, body, status, actions, ...rest }: RowProps) {
    return (
        <div
            className={cn(
                "flex flex-wrap items-start justify-between gap-x-4 gap-y-2 px-4",
                compact ? "py-2.5" : "py-3"
            )}
            {...rest}
        >
            <div className="flex min-w-[14rem] flex-1 flex-col gap-1">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    {lead}
                    <span className="min-w-0 text-(length:--df-text-field-lg) font-semibold text-primary">{title}</span>
                    {meta}
                </div>
                {body}
            </div>
            {status != null || actions != null ? (
                <div className="ml-auto flex flex-col items-end gap-2">
                    {status}
                    {actions != null ? (
                        <div className="flex flex-wrap items-center justify-end gap-1.5">{actions}</div>
                    ) : null}
                </div>
            ) : null}
        </div>
    );
}

export type TuneActions = {
    // The proposal being confirmed, the one being applied, and the system's settings the developer opened.
    confirming: string;
    applying: string;
    opened: ReadonlySet<string>;
    failure: { id: string; error: string; place: boolean };
    confirm: (id: string) => void;
    cancel: () => void;
    apply: (p: TuneProposal) => void;
    settle: (p: TuneProposal, action: TuneAction) => void;
    undo: (s: TuneSettled) => void;
    open: (p: TuneProposal) => void;
    openFile: () => void;
};

function ConfirmText({ p, file }: { p: TuneProposal; file: string }) {
    const t = useT();
    if (p.kind === "place") {
        return (
            <>
                {t("mc.tune.confirm.place", { job: p.job, placement: p.to, file })}{" "}
                <span className="text-muted">{t("mc.tune.confirm.placeTail")}</span>
            </>
        );
    }
    return (
        <>
            {t(`mc.tune.confirm.${p.kind}`, { value: settingValue(p) })}{" "}
            <span className="text-muted">{t("mc.tune.confirm.tail")}</span>
        </>
    );
}

export function ProposalRow({ p, act, compact }: { p: TuneProposal; act: TuneActions; compact?: boolean }) {
    const t = useT();
    const key = tuneKeyOf(p.id);
    const confirming = act.confirming === p.id;
    const applying = act.applying === p.id;
    const failed = act.failure?.id === p.id ? act.failure : null;
    const system = opensSettings(p);
    const opened = act.opened.has(p.id);
    const figure = p.key ? serverText(p.keytext, p.key) : "";
    const actions = system ? (
        <>
            <MoltenButton
                variant="secondary"
                size="sm"
                type="button"
                onClick={() => act.open(p)}
                className="inline-flex items-center gap-1.5"
                data-testid={`tune-open-${key}`}
            >
                <ExternalLink className={IconClass} aria-hidden />
                {opened ? t("mc.tune.openAgain") : t("mc.tune.openSettings")}
            </MoltenButton>
            {opened ? (
                <MoltenButton
                    variant="secondary"
                    size="sm"
                    type="button"
                    onClick={() => act.settle(p, "done")}
                    className="inline-flex items-center gap-1.5"
                    data-testid={`tune-done-${key}`}
                >
                    <Check className={IconClass} aria-hidden />
                    {t("mc.tune.done")}
                </MoltenButton>
            ) : null}
            <MoltenButton
                variant="ghost"
                size="sm"
                type="button"
                onClick={() => act.settle(p, "dismiss")}
                data-testid={`tune-dismiss-${key}`}
            >
                {t("mc.tune.dismiss")}
            </MoltenButton>
        </>
    ) : confirming ? null : (
        <>
            <MoltenButton
                variant="secondary"
                size="sm"
                type="button"
                onClick={() => act.confirm(p.id)}
                data-testid={`tune-apply-${key}`}
            >
                {t("mc.tune.apply")}
            </MoltenButton>
            <MoltenButton
                variant="ghost"
                size="sm"
                type="button"
                onClick={() => act.settle(p, "dismiss")}
                data-testid={`tune-dismiss-${key}`}
            >
                {t("mc.tune.notNow")}
            </MoltenButton>
        </>
    );
    return (
        <div data-testid={`tune-row-${key}`} data-kind={p.kind}>
            <TuneRow
                compact={compact}
                lead={null}
                title={serverText(p.titletext, p.title)}
                meta={compact ? null : <ChangeTags p={p} />}
                body={
                    <>
                        <Lines p={p} />
                        {system && opened ? (
                            <div className="text-(length:--df-text-row) text-muted" data-testid="tune-system-note">
                                {t("mc.tune.systemNote")}
                            </div>
                        ) : null}
                    </>
                }
                status={
                    figure ? (
                        <span
                            className="inline-flex items-center gap-1.5 text-(length:--df-text-row) whitespace-nowrap text-primary"
                            data-testid="tune-key"
                        >
                            {p.band === "placement" ? (
                                <TrendingDown className={`${IconClass} text-[var(--mt-state-ready)]`} aria-hidden />
                            ) : null}
                            {figure}
                        </span>
                    ) : null
                }
                actions={actions}
            />
            {confirming ? (
                <Callout compact plain data-testid={`tune-confirm-${key}`}>
                    <span className="flex flex-wrap items-center gap-x-3 gap-y-2">
                        <span className="min-w-0 flex-1 basis-60">
                            <ConfirmText p={p} file={PipelineFile} />
                        </span>
                        <span className="flex items-center gap-1.5">
                            <MoltenButton
                                variant="ghost"
                                size="sm"
                                type="button"
                                disabled={applying}
                                onClick={act.cancel}
                                data-testid="tune-cancel"
                            >
                                {t("mc.tune.cancel")}
                            </MoltenButton>
                            <MoltenButton
                                variant="primary"
                                size="sm"
                                type="button"
                                disabled={applying}
                                onClick={() => act.apply(p)}
                                className="inline-flex items-center gap-1.5"
                                data-testid="tune-confirm"
                            >
                                {applying ? <DominoLoader /> : null}
                                {applying ? t("mc.tune.applying") : t("mc.tune.applyNow")}
                            </MoltenButton>
                        </span>
                    </span>
                </Callout>
            ) : null}
            {failed ? <FailureNote failed={failed} act={act} testId={`tune-failed-${key}`} /> : null}
        </div>
    );
}

// What a refused answer says under its row, with the pipeline file to open when it was a placement's: the row of a proposal
// and the row of an applied one (a refused Undo) say it alike.
function FailureNote({ failed, act, testId }: { failed: TuneActions["failure"]; act: TuneActions; testId: string }) {
    const t = useT();
    return (
        <Callout tone="danger" compact plain data-testid={testId}>
            <span className="flex flex-wrap items-center gap-x-3 gap-y-2">
                <span className="min-w-0 flex-1 basis-60">{failed.error}</span>
                {failed.place ? (
                    <MoltenButton
                        variant="secondary"
                        size="sm"
                        type="button"
                        onClick={act.openFile}
                        className="inline-flex items-center gap-1.5"
                        data-testid="tune-open-file"
                    >
                        <FileCode className={IconClass} aria-hidden />
                        {t("mc.tune.openFile")}
                    </MoltenButton>
                ) : null}
            </span>
        </Callout>
    );
}

export function SettledRow({
    s,
    now,
    act,
    compact,
}: {
    s: TuneSettled;
    now: number;
    act: TuneActions;
    compact?: boolean;
}) {
    const t = useT();
    const key = tuneKeyOf(s.id);
    const lead: RowLead = s.state === "applied" ? "ready" : "draft";
    const note =
        s.state === "applied"
            ? serverText(s.notetext, s.note ?? "")
            : s.state === "done"
              ? t("mc.tune.settled.doneNote")
              : s.band === "system"
                ? t("mc.tune.settled.dismissedSystem")
                : t("mc.tune.settled.dismissedNote");
    const status =
        s.state === "applied"
            ? t("mc.tune.settled.applied", { age: ago(s.at, now, "compact") })
            : t(`mc.tune.settled.${s.state === "done" ? "done" : "dismissed"}`);
    const failed = act.failure?.id === s.id ? act.failure : null;
    return (
        <div data-testid={`tune-settled-${key}`} data-state={s.state}>
            <TuneRow
                compact={compact}
                lead={<StateMark kind={lead} />}
                title={
                    <span className={s.state === "applied" ? undefined : "text-secondary"}>
                        {serverText(s.titletext, s.title)}
                    </span>
                }
                body={
                    note ? (
                        <div className="text-(length:--df-text-row) text-secondary" data-testid="tune-settled-note">
                            {note}
                        </div>
                    ) : null
                }
                status={
                    <span
                        className="text-(length:--df-text-row) whitespace-nowrap text-muted"
                        data-testid="tune-settled-status"
                    >
                        {status}
                    </span>
                }
                actions={
                    s.undo ? (
                        <MoltenButton
                            variant="ghost"
                            size="sm"
                            type="button"
                            onClick={() => act.undo(s)}
                            className="inline-flex items-center gap-1.5"
                            data-testid={`tune-undo-${key}`}
                        >
                            <Undo2 className={IconClass} aria-hidden />
                            {t("mc.tune.undo")}
                        </MoltenButton>
                    ) : null
                }
            />
            {failed ? <FailureNote failed={failed} act={act} testId={`tune-failed-${key}`} /> : null}
        </div>
    );
}

export type TuneBlockProps = {
    state: CiTuneState;
    dir: string;
    blockId: string;
    now: number;
    onClose: () => void;
    start?: TuneStart;
};

// Where the rows start: a row already being confirmed, a refusal already shown, a system pane already opened. Given by the
// preview and the tests; the app starts with none.
export type TuneStart = { confirming?: string; failure?: TuneActions["failure"]; opened?: string[] };

// What a row's buttons do, and the one row being confirmed, applied or opened: the block's and the companion's alike, so a
// proposal is answered the same way from either (the backend takes the answer from a window only).
export function useTuneActions(state: CiTuneState, dir: string, blockId: string, start?: TuneStart): TuneActions {
    const [confirming, setConfirming] = useState<string>(start?.confirming ?? null);
    const [applying, setApplying] = useState<string>(null);
    const [opened, setOpened] = useState<ReadonlySet<string>>(new Set(start?.opened ?? []));
    const [failure, setFailure] = useState<TuneActions["failure"]>(start?.failure ?? null);
    const stateRef = useRef(state);
    stateRef.current = state;
    // A reading that arrives while a row is being answered keeps the answer's own result: the answer came from the same
    // reading the developer saw, and it is what the next one will say.
    const run = useCallback(
        (id: string, place: boolean, call: () => Promise<TuneResult>) => {
            setFailure(null);
            fireAndForget(async () => {
                try {
                    const next = await call();
                    if (next?.dir === dir) {
                        stateRef.current.set(next);
                    }
                    setConfirming(null);
                } catch (e) {
                    setFailure({ id, error: serverErrorText(e), place });
                    setConfirming(null);
                } finally {
                    setApplying(null);
                }
            });
        },
        [dir]
    );
    return {
        confirming,
        applying,
        opened,
        failure,
        confirm: (id) => {
            setFailure(null);
            setConfirming(id);
        },
        cancel: () => setConfirming(null),
        apply: (p) => {
            setApplying(p.id);
            run(p.id, p.kind === "place", () => ciTuneApply(dir, p.id, p.figures ?? ""));
        },
        settle: (p, action) => run(p.id, false, () => ciTuneSettle(dir, p.id, p.figures ?? "", action)),
        undo: (s) => run(s.id, s.kind === "place", () => ciTuneSettle(dir, s.id, "", "undo")),
        open: (p) => {
            setFailure(null);
            fireAndForget(async () => {
                try {
                    await ciTuneOpen(dir, p.id);
                    setOpened((was) => new Set(was).add(p.id));
                } catch (e) {
                    setFailure({ id: p.id, error: serverErrorText(e), place: false });
                }
            });
        },
        openFile: () => {
            const path = projectFilePath(dir, PipelineFile);
            if (path) {
                fireAndForget(() => openFileInPreview({ path, line: undefined, conn: "" }, blockId));
            }
        },
    };
}

export function TuneBlock({ state, dir, blockId, now, onClose, start }: TuneBlockProps) {
    const t = useT();
    const { result, error, reading } = state;
    const act = useTuneActions(state, dir, blockId, start);
    const bands = result ? shownBands(result) : [];
    const count = result ? openCount(result) : 0;
    const summary = result ? readSummary(t, result.read) : undefined;
    const showNothing = result != null && !result.unreadable && bands.length === 0;
    return (
        <SectionBlock
            title={t("mc.tune.title")}
            icon={Gauge}
            count={count > 0 ? <BlockTag>{count}</BlockTag> : undefined}
            summary={summary}
            actions={
                <>
                    <BarTool
                        icon={RefreshCw}
                        text={t("mc.tune.readAgain")}
                        label={t("mc.tune.readAgain")}
                        tip={t("mc.tune.readAgainTip")}
                        busy={reading}
                        onClick={() => state.read(true)}
                        testId="tune-read-again"
                    />
                    <BarTool icon={X} label={t("mc.tune.close")} onClick={onClose} testId="tune-close" />
                </>
            }
            data-testid="ci-tune"
        >
            {result == null && error ? (
                <Callout tone="danger" compact data-testid="tune-error">
                    {t("mc.tune.loadFailed", { error })}
                </Callout>
            ) : null}
            {result == null && !error ? (
                <Callout busy compact data-testid="tune-reading">
                    {t("mc.tune.reading")}
                </Callout>
            ) : null}
            {result?.unreadable ? (
                <Callout tone="danger" compact data-testid="tune-unreadable">
                    {t("mc.tune.unreadable")}
                </Callout>
            ) : null}
            {showNothing ? (
                <Callout compact data-testid="tune-nothing">
                    {tooFewRuns(result)
                        ? t("mc.tune.tooFew", { min: TuneMinRuns, runs: result.read.runs })
                        : t("mc.tune.nothing", { runs: result.read.runs })}
                </Callout>
            ) : null}
            {result
                ? bands.map((band, index) => (
                      <BandRows key={band} band={band} first={index === 0} result={result} now={now} act={act} />
                  ))
                : null}
        </SectionBlock>
    );
}

// The block with its reading: what the Jobs tab loads when the developer opens the Tune.
export function TuneBlockHost({
    dir,
    blockId,
    now,
    stamp,
    onClose,
}: Omit<TuneBlockProps, "state"> & { stamp: string }) {
    const state = useCiTune(dir, stamp);
    return <TuneBlock state={state} dir={dir} blockId={blockId} now={now} onClose={onClose} />;
}

function BandRows({
    band,
    first,
    result,
    now,
    act,
}: {
    band: TuneBand;
    first: boolean;
    result: TuneResult;
    now: number;
    act: TuneActions;
}) {
    const t = useT();
    const proposals = proposalsOf(result, band);
    const settled = settledOf(result, band);
    // The band and its rows stay direct children of the block's body: the suite's spacing rules (a band under the summary,
    // the rows that a band heads) are written for that shape.
    return (
        <Fragment>
            <GroupHeader
                form="band"
                first={first}
                title={t(bandKey(band))}
                count={proposals.length}
                inset={16}
                actions={
                    band === "system" ? <span className="text-muted">{t("mc.tune.bands.systemNote")}</span> : undefined
                }
                data-testid={`tune-band-${band}`}
            />
            <BlockRows>
                {proposals.map((p) => (
                    <ProposalRow key={p.id} p={p} act={act} />
                ))}
                {settled.map((s) => (
                    <SettledRow key={s.id} s={s} now={now} act={act} />
                ))}
            </BlockRows>
        </Fragment>
    );
}
