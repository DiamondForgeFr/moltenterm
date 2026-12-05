// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What the CI/CD panel's Actions say and do (#2697): the state of each action from the live answer's last runs, the rule that
// an action that runs is never offered a second launch, the one-at-a-time ground of builds and steps, and the words. The
// words are the interface's (English here, French in the last test).

import { describe, expect, it } from "vitest";
import { I18nModel, t, tCount } from "../i18n/i18n";
import {
    cicdActionButtonText,
    cicdActionClickText,
    cicdActionGoing,
    cicdActionMark,
    cicdActionRun,
    cicdActionsSummary,
    cicdActionStateText,
    cicdActionTitle,
    cicdActionViews,
    cicdActionWhat,
    cicdDeployTarget,
    cicdRunPlace,
    cicdSyncIndex,
    cicdWorkflowUrl,
} from "./cicd-actions-model";
import type { CicdAction, CicdLast, CicdLive, CicdPlan, CicdRun } from "./cicd-live-client";

const Now = 1_000_000_000;
const Min = 60_000;
const Hour = 60 * Min;
const Repo = "https://github.com/acme/orbit-notes";

function last(state: CicdLast["state"], over: Partial<CicdLast> = {}): CicdLast {
    return {
        state,
        progress: -1,
        startedat: Now - 10 * Min,
        finishedat: state === "running" ? undefined : Now - 3 * Hour,
        ...over,
    };
}

const ci: CicdAction = { id: "ci", kind: "ci", place: "local" };
const gold: CicdAction = {
    id: "build:gold",
    kind: "build",
    place: "local",
    targetid: "gold",
    title: "Build gold",
    variant: "gold",
};
const rc: CicdAction = {
    id: "build:rc",
    kind: "build",
    place: "local",
    targetid: "rc",
    title: "Build rc",
    variant: "rc",
};
const release: CicdAction = { id: "release", kind: "release", place: "local", channels: ["rc", "public"] };
const preprod: CicdAction = {
    id: "step:deploy-preprod",
    kind: "deploy",
    place: "local",
    targetid: "deploy-preprod",
    title: "Deploy to preprod",
    environment: "preprod",
};
const prod: CicdAction = {
    id: "step:deploy-prod",
    kind: "deploy",
    place: "local",
    targetid: "deploy-prod",
    title: "Deploy to production",
    environment: "production",
};
const lint: CicdAction = {
    id: "step:lint-docs",
    kind: "step",
    place: "local",
    targetid: "lint-docs",
    title: "Lint the docs",
};
const sync: CicdAction = { id: "sync:1", kind: "sync", place: "local", targetid: "sync-1", title: "orbit-core" };
const nightly: CicdAction = {
    id: "workflow:nightly.yml",
    kind: "workflow",
    place: "github",
    targetid: "nightly.yml",
    title: "Nightly",
    file: "nightly.yml",
    dispatch: true,
    description: "All the suites on GitHub, without waiting for 03:00.",
};
const checks: CicdAction = {
    id: "workflow:ci.yml",
    kind: "workflow",
    place: "github",
    targetid: "ci.yml",
    title: "CI",
    file: "ci.yml",
    automatic: true,
};

function plan(...actions: CicdAction[]): CicdPlan {
    return { dir: "/p", at: Now, valid: true, present: true, actions, jobs: [] };
}

const All = [ci, gold, rc, release, preprod, prod, lint, sync, nightly, checks];

function views(lasts: Record<string, CicdLast> = {}, github = Repo, actions: CicdAction[] = All) {
    return cicdActionViews(plan(...actions), lasts, github);
}

function view(id: string, lasts: Record<string, CicdLast> = {}, github = Repo) {
    return views(lasts, github).find((v) => v.id === id);
}

