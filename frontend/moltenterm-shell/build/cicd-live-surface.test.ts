// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The CI/CD panel's "En direct" tab is composed from the suite's kit (#2696, #2747, epic #2693): its live blocks are the
// Integration panel's sections (ReviewsSection), the run rows and their steps, the empty line and the compact tabs are the
// kit's, and the tab draws none of them by hand, so a change to a piece changes this tab the same way. The guard reads the
// sources, as the other build/ guards do, while the file is collected (AGENTS.md, "Whole-tree scans in vitest", #2274).

import { readFileSync } from "fs";
import { join, resolve } from "path";
import { describe, expect, it } from "vitest";

const Root = resolve(__dirname, "../../..");
const Shell = "frontend/moltenterm-shell";

const read = (rel: string) => readFileSync(join(Root, Shell, rel), "utf8");

const Pipeline = read("mission/cicd-live-pipeline.tsx");
const Tab = read("mission/cicd-live-tab.tsx");
const Folds = read("mission/cicd-live-folds.ts");
const Actions = read("mission/cicd-actions.tsx");
const Header = read("mission/cicd-header.tsx");
const View = read("mission/cicd-view.tsx");
const Frame = read("mission/mission-frame.tsx");
const Options = read("widget-options.ts");
const LiveFiles = { "cicd-live-pipeline.tsx": Pipeline, "cicd-live-tab.tsx": Tab, "cicd-header.tsx": Header };

// Comments may name what a file does not do; only code counts.
function code(text: string): string {
    return text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
}

// The JSX text of a source: what sits between a tag's end and the next tag, outside braces.
function jsxText(source: string): string[] {
    return [...source.matchAll(/(?<![=-])>([^<>{}\n]+)</g)].map((m) => m[1].trim()).filter((s) => /[A-Za-zÀ-ÿ]{2}/.test(s));
}

