// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The live blocks of the CI/CD panel's "En direct" tab (#2696, #2747), drawn from a live answer and a stub of the commands:
// EN COURS, EN ATTENTE while something waits and TERMINÉS RÉCEMMENT as the Integration panel's sections (count, summary line,
// fold), the place tag on every run, and the slot of the Actions block that comes last.

import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { I18nModel } from "../i18n/i18n";
import type { CicdLive, CicdRun, CicdStep } from "./cicd-live-client";
import type { CicdLiveFoldState } from "./cicd-live-folds";
import { CicdLiveBlocks, CicdLiveBlocksProps, CicdLiveEnv, CicdLiveEnvProvider } from "./cicd-live-pipeline";

const Now = 1_000_000_000;
const Min = 60_000;
const Github = "https://github.com/acme/orbit-notes";

const env: CicdLiveEnv = {
    useLog: () => ({ text: "line one\nline two", shown: true }),
    cancel: async () => {},
    dismiss: async () => {},
    rerunFailed: async () => {},
    open: () => {},
    followRelease: () => {},
    showHistory: () => {},
};

function run(id: string, over: Partial<CicdRun> = {}): CicdRun {
    return {
        id,
        source: "ci",
        place: "local",
        ref: id,
        state: "running",
        startedat: Now - 5 * Min,
        steps: [
            { id: "a", name: "Ledger", status: "done" },
            { id: "b", name: "Vitest", status: "running", startedat: Now - 111_000 },
            { id: "c", name: "Build", status: "todo" },
        ],
        branch: "fix/1234-export-csv",
        ...over,
    };
}

const red = run("gh:1", {
    source: "github",
    place: "github",
    name: "Nightly",
    state: "failure",
    pinned: true,
    event: "schedule",
    branch: "develop",
    finishedat: Now - 5 * Min,
    url: `${Github}/actions/runs/1`,
    failure: { step: "Full suites", detail: "3 Go tests failed" },
    rerun: { runid: 1, failed: true },
    steps: [],
});

const githubRunning = run("gh:2", {
    source: "github",
    place: "github",
    name: "CI",
    event: "pull_request",
    pr: { number: 1234, url: `${Github}/pull/1234` },
    url: `${Github}/actions/runs/2`,
});

const release = run("run:rel", {
    source: "release",
    name: "Release candidate 1.0.0",
    tag: "v1.0.0-rc.1",
    cancel: true,
});

const local = run("ci:1", { ticket: 1234, cancel: true });

const queued = run("gh:3", {
    source: "github",
    place: "github",
    name: "CI",
    state: "queued",
    event: "push",
    branch: "develop",
    createdat: Now - 2 * Min,
    title: "fix(#1233): filters keep their order",
    url: `${Github}/actions/runs/3`,
    steps: [],
});

const done = (id: string, state: CicdRun["state"] = "success", over: Partial<CicdRun> = {}) =>
    run(id, { state, finishedat: Now - 180 * Min, startedat: Now - 186 * Min, steps: [], ...over });

function live(over: Partial<CicdLive> = {}): CicdLive {
    return {
        dir: "/p",
        rev: 1,
        at: Now,
        githublive: true,
        runs: [],
        queued: [],
        recent: [],
        summary: { running: 0, failed: 0, queued: 0 },
        lasts: {},
        ...over,
    };
}

function render(answer: CicdLive, props: Partial<CicdLiveBlocksProps> = {}) {
    return renderToStaticMarkup(
        <CicdLiveEnvProvider value={env}>
            <CicdLiveBlocks live={answer} now={Now} github={Github} {...props} />
        </CicdLiveEnvProvider>
    );
}

const busy = live({
    runs: [red, local, release],
    queued: [queued],
    recent: [
        done("ci:0", "success", { place: "local" }),
        done("gh:0", "failure", { source: "github", place: "github", name: "CI", event: "pull_request" }),
        done("run:d1", "success", { source: "step", name: "Deploy to preprod" }),
        done("run:g1", "success", { source: "build", name: "Build gold" }),
    ],
    summary: { running: 2, failed: 1, queued: 1, lastendat: Now - 5 * Min },
});

const atRest = live({
    recent: [done("ci:0")],
    summary: { running: 0, failed: 0, queued: 0, lastendat: Now - 180 * Min },
});

// What a block draws, from its own test id to the next section's: the rows, its summary and its line.
function block(html: string, id: string): string {
    const start = html.indexOf(`data-testid="cicd-live-block-${id}"`);
    if (start < 0) {
        return "";
    }
    const next = html.indexOf("<section", start + 1);
    return html.slice(start, next < 0 ? undefined : next);
}