describe("the state of an action comes from the last run the live answer holds", () => {
    it("takes the live answer's last run, and the plan's own when the answer has none for it", () => {
        const withPlanLast: CicdAction = { ...gold, last: last("failure") };
        const planned = cicdActionViews(plan(withPlanLast), {}, Repo);
        expect(planned[0].last.state).toBe("failure");
        const live = cicdActionViews(plan(withPlanLast), { "build:gold": last("success") }, Repo);
        expect(live[0].last.state).toBe("success");
    });

    it("has no last run for an action that never ran", () => {
        expect(view("build:gold").last).toBeNull();
        expect(view("build:gold").going).toBe(false);
    });

    it("says a run goes while it runs, and a GitHub run also while it is queued or waits for approval", () => {
        expect(cicdActionGoing(last("running"))).toBe(true);
        expect(cicdActionGoing(last("queued"))).toBe(true);
        expect(cicdActionGoing(last("waiting"))).toBe(true);
        for (const state of ["success", "failure", "cancelled", "interrupted", "neutral"] as const) {
            expect(cicdActionGoing(last(state)), state).toBe(false);
        }
        expect(cicdActionGoing(null)).toBe(false);
    });

    it("marks a run that goes with the dominoes, a waiting one as waiting, and the others by how they ended", () => {
        expect(cicdActionMark(last("running"))).toBe("working");
        expect(cicdActionMark(last("queued"))).toBe("waiting");
        expect(cicdActionMark(last("waiting"))).toBe("waiting");
        expect(cicdActionMark(last("success"))).toBe("ready");
        expect(cicdActionMark(last("failure"))).toBe("blocked");
        expect(cicdActionMark(last("interrupted"))).toBe("blocked");
        expect(cicdActionMark(last("cancelled"))).toBe("draft");
        expect(cicdActionMark(null)).toBe("draft");
    });
});

describe("an action that runs is never offered a launch", () => {
    it("launches an action that is not running", () => {
        for (const action of [ci, gold, release, preprod, lint, sync]) {
            expect(view(action.id).mode, action.id).toBe("launch");
        }
    });

    it("shows the run of an action that runs, whichever its kind, instead of launching it again", () => {
        for (const action of [ci, gold, release, preprod, lint, sync]) {
            expect(view(action.id, { [action.id]: last("running") }).mode, action.id).toBe("follow");
        }
    });

    it("lets an action that ended be launched again", () => {
        for (const state of ["success", "failure", "cancelled", "interrupted"] as const) {
            expect(view("build:gold", { "build:gold": last(state) }).mode, state).toBe("launch");
        }
    });

    it("holds the other builds while one builds, and shows the running build", () => {
        const lasts = { "build:gold": last("running") };
        const rcView = view("build:rc", lasts);
        expect(rcView.mode).toBe("follow");
        expect(rcView.heldBy).toBe("build:gold");
        expect(rcView.going).toBe(false);
        expect(view("build:gold", lasts).heldBy).toBeUndefined();
    });

    it("holds every other step and deploy while one runs, as the CD tab does, but not the other kinds", () => {
        const lasts = { "step:deploy-preprod": last("running") };
        expect(view("step:deploy-prod", lasts)).toMatchObject({ mode: "follow", heldBy: "step:deploy-preprod" });
        expect(view("step:lint-docs", lasts)).toMatchObject({ mode: "follow", heldBy: "step:deploy-preprod" });
        for (const id of ["ci", "build:gold", "release", "sync:1"]) {
            expect(view(id, lasts).mode, id).toBe("launch");
        }
    });

    it("does not hold a build because the CI or a deploy runs", () => {
        expect(view("build:gold", { ci: last("running"), "step:deploy-prod": last("running") }).mode).toBe("launch");
    });

    it("keeps one sync from holding another", () => {
        const two: CicdAction = { ...sync, id: "sync:2", targetid: "sync-2", title: "orbit-ui" };
        const answer = cicdActionViews(plan(sync, two), { "sync:1": last("running") }, Repo);
        expect(answer.find((v) => v.id === "sync:2").mode).toBe("launch");
    });

    it("finds the run that holds an action: its own, or the one of the action that holds it", () => {
        const goldRun: CicdRun = {
            id: "run:gold-1",
            source: "build",
            place: "local",
            ref: "gold-1",
            actionid: "build:gold",
            state: "running",
            steps: [],
            startedat: Now - Min,
        };
        const answer: CicdLive = {
            dir: "/p",
            rev: 1,
            at: Now,
            githublive: true,
            runs: [goldRun],
            queued: [],
            recent: [],
            summary: { running: 1, failed: 0, queued: 0 },
            lasts: { "build:gold": last("running") },
        };
        const all = views(answer.lasts);
        expect(
            cicdActionRun(
                answer,
                all,
                all.find((v) => v.id === "build:gold")
            )
        ).toBe(goldRun);
        expect(
            cicdActionRun(
                answer,
                all,
                all.find((v) => v.id === "build:rc")
            )
        ).toBe(goldRun);
        expect(
            cicdActionRun(
                answer,
                all,
                all.find((v) => v.id === "ci")
            )
        ).toBeNull();
    });
});

