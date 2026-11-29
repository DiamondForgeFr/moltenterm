// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// One module writes time (#2643): an age ("5 min ago"), a moment ("19 Sept, 14:03") and a length of time ("3 min 05")
// all come from `frontend/moltenterm-shell/time-format.ts` (the suite's pure functions in `suite/time-format.ts`), in the
// one date locale and with the `time.*` words of the dictionaries. A surface that formats a date with Intl or
// toLocale*String itself, defines a formatter of its own (formatAge, durationText…) or keeps a word of age or duration
// in its own dictionary keys writes the recipe again: this guard fails on it. An exception goes in the allow-list below
// with its reason. The scan runs while the file is collected: collection has no timeout (#2274).

import { readdirSync, readFileSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { describe, expect, it } from "vitest";
import en from "../i18n/locales/en.json";

const Root = resolve(__dirname, "../../..");
const SourceDirs = ["frontend", "emain"];
const SourceFile = /\.(ts|tsx)$/;
const TheModule = "frontend/moltenterm-shell/suite/time-format.ts";

// What a surface must not write itself: the engine's date and relative-time formatters, a Date's own locale methods, a
// Date's own toLocaleString (a number's takes no date option), the unit formatter of a time unit, and the names the
// local formatters had.
const Recipes: { what: string; pattern: RegExp }[] = [
    { what: "Intl.DateTimeFormat or Intl.RelativeTimeFormat", pattern: /\bIntl\.(DateTimeFormat|RelativeTimeFormat)\b/ },
    { what: "toLocaleDateString or toLocaleTimeString", pattern: /\.toLocale(Date|Time)String\(/ },
    {
        what: "a Date's toLocaleString",
        pattern: /new Date\([^)]*\)\.toLocaleString\(|\.toLocaleString\([^)]*(ocale|dateStyle|timeStyle|weekday|hour|minute)/,
    },
    { what: "Intl unit formatting of a time unit", pattern: /\bunit:\s*["'](second|minute|hour|day)["']/ },
    {
        what: "a local formatter of an age, a moment or a duration",
        pattern:
            /\b(?:function|const)\s+(formatAge|formatElapsed|formatDuration|formatCiDuration|formatWhen|formatDay|formatClock|formatSince|formatTime|timeAgo|shortAgo|relativeTime|relativeAge|agoText|ageWords|durationText|whenText|sinceText|clockElapsed|clockTime|localTime|mergedAge|usualText|formatRelativeTime)\b/,
    },
];

// file → why a Wave file, left as upstream wrote it, keeps its own formatter. Wave's own surfaces are not MoltenTerm's:
// patching them again would only cost the next upstream merge (UPSTREAM.md).
export const WaveLeft: Record<string, string> = {
    "frontend/app/shadcn/lib/utils.ts": "Wave's shadcn date helper, used by Wave's own component preview",
    "frontend/app/view/preview/preview-directory-utils.tsx": "the file previewer's modified column (Wave's preview view)",
};

export function timeFormatProblems(file: string, text: string): string[] {
    if (file === TheModule) {
        return [];
    }
    const problems: string[] = [];
    text.split("\n").forEach((line, i) => {
        for (const { what, pattern } of Recipes) {
            if (pattern.test(line)) {
                problems.push(`${file}:${i + 1}: ${what}: ${line.trim()}`);
            }
        }
    });
    return problems;
}

// The words of an age or a length of time are the `time.*` keys: a key named for one outside them, and a text that is
// only a count and a unit ("{count} min"), is a second family of them. `server.*` is the texts wavesrv words itself.
const WordKey = /(^|\.)(justNow|ago|minAgo|minutesAgo|hoursAgo|hAgo|daysAgo|dAgo)$/;
const UnitOnly = /^\{\w+\}\s*(s|min|h|d)$/;

export function timeWordProblems(dictionary: Record<string, unknown>): string[] {
    const problems: string[] = [];
    const walk = (node: Record<string, unknown>, path: string) => {
        for (const [name, value] of Object.entries(node)) {
            const key = path ? `${path}.${name}` : name;
            if (key === "time" || key.startsWith("server.")) {
                continue;
            }
            if (value != null && typeof value === "object") {
                walk(value as Record<string, unknown>, key);
                continue;
            }
            if (WordKey.test(key) || UnitOnly.test(String(value))) {
                problems.push(`${key} = ${JSON.stringify(value)}`);
            }
        }
    };
    walk(dictionary, "");
    return problems;
}

function sourceFiles(): string[] {
    const found: string[] = [];
    for (const dir of SourceDirs) {
        for (const rel of readdirSync(join(Root, dir), { recursive: true }) as string[]) {
            const parts = rel.split(sep);
            if (
                SourceFile.test(rel) &&
                !/\.(test|spec)\.tsx?$/.test(rel) &&
                !rel.endsWith(".d.ts") &&
                !parts.includes("node_modules")
            ) {
                found.push(`${dir}/${parts.join("/")}`);
            }
        }
    }
    return found.sort();
}

describe("one module writes time (#2643)", () => {
    const files = sourceFiles();
    const sources = new Map(files.map((file) => [file, readFileSync(join(Root, file), "utf8")]));
    const problems = files.flatMap((file) => (file in WaveLeft ? [] : timeFormatProblems(file, sources.get(file))));
    const stale = Object.keys(WaveLeft).filter((file) => timeFormatProblems(file, sources.get(file) ?? "").length === 0);

    it("reads the sources of the frontend and Electron main, the module itself included", () => {
        expect(files.length).toBeGreaterThan(1000);
        expect(files).toContain(TheModule);
        expect(files).toContain("frontend/moltenterm-shell/time-format.ts");
    });

    it("leaves every date, age and duration to the module", () => {
        expect(problems, "use ago(), when() or duration() from frontend/moltenterm-shell/time-format.ts").toEqual([]);
    });

    it("keeps no allow-list entry the sources no longer need", () => {
        expect(stale).toEqual([]);
    });

    it("keeps the words of an age and of a duration in the time.* keys", () => {
        expect(timeWordProblems(en)).toEqual([]);
    });
});

describe("the guard sees a surface writing the recipe again", () => {
    it("sees an Intl formatter, a Date's locale methods and a Date's toLocaleString", () => {
        const sees = (code: string) => timeFormatProblems("frontend/x.ts", code).length;
        expect(sees('new Intl.DateTimeFormat(locale, { hour: "2-digit" }).format(d)')).toBe(1);
        expect(sees("new Intl.RelativeTimeFormat(locale).format(-5, 'minute')")).toBe(1);
        expect(sees("d.toLocaleDateString(locale, { day: 'numeric' })")).toBe(1);
        expect(sees("d.toLocaleTimeString()")).toBe(1);
        expect(sees("new Date(at).toLocaleString()")).toBe(1);
        expect(sees('x.toLocaleString(getLocale(), { dateStyle: "short" })')).toBe(1);
        expect(sees('new Intl.NumberFormat(locale, { style: "unit", unit: "minute" }).format(n)')).toBe(1);
    });

    it("sees a formatter of its own by the names the old ones had", () => {
        const sees = (code: string) => timeFormatProblems("frontend/x.ts", code).length;
        expect(sees("export function formatAge(at: number, now: number): string {")).toBe(1);
        expect(sees("const durationText = (ms: number) => `${ms} ms`;")).toBe(1);
        expect(sees("function shortAgo(at) {")).toBe(1);
    });

    it("leaves a number's toLocaleString, the module itself and other bytes units", () => {
        expect(timeFormatProblems("frontend/x.ts", "lines.toLocaleString()")).toEqual([]);
        expect(timeFormatProblems("frontend/x.ts", 'new Intl.NumberFormat(l, { style: "unit", unit: "byte" })')).toEqual([]);
        expect(timeFormatProblems(TheModule, "new Intl.DateTimeFormat(locale)")).toEqual([]);
    });

    it("sees an age or a duration word outside the time.* keys", () => {
        expect(timeWordProblems({ a: { minAgo: "{count} min ago" } })).toEqual(['a.minAgo = "{count} min ago"']);
        expect(timeWordProblems({ a: { left: { minutes: "{count} min" } } })).toEqual(['a.left.minutes = "{count} min"']);
        expect(timeWordProblems({ time: { ago: "{age} ago", minute: "{count} min" } })).toEqual([]);
        expect(timeWordProblems({ server: { duration: { min: "{m} min" } } })).toEqual([]);
        expect(timeWordProblems({ a: { window: "{count}-hour", sentence: "last change {duration} ago" } })).toEqual([]);
    });
});