function summaryOf(html: string): string {
    return html.match(/class="df-block-summary" data-tip="[^"]*">([^<]*)</)?.[1] ?? "";
}

// Every run row of a render: from its test id to the next row's or section's.
function rows(html: string): string[] {
    const starts = [...html.matchAll(/data-testid="(cicd-live-run|cicd-live-waiting|cicd-live-recent)"/g)].map(
        (m) => m.index
    );
    return starts.map((start, i) => {
        const next = html.indexOf("<section", start + 1);
        const end = Math.min(starts[i + 1] ?? html.length, next < 0 ? html.length : next);
        return html.slice(start, end);
    });
}

describe("the blocks of the live tab (#2747)", () => {
    it("are, in order, EN COURS, EN ATTENTE, TERMINÉS RÉCEMMENT and then what the host gives, with no band and no pill", () => {
        const html = render(busy, { actions: <section data-testid="host-actions">Actions</section> });
        const at = ["running", "waiting", "recent"].map((id) => html.indexOf(`data-testid="cicd-live-block-${id}"`));
        expect(at.every((index) => index > 0)).toBe(true);
        expect(at[0]).toBeLessThan(at[1]);
        expect(at[1]).toBeLessThan(at[2]);
        expect(at[2]).toBeLessThan(html.indexOf('data-testid="host-actions"'));
        expect(html).not.toContain('data-form="band"');
        expect(html).not.toContain("cicd-live-pipeline");
        expect(html).not.toContain("cicd-live-activity");
        expect(html).not.toContain("cicd-live-band");
    });

    it("are the Integration panel's sections: a brass tile each, the chip that folds, open until the developer folds them", () => {
        const html = render(busy);
        expect(html.match(/class="df-block"/g)).toHaveLength(3);
        expect(html.match(/df-icon-tile/g)).toHaveLength(3);
        expect(html.match(/<span class="df-chip" data-fold="">/g)).toHaveLength(3);
        expect(html.match(/aria-expanded="true"/g)).toHaveLength(3);
        expect(block(html, "running")).toContain("lucide-workflow");
        expect(block(html, "waiting")).toContain("lucide-clock");
        expect(block(html, "recent")).toContain("lucide-circle-check-big");
        for (const id of ["running", "waiting", "recent"]) {
            expect(html).toContain(`data-testid="cicd-live-block-${id}-toggle"`);
        }
    });

    it("name themselves EN COURS, EN ATTENTE and TERMINÉS RÉCEMMENT in the interface's words", () => {
        const html = render(busy);
        expect(html).toMatch(/df-chip-fold-text">Running</);
        expect(html).toMatch(/df-chip-fold-text">Waiting</);
        expect(html).toMatch(/df-chip-fold-text">Finished recently</);
    });

    it("draw no band, no pill and no bar but the history tool of the recent block", () => {
        const html = render(busy);
        expect(html.match(/class="df-bar"/g)).toHaveLength(1);
        expect(block(html, "recent")).toContain('class="df-bar"');
    });

    it("show the host's Actions block after the recent one, as the last block", () => {
        const html = render(busy, { actions: <section data-testid="host-actions">Actions</section> });
        const recent = html.indexOf('data-testid="cicd-live-block-recent"');
        expect(html.indexOf("host-actions")).toBeGreaterThan(recent);
        expect(html.indexOf("host-actions")).toBeGreaterThan(html.lastIndexOf("cicd-live-recent"));
        expect(html.indexOf("host-actions")).toBeGreaterThan(html.indexOf("df-block-summary"));
    });
});

describe("EN COURS", () => {
    it("counts the runs listed, the failure held included, and says what is red, where they are and when the last ended", () => {
        const html = block(render(busy), "running");
        expect(html).toMatch(/class="df-count">3</);
        expect(summaryOf(html)).toBe("1 failed · 2 on this computer · 1 on GitHub · last ended 5 min ago");
    });

    it("keeps wavesrv's order: the red run held first, then the runs going", () => {
        const html = render(live({ runs: [red, local, githubRunning, release] }));
        const names = [...html.matchAll(/data-testid="run-row-name">([^<]*)</g)].map((m) => m[1]);
        expect(names.slice(0, 4)).toEqual([
            "Nightly",
            "Local CI · fix/1234-export-csv",
            "GitHub Actions · CI of PR #1234",
            "Release candidate 1.0.0",
        ]);
    });

    it("keeps the rows where the launchers look for them: the runs' list and its rows", () => {
        const html = render(busy);
        expect(html).toMatch(/data-testid="cicd-live-runs" class="df-block-rows"/);
        expect(html.match(/data-testid="cicd-live-run"/g)).toHaveLength(3);
    });

    it("folds into its line with the dominoes by its count while a run goes, and hides its rows", () => {
        const folds: CicdLiveFoldState = { isOpen: (id) => id !== "running", onToggle: () => {} };
        const html = render(busy, { folds });
        const running = block(html, "running");
        expect(running).toContain('aria-expanded="false"');
        expect(running).toMatch(/class="df-block-body"[^>]*hidden=""/);
        expect(running).toContain('data-testid="cicd-live-block-running-toggle-working"');
        expect(running).toContain("A run is going");
        expect(running).toMatch(/class="df-count">3</);
        expect(running).not.toContain("run-row-name");
        expect(block(html, "recent")).toContain('aria-expanded="true"');
    });

    it("shows no dominoes when nothing goes, folded or not", () => {
        const folds: CicdLiveFoldState = { isOpen: (id) => id !== "running", onToggle: () => {} };
        const html = render(live({ runs: [red], summary: { running: 0, failed: 1, queued: 0 } }), { folds });
        expect(html).not.toContain("cicd-live-block-running-toggle-working");
    });

    it("is there at rest, with no count, when the last run ended, and the empty line pointing at the Actions below", () => {
        const html = render(atRest, { actions: <section data-testid="host-actions">Actions</section> });
        const running = block(html, "running");
        expect(running).not.toContain("df-count");
        expect(summaryOf(running)).toBe("last ended 3 h ago");
        expect(running).toContain('data-testid="cicd-live-empty"');
        expect(running).toContain("Nothing runs, neither on this computer nor on GitHub.");
        expect(running).toContain("Start an action from Actions, below.");
        expect(running).not.toContain("cicd-live-runs");
    });

    it("points at the Actions only when the host gives some", () => {
        expect(render(atRest)).not.toContain("Start an action");
    });

    it("has no summary when nothing ran at all", () => {
        expect(summaryOf(block(render(live()), "running"))).toBe("");
    });

    it("says this computer alone when GitHub cannot be read, with the reason in a callout in the block", () => {
        const html = render(live({ githubstate: "loggedout" }));
        const running = block(html, "running");
        expect(running).toContain("Nothing runs on this computer.");
        expect(running).not.toContain("neither on this computer");
        expect(running).toContain('data-testid="cicd-live-github-note"');
        expect(running).toContain("gh is logged out");
    });

    it("is drawn alone, with the loading state in its body, before the first answer", () => {
        const html = render(null, { actions: <section data-testid="host-actions">Actions</section> });
        expect(html).toContain('data-testid="cicd-live-loading"');
        expect(html.match(/class="df-block"/g)).toHaveLength(1);
        expect(html).not.toContain("df-block-summary");
        expect(html).not.toContain("host-actions");
    });
});

describe("EN ATTENTE", () => {
    it("is absent when nothing waits, as a state group is when it holds nothing", () => {
        const html = render(live({ recent: [done("ci:0")] }));
        expect(html).not.toContain("cicd-live-block-waiting");
        expect(html).not.toContain('data-testid="cicd-live-waiting"');
    });

    it("is there with its count and what it says of the wait when something waits", () => {
        const html = block(render(busy), "waiting");
        expect(html).toMatch(/class="df-count">1</);
        expect(summaryOf(html)).toBe("1 on GitHub · the oldest for 2 min");
        expect(html.match(/data-testid="cicd-live-waiting"/g)).toHaveLength(1);
        expect(html).toContain("On GitHub");
    });

    it("leaves out how long the oldest waited when it is not a minute yet", () => {
        const fresh = { ...queued, createdat: Now - 20_000 };
        expect(summaryOf(block(render(live({ queued: [fresh] })), "waiting"))).toBe("1 on GitHub");
    });
});

describe("TERMINÉS RÉCEMMENT", () => {
    it("counts what ended, says how it went and when the last one did", () => {
        const html = block(render(busy), "recent");
        expect(html).toMatch(/class="df-count">4</);
        expect(summaryOf(html)).toBe("3 succeeded · 1 failed · the last 3 h ago");
        expect(html.match(/data-testid="cicd-live-recent"/g)).toHaveLength(4);
    });

    it("carries All the history on its line, as a tool of the bar that opens the history, folded or not", () => {
        const html = block(render(busy), "recent");
        expect(html).toMatch(/class="df-bar"[\s\S]*?data-testid="cicd-live-history"/);
        expect(html.match(/data-testid="cicd-live-history"/g)).toHaveLength(1);
        expect(html).toContain("All the history");
        const folds: CicdLiveFoldState = { isOpen: (id) => id !== "recent", onToggle: () => {} };
        expect(block(render(busy, { folds }), "recent")).toContain("cicd-live-history");
    });

    it("is there when nothing ended lately, with its empty line, as Integration's standing blocks are", () => {
        const html = block(render(live({ runs: [local] })), "recent");
        expect(html).toContain('data-testid="cicd-live-recent-empty"');
        expect(html).toContain("Nothing ran these last days.");
        expect(html).not.toContain("df-count");
        expect(summaryOf(html)).toBe("");
        expect(html).toContain("cicd-live-history");
    });

    it("hides its rows while folded and keeps its line", () => {
        const folds: CicdLiveFoldState = { isOpen: (id) => id !== "recent", onToggle: () => {} };
        const html = block(render(busy, { folds }), "recent");
        expect(html).toContain('aria-expanded="false"');
        expect(html).not.toContain('data-testid="cicd-live-recent"');
        expect(html).toMatch(/class="df-count">4</);
    });
});

describe("the runs", () => {
    it("gives a red run held its rerun, its Log and its dismissal, and nothing to cancel", () => {
        const html = render(live({ runs: [red], summary: { running: 0, failed: 1, queued: 0 } }));
        expect(html).toContain('data-testid="cicd-live-rerun"');
        expect(html).toContain('data-testid="cicd-live-dismiss"');
        expect(html).toContain('data-testid="run-row-log-toggle"');
        expect(html).not.toContain("cicd-live-cancel");
        expect(html).not.toContain("cicd-live-open-github");
    });

    it("gives a run of this computer its ticket and a cancel, a GitHub run its pull request and its page", () => {
        const html = render(live({ runs: [local, githubRunning], summary: { running: 2, failed: 0, queued: 0 } }));
        expect(html).toContain(">#1234<");
        expect(html).toContain(">PR #1234<");
        expect(html.match(/data-testid="cicd-live-cancel"/g)).toHaveLength(1);
        expect(html.match(/data-testid="cicd-live-open-github"/g)).toHaveLength(1);
    });

    it("follows the release from its row, which has no cancel: the release is stopped in Project", () => {
        const html = render(live({ runs: [release], summary: { running: 1, failed: 0, queued: 0 } }));
        expect(html).toContain('data-testid="cicd-live-follow-release"');
        expect(html).not.toContain("cicd-live-cancel");
    });

    it("unfolds a run's steps and its log, side by side from 72 rem, as the Project band's rows do", () => {
        const html = render(live({ runs: [local], summary: { running: 1, failed: 0, queued: 0 } }), {
            unfolded: [local.id],
        });
        expect(html).toContain('data-testid="run-row-unfolded"');
        expect(html).toContain("@min-[72rem]:grid-cols-2");
        expect(html).toContain('data-testid="run-row-steps"');
        expect(html).toContain('data-testid="cicd-live-log"');
        expect(html).toContain("line two");
        expect(html).toMatch(/CI LOCAL|Local CI/);
        expect(html.match(/class="df-step-bar"/g)).toHaveLength(1);
        expect(html).not.toContain("run-row-current");
        const folded = render(live({ runs: [local], summary: { running: 1, failed: 0, queued: 0 } }));
        expect(folded).not.toContain("run-row-unfolded");
    });

    it("draws what waits and what ended as compact rows with their mark and one action", () => {
        const html = render(busy);
        expect(html.match(/data-density="compact"/g)).toHaveLength(5);
        expect(html).toContain('data-state="ready"');
        expect(html).toContain('data-state="blocked"');
    });
});

describe("the place tag of every run (#2747)", () => {
    it("is one kit Tag on each row of the three blocks, right after the name, before the bar", () => {
        const html = render(busy);
        const all = rows(html);
        expect(all).toHaveLength(8);
        for (const row of all) {
            expect(row.match(/class="df-tag"/g), row.slice(0, 80)).toHaveLength(1);
            const name = row.indexOf('data-testid="run-row-name"');
            const place = row.indexOf('data-testid="run-row-place"');
            expect(place).toBeGreaterThan(name);
            const phases = row.indexOf('data-testid="run-row-phases"');
            if (phases >= 0) {
                expect(place).toBeLessThan(phases);
            }
            expect(place).toBeLessThan(row.indexOf('data-testid="run-row-actions"'));
        }
    });

    it("says this computer with the laptop and GitHub with the cloud, in the words of the interface", () => {
        const here = rows(render(live({ runs: [local] })))[0];
        expect(here).toMatch(/lucide-laptop[\s\S]*?This computer/);
        const github = rows(render(live({ runs: [githubRunning] })))[0];
        expect(github).toMatch(/lucide-cloud[\s\S]*?GitHub</);
    });

    it("is gone from the subtitle, which says what started the run and on what", () => {
        const html = render(busy);
        const subtitles = [...html.matchAll(/<span class="truncate text-12 text-muted" data-tip="([^"]*)"/g)].map(
            (m) => m[1]
        );
        expect(subtitles.length).toBeGreaterThan(0);
        for (const subtitle of subtitles) {
            expect(subtitle).not.toMatch(/This computer|^GitHub/);
        }
    });

    it("gives the full row's first column more room, so a long name keeps some", () => {
        const html = render(busy);
        expect(html).toContain("@min-[56rem]:grid-cols-[minmax(0,18rem)_minmax(9rem,1fr)_auto_auto]");
        expect(html).not.toContain("@min-[56rem]:grid-cols-[minmax(0,13rem)_minmax(9rem,1fr)_auto_auto]");
    });
});

describe("where each job of a local CI run runs (#2984)", () => {
    const RunUrl = `${Github}/actions/runs/9154`;

    const typecheck: CicdStep = {
        id: "typecheck",
        name: "Typecheck",
        status: "done",
        place: "remote",
        where: "github-actions run 9154",
        url: RunUrl,
        why: "remote: this computer is loaded",
        whytext: { code: "mission.ci.overflow.loaded" },
        remote: [{ file: "ci.yml", name: "Typecheck", runid: 9154, url: `${RunUrl}/job/1`, status: "done" }],
        startedat: Now - 4 * Min,
        finishedat: Now - 3 * Min,
    };
    const frontend: CicdStep = {
        ...typecheck,
        id: "vitest",
        name: "Vitest",
        status: "running",
        remote: [
            {
                file: "ci.yml",
                name: "Frontend",
                runid: 9154,
                url: `${RunUrl}/job/2`,
                status: "running",
                subindex: 4,
                subtotal: 7,
            },
        ],
        startedat: Now - 2 * Min,
        finishedat: undefined,
    };
    const ledger: CicdStep = { id: "ledger", name: "Ledger", status: "done", place: "local" };
    const build: CicdStep = {
        id: "build",
        name: "Build",
        status: "todo",
        place: "local",
        why: "local: this job needs this computer",
        whytext: { code: "mission.ci.placement.needsComputer" },
    };

    const mixed = run("ci:mixed", { steps: [ledger, typecheck, frontend, build] });
    const mixedLive = live({ runs: [mixed], summary: { running: 1, failed: 0, queued: 0 } });

    it("tags a run that runs in both places once per place, with how many of its jobs are there", () => {
        const html = block(render(mixedLive), "running");
        const tags = [...html.matchAll(/data-testid="cicd-live-place"[^>]*>(?:<svg.*?<\/svg>)?([^<]*)</g)].map(
            (m) => m[1]
        );
        expect(tags).toEqual(["This computer · 2", "GitHub · 2"]);
        expect(html).toContain('data-testid="run-row-places"');
        expect(html).toContain("2 jobs handed to GitHub");
    });

    it("keeps the one tag of a run that runs in one place, beside its name", () => {
        const html = block(render(live({ runs: [local], summary: { running: 1, failed: 0, queued: 0 } })), "running");
        expect(html.match(/data-testid="cicd-live-place"/g)).toHaveLength(1);
        expect(html).not.toContain('data-testid="run-row-places"');
    });

    it("says beside each step where it runs, the progress of its remote job, and the reason once under the run", () => {
        const html = render(mixedLive, { unfolded: [mixed.id] });
        const trails = [...html.matchAll(/data-testid="run-row-step-where" data-where="(\w+)"/g)].map((m) => m[1]);
        expect(trails).toEqual(["here", "remote", "remote", "pinned"]);
        expect(html).toContain("GitHub · Typecheck");
        expect(html).toContain("GitHub · Frontend");
        expect(html).toContain("4/7");
        const why = html.match(/data-testid="cicd-live-why".*?<\/div>/)?.[0] ?? "";
        expect(why).toContain("Remote: this computer is loaded.");
        expect(why).toContain("Here: this job needs this computer.");
        expect(why.match(/Remote: this computer is loaded\./g)).toHaveLength(1);
    });

    it("opens the failed remote job as the run's Remote log when the run is red", () => {
        const failed: CicdStep = {
            ...frontend,
            status: "failed",
            remote: [{ ...frontend.remote[0], status: "failed", conclusion: "failure" }],
        };
        const red = run("ci:red", { state: "failure", steps: [ledger, failed], finishedat: Now - Min });
        const html = render(live({ runs: [red], summary: { running: 0, failed: 1, queued: 0 } }));
        expect(html).toContain('data-testid="cicd-live-remote-log"');
        expect(html).toContain("Remote log");
        expect(render(live({ runs: [local], summary: { running: 1, failed: 0, queued: 0 } }))).not.toContain(
            "cicd-live-remote-log"
        );
    });

    it("says the run waits for the remote run, in the quiet colour, when nothing of it started", () => {
        const waiting: CicdStep = {
            ...typecheck,
            status: "todo",
            where: "",
            wait: "waiting for the remote run of a1b2c3d to start",
            remote: [{ file: "ci.yml", name: "Typecheck", runid: 0, status: "todo" }],
            startedat: undefined,
            finishedat: undefined,
        };
        const html = render(
            live({ runs: [run("ci:wait", { steps: [waiting] })], summary: { running: 1, failed: 0, queued: 0 } }),
            {
                unfolded: ["ci:wait"],
            }
        );
        expect(html).toContain("waiting for GitHub");
        expect(html).toContain("run not started");
    });

    it("links the log of a remote step to its run on GitHub, and the log of a step that ran here to nothing", () => {
        const logOf = (job: string) =>
            renderToStaticMarkup(
                <CicdLiveEnvProvider value={{ ...env, useLog: () => ({ text: "line one", shown: true, job }) }}>
                    <CicdLiveBlocks live={mixedLive} now={Now} github={Github} unfolded={[mixed.id]} />
                </CicdLiveEnvProvider>
            );
        const remote = logOf("typecheck");
        expect(remote.match(/data-testid="cicd-live-remote-run"/g)).toHaveLength(1);
        expect(remote).toContain("Run 9154 on GitHub");
        expect(logOf("ledger")).not.toContain("cicd-live-remote-run");
    });

    it("tells a GitHub run which verdicts it gives to the local CI", () => {
        const gh = run("gh:serves", {
            source: "github",
            place: "github",
            name: "CI",
            event: "push",
            branch: "develop",
            serves: ["Typecheck", "Vitest"],
            steps: [],
        });
        const html = render(live({ runs: [gh], summary: { running: 1, failed: 0, queued: 0 } }));
        expect(html).toContain("gives 2 verdicts to the local CI");
    });
});

describe("in French", () => {
    it("words the blocks, their summaries, the empty lines and the tag with the interface's language", () => {
        const i18n = I18nModel.getInstance();
        i18n.setLanguageSetting("fr");
        try {
            const html = render(busy);
            expect(html).toContain("En cours");
            expect(html).toContain("En attente");
            expect(html).toContain("Terminés récemment");
            expect(summaryOf(block(html, "running"))).toBe(
                "1 en échec · 2 sur cet ordinateur · 1 sur GitHub · dernier fini il y a 5 min"
            );
            expect(summaryOf(block(html, "waiting"))).toBe("1 sur GitHub · le plus ancien depuis 2 min");
            expect(summaryOf(block(html, "recent"))).toBe("3 réussis · 1 en échec · le dernier il y a 3 h");
            expect(html).toContain("Tout l&#x27;historique");
            expect(html).toContain("Relancer l&#x27;échec");
            expect(html).toContain("Cet ordinateur");
            const rest = render(atRest, { actions: <i /> });
            expect(rest).toContain("Aucun job ne tourne, ni sur cet ordinateur ni sur GitHub.");
            expect(rest).toContain("Lancez une action depuis Actions, plus bas.");
            expect(summaryOf(block(rest, "running"))).toBe("dernier fini il y a 3 h");
            expect(render(live())).toContain("Rien n&#x27;a tourné ces derniers jours.");
            expect(summaryOf(block(render(atRest), "recent"))).toBe("1 réussi · le dernier il y a 3 h");
        } finally {
            i18n.setLanguageSetting("");
        }
    });
});
