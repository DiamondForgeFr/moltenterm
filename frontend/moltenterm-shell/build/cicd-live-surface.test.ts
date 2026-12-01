// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The CI/CD panel's "En direct" tab is composed from the suite's kit (#2696, epic #2693): the Pipeline block, the bands over
// its runs, the run rows and their steps, the empty line and the compact tabs are the kit's, and the tab draws none of them
// by hand, so a change to a piece changes this tab the same way. The guard reads the sources, as the other build/ guards do,
// while the file is collected (AGENTS.md, "Whole-tree scans in vitest", #2274).

import { readFileSync } from "fs";
import { join, resolve } from "path";
import { describe, expect, it } from "vitest";

const Root = resolve(__dirname, "../../..");
const Shell = "frontend/moltenterm-shell";

const read = (rel: string) => readFileSync(join(Root, Shell, rel), "utf8");

const Pipeline = read("mission/cicd-live-pipeline.tsx");
const Tab = read("mission/cicd-live-tab.tsx");
const Header = read("mission/cicd-header.tsx");
const View = read("mission/cicd-view.tsx");
const Frame = read("mission/mission-frame.tsx");
const Options = read("widget-options.ts");
const LiveFiles = { "cicd-live-pipeline.tsx": Pipeline, "cicd-live-tab.tsx": Tab, "cicd-header.tsx": Header };

// The JSX text of a source: what sits between a tag's end and the next tag, outside braces.
function jsxText(source: string): string[] {
    return [...source.matchAll(/(?<![=-])>([^<>{}\n]+)</g)].map((m) => m[1].trim()).filter((s) => /[A-Za-zÀ-ÿ]{2}/.test(s));
}

