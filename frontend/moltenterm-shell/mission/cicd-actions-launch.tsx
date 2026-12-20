// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What starts an action of the CI/CD panel's Actions (#2697, epic #2693): the launchers the app already has, not new ones. The
// local CI goes through ciRun and the trust prompt, a build through the Build local card of the Project header, a release
// through its Release card, an adapter step and a deploy through the CD tab's runner (a production-like environment or one
// the pipeline marks confirm asks first), a dependency sync through syncDependency. A GitHub workflow is never launched from
// here (1.1.0): its control opens it on GitHub. An action that runs is never launched again: its control shows its row.
//
// The rows draw their own controls (cicd-actions.tsx); this file draws what opens under them.

import { globalStore } from "@/app/store/jotaiStore";
import { fireAndForget } from "@/util/util";
import { createContext, ReactNode, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { useT } from "../i18n/i18n";
import { serverErrorText } from "../i18n/server-text";
import { MenuPopover, type MenuTrigger } from "../menu/menu-popover";
import { ShipsDialog } from "../project/ships-dialog";
import { DefaultTagPrefix } from "../releases/versions";
import { MoltenButton } from "../suite/button";
import { SelectField } from "../suite/fields";
import { Callout } from "../suite/labels";
import { CheckRow, DominoLoader } from "../suite/suite";
import { BuildLocalMenu } from "./build-local-menu";
import type { BuildStart } from "./builds-model";
import { branchCi, branchMark } from "./ci-model";
import type { ActionTriggerProps } from "./cicd-actions";
import {
    cicdActionRun,
    cicdActionTitle,
    cicdDeployTarget,
    cicdRunPlace,
    cicdSyncIndex,
    cicdWorkflowUrl,
    type CicdActionView,
    type CicdRunPlace,
} from "./cicd-actions-model";
import type { CicdLive } from "./cicd-live-client";
import { blockOpen, CicdLiveFolds } from "./cicd-live-folds";
import { syncDependency } from "./dep-sync";
import { useConfirmedDeploy } from "./deploy-menu";
import type { DeployRevision } from "./deploy-model";
import type { Milestone } from "./github";
import { ciRun, missionTrust, useCiState } from "./mission-client";
import type { PipelineDef, UntrustedInfo } from "./mission-model";
import type { ReleaseProposal } from "./next-release";
import { PendingLock, usePendingLock } from "./pending-action";
import { ReleaseMenu } from "./release-menu";
import { TrustPrompt, useStartRun } from "./runs-view";
import { SlotAsk } from "./slot-ask";
import type { SlotAnswer, SlotBusy } from "./slot-ask-model";

// What a launch started from here waits for before it is followed: the live answer that names its run.
const FollowWindowMs = 15000;

// The name git gives the commit checked out when a repository lists no branch.
const HeadRef = "HEAD";

// ── the local CI ─────────────────────────────────────────────────────────────────────────────────────────────────────

// The card under the Local CI action: the branch to run on, marked by what the CI says of it now (the CI tab's rule), "run
// all again" and the run itself. A run the project's commands are not trusted for yet opens the trust prompt first.
function CiLaunchCard({ dir, projectName, onStarted }: { dir: string; projectName: string; onStarted: () => void }) {
    const t = useT();
    const { state } = useCiState(dir);
    const [branch, setBranch] = useState<string>(null);
    const [force, setForce] = useState(false);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string>(null);
    const [untrusted, setUntrusted] = useState<{ info: UntrustedInfo; branch: string; force: boolean }>(null);
    // Every heavy-work slot is taken: the run asks the developer before it waits (#2768).
    const [asked, setAsked] = useState<{ busy: SlotBusy; branch: string; force: boolean }>(null);
    useEffect(() => {
        if (branch == null && state?.current) {
            setBranch(state.current);
        }
    }, [state?.current]);
    if (state == null) {
        return (
            <Callout compact plain busy busyLabel={t("common.loading")}>
                {t("mc.ciLocal.reading")}
            </Callout>
        );
    }
    const branches = state.branches ?? [];
    const running = state.running != null;
    const start = (onBranch: string, forceRun: boolean, place?: SlotAnswer) =>
        fireAndForget(async () => {
            setBusy(true);
            setError(null);
            try {
                const result = await ciRun(dir, onBranch, forceRun, { ask: true, place });
                if (result?.untrusted) {
                    setUntrusted({ info: result.untrusted, branch: onBranch, force: forceRun });
                    return;
                }
                if (result?.busy) {
                    setAsked({ busy: result.busy, branch: onBranch, force: forceRun });
                    return;
                }
                setAsked(null);
                onStarted();
            } catch (e) {
                setError(serverErrorText(e));
            } finally {
                setBusy(false);
            }
        });
    const trustAndRun = () =>
        fireAndForget(async () => {
            const pending = untrusted;
            setUntrusted(null);
            try {
                await missionTrust(dir, pending.info.hash);
                start(pending.branch, pending.force);
            } catch (e) {
                setError(serverErrorText(e));
            }
        });
    return (
        <>
            <SelectField
                value={branch ?? ""}
                onChange={(e) => setBranch(e.target.value)}
                aria-label={t("mc.ciLocal.branch")}
                className="text-secondary"
            >
                {branches.length === 0 ? <option value="">{HeadRef}</option> : null}
                {branches.map((b) => (
                    <option key={b.name} value={b.name} className="bg-surface-3">
                        {b.name}
                        {branchMark(branchCi(state, b.name).status)}
                    </option>
                ))}
            </SelectField>
            <CheckRow checked={force} onChange={setForce} label={t("mc.ciLocal.runAll")} />
            <MoltenButton
                variant="primary"
                type="button"
                disabled={busy || running}
                onClick={() => start(branch ?? "", force)}
                data-testid="cicd-ci-run"
            >
                {busy ? <DominoLoader className="mr-1.5" /> : null}
                {t("mc.cicd.actions.ci.run", { branch: branch || HeadRef })}
            </MoltenButton>
            {asked != null ? (
                <SlotAsk
                    busy={asked.busy}
                    starting={busy}
                    error={error}
                    onAnswer={(place) => start(asked.branch, asked.force, place)}
                    onCancel={() => setAsked(null)}
                />
            ) : null}
            {error && asked == null ? <div className="text-12 text-danger">{error}</div> : null}
            {untrusted != null ? (
                <TrustPrompt
                    projectName={projectName}
                    dir={dir}
                    info={untrusted.info}
                    onTrust={trustAndRun}
                    onCancel={() => setUntrusted(null)}
                />
            ) : null}
        </>
    );
}

function CiLaunchMenu({
    dir,
    projectName,
    trigger,
    onStarted,
}: {
    dir: string;
    projectName: string;
    trigger: MenuTrigger;
    onStarted: () => void;
}) {
    const [open, setOpen] = useState(false);
    const [anchor, setAnchor] = useState<HTMLDivElement>(null);
    return (
        <div ref={setAnchor} className="relative">
            {trigger({ open, toggle: () => setOpen(!open) })}
            {open ? (
                <MenuPopover anchor={anchor} onClose={() => setOpen(false)} className="flex w-80 flex-col gap-2">
                    <CiLaunchCard
                        dir={dir}
                        projectName={projectName}
                        onStarted={() => {
                            setOpen(false);
                            onStarted();
                        }}
                    />
                </MenuPopover>
            ) : null}
        </div>
    );
}

// ── what the launchers share ─────────────────────────────────────────────────────────────────────────────────────────

export type CicdLaunch = {
    dir: string;
    projectName: string;
    pipeline: PipelineDef;
    milestones: readonly Milestone[];
    github: string;
    // The open RC (FR-REL-010), absent when none is open: the Release control then has the RC's own menu, with its way out
    // for the open tickets, never the public release of a version whose RC is open.
    line?: { version: string; name: string };
    // Opens the list of what the RC ships and the open tickets that keep its public release from leaving (FR-REL-011).
    showShips: () => void;
    // One launch at a time, from the click until the live answer reads it.
    lock: PendingLock;
    // The syncs this panel started and waits for: a sync runs for minutes and holds nothing else.
    syncing: ReadonlySet<string>;
    // A run's row is shown, or its page opened.
    follow: (view: CicdActionView) => void;
    open: (url: string) => void;
    // A launch of the action started: the answer is read again and the run's row is shown once it names it.
    started: (view: CicdActionView) => void;
    startBuild: (id: string, build?: BuildStart) => Promise<string>;
    // The adapter step or deploy runs (asking first when it must), the sync starts.
    deploy: (view: CicdActionView) => void;
    sync: (view: CicdActionView) => void;
};

const CicdLaunchContext = createContext<CicdLaunch>(null);

export const CicdLaunchProvider = CicdLaunchContext.Provider;

// The Trigger of the bar and the rows: it draws the control it is given and puts the right launcher behind it.
export function ActionTrigger({ view, render }: ActionTriggerProps) {
    const launch = useContext(CicdLaunchContext);
    const locked = launch.lock.pending !== "";
    const busy = launch.lock.pending === view.id || launch.syncing.has(view.id);
    if (view.mode === "follow") {
        return <>{render({ onClick: () => launch.follow(view) })}</>;
    }
    if (view.mode === "github") {
        return <>{render({ onClick: () => launch.open(cicdWorkflowUrl(launch.github, view.action)) })}</>;
    }
    if (view.mode === "none") {
        return <>{render({ onClick: () => {}, disabled: true })}</>;
    }
    const control: MenuTrigger = ({ open, toggle }) =>
        render({ onClick: toggle, opens: { open }, busy, disabled: locked && !open });
    switch (view.kind) {
        case "ci":
            return (
                <CiLaunchMenu
                    dir={launch.dir}
                    projectName={launch.projectName}
                    trigger={control}
                    onStarted={() => launch.started(view)}
                />
            );
        case "build":
            return (
                <BuildLocalMenu
                    dir={launch.dir}
                    projectName={launch.projectName}
                    running={null}
                    only={view.action.targetid}
                    onBuild={launch.startBuild}
                    onShowRun={() => launch.started(view)}
                    trigger={control}
                />
            );
        case "release":
            return (
                <ReleaseMenu
                    dir={launch.dir}
                    projectName={launch.projectName}
                    session={null}
                    rcSteps={launch.pipeline?.release?.rc ?? []}
                    publicSteps={launch.pipeline?.release?.public ?? []}
                    milestones={launch.milestones}
                    line={launch.line}
                    onStarted={() => launch.started(view)}
                    onShowRelease={() => launch.follow(view)}
                    onShowShips={launch.line ? launch.showShips : undefined}
                    trigger={control}
                />
            );
        default:
            return (
                <>
                    {render({
                        onClick: () => (view.kind === "sync" ? launch.sync(view) : launch.deploy(view)),
                        busy,
                        disabled: locked || busy,
                    })}
                </>
            );
    }
}

// Shows a run's row on the tab: it scrolls to it, the way the Project header's "Show the runs" does. The rows are found in
// the order the tab draws them, which cicdRunPlace follows.
export function showRunRow(root: ParentNode, place: CicdRunPlace) {
    if (root == null || place == null) {
        return;
    }
    root.querySelectorAll<HTMLElement>(RowSelector[place.list])[place.index]?.scrollIntoView({ block: "nearest" });
}

const RowSelector: Record<CicdRunPlace["list"], string> = {
    runs: '[data-testid="cicd-live-runs"] > [data-testid="cicd-live-run"]',
    waiting: '[data-testid="cicd-live-waiting"]',
};

// How many frames a reveal waits for a block it just opened to draw its rows.
const RevealFrames = 10;

function showWhenDrawn(root: ParentNode, place: CicdRunPlace, framesLeft: number) {
    if (root.querySelectorAll(RowSelector[place.list])[place.index] != null || framesLeft <= 0) {
        showRunRow(root, place);
        return;
    }
    requestAnimationFrame(() => showWhenDrawn(root, place, framesLeft - 1));
}

// Shows a run the developer asked to follow: a block they folded opens for this page only (their fold is kept), then the row
// is brought into view once the block has drawn it.
export function revealRun(root: ParentNode, dir: string, place: CicdRunPlace) {
    if (root == null || place == null) {
        return;
    }
    const block = place.list === "runs" ? "running" : "waiting";
    const folds = CicdLiveFolds.getInstance();
    if (blockOpen(globalStore.get(folds.foldsAtom), dir, block)) {
        showRunRow(root, place);
        return;
    }
    folds.openForNow(dir, block);
    showWhenDrawn(root, place, RevealFrames);
}

export type CicdLaunchState = {
    launch: CicdLaunch;
    // The prompts and the question a launch can raise: the trust prompt and the deploy's confirmation.
    overlay: ReactNode;
    // Why a launch did not start, until dismissed.
    error: string;
    dismissError: () => void;
    // The question a build asks when every heavy-work slot is taken, null when none is asked (#2768).
    ask: ReactNode;
};

// The launch machinery of the Actions for one project: the launchers' state, the prompts they raise, the lock that keeps one
// launch at a time until the live answer reads it, and the follow of a launch once its run is in the answer.
export function useCicdLaunch({
    dir,
    projectName,
    pipeline,
    milestones,
    github,
    line,
    prefix,
    proposal,
    refresh,
    revision,
    live,
    views,
    root,
    reload,
    open,
}: {
    dir: string;
    projectName: string;
    pipeline: PipelineDef;
    milestones: readonly Milestone[];
    github: string;
    line?: { version: string; name: string };
    // The project's tag prefix and what the collector worked out for the public release: the list of what the RC ships
    // words its head from them.
    prefix?: string;
    proposal?: ReleaseProposal;
    // The panel's own facts read again, once an open ticket was moved, cancelled or finished from the list.
    refresh?: () => void;
    revision: DeployRevision;
    live: CicdLive;
    views: readonly CicdActionView[];
    root: React.RefObject<HTMLElement>;
    reload: () => void;
    open: (url: string) => void;
}): CicdLaunchState {
    const t = useT();
    // The lock holds from the click until the live answer moves, so the same click is not offered again before the run reads.
    const lock = usePendingLock(live?.rev);
    const [failure, setFailure] = useState<string>(null);
    const [following, setFollowing] = useState<{ id: string; at: number }>(null);
    const fail = useCallback(
        (view: CicdActionView, reason: string) =>
            setFailure(t("mc.cicd.actions.launchFailed", { title: cicdActionTitle(view.action), reason })),
        [t]
    );
    const follow = useCallback(
        (view: CicdActionView) => revealRun(root.current, dir, cicdRunPlace(live, cicdActionRun(live, views, view))),
        [live, views, root, dir]
    );
    useEffect(() => {
        if (following == null) {
            return;
        }
        if (Date.now() - following.at > FollowWindowMs) {
            setFollowing(null);
            return;
        }
        const view = views.find((other) => other.id === following.id);
        const place = view ? cicdRunPlace(live, cicdActionRun(live, views, view)) : null;
        if (place != null) {
            revealRun(root.current, dir, place);
            setFollowing(null);
        }
    }, [live, views, following, root, dir]);
    const started = useCallback(
        (view: CicdActionView) => {
            reload();
            setFollowing({ id: view.id, at: Date.now() });
        },
        [reload]
    );
    // A build asks before it waits for a heavy-work slot (#2768); once the developer answered, the build is followed like any
    // launch.
    const {
        startAsync,
        prompt,
        ask,
        error: stepError,
        clearError,
    } = useStartRun(dir, projectName, {
        asks: true,
        onAnswered: (kind, id) => {
            const view = views.find((other) => other.kind === kind && other.action.targetid === id);
            if (view) {
                started(view);
            }
        },
    });
    const runStep = useCallback(
        (view: CicdActionView) =>
            fireAndForget(async () => {
                setFailure(null);
                await lock.run(view.id, async () => {
                    const reason = await startAsync("step", view.action.targetid);
                    if (reason) {
                        fail(view, reason);
                        return false;
                    }
                    started(view);
                    return true;
                });
            }),
        [lock, startAsync, fail, started]
    );
    // The CD tab's own confirmation: a production-like environment or one the pipeline marks confirm asks first.
    const { deploy: askDeploy, dialog } = useConfirmedDeploy(revision, (stepId) => {
        const view = views.find(
            (other) => (other.kind === "step" || other.kind === "deploy") && other.action.targetid === stepId
        );
        if (view) {
            runStep(view);
        }
    });
    const deploy = useCallback((view: CicdActionView) => askDeploy(cicdDeployTarget(view.action)), [askDeploy]);
    const [syncing, setSyncing] = useState<ReadonlySet<string>>(new Set());
    const sync = useCallback(
        (view: CicdActionView) =>
            fireAndForget(async () => {
                setFailure(null);
                setSyncing((current) => new Set(current).add(view.id));
                try {
                    const result = await syncDependency(dir, { index: cicdSyncIndex(view.action) });
                    if (!result.ok && !result.cancelled) {
                        fail(view, result.error);
                    }
                } finally {
                    setSyncing((current) => {
                        const next = new Set(current);
                        next.delete(view.id);
                        return next;
                    });
                }
            }),
        [dir, fail]
    );
    const startBuild = useCallback((id: string, build?: BuildStart) => startAsync("build", id, build), [startAsync]);
    const [shipsOpen, setShipsOpen] = useState(false);
    const showShips = useCallback(() => setShipsOpen(true), []);
    const launch = useMemo<CicdLaunch>(
        () => ({
            dir,
            projectName,
            pipeline,
            milestones,
            github,
            line,
            showShips,
            lock,
            syncing,
            follow,
            open,
            started,
            startBuild,
            deploy,
            sync,
        }),
        [
            dir,
            projectName,
            pipeline,
            milestones,
            github,
            line,
            showShips,
            lock,
            syncing,
            follow,
            open,
            started,
            startBuild,
            deploy,
            sync,
        ]
    );
    const overlay = (
        <>
            {prompt}
            {dialog}
            {shipsOpen && line ? (
                <ShipsDialog
                    dir={dir}
                    prefix={prefix || DefaultTagPrefix}
                    proposal={proposal}
                    onClose={() => setShipsOpen(false)}
                    onChanged={refresh}
                />
            ) : null}
        </>
    );
    return {
        launch,
        overlay,
        error: failure ?? stepError,
        dismissError: () => {
            setFailure(null);
            clearError();
        },
        ask,
    };
}
