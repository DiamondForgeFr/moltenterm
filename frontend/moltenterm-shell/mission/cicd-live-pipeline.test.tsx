// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The Pipeline block of the CI/CD panel's "En direct" tab (#2696), drawn from a live answer and a stub of the commands:
// the pill on its line, the runs under the line with no band, the bands of what waits and what ended, the empty state and
// the slots the pipeline's actions (#2697) fill.

import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { I18nModel } from "../i18n/i18n";
import type { CicdLive, CicdRun } from "./cicd-live-client";
import { CicdLiveEnv, CicdLiveEnvProvider, CicdPipeline, CicdPipelineProps } from "./cicd-live-pipeline";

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
    finishedat: Now,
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
    url: `${Github}/actions/runs/3`,
    steps: [],
});

const done = (id: string, state: CicdRun["state"] = "success") =>
    run(id, { state, finishedat: Now - 60 * Min, startedat: Now - 66 * Min, steps: [] });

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

function render(answer: CicdLive, props: Partial<CicdPipelineProps> = {}) {
    return renderToStaticMarkup(
        <CicdLiveEnvProvider value={env}>
            <CicdPipeline live={answer} now={Now} github={Github} {...props} />
        </CicdLiveEnvProvider>
    );
}

const busy = live({
    runs: [red, local, githubRunning, release],
    queued: [queued],
    recent: [done("ci:0"), done("ci:00", "failure")],
    summary: { running: 3, failed: 1, queued: 1, lastendat: Now },
});

describe("the Pipeline block's line", () => {
    it("is a suite block named Pipeline with its brass tile, and says what the pipeline does in its pill", () => {
        const html = render(busy);
        expect(html).toContain('class="df-block"');
        expect(html).toContain('data-testid="cicd-live-pipeline"');
        expect(html).toContain("df-icon-tile");
        expect(html).toMatch(/df-chip-text[^>]*>Pipeline</);
        expect(html).toMatch(/data-testid="cicd-live-activity" data-kind="busy"/);
        expect(html).toContain("3 running");
        expect(html).toContain("1 failed");
    });

    it("gives way below 40 rem of the panel, so the bar's tools keep the line", () => {
        expect(render(busy)).toMatch(
            /class="[^"]*hidden @min-\[40rem\]:inline-flex[^"]*"[^>]*data-testid="cicd-live-activity"|data-testid="cicd-live-activity"[^>]*class="[^"]*hidden @min-\[40rem\]:inline-flex/
        );
    });

    it("says the waiting runs alone when nothing else is, and rests with when the last run ended", () => {
        const waiting = render(live({ queued: [queued], summary: { running: 0, failed: 0, queued: 2 } }));
        expect(waiting).toContain('data-kind="waiting"');
        expect(waiting).toContain("2 waiting");
        const rest = render(live({ summary: { running: 0, failed: 0, queued: 0, lastendat: Now - 180 * Min } }));
        expect(rest).toContain('data-kind="rest"');
        expect(rest).toContain("At rest");
        expect(rest).toContain("last 3 h ago");
    });

    it("puts the actions the host gives in the block's bar, and draws no bar without them", () => {
        const withBar = render(busy, { actions: <button data-testid="host-tool">Tool</button> });
        expect(withBar).toMatch(/class="df-bar"[^>]*><button data-testid="host-tool">/);
        expect(render(busy)).not.toContain('class="df-bar"');
    });

    it("is drawn without a pill before the first answer, with the loading state in its body", () => {
        const html = render(null);
        expect(html).not.toContain("cicd-live-activity");
        expect(html).toContain('data-testid="cicd-live-loading"');
    });
});

describe("the runs", () => {
    it("sit right under the block's line with no band of their own, and the band heads of the rest follow them", () => {
        const html = render(busy);
        expect(html).not.toContain("cicd-live-band-running");
        const body = html.slice(html.indexOf('class="df-block-body"'));
        expect(body.indexOf('data-testid="cicd-live-runs"')).toBeLessThan(body.indexOf("cicd-live-band-waiting"));
        expect(body.indexOf("cicd-live-band-waiting")).toBeLessThan(body.indexOf("cicd-live-band-recent"));
        expect(body).toMatch(/^class="df-block-body"><div data-testid="cicd-live-runs" class="df-block-rows"/);
    });

    it("keeps wavesrv's order: the red run held first, then the runs going", () => {
        const html = render(busy);
        const names = [...html.matchAll(/data-testid="run-row-name">([^<]*)</g)].map((m) => m[1]);
        expect(names.slice(0, 4)).toEqual([
            "Nightly",
            "Local CI · fix/1234-export-csv",
            "GitHub Actions · CI of PR #1234",
            "Release candidate 1.0.0",
        ]);
    });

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
});

