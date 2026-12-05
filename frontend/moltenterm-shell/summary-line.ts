// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What every block summary is made of (#2641): the words a surface's summary functions are given (its `t` and `tCount`,
// so the functions stay pure and testable), and the line they join their parts into. A part with nothing to say is left
// out, never written as zero, and a summary with nothing to say at all is undefined: the block then has no summary and no
// filler. The parts are joined with the " · " the group headers use.

export type SummaryVars = Record<string, string | number>;

export type SummaryWords = {
    t: (key: string, vars?: SummaryVars) => string;
    tc: (key: string, count: number, vars?: SummaryVars) => string;
};

export type SummaryPart = string | false | null | undefined;

const Separator = " · ";

export function summaryLine(parts: SummaryPart[]): string | undefined {
    const kept = parts.filter((p): p is string => typeof p === "string" && p !== "");
    return kept.length === 0 ? undefined : kept.join(Separator);
}
