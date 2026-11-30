// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
    CicdLive,
    cicdProgress,
    MissionCicdDismissCommand,
    MissionCicdEvent,
    MissionCicdLiveCommand,
    MissionCicdPlanCommand,
    newestCicdLive,
} from "./cicd-live-client";

// The Go files and the TypeScript ones are read while the file is collected, which has no timeout (AGENTS.md, "Load-proof
// tests").
const read = (...parts: string[]) => fs.readFileSync(path.resolve(__dirname, ...parts), "utf8");
const GoTypes = read("../../../pkg/molten/mission/cicd_types.go");
const TsTypes = read("cicd-live-client.ts");

// The types the answer holds that are declared elsewhere, in Go and in TypeScript.
const Nested = [
    { name: "WorkflowTrigger", go: read("../../../pkg/molten/mission/cijobs.go"), ts: read("ci-jobs-model.ts") },
    { name: "BuildVerify", go: read("../../../pkg/molten/mission/builds_verify.go"), ts: read("mission-model.ts") },
    { name: "ReleaseSession", go: read("../../../pkg/molten/mission/release.go"), ts: read("release-model.ts") },
    {
        name: "Text",
        tsName: "ServerText",
        go: read("../../../pkg/molten/uimsg/uimsg.go"),
        ts: read("../i18n/server-text.ts"),
    },
];

// The words a group of Go constants take (CicdStateRunning = "running"), by the prefix of their names.
function goConsts(source: string, prefix: string): string[] {
    return [...source.matchAll(/^\s*(Cicd[A-Za-z]+)\s*=\s*"([^"]+)"/gm)]
        .filter((m) => m[1].startsWith(prefix))
        .map((m) => m[2])
        .sort();
}

// The words of a TypeScript union of strings.
function tsUnion(source: string, name: string): string[] {
    const start = source.indexOf(`export type ${name} =`);
    if (start < 0) {
        return null;
    }
    const end = source.indexOf(";", start);
    return [...source.slice(start, end).matchAll(/"([^"]+)"/g)].map((m) => m[1]).sort();
}

// Each union of the client and the Go constants it mirrors.
const Enums: [string, string][] = [
    ["CicdState", "CicdState"],
    ["CicdStepStatus", "CicdStep"],
    ["CicdSource", "CicdSource"],
    ["CicdPlace", "CicdPlace"],
    ["CicdActionKind", "CicdAction"],
    ["CicdTrigger", "CicdTrigger"],
    ["CicdJobKind", "CicdJob"],
];

