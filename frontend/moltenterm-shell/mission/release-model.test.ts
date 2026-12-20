// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from "vitest";
import type { ReleaseProposal, ReleaseProposals } from "./next-release";
import {
    lineRefusal,
    MaxListedMilestoneIssues,
    milestoneWarning,
    preparationSteps,
    releaseBaseOf,
    releaseChoiceTag,
    releaseNote,
    releasePlan,
} from "./release-model";

// The collector's answer, as `molten release plan` and the window read it (pkg/molten/release/proposal.go). The rule that
// makes it is Go's and has its own vectors; the window words what it is handed.
function proposal(over: Partial<ReleaseProposal> = {}): ReleaseProposal {
    return { channel: "public", how: "derived", reason: "", ...over };
}

function proposals(publicOver: Partial<ReleaseProposal>, rcOver: Partial<ReleaseProposal> = {}): ReleaseProposals {
    return {
        public: proposal(publicOver),
        rc: proposal({ channel: "rc", ...publicOver, ...rcOver }),
    };
}

const commit = (subject: string) => ({ subject });

describe("Release menu (FR-MC-015)", () => {
    it("offers the collector's candidate, and asks for the first public number", () => {
        const names = ["v1.0.0-1", "v1.0.0-2"];
        const plan = releasePlan(
            proposals(
                { how: "decision", base: "1.0.0", version: "1.0.0", tag: "v1.0.0", reason: "A choice." },
                { version: "1.0.0-3", tag: "v1.0.0-3" }
            ),
            names
        );
        expect(plan).toMatchObject({
            rc: "v1.0.0-3",
            publicVersion: "1.0.0",
            publicIsDecision: true,
            reason: "First public release: a choice, not a calculation.",
            prefix: "v",
        });
        expect(releaseChoiceTag(plan, "rc", "")).toBe("v1.0.0-3");
        expect(releaseChoiceTag(plan, "public", "1.0.0")).toBe("v1.0.0");
        expect(releaseChoiceTag(plan, "public", "1.0")).toBeNull();
        expect(releaseChoiceTag(plan, null, "1.0.0")).toBeNull();
    });

    it("has no plan while the snapshot holds no proposal", () => {
        expect(releasePlan(undefined, [])).toBeNull();
        expect(releasePlan({ public: proposal(), rc: undefined }, [])).toBeNull();
        expect(releaseChoiceTag(null, "public", "1.0.0")).toBeNull();
    });

    it("starts the tag the collector proposes, in the project's format (#1155)", () => {
        const names = ["v1.0.1", "v1.1.0-1", "v1.1.0-2"];
        const rcdot = { tagprefix: "v", rcformat: "rcdot" };
        const plan = releasePlan(
            proposals(
                { base: "1.1.0", version: "1.1.0", tag: "v1.1.0" },
                { version: "1.1.0-rc.3", tag: "v1.1.0-rc.3" }
            ),
            names,
            rcdot
        );
        expect(plan.rc).toBe("v1.1.0-rc.3");
        expect(releaseChoiceTag(plan, "rc", "")).toBe("v1.1.0-rc.3");
        expect(releaseChoiceTag(plan, "public", "")).toBe("v1.1.0");
        expect(releaseBaseOf(rcdot, "v1.1.0-rc.3")).toBe("1.1.0");
    });

    it("words a number the commits derive, and the case where nothing is worth a release", () => {
        const names = ["v1.2.0"];
        const derived = releasePlan(
            proposals(
                {
                    how: "derived",
                    base: "1.3.0",
                    version: "1.3.0",
                    tag: "v1.3.0",
                    level: "minor",
                    lastpublic: "v1.2.0",
                },
                { version: "1.3.0-1", tag: "v1.3.0-1" }
            ),
            names,
            {},
            [commit("feat(#3): a thing")]
        );
        expect(derived.rc).toBe("v1.3.0-1");
        expect(derived.publicVersion).toBe("1.3.0");
        expect(derived.publicIsDecision).toBe(false);
        expect(derived.level).toBe("minor");
        expect(derived.reason).toBe("1 new feature");
        expect(derived.sourceText).toBe("");
        const nothing = releasePlan(proposals({ how: "refused", lastpublic: "v1.2.0", reason: "nothing" }), names, {}, [
            commit("chore(#4): tidy"),
        ]);
        expect(nothing.rc).toBe("");
        expect(nothing.publicVersion).toBe("");
        expect(nothing.reason).toMatch(/^Nothing a user would see since v1.2.0 /);
        expect(releaseChoiceTag(nothing, "public", "")).toBeNull();
    });

    it("says where a number comes from when it is a line's or a milestone's, and the commits' suggestion only as a note", () => {
        const names = ["v1.1.0"];
        const line = releasePlan(
            proposals(
                {
                    how: "line",
                    base: "1.2.0",
                    version: "1.2.0",
                    tag: "v1.2.0",
                    level: "minor",
                    source: "rc-1.2.0",
                    commitssuggest: "2.0.0",
                    commitslevel: "major",
                    understates: true,
                },
                { version: "1.2.0-2", tag: "v1.2.0-2" }
            ),
            names
        );
        expect(line).toMatchObject({ how: "line", publicTag: "v1.2.0", rc: "v1.2.0-2", level: "minor" });
        expect(line.reason).toBe("The number frozen on rc-1.2.0.");
        expect(line.commitsNote).toBe(
            "The commits alone would suggest v2.0.0 (a major version): this number understates the changes."
        );
        const milestone = releasePlan(
            proposals({ how: "milestone", base: "1.2.0", version: "1.2.0", tag: "v1.2.0", source: "1.2.0" }),
            names
        );
        expect(milestone.reason).toBe("The number of milestone 1.2.0.");
        expect(milestone.commitsNote).toBe("");
    });

    it("offers a line's version and no other, and says why when the proposal is not the line's", () => {
        const names = ["v1.1.0", "v1.2.0"];
        const open = releasePlan(proposals({ how: "line", base: "1.2.0", tag: "v1.2.0" }), names);
        expect(lineRefusal(open, "1.2.0")).toBeNull();
        const taken = releasePlan(proposals({ how: "refused", base: "1.2.0", tag: "v1.2.0" }), names);
        expect(lineRefusal(taken, "1.2.0")).toBe("v1.2.0 is already published: the RC has nothing left to release.");
        expect(lineRefusal(null, "1.2.0")).toBeNull();
    });

    it("says what starts right away", () => {
        const steps = [
            { id: "warm", title: "Warm the cache", phase: "prepare" as const, run: "x" },
            { id: "promote", title: "Promote develop", phase: "prepare" as const, run: "x" },
            { id: "cut", phase: "cut" as const, run: "x" },
        ];
        expect(preparationSteps(steps).map((s) => s.id)).toEqual(["warm", "promote"]);
        expect(
            preparationSteps([
                { id: "a", run: "x" },
                { id: "b", run: "x" },
            ]).map((s) => s.id)
        ).toEqual(["a"]);
        expect(releaseNote(steps)).toBe(
            "The preparation starts right away: Warm the cache, Promote develop. Each next step will wait for your click in the Project view."
        );
        expect(releaseNote([{ id: "cut", phase: "cut", run: "x" }])).toMatch(/^Nothing runs right away/);
    });

    it("numbers releases with the project's tag prefix, even one holding a dash", () => {
        const rules = { tagprefix: "release-" };
        const plan = releasePlan(
            proposals({ base: "2.0.1", version: "2.0.1", tag: "release-2.0.1" }, { tag: "release-2.0.1-1" }),
            ["release-2.0.0", "release-2.1.0-1", "v9.9.9"],
            rules
        );
        expect(plan.prefix).toBe("release-");
        expect(plan.rc).toBe("release-2.0.1-1");
        expect(releaseChoiceTag(plan, "public", "2.0.1")).toBe("release-2.0.1");
    });

    it("refuses a first public number below versions.firstpublic", () => {
        const rules = { tagprefix: "v", firstpublic: "1.0.0" };
        const plan = releasePlan(
            proposals(
                { how: "decision", base: "1.0.0", version: "1.0.0", tag: "v1.0.0" },
                { version: "1.0.0-1", tag: "v1.0.0-1" }
            ),
            ["v0.14.5"],
            rules
        );
        expect(plan.rc).toBe("v1.0.0-1");
        expect(plan.publicVersion).toBe("1.0.0");
        expect(releaseChoiceTag(plan, "public", "0.15.0")).toBeNull();
        expect(releaseChoiceTag(plan, "public", "1.0.0")).toBe("v1.0.0");
        expect(releaseChoiceTag(plan, "public", "")).toBeNull();
    });
});

