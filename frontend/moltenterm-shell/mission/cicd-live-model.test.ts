// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What the "En direct" tab computes from the live answer (#2696, #2747): the summary of each block, the order of the runs, the
// empty state, and the row of each run. The words are the interface's (English here, French in the last test).

import { describe, expect, it } from "vitest";
import { I18nModel, t, tCount } from "../i18n/i18n";
import type { CicdLive, CicdRun, CicdStep } from "./cicd-live-client";
import {
    cicdBandRow,
    cicdCompactRow,
    cicdEmptyText,
    cicdFailureLine,
    cicdLiveView,
    cicdPhases,
    cicdRecentSummary,
    cicdRunContext,
    cicdRunLink,
    cicdRunName,
    cicdRunningSummary,
    cicdStepsTitle,
    cicdWaitingSummary,
    orderedRuns,
} from "./cicd-live-model";

const Now = 1_000_000_000;
const Min = 60_000;

function step(id: string, status: CicdStep["status"], over: Partial<CicdStep> = {}): CicdStep {
    return { id, name: id, status, ...over };
}

function run(id: string, over: Partial<CicdRun> = {}): CicdRun {
    return {
        id,
        source: "ci",
        place: "local",
        ref: id,
        state: "running",
        steps: [],
        startedat: Now - 5 * Min,
        ...over,
    };
}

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

const Words = { t, tc: tCount };
const Hour = 60 * Min;

function github(id: string, over: Partial<CicdRun> = {}): CicdRun {
    return run(id, { source: "github", place: "github", ...over });
}

describe("the summary of EN COURS", () => {
    const summary = (answer: Partial<CicdLive>) => cicdRunningSummary(Words, cicdLiveView(live(answer)), Now);

    it("says what is red first, then where the runs are, then when the last one ended, as one line", () => {
        expect(
            summary({
                runs: [
                    github("nightly", { state: "failure", pinned: true, finishedat: Now - 5 * Min }),
                    run("ci"),
                    run("release", { source: "release" }),
                ],
                summary: { running: 2, failed: 1, queued: 0, lastendat: Now - 5 * Min },
            })
        ).toBe("1 failed · 2 on this computer · 1 on GitHub · last ended 5 min ago");
    });

    it("counts an interrupted run as red, and leaves out a part that has nothing to say", () => {
        expect(summary({ runs: [run("a", { state: "interrupted", pinned: true })] })).toBe(
            "1 failed · 1 on this computer"
        );
        expect(summary({ runs: [run("a"), run("b")] })).toBe("2 on this computer");
        expect(summary({ runs: [github("g")] })).toBe("1 on GitHub");
    });

    it("says only when the last run ended at rest, and nothing at all when none did", () => {
        expect(summary({ summary: { running: 0, failed: 0, queued: 0, lastendat: Now - 3 * Hour } })).toBe(
            "last ended 3 h ago"
        );
        expect(summary({})).toBeUndefined();
        expect(summary({ runs: [run("a")] })).toBe("1 on this computer");
    });
});

describe("the summary of EN ATTENTE", () => {
    const summary = (queued: CicdRun[]) => cicdWaitingSummary(Words, cicdLiveView(live({ queued })), Now);
    const waiting = (id: string, over: Partial<CicdRun> = {}) =>
        github(id, { state: "queued", createdat: Now - 2 * Min, ...over });

    it("says where the waiting runs are and how long the oldest has waited", () => {
        expect(summary([waiting("a")])).toBe("1 on GitHub · the oldest for 2 min");
        expect(summary([waiting("a"), waiting("b", { createdat: Now - 9 * Min })])).toBe(
            "2 on GitHub · the oldest for 9 min"
        );
        expect(summary([waiting("a"), run("b", { state: "queued", createdat: Now - 3 * Min })])).toBe(
            "1 on this computer · 1 on GitHub · the oldest for 3 min"
        );
    });

    it("leaves the age out under a minute, or when no run says when it was asked", () => {
        expect(summary([waiting("a", { createdat: Now - 20_000 })])).toBe("1 on GitHub");
        expect(summary([waiting("a", { createdat: undefined })])).toBe("1 on GitHub");
    });

    it("has nothing to say when nothing waits", () => {
        expect(summary([])).toBeUndefined();
    });
});

