// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The open release line as the collector hands it to the Project panel (FR-REL-010): mirrors LineFacts in
// pkg/molten/release/linefacts.go. The panel reads it from the project's snapshot and makes no git or GitHub call of its
// own; the commands below act on it.

import type { ServerText } from "../i18n/server-text";

// The state of a fix of the line: on the trunk, a carry pull request open, no carry yet, or a carry that conflicts.
export type LineFixState = "carried" | "carrying" | "pending" | "conflict";

export type LineCarry = { number: number; url: string; state: string; branch: string };

// What handing a conflicting carry to the project's coding agent needs (CarryConflictFacts in pkg/molten/release).
export type LineConflict = {
    files: string[];
    branch: string;
    commits: string[];
    mainline?: number;
    prtitle?: string;
    source?: string;
};

export type LineFix = {
    ticket?: number;
    title: string;
    source: "pr" | "push";
    pr?: number;
    prurl?: string;
    sha: string;
    // RFC 3339.
    at?: string;
    state: LineFixState;
    carry?: LineCarry;
    conflict?: LineConflict;
    ref: string;
};

// A ticket of the frozen milestone closed on the trunk after the freeze that the line lacks: "Carry to the RC".
export type LineOffer = {
    ticket: number;
    title: string;
    commits: { sha: string; subject: string }[];
    state: "pending" | "carrying";
    carry?: LineCarry;
};

export type LineFacts = {
    name: string;
    version: string;
    trunk: string;
    commit: string;
    // The head's date (RFC 3339) and subject: a build made from it is placed by them when no fix or candidate names it.
    commitdate?: string;
    commitsubject?: string;
    cut: string;
    cutdate?: string;
    milestone?: string;
    since?: string;
    // -1 when git could not count them.
    tickets: number;
    fixes: LineFix[];
    notontrunk: number;
    toline: LineOffer[];
    // The trunk's changes since the line forked from it; -1 when git could not count them.
    waiting: number;
    waitingkinds: { feat: number; fix: number; other: number };
    waitingshas?: string[];
    warnings?: string[];
    warningstext?: ServerText[];
};

// Must match release.FreezeResult in pkg/molten/mission/line_actions.go.
export type FreezeResult = { line: string; version: string; commit: string };

// Must match release.CarryResult.
export type CarryToLineResult = {
    state: string;
    ticket?: number;
    from: string;
    to: string;
    branch?: string;
    pr?: number;
    url?: string;
};