describe("a GitHub workflow is shown and opened, never launched", () => {
    it("opens a workflow on GitHub, whether or not it can be started by hand", () => {
        expect(view("workflow:nightly.yml").mode).toBe("github");
        expect(view("workflow:ci.yml").mode).toBe("github");
    });

    it("shows the run of a workflow that goes, with its state", () => {
        expect(view("workflow:ci.yml", { "workflow:ci.yml": last("running") }).mode).toBe("follow");
        expect(view("workflow:ci.yml", { "workflow:ci.yml": last("queued") }).mode).toBe("follow");
    });

    it("has nothing to open when the project has no GitHub address", () => {
        expect(view("workflow:nightly.yml", {}, "").mode).toBe("none");
    });

    it("finds a GitHub run by the id the last run names, since a workflow's run has no action of its own", () => {
        const ghRun: CicdRun = {
            id: "gh:9102:1",
            source: "github",
            place: "github",
            ref: "9102",
            state: "queued",
            steps: [],
        };
        const answer: CicdLive = {
            dir: "/p",
            rev: 1,
            at: Now,
            githublive: true,
            runs: [],
            queued: [ghRun],
            recent: [],
            summary: { running: 0, failed: 0, queued: 1 },
            lasts: { "workflow:ci.yml": last("queued", { runid: "gh:9102:1" }) },
        };
        const all = views(answer.lasts);
        const found = cicdActionRun(
            answer,
            all,
            all.find((v) => v.id === "workflow:ci.yml")
        );
        expect(found).toBe(ghRun);
        expect(cicdRunPlace(answer, found)).toEqual({ list: "waiting", index: 0 });
    });

    it("builds the address of a workflow's runs from the repository, the file and nothing else", () => {
        expect(cicdWorkflowUrl(Repo, nightly)).toBe(`${Repo}/actions/workflows/nightly.yml`);
        expect(cicdWorkflowUrl(Repo, { ...nightly, file: "" })).toBe(`${Repo}/actions`);
        expect(cicdWorkflowUrl("", nightly)).toBe("");
    });
});

describe("the Actions block holds every action of the plan (#2747)", () => {
    it("keeps every action in the plan's order, the automatic workflows included, and none is kept apart for a bar", () => {
        expect(views().map((v) => v.id)).toEqual(All.map((a) => a.id));
        expect(views()[0]).not.toHaveProperty("inBar");
    });

    it("has no view for a project that declares nothing to start", () => {
        expect(cicdActionViews(plan(), {}, Repo)).toEqual([]);
        expect(cicdActionViews(null, {}, Repo)).toEqual([]);
    });
});

describe("the summary of the Actions block", () => {
    const Words = { t, tc: tCount };

    it("says how many are on this computer and on GitHub, and how many run now", () => {
        expect(cicdActionsSummary(Words, views({ ci: last("running"), release: last("running") }))).toBe(
            "8 on this computer · 2 on GitHub · 2 running"
        );
    });

    it("leaves a part out when it has nothing to say", () => {
        expect(cicdActionsSummary(Words, views())).toBe("8 on this computer · 2 on GitHub");
        expect(cicdActionsSummary(Words, views({}, Repo, [ci, gold]))).toBe("2 on this computer");
        expect(cicdActionsSummary(Words, views({}, Repo, [nightly, checks]))).toBe("2 on GitHub");
        expect(cicdActionsSummary(Words, views({ "workflow:nightly.yml": last("queued") }, Repo, [nightly]))).toBe(
            "1 on GitHub · 1 running"
        );
    });

    it("has nothing to say for no action", () => {
        expect(cicdActionsSummary(Words, [])).toBeUndefined();
    });

    it("is said in French, with the plural of each count", () => {
        const model = I18nModel.getInstance();
        model.setLanguageSetting("fr");
        try {
            expect(cicdActionsSummary(Words, views({ ci: last("running") }))).toBe(
                "8 sur cet ordinateur · 2 sur GitHub · 1 en cours"
            );
        } finally {
            model.setLanguageSetting("en");
        }
    });
});