describe("the milestone a release ships", () => {
    const rules = { tagprefix: "v", firstpublic: "1.0.0" };

    it("reads the public version a tag leads to", () => {
        expect(releaseBaseOf(rules, "v1.0.0-3")).toBe("1.0.0");
        expect(releaseBaseOf(rules, "v1.2.0")).toBe("1.2.0");
        expect(releaseBaseOf(rules, "v0.14.5")).toBeNull();
        expect(releaseBaseOf(rules, null)).toBeNull();
    });

    it("lists open issues as a warning for a project with no open RC", () => {
        const issues = Array.from({ length: MaxListedMilestoneIssues + 2 }, (_, i) => ({
            number: 40 + i,
            title: `Issue ${i}`,
            url: "",
        }));
        const warning = milestoneWarning("1.0.0", { number: 12, title: "1.0.0", url: "", opencount: 8, issues });
        expect(warning.warn).toBe(true);
        expect(warning.text).toContain("8 open issues");
        expect(warning.issues).toHaveLength(MaxListedMilestoneIssues);
        expect(warning.more).toBe(2);
    });

    it("says when nothing is left open, or when there is no milestone", () => {
        const done = milestoneWarning("1.0.0", { number: 12, title: "1.0.0", url: "", opencount: 0, issues: [] });
        expect(done.warn).toBe(false);
        expect(done.text).toContain("no issue left open");
        const none = milestoneWarning("1.1.0", null);
        expect(none.warn).toBe(false);
        expect(none.text).toBe("No open milestone for 1.1.0.");
    });
});
