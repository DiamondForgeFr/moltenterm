// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Guide names (#2796): every skill MoltenTerm installs into a coding agent starts with "mt-", as SaaSFoundryAI's start
// with "sf-". The guard reads the Go list of guides (pkg/molten/agents.go), the names the interface shares
// (agent-info/guide-names.ts), the locale files and the sources: a name that differs from Go's, a string that tells the
// user to type a retired name, and a guide named by a literal instead of guide-names.ts fail it.

import { readdirSync, readFileSync } from "fs";
import { join, resolve } from "path";
import { describe, expect, it } from "vitest";
import { BugGuideName, GuideNamePrefix, MorphGuideName, PipelineGuideName } from "../agent-info/guide-names";
import en from "../i18n/locales/en.json";
import fr from "../i18n/locales/fr.json";

const Root = resolve(__dirname, "../../..");
const SourceDirs = ["frontend", "emain"];

// The names earlier versions installed (RetiredGuides in pkg/molten/agents.go), except molten-feature, which no text
// has named for a long time.
export const RetiredGuideNames = ["morph", "molten-pipeline", "molten-bug"];

// A call typed in an agent, after a space, a quote or a bracket: "/morph", "$morph", "/skill:molten-bug".
export const RetiredCall = new RegExp(
    "(?:^|[\\s`\"'(])(?:/skill:|/|\\$)(?:" + RetiredGuideNames.join("|") + ")(?=[\\s`\"'<).,:;]|$)"
);

// A guide named by a literal in a call that takes a guide's name: guideCall(matrix, agent, "morph").
export const LiteralGuide = /\bguideCalls?\([^)]*?"([a-z][a-z0-9-]*)"\s*\)/g;

const GoGuides = readFileSync(join(Root, "pkg/molten/agents.go"), "utf8");

function goGuideName(constant: string): string {
    const prefix = /const GuideNamePrefix = "([^"]+)"/.exec(GoGuides)?.[1];
    const suffix = new RegExp(`const ${constant} = GuideNamePrefix \\+ "([a-z0-9-]+)"`).exec(GoGuides)?.[1];
    return prefix == null || suffix == null ? "" : prefix + suffix;
}

function sourceFiles(): string[] {
    const files: string[] = [];
    for (const dir of SourceDirs) {
        for (const rel of readdirSync(join(Root, dir), { recursive: true }) as string[]) {
            const path = `${dir}/${rel.split("\\").join("/")}`;
            if (!/\.(ts|tsx)$/.test(path) || /\.test\.tsx?$/.test(path) || path.includes("node_modules")) {
                continue;
            }
            if (path.startsWith("frontend/types/")) {
                continue;
            }
            files.push(path);
        }
    }
    return files;
}

export function locale(dict: object, prefix = ""): [string, string][] {
    const rows: [string, string][] = [];
    for (const [k, v] of Object.entries(dict)) {
        const key = prefix ? `${prefix}.${k}` : k;
        if (v != null && typeof v === "object") {
            rows.push(...locale(v, key));
            continue;
        }
        if (typeof v === "string") {
            rows.push([key, v]);
        }
    }
    return rows;
}

function scanFile(path: string) {
    const src = readFileSync(join(Root, path), "utf8");
    const lines = src.split("\n");
    return {
        path,
        calls: lines.map((line, i) => (RetiredCall.test(line) ? `${path}:${i + 1}: ${line.trim()}` : "")).filter(Boolean),
        literals: [...src.matchAll(LiteralGuide)].map((m) => `${path}: guide named by the literal "${m[1]}"`),
    };
}

describe("guide names start with mt- (#2796)", () => {
    // Scanned here, while the file is collected: collection has no timeout, and a loaded machine stretches a scan past a
    // test's 5 s (#2274). The tests below only read the results.
    const files = sourceFiles().map(scanFile);
    const strings = [...locale(en).map(([k, v]) => ["en", k, v]), ...locale(fr).map(([k, v]) => ["fr", k, v])];

    it("names every guide with the prefix the SaaSFoundryAI skills' sf- stands for", () => {
        expect(GuideNamePrefix).toBe("mt-");
        for (const name of [MorphGuideName, PipelineGuideName, BugGuideName]) {
            expect(name.startsWith(GuideNamePrefix)).toBe(true);
        }
    });

    it("gives the interface the names Go installs", () => {
        expect(MorphGuideName).toBe(goGuideName("AgentGuideName"));
        expect(PipelineGuideName).toBe(goGuideName("PipelineGuideName"));
        expect(BugGuideName).toBe(goGuideName("BugGuideName"));
        expect(goGuideName("AgentGuideName")).not.toBe("");
    });

    it("tells the user to type no retired name in either language", () => {
        expect(strings.length).toBeGreaterThan(1000);
        const bad = strings.filter(([, , v]) => RetiredCall.test(v)).map(([lang, k, v]) => `${lang} ${k}: ${v}`);
        expect(bad).toEqual([]);
    });

    it("types no retired call in a source", () => {
        expect(files.length).toBeGreaterThan(500);
        expect(files.flatMap((f) => f.calls)).toEqual([]);
    });

    it("names a guide through guide-names.ts, never a literal", () => {
        expect(files.flatMap((f) => f.literals)).toEqual([]);
    });

    it("recognises what it guards", () => {
        for (const text of ["ask with /morph.", "type `$morph`", "/skill:molten-bug now", '"/molten-pipeline"', "(/morph)"]) {
            expect(RetiredCall.test(text), text).toBe(true);
        }
        for (const text of ["ask with /mt-morph.", "$mt-morph", "skills/morph/SKILL.md", "molten morph design", "/morphdesign"]) {
            expect(RetiredCall.test(text), text).toBe(false);
        }
        expect(`guideCall(matrix, agent, "morph")`.match(LiteralGuide)).not.toBeNull();
        expect(`guideCall(matrix, agent, MorphGuideName)`.match(LiteralGuide)).toBeNull();
    });
});
