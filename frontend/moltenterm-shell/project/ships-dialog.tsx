// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What the RC ships (FR-REL-011, DS-REL-011): the list the RC's "what ships" entry and the Release menu open. In the order
// the developer decides in: the version (the number of the line, the commits' suggestion only a note beside it), what
// BLOCKS the public release (an open ticket of the milestone, with its three exits), what to CHECK (the warnings, which let
// the release leave), then what LEAVES, since the last public release and candidates included, grouped by ticket with its
// milestone and the fixes taken since the freeze. It reads the report through one click-driven call when it opens and
// again after an exit, never on a timer, and makes no git or GitHub call of its own. Without GitHub the list comes from git
// alone and says so. It replaces the dialog of FR-REL-010 AC-4 and loads with the line's header only (build/entry-guard.ts).

import { fireAndForget } from "@/util/util";
import { ListChecks, TriangleAlert } from "lucide-react";
import { useEffect, useState } from "react";
import { DialogFrame } from "../dialog-frame";
import { useT, useTCount } from "../i18n/i18n";
import { serverErrorText, serverTexts } from "../i18n/server-text";
import { FreezeOpenTickets } from "../mission/freeze-open-tickets";
import { CarryToLineButton, HandToAgentButton } from "../mission/line-carry-actions";
import { missionLineShips } from "../mission/mission-client";
import { commitsNoteText, proposalSourceText, type ReleaseProposal } from "../mission/next-release";
import type { ShipsReport } from "../mission/release-ships";
import { StateMark } from "../state-mark";
import { MoltenButton } from "../suite/button";
import { FactRow } from "../suite/fact-row";
import { GroupHeader } from "../suite/group-header";
import { Callout, Tag } from "../suite/labels";
import { BlockCount, BlockRows, DominoLoader, SectionBlock } from "../suite/suite";
import {
    commitsText,
    GroupPreview,
    groupTitle,
    kindText,
    milestoneTag,
    shipGroups,
    summaryText,
    ticketTotal,
    warningRows,
    type ShipGroup,
} from "./ships-model";

type Loaded = { report: ShipsReport; error: string; done: boolean };

const Reading: Loaded = { report: null, error: "", done: false };

function TicketRows({ group }: { group: ShipGroup }) {
    const tCount = useTCount();
    const [all, setAll] = useState(false);
    const shown = all ? group.tickets : group.tickets.slice(0, GroupPreview);
    const rest = group.tickets.length - shown.length;
    return (
        <BlockRows data-testid={`ships-group-${group.id}`}>
            {shown.map((ticket) => (
                <div
                    key={ticket.number}
                    className="flex flex-wrap items-baseline gap-x-2 gap-y-1 px-4 py-2.5 text-12"
                    data-testid="ships-ticket"
                >
                    <span className="shrink-0 font-mono text-muted">#{ticket.number}</span>
                    <span className="min-w-0 flex-1 basis-48 truncate" data-tip={ticket.title}>
                        {ticket.title}
                    </span>
                    <span className="ml-auto flex shrink-0 items-baseline gap-2">
                        {group.id === "other" ? (
                            <Tag tone="warning" data-testid="ships-ticket-milestone">
                                {milestoneTag(ticket)}
                            </Tag>
                        ) : null}
                        <Tag tone={ticket.kind === "breaking" ? "warning" : "neutral"}>{kindText(ticket.kind)}</Tag>
                        <span className="w-44 text-right text-muted">{commitsText(ticket)}</span>
                    </span>
                </div>
            ))}
            {rest > 0 ? (
                <div className="px-4 py-2.5 text-11">
                    <MoltenButton variant="link" type="button" onClick={() => setAll(true)} data-testid="ships-more">
                        {tCount("mc.release.ships.more", rest)}
                    </MoltenButton>
                </div>
            ) : null}
        </BlockRows>
    );
}