describe("what waits and what ended", () => {
    it("heads each list with a band and its count, the recent one with a link to the whole history", () => {
        const html = render(busy);
        expect(html).toMatch(/data-testid="cicd-live-band-waiting"[^>]*data-form="band"[^>]*>.*?Waiting.*?· 1/);
        expect(html).toMatch(/Finished recently.*?· 2/);
        expect(html.match(/data-testid="cicd-live-history"/g)).toHaveLength(1);
        expect(html.indexOf("cicd-live-history")).toBeGreaterThan(html.indexOf("cicd-live-band-recent"));
    });

    it("draws each as a compact row with its mark, where it ran and one action", () => {
        const html = render(busy);
        expect(html.match(/data-density="compact"/g)).toHaveLength(3);
        expect(html.match(/data-testid="cicd-live-recent"/g)).toHaveLength(2);
        expect(html.match(/data-testid="cicd-live-waiting"/g)).toHaveLength(1);
        expect(html).toContain('data-state="ready"');
        expect(html).toContain('data-state="blocked"');
        expect(html).toContain("On GitHub");
    });

    it("hides the waiting band when nothing waits, and keeps the recent one when nothing runs", () => {
        const html = render(
            live({ recent: [done("ci:0")], summary: { running: 0, failed: 0, queued: 0, lastendat: Now } })
        );
        expect(html).not.toContain("cicd-live-band-waiting");
        expect(html).toContain("cicd-live-band-recent");
    });
});

describe("the empty state", () => {
    it("says nothing runs in both places, in place of the runs and with no band over it", () => {
        const html = render(live(), { actions: <button>Tool</button> });
        expect(html).toContain('data-testid="cicd-live-empty"');
        expect(html).toContain("Nothing runs, neither on this computer nor on GitHub.");
        expect(html).toContain("Start an action from the bar above.");
        expect(html).not.toContain("cicd-live-band-running");
        expect(html).not.toContain("cicd-live-runs");
    });

    it("points at the bar only when the block has one", () => {
        expect(render(live())).not.toContain("Start an action");
    });

    it("says this computer alone when GitHub cannot be read, with the reason in a callout", () => {
        const html = render(live({ githubstate: "loggedout" }));
        expect(html).toContain("Nothing runs on this computer.");
        expect(html).not.toContain("neither on this computer");
        expect(html).toContain('data-testid="cicd-live-github-note"');
        expect(html).toContain("gh is logged out");
    });
});

describe("the slots of the pipeline's actions (#2697)", () => {
    const section = <div data-testid="host-actions-section">Actions</div>;

    it("shows the actions section above the runs, which take an EN COURS band back", () => {
        const html = render(busy, { actionsOpen: true, actionsSection: section });
        expect(html).toContain('data-testid="cicd-live-band-running"');
        expect(html).toMatch(/Running.*?· 4/);
        expect(html.indexOf("host-actions-section")).toBeLessThan(html.indexOf("cicd-live-band-running"));
        expect(html.indexOf("cicd-live-band-running")).toBeLessThan(html.indexOf('data-testid="cicd-live-runs"'));
        expect(html).not.toMatch(/cicd-live-band-running[^>]*data-first/);
    });

    it("makes the band the first of the block when the host gives no section", () => {
        const html = render(busy, { actionsOpen: true });
        expect(html).toMatch(
            /data-first=""[^>]*data-testid="cicd-live-band-running"|data-testid="cicd-live-band-running"[^>]*data-first/
        );
    });

    it("leaves the band out while the actions are folded, and their section with it", () => {
        const html = render(busy, { actionsOpen: false, actionsSection: section });
        expect(html).not.toContain("host-actions-section");
        expect(html).not.toContain("cicd-live-band-running");
    });

    it("keeps the empty state under the band when the actions are unfolded", () => {
        const html = render(live(), { actionsOpen: true, actionsSection: section, actions: <i /> });
        expect(html.indexOf("cicd-live-band-running")).toBeLessThan(html.indexOf("cicd-live-empty"));
    });
});

describe("in French", () => {
    it("words the pill, the bands and the empty state with the interface's language", () => {
        const i18n = I18nModel.getInstance();
        i18n.setLanguageSetting("fr");
        try {
            const html = render(busy);
            expect(html).toContain("3 en cours");
            expect(html).toContain("1 en échec");
            expect(html).toContain("En attente");
            expect(html).toContain("Terminés récemment");
            expect(html).toContain("Tout l&#x27;historique");
            expect(html).toContain("Relancer l&#x27;échec");
            expect(render(live(), { actions: <i /> })).toContain(
                "Aucun job ne tourne, ni sur cet ordinateur ni sur GitHub."
            );
        } finally {
            i18n.setLanguageSetting("");
        }
    });
});