describe("the summary of TERMINÉS RÉCEMMENT", () => {
    const summary = (recent: CicdRun[]) => cicdRecentSummary(Words, cicdLiveView(live({ recent })), Now);
    const ended = (id: string, state: CicdRun["state"], ago: number) =>
        run(id, { state, finishedat: Now - ago, startedat: Now - ago - 6 * Min });

    it("says how many passed, how many failed and when the last one ended", () => {
        expect(
            summary([
                ended("a", "success", 3 * Hour),
                ended("b", "failure", 26 * Hour),
                ended("c", "success", 28 * Hour),
                ended("d", "success", 50 * Hour),
            ])
        ).toBe("3 succeeded · 1 failed · the last 3 h ago");
    });

    it("takes the latest end as the last, whatever the order of the list", () => {
        expect(summary([ended("old", "success", 30 * Hour), ended("new", "success", 10 * Min)])).toBe(
            "2 succeeded · the last 10 min ago"
        );
    });

    it("counts only what passed and what failed, and leaves a part out when it is zero", () => {
        expect(summary([ended("a", "failure", Hour), ended("b", "interrupted", Hour)])).toBe(
            "2 failed · the last 1 h ago"
        );
        expect(summary([ended("a", "cancelled", Hour)])).toBe("the last 1 h ago");
        expect(summary([ended("a", "success", Hour)])).toBe("1 succeeded · the last 1 h ago");
    });

    it("has nothing to say when nothing ended lately", () => {
        expect(summary([])).toBeUndefined();
    });
});

describe("the order of the runs", () => {
    const red = (id: string, finishedat: number) =>
        run(id, { state: "failure", pinned: true, startedat: finishedat - Min, finishedat });
    const going = (id: string, startedat: number) => run(id, { startedat });

    it("puts the red runs held first, the newest first, then the runs going, the oldest start first", () => {
        const ordered = orderedRuns([
            going("late", Now - Min),
            red("old-red", Now - 60 * Min),
            going("early", Now - 30 * Min),
            red("new-red", Now - 10 * Min),
        ]);
        expect(ordered.map((r) => r.id)).toEqual(["new-red", "old-red", "early", "late"]);
    });

    it("keeps wavesrv's order when it is already the right one, and breaks a tie by the run's id", () => {
        const sent = [
            red("b", Now - 10 * Min),
            red("a", Now - 10 * Min),
            going("x", Now - 5 * Min),
            going("y", Now - 5 * Min),
        ];
        expect(orderedRuns(sent).map((r) => r.id)).toEqual(["b", "a", "x", "y"]);
        expect(orderedRuns(orderedRuns(sent))).toEqual(orderedRuns(sent));
    });

    it("gives the tab its three lists as the answer has them: the runs, then the waiting ones, then the recent ones", () => {
        const view = cicdLiveView(
            live({
                runs: [going("g", Now - Min), red("r", Now - 20 * Min)],
                queued: [run("q", { state: "queued", source: "github", place: "github", createdat: Now - 2 * Min })],
                recent: [run("done", { state: "success", finishedat: Now - 60 * Min })],
                summary: { running: 1, failed: 1, queued: 1, lastendat: Now - 20 * Min },
            })
        );
        expect(view.runs.map((r) => r.id)).toEqual(["r", "g"]);
        expect(view.queued.map((r) => r.id)).toEqual(["q"]);
        expect(view.recent.map((r) => r.id)).toEqual(["done"]);
        expect(view.lastendat).toBe(Now - 20 * Min);
        expect(view.empty).toBe(false);
    });
});

