// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The CI/CD panel's History and Builds and releases tabs replaced the CI local, CI remote and CD tabs (#2699, epic #2693). This
// guard holds three things the unit tests cannot hold from one file. The two tabs are composed from the suite's kit and draw
// none of it by hand, so a change to a piece changes them the same way. They load lazily, out of the budgeted entry bundle.
// And no function of the old tabs is lost: each has its new place below, checked in the sources, and the three old tabs are
// gone. It reads the sources, as the other build/ guards do, while the file is collected (AGENTS.md, "Whole-tree scans in
// vitest", #2274).

import { existsSync, readFileSync } from "fs";
import { join, resolve } from "path";
import { describe, expect, it } from "vitest";
import { CicdRunsChoices, CicdRunsDefault, cicdRuns } from "../widget-options";

const Root = resolve(__dirname, "../../..");
const Shell = "frontend/moltenterm-shell";

const read = (rel: string) => readFileSync(join(Root, Shell, rel), "utf8");
const readRoot = (rel: string) => readFileSync(join(Root, rel), "utf8");

const History = read("mission/cicd-history.tsx");
const HistoryTab = read("mission/cicd-history-tab.tsx");
const HistoryModel = read("mission/cicd-history-model.ts");
const Builds = read("mission/cicd-builds.tsx");
const BuildsTab = read("mission/cicd-builds-tab.tsx");
const Mark = read("mission/cicd-run-mark.tsx");
const ReviewsLine = read("mission/cicd-reviews-line.tsx");
const View = read("mission/cicd-view.tsx");
const Header = read("mission/cicd-header.tsx");
const Frame = read("mission/mission-frame.tsx");
const Open = read("mission/cicd-open.ts");
const TabFiles = {
    "cicd-history.tsx": History,
    "cicd-builds.tsx": Builds,
    "cicd-run-mark.tsx": Mark,
    "cicd-reviews-line.tsx": ReviewsLine,
};

// The JSX text of a source: what sits between a tag's end and the next tag, outside braces.
function jsxText(source: string): string[] {
    return [...source.matchAll(/(?<![=-])>([^<>{}\n]+)</g)].map((m) => m[1].trim()).filter((s) => /[A-Za-zÀ-ÿ]{2}/.test(s));
}

