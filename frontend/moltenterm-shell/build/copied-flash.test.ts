// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The "Copied" confirmation (#2648): a copy button says Copied for one moment, the same moment everywhere. The state and
// its timer are the suite's useCopiedFlash (suite/use-copied-flash.ts), and a model that holds the flag takes its
// CopiedFlash. The guard reads every source of the frontend and fails when a surface writes the flash again (a state
// put back to false by a timer of its own, or a duration constant of its own), and when a surface that must use the
// hook stops using it.

import { readdirSync, readFileSync } from "fs";
import { join, resolve } from "path";
import { describe, expect, it } from "vitest";

const Root = resolve(__dirname, "../../..");
const Hook = "frontend/moltenterm-shell/suite/use-copied-flash.ts";

// The flash written by hand: the flag put back to false, or a constant that says how long it stays.
const FlagReset = /\bset(?:Is)?Copied\(\s*false\s*\)/;
const OwnDuration = /\bconst\s+\w*Copied\w*Ms\s*=/;

// Every surface that flashes a Copied, with how it takes the flash. A confirmation that stays until the surface closes
// (the release setup's "prompt copied") is no flash and is not listed.
const FlashSites: Record<string, string> = {
    "frontend/app/aipanel/aifeedbackbuttons.tsx": "useCopiedFlash(",
    "frontend/app/element/copybutton.tsx": "useCopiedFlash(",
    "frontend/moltenterm-onboarding/onboarding-parts.tsx": "useCopiedFlash(",
    "frontend/moltenterm-shell/agent-hooks-ui.tsx": "useCopiedFlash(",
    "frontend/moltenterm-shell/browser/browser-link-copy.ts": "new CopiedFlash(",
    "frontend/moltenterm-shell/companion/companion-block.tsx": "useCopiedFlash(",
    "frontend/moltenterm-shell/companion/companion-gauges.tsx": "useCopiedFlash(",
    "frontend/moltenterm-shell/companion/companion-place-tip.tsx": "useCopiedFlash(",
    "frontend/moltenterm-shell/downloads/downloads-view.tsx": "useCopiedFlash(",
    "frontend/moltenterm-shell/file-select/file-remove-views.tsx": "useCopiedFlash(",
    "frontend/moltenterm-shell/mission/mission-frame.tsx": "useCopiedFlash(",
    "frontend/moltenterm-shell/mission/run-row.tsx": "useCopiedFlash(",
    "frontend/moltenterm-shell/settings/agent-accounts-signin-sheet.tsx": "useCopiedFlash(",
    "frontend/moltenterm-shell/settings/settings-screen.tsx": "useCopiedFlash(",
    "frontend/moltenterm-shell/term-copy/selection-toolbar.tsx": "useCopiedFlash(",
};

type Scan = { flagResets: string[]; ownDurations: string[] };

function read(path: string): string {
    return readFileSync(join(Root, path), "utf8");
}

describe("a Copied flash is the suite's (#2648)", () => {
    // Scanned while the file is collected: collection has no timeout, and a loaded machine stretches this whole-tree read
    // past a test's 5 s. The tests below only read the results.
    const scan: Scan = { flagResets: [], ownDurations: [] };
    for (const rel of readdirSync(join(Root, "frontend"), { recursive: true }) as string[]) {
        const path = `frontend/${rel.split("\\").join("/")}`;
        if (!/\.tsx?$/.test(path) || /\.test\.tsx?$/.test(path) || path === Hook) {
            continue;
        }
        const code = read(path);
        if (FlagReset.test(code)) {
            scan.flagResets.push(path);
        }
        if (OwnDuration.test(code)) {
            scan.ownDurations.push(path);
        }
    }

    it("puts no copied flag back to false with a timer of its own", () => {
        expect(scan.flagResets).toEqual([]);
    });

    it("keeps no duration of its own: one CopiedFlashMs, in the suite", () => {
        expect(scan.ownDurations).toEqual([]);
        expect(read(Hook)).toMatch(/export const CopiedFlashMs = \d+;/);
    });

    it("keeps every surface of the list on the suite's flash", () => {
        for (const [path, call] of Object.entries(FlashSites)) {
            expect(read(path), `${path} lost ${call}`).toContain(call);
        }
    });

    it("recognises the flash written by hand and not the flash taken from the suite", () => {
        expect(FlagReset.test("setTimeout(() => setCopied(false), 1500);")).toBe(true);
        expect(FlagReset.test("setIsCopied( false )")).toBe(true);
        expect(FlagReset.test("const [copied, flashCopied] = useCopiedFlash();")).toBe(false);
        expect(OwnDuration.test("const CopiedMs = 2000;")).toBe(true);
        expect(OwnDuration.test("export const CopiedFlashMs = 1500;")).toBe(true);
        expect(OwnDuration.test("const ClockTickMs = 30000;")).toBe(false);
    });
});