describe("the empty state", () => {
    it("is on when nothing goes and no red run is held, whatever waits or ended", () => {
        const view = cicdLiveView(
            live({
                queued: [run("q", { state: "queued" })],
                recent: [run("done", { state: "success", finishedat: Now - Min })],
                summary: { running: 0, failed: 0, queued: 1, lastendat: Now - Min },
            })
        );
        expect(view.empty).toBe(true);
        expect(view.queued).toHaveLength(1);
    });

    it("is off while a red run is held", () => {
        expect(cicdLiveView(live({ runs: [run("r", { state: "failure", pinned: true })] })).empty).toBe(false);
    });

    it("names both places when GitHub is read, this computer alone when it cannot be", () => {
        expect(cicdEmptyText(cicdLiveView(live({ githubstate: "ok" })))).toBe(
            "Nothing runs, neither on this computer nor on GitHub."
        );
        expect(cicdEmptyText(cicdLiveView(live()))).toBe("Nothing runs, neither on this computer nor on GitHub.");
        const signedOut = cicdLiveView(live({ githubstate: "loggedout" }));
        expect(signedOut.githubNote).toContain("gh is logged out");
        expect(cicdEmptyText(signedOut)).toBe("Nothing runs on this computer.");
    });

    it("has no view before the first answer", () => {
        const view = cicdLiveView(null);
        expect(view.empty).toBe(true);
        expect(view.lastendat).toBe(0);
    });
});

describe("the name and the context of a run", () => {
    it("names the local CI by its branch, else its commit", () => {
        expect(cicdRunName(run("a", { branch: "fix/1234-export-csv" }))).toBe("Local CI · fix/1234-export-csv");
        expect(cicdRunName(run("a", { sha: "a1b2c3d4e5f6" }))).toBe("Local CI · a1b2c3d");
        expect(cicdRunName(run("a"))).toBe("Local CI");
        expect(cicdStepsTitle(run("a", { branch: "fix/1" }))).toBe("Local CI");
    });

    it("names a GitHub run by its pull request, or by its workflow when it was scheduled or started by hand", () => {
        const base = { source: "github" as const, place: "github" as const, name: "CI", branch: "fix/1234-export-csv" };
        expect(cicdRunName(run("g", { ...base, event: "pull_request", pr: { number: 1234 } }))).toBe(
            "GitHub Actions · CI of PR #1234"
        );
        expect(cicdRunName(run("g", { ...base, name: "Nightly", event: "schedule", branch: "develop" }))).toBe(
            "Nightly"
        );
        expect(cicdRunName(run("g", { ...base, event: "push", branch: "develop" }))).toBe(
            "GitHub Actions · CI · develop"
        );
        expect(cicdStepsTitle(run("g", { ...base, event: "pull_request", pr: { number: 1 } }))).toBe("CI");
    });

    it("names a build, a step or a release by its own title, the release by its tag without one", () => {
        expect(cicdRunName(run("b", { source: "build", name: "Build gold" }))).toBe("Build gold");
        expect(cicdRunName(run("r", { source: "release", tag: "v1.0.0-rc.1" }))).toBe("Release v1.0.0-rc.1");
    });

    it("says what a run goes on, without where it is: the place tag beside its name says that (#2747)", () => {
        expect(cicdRunContext(run("a", { sha: "a1b2c3d4e5f6" }))).toBe("a1b2c3d");
        expect(
            cicdRunContext(
                run("g", {
                    source: "github",
                    place: "github",
                    event: "pull_request",
                    branch: "fix/1234-export-csv",
                    pr: { number: 1234 },
                })
            )
        ).toBe("PR · fix/1234-export-csv");
        expect(
            cicdRunContext(
                run("g", {
                    source: "github",
                    place: "github",
                    event: "schedule",
                    branch: "develop",
                    sha: "9f8e7d6aaaa",
                })
            )
        ).toBe("scheduled · develop @ 9f8e7d6");
        expect(cicdRunContext(run("b", { source: "build", branch: "develop", sha: "9f8e7d6aaaa" }))).toBe(
            "develop @ 9f8e7d6"
        );
        expect(cicdRunContext(run("r", { source: "release", branch: "rc-1.0.0", tag: "v1.0.0-rc.1" }))).toBe(
            "branch rc-1.0.0 · tag v1.0.0-rc.1"
        );
    });

    it("never names the place in any context, in either language", () => {
        const runs = [
            run("a", { sha: "a1b2c3d4e5f6" }),
            run("g", { source: "github", place: "github", event: "push", branch: "develop", sha: "9f8e7d6aaaa" }),
            run("b", { source: "build", branch: "develop", sha: "9f8e7d6aaaa" }),
            run("s", { source: "step", branch: "develop" }),
        ];
        for (const language of ["", "fr"]) {
            const i18n = I18nModel.getInstance();
            i18n.setLanguageSetting(language);
            try {
                for (const r of runs) {
                    expect(cicdRunContext(r), r.id).not.toMatch(/This computer|Cet ordinateur|^GitHub|· GitHub/);
                    expect(cicdBandRow(r, Now).context, r.id).not.toMatch(/This computer|Cet ordinateur|^GitHub/);
                }
            } finally {
                i18n.setLanguageSetting("");
            }
        }
    });
});