// The JSON names of a Go struct's fields.
function goFields(source: string, name: string): string[] {
    const match = new RegExp(`type ${name} struct \\{([\\s\\S]*?)\\n\\}`).exec(source);
    if (match == null) {
        return null;
    }
    return [...match[1].matchAll(/`json:"([^",]+)/g)].map((m) => m[1]).sort();
}

// The names of the fields of a TypeScript object type, at its own level.
function tsFields(source: string, name: string): string[] {
    const start = source.indexOf(`export type ${name} = {`);
    if (start < 0) {
        return null;
    }
    const text = source
        .slice(start)
        .split("\n")
        .map((line) => line.replace(/\/\/.*$/, ""))
        .join("\n");
    let depth = 0;
    let level = "";
    let begun = false;
    for (const ch of text.slice(text.indexOf("{"))) {
        if (ch === "{") {
            depth++;
            begun = true;
            if (depth > 1) {
                level += " ";
                continue;
            }
            continue;
        }
        if (ch === "}") {
            depth--;
            if (begun && depth === 0) {
                break;
            }
            level += " ";
            continue;
        }
        if (depth === 1) {
            level += ch;
        }
    }
    return [...level.matchAll(/(?:^|[;,\s])([a-z]+)\??\s*:/g)].map((m) => m[1]).sort();
}

const Mirrored = [
    "CicdStep",
    "CicdSubstep",
    "CicdNow",
    "CicdFailure",
    "CicdPr",
    "CicdRerunKey",
    "CicdRun",
    "CicdSummary",
    "CicdLast",
    "CicdLive",
    "CicdAction",
    "CicdJob",
    "CicdNext",
    "CicdPlan",
];

describe("the CI/CD live answer's client", () => {
    it("names the commands and the event as wavesrv does", () => {
        const goConst = (name: string) => new RegExp(`${name}\\s*=\\s*"([^"]+)"`).exec(GoTypes)?.[1];
        expect(MissionCicdLiveCommand).toBe(goConst("CicdLiveCommand"));
        expect(MissionCicdDismissCommand).toBe(goConst("CicdDismissCommand"));
        expect(MissionCicdPlanCommand).toBe(goConst("CicdPlanCommand"));
        expect(MissionCicdEvent).toBe(goConst("CicdEvent"));
    });

    it("reads the fields of a type at its own level", () => {
        const source =
            "export type X = {\n  a: number;\n  // b: not this\n  b?: string;\n  c: { d: number; e?: string };\n  f: A | B;\n};";
        expect(tsFields(source, "X")).toEqual(["a", "b", "c", "f"]);
        expect(goFields('type X struct {\n\tA int `json:"a"`\n\tB int `json:"bee,omitempty"`\n}', "X")).toEqual([
            "a",
            "bee",
        ]);
    });

    for (const name of Mirrored) {
        it(`${name} has the fields of its Go struct`, () => {
            const go = goFields(GoTypes, name);
            const ts = tsFields(TsTypes, name);
            expect(go, `${name} in cicd_types.go`).not.toBeNull();
            expect(ts, `${name} in cicd-live-client.ts`).not.toBeNull();
            expect(go.length).toBeGreaterThanOrEqual(2);
            expect(ts).toEqual(go);
        });
    }

    for (const [name, prefix] of Enums) {
        it(`${name} has the words of its Go constants`, () => {
            const go = goConsts(GoTypes, prefix);
            const ts = tsUnion(TsTypes, name);
            expect(ts, `${name} in cicd-live-client.ts`).not.toBeNull();
            expect(go.length).toBeGreaterThanOrEqual(2);
            expect(ts).toEqual(go);
        });
    }

    for (const nested of Nested) {
        it(`${nested.tsName ?? nested.name}, which the answer holds, has the fields of its Go struct`, () => {
            const go = goFields(nested.go, nested.name);
            const ts = tsFields(nested.ts, nested.tsName ?? nested.name);
            expect(go, `${nested.name} in Go`).not.toBeNull();
            expect(ts, `${nested.tsName ?? nested.name} in TypeScript`).not.toBeNull();
            expect(ts).toEqual(go);
        });
    }

    it("reads the words of a union at its own place", () => {
        expect(tsUnion('export type X =\n    | "b"\n    | "a";\nexport type Y = "z";', "X")).toEqual(["a", "b"]);
        expect(
            goConsts('\tCicdStateRunning = "running"\n\tCicdStepTodo = "todo"\n\tCicdEvent = "e:x"', "CicdState")
        ).toEqual(["running"]);
    });

    it("computes a run's progress from its start and its usual time as the clock moves", () => {
        const run = { state: "running" as const, startedat: 1000, usualms: 10000, progress: 0.5 };
        expect(cicdProgress(run, 6000)).toBeCloseTo(0.5);
        expect(cicdProgress(run, 1000)).toBe(0.02);
        expect(cicdProgress(run, 99999)).toBe(0.98);
        expect(cicdProgress({ ...run, usualms: 0 }, 6000)).toBe(0.5);
        expect(cicdProgress({ ...run, usualms: 0, progress: undefined }, 6000)).toBe(-1);
        expect(cicdProgress({ ...run, state: "success" }, 6000)).toBe(-1);
    });

    const live = (rev: number, at: number, dir = "/p"): CicdLive => ({
        dir,
        rev,
        at,
        githublive: false,
        runs: [],
        queued: [],
        recent: [],
        summary: { running: 0, failed: 0, queued: 0 },
        lasts: {},
    });

    it("keeps the newest answer when events arrive out of order", () => {
        expect(newestCicdLive(null, live(1, 10)).rev).toBe(1);
        expect(newestCicdLive(live(5, 50), live(4, 49)).rev).toBe(5);
        expect(newestCicdLive(live(5, 50), live(6, 60)).rev).toBe(6);
        expect(newestCicdLive(live(5, 50), null).rev).toBe(5);
    });

    it("takes an answer whose counter started again after wavesrv restarted", () => {
        expect(newestCicdLive(live(40, 1000), live(1, 2000)).rev).toBe(1);
    });

    it("never mixes two projects", () => {
        expect(newestCicdLive(live(9, 90, "/a"), live(1, 10, "/b")).dir).toBe("/b");
    });
});
