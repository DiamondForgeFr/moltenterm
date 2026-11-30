// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { closingTicket, ticketOfBranch, ticketOfPr } from "./ticket-ref";

type BranchCase = { branch: string; ticket: number };
type PrCase = { closing: number[]; branch: string; ticket: number; from: string };
type Cases = {
    default: BranchCase[];
    naming: { patterns: Record<string, string>; cases: BranchCase[] };
    pr: PrCase[];
};

// The cases pkg/molten/ticketref reads too: the two resolvers cannot drift apart.
const cases: Cases = JSON.parse(
    readFileSync(join(__dirname, "..", "..", "pkg", "molten", "ticketref", "testdata", "branches.json"), "utf8")
);

describe("ticket-ref (#2700)", () => {
    it("reads the default naming", () => {
        for (const c of cases.default) {
            expect([c.branch, ticketOfBranch(c.branch)]).toEqual([c.branch, c.ticket]);
            expect([c.branch, ticketOfBranch(c.branch, {})]).toEqual([c.branch, c.ticket]);
        }
    });

    it("reads the project's naming first, then the default one", () => {
        for (const c of cases.naming.cases) {
            expect([c.branch, ticketOfBranch(c.branch, cases.naming.patterns)]).toEqual([c.branch, c.ticket]);
        }
    });

    it("takes a pull request's closing issue before its branch", () => {
        for (const c of cases.pr) {
            expect(ticketOfPr(c.closing, c.branch)).toEqual({ ticket: c.ticket, from: c.from });
        }
    });

    it("reads nothing from nothing", () => {
        expect(ticketOfBranch(undefined)).toBe(0);
        expect(ticketOfBranch(null, null)).toBe(0);
        expect(closingTicket(undefined)).toBe(0);
        expect(ticketOfPr(undefined, undefined)).toEqual({ ticket: 0, from: "" });
    });
});
