// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What the open release line ships (FR-REL-011): mirrors ShipsReport in pkg/molten/release/ships.go. The Release menu and
// the list of what the line ships read it through one click-driven call (missionLineShips) and make no git or GitHub call
// of their own. Keep this module light: the Release menu is in the startup path; what only the list draws is in
// project/ships-model.ts and project/ships-dialog.tsx, which load with it.

import type { ServerText } from "../i18n/server-text";
import type { LineFix, LineOffer } from "./release-line-facts";

export type ShipKind = "breaking" | "feat" | "fix" | "other";

export type ShipsTicket = {
    number: number;
    title?: string;
    kind: ShipKind;
    // The title of its milestone, "" when it has none or when it was not read (milestoneunread).
    milestone?: string;
    milestoneunread?: boolean;
    commits: number;
    // The first candidate that holds every commit of it, "" when none does.
    candidate?: string;
    // A fix the line took after the freeze.
    fix?: boolean;
};

// What is worth a look before the release leaves, in the order the list shows it.
export type ShipWarningKind = "othermilestone" | "notonline" | "closed" | "noticket" | "notontrunk";

export type ShipsWarning = {
    kind: ShipWarningKind;
    ticket?: number;
    title?: string;
    // othermilestone: the title of the ticket's milestone, "" for none.
    milestone?: string;
    // noticket: the commit and what it says; fix when the trunk lacks it too.
    sha?: string;
    subject?: string;
    // notonline: the ticket the trunk holds and the line lacks, and the state of its carry.
    offer?: LineOffer;
    // notontrunk: the fix of the line the trunk lacks, and the state of its carry.
    fix?: LineFix;
};

// An open ticket of the milestone: what keeps the public release from leaving.
export type OpenShipTicket = {
    number: number;
    title: string;
    url: string;
    // RFC 3339 and the logins on it: what tells an old ticket from one opened while testing.
    createdat?: string;
    assignees?: string[];
};

export type MilestoneTarget = { number: number; title: string };

export type ShipsReport = {
    line: string;
    version: string;
    trunk: string;
    // The line's milestone as GitHub holds it open, "" when it could not be read.
    milestone?: string;
    // The last public release the list is counted from.
    since?: string;
    // False when GitHub was not read: the list comes from git alone, and githuberror says why (empty off GitHub).
    github: boolean;
    githuberror?: string;
    // The candidates cut from the line, oldest first, and how many commits the list holds.
    candidates: string[];
    commits: number;
    tickets: ShipsTicket[];
    moretickets?: number;
    // The open tickets of the milestone and the open milestones they can move to, the next one first.
    open: OpenShipTicket[];
    moves?: MilestoneTarget[];
    warnings: ShipsWarning[];
    untrackedmore?: number;
    unread?: string[];
    unreadtext?: ServerText[];
};

// The public release of the line waits while its milestone holds an open ticket; a candidate leaves with them listed.
export function shipsBlock(report: ShipsReport): number {
    return report?.open?.length ?? 0;
}
