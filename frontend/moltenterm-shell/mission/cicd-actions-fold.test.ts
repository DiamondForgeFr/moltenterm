// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from "vitest";
import { actionsOpenMap, actionsOpenOf, CicdActionsKey, MaxUnfoldedProjects } from "./cicd-actions-fold";

describe("the fold of a project's actions (#2697)", () => {
    it("is folded for a project the setting does not list, and unfolded for one it lists as true", () => {
        expect(actionsOpenOf(undefined, "/p/a")).toBe(false);
        expect(actionsOpenOf({}, "/p/a")).toBe(false);
        expect(actionsOpenOf({ "/p/b": true }, "/p/a")).toBe(false);
        expect(actionsOpenOf({ "/p/a": false }, "/p/a")).toBe(false);
        expect(actionsOpenOf({ "/p/a": true }, "/p/a")).toBe(true);
    });

    it("is kept per project: unfolding one project leaves the others as they were", () => {
        const first = actionsOpenMap(undefined, "/p/a", true);
        const second = actionsOpenMap(first, "/p/b", true);
        expect(second).toEqual({ "/p/a": true, "/p/b": true });
        const folded = actionsOpenMap(second, "/p/a", false);
        expect(folded).toEqual({ "/p/b": true });
        expect(actionsOpenOf(folded, "/p/a")).toBe(false);
        expect(actionsOpenOf(folded, "/p/b")).toBe(true);
    });

    it("lists only the unfolded projects, so a fold leaves no key behind and the setting is empty at rest", () => {
        expect(actionsOpenMap({ "/p/a": true }, "/p/a", false)).toEqual({});
        expect(actionsOpenMap({ "/p/a": false, "/p/b": true }, "/p/b", true)).toEqual({ "/p/b": true });
        expect(actionsOpenMap({}, "/p/a", false)).toEqual({});
    });

    it("keeps only the latest unfolded projects once there are too many", () => {
        let setting: Record<string, boolean> = {};
        for (let i = 0; i < MaxUnfoldedProjects + 5; i++) {
            setting = actionsOpenMap(setting, `/p/${i}`, true);
        }
        expect(Object.keys(setting)).toHaveLength(MaxUnfoldedProjects);
        expect(setting["/p/0"]).toBeUndefined();
        expect(setting[`/p/${MaxUnfoldedProjects + 4}`]).toBe(true);
    });

    it("moves a project that is unfolded again to the end, as the latest", () => {
        const setting = actionsOpenMap({ "/p/a": true, "/p/b": true }, "/p/a", true);
        expect(Object.keys(setting)).toEqual(["/p/b", "/p/a"]);
    });

    it("is the setting the schema declares", () => {
        expect(CicdActionsKey).toBe("moltenterm:cicdactions");
    });
});
