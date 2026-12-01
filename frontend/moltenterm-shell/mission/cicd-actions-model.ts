// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What the CI/CD panel's Actions say and do (#2697, epic #2693): the pipeline's actions (CicdPlan.actions) with the last run
// of each (CicdLive.lasts), what a click on one does right now, and the words. Pure, so the rules are tested without the app:
// the components over this file only place them and the launchers they call are the app's own (cicd-actions-launch.tsx).
//
// The rule that matters most: an action that runs is never offered a second launch. Its button shows its row instead, and so
// does every action that shares its one-at-a-time ground (the builds, the adapter steps and deploys), as the Project header's
// menus do. A GitHub workflow is never launched from here (1.1.0): it shows its state and opens on GitHub.

import { t } from "../i18n/i18n";
import type { StateMarkKind } from "../state-mark";
import { ago } from "../time-format";
import {
    cicdProgress,
    type CicdAction,
    type CicdActionKind,
    type CicdLast,
    type CicdLive,
    type CicdPlace,
    type CicdPlan,
    type CicdRun,
    type CicdState,
} from "./cicd-live-client";
import { cicdIsGoing, orderedRuns } from "./cicd-live-model";
import { isProductionLike, type DeployTarget } from "./deploy-model";

// The ground an action shares with others: only one of a group runs at a time, as the Build local menu and the CD tab's runner
// hold it ("a build under way", "one step at a time"). A deploy is an adapter step with an environment.
export type CicdActionGroup = "ci" | "build" | "release" | "step" | "sync" | "workflow";

const OneAtATime = new Set<CicdActionGroup>(["build", "step"]);

// What a click on the action does: launch it (through its own launcher), show the run that holds it (its own, or the one of
// its group), open it on GitHub, or nothing (GitHub has no address to open it on).
export type CicdActionMode = "launch" | "follow" | "github" | "none";

// How a launch starts: a card to choose in (CI branch, build, release number), a confirmation first (a deploy that asks), or
// at once.
export type CicdActionAsks = "menu" | "confirm" | "none";

export type CicdActionView = {
    action: CicdAction;
    id: string;
    kind: CicdActionKind;
    place: CicdPlace;
    group: CicdActionGroup;
    // The last run of the action: the live answer's, else the plan's; null for an action that never ran.
    last: CicdLast;
    // The action's own run goes (or waits on GitHub).
    going: boolean;
    mode: CicdActionMode;
    // Another action of the group runs and holds this one: its id.
    heldBy?: string;
    asks: CicdActionAsks;
    // The bar on the block's line carries it: what can be launched or followed, not a workflow only events start.
    inBar: boolean;
};

export function cicdActionGroup(action: CicdAction): CicdActionGroup {
    return action.kind === "deploy" ? "step" : action.kind;
}

export function cicdActionGoing(last: CicdLast): boolean {
    return last != null && (last.state === "running" || last.state === "queued" || last.state === "waiting");
}

// What a launch asks before it starts: a deploy to a production-like environment or one the pipeline marks confirm, the
// window asks first.
export function cicdDeployTarget(action: CicdAction): DeployTarget {
    const environment = action.environment ?? "";
    return {
        environment,
        stepId: action.targetid ?? "",
        title: action.title || action.targetid || action.id,
        confirm: environment !== "" && (action.confirm === true || isProductionLike(environment)),
        last: null,
    };
}

function asksOf(action: CicdAction): CicdActionAsks {
    switch (action.kind) {
        case "ci":
        case "build":
        case "release":
            return "menu";
        case "deploy":
        case "step":
            return cicdDeployTarget(action).confirm ? "confirm" : "none";
        default:
            return "none";
    }
}

// The plan's actions with what each says and does now. `lasts` is the live answer's (fresher than the plan's own); `github`
// is the repository's address, empty when the project has none.
export function cicdActionViews(plan: CicdPlan, lasts: Record<string, CicdLast>, github: string): CicdActionView[] {
    const views: CicdActionView[] = (plan?.actions ?? []).map((action) => {
        const last = lasts?.[action.id] ?? action.last ?? null;
        return {
            action,
            id: action.id,
            kind: action.kind,
            place: action.place,
            group: cicdActionGroup(action),
            last,
            going: cicdActionGoing(last),
            mode: "launch",
            asks: asksOf(action),
            inBar: action.kind !== "workflow" || action.dispatch === true,
        };
    });
    return views.map((view) => {
        if (view.going) {
            return { ...view, mode: "follow" };
        }
        if (view.group === "workflow") {
            return { ...view, mode: github ? "github" : "none" };
        }
        const holder = OneAtATime.has(view.group)
            ? views.find((other) => other !== view && other.group === view.group && other.going)
            : null;
        return holder ? { ...view, mode: "follow", heldBy: holder.id } : view;
    });
}

