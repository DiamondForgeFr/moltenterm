// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The merge report's message in the Integration panel (#3122): one message, where the line after a merge was, that tells
// what a merge did (reviews-merge-report.ts) and goes by itself once it was in front of the developer (use-report-
// countdown.ts), with its cross to close it sooner. A message that asks something stays, with its button: "Hand the
// rebase over" and "Later" for a PR to rebase, "Go to PR #N" and "Close" for a queue that stopped, was cancelled or
// interrupted. Where a section holds the order of the merge it is a flat row of that block, its state told by the rail on
// its left (#2760); anywhere else it is a banner. Its text is read aloud once, by a region of its own (MergeReportLive):
// a message that appears with its own role is not always announced.

import { cn } from "@/util/util";
import { useAtomValue } from "jotai";
import { ArrowRight, X } from "lucide-react";
import { Fragment, useLayoutEffect, useRef, useState } from "react";
import { useT, useTCount } from "../i18n/i18n";
import { flowClass, useFlowList, useGlowPass } from "../molten-motion";
import { MoltenButton } from "../suite/button";
import { Callout } from "../suite/labels";
import { BlockRows, DominoLoader } from "../suite/suite";
import { TabActivity } from "../tab-activity";
import { panelActivityAtom } from "../view360/offcarpet-model";
import {
    reportActions,
    reportLeavesAlone,
    reportText,
    strongSegments,
    type MergeReport,
    type ReportAction,
} from "./reviews-merge-report";
import { useReportCountdown } from "./use-report-countdown";

function stop(e: React.SyntheticEvent) {
    e.stopPropagation();
}

export function MergeReportMessage({
    report,
    busy,
    exiting,
    onHandOver,
    onClose,
    onGoTo,
    hasCard,
    blockId,
}: {
    report: MergeReport;
    // The rebases are being handed over.
    busy?: boolean;
    // The message melts away: it asks nothing and counts nothing any more.
    exiting?: boolean;
    onHandOver: () => void;
    onClose: () => void;
    onGoTo: (number: number) => void;
    // The PRs that have a card to go to: "Go to" is offered for those only.
    hasCard?: (number: number) => boolean;
    blockId?: string;
}) {
    const t = useT();
    const tCount = useTCount();
    const activity = useAtomValue(blockId ? panelActivityAtom(blockId) : TabActivity.getInstance().stateAtom);
    const leaves = reportLeavesAlone(report);
    const countdown = useReportCountdown({
        enabled: leaves && !exiting,
        seq: report?.seq ?? 0,
        activity,
        onDue: onClose,
    });
    if (report == null) {
        return null;
    }
    const text = reportText({ t, tc: tCount }, report);
    const { actions, goTo } = reportActions(report, hasCard);
    const tone = (report.failures?.length ?? 0) > 0 ? "danger" : leaves ? "success" : "warning";
    const button = (action: ReportAction) => {
        switch (action) {
            case "handOver":
                return (
                    <MoltenButton
                        key={action}
                        variant="secondary"
                        size="sm"
                        type="button"
                        onClick={onHandOver}
                        aria-busy={busy || undefined}
                        data-tip={t("reviews.mergeReport.handOverTitle")}
                        className="flex shrink-0 items-center leading-4"
                        data-testid="reviews-report-handover"
                    >
                        {busy ? <DominoLoader /> : null}
                        {t("reviews.mergeReport.handOver")}
                    </MoltenButton>
                );
            case "later":
                return (
                    <MoltenButton
                        key={action}
                        variant="secondary"
                        size="sm"
                        type="button"
                        onClick={onClose}
                        className="flex shrink-0 items-center leading-4"
                        data-testid="reviews-report-later"
                    >
                        {t("reviews.mergeReport.later")}
                    </MoltenButton>
                );
            case "goTo":
                return (
                    <MoltenButton
                        key={action}
                        variant="secondary"
                        size="sm"
                        type="button"
                        onClick={() => onGoTo(goTo)}
                        className="flex shrink-0 items-center gap-1 leading-4"
                        data-testid="reviews-report-goto"
                    >
                        {t("reviews.mergeReport.goTo", { pr: t("reviews.words.pr", { number: goTo }) })}
                        <ArrowRight className="size-3" aria-hidden />
                    </MoltenButton>
                );
            default:
                return (
                    <MoltenButton
                        key={action}
                        variant="secondary"
                        size="sm"
                        type="button"
                        onClick={onClose}
                        className="flex shrink-0 items-center leading-4"
                        data-testid="reviews-report-close"
                    >
                        {t("reviews.mergeReport.close")}
                    </MoltenButton>
                );
        }
    };
    return (
        <Callout
            ref={countdown.ref}
            tone={tone}
            plain
            drain={leaves && !exiting ? countdown.drain : undefined}
            role="group"
            aria-label={t("reviews.mergeReport.aria")}
            onKeyDown={stop}
            data-testid="reviews-report"
            data-leaves={leaves ? "" : undefined}
            {...countdown.hold}
        >
            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5 pt-px">
                <span className="flex min-w-0 flex-[1_1_220px] items-start gap-2">
                    <span className="min-w-0 flex-1 [&_b]:whitespace-nowrap [&_b]:font-medium [&_b]:text-primary">
                        {strongSegments(text.text, text.prs).map((segment, i) =>
                            segment.strong ? <b key={i}>{segment.text}</b> : <Fragment key={i}>{segment.text}</Fragment>
                        )}
                        {text.sub ? (
                            <span className="mt-0.5 block text-11 text-muted" data-testid="reviews-report-sub">
                                {text.sub}
                            </span>
                        ) : null}
                    </span>
                    {leaves ? (
                        <MoltenButton
                            variant="icon"
                            size="sm"
                            type="button"
                            onClick={onClose}
                            aria-label={t("reviews.mergeReport.closeMessage")}
                            data-tip={t("reviews.mergeReport.closeMessage")}
                            className="-my-0.5 ml-0.5 shrink-0"
                            data-testid="reviews-report-dismiss"
                        >
                            <X className="size-3" aria-hidden />
                        </MoltenButton>
                    ) : null}
                </span>
                {actions.length > 0 ? (
                    <span className="ml-auto inline-flex flex-wrap items-center gap-1.5">{actions.map(button)}</span>
                ) : null}
            </div>
        </Callout>
    );
}