describe("the Pipeline block is the suite's block, with the kit's pieces under its line (#2696)", () => {
    it("is a SectionBlock with the brass tile, its bar for the actions and its pill in the count slot", () => {
        expect(Pipeline).toContain('from "../suite/suite"');
        expect(Pipeline).toMatch(/<SectionBlock[\s\S]*?icon=\{Workflow\}[\s\S]*?count=\{[\s\S]*?actions=\{actions\}/);
    });

    it("heads what waits and what ended with GroupHeader bands, and the runs with none", () => {
        expect(Pipeline).toContain('from "../suite/group-header"');
        expect(Pipeline.match(/form="band"/g)).toHaveLength(3);
        // Running, waiting and recent: the first only while the actions are unfolded.
        expect(Pipeline).toMatch(/\{actionsOpen \? \(\s*<GroupHeader\s+form="band"/);
    });

    it("draws a run with RunRow, its steps with RunSteps and the area they unfold with RunUnfolded", () => {
        expect(Pipeline).toContain('from "./run-row"');
        for (const piece of ["RunRow", "RunSteps", "RunUnfolded", "RunLogArea", "LogToggle"]) {
            expect(Pipeline).toContain(piece);
        }
    });

    it("says nothing runs with the kit's empty line and loads with its loading state", () => {
        expect(Pipeline).toContain('from "../suite/empty-line"');
        expect(Pipeline).toContain("<EmptyLine");
        expect(Pipeline).toContain("<LoadingState");
    });

    it("draws no tile, band, bar, chip or mark of its own: no class of the kit, no capitals with tracking, no raw colour", () => {
        for (const [name, source] of Object.entries(LiveFiles)) {
            expect(source.match(/["'` ]df-[\w-]+/g) ?? [], `${name} names a class of the kit`).toEqual([]);
            expect(source, `${name} writes capitals`).not.toMatch(/\buppercase\b|\btracking-/);
            expect(source, `${name} writes a raw colour`).not.toMatch(/\brgba?\(|\bhsla?\(|#[0-9a-f]{6}\b|bg-(?:white|black)/);
            expect(source, `${name} draws a state mark by hand`).not.toMatch(/bg-\[var\(--(?:mt|df)-state-/);
        }
    });

    it("leaves every word to the interface's texts", () => {
        for (const [name, source] of Object.entries(LiveFiles)) {
            expect(jsxText(source), `${name} has a literal text`).toEqual([]);
        }
    });

    it("takes its data and its commands through props and CicdLiveEnv: no wavesrv call in the block", () => {
        expect(Pipeline).not.toMatch(/mission-client|wshRpcCall|RpcApi|TabRpcClient/);
        expect(Pipeline).toContain("export type CicdLiveEnv");
    });
});

describe("the slots the pipeline's actions fill (#2697)", () => {
    it("gives the block's bar, the unfolded state and the section that stands above the runs", () => {
        const props = Pipeline.slice(Pipeline.indexOf("export type CicdPipelineProps"));
        for (const slot of ["actions?: ReactNode", "actionsOpen?: boolean", "actionsSection?: ReactNode"]) {
            expect(props.slice(0, props.indexOf("};"))).toContain(slot);
        }
        expect(Tab).toContain("export type CicdLiveSlots");
        expect(Tab).toMatch(/actions=\{actions\}[\s\S]*?actionsOpen=\{actionsOpen\}[\s\S]*?actionsSection=\{actionsSection\}/);
    });
});

describe("the live tab follows the live answer of wavesrv (#2695, #2696)", () => {
    it("reads it with useCicdLive, which asks on opening, every 15 s and from the event", () => {
        expect(Tab).toContain("useCicdLive(dir)");
        expect(Tab).toContain("missionCicdDismiss");
        expect(read("mission/cicd-live-client.ts")).toMatch(/waveEventSubscribeSingle\(\{\s*eventType: MissionCicdEvent/);
    });

    it("ticks every second while something runs and every half minute at rest, only while the panel shows", () => {
        expect(Tab).toMatch(/whileShown\(busy \? BusyClockMs : RestClockMs\)/);
        expect(Tab).toContain("everyInPanel(");
    });

    it("reads a run's log only while its row is unfolded", () => {
        expect(Pipeline).toMatch(/function RunLog[\s\S]*?useCicdEnv\(\)\.useLog\(run\)/);
        expect(Pipeline).toMatch(/\{open \? \(\s*<RunUnfolded/);
    });
});

describe("the live tab stays out of the entry bundle (#2696)", () => {
    // views.ts registers the CI/CD view statically, so everything cicd-view.tsx imports statically is in the entry bundle,
    // which is budgeted (scripts/perf): the tab, its rows and the kit under them load when the panel shows it.
    it("is imported by cicd-view.tsx through a dynamic import of its host (#2697), and by no other file statically", () => {
        expect(View).toMatch(/lazy\(\(\) => import\("\.\/cicd-live-host"\)/);
        expect(View).not.toMatch(/from "\.\/cicd-(?:live-(?:tab|host|pipeline|model|log)|actions[\w-]*)"/);
        expect(read("mission/cicd-live-host.tsx")).toContain('from "./cicd-live-tab"');
        expect(Tab).toContain('from "./cicd-live-pipeline"');
        for (const [name, source] of [
            ["cicd-header.tsx", Header],
            ["mission-frame.tsx", Frame],
        ]) {
            expect(source, `${name} imports the live tab`).not.toMatch(/from "\.\/cicd-live-/);
        }
    });
});

describe("the panel's header and its default tab (#2696)", () => {
    it("is one line with the suite's compact tab strip, En direct first, and Lucide icons on its tabs", () => {
        expect(Header).toMatch(/<SegmentedControl[\s\S]*?variant="tabs"[\s\S]*?compact/);
        expect(Header).toContain("oneLine");
        expect(Header.indexOf('id: "live"')).toBeLessThan(Header.indexOf('id: "jobs"'));
        expect(Header).toContain('from "lucide-react"');
        expect(Header).toContain("<entry.icon");
        expect(View).toContain("<CicdHeader");
    });

    it("opens on En direct unless a command panel's choice says another tab", () => {
        expect(Options).toContain('export const CicdRunsDefault: CicdRuns = "live"');
        expect(Options.indexOf('value: "live"')).toBeLessThan(Options.indexOf('value: "history"'));
    });

    it("keeps the other panels' header as it was: the one-line header is a choice of the panel that asks it", () => {
        expect(Frame).toMatch(/layout=\{oneLine \? "line" : "wrap"\}/);
        for (const other of ["project/project-view.tsx", "mission/line-map-view.tsx", "reviews/reviews-view.tsx"]) {
            expect(read(other), `${other} asks for the one-line header`).not.toMatch(/<MissionHeader[^>]*\boneLine\b/);
        }
    });

    it("has the four tabs of #2699, in order, and none of the three they replaced", () => {
        const ids = [...Header.matchAll(/\{ id: "(\w+)", labelKey/g)].map((m) => m[1]);
        expect(ids).toEqual(["live", "jobs", "history", "builds"]);
        for (const id of ["local", "remote", "cd"]) {
            expect(Header).not.toContain(`id: "${id}"`);
        }
    });
});
