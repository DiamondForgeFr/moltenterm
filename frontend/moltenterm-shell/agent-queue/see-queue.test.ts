// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The row to the Queue view brings its own styles (#3243): they were in a stylesheet that only the waiting launches load, so the
// companion drew the row bare until another panel had shown one.

import { readFileSync } from "fs";
import { describe, expect, it } from "vitest";

const source = readFileSync(`${__dirname}/see-queue.tsx`, "utf8");
const loaded = [...source.matchAll(/^import "(\.\/[\w-]+\.css)";$/gm)].map((m) => m[1]);
const styles = loaded.map((file) => readFileSync(`${__dirname}/${file}`, "utf8")).join("\n");
const classes = [...new Set([...source.matchAll(/className="([^"]+)"/g)].flatMap((m) => m[1].split(" ")))];

describe("the row to the Queue view", () => {
    it("loads the styles of every class it wears", () => {
        expect(classes).toContain("mt-q-see");
        const bare = classes.filter((name) => !new RegExp(`\\.${name}(?![\\w-])[^{}]*\\{`).test(styles));
        expect(bare).toEqual([]);
    });

    it("keeps the link's arrow beside its words", () => {
        expect(styles).toMatch(/\.mt-q-see-link \{[^}]*display: inline-flex;/);
    });
});