// The views the bar carries, in the plan's order: this computer's, then GitHub's.
export function cicdBarViews(views: readonly CicdActionView[]): CicdActionView[] {
    return views.filter((view) => view.inBar);
}

// An action's run the panel can show: its own while it goes, else the one of the action that holds it.
export function cicdActionRun(live: CicdLive, views: readonly CicdActionView[], view: CicdActionView): CicdRun {
    const target = view.heldBy ? (views.find((other) => other.id === view.heldBy) ?? view) : view;
    const all = [...(live?.runs ?? []), ...(live?.queued ?? [])];
    const own = all.find((run) => run.actionid === target.id && cicdIsGoing(run));
    if (own) {
        return own;
    }
    const runid = target.last?.runid;
    return runid ? (all.find((run) => run.id === runid && cicdIsGoing(run)) ?? null) : null;
}

// Where a run's row is on the tab: in the runs under the block's line, or in the waiting ones. null when it is in neither.
export type CicdRunPlace = { list: "runs" | "waiting"; index: number };

export function cicdRunPlace(live: CicdLive, run: CicdRun): CicdRunPlace {
    if (run == null) {
        return null;
    }
    const going = orderedRuns(live?.runs).findIndex((other) => other.id === run.id);
    if (going >= 0) {
        return { list: "runs", index: going };
    }
    const waiting = (live?.queued ?? []).findIndex((other) => other.id === run.id);
    return waiting >= 0 ? { list: "waiting", index: waiting } : null;
}

// The mark of an action's last run, in the words of the suite's state marks; "working" is the dominoes of a run that goes.
export type CicdActionMark = StateMarkKind | "working";

const Marks: Record<CicdState, CicdActionMark> = {
    running: "working",
    queued: "waiting",
    waiting: "waiting",
    success: "ready",
    failure: "blocked",
    interrupted: "blocked",
    cancelled: "draft",
    neutral: "draft",
};

export function cicdActionMark(last: CicdLast): CicdActionMark {
    return last == null ? "draft" : (Marks[last.state] ?? "draft");
}

// ── words ────────────────────────────────────────────────────────────────────────────────────────────────────────────

// What the action is called: the pipeline's own title for a build, a step or a workflow.
export function cicdActionTitle(action: CicdAction): string {
    switch (action.kind) {
        case "ci":
            return t("mc.cicd.actions.ci.title");
        case "release":
            return t("mc.cicd.actions.release.title");
        case "sync":
            return t("mc.cicd.actions.sync.title", { project: action.title ?? "" });
        default:
            return action.title || action.targetid || action.id;
    }
}

// The short name the bar carries: a deploy is its environment.
export function cicdActionLabel(action: CicdAction): string {
    if (action.kind === "deploy") {
        return action.environment || cicdActionTitle(action);
    }
    if (action.kind === "sync") {
        return action.title || cicdActionTitle(action);
    }
    return cicdActionTitle(action);
}

// What it is for, in one line: the pipeline's own description when it has one, else the words of its kind.
export function cicdActionWhat(action: CicdAction): string {
    if (action.description) {
        return action.description;
    }
    switch (action.kind) {
        case "ci":
            return t("mc.cicd.actions.what.ci");
        case "build":
            return t("mc.cicd.actions.what.build");
        case "release":
            return t("mc.cicd.actions.what.release");
        case "deploy":
            return t(
                cicdDeployTarget(action).confirm ? "mc.cicd.actions.what.deployAsks" : "mc.cicd.actions.what.deploy",
                {
                    environment: action.environment ?? "",
                }
            );
        case "sync":
            return t("mc.cicd.actions.what.sync", { project: action.title ?? "" });
        case "workflow":
            return action.dispatch ? t("mc.cicd.actions.what.workflowHand") : t("mc.cicd.actions.what.workflowAuto");
        default:
            return t("mc.cicd.actions.what.step");
    }
}

