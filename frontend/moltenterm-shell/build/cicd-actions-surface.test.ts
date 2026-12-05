// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The CI/CD panel's Actions (#2697, #2747, epic #2693) are composed from the suite's kit and start through the launchers the app
// already has: the Actions block is a SectionBlock of FactRows, always open and last on the live tab, with no shortcut strip
// anywhere, and no file draws a mark, a block, a bar or a row of its own; an action starts through ciRun, the Build and Release
// cards, the CD tab's confirmation and syncDependency, never through a new command, and a GitHub workflow is only opened. The
// guard reads the sources, as the other build/ guards do, while the file is collected (AGENTS.md, "Whole-tree scans in vitest",
// #2274).

import { existsSync, readFileSync } from "fs";
import { join, resolve } from "path";
import { describe, expect, it } from "vitest";

const Root = resolve(__dirname, "../../..");
const Shell = "frontend/moltenterm-shell";

const read = (rel: string) => readFileSync(join(Root, rel), "utf8");
const shell = (rel: string) => read(`${Shell}/${rel}`);

const Actions = shell("mission/cicd-actions.tsx");
const Launch = shell("mission/cicd-actions-launch.tsx");
const Host = shell("mission/cicd-live-host.tsx");
const Model = shell("mission/cicd-actions-model.ts");
const View = shell("mission/cicd-view.tsx");
const Build = shell("mission/build-local-menu.tsx");
const Release = shell("mission/release-menu.tsx");
const Preview = read("frontend/preview/previews/cicd-live.preview.tsx");
const Drawn = { "cicd-actions.tsx": Actions, "cicd-actions-launch.tsx": Launch, "cicd-live-host.tsx": Host };

// Comments may name what a file does not do; only code counts.
function code(text: string): string {
    return text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
}

// The JSX text of a source: what sits between a tag's end and the next tag, outside braces.
function jsxText(source: string): string[] {
    return [...source.matchAll(/(?<![=-])>([^<>{}\n]+)</g)].map((m) => m[1].trim()).filter((s) => /[A-Za-zÀ-ÿ]{2}/.test(s));
}

describe("there is no shortcut strip: the Actions are one block, and the actions are drawn nowhere else (#2747)", () => {
    it("imports no BarTool and no BarPlace in the block, the host or the launchers, and names no bar of actions", () => {
        for (const [name, source] of Object.entries(Drawn)) {
            expect(code(source), `${name} imports the bar's kit`).not.toMatch(/\bBarTool\b|\bBarPlace\b|suite\/bar-tool/);
        }
        for (const [name, source] of Object.entries({ ...Drawn, "cicd-actions-model.ts": Model })) {
            expect(code(source), `${name} names the strip`).not.toMatch(
                /CicdActionsBar|CicdActionsSection|BarAction|cicdBarViews|\binBar\b|cicdActionLabel|cicdActionTip|cicd-actions-toggle/
            );
        }
        expect(Actions).not.toMatch(/ChevronUp|ResizeObserver|matchMedia/);
    });

    it("is not drawn by the preview server either", () => {
        expect(Preview).not.toMatch(/CicdActionsBar|CicdActionsSection/);
    });
});

describe("the Actions block is the kit's block over the kit's rows (#2697, #2747)", () => {
    it("is a SectionBlock with the Actions tile, a count and a summary, that does not fold", () => {
        expect(Actions).toMatch(/<SectionBlock[\s\S]*?title=\{t\("mc\.cicd\.actions\.title"\)\}[\s\S]*?icon=\{suiteIcon\("actions"\)\}/);
        expect(Actions).toMatch(/count=\{<BlockCount>\{views\.length\}<\/BlockCount>\}/);
        expect(Actions).toMatch(/summary=\{cicdActionsSummary\(\{ t, tc: tCount \}, views\)\}/);
        expect(code(Actions)).not.toMatch(/collapsible|onToggle|ReviewsSection|cicd-live-folds/);
        expect(Actions.match(/<SectionBlock/g)).toHaveLength(1);
    });

    it("has no band over its rows, whose first thing is the block's summary line, and draws each action as a FactRow", () => {
        expect(code(Actions)).not.toMatch(/form="band"|GroupHeader/);
        expect(Actions).toContain('from "../suite/fact-row"');
        expect(Actions).toMatch(/<FactRow\s+density="compact"/);
        expect(Actions).toMatch(/<BlockRows[\s\S]*?data-testid="cicd-actions-rows"/);
    });

    it("draws the dominoes with the run rows' own mark, and the dot of a last run with the state mark", () => {
        expect(Actions).toMatch(/<RowMark tone="working" \/>/);
        expect(Actions).toMatch(/<StateMark kind=\{mark\} \/>/);
    });

    it("tells where each action runs with the kit's Tag, the same mark as a run's, and says a failure with the kit's Callout", () => {
        expect(Actions).toMatch(/<Tag icon=\{place === "local" \? Laptop : Cloud\}>/);
        expect(Actions).toMatch(/place === "local" \? t\("mc\.cicd\.live\.here"\) : t\("mc\.cicd\.live\.github"\)/);
        expect(Actions).toMatch(/<Callout tone="danger"/);
    });

    it("puts a button of the kit on each row, a launch the primary one and every other secondary, never a button of its own", () => {
        expect(Actions).toContain('from "../suite/button"');
        expect(Actions).not.toMatch(/<button[\s>]|molten-btn/);
        expect(Actions).toContain('variant={view.mode === "launch" ? "primary" : "secondary"}');
    });
});

