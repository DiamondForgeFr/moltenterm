// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What the list of what the RC ships draws (FR-REL-011, DS-REL-011): the tickets grouped by their milestone with the
// group of the fixes taken since the freeze, and one row for each warning. Pure, from the report the one click-driven call
// returns (mission/release-ships.ts): it reads no git or GitHub, and the words come through keys. Loaded with the dialog
// only (build/entry-guard.ts), never from the startup path.

import { t, tCount } from "../i18n/i18n";
import { fixMark, fixStateText } from "../mission/release-line-model";
import type { ShipsReport, ShipsTicket, ShipsWarning, ShipWarningKind } from "../mission/release-ships";
import type { StatusDotState, TagTone } from "../suite/labels";

// How many tickets of a group show before "and N more tickets" opens the rest.
export const GroupPreview = 8;

// milestone: the tickets of the line's own milestone. other: those of another milestone (or none), which the warnings
// below name. unread: GitHub was read but not the milestone of these. all: GitHub was not read at all. fixes: taken by the
// line after the freeze, whatever their milestone.
export type ShipGroupId = "milestone" | "other" | "unread" | "all" | "fixes";

export type ShipGroup = { id: ShipGroupId; tickets: ShipsTicket[] };

export function shipGroups(report: ShipsReport): ShipGroup[] {
    const by: Record<ShipGroupId, ShipsTicket[]> = { milestone: [], other: [], unread: [], all: [], fixes: [] };
    for (const ticket of report?.tickets ?? []) {
        if (ticket.fix) {
            by.fixes.push(ticket);
        } else if (!report.github) {
            by.all.push(ticket);
        } else if (ticket.milestoneunread) {
            by.unread.push(ticket);
        } else if (ticket.milestone === report.milestone) {
            by.milestone.push(ticket);
        } else {
            by.other.push(ticket);
        }
    }
    const order: ShipGroupId[] = ["milestone", "other", "unread", "all", "fixes"];
    return order.filter((id) => by[id].length > 0).map((id) => ({ id, tickets: by[id] }));
}

export function groupTitle(group: ShipGroup, report: ShipsReport): string {
    switch (group.id) {
        case "milestone":
            return t("mc.release.ships.groupMilestone", { milestone: report.milestone ?? "" });
        case "other":
            return t("mc.release.ships.groupOther");
        case "unread":
            return t("mc.release.ships.groupUnread");
        case "fixes":
            return t("mc.release.ships.groupFixes");
        default:
            return t("mc.release.ships.groupAll");
    }
}

// The tickets of the list the report holds past what it lists: they belong to no group, so the count stays with the list.
export function ticketTotal(report: ShipsReport): number {
    return (report?.tickets?.length ?? 0) + (report?.moretickets ?? 0);
}

export function kindText(kind: string): string {
    return t(`mc.release.ships.kind.${kind === "breaking" || kind === "feat" || kind === "fix" ? kind : "other"}`);
}

// "3 commits · in v1.2.0-1": the commits of a ticket and the first candidate that holds all of them, if one does.
export function commitsText(ticket: ShipsTicket): string {
    const commits = tCount("mc.release.ships.commits", ticket.commits);
    return ticket.candidate ? t("mc.release.ships.commitsIn", { commits, candidate: ticket.candidate }) : commits;
}

// The milestone a ticket of another group carries, as a tag: a ticket that leaves with the wrong milestone is the one to
// look at.
export function milestoneTag(ticket: ShipsTicket): string {
    return ticket.milestone
        ? t("mc.release.ships.milestoneTag", { milestone: ticket.milestone })
        : t("mc.release.ships.noMilestoneTag");
}

export function summaryText(report: ShipsReport): string {
    return report.since
        ? t("mc.release.ships.leavesSummary", { tag: report.since })
        : t("mc.release.ships.leavesSummaryStart");
}

export type WarningRow = {
    key: string;
    kind: ShipWarningKind;
    // "#2950 A sepia theme": the ticket, or the subject of a commit with no ticket.
    title: string;
    // A commit's short hash, for a row that is about a commit.
    sha?: string;
    tag?: { text: string; tone: TagTone };
    text: string;
    status?: { mark: StatusDotState; text: string };
    // The ticket "Carry to the RC" offers, while no carry is open for it.
    carry?: number;
    // The fix whose carry conflicts: handed to the project's coding agent.
    conflict?: ShipsWarning["fix"];
};

function ticketTitle(w: ShipsWarning): string {
    return w.ticket ? `#${w.ticket} ${w.title ?? ""}`.trim() : (w.title ?? "");
}

// One row for each warning, in the order the report gives them (the order of the kinds).
export function warningRows(report: ShipsReport, prefix: string): WarningRow[] {
    const trunk = report.trunk;
    return (report.warnings ?? []).map((w, i) => {
        const key = `${w.kind}-${w.ticket ?? w.sha ?? i}-${i}`;
        switch (w.kind) {
            case "othermilestone":
                return {
                    key,
                    kind: w.kind,
                    title: ticketTitle(w),
                    tag: {
                        text: w.milestone
                            ? t("mc.release.ships.milestoneTag", { milestone: w.milestone })
                            : t("mc.release.ships.noMilestoneTag"),
                        tone: "warning",
                    },
                    text: t("mc.release.ships.warn.othermilestone", { version: prefix + report.version }),
                };
            case "notonline": {
                const carrying = w.offer?.state === "carrying";
                return {
                    key,
                    kind: w.kind,
                    title: ticketTitle(w),
                    tag: {
                        text: t("mc.release.ships.milestoneTag", { milestone: report.milestone ?? "" }),
                        tone: "neutral",
                    },
                    text: t("mc.release.ships.warn.notonline", { trunk }),
                    status: carrying
                        ? {
                              mark: "running",
                              text: t("project.rc.offerCarrying", { pr: w.offer?.carry?.number ?? "" }),
                          }
                        : undefined,
                    carry: carrying ? undefined : w.ticket,
                };
            }
            case "closed":
                return {
                    key,
                    kind: w.kind,
                    title: ticketTitle(w),
                    tag: {
                        text: t("mc.release.ships.milestoneTag", { milestone: report.milestone ?? "" }),
                        tone: "neutral",
                    },
                    text: t("mc.release.ships.warn.closed"),
                };
            case "noticket": {
                const fix = w.fix;
                return {
                    key,
                    kind: w.kind,
                    title: w.subject ?? "",
                    sha: (w.sha ?? "").slice(0, 7),
                    tag: fix ? { text: t("mc.release.ships.fixTag"), tone: "neutral" } : undefined,
                    text: fix ? t("mc.release.ships.warn.noticketFix", { trunk }) : t("mc.release.ships.warn.noticket"),
                    status: fix ? { mark: fixMark(fix.state), text: fixStateText(fix, trunk) } : undefined,
                    conflict: fix?.state === "conflict" ? fix : undefined,
                };
            }
            default: {
                const fix = w.fix;
                return {
                    key,
                    kind: w.kind,
                    title: ticketTitle(w),
                    tag: { text: t("mc.release.ships.fixTag"), tone: "neutral" },
                    text: t("mc.release.ships.warn.notontrunk", { trunk }),
                    status: fix ? { mark: fixMark(fix.state), text: fixStateText(fix, trunk) } : undefined,
                    conflict: fix?.state === "conflict" ? fix : undefined,
                };
            }
        }
    });
}
