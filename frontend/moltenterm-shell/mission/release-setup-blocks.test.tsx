// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ChoicesStep } from "./release-setup";
import { DetectStep } from "./release-setup-detect";
import type { SetupDraft, SetupOptions } from "./release-setup-model";

// #2641: the setup's groups of choices are the suite's blocks, the learning's mark is the pill's icon, and the labels over
// a list are the group header's, never small capitals of the surface's own.

const Options = {
    kind: "on-premise",
    channels: ["rc", "public"],
    branchmodel: "promote",
    merge: "merge",
    tagprefix: "v",
    rcformat: "numeric",
    changelogs: [],
    ciworkflows: [],
    dispatch: [],
    notes: false,
    notespath: "CHANGELOG.md",
    syncback: true,
    milestone: true,
    manual: [],
    environments: [],
    reconcile: false,
    labels: [],
} as unknown as SetupOptions;

const Draft = {
    facts: {
        ongithub: true,
        branches: { trunk: "develop", release: "main" },
        changelogs: [],
        workflows: [],
        targets: [],
        labels: [{ path: "docs/a.md", line: 3, text: "version 1.2.0", pattern: "x" }],
        currentversion: "1.2.0",
    },
    defaults: Options,
    options: Options,
    merges: [{ id: "merge", allowed: true }],
    rcformats: [{ id: "numeric", allowed: true }],
    branchmodels: [{ id: "promote", allowed: true }],
    deploytargets: [],
    tagworkflows: { rc: [], public: [] },
    proposal: { sources: {} },
} as unknown as SetupDraft;

function choices(prefilled: string[] = []): string {
    return renderToStaticMarkup(
        <ChoicesStep
            draft={Draft}
            options={Options}
            onChange={() => {}}
            channel="public"
            setChannel={() => {}}
            bare
            prefilledKeys={prefilled}
        />
    );
}

describe("the release setup's blocks (#2641)", () => {
    it("draws every group of choices as a block with its own chip and icon tile", () => {
        const html = choices();
        const chips = [...html.matchAll(/<h3 id="[^"]+" class="df-chip-text">([^<]*)<\/h3>/g)].map((m) => m[1]);
        expect(chips).toEqual([
            "Branches",
            "Reaching the release branch",
            "Tags and numbers",
            "Release notes",
            "GitHub workflows",
            "After the release",
            "Version labels",
            "Steps done by hand",
        ]);
        expect(html.match(/class="df-icon-tile"/g)).toHaveLength(chips.length);
        expect(html).toContain('data-testid="setup-labels"');
    });

    it("puts the learning's mark in the pill of the block's line, as an icon with its sentence for its name", () => {
        const none = choices();
        expect(none).not.toContain("learning-prefill-mark");
        const html = choices(["merge", "tagprefix"]);
        expect(html.match(/data-testid="learning-prefill-mark"/g)).toHaveLength(2);
        expect(html).toContain('aria-label="Based on your earlier choices"');
        expect(html).toMatch(/<span [^>]*class="df-count"[^>]*><svg[^>]*lucide-history/);
    });

    it("draws the step's two blocks of the detect step with their intro as the block's description", () => {
        const html = renderToStaticMarkup(
            <DetectStep
                survey={null}
                pipelineRef=""
                appType="desktop"
                path="analyse"
                onType={() => {}}
                onPath={() => {}}
            />
        );
        expect(html.match(/<section [^>]*class="df-block min-w-0"/g)).toHaveLength(2);
        expect(html).toContain('<p class="df-block-desc">');
        expect(html).toContain('role="radiogroup"');
        expect(html).not.toContain("uppercase");
    });
});