describe("what a launch asks first", () => {
    it("asks in a card for the CI, a build and a release, and at once for a plain step and a sync", () => {
        expect(view("ci").asks).toBe("menu");
        expect(view("build:gold").asks).toBe("menu");
        expect(view("release").asks).toBe("menu");
        expect(view("step:lint-docs").asks).toBe("none");
        expect(view("sync:1").asks).toBe("none");
    });

    it("asks before a deploy to a production-like environment, and before one the pipeline marks confirm", () => {
        expect(view("step:deploy-prod").asks).toBe("confirm");
        expect(view("step:deploy-preprod").asks).toBe("none");
        const marked: CicdAction = { ...preprod, confirm: true };
        expect(cicdActionViews(plan(marked), {}, Repo)[0].asks).toBe("confirm");
        expect(cicdDeployTarget(marked)).toMatchObject({
            environment: "preprod",
            stepId: "deploy-preprod",
            title: "Deploy to preprod",
            confirm: true,
        });
        expect(cicdDeployTarget(prod).confirm).toBe(true);
        expect(cicdDeployTarget(preprod).confirm).toBe(false);
    });

    it("reads a sync's place in the pipeline from its id", () => {
        expect(cicdSyncIndex(sync)).toBe(1);
        expect(cicdSyncIndex({ ...sync, id: "sync:0" })).toBe(0);
        expect(cicdSyncIndex({ ...sync, id: "sync:x" })).toBeUndefined();
    });
});

describe("where a run's row is on the tab", () => {
    it("is in the runs at the place the tab orders them, and in the waiting ones otherwise", () => {
        const older: CicdRun = {
            id: "ci:1",
            source: "ci",
            place: "local",
            ref: "1",
            state: "running",
            steps: [],
            startedat: Now - 9 * Min,
        };
        const newer: CicdRun = { ...older, id: "run:2", source: "build", startedat: Now - Min };
        const red: CicdRun = {
            ...older,
            id: "gh:3:1",
            source: "github",
            place: "github",
            state: "failure",
            finishedat: Now,
        };
        const waiting: CicdRun = { ...older, id: "gh:4:1", source: "github", place: "github", state: "queued" };
        const answer: CicdLive = {
            dir: "/p",
            rev: 1,
            at: Now,
            githublive: true,
            runs: [newer, older, red],
            queued: [waiting],
            recent: [],
            summary: { running: 2, failed: 1, queued: 1 },
            lasts: {},
        };
        expect(cicdRunPlace(answer, red)).toEqual({ list: "runs", index: 0 });
        expect(cicdRunPlace(answer, older)).toEqual({ list: "runs", index: 1 });
        expect(cicdRunPlace(answer, newer)).toEqual({ list: "runs", index: 2 });
        expect(cicdRunPlace(answer, waiting)).toEqual({ list: "waiting", index: 0 });
        expect(cicdRunPlace(answer, { ...older, id: "elsewhere" })).toBeNull();
        expect(cicdRunPlace(answer, null)).toBeNull();
    });
});

