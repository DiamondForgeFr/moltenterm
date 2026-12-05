// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The Jobs tab is drawn with the suite kit (#2698, epic #2693): its blocks are SectionBlocks, its groups GroupHeader bands, its
// jobs FactRows, its summary a PanelToolbar with a SearchField and a SegmentedControl, its tags, marks and notices the labels
// of suite/labels.tsx. A change to one of them changes the tab with every other surface, so the tab writes none of their
// recipes: no card of its own, no row drawn from a border and a padding, no icon font, no native title. The rules that file the
// jobs and word the rows stay a pure model, with no React and no formatter of a date. The sources are read while the file is
// collected (AGENTS.md "Whole-tree scans in vitest", #2274).

import { readFileSync } from "fs";
import { join, resolve } from "path";
import { describe, expect, it } from "vitest";

const Root = resolve(__dirname, "../../..");
const Mission = "frontend/moltenterm-shell/mission";
const read = (path: string) => readFileSync(join(Root, path), "utf8");

const Panel = read(`${Mission}/ci-jobs-panel.tsx`);
const Model = read(`${Mission}/ci-jobs-page-model.ts`);
const Launch = read(`${Mission}/ci-jobs-launch.tsx`);

// What the tab must be drawn with, and the kit file each piece comes from.
export const KitPieces: Record<string, string> = {
    "<SectionBlock": "../suite/suite",
    '<GroupHeader\n            form="band"': "../suite/group-header",
    "<FactRow": "../suite/fact-row",
    "<PanelToolbar": "../suite/panel-toolbar",
    "<SearchField": "../suite/fields",
    "<SegmentedControl": "../suite/controls",
    "<MoltenButton": "../suite/button",
    "<Tag": "../suite/labels",
    "<Callout": "../suite/labels",
    "<EmptyLine": "../suite/empty-line",
};

describe("the Jobs tab is drawn with the kit (#2698)", () => {
    for (const [piece, from] of Object.entries(KitPieces)) {
        const name = piece.replace(/^</, "").split(/\s/)[0];
        it(`draws with ${name}, from ${from}`, () => {
            const flat = Panel.replace(/\n\s+/g, " ");
            expect(flat).toContain(piece.replace(/\n\s+/g, " "));
            expect(Panel).toContain(`from "${from}"`);
        });
    }

    it("heads a band's rows with GroupHeader form=band, on the rows' text column", () => {
        expect(Panel).toMatch(/<GroupHeader[^>]*form="band"/);
        expect(Panel).toMatch(/<GroupHeader[^>]*inset=\{16\}/);
    });

    it("draws no card, no row and no head of its own: the kit's pieces have the recipes", () => {
        expect(Panel).not.toMatch(/rounded-4 border border-border/);
        expect(Panel).not.toMatch(/border-b border-border/);
        expect(Panel).not.toMatch(/last:border-b-0/);
        expect(Panel).not.toMatch(/bg-hover\/\d+/);
        expect(Panel).not.toMatch(/\bBlockHeader\b/);
    });

    // What a source holds of a pattern, so a failure names the line and not the whole file.
    const found = (text: string, pattern: RegExp) => (text.match(pattern) ?? []).map((m) => m.trim());

    it("uses Lucide icons and no icon font, and a data-tip rather than a native title", () => {
        expect(found(Panel, /\bfa-(?:solid|regular|brands)\b|className="fa /g)).toEqual([]);
        expect(found(Panel, /<(?:button|span|div|i|code|a|svg)\b[^>]*\stitle=/g)).toEqual([]);
        expect(Panel).toContain('from "lucide-react"');
    });

    it("draws no button of its own but the pick of an agent in a menu, and no colour or weight of its own", () => {
        expect(found(Panel, /<button\b/g)).toHaveLength(1);
        expect(found(Panel, /["'`]#[0-9a-fA-F]{3,8}["'`]|rgba?\(|hsla?\(|font-\[\d|font-weight/g)).toEqual([]);
    });

    it("gives every user-facing string a key: the tab's own words are mc.jobs.* keys", () => {
        expect(found(Panel, />\s*[A-Z][a-z]+(?:\s+[a-z]+)+\s*</g)).toEqual([]);
        expect(found(Model, /\bt\("(?!mc\.jobs\.|time\.)[^"]*"/g)).toEqual([]);
        expect(found(Panel, /\bt\("mc\.jobs\./g).length).toBeGreaterThan(10);
    });
});

describe("the Jobs tab's model stays pure (#2698)", () => {
    const found = (text: string, pattern: RegExp) => (text.match(pattern) ?? []).map((m) => m.trim());

    it("imports no React, no component, no store and no wsh client", () => {
        expect(found(Model, /from "react"|from "jotai"|\.tsx"|wshrpcutil|\/store\//g)).toEqual([]);
    });

    it("words ages, moments and durations through the app's time module, never a formatter of its own", () => {
        expect(Model).toContain('from "../time-format"');
        expect(found(Model, /\bIntl\.|toLocale\w*String|getTimezoneOffset/g)).toEqual([]);
    });

    it("files the jobs under the three triggers in the developer's order: periodic, manual, on event", () => {
        expect(Model).toMatch(/BlockOrder: readonly CicdTrigger\[\] = \["schedule", "manual", "event"\]/);
    });
});

describe("the Run of a manual job goes through the launchers that exist (#2698)", () => {
    it("starts a build and a step through the trust rule, a deploy through its confirmation, a sync through its one call", () => {
        expect(Launch).toContain("useStartRun");
        expect(Launch).toContain("useConfirmedDeploy");
        expect(Launch).toContain("syncDependency");
        expect(Launch).not.toMatch(/missionRun\(|missionTrust\(|ciRun\(/);
    });
});
