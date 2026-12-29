// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it, vi } from "vitest";

// The marker reads the builds' facts in an effect, which a render never runs: its two states (the facts, then the error of
// a build the developer asked for) are given in the order it declares them.
const mocks = vi.hoisted(() => ({ states: [] as any[] }));
vi.mock("react", async (original) => ({
    ...(await original<typeof import("react")>()),
    useState: () => [mocks.states.shift(), vi.fn()],
    useEffect: () => {},
}));
vi.mock("../i18n/i18n", async (original) => ({
    ...(await original<typeof import("../i18n/i18n")>()),
    useT: () => (key: string, vars?: Record<string, any>) => (vars ? `${key} ${JSON.stringify(vars)}` : key),
}));

import type { BuildsFacts } from "../mission/builds-model";
import type { RunRecord } from "../mission/mission-model";
import { MoltenButton } from "../suite/button";
import { GoldMarker } from "./gold-marker";

const Line = { name: "rc-1.2.0", version: "1.2.0", commit: "7c2e4b1d0f3a9e8b6c5d4a3b2c1d0e9f8a7b6c5d" };
const Gold = { id: "gold", title: "Gold", kind: "gold" };
const Installed = { commit: "5a4b3c2d1e0f9a8b7c6d5e4f3a2b1c0d9e8f7a6b", branch: "rc-1.2.0", known: true, online: true };

function facts(gold: object, extra: Partial<BuildsFacts> = {}): BuildsFacts {
    return {
        trunk: "develop",
        builds: [Gold],
        line: Line,
        gold: { current: false, count: 0, ...Installed, ...gold },
        ...extra,
    };
}

function run(state: string, stepid = "gold"): RunRecord {
    return {
        id: "r1",
        dir: "/p",
        kind: "build",
        stepid,
        command: "",
        startedat: 0,
        state,
        phases: [],
        logsize: 0,
        commit: Line.commit,
    } as RunRecord;
}

function marker(state: BuildsFacts, runs: RunRecord[] = [], error: string = null) {
    mocks.states = [state, error];
    const startBuild = vi.fn(async (_id: string, _build?: any) => "");
    const element = GoldMarker({ dir: "/p", gitAt: 1, runs, startBuild, heading: <span>Gold</span> });
    return { element, startBuild };
}

function findAll(node: any, predicate: (node: any) => boolean): any[] {
    if (node == null || typeof node !== "object") return [];
    if (Array.isArray(node)) return node.flatMap((child) => findAll(child, predicate));
    return [...(predicate(node) ? [node] : []), ...findAll(node.props?.children, predicate)];
}
const byId = (element: any, id: string) => findAll(element, (node) => node.props?.["data-testid"] === id)[0];
const text = (node: any) => JSON.stringify(node?.props?.children ?? "");

describe("the gold marker of the Project panel (FR-REL-009 AC-5)", () => {
    it("draws nothing while no line is open, no gold was delivered or the project builds no gold", () => {
        expect(marker(null).element).toBeNull();
        expect(marker({ trunk: "develop", builds: [Gold], gold: undefined, line: Line }).element).toBeNull();
        expect(marker({ ...facts({}), line: undefined }).element).toBeNull();
        expect(marker({ ...facts({}), builds: [{ id: "rc", kind: "rc" }] }).element).toBeNull();
    });

    it("says how many fixes came since the installed gold, and offers a new gold without building one", () => {
        const { element, startBuild } = marker(facts({ count: 3, tickets: [34, 33, 31] }));
        expect(element.props["data-state"]).toBe("behind");
        expect(text(byId(element, "gold-marker-built"))).toContain("rc-1.2.0 · 5a4b3c2");
        expect(text(byId(element, "gold-marker-since"))).toContain("3 fixes since this gold: #34, #33, #31");
        expect(byId(element, "gold-marker-build")).toBeTruthy();
        expect(startBuild).not.toHaveBeenCalled();
    });

    it("builds the line's head when the developer asks for it, and only then", () => {
        const { element, startBuild } = marker(facts({ count: 1, tickets: [34] }));
        const button = findAll(element, (node) => node.type === MoltenButton)[0];
        button.props.onClick();
        expect(startBuild).toHaveBeenCalledExactlyOnceWith("gold", { source: "line" });
    });

    it("has no new gold to offer when the gold is the line's head", () => {
        const { element } = marker(facts({ current: true }));
        expect(element.props["data-state"]).toBe("current");
        expect(text(byId(element, "gold-marker-since"))).toContain("Up to date with rc-1.2.0");
        expect(byId(element, "gold-marker-build")).toBeUndefined();
    });

    it("says a gold of another branch is not the line's, and offers the line's", () => {
        const { element } = marker(facts({ online: false, branch: "develop" }));
        expect(element.props["data-state"]).toBe("other");
        expect(text(byId(element, "gold-marker-built"))).toContain("develop · 5a4b3c2");
        expect(byId(element, "gold-marker-build")).toBeTruthy();
    });

    it("follows the gold build that runs instead of offering another", () => {
        const { element } = marker(facts({ count: 2 }), [run("running")]);
        expect(element.props["data-state"]).toBe("building");
        expect(text(byId(element, "gold-marker-built"))).toContain("project.gold.building");
        expect(text(byId(element, "gold-marker-built"))).toContain("7c2e4b1");
        expect(byId(element, "gold-marker-since").props.children).toBe("project.gold.followed");
        expect(byId(element, "gold-marker-build")).toBeUndefined();
    });

    it("offers a new gold again once the run is over, and ignores the run of another build", () => {
        expect(marker(facts({ count: 2 }), [run("success")]).element.props["data-state"]).toBe("behind");
        expect(marker(facts({ count: 2 }), [run("running", "rc")]).element.props["data-state"]).toBe("behind");
    });

    it("says why a build was refused", () => {
        const { element } = marker(facts({ count: 2 }), [], "a gold build is already running");
        expect(text(byId(element, "gold-marker-error"))).toContain("a gold build is already running");
    });
});