describe("the live blocks are the Integration panel's sections, with the kit's pieces under their line (#2747)", () => {
    it("are ReviewsSection, imported as it is from Integration, and draw no SectionBlock of their own", () => {
        expect(Pipeline).toContain('from "../reviews/reviews-section"');
        expect(Pipeline).toMatch(/<ReviewsSection\s+icon=\{icon\}/);
        expect(code(Pipeline)).not.toMatch(/\bSectionBlock\b/);
    });

    it("are three, in order: EN COURS always, EN ATTENTE only while something waits, TERMINÉS RÉCEMMENT always", () => {
        const body = Pipeline.slice(Pipeline.indexOf("export function CicdLiveBlocks"));
        const order = ['id="running"', 'id="waiting"', 'id="recent"'].map((id) => body.lastIndexOf(id));
        expect(order.every((at) => at > 0)).toBe(true);
        expect([...order].sort((a, b) => a - b)).toEqual(order);
        expect(body).toMatch(/\{view\.queued\.length > 0 \? \(\s*<LiveBlock\s+id="waiting"/);
        expect(body).toMatch(/\{actions\}\s*<\/div>\s*\);\s*\}\s*$/);
    });

    it("tile them with the suite's icons: the CI's Workflow, the Clock of the schedule, the check of what ended", () => {
        expect(Pipeline).toContain('suiteIcon("ci")');
        expect(Pipeline).toContain('suiteIcon("schedule")');
        expect(Pipeline).toMatch(/icon=\{CircleCheckBig\}/);
    });

    it("say what each holds with the summary functions of the model, never a line of their own", () => {
        for (const summary of ["cicdRunningSummary", "cicdWaitingSummary", "cicdRecentSummary"]) {
            expect(Pipeline).toMatch(new RegExp(`summary=\\{${summary}\\(words, view, now\\)\\}`));
        }
    });

    it("carry All the history as a BarTool on the line of the recent block", () => {
        expect(Pipeline).toContain('from "../suite/bar-tool"');
        expect(Pipeline).toMatch(/actions=\{\s*<BarTool[\s\S]*?icon=\{History\}[\s\S]*?testId="cicd-live-history"/);
    });

    it("draw no band and no pill: no GroupHeader band, no ActivityPill, no Pipeline block, no slot but the Actions", () => {
        for (const [name, source] of Object.entries({ "cicd-live-pipeline.tsx": Pipeline, "cicd-actions.tsx": Actions })) {
            expect(code(source), `${name} has a band`).not.toMatch(/form="band"|GroupHeader/);
            expect(code(source), `${name} has a pill`).not.toMatch(/ActivityPill|cicdPill|BlockTag/);
        }
        expect(Pipeline).not.toContain("mc.cicd.live.title");
        expect(Pipeline).not.toContain('data-testid="cicd-live-pipeline"');
        const props = Pipeline.slice(Pipeline.indexOf("export type CicdLiveBlocksProps"));
        expect(props.slice(0, props.indexOf("};"))).not.toMatch(/actionsOpen|actionsSection|bar/);
    });

    it("fold by their chip, through the folds the host gives, and keep them in a setting, never in localStorage", () => {
        expect(Pipeline).toMatch(/onToggle=\{\(\) => folds\.onToggle\(id, !open\)\}/);
        expect(Pipeline).toMatch(/\{open \? children : null\}/);
        expect(Tab).toContain("useCicdLiveFolds(dir)");
        expect(Tab).toMatch(/<CicdLiveBlocks[^>]*folds=\{folds\}/);
        expect(code(Folds)).not.toMatch(/\blocalStorage\b/);
        expect(Folds).toContain('"moltenterm:cicdfolds"');
        expect(Folds).toContain("getSettingsKeyAtom(CicdLiveFoldsKey)");
        expect(Folds).toMatch(/\?\? true/);
    });

    it("tell where each run is with the place Tags of cicd-where.tsx, the same for the three blocks (#2984)", () => {
        expect(Pipeline).not.toMatch(/function PlaceTag/);
        expect(Pipeline.match(/<RunPlaceTags run=\{(?:run|line\.run)\} \/>/g)).toHaveLength(3);
    });

    it("draws a run with RunRow, its steps with RunSteps and the area they unfold with RunUnfolded", () => {
        expect(Pipeline).toContain('from "./run-row"');
        for (const piece of ["RunRow", "RunSteps", "RunUnfolded", "RunLogArea", "LogToggle"]) {
            expect(Pipeline).toContain(piece);
        }
    });

    it("says nothing runs with the kit's empty line and loads with its loading state", () => {
        expect(Pipeline).toContain('from "../suite/empty-line"');
        expect(Pipeline).toContain("<BlockEmpty");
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

describe("the slot the pipeline's Actions fill (#2697, #2747)", () => {
    it("is one: the Actions block the host draws, shown last, and nothing else of the block's line or body", () => {
        const props = Pipeline.slice(Pipeline.indexOf("export type CicdLiveBlocksProps"));
        expect(props.slice(0, props.indexOf("};"))).toContain("actions?: ReactNode");
        const slots = Tab.slice(Tab.indexOf("export type CicdLiveSlots"));
        const declared = slots.slice(0, slots.indexOf("};"));
        expect(declared).toContain("actions?: ReactNode");
        expect(declared).not.toMatch(/actionsOpen|actionsSection/);
        expect(Tab).toMatch(/<CicdLiveBlocks[^>]*actions=\{actions\}/);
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
        // RunLog is the one place that reads the log: its body is cut at its own closing brace, so the checks below cannot
        // reach the useCicdEnv() of another component.
        const start = Pipeline.indexOf("function RunLog(");
        const body = Pipeline.slice(start, Pipeline.indexOf("\n}\n", start));
        expect(start).toBeGreaterThan(-1);
        expect(body.match(/useCicdEnv\(\)/g)).toHaveLength(1);
        expect(body).toMatch(/const env = useCicdEnv\(\);\s*const log = env\.useLog\(run\);/);
        expect(Pipeline.match(/useLog\(/g)).toHaveLength(1);
        expect(Pipeline.match(/<RunLog\b/g)).toHaveLength(2);
        // Each use stands inside an `open ?` branch that ends the row: the running row's unfolded area, and the GitHub row's.
        expect(Pipeline).toMatch(
            /\{open \? \(\s*<RunUnfolded[\s\S]*?log=\{<RunLog run=\{run\} bare=\{hasSteps\} \/>\}\s*\/>\s*\) : null\}\s*<\/RunRow>/
        );
        expect(Pipeline).toMatch(/\{open \? <RunLog run=\{line\.run\} \/> : null\}\s*<\/RunRow>/);
    });
});

describe("the live tab stays out of the entry bundle (#2696)", () => {
    // views.ts registers the CI/CD view statically, so everything cicd-view.tsx imports statically is in the entry bundle,
    // which is budgeted (scripts/perf): the tab, its rows and the kit under them load when the panel shows it.
    it("is imported by cicd-view.tsx through a dynamic import of its host (#2697), and by no other file statically", () => {
        expect(View).toMatch(/lazy\(\(\) => import\("\.\/cicd-live-host"\)/);
        expect(View).not.toMatch(/from "\.\/cicd-(?:live-(?:tab|host|pipeline|model|log|folds)|actions[\w-]*)"/);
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
