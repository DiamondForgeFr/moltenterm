// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The tune's words and calls (#2983, FR-MC-052): the helpers the Tune block, the nudge and the companion's band share, and the
// contract with the one engine of pkg/molten/tune (its bands, kinds, places and states, and the commands of the mission
// route), so that a change on one side that the other does not follow fails here and not on a developer's screen.

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
    MissionCiTuneApplyCommand,
    MissionCiTuneCommand,
    MissionCiTuneNudgeAckCommand,
    MissionCiTuneNudgeCommand,
    MissionCiTuneOpenCommand,
    MissionCiTuneSettleCommand,
} from "./ci-tune-client";
import {
    bandKey,
    openCount,
    opensSettings,
    placeKey,
    proposalsOf,
    settingValue,
    settledOf,
    shownBands,
    tooFewRuns,
    TuneBands,
    tuneKeyOf,
    TuneMinRuns,
    type TuneProposal,
    type TuneResult,
    type TuneSettled,
} from "./ci-tune-model";

// Read while the file is collected, which has no timeout (AGENTS.md, "Load-proof tests").
const read = (...parts: string[]) => fs.readFileSync(path.resolve(__dirname, ...parts), "utf8");
const GoTune = read("../../../pkg/molten/tune/tune.go");
const GoCollector = read("../../../pkg/molten/mission/collector.go");
const TsModel = read("ci-tune-model.ts");

function goConsts(prefix: string): string[] {
    return [...GoTune.matchAll(/^\s*([A-Za-z]+)\s*=\s*"([^"]+)"/gm)]
        .filter((m) => m[1].startsWith(prefix))
        .map((m) => m[2])
        .sort();
}

function tsUnion(name: string): string[] {
    const start = TsModel.indexOf(`export type ${name} =`);
    const end = TsModel.indexOf(";", start);
    return [...TsModel.slice(start, end).matchAll(/"([^"]+)"/g)].map((m) => m[1]).sort();
}

const proposal = (partial: Partial<TuneProposal>): TuneProposal => ({
    id: "slots",
    band: "budget",
    kind: "slots",
    title: "Lower the heavy-work slots to 1",
    why: "why",
    gain: "gain",
    ...partial,
});

const settled = (partial: Partial<TuneSettled>): TuneSettled => ({
    id: "slots",
    band: "budget",
    kind: "slots",
    state: "applied",
    at: 1,
    title: "Lower the heavy-work slots to 1",
    undo: true,
    ...partial,
});

const result = (partial: Partial<TuneResult>): TuneResult => ({
    dir: "/p",
    at: 1,
    read: {
        runs: 20,
        days: 7,
        runners: [],
        runnersknown: true,
        slots: 2,
        agents: 6,
        keptcores: 2,
        keptmem: 0,
        agentmem: 0,
        agentmemfrom: "",
    },
    proposals: [],
    settled: [],
    nothing: false,
    ...partial,
});

describe("the contract with the Go engine", () => {
    it("has the engine's bands, in its order", () => {
        expect([...TuneBands].sort()).toEqual(goConsts("Band"));
        expect(GoTune).toContain("var Bands = []string{BandPlacement, BandBudget, BandSystem}");
        expect([...TuneBands]).toEqual(["placement", "budget", "system"]);
    });

    it("has the engine's kinds, places and states", () => {
        expect(tsUnion("TuneKind")).toEqual(goConsts("Kind"));
        expect(tsUnion("TunePlace")).toEqual(goConsts("Place"));
        expect(tsUnion("TuneState")).toEqual(goConsts("State"));
    });

    it("asks for the same number of runs as the engine", () => {
        expect(GoTune).toContain(`MinRuns = ${TuneMinRuns}`);
    });

    it("calls the mission route's commands by their names", () => {
        const goCommand = (name: string) => GoCollector.match(new RegExp(`${name}\\s*=\\s*"([^"]+)"`))?.[1];
        expect(MissionCiTuneCommand).toBe(goCommand("CiTuneCommand"));
        expect(MissionCiTuneApplyCommand).toBe(goCommand("CiTuneApplyCommand"));
        expect(MissionCiTuneSettleCommand).toBe(goCommand("CiTuneSettleCommand"));
        expect(MissionCiTuneOpenCommand).toBe(goCommand("CiTuneOpenCommand"));
        expect(MissionCiTuneNudgeCommand).toBe(goCommand("CiTuneNudgeCommand"));
        expect(MissionCiTuneNudgeAckCommand).toBe(goCommand("CiTuneNudgeAckCommand"));
    });
});

describe("the proposals by band", () => {
    const answer = result({
        proposals: [
            proposal({ id: "place:gotest", band: "placement", kind: "place" }),
            proposal({ id: "slots" }),
            proposal({ id: "cores", kind: "cores" }),
        ],
        settled: [settled({ id: "devtools", band: "system", kind: "devtools", undo: false, state: "done" })],
    });

    it("lists a band's proposals and its answers apart", () => {
        expect(proposalsOf(answer, "budget").map((p) => p.id)).toEqual(["slots", "cores"]);
        expect(proposalsOf(answer, "placement").map((p) => p.id)).toEqual(["place:gotest"]);
        expect(settledOf(answer, "system").map((s) => s.id)).toEqual(["devtools"]);
        expect(settledOf(answer, "budget")).toEqual([]);
    });

    it("shows a band that holds a proposal or an answer, in the engine's order, and none else", () => {
        expect(shownBands(answer)).toEqual(["placement", "budget", "system"]);
        expect(shownBands(result({ proposals: [proposal({})] }))).toEqual(["budget"]);
        expect(shownBands(result({}))).toEqual([]);
        expect(shownBands(null)).toEqual([]);
    });

    it("counts the proposals still open, never the answers", () => {
        expect(openCount(answer)).toBe(3);
        expect(openCount(result({ settled: [settled({})] }))).toBe(0);
        expect(openCount(null)).toBe(0);
    });

    it("opens the system's settings and applies every other band in the window", () => {
        expect(opensSettings({ band: "system" })).toBe(true);
        expect(opensSettings({ band: "budget" })).toBe(false);
        expect(opensSettings({ band: "placement" })).toBe(false);
    });
});

describe("what a window says of a reading", () => {
    it("says too few runs below the number a proposal needs, and not at it", () => {
        expect(tooFewRuns(result({ read: { ...result({}).read, runs: TuneMinRuns - 1 } }))).toBe(true);
        expect(tooFewRuns(result({ read: { ...result({}).read, runs: TuneMinRuns } }))).toBe(false);
        expect(tooFewRuns(null)).toBe(false);
    });

    it("writes back the number a setting gets, and automatic for the agents", () => {
        expect(settingValue(proposal({ kind: "slots", after: 1 }))).toBe("1");
        expect(settingValue(proposal({ kind: "cores", after: 3 }))).toBe("3");
        expect(settingValue(proposal({ kind: "agents", after: 0 }))).toBe("auto");
    });

    it("names the places and the bands by keys, an unknown place being this computer", () => {
        expect(placeKey("remote")).toBe("mc.tune.place.remote");
        expect(placeKey("loaded")).toBe("mc.tune.place.loaded");
        expect(placeKey("local")).toBe("mc.tune.place.local");
        expect(placeKey(undefined)).toBe("mc.tune.place.local");
        expect(bandKey("system")).toBe("mc.tune.bands.system");
    });

    it("makes a test id of a proposal's id", () => {
        expect(tuneKeyOf("place:go test")).toBe("place-go-test");
        expect(tuneKeyOf("slots")).toBe("slots");
    });
});
