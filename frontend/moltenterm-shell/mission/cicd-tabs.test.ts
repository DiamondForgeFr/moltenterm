// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The CI/CD panel's tabs and where the names it had before #2699 land (#2699, epic #2693): a setting saved with "CI
// local", "CI remote" or "CD", and a caller that asks for one, reach the tab that holds what that tab held.

import { describe, expect, it } from "vitest";
import { asCicdTarget, CicdTabIds, cicdTarget, HistoryFilters, isCicdTabId, isHistoryFilter } from "./cicd-tabs";

describe("the panel's tabs", () => {
    it("are Live, Jobs, History and Builds and releases, in that order, and Live opens first", () => {
        expect([...CicdTabIds]).toEqual(["live", "jobs", "history", "builds"]);
        expect(cicdTarget(undefined)).toEqual({ tab: "live" });
    });

    it("name each tab by itself", () => {
        for (const id of CicdTabIds) {
            expect(cicdTarget(id)).toEqual({ tab: id });
            expect(isCicdTabId(id)).toBe(true);
        }
    });

    it("filter the history by everything, this computer, GitHub or what failed", () => {
        expect([...HistoryFilters]).toEqual(["all", "local", "github", "failed"]);
        expect(isHistoryFilter("github")).toBe(true);
        expect(isHistoryFilter("trunk")).toBe(false);
    });
});

describe("the names the panel's tabs had before #2699", () => {
    it("land on the tab that holds what the old tab held", () => {
        // The local CI tab listed this computer's runs; the remote CI tab, GitHub's; the CD tab is Builds and releases.
        expect(cicdTarget("local")).toEqual({ tab: "history", filter: "local" });
        expect(cicdTarget("remote")).toEqual({ tab: "history", filter: "github" });
        expect(cicdTarget("cd")).toEqual({ tab: "builds" });
    });

    it("are not tab ids any more, so the header has no tab for them", () => {
        for (const name of ["local", "remote", "cd"]) {
            expect(isCicdTabId(name)).toBe(false);
        }
    });

    it("hand out a copy, so a caller cannot change what the next one gets", () => {
        const first = cicdTarget("local");
        first.filter = "failed";
        expect(cicdTarget("local")).toEqual({ tab: "history", filter: "local" });
    });
});

describe("a value that names no tab", () => {
    it("opens Live: a setting never written, a value of a newer build, a name that is only a property of objects", () => {
        for (const value of [null, undefined, "", "bogus", 3, {}, "constructor", "__proto__", "toString"]) {
            expect(cicdTarget(value), String(value)).toEqual({ tab: "live" });
        }
    });
});

describe("a caller's request", () => {
    it("is a tab name, a retired one included, or the whole target", () => {
        expect(asCicdTarget("jobs")).toEqual({ tab: "jobs" });
        expect(asCicdTarget("cd")).toEqual({ tab: "builds" });
        expect(asCicdTarget({ tab: "history", section: "trunk" })).toEqual({ tab: "history", section: "trunk" });
        expect(asCicdTarget({ tab: "history", filter: "failed" })).toEqual({ tab: "history", filter: "failed" });
    });
});