describe("the words of an action", () => {
    it("names the CI, the release and a sync, and takes the others' names from the pipeline", () => {
        expect(cicdActionTitle(ci)).toBe("Local CI");
        expect(cicdActionTitle(release)).toBe("Release");
        expect(cicdActionTitle(sync)).toBe("Sync orbit-core");
        expect(cicdActionTitle(gold)).toBe("Build gold");
        expect(cicdActionTitle(nightly)).toBe("Nightly");
        expect(cicdActionTitle({ ...lint, title: "" })).toBe("lint-docs");
    });

    it("says what an action is for: its own description, else the words of its kind", () => {
        expect(cicdActionWhat({ ...gold, description: "Builds the gold app." })).toBe("Builds the gold app.");
        expect(cicdActionWhat(nightly)).toBe("All the suites on GitHub, without waiting for 03:00.");
        expect(cicdActionWhat(ci)).toContain("CI jobs");
        expect(cicdActionWhat(prod)).toBe("Deploys the checked-out branch to production. Asks first.");
        expect(cicdActionWhat(preprod)).toBe("Deploys the checked-out branch to preprod.");
        expect(cicdActionWhat(checks)).toContain("events");
    });

    it("says the last run: running with where it is, how it ended and when, or that it never ran", () => {
        expect(cicdActionStateText(null, Now)).toBe("never run");
        expect(cicdActionStateText(last("running"), Now)).toBe("running");
        expect(cicdActionStateText(last("running", { step: "Package" }), Now)).toBe("running · Package");
        expect(cicdActionStateText(last("running", { progress: 0.6 }), Now)).toBe("running · 60 %");
        expect(
            cicdActionStateText(last("running", { step: "Package", startedat: Now - 90_000, usualms: 150_000 }), Now)
        ).toBe("running · Package · 60 %");
        expect(cicdActionStateText(last("queued"), Now)).toBe("queued");
        expect(cicdActionStateText(last("waiting"), Now)).toBe("waiting for approval");
        expect(cicdActionStateText(last("success"), Now)).toBe("succeeded 3 h ago");
        expect(cicdActionStateText(last("failure"), Now)).toBe("failed 3 h ago");
        expect(cicdActionStateText(last("interrupted"), Now)).toBe("interrupted 3 h ago");
        expect(cicdActionStateText(last("cancelled"), Now)).toBe("cancelled 3 h ago");
    });

    it("names the branch a local CI run is on when the run is known", () => {
        const run: CicdRun = {
            id: "ci:1",
            source: "ci",
            place: "local",
            ref: "1",
            state: "running",
            branch: "fix/1234-export-csv",
            steps: [],
        };
        expect(cicdActionStateText(last("running", { startedat: undefined }), Now, run)).toBe(
            "running on fix/1234-export-csv"
        );
    });

    it("tells in the button's tip what a click does, by the action's mode", () => {
        const all = views({ "build:gold": last("running", { step: "Package" }) });
        const by = (id: string) => all.find((v) => v.id === id);
        const holder = by("build:gold");
        expect(cicdActionClickText(holder)).toBe("Click to show its run");
        expect(cicdActionClickText(by("build:rc"), holder)).toBe("Build gold is running: click to show its run");
        expect(cicdActionClickText(by("ci"))).toBe("Click to choose and start it");
        expect(cicdActionClickText(by("step:deploy-prod"))).toBe("Click to start it: it asks first");
        expect(cicdActionClickText(by("step:lint-docs"))).toBe("Click to start it");
        expect(cicdActionClickText(by("workflow:nightly.yml"))).toBe("Click to open it on GitHub");
        expect(cicdActionClickText({ ...by("workflow:nightly.yml"), mode: "none" })).toContain("no GitHub address");
    });

    it("words the row's button by what it does", () => {
        const all = views({ "build:gold": last("running") });
        const by = (id: string) => all.find((v) => v.id === id);
        expect(cicdActionButtonText(by("ci"))).toBe("Run");
        expect(cicdActionButtonText(by("build:gold"))).toBe("Follow");
        expect(cicdActionButtonText(by("build:rc"))).toBe("Follow");
        expect(cicdActionButtonText(by("step:deploy-prod"))).toBe("Run…");
        expect(cicdActionButtonText(by("step:lint-docs"))).toBe("Run");
        expect(cicdActionButtonText(by("sync:1"))).toBe("Sync");
        expect(cicdActionButtonText(by("workflow:nightly.yml"))).toBe("On GitHub");
        const idle = views();
        expect(cicdActionButtonText(idle.find((v) => v.id === "build:gold"))).toBe("Build");
    });

    it("is said in French too", () => {
        const model = I18nModel.getInstance();
        model.setLanguageSetting("fr");
        try {
            expect(cicdActionTitle(ci)).toBe("CI locale");
            expect(cicdActionStateText(last("success"), Now)).toMatch(/^réussi il y a 3 h/);
            expect(cicdActionStateText(null, Now)).toBe("jamais lancé");
            expect(cicdActionButtonText(view("build:gold", { "build:gold": last("running") }))).toBe("Suivre");
        } finally {
            model.setLanguageSetting("en");
        }
    });
});
