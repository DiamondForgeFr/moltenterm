// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The meter (#2769): one thing shared out, drawn as a track of parts with a ceiling marked on it and every part named in
// words, is the suite's Meter (suite/meter.tsx), drawn once. The guard reads the sources of the shell and fails when a
// surface draws one by hand again: the kit's class names outside the kit, a stylesheet that styles a track, a part, a
// ceiling mark or a legend of a meter, a `role="meter"`, or the recipe the mockup drew first (a track that says its parts to
// assistive technology, with a span of a percentage of width for each part). A bar of one value that fills towards
// completion (a download, an update) is a progress bar and is not this. An exception goes in the allow-list below with its
// reason.

import { readdirSync, readFileSync } from "fs";
import { join, resolve } from "path";
import { describe, expect, it } from "vitest";

const Root = resolve(__dirname, "../../..");
const ShellDirs = ["frontend/moltenterm-shell", "frontend/moltenterm-onboarding"];

// The kit's own names: its classes.
const KitClass = /\bdf-meter(?:-[a-z]+)*\b/;
// A stylesheet that styles the pieces of a meter under a name of its own (the mockup's mk-meter-track, a mt-meter-mark...).
const MeterRule = /[.#][\w-]*meter-(?:track|part|mark|legend|swatch|head|sum)\b/;
// The semantic meter of the platform, which a stacked track is not (a part is not a value of one measure).
const MeterRole = /\brole="meter"|<meter\b/;
// A track that says its parts, and parts sized in a share of its width, from a list.
const SaysItsParts = /role="img"/;
const PercentPart = /width\s*:\s*`?\$\{[^}]*\}%`?/;
const Mapped = /\.map\(/;

// file -> why a stacked track is not a meter.
export const StackedAllowed: Record<string, string> = {
    "frontend/moltenterm-shell/usage-week/usage-week.tsx":
        "the week's cells: a day's block holds the share used and the share lost, a usage chart of its own with its own legend, not a track shared out with a ceiling",
};

function files(): string[] {
    const found: string[] = [];
    for (const dir of ShellDirs) {
        for (const rel of readdirSync(join(Root, dir), { recursive: true }) as string[]) {
            const path = `${dir}/${rel.split("\\").join("/")}`;
            if (!/\.(?:tsx?|css)$/.test(path) || /\.test\.tsx?$/.test(path) || /\/suite\//.test(path)) {
                continue;
            }
            found.push(path);
        }
    }
    return found;
}

type Scan = { path: string; kit: boolean; rule: boolean; role: boolean; stacked: boolean };

export function isStacked(src: string): boolean {
    return SaysItsParts.test(src) && PercentPart.test(src) && Mapped.test(src);
}

function scanFile(path: string): Scan {
    const src = readFileSync(join(Root, path), "utf8");
    const style = /\.css$/.test(path);
    return {
        path,
        kit: KitClass.test(src),
        rule: style && MeterRule.test(src),
        role: !style && MeterRole.test(src),
        stacked: !style && isStacked(src),
    };
}

describe("the meter is the suite's component (#2769)", () => {
    // Scanned while the file is collected: collection has no timeout, and a loaded machine stretches a whole-tree scan past a
    // test's 5 s. The tests below only read the results.
    const scans = files().map(scanFile);
    const offenders = (key: keyof Omit<Scan, "path">) => scans.filter((s) => s[key]).map((s) => s.path);

    it("reads the recipes it guards: the kit's classes, a meter's rules, its role and a stacked track", () => {
        expect(KitClass.test('<div className="df-meter-track">')).toBe(true);
        expect(KitClass.test("df-meter")).toBe(true);
        expect(KitClass.test("df-meters")).toBe(false);
        expect(MeterRule.test(".mk-meter-track { height: 8px; }")).toBe(true);
        expect(MeterRule.test(".mt-cres-meters { gap: 12px; }")).toBe(false);
        expect(MeterRole.test('<div role="meter" aria-valuenow={3} />')).toBe(true);
        expect(
            isStacked(
                'const x = <div role="img">{parts.map((p) => <span style={{ width: `${p.share}%` }} />)}</div>;'
            )
        ).toBe(true);
        expect(isStacked('<div className="bar"><i style={{ width: `${percent}%` }} /></div>')).toBe(false);
        expect(isStacked('<div role="img">{rows.map((r) => <i key={r} />)}</div>')).toBe(false);
    });

    it("writes none of the kit's classes outside the kit, in a component or a stylesheet", () => {
        expect(offenders("kit")).toEqual([]);
    });

    it("styles no track, part, ceiling mark or legend of a meter outside the kit", () => {
        expect(offenders("rule")).toEqual([]);
    });

    it("draws no role=meter: it is the platform's meter for one measure, which a stacked track is not", () => {
        expect(offenders("role")).toEqual([]);
    });

    it("draws no stacked track of its own: a track that says its parts, with a span sized in a share of its width for each", () => {
        expect(scans.filter((s) => s.stacked && StackedAllowed[s.path] == null).map((s) => s.path)).toEqual([]);
    });

    it("keeps every allow-list entry honest: the file still draws what it is excused for", () => {
        const stale = Object.keys(StackedAllowed).filter((path) => scans.find((s) => s.path === path)?.stacked !== true);
        expect(stale).toEqual([]);
    });
});

describe("the surfaces that stand for a meter use the kit's", () => {
    const read = (path: string) => readFileSync(join(Root, path), "utf8");

    it("draws the companion's Resources block with the suite's Meter, for the processor and the memory", () => {
        const src = read("frontend/moltenterm-shell/companion/companion-resources.tsx");
        expect(src).toContain('import { Meter } from "../suite/meter";');
        expect(src.match(/<Meter\b/g)).toHaveLength(1);
        expect(src).toContain("block.meters.map(");
    });

    it("keeps the meter in the kit's folder, over its own stylesheet and the suite's slots only", () => {
        const kit = read("frontend/moltenterm-shell/suite/meter.tsx");
        expect(kit).toContain('import "./meter.css";');
        expect(kit).not.toMatch(/from "(?:@\/|\.\.\/(?!suite))/);
        expect(kit).not.toMatch(/\bclassName="[^"]*\b(?:flex|rounded|bg-|text-|px-|py-)/);
    });

    it("documents the meter in the suite's language, with its props and its rule", () => {
        const doc = read("frontend/moltenterm-shell/suite/suite-language.md");
        expect(doc).toMatch(/\*\*`Meter`\*\*/);
        expect(doc).toContain("meter.tsx");
        expect(doc).toContain("--df-veil");
        expect(doc).toContain("build/meter-guard.test.ts");
    });
});