type Episode = { id: string; report: MergeReport };

// The slot where the message is: it opens as the message comes, melts away as it goes (a short fade under reduced
// motion), and glows once when a second merge joins it. A message that goes while the focus is on it hands the focus to
// focusTarget, so the keyboard is never left on something that is gone.
export function MergeReportSlot({
    dir,
    report,
    busy,
    blockId,
    inBlock,
    onHandOver,
    onClose,
    onGoTo,
    hasCard,
    focusTarget,
    children,
}: {
    dir: string;
    report: MergeReport;
    busy: boolean;
    blockId?: string;
    // The message is a flat row of a section's block, with what follows it (the merge queue) as the next rows.
    inBlock?: boolean;
    onHandOver: () => void;
    onClose: () => void;
    onGoTo: (number: number) => void;
    hasCard?: (number: number) => boolean;
    focusTarget?: () => HTMLElement;
    children?: React.ReactNode;
}) {
    const episode = useRef(0);
    const previous = useRef<MergeReport>(null);
    if (report != null && previous.current == null) {
        episode.current++;
    }
    previous.current = report;
    const entries = useFlowList<Episode>(
        report == null ? [] : [{ id: `${dir}:${episode.current}`, report }],
        (e) => e.id
    );
    const glow = useGlowPass(report == null ? "" : String(report.seq));
    if (entries.length === 0 && children == null) {
        return null;
    }
    const rows = (
        <>
            {entries.map((entry) => (
                <MergeReportEntry
                    key={entry.key}
                    phase={entry.phase}
                    report={entry.item.report}
                    glow={entry.phase === "stay" ? glow : ""}
                    busy={busy}
                    blockId={blockId}
                    onHandOver={onHandOver}
                    onClose={onClose}
                    onGoTo={onGoTo}
                    hasCard={hasCard}
                    focusTarget={focusTarget}
                />
            ))}
            {children}
        </>
    );
    return inBlock ? <BlockRows>{rows}</BlockRows> : rows;
}

function MergeReportEntry({
    phase,
    report,
    glow,
    busy,
    blockId,
    onHandOver,
    onClose,
    onGoTo,
    hasCard,
    focusTarget,
}: {
    phase: "enter" | "stay" | "exit";
    report: MergeReport;
    glow: string;
    busy: boolean;
    blockId?: string;
    onHandOver: () => void;
    onClose: () => void;
    onGoTo: (number: number) => void;
    hasCard?: (number: number) => boolean;
    focusTarget?: () => HTMLElement;
}) {
    const slot = useRef<HTMLDivElement>(null);
    const exiting = phase === "exit";
    const targetRef = useRef(focusTarget);
    targetRef.current = focusTarget;
    useLayoutEffect(() => {
        if (exiting) {
            handFocusOver(slot.current, document.activeElement, targetRef.current?.());
        }
    }, [exiting]);
    useLayoutEffect(
        () => () => {
            handFocusOver(slot.current, document.activeElement, targetRef.current?.());
        },
        []
    );
    return (
        <div
            ref={slot}
            className={cn(flowClass(phase), glow)}
            inert={exiting || undefined}
            data-testid="reviews-report-slot"
            data-phase={phase}
        >
            <MergeReportMessage
                report={report}
                busy={busy}
                exiting={exiting}
                blockId={blockId}
                onHandOver={onHandOver}
                onClose={onClose}
                onGoTo={onGoTo}
                hasCard={hasCard}
            />
        </div>
    );
}

// The region that reads the message aloud: always there, empty while there is no message, and given the text once each
// time the message appears or gains something. A change of the language, a rebase that no longer is one, the countdown:
// none of them says it again.
export function MergeReportLive({ report }: { report: MergeReport }) {
    const t = useT();
    const tCount = useTCount();
    const [said, setSaid] = useState<Said>({ seq: 0, text: "" });
    const next = announced(said, report?.seq ?? 0, report == null ? "" : reportText({ t, tc: tCount }, report).text);
    if (next !== said) {
        setSaid(next);
    }
    return (
        <div role="status" aria-live="polite" aria-atomic="true" className="sr-only" data-testid="reviews-report-live">
            {next.text}
        </div>
    );
}

export type Said = { seq: number; text: string };

// announced: what the region says once the message is at `seq`. The same `seq` keeps what was said, whatever the text
// became meanwhile (another language, a need that went); a message that gained something, or a new one, says its text.
export function announced(said: Said, seq: number, text: string): Said {
    if (said.seq === seq) {
        return said;
    }
    return { seq, text: seq === 0 ? "" : text };
}

// handFocusOver: the focus is inside a message that goes: it moves to `target`, so the keyboard is never left on
// something that is gone.
export function handFocusOver(
    message: { contains: (node: any) => boolean },
    active: unknown,
    target: { focus: (options?: FocusOptions) => void }
): boolean {
    if (message == null || active == null || target == null || !message.contains(active)) {
        return false;
    }
    target.focus({ preventScroll: true });
    return true;
}