describe("the steps of a run", () => {
    it("keeps each job's status, and says how long the local CI's job has gone, with its lane for the unfolded steps", () => {
        const phases = cicdPhases(
            run("ci", {
                steps: [
                    step("ledger", "done", { lane: "checks" }),
                    step("vitest", "running", { lane: "front", startedat: Now - 111_000, usualms: 4 * Min }),
                    step("gotest", "todo", { lane: "back" }),
                ],
            }),
            Now
        );
        expect(phases.map((p) => p.status)).toEqual(["done", "running", "todo"]);
        expect(phases[1]).toMatchObject({ current: true, progress: "1 min 51", lane: "front" });
        expect(phases[0].current).toBe(false);
    });

    it("says a build's phase as a share of its usual time, never reaching 0 or 100", () => {
        const phases = cicdPhases(
            run("b", {
                source: "build",
                steps: [
                    step("a", "running", { startedat: Now - 60_000, usualms: 100_000 }),
                    step("b", "running", { startedat: Now - 900_000, usualms: 100_000 }),
                    step("c", "running", { startedat: Now, usualms: 100_000 }),
                ],
            }),
            Now
        );
        expect(phases.map((p) => p.progress)).toEqual(["60%", "98%", "2%"]);
        expect(phases[0].lane).toBeUndefined();
    });

    it("says a GitHub job's step when its usual time is not known, else how long it has gone", () => {
        const github = run("g", {
            source: "github",
            place: "github",
            steps: [step("build", "running", { startedat: Now - 2 * Min }), step("test", "todo")],
            now: { index: 0, step: "build", sub: "notarize", subindex: 4, subtotal: 7 },
        });
        expect(cicdPhases(github, Now)[0].progress).toBe("4/7");
        expect(cicdPhases({ ...github, now: undefined }, Now)[0].progress).toBe("2 min 00");
    });

    it("says what a failed or waiting step is, and marks it current", () => {
        const phases = cicdPhases(
            run("g", { steps: [step("a", "failed"), step("b", "waiting"), step("c", "todo")] }),
            Now
        );
        expect(phases.map((p) => [p.current, p.progress])).toEqual([
            [true, "failed"],
            [true, "your turn"],
            [false, ""],
        ]);
    });

    it("has no step before a build's phases are known", () => {
        expect(cicdPhases(run("b", { source: "build", preparing: true }), Now)).toEqual([]);
        expect(cicdBandRow(run("b", { source: "build", preparing: true }), Now).note).toBe("Preparing the build");
    });
});

