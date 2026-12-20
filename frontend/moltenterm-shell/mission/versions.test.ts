// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from "vitest";
import { RawTag } from "./mission-model";
import { readableSubject, releaseState, treeRules } from "./versions";

const tag = (name: string, date: string): RawTag => ({ name, sha: name, date, notes: null, notesInternal: null });
const commit = (subject: string) => ({ sha: subject, date: "2026-09-01T00:00:00Z", subject });

// The number of the next release is not here (FR-REL-011): the collector hands it over, from one rule in Go, and
// release-model.test.ts, next-station-model.test.ts and the Go vectors cover it.
describe("releaseState", () => {
    it("carries no version of its own: only the last releases and what waits", () => {
        const state = releaseState([tag("v1.0.0-6", "2026-09-20T00:00:00Z")], []);
        expect(Object.keys(state).sort()).toEqual(["lastPublic", "lastRc", "pending"]);
        expect(state.lastRc.name).toBe("v1.0.0-6");
        expect(state.lastPublic).toBeNull();
    });

    it("ignores the tags below versions.firstpublic", () => {
        const state = releaseState(
            [tag("v0.14.5", "2026-09-01T00:00:00Z"), tag("v0.14.4-1", "2026-08-01T00:00:00Z")],
            [],
            treeRules({ tagPrefix: "v", firstPublic: "1.0.0" })
        );
        expect(state.lastPublic).toBeNull();
        expect(state.lastRc).toBeNull();
    });

    it("splits what is pending", () => {
        const state = releaseState(
            [tag("v1.0.0", "2026-09-01T00:00:00Z"), tag("v1.1.0-1", "2026-09-10T00:00:00Z")],
            [commit("feat(#2): b"), commit("fix(#3): c"), commit("chore: d")]
        );
        expect(state.pending).toMatchObject({ total: 3, other: 1 });
        expect(state.pending.feat).toHaveLength(1);
    });

    it("reads the last releases in semver order, not by date", () => {
        const state = releaseState(
            [
                tag("v1.10.0", "2026-09-01T00:00:00Z"),
                tag("v1.9.0", "2026-09-20T00:00:00Z"),
                tag("v1.11.0-2", "2026-09-02T00:00:00Z"),
                tag("v1.11.0-10", "2026-09-01T00:00:00Z"),
            ],
            []
        );
        expect(state.lastPublic.name).toBe("v1.10.0");
        expect(state.lastRc.name).toBe("v1.11.0-10");
    });
});

describe("helpers", () => {
    it("reads a subject's ticket", () => {
        expect(readableSubject("feat(#31): panels")).toEqual({ ticket: "31", text: "panels" });
        expect(readableSubject("Merge pull request")).toEqual({ ticket: null, text: "Merge pull request" });
    });
});
