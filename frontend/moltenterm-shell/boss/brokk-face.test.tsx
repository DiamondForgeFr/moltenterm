// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { HeavySources } from "../build/entry-guard";
import { BrokkFace } from "./brokk-face";

// A source without its comments, which explain the rules in the words the patterns below look for.
const code = (file: string) =>
    readFileSync(join(__dirname, file), "utf8")
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .replace(/^\s*\/\/.*$/gm, "");

const Shell = join(__dirname, "..");
const Sheets = readdirSync(Shell, { recursive: true, encoding: "utf8" }).filter((file) => file.endsWith(".css"));
const SheetsOfFace = Sheets.filter((file) =>
    /\.mt-brokk-small-face(?![\w-])/.test(readFileSync(join(Shell, file), "utf8"))
);

describe("Brokk's small face (FR-BOSS-007, AC18, #2149)", () => {
    it("is his still, framed as everywhere, and says nothing to a screen reader: his name is beside it", () => {
        const html = renderToStaticMarkup(<BrokkFace className="here" />);
        expect(html).toMatch(/<span class="mt-brokk-small-face here" aria-hidden="true"/);
        expect(html).toMatch(/<span class="mt-boss-portrait" data-framing="head" aria-hidden="true"><img/);
        expect(html).not.toMatch(/<video|<canvas/);
    });

    // His avatar had the same class, and took the face of a message out of its grid (#3248).
    it("is styled by its own stylesheet and no other", () => {
        expect(SheetsOfFace).toEqual([join("boss", "brokk-face.css")]);
    });

    it("loads its moving part, and with it the clip, on its own and never with the app", () => {
        const face = code("brokk-face.tsx");
        expect(face).toMatch(/useEffect\(\(\) => \{[\s\S]*import\("\.\/brokk-face-live"\)/);
        expect(face).not.toMatch(/from "\.\/brokk-(face-live|shared-clip)"|\.webm/);
        expect(HeavySources).toContain("moltenterm-shell/boss/brokk-face-live.tsx");
    });

    it("plays nothing in a window nobody sees nor under reduced motion, and takes one quiet loop, no gesture", () => {
        const live = code("brokk-face-live.tsx");
        expect(live).toMatch(/return useMotionAllowed\(\) \? <FaceCanvas \/> : null;/);
        expect(live.match(/[\w.-]+\.webm/g)).toEqual(["listening.webm"]);
        expect(live).toMatch(/^const Clip = new SharedClip\(/m);
        expect(live).not.toContain("@diamondforge/character");
    });
});