describe("the Actions draw nothing of the kit by hand (#2697)", () => {
    it("names no class of the kit, writes no capitals with tracking, no raw colour and no state mark of its own", () => {
        for (const [name, source] of Object.entries(Drawn)) {
            expect(source.match(/["'` ]df-[\w-]+/g) ?? [], `${name} names a class of the kit`).toEqual([]);
            expect(source, `${name} writes capitals`).not.toMatch(/\buppercase\b|\btracking-/);
            expect(source, `${name} writes a raw colour`).not.toMatch(/\brgba?\(|\bhsla?\(|#[0-9a-f]{6}\b|bg-(?:white|black)/);
            expect(source, `${name} draws a state mark by hand`).not.toMatch(/bg-\[var\(--(?:mt|df)-state-/);
        }
    });

    it("leaves every word to the interface's texts", () => {
        for (const [name, source] of Object.entries(Drawn)) {
            expect(jsxText(source), `${name} has a literal text`).toEqual([]);
        }
        expect(Model).not.toMatch(/["'`][A-Z][a-z]+ [a-z]+[^"'`]*["'`]\s*[,;)]/);
    });

    it("keeps the presentation free of wavesrv: the bar and the section take their data and their controls through props", () => {
        expect(code(Actions)).not.toMatch(/mission-client|wshRpcCall|RpcApi|TabRpcClient|cicd-actions-launch/);
        expect(Actions).toContain("export type CicdActionsEnv");
        expect(code(Model)).not.toMatch(/mission-client|wshRpcCall|RpcApi|TabRpcClient/);
    });
});

describe("an action starts through the launchers the app has (#2697)", () => {
    it("starts the CI with ciRun and the trust prompt, a build with the Build card, a release with the Release card", () => {
        expect(Launch).toMatch(/ciRun\(dir, onBranch, forceRun, \{ ask: true, place \}\)/);
        expect(Launch).toMatch(/missionTrust\(dir, pending\.info\.hash\)/);
        expect(Launch).toContain("<TrustPrompt");
        expect(Launch).toMatch(/<BuildLocalMenu[\s\S]*?only=\{view\.action\.targetid\}[\s\S]*?trigger=\{control\}/);
        expect(Launch).toMatch(/<ReleaseMenu[\s\S]*?trigger=\{control\}/);
    });

    it("runs a step and a deploy through the runner of the CD tab, with its confirmation, and a sync through syncDependency", () => {
        expect(Launch).toMatch(/useStartRun\(dir, projectName, \{\s*asks: true,/);
        expect(Launch).toMatch(/useConfirmedDeploy\(revision,/);
        expect(Launch).toMatch(/startAsync\("step", view\.action\.targetid\)/);
        expect(Launch).toMatch(/syncDependency\(dir, \{ index: cicdSyncIndex\(view\.action\) \}\)/);
    });

    it("adds no command: no run, release, dispatch, rerun or cancel call of its own, and no GitHub launch", () => {
        for (const [name, source] of Object.entries({ "cicd-actions-launch.tsx": Launch, "cicd-live-host.tsx": Host, "cicd-actions-model.ts": Model })) {
            expect(source, `${name} calls a command`).not.toMatch(
                /missionRun\(|releaseStart\(|missionDepSync\(|releaseDispatchWorkflow|githubRunRerun|missionCancel|ciCancel|wshRpcCall|gh workflow run/
            );
        }
    });

    it("opens a workflow on GitHub and starts nothing of GitHub's", () => {
        expect(Launch).toMatch(/view\.mode === "github"[\s\S]*?launch\.open\(cicdWorkflowUrl\(/);
        expect(Model).toMatch(/view\.group === "workflow"[\s\S]*?mode: github \? "github" : "none"/);
    });

    it("never offers a launch to an action that runs: its control shows the run", () => {
        expect(Model).toMatch(/if \(view\.going\) \{\s*return \{ \.\.\.view, mode: "follow" \};/);
        expect(Launch).toMatch(/if \(view\.mode === "follow"\) \{\s*return <>\{render\(\{ onClick: \(\) => launch\.follow\(view\) \}\)\}<\/>;/);
    });

    it("leaves the Project header's menus as they were: the trigger and the single-build card are the CI/CD panel's choice", () => {
        expect(Build).toMatch(/trigger\?: MenuTrigger/);
        expect(Build).toMatch(/only\?: string/);
        expect(Build).toContain('t("mc.builds.buildLocal")');
        expect(Release).toMatch(/trigger\?: MenuTrigger/);
        expect(Release).toContain('t("mc.releaseMenu.release")');
        for (const other of ["project/next-station-header.tsx", "project/overview-cards.tsx"]) {
            expect(shell(other), `${other} passes a trigger`).not.toMatch(/\btrigger=\{/);
        }
    });
});

describe("the tab takes the Actions block through its slot and retires the fold of the old section (#2697, #2747)", () => {
    it("plugs the Actions block into the tab's one slot when the plan declares any action, from the plan and the answer's last runs", () => {
        expect(Host).toMatch(/<CicdLiveTab[\s\S]*?actions=\{\s*views\.length > 0 \? \(\s*<CicdActionsBlock/);
        expect(Host).not.toMatch(/actionsOpen|actionsSection|useCicdActionsOpen|unfolded/);
        expect(Host).toContain("useCicdPlan(dir, snapshot?.workflowsstamp)");
        expect(Host).toMatch(/cicdActionViews\(plan, live\?\.lasts, github\)/);
    });

    it("shows a launch's error and a build's question in the block, which is always open to say them", () => {
        expect(Host).toMatch(/<CicdActionsBlock[\s\S]*?error=\{error\}[\s\S]*?onDismissError=\{dismissError\}[\s\S]*?ask=\{ask\}/);
    });

    it("brings a run the developer follows into view, opening the block that holds it for this page only", () => {
        expect(Launch).toMatch(/revealRun\(root\.current, dir, cicdRunPlace\(/);
        expect(Launch).toMatch(/folds\.openForNow\(dir, block\)/);
        expect(Launch).toContain("blockOpen(globalStore.get(folds.foldsAtom), dir, block)");
    });

    it("is imported by cicd-view.tsx through a dynamic import only, so the entry bundle does not carry it", () => {
        expect(View).toMatch(/lazy\(\(\) => import\("\.\/cicd-live-host"\)/);
        expect(View).not.toMatch(/from "\.\/cicd-(?:live-host|actions[\w-]*)"/);
    });

    it("has no fold of the Actions any more: the fold file is gone and nothing reads the old setting", () => {
        expect(existsSync(join(Root, Shell, "mission/cicd-actions-fold.ts"))).toBe(false);
        expect(existsSync(join(Root, Shell, "mission/cicd-actions-fold.test.ts"))).toBe(false);
        for (const [name, source] of Object.entries({ ...Drawn, "cicd-live-tab.tsx": shell("mission/cicd-live-tab.tsx") })) {
            expect(code(source), `${name} reads the old fold`).not.toMatch(/cicdactions|CicdActionsKey|cicd-actions-fold/);
        }
    });

    it("keeps the old setting valid and describes it as obsolete, in Go, the schema and the types", () => {
        expect(read("pkg/wconfig/settingsconfig.go")).toMatch(
            /MoltentermCicdActions map\[string\]bool `json:"moltenterm:cicdactions,omitempty" jsonschema_description:"Obsolete since #2747: /
        );
        expect(read("pkg/wconfig/metaconsts.go")).toContain('"moltenterm:cicdactions"');
        expect(read("schema/settings.json")).toContain('"moltenterm:cicdactions"');
        expect(read("schema/settings.json")).toContain("Obsolete since #2747");
        expect(read("frontend/types/gotypes.d.ts")).toContain('"moltenterm:cicdactions"?: {[key: string]: boolean}');
        expect(read("pkg/molten/settingsmeta/settingsmeta.go")).toContain('hidden("moltenterm:cicdactions")');
    });

    it("declares the new setting of the live blocks' folds in Go, the schema, the types and the hidden settings", () => {
        expect(read("pkg/wconfig/settingsconfig.go")).toMatch(/MoltentermCicdFolds map\[string\]bool `json:"moltenterm:cicdfolds,omitempty"/);
        expect(read("pkg/wconfig/metaconsts.go")).toContain('ConfigKey_MoltentermCicdFolds');
        expect(read("schema/settings.json")).toContain('"moltenterm:cicdfolds"');
        expect(read("frontend/types/gotypes.d.ts")).toContain('"moltenterm:cicdfolds"?: {[key: string]: boolean}');
        expect(read("pkg/molten/settingsmeta/settingsmeta.go")).toContain('hidden("moltenterm:cicdfolds")');
        expect(read("UPSTREAM.md")).toContain("`moltenterm:cicdfolds`");
    });

    it("shows the preview server's page with the app's own blocks, over an invented plan", () => {
        expect(Preview).toContain("CicdLiveBlocks");
        expect(Preview).toContain("CicdActionsBlock");
        expect(Preview).not.toContain("ActionBarStub");
        expect(Preview).not.toContain("ActionsSectionStub");
    });
});