const StateKeys: Partial<Record<CicdState, string>> = {
    success: "mc.cicd.actions.state.success",
    failure: "mc.cicd.actions.state.failure",
    interrupted: "mc.cicd.actions.state.interrupted",
    cancelled: "mc.cicd.actions.state.cancelled",
};

// The last run in words: "running · Package", "succeeded 3 d ago", "never run". `run` is the run that goes, when the panel
// knows it: a local CI run says which branch it is on.
export function cicdActionStateText(last: CicdLast, now: number, run?: CicdRun): string {
    if (last == null) {
        return t("mc.cicd.actions.state.never");
    }
    if (last.state === "running") {
        const share = cicdProgress(last, now);
        if (last.step) {
            return share >= 0
                ? t("mc.cicd.actions.state.runningStepPercent", { step: last.step, percent: Math.round(share * 100) })
                : t("mc.cicd.actions.state.runningStep", { step: last.step });
        }
        if (run?.source === "ci" && run.branch) {
            return t("mc.cicd.actions.state.runningOn", { branch: run.branch });
        }
        return share >= 0
            ? t("mc.cicd.actions.state.runningPercent", { percent: Math.round(share * 100) })
            : t("mc.cicd.actions.state.running");
    }
    if (last.state === "queued") {
        return t("mc.cicd.actions.state.queued");
    }
    if (last.state === "waiting") {
        return t("mc.cicd.actions.state.waiting");
    }
    const key = StateKeys[last.state];
    const at = last.finishedat || last.startedat;
    return key && at ? t(key, { age: ago(at, now, "compact") }) : t("mc.cicd.actions.state.ended");
}

// What a click does, as a sentence, for the tip.
export function cicdActionClickText(view: CicdActionView, holder?: CicdActionView): string {
    switch (view.mode) {
        case "follow":
            return view.heldBy && holder
                ? t("mc.cicd.actions.tip.held", { title: cicdActionTitle(holder.action) })
                : t("mc.cicd.actions.tip.follow");
        case "github":
            return t("mc.cicd.actions.tip.github");
        case "none":
            return t("mc.cicd.actions.tip.noGithub");
        default:
            return t(
                view.asks === "menu"
                    ? "mc.cicd.actions.tip.launchMenu"
                    : view.asks === "confirm"
                      ? "mc.cicd.actions.tip.launchAsks"
                      : "mc.cicd.actions.tip.launch"
            );
    }
}

// The tip of an action's tool: its name, its last run in words and what a click does.
export function cicdActionTip(
    view: CicdActionView,
    views: readonly CicdActionView[],
    now: number,
    run?: CicdRun
): string {
    const holder = view.heldBy ? views.find((other) => other.id === view.heldBy) : undefined;
    return [
        cicdActionTitle(view.action),
        cicdActionStateText(view.last, now, run),
        cicdActionClickText(view, holder),
    ].join(" · ");
}

// The text of the button on an action's row.
export function cicdActionButtonText(view: CicdActionView): string {
    switch (view.mode) {
        case "follow":
            return t("mc.cicd.actions.button.follow");
        case "github":
        case "none":
            return t("mc.cicd.actions.button.github");
        default:
            if (view.kind === "sync") {
                return t("mc.cicd.actions.button.sync");
            }
            if (view.kind === "build") {
                return t("mc.cicd.actions.button.build");
            }
            return t(view.asks === "confirm" ? "mc.cicd.actions.button.runAsks" : "mc.cicd.actions.button.run");
    }
}

// The repository page of a workflow's runs; empty when the repository has no address.
export function cicdWorkflowUrl(github: string, action: CicdAction): string {
    return github && action.file
        ? `${github}/actions/workflows/${encodeURIComponent(action.file)}`
        : github
          ? `${github}/actions`
          : "";
}

// The index of a sync in the pipeline's dependencies ("sync:2" is 2), the way depSync names it.
export function cicdSyncIndex(action: CicdAction): number {
    const index = Number(action.id.slice(action.id.indexOf(":") + 1));
    return Number.isInteger(index) ? index : undefined;
}