describe("why a red run is red", () => {
    it("says the step and what the run says about it, as a label and its value", () => {
        const failed = run("n", {
            state: "failure",
            failure: { step: "Full suites", detail: "3 Go tests failed in pkg/sync" },
        });
        expect(cicdFailureLine(failed)).toBe("Full suites: 3 Go tests failed in pkg/sync");
        expect(cicdBandRow(failed, Now)).toMatchObject({
            tone: "failed",
            note: "Full suites: 3 Go tests failed in pkg/sync",
        });
    });

    it("says the failed step of a GitHub job, else the step alone, else the run's error, else that it failed", () => {
        expect(
            cicdFailureLine(run("a", { state: "failure", failure: { step: "Backend", sub: "go test ./pkg/..." } }))
        ).toBe("Backend: step “go test ./pkg/...” failed");
        expect(cicdFailureLine(run("a", { state: "failure", failure: { step: "Backend" } }))).toBe("Backend failed");
        expect(cicdFailureLine(run("a", { state: "failure", error: "a local CI run is in progress" }))).toBe(
            "a local CI run is in progress"
        );
        expect(cicdFailureLine(run("a", { state: "failure" }))).toBe("failed");
        expect(cicdFailureLine(run("a", { state: "interrupted" }))).toBe("interrupted");
    });

    it("stands still on a red row: its time ends where the run ended, with no estimate", () => {
        const red = cicdBandRow(
            run("n", { state: "failure", startedat: Now - 23 * Min, finishedat: Now, usualms: 20 * Min }),
            Now
        );
        expect(red).toMatchObject({ endedat: Now, estimateMs: 0, tone: "failed" });
        const going = cicdBandRow(run("c", { usualms: 7 * Min }), Now);
        expect(going).toMatchObject({ endedat: 0, estimateMs: 7 * Min, tone: "working" });
    });
});

describe("the line of a run that waits or ended", () => {
    it("marks a green run ready, a red one blocked, a waiting one waiting, a cancelled one off", () => {
        const mark = (state: CicdRun["state"]) => cicdCompactRow(run("x", { state, finishedat: Now - Min }), Now).mark;
        expect(mark("success")).toBe("ready");
        expect(mark("failure")).toBe("blocked");
        expect(mark("interrupted")).toBe("blocked");
        expect(mark("queued")).toBe("waiting");
        expect(mark("waiting")).toBe("waiting");
        expect(mark("cancelled")).toBe("draft");
    });

    it("says how long ago a run ended, where it ran and how it ended", () => {
        const line = cicdCompactRow(
            run("done", {
                state: "success",
                sha: "9f8e7d6aaaa",
                startedat: Now - 186 * Min,
                finishedat: Now - 180 * Min,
                steps: [step("a", "done"), step("b", "done"), step("c", "done")],
            }),
            Now
        );
        expect(line.age).toBe("3 h ago");
        expect(line.place).toBe("local");
        expect(line.row.name).toBe("Local CI · 9f8e7d6");
        expect(line.row.context).toBe("9f8e7d6 · 3 jobs green");
        expect(line.row.startedat).toBe(Now - 186 * Min);
        expect(line.row.endedat).toBe(Now - 180 * Min);
    });

    it("says why a red GitHub run is red, under its pull request", () => {
        const line = cicdCompactRow(
            run("f", {
                source: "github",
                place: "github",
                state: "failure",
                name: "CI",
                event: "pull_request",
                pr: { number: 1240 },
                branch: "feature/1240-tags",
                failure: { step: "Frontend" },
                finishedat: Now - 26 * 60 * Min,
            }),
            Now
        );
        expect(line.row.name).toBe("CI · PR #1240");
        expect(line.row.context).toBe("feature/1240-tags · Frontend failed");
        expect(line.place).toBe("github");
    });

    it("says how a GitHub run waits and for how long, with the run's title under its name", () => {
        const queued = cicdCompactRow(
            run("q", {
                source: "github",
                place: "github",
                state: "queued",
                name: "CI",
                event: "push",
                branch: "develop",
                title: "fix(#1233): filters keep their order",
                createdat: Now - 2 * Min,
                startedat: 0,
            }),
            Now
        );
        expect(queued.row.name).toBe("CI · develop (push)");
        expect(queued.row.context).toBe("fix(#1233): filters keep their order");
        expect(queued.timeText).toBe("queued");
        expect(queued.age).toBe("for 2 min");
        const approval = cicdCompactRow(run("w", { source: "github", state: "waiting", createdat: Now - 30_000 }), Now);
        expect(approval.timeText).toBe("approval");
    });
});

