// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
    CicdLive,
    MissionCicdDismissCommand,
    MissionCicdEvent,
    MissionCicdLiveCommand,
    MissionCicdPlanCommand,
    newestCicdLive,
} from "./cicd-live-client";

// The Go file and this one are read while the file is collected, which has no timeout (AGENTS.md, "Load-proof tests").
const GoTypes = fs.readFileSync(path.resolve(__dirname, "../../../pkg/molten/mission/cicd_types.go"), "utf8");
const TsTypes = fs.readFileSync(path.resolve(__dirname, "cicd-live-client.ts"), "utf8");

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
