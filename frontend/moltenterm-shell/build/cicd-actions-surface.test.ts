// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The CI/CD panel's Actions (#2697, epic #2693) are composed from the suite's kit and start through the launchers the app
// already has: the bar on the Pipeline block's line is BarTools, the unfolded section FactRows under a GroupHeader band, and
// no file draws a mark, a band, a bar or a row of its own; an action starts through ciRun, the Build and Release cards, the CD
// tab's confirmation and syncDependency, never through a new command, and a GitHub workflow is only opened. The guard reads
// the sources, as the other build/ guards do, while the file is collected (AGENTS.md, "Whole-tree scans in vitest", #2274).

import { readFileSync } from "fs";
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
const Fold = shell("mission/cicd-actions-fold.ts");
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

describe("the bar on the Pipeline block's line is the kit's bar (#2697)", () => {
    it("is BarTools and BarPlaces, and the chevron that unfolds the section is one more BarTool", () => {
        expect(Actions).toContain('from "../suite/bar-tool"');
        expect(Actions).toMatch(/<BarPlace\s+icon=\{Laptop\}/);
        expect(Actions).toMatch(/<BarPlace\s+icon=\{Cloud\}/);
        expect(Actions).toMatch(/<BarTool[\s\S]*?testId="cicd-actions-toggle"/);
        expect(Actions).toMatch(/icon=\{open \? ChevronUp : ChevronDown\}/);
    });

    it("gives each tool its icon, its short label, its state mark and the last run in its tip", () => {
        expect(Actions).toMatch(/<BarTool[\s\S]*?label=\{cicdActionTitle\(view\.action\)\}[\s\S]*?tip=\{cicdActionTip\(/);
        expect(Actions).toMatch(/text=\{cicdActionLabel\(view\.action\)\}[\s\S]*?mark=\{<ActionMarkView/);
    });

    it("draws the dominoes with the run rows' own mark, and the dot of a last run with the state mark", () => {
        expect(Actions).toMatch(/<RowMark tone="working" \/>/);
        expect(Actions).toMatch(/<StateMark kind=\{mark\} \/>/);
    });

    it("is fitted to the line by the kit, never by a breakpoint of the bar's own", () => {
        expect(Actions).not.toMatch(/@(?:max-|min-)?\[?\d[\w.]*\]?:hidden|hidden @/);
        expect(Actions).not.toMatch(/ResizeObserver|matchMedia/);
    });
});

describe("the unfolded section is the kit's rows under the kit's band (#2697)", () => {
    it("heads the rows with a first GroupHeader band that says its name only, and draws each action as a FactRow", () => {
        expect(Actions).toContain('from "../suite/group-header"');
        expect(Actions).toMatch(/<GroupHeader\s+form="band"[\s\S]*?inset=\{16\}[\s\S]*?first/);
        expect(Actions.match(/form="band"/g)).toHaveLength(1);
        expect(Actions).toContain('from "../suite/fact-row"');
        expect(Actions).toMatch(/<FactRow\s+density="compact"/);
        expect(Actions).toMatch(/<BlockRows[\s\S]*?data-testid="cicd-actions-rows"/);
    });

    it("tells where each action runs with the kit's Tag, and says a launch's failure with the kit's Callout", () => {
        expect(Actions).toMatch(/<Tag icon=\{place === "local" \? Laptop : Cloud\}>/);
        expect(Actions).toMatch(/<Callout tone="danger"/);
    });

    it("puts a button of the kit on each row, never a button of its own", () => {
        expect(Actions).toContain('from "../suite/button"');
        expect(Actions).not.toMatch(/<button[\s>]|molten-btn/);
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

describe("the tab takes the Actions through its slots and keeps the fold per project (#2697)", () => {
    it("plugs the bar, the unfolded state and the section into the tab's slots, from the plan and the answer's last runs", () => {
        expect(Host).toMatch(/<CicdLiveTab[\s\S]*?actions=\{[\s\S]*?<CicdActionsBar/);
        expect(Host).toMatch(/actionsOpen=\{unfolded\}/);
        expect(Host).toMatch(/actionsSection=\{[\s\S]*?<CicdActionsSection/);
        expect(Host).toContain("useCicdPlan(dir, snapshot?.workflowsstamp)");
        expect(Host).toMatch(/cicdActionViews\(plan, live\?\.lasts, github\)/);
    });

    it("is imported by cicd-view.tsx through a dynamic import only, so the entry bundle does not carry it", () => {
        expect(View).toMatch(/lazy\(\(\) => import\("\.\/cicd-live-host"\)/);
        expect(View).not.toMatch(/from "\.\/cicd-(?:live-host|actions[\w-]*)"/);
    });

    it("remembers the fold in a setting, per project folder, and never in the private session's localStorage", () => {
        expect(code(Fold)).not.toMatch(/\blocalStorage\b/);
        expect(Fold).toContain('"moltenterm:cicdactions"');
        expect(Fold).toContain("getSettingsKeyAtom(CicdActionsKey)");
        expect(Host).toContain("useCicdActionsOpen(dir)");
        expect(read("pkg/wconfig/settingsconfig.go")).toMatch(/MoltentermCicdActions map\[string\]bool `json:"moltenterm:cicdactions,omitempty"/);
        expect(read("pkg/wconfig/metaconsts.go")).toContain('"moltenterm:cicdactions"');
        expect(read("schema/settings.json")).toContain('"moltenterm:cicdactions"');
        expect(read("frontend/types/gotypes.d.ts")).toContain('"moltenterm:cicdactions"?: {[key: string]: boolean}');
        expect(read("pkg/molten/settingsmeta/settingsmeta.go")).toContain('hidden("moltenterm:cicdactions")');
    });

    it("is folded by default: only a project the developer unfolded is listed", () => {
        expect(Fold).toMatch(/actionsOpenOf[\s\S]*?=== true/);
    });

    it("shows the preview server's page with the app's own bar and section, over an invented plan", () => {
        expect(Preview).toContain("CicdActionsBar");
        expect(Preview).toContain("CicdActionsSection");
        expect(Preview).not.toContain("ActionBarStub");
        expect(Preview).not.toContain("ActionsSectionStub");
    });
});