export function ShipsDialog({
    dir,
    prefix,
    proposal,
    onClose,
    onChanged,
}: {
    dir: string;
    // The project's tag prefix ("v"): the version in the dialog's head is the tag the release would carry.
    prefix: string;
    // What the collector worked out for the public release: the version's source and the note of what the commits say.
    proposal?: ReleaseProposal;
    onClose: () => void;
    // Called once an open ticket was moved, cancelled: the panel's own facts read again.
    onChanged?: () => void;
}) {
    const t = useT();
    const tCount = useTCount();
    const [loaded, setLoaded] = useState<Loaded>(Reading);
    // Counts the exits taken: the report is read again after each.
    const [reads, setReads] = useState(0);

    useEffect(() => {
        let cancelled = false;
        fireAndForget(async () => {
            try {
                const report = await missionLineShips(dir);
                if (!cancelled) {
                    setLoaded({ report, error: "", done: true });
                }
            } catch (e) {
                if (!cancelled) {
                    setLoaded({ report: null, error: serverErrorText(e), done: true });
                }
            }
        });
        return () => {
            cancelled = true;
        };
    }, [dir, reads]);

    const { report, error, done } = loaded;
    const tag = report ? prefix + report.version : "";
    const groups = report ? shipGroups(report) : [];
    const rows = report ? warningRows(report, prefix) : [];
    const blocking = report?.open?.length ?? 0;
    const note = commitsNoteText(proposal, prefix);
    const reread = () => {
        setLoaded((was) => ({ ...was, done: false }));
        setReads((n) => n + 1);
        onChanged?.();
    };
    const unread = report ? serverTexts(report.unreadtext, report.unread) : [];
    const tickets = report ? ticketTotal(report) : 0;
    return (
        <DialogFrame
            role="rc-ships"
            onEscape={onClose}
            onBackdrop={onClose}
            title={tag ? t("mc.release.ships.title", { tag }) : t("mc.release.ships.titleReading")}
            widthClass="w-[820px]"
            suite
            buttons={
                <>
                    <span className="mr-auto text-11 text-muted">{t("mc.release.ships.footer")}</span>
                    <MoltenButton variant="secondary" type="button" onClick={onClose} data-testid="rc-ships-close">
                        {t("common.close")}
                    </MoltenButton>
                </>
            }
        >
            <div className="flex flex-col gap-7 pt-4" data-testid="rc-ships-body">
                {!done ? (
                    <Callout compact plain busy busyLabel={t("common.loading")}>
                        {t("mc.release.ships.reading")}
                    </Callout>
                ) : null}
                {error ? (
                    <Callout tone="danger" data-testid="rc-ships-error">
                        {t("mc.release.ships.failed", { error })}
                    </Callout>
                ) : null}
                {done && !error && report == null ? (
                    <Callout tone="warning" data-testid="rc-ships-none">
                        {t("mc.release.ships.noLine")}
                    </Callout>
                ) : null}
                {report != null ? (
                    <>
                        <div className="flex flex-col gap-1.5 px-1" data-testid="rc-ships-version">
                            <div className="flex items-baseline gap-3">
                                <span className="text-20 font-semibold text-primary" data-testid="rc-ships-tag">
                                    {tag}
                                </span>
                                <span className="text-12 text-muted" data-testid="rc-ships-source">
                                    {proposalSourceText(proposal) ||
                                        t("mc.releaseMenu.sourceLine", { line: report.line })}
                                </span>
                                {!done ? <DominoLoader /> : null}
                            </div>
                            {note ? (
                                <p
                                    className="flex items-center gap-1.5 text-12 text-secondary"
                                    data-testid="rc-ships-note"
                                >
                                    {note}
                                </p>
                            ) : null}
                        </div>
                        {!report.github ? (
                            <Callout tone="warning" data-testid="rc-ships-git-only">
                                {t("mc.release.ships.gitOnly")}
                                {report.githuberror ? (
                                    <span className="mt-0.5 block text-11 text-muted">
                                        {t("mc.release.ships.gitOnlyWhy", { error: report.githuberror })}
                                    </span>
                                ) : null}
                            </Callout>
                        ) : null}
                        {unread.length > 0 ? (
                            <Callout tone="warning" data-testid="rc-ships-unread">
                                <span className="flex flex-col gap-0.5">
                                    {unread.map((line, i) => (
                                        <span key={i}>{line}</span>
                                    ))}
                                </span>
                            </Callout>
                        ) : null}
                        {blocking > 0 ? (
                            <FreezeOpenTickets
                                dir={dir}
                                preview={{
                                    version: tag,
                                    milestone: report.milestone ?? "",
                                    open: report.open,
                                    moves: report.moves,
                                    opencount: blocking,
                                }}
                                release={{ version: report.version }}
                                onChanged={reread}
                            />
                        ) : null}
                        {rows.length > 0 ? (
                            <SectionBlock
                                title={t("mc.release.ships.checkTitle")}
                                count={<BlockCount>{rows.length + (report.untrackedmore ?? 0)}</BlockCount>}
                                icon={TriangleAlert}
                                summary={t("mc.release.ships.checkSummary")}
                                data-testid="rc-ships-check"
                            >
                                <BlockRows>
                                    {rows.map((row) => (
                                        <FactRow
                                            key={row.key}
                                            density="compact"
                                            data-testid={`rc-ships-warning-${row.kind}`}
                                            title={row.title}
                                            meta={
                                                <>
                                                    {row.sha ? (
                                                        <span className="font-mono text-muted">{row.sha}</span>
                                                    ) : null}
                                                    {row.tag ? <Tag tone={row.tag.tone}>{row.tag.text}</Tag> : null}
                                                </>
                                            }
                                            description={row.text}
                                            status={
                                                row.status ? (
                                                    <>
                                                        <StateMark kind={row.status.mark} />
                                                        {row.status.text}
                                                    </>
                                                ) : undefined
                                            }
                                            actions={
                                                row.carry ? (
                                                    <CarryToLineButton dir={dir} ticket={row.carry} />
                                                ) : row.conflict ? (
                                                    <HandToAgentButton
                                                        dir={dir}
                                                        line={report.line}
                                                        trunk={report.trunk}
                                                        fix={{
                                                            ticket: row.conflict.ticket,
                                                            title: row.conflict.title,
                                                            pr: row.conflict.pr,
                                                            conflict: row.conflict.conflict,
                                                        }}
                                                    />
                                                ) : undefined
                                            }
                                        />
                                    ))}
                                    {(report.untrackedmore ?? 0) > 0 ? (
                                        <div className="px-4 py-2.5 text-11 text-muted">
                                            {tCount("mc.release.ships.untrackedMore", report.untrackedmore)}
                                        </div>
                                    ) : null}
                                </BlockRows>
                            </SectionBlock>
                        ) : null}
                        <SectionBlock
                            title={t("mc.release.ships.leavesTitle")}
                            count={
                                <BlockCount>
                                    {tCount("mc.release.ships.tickets", tickets)} ·{" "}
                                    {tCount("mc.release.ships.commits", report.commits)}
                                </BlockCount>
                            }
                            icon={ListChecks}
                            summary={summaryText(report)}
                            data-testid="rc-ships-leaves"
                        >
                            {groups.length === 0 ? (
                                <BlockRows>
                                    <div className="px-4 py-2.5 text-12 text-muted" data-testid="rc-ships-empty">
                                        {t("mc.release.ships.empty")}
                                    </div>
                                </BlockRows>
                            ) : null}
                            {groups.map((group, i) => (
                                <div key={group.id}>
                                    <GroupHeader
                                        form="band"
                                        first={i === 0}
                                        title={groupTitle(group, report)}
                                        count={group.tickets.length}
                                    />
                                    <TicketRows group={group} />
                                </div>
                            ))}
                            {report.moretickets ? (
                                <BlockRows>
                                    <div className="px-4 py-2.5 text-11 text-muted" data-testid="rc-ships-more-tickets">
                                        {tCount("mc.release.ships.more", report.moretickets)}
                                    </div>
                                </BlockRows>
                            ) : null}
                        </SectionBlock>
                    </>
                ) : null}
            </div>
        </DialogFrame>
    );
}