describe("the History and Builds tabs are the suite's kit, composed (#2699)", () => {
    it("draw the History with SectionBlock, GroupHeader bands, the compact RunRow, the timeline's steps, FactRow and EmptyLine", () => {
        expect(History).toContain('from "../suite/suite"');
        expect(History).toContain('from "../suite/group-header"');
        expect(History).toContain('from "../suite/fact-row"');
        expect(History).toContain('from "../suite/empty-line"');
        expect(History).toContain('from "../suite/controls"');
        expect(History.match(/<SectionBlock/g)).toHaveLength(3);
        expect(History.match(/form="band"/g)).toHaveLength(2);
        expect(History).toMatch(/<RunRow[\s\S]*?density="compact"/);
        expect(History).toContain("<FactRow");
        expect(History).toContain("<RunSteps");
        expect(History).toContain("<StepBar");
        expect(History).toContain("<SegmentedControl");
        expect(History).toContain("<LoadingState");
    });

    it("draw the Builds with SectionBlock, the compact RunRow, FactRow, Tag and EmptyLine", () => {
        expect(Builds).toContain('from "../suite/suite"');
        expect(Builds).toContain('from "../suite/fact-row"');
        expect(Builds).toContain('from "../suite/empty-line"');
        expect(Builds.match(/<SectionBlock/g)).toHaveLength(2);
        expect(Builds).toMatch(/<RunRow[\s\S]*?density="compact"/);
        expect(Builds).toContain("<FactRow");
        expect(Builds).toContain("<Tag");
    });

    it("draw no tile, band, bar, chip, row or mark of their own: no class of the kit, no capitals with tracking, no raw colour", () => {
        for (const [name, source] of Object.entries(TabFiles)) {
            expect(source.match(/["'` ]df-[\w-]+/g) ?? [], `${name} names a class of the kit`).toEqual([]);
            expect(source, `${name} writes capitals`).not.toMatch(/\buppercase\b|\btracking-/);
            expect(source, `${name} writes a raw colour`).not.toMatch(/\brgba?\(|\bhsla?\(|#[0-9a-f]{6}\b|bg-(?:white|black)/);
            expect(source, `${name} draws a state mark by hand`).not.toMatch(/bg-\[var\(--(?:mt|df)-state-/);
            expect(source, `${name} draws a button by hand`).not.toMatch(/<button\b/);
            expect(source, `${name} uses a native tooltip`).not.toMatch(/<(?:button|span|div|i|svg|a|p|code)\b[^>]*\btitle=/);
        }
    });

    it("leave every word to the interface's texts, and never name the machine's system", () => {
        for (const [name, source] of Object.entries({ ...TabFiles, "cicd-history-tab.tsx": HistoryTab, "cicd-builds-tab.tsx": BuildsTab })) {
            expect(jsxText(source), `${name} has a literal text`).toEqual([]);
        }
    });

    it("take their data and their commands through props and an env: no wavesrv call in a view", () => {
        for (const [name, source] of Object.entries({ "cicd-history.tsx": History, "cicd-builds.tsx": Builds, "cicd-history-model.ts": HistoryModel })) {
            expect(source, `${name} calls wavesrv`).not.toMatch(/mission-client|wshRpcCall|RpcApi|TabRpcClient/);
            // The live answer's types are its own; its hooks and calls are not.
            expect(source, `${name} imports the live client's code`).not.toMatch(/import (?!type)[^;]*from "\.\/cicd-live-(?:client|log)"/);
        }
        expect(History).toContain("export type HistoryEnv");
        expect(Builds).toContain("export type BuildsEnv");
    });

    it("write a date, an age and a length of time through the app's time module, never a formatter of their own", () => {
        for (const [name, source] of Object.entries({ ...TabFiles, "cicd-history-model.ts": HistoryModel })) {
            expect(source, `${name} formats a time by hand`).not.toMatch(/Intl\.DateTimeFormat|toLocale\w*String|toISOString\(\)\.slice/);
        }
        expect(History).toContain('from "../time-format"');
        expect(HistoryModel).toContain('from "../time-format"');
    });
});

describe("the new tabs stay out of the entry bundle (#2699)", () => {
    // views.ts registers the CI/CD view statically, so everything cicd-view.tsx imports statically is in the entry bundle,
    // which is budgeted (scripts/perf): a tab, its rows and the kit under them load when the panel shows it.
    it("are imported by cicd-view.tsx through a dynamic import, and by no other file of the entry statically", () => {
        expect(View).toMatch(/lazy\(\(\) => import\("\.\/cicd-history-tab"\)/);
        expect(View).toMatch(/lazy\(\(\) => import\("\.\/cicd-builds-tab"\)/);
        expect(View).not.toMatch(/from "\.\/cicd-(?:history|builds|run-mark|clock)[\w-]*"/);
        for (const [name, source] of [
            ["cicd-header.tsx", Header],
            ["mission-frame.tsx", Frame],
            ["cicd-open.ts", Open],
        ]) {
            expect(source, `${name} imports a tab`).not.toMatch(/from "\.\/cicd-(?:history|builds)/);
        }
    });
});

// Every function of the three tabs the panel had, and where it went. A row has a marker in the file that keeps that function
// in the sources: the History and Builds and releases tabs, or the pipeline's Actions (#2697) for the branch picker, Run all
// again, Run and the pipeline's steps and deploys.
type Place = { was: string; file: string; markers: RegExp[] };

const Places: Place[] = [
    { was: "CI local: the run list, newest first, 20 kept", file: "mission/cicd-history.tsx", markers: [/data-testid="cicd-history-day"/, /cicd-history-run/] },
    { was: "CI local: a row's Logs", file: "mission/cicd-history.tsx", markers: [/data-testid="cicd-history-log-toggle"/] },
    { was: "CI local: a row's Rerun, behind a question, only what is not green", file: "mission/cicd-history.tsx", markers: [/data-testid="cicd-history-rerun"/, /<RerunConfirm/, /mc\.ciLocal\.rerunQuestion/] },
    { was: "CI local: a row's commit on GitHub", file: "mission/cicd-history.tsx", markers: [/data-testid="cicd-history-github"/, /historyGithubUrl/] },
    { was: "CI local: the run detail, a job chip each, the prepare step first", file: "mission/cicd-history.tsx", markers: [/function CiDetail/, /onPick=\{setPicked\}/, /CiPrepareJob/] },
    { was: "CI local: the job's live log, read where it stopped while it runs", file: "mission/cicd-history-tab.tsx", markers: [/useCicdRunLog\(dir, run, job\)/] },
    { was: "CI local: the run's tree, its id and its error", file: "mission/cicd-history.tsx", markers: [/mc\.ciLocal\.tree/, /run\.error/, /serverText\(run\.errortext/] },
    { was: "CI local: the trust prompt a rerun asks for", file: "mission/cicd-history-tab.tsx", markers: [/<TrustPrompt/, /missionTrust\(dir/, /result\?\.untrusted/] },
    { was: "CI local: the local CI runs one run at a time", file: "mission/cicd-history.tsx", markers: [/localCiRunning/] },
    { was: "CI local: the pipeline's banner and warnings", file: "mission/cicd-view.tsx", markers: [/<PipelineBanner/, /mc\.cicd\.warning/] },
    { was: "CI local: the empty list says the pipeline has no job, or is not connected", file: "mission/cicd-history-model.ts", markers: [/mc\.cicd\.connectFirst/, /mc\.cicd\.noJob/] },
    { was: "CI remote: N pull requests waiting, to Integration", file: "mission/cicd-view.tsx", markers: [/<ReviewsLine/] },
    { was: "CI remote: the trunk and release branches' CI, jobs, usual durations", file: "mission/cicd-history.tsx", markers: [/export function TrunkBlock/, /trunkPhases/, /trunkContext/] },
    { was: "CI remote: the release that waits on a run, and its link to Project", file: "mission/cicd-history.tsx", markers: [/data-testid="ci-branch-awaited"/, /env\.showRelease\(\)/] },
    { was: "CI remote: a run's failed steps", file: "mission/cicd-history-model.ts", markers: [/mc\.remote\.failedStepsList/] },
    { was: "CI remote: the scheduled workflows with their next runs and last run", file: "mission/cicd-history.tsx", markers: [/export function ScheduledBlock/, /line\.next\.map/, /mc\.remote\.last/] },
    { was: "CI remote: a workflow GitHub scheduled that no local file declares", file: "mission/cicd-history-model.ts", markers: [/githubOnlySchedules/] },
    { was: "CI remote: the recent runs, 30 kept, with their Logs (the failed steps of a red run)", file: "mission/cicd-history.tsx", markers: [/mc\.remote\.failedSteps/, /mc\.remote\.wholeLog/, /mc\.remote\.itsEnd/] },
    { was: "CI remote: a GitHub run's Rerun, its failed jobs when it failed", file: "mission/cicd-history-tab.tsx", markers: [/githubRunRerun\(dir, run\.rerun\.runid/] },
    { was: "CI remote: a run's page on GitHub", file: "mission/cicd-history.tsx", markers: [/mc\.remote\.openOnGithub/] },
    { was: "CI remote: why GitHub is not read (gh missing, signed out, no repository)", file: "mission/cicd-history-tab.tsx", markers: [/githubStateMessage\(github\)/] },
    { was: "CI remote: a finished run never took 0 s", file: "mission/cicd-history-model.ts", markers: [/hasUnknownDuration/, /mc\.remote\.unknownDuration/] },
    { was: "CD: the ten last local builds with their state, commit and age", file: "mission/cicd-builds.tsx", markers: [/BuildsShown = 10/, /testId="build-history-row"/] },
    { was: "CD: a build's log on demand", file: "mission/cicd-builds.tsx", markers: [/data-testid="build-history-log-toggle"/, /build-history-log/] },
    { was: "CD: what a build delivered, opened or shown in its folder", file: "mission/cicd-builds.tsx", markers: [/data-testid="build-history-open"/, /data-testid="build-history-folder"/, /pathParent\(delivered\)/] },
    { was: "CD: no build declared, no build yet", file: "mission/cicd-builds.tsx", markers: [/mc\.registry\.noBuildDeclared/, /mc\.builds\.noLocalBuild/] },
    { was: "CD: the tag registry, planned, release candidate and public", file: "mission/cicd-builds.tsx", markers: [/export function RegistryBlock/, /data-testid="registry-row"/, /mc\.registry\.kind/] },
    { was: "CD: a version's notes", file: "mission/cicd-builds.tsx", markers: [/data-testid="registry-notes-toggle"/, /data-testid="registry-notes"/] },
    { was: "CD: the release's or the milestone's page", file: "mission/cicd-builds.tsx", markers: [/data-testid="registry-open"/, /mc\.registry\.openMilestone/, /mc\.registry\.openRelease/] },
    { was: "CD: the builds made from a tag's commit, the milestone's issues, latest and draft", file: "mission/cicd-builds.tsx", markers: [/mc\.registry\.built"/, /mc\.registry\.issuesClosed/, /mc\.registry\.latest/, /mc\.registry\.draft/] },
    { was: "CD: why GitHub's releases are not there", file: "mission/cicd-builds-tab.tsx", markers: [/githubStateMessage\(github\)/] },
    { was: "CI local: the branch picker, marked by what the CI says of each branch", file: "mission/cicd-actions-launch.tsx", markers: [/aria-label=\{t\("mc\.ciLocal\.branch"\)\}/, /branchMark\(branchCi\(state, b\.name\)\.status\)/] },
    { was: "CI local: Run all again", file: "mission/cicd-actions-launch.tsx", markers: [/label=\{t\("mc\.ciLocal\.runAll"\)\}/, /ciRun\(dir, onBranch, forceRun, /] },
    { was: "CI local: the trust prompt of a run on a branch", file: "mission/cicd-actions-launch.tsx", markers: [/<TrustPrompt/, /missionTrust\(dir, pending\.info\.hash\)/] },
    { was: "CI local, CI remote and CD: the adapter steps of every section, run through the trust rule", file: "mission/cicd-actions-launch.tsx", markers: [/startAsync\("step", view\.action\.targetid\)/] },
    { was: "CD: a deploy, asked first like the CD tab did", file: "mission/cicd-actions-launch.tsx", markers: [/useConfirmedDeploy\(revision/, /askDeploy\(cicdDeployTarget\(view\.action\)\)/] },
    { was: "Header: the link to Project", file: "mission/cicd-header.tsx", markers: [/function ProjectLink/, /MoltentermProjectView/] },
    { was: "Live: \"All the history\" opens the History", file: "mission/cicd-view.tsx", markers: [/onShowHistory=\{\(\) => \{\s*setFilter\("all"\);\s*setTab\("history"\);/] },
    { was: "The activity popover's local CI row opens the Live tab", file: "activity/activity-open.ts", markers: [/openCicdTab\("live"\)/] },
    { was: "The release card's link to the CI it waits on opens the trunk and release CI", file: "mission/release-run-panel.tsx", markers: [/openCicdTab\(\{ tab: "history", section: "trunk" \}/] },
];

describe("no function of the CI local, CI remote and CD tabs is lost (#2699)", () => {
    for (const place of Places) {
        it(`${place.was}: kept in ${place.file}`, () => {
            const source = read(place.file);
            for (const marker of place.markers) {
                expect(source, `${place.file} lost ${marker}`).toMatch(marker);
            }
        });
    }

    it("keeps the three old tabs out of the sources, and none of their components or files", () => {
        for (const gone of ["mission/ci-local-panel.tsx", "mission/cicd-panels.tsx"]) {
            expect(existsSync(join(Root, Shell, gone)), `${gone} is still there`).toBe(false);
        }
        expect(View).not.toMatch(/LocalCiRunner|RemoteCiTab|CdTab|LocalCiTab/);
        expect(Header).not.toMatch(/mc\.cicd\.tab\.(?:local|remote|cd)/);
    });

    it("keeps the functions the Actions of #2697 hold out of this panel's tabs: the branch picker, Run all again, Run", () => {
        // They were the CI local tab's head. The pipeline's Actions give them (Actions > Local CI, its branch menu with the
        // same marks, "Run all again"), checked above in the Actions' launcher.
        for (const source of [History, HistoryTab, View]) {
            expect(source).not.toMatch(/mc\.ciLocal\.runAll|mc\.ciLocal\.branch"/);
        }
    });

    it("draws the adapter steps nowhere in the panel's tabs: every step and deploy of the pipeline is an Action", () => {
        // The tabs listed the steps of their section (cilocal, ciremote, cd) under their rows. The pipeline's plan makes an
        // action of every step whatever its section, and a step with an environment is a deploy asked first (#2697).
        expect(View).not.toMatch(/AdapterSteps|adapter-steps|steps\("/);
        const plan = readRoot("pkg/molten/mission/cicd_plan.go");
        expect(plan).toMatch(/for _, step := range pipeline\.Steps \{\s*id := CicdActionStep \+ ":" \+ step\.Id/);
        expect(plan).toContain("Variant: step.Section");
        expect(plan).toContain("Environment: step.Environment");
    });
});

describe("a tab opened from elsewhere, or saved in the settings, lands on the tab that holds what the old one held (#2699)", () => {
    it("maps the three retired names, and the setting's choices are the tabs that exist", () => {
        expect(cicdRuns("local")).toBe("history");
        expect(cicdRuns("remote")).toBe("history");
        expect(cicdRuns("cd")).toBe("builds");
        expect(CicdRunsChoices.map((c) => c.value)).toEqual(["live", "history", "builds"]);
        expect(CicdRunsDefault).toBe("live");
    });

    it("gives the view the filter, the section and the commit a request names, and reads the setting through the tab model", () => {
        expect(View).toContain("cicdTarget(useAtomValue(getOverrideConfigAtom(blockId, CicdRunsKey");
        expect(View).toMatch(/setFilter\(request\.filter \?\? "all"\)/);
        expect(View).toMatch(/setFocus\(\s*request\.section \|\| request\.sha \?/);
        expect(Open).toContain("asCicdTarget(request)");
    });

    it("never writes the panel's saved tab when a request names a commit: the view keeps the request to itself (#2740)", () => {
        expect(Open).not.toMatch(/CicdRunsKey|setSetting|SetConfig|SetMetaCommand/);
        expect(View).not.toMatch(/setSetting|SetConfig|SetMetaCommand/);
    });

    it("keeps the setting's list the same in the settings screen (Go) as in the command panel (TypeScript)", () => {
        const meta = readRoot("pkg/molten/settingsmeta/settingsmeta.go");
        const line = meta.split("\n").find((l) => l.includes('Key: "cicd:runs"'));
        expect(line, "the cicd:runs setting is not in settingsmeta.go").toBeTruthy();
        const options = [...line.matchAll(/\{Value: "(\w+)"/g)].map((m) => m[1]);
        expect(options).toEqual(CicdRunsChoices.map((c) => c.value));
        expect(line).toContain(`Default: "${CicdRunsDefault}"`);
        const config = readRoot("pkg/wconfig/settingsconfig.go");
        const field = config.split("\n").find((l) => l.includes('json:"cicd:runs,omitempty"'));
        expect([...field.matchAll(/enum=(\w+)/g)].map((m) => m[1])).toEqual(CicdRunsChoices.map((c) => c.value));
        const schema = JSON.parse(readRoot("schema/settings.json"));
        const entry = schema.$defs.SettingsType.properties["cicd:runs"];
        expect(entry.enum).toEqual(CicdRunsChoices.map((c) => c.value));
        expect(entry["x-moltenterm"].default).toBe(CicdRunsDefault);
    });
});