describe("the button of a run's pull request or ticket", () => {
    const github = "https://github.com/acme/orbit-notes";

    it("gives a GitHub run its pull request, a run of this computer its ticket", () => {
        const both = { pr: { number: 1250, url: `${github}/pull/1250` }, ticket: 1234 };
        expect(cicdRunLink(run("a", both), github)).toEqual({
            kind: "ticket",
            number: 1234,
            url: `${github}/issues/1234`,
        });
        expect(cicdRunLink(run("g", { ...both, place: "github", source: "github" }), github)).toEqual({
            kind: "pr",
            number: 1250,
            url: `${github}/pull/1250`,
        });
    });

    it("falls back to the other one, and to none", () => {
        expect(cicdRunLink(run("a", { pr: { number: 9, url: `${github}/pull/9` } }), github)).toMatchObject({
            kind: "pr",
        });
        expect(cicdRunLink(run("g", { place: "github", ticket: 7 }), github)).toMatchObject({
            kind: "ticket",
            number: 7,
        });
        expect(cicdRunLink(run("a", { ticket: 7 }), "")).toBeNull();
        expect(cicdRunLink(run("a"), github)).toBeNull();
    });
});

describe("in French", () => {
    it("words the summaries, the names and the failure with the interface's language", () => {
        const i18n = I18nModel.getInstance();
        i18n.setLanguageSetting("fr");
        try {
            const view = cicdLiveView(
                live({
                    runs: [github("g", { state: "failure", pinned: true }), run("a"), run("b")],
                    queued: [github("q", { state: "queued", createdat: Now - 2 * Min })],
                    recent: [
                        run("d1", { state: "success", finishedat: Now - 3 * Hour }),
                        run("d2", { state: "success", finishedat: Now - 4 * Hour }),
                        run("d3", { state: "failure", finishedat: Now - 5 * Hour }),
                    ],
                    summary: { running: 2, failed: 1, queued: 1, lastendat: Now - 5 * Min },
                })
            );
            expect(cicdRunningSummary(Words, view, Now)).toBe(
                "1 en échec · 2 sur cet ordinateur · 1 sur GitHub · dernier fini il y a 5 min"
            );
            expect(cicdWaitingSummary(Words, view, Now)).toBe("1 sur GitHub · le plus ancien depuis 2 min");
            expect(cicdRecentSummary(Words, view, Now)).toBe("2 réussis · 1 en échec · le dernier il y a 3 h");
            expect(cicdRecentSummary(Words, cicdLiveView(live({ recent: [view.recent[0]] })), Now)).toBe(
                "1 réussi · le dernier il y a 3 h"
            );
            expect(cicdRunContext(run("a", { sha: "a1b2c3d4" }))).toBe("a1b2c3d");
            expect(cicdRunName(run("a", { branch: "fix/1234-export-csv" }))).toBe("CI locale · fix/1234-export-csv");
            expect(
                cicdRunName(
                    run("g", {
                        source: "github",
                        place: "github",
                        name: "CI",
                        event: "pull_request",
                        pr: { number: 1234 },
                    })
                )
            ).toBe("GitHub Actions · CI de la PR #1234");
            expect(
                cicdFailureLine(run("n", { state: "failure", failure: { step: "Full suites", detail: "3 tests Go" } }))
            ).toMatch(/^Full suites\s:\s3 tests Go$/);
            expect(cicdEmptyText(cicdLiveView(live()))).toBe(
                "Aucun job ne tourne, ni sur cet ordinateur ni sur GitHub."
            );
        } finally {
            i18n.setLanguageSetting("");
        }
    });
});
