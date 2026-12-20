// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The Project header's Release menu (FR-MC-015), as Notulia's ReleaseLauncher: the next release candidate and the next
// public release with their numbers, as the collector proposes them when the menu opens (FR-REL-011: the one rule of
// `molten release plan`, in Go); a click starts the preparation on its own and every later phase waits for its own click
// in the Project tab. While a release is on its way the button says which. The number is a milestone's or the open RC's;
// what the commits alone would suggest is a note beside it, never a second choice. While an RC is open, an open ticket of
// its milestone keeps the public release from leaving (the menu says which, and the list of what the RC ships has the three
// ways out); a candidate leaves with them listed.

import { cn, fireAndForget } from "@/util/util";
import { List, Snowflake } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useT, useTCount } from "../i18n/i18n";
import { serverErrorText } from "../i18n/server-text";
import { MenuPopover, type MenuTrigger } from "../menu/menu-popover";
import { MoltenButton } from "../suite/button";
import { TextField } from "../suite/fields";
import { Callout } from "../suite/labels";
import { DominoLoader } from "../suite/suite";
import { RunningDot } from "./action-button";
import { Milestone } from "./github";
import { GoldForReleaseDialog } from "./gold-release-dialog";
import {
    missionFreezeLine,
    missionLineShips,
    missionRefresh,
    missionTrust,
    PipelineDrift,
    releaseMilestone,
    releaseStart,
} from "./mission-client";
import { PipelineReleaseStep, toTreeData, UntrustedInfo } from "./mission-model";
import { openSetupTab } from "./pipeline-tab-open";
import {
    lineRefusal,
    milestoneWarning,
    MilestoneWarning,
    releaseBaseOf,
    ReleaseChannel,
    releaseChoiceTag,
    releaseNote,
    ReleasePlan,
    releasePlan,
    ReleaseSession,
} from "./release-model";
import { setupCheck } from "./release-setup-client";
import { needsReleaseSetup, SetupCheck, setupReasonText, SetupUpdateReason } from "./release-setup-model";
import type { StepperStep } from "./release-setup-stepper";
import { shipsBlock, type ShipsReport } from "./release-ships";
import { TechDocLinkButton } from "./release-techdoc-link";
import { TrustPrompt } from "./runs-view";
import { treeRules } from "./versions";

const MilestoneReadDelayMs = 300;

export function ReleaseMenu({
    dir,
    projectName,
    session,
    rcSteps,
    publicSteps,
    milestones,
    onStarted,
    onShowRelease,
    trigger,
    line,
    trunk,
    onFrozen,
    onShowShips,
}: {
    dir: string;
    projectName: string;
    session: ReleaseSession;
    rcSteps: PipelineReleaseStep[];
    publicSteps: PipelineReleaseStep[];
    // The project's open milestones, as the header reads them: the freeze needs one.
    milestones?: readonly Milestone[];
    onStarted: () => void;
    onShowRelease: () => void;
    // The CI/CD panel's Release action (#2697): the card opens under the caller's own button.
    trigger?: MenuTrigger;
    // The open RC (FR-REL-010): the menu offers its version and no other, as a candidate or as the public release.
    line?: { version: string; name: string };
    // The trunk the RC is frozen from, named in the freeze confirmation.
    trunk?: string;
    // Without a line, a caller that gives it gets "Freeze" at the head of the menu; called once a freeze went through, for
    // the caller to read the project again.
    onFrozen?: () => void;
    // With a line, the caller that owns the list of what the RC ships (FR-REL-011) gets its entry in the menu.
    onShowShips?: () => void;
}) {
    const t = useT();
    const tCount = useTCount();
    const [open, setOpen] = useState(false);
    const [plan, setPlan] = useState<ReleasePlan>(null);
    const [choice, setChoice] = useState<ReleaseChannel>(null);
    // Read when the menu opens, not followed: a snapshot refresh must not reset a choice in progress.
    const milestonesRef = useRef(milestones);
    milestonesRef.current = milestones;
    const [version, setVersion] = useState("");
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string>(null);
    const [setupError, setSetupError] = useState<string>(null);
    const [untrusted, setUntrusted] = useState<UntrustedInfo>(null);
    const [drift, setDrift] = useState<PipelineDrift>(null);
    const [anchor, setAnchor] = useState<HTMLDivElement>(null);
    const [setupState, setSetupState] = useState<SetupCheck>(null);
    const [milestone, setMilestone] = useState<{ version: string; warning: MilestoneWarning; error: string }>(null);
    const [freezing, setFreezing] = useState(false);
    // The version of the milestone a freeze would set aside, when the proposal is a milestone's.
    const [freezeVersion, setFreezeVersion] = useState("");
    // A freeze needs the project on GitHub (the milestone and its tickets) and an open milestone to set aside.
    const [canFreeze, setCanFreeze] = useState(false);
    // What the open RC ships, read once when the menu opens: its open tickets keep the public release from leaving.
    const [ships, setShips] = useState<ShipsReport>(null);

    // The numbers are the collector's proposal, read when the menu opens, from the remote as it is now.
    useEffect(() => {
        if (!open) {
            return;
        }
        setPlan(null);
        setChoice(null);
        setError(null);
        setDrift(null);
        setShips(null);
        let cancelled = false;
        fireAndForget(async () => {
            try {
                const snap = await missionRefresh(dir);
                if (cancelled) {
                    return;
                }
                if (snap?.git == null) {
                    setError(snap?.giterror || t("mc.releaseMenu.noHistory"));
                    return;
                }
                const tree = toTreeData(snap.git);
                const rules = treeRules(tree);
                const next = releasePlan(
                    snap.nextrelease,
                    tree.tags.map((tagRef) => tagRef.name),
                    rules,
                    (snap.git.sincepublic ?? []).map((c) => ({ subject: c.subject }))
                );
                if (next == null) {
                    setError(t("mc.releaseMenu.noProposal"));
                    return;
                }
                setPlan(next);
                setFreezeVersion(line || next.how !== "milestone" ? "" : next.publicVersion);
                setCanFreeze(Boolean(snap.git.remoteurl) && (milestonesRef.current?.length ?? 0) > 0);
                setVersion(next.publicVersion ?? "");
            } catch (e) {
                if (!cancelled) {
                    setError(serverErrorText(e));
                }
            }
        });
        return () => {
            cancelled = true;
        };
    }, [open, dir]);

    // One read of what the RC ships when the menu opens, to say which open tickets keep the public release back. A read
    // that fails leaves the menu as it is: the release's own check refuses all the same.
    useEffect(() => {
        if (!open || !line) {
            return;
        }
        let cancelled = false;
        fireAndForget(async () => {
            try {
                const report = await missionLineShips(dir);
                if (!cancelled) {
                    setShips(report);
                }
            } catch {
                // The menu stays usable: the report only adds the reason.
            }
        });
        return () => {
            cancelled = true;
        };
    }, [open, dir, line?.version]);

    // A pipeline set up before: checked again each time the menu opens, the release branch's protection included (#1086).
    // A pipeline missing a channel is checked too: its technical documentation is linked all the same (FR-MC-043), and
    // the check answers "missing" without reading the remote.
    const missingSetup = needsReleaseSetup(rcSteps, publicSteps);
    useEffect(() => {
        setSetupState(null);
        if (!open) {
            return;
        }
        let cancelled = false;
        fireAndForget(async () => {
            try {
                const answer = await setupCheck(dir);
                if (!cancelled) {
                    setSetupState(answer);
                }
            } catch {
                // The menu stays usable: the check only adds an offer.
            }
        });
        return () => {
            cancelled = true;
        };
    }, [open, dir, missingSetup]);

    // Under an open RC the menu offers its version and no other: when the proposal is not the RC's, nothing is offered.
    const refusal = line ? lineRefusal(plan, line.version) : null;
    const blocking = shipsBlock(ships);
    const tag = refusal ? null : releaseChoiceTag(plan, choice, version);
    const shipped = releaseBaseOf(plan?.rules, tag);

    // The milestone the chosen release ships, read once the choice is made: outside an RC its open issues are listed,
    // never blocking (an RC's are the list of what it ships).
    useEffect(() => {
        if (!open || !shipped || line) {
            setMilestone(null);
            return;
        }
        let cancelled = false;
        // A first public number being typed passes through valid versions: only the one it settles on is read.
        const timer = setTimeout(() => {
            fireAndForget(async () => {
                try {
                    const found = await releaseMilestone(dir, shipped);
                    if (!cancelled) {
                        setMilestone({ version: shipped, warning: milestoneWarning(shipped, found), error: null });
                    }
                } catch (e) {
                    if (!cancelled) {
                        setMilestone({ version: shipped, warning: null, error: serverErrorText(e) });
                    }
                }
            });
        }, MilestoneReadDelayMs);
        return () => {
            cancelled = true;
            clearTimeout(timer);
        };
    }, [open, dir, shipped]);

    if (session != null) {
        return (
            <MoltenButton
                variant="secondary"
                type="button"
                onClick={onShowRelease}
                className="flex items-center gap-2 whitespace-nowrap"
            >
                <RunningDot />
                {t("mc.releaseMenu.running", { tag: session.tag })}
            </MoltenButton>
        );
    }

    const steps = choice === "rc" ? rcSteps : publicSteps;
    const launch = (force?: boolean) =>
        fireAndForget(async () => {
            if (!tag || !choice) {
                return;
            }
            setBusy(true);
            setError(null);
            setDrift(null);
            try {
                const result = await releaseStart(dir, choice, tag, force);
                if (result?.untrusted) {
                    setUntrusted(result.untrusted);
                    return;
                }
                if (result?.pipelinedrift) {
                    setDrift(result.pipelinedrift);
                    return;
                }
                setOpen(false);
                onStarted();
            } catch (e) {
                setError(serverErrorText(e));
            } finally {
                setBusy(false);
            }
        });
    const trustAndLaunch = () =>
        fireAndForget(async () => {
            const info = untrusted;
            setUntrusted(null);
            try {
                await missionTrust(dir, info.hash);
                launch();
            } catch (e) {
                setError(serverErrorText(e));
            }
        });
    // An update opens at step 2 (#1102); a setup where it was left.
    const openSetup = (openAt?: StepperStep) => {
        setOpen(false);
        setSetupError(null);
        openSetupTab(dir, projectName, openAt, setSetupError);
    };
    const publicTitle =
        plan?.publicTag && !plan.publicIsDecision
            ? t("mc.releaseMenu.publicTitle", { tag: plan.publicTag })
            : t("mc.releaseMenu.public");
    const publicBlocked = blocking > 0;
    const publicHint =
        publicSteps.length === 0
            ? t("mc.releaseMenu.noPublicSteps")
            : publicBlocked
              ? tCount("mc.releaseMenu.publicBlocked", blocking, { milestone: ships?.milestone ?? "" })
              : plan?.publicVersion
                ? t("mc.releaseMenu.publicHint")
                : plan?.reason;
    return (
        <div ref={setAnchor} className="relative">
            {trigger ? (
                trigger({ open, toggle: () => setOpen(!open) })
            ) : (
                <MoltenButton
                    variant="secondary"
                    type="button"
                    onClick={() => setOpen(!open)}
                    aria-expanded={open}
                    className="flex items-center gap-2 whitespace-nowrap"
                >
                    <i className="fa fa-solid fa-rocket text-11" />
                    {line ? t("mc.releaseMenu.releaseLine", { version: line.version }) : t("mc.releaseMenu.release")}
                </MoltenButton>
            )}
            {open ? (
                <MenuPopover anchor={anchor} onClose={() => setOpen(false)} className="flex w-80 flex-col gap-2">
                    {missingSetup ? <ReleaseSetupButton onOpen={() => openSetup()} /> : null}
                    {setupState?.state === "update" ? (
                        <ReleaseSetupUpdateButton
                            reason={setupState.reasons[0]}
                            onOpen={() => openSetup("understand")}
                        />
                    ) : null}
                    {setupState?.state === "uptodate" ? (
                        <div
                            className="flex items-start gap-1.5 px-1 text-11 text-muted"
                            data-testid="release-setup-uptodate"
                        >
                            <i className="fa fa-solid fa-check mt-[2px] text-11 text-success" />
                            <span className="flex min-w-0 flex-1 flex-col items-start gap-0.5">
                                {t("mc.setup.update.upToDate")}
                                <MoltenButton
                                    variant="link"
                                    tone="accent"
                                    size="sm"
                                    type="button"
                                    onClick={() => openSetup("understand")}
                                    data-testid="release-setup-reopen"
                                >
                                    {t("mc.setup.update.openSetup")}
                                </MoltenButton>
                            </span>
                        </div>
                    ) : null}
                    {setupState?.doc ? <TechDocLinkButton doc={setupState.doc} onOpen={() => setOpen(false)} /> : null}
                    {plan == null && error == null ? (
                        <div className="flex items-center gap-2 py-2 text-12 text-muted">
                            <DominoLoader />
                            {t("mc.releaseMenu.computing")}
                        </div>
                    ) : null}
                    {plan != null ? (
                        <>
                            {line || onFrozen == null || !canFreeze ? null : (
                                <>
                                    <MenuSection testId="release-rc-heading">
                                        {t("mc.releaseMenu.rcSection")}
                                    </MenuSection>
                                    <ChannelButton
                                        channel="rc"
                                        selected={false}
                                        disabled={false}
                                        onPick={() => {
                                            setOpen(false);
                                            setFreezing(true);
                                        }}
                                        icon={Snowflake}
                                        title={
                                            freezeVersion
                                                ? t("mc.releaseMenu.freeze", { version: freezeVersion })
                                                : t("mc.releaseMenu.freezeNext")
                                        }
                                        hint={t("mc.releaseMenu.freezeHint")}
                                        testId="release-freeze"
                                    />
                                    <div className="h-px bg-border" aria-hidden />
                                </>
                            )}
                            {line ? (
                                <MenuSection testId="release-line-heading">
                                    {t("mc.releaseMenu.lineHeading", { version: line.version })}
                                </MenuSection>
                            ) : null}
                            {plan.sourceText || plan.commitsNote ? (
                                <div
                                    className="flex flex-col gap-0.5 px-1 text-11 text-muted"
                                    data-testid="release-version-note"
                                >
                                    {plan.sourceText ? (
                                        <span data-testid="release-version-source">{plan.sourceText}</span>
                                    ) : null}
                                    {plan.commitsNote ? (
                                        <span data-testid="release-commits-note">{plan.commitsNote}</span>
                                    ) : null}
                                </div>
                            ) : null}
                            {refusal ? (
                                <div className="px-1 text-11 text-muted" data-testid="release-line-refused">
                                    {refusal}
                                </div>
                            ) : null}
                            <ChannelButton
                                channel="rc"
                                selected={choice === "rc"}
                                disabled={!plan.rc || rcSteps.length === 0 || refusal != null}
                                onPick={() => setChoice("rc")}
                                title={t("mc.releaseMenu.rcTitle", { tag: plan.rc ?? "" })}
                                hint={rcSteps.length ? t("mc.releaseMenu.rcHint") : t("mc.releaseMenu.noRcSteps")}
                                testId="release-rc"
                            />
                            <ChannelButton
                                channel="public"
                                selected={choice === "public"}
                                disabled={
                                    !plan.publicVersion || publicSteps.length === 0 || publicBlocked || refusal != null
                                }
                                onPick={() => setChoice("public")}
                                title={publicTitle}
                                hint={publicHint}
                                testId="release-public"
                            />
                            {line && onShowShips ? (
                                <MoltenButton
                                    variant="secondary"
                                    size="sm"
                                    type="button"
                                    onClick={() => {
                                        setOpen(false);
                                        onShowShips();
                                    }}
                                    className="flex items-center justify-center gap-1.5"
                                    data-testid="release-ships"
                                >
                                    <List className="size-3" aria-hidden />
                                    {publicBlocked
                                        ? tCount("mc.releaseMenu.shipsOpen", blocking)
                                        : t("mc.releaseMenu.ships", { tag: plan.prefix + line.version })}
                                </MoltenButton>
                            ) : null}
                            {!line && choice === "public" && plan.publicIsDecision ? (
                                <label className="flex flex-col gap-1 text-11 text-muted">
                                    {t("mc.releaseMenu.firstNumber")}
                                    <TextField
                                        mono
                                        value={version}
                                        onChange={(e) => setVersion(e.target.value.trim())}
                                        aria-invalid={tag == null}
                                    />
                                </label>
                            ) : null}
                            {choice && milestone?.version === shipped ? (
                                <MilestoneNote warning={milestone.warning} error={milestone.error} />
                            ) : null}
                            {choice ? (
                                <Callout compact plain>
                                    {releaseNote(steps)}
                                </Callout>
                            ) : null}
                            {drift ? (
                                <PipelineDriftNote drift={drift} busy={busy} onStart={() => launch(true)} />
                            ) : null}
                            <MoltenButton
                                variant="primary"
                                type="button"
                                disabled={!tag || busy}
                                onClick={() => launch()}
                            >
                                {busy ? <DominoLoader className="mr-1.5" /> : null}
                                {tag ? t("mc.releaseMenu.start", { tag }) : t("mc.releaseMenu.choose")}
                            </MoltenButton>
                        </>
                    ) : null}
                    {error ? <div className="text-12 text-danger">{error}</div> : null}
                </MenuPopover>
            ) : null}
            {setupError ? (
                <div
                    className="absolute top-full right-0 mt-1 w-72 text-11 text-danger"
                    data-testid="release-setup-error"
                >
                    {setupError}
                </div>
            ) : null}
            {untrusted != null ? (
                <TrustPrompt
                    projectName={projectName}
                    dir={dir}
                    info={untrusted}
                    onTrust={trustAndLaunch}
                    onCancel={() => setUntrusted(null)}
                />
            ) : null}
            {freezing ? (
                <GoldForReleaseDialog
                    mode="freeze"
                    dir={dir}
                    trunk={trunk || "develop"}
                    onClose={() => setFreezing(false)}
                    onConfirm={async (preview, at) => {
                        try {
                            await missionFreezeLine(dir, preview.version, at);
                        } catch (e) {
                            return serverErrorText(e);
                        }
                        setFreezing(false);
                        onFrozen?.();
                        return "";
                    }}
                />
            ) : null}
        </div>
    );
}

function MenuSection({ children, testId }: { children: React.ReactNode; testId?: string }) {
    return (
        <div className="px-1 pt-1 text-11 font-semibold text-secondary" data-testid={testId}>
            {children}
        </div>
    );
}

function ChannelButton({
    channel,
    selected,
    disabled,
    onPick,
    title,
    hint,
    testId,
    icon: Icon,
}: {
    channel: ReleaseChannel;
    selected: boolean;
    disabled: boolean;
    onPick: () => void;
    title: string;
    hint: string;
    testId?: string;
    icon?: React.ComponentType<{ className?: string; "aria-hidden"?: boolean }>;
}) {
    const selectedClass = channel === "rc" ? "border-accent/60 bg-accent/10" : "border-warning/60 bg-warning/10";
    return (
        <button
            type="button"
            disabled={disabled}
            onClick={onPick}
            aria-pressed={selected}
            className={cn(
                "w-full cursor-pointer rounded-6 border px-3 py-2 text-left transition-colors duration-120 ease-mt disabled:cursor-default disabled:opacity-50",
                selected ? selectedClass : "border-border hover:border-secondary/40"
            )}
            data-testid={testId}
        >
            <div className="flex items-center gap-1.5 text-13 leading-5 font-medium text-primary">
                {Icon ? <Icon className="size-3.5 shrink-0" aria-hidden /> : null}
                {title}
            </div>
            <div className="text-11 text-muted">{hint}</div>
        </button>
    );
}

// The menu's first choice when the pipeline cannot start a release candidate or a public release (FR-MC-036).
export function ReleaseSetupButton({ onOpen }: { onOpen: () => void }) {
    const t = useT();
    return (
        <button
            type="button"
            onClick={onOpen}
            className="flex w-full cursor-pointer items-start gap-2 rounded-6 border border-accent/50 bg-accent/10 px-3 py-2 text-left transition-colors duration-120 ease-mt hover:border-accent"
            data-testid="release-setup-open"
        >
            <i className="fa fa-solid fa-wand-magic-sparkles mt-[3px] text-11 text-accent" />
            <span className="flex flex-col">
                <span className="text-13 leading-5 font-medium text-primary">{t("mc.setup.open")}</span>
                <span className="text-11 text-muted">{t("mc.setup.openHint")}</span>
            </span>
        </button>
    );
}

// The menu's offer when this version of MoltenTerm writes the release setup differently (#1086), with the first reason.
export function ReleaseSetupUpdateButton({ reason, onOpen }: { reason: SetupUpdateReason; onOpen: () => void }) {
    const t = useT();
    return (
        <button
            type="button"
            onClick={onOpen}
            className="flex w-full cursor-pointer items-start gap-2 rounded-6 border border-accent/50 bg-accent/10 px-3 py-2 text-left transition-colors duration-120 ease-mt hover:border-accent"
            data-testid="release-setup-update"
        >
            <i className="fa fa-solid fa-arrows-rotate mt-[3px] text-11 text-accent" />
            <span className="flex flex-col">
                <span className="text-13 leading-5 font-medium text-primary">{t("mc.setup.update.open")}</span>
                <span className="text-11 text-muted">
                    {reason ? setupReasonText(t, reason) : t("mc.setup.update.openHint")}
                </span>
            </span>
        </button>
    );
}

// The Project header's entry when the project has no pipeline yet (FR-MC-036).
export function ReleaseSetupEntry({ dir, projectName }: { dir: string; projectName: string }) {
    const t = useT();
    const [error, setError] = useState<string>(null);
    return (
        <div className="relative">
            <MoltenButton
                variant="secondary"
                type="button"
                onClick={() => {
                    setError(null);
                    openSetupTab(dir, projectName, undefined, setError);
                }}
                className="flex items-center gap-2 whitespace-nowrap"
                data-testid="release-setup-entry"
            >
                <i className="fa fa-solid fa-rocket text-11" />
                {t("mc.setup.open")}
            </MoltenButton>
            {error ? (
                <div
                    className="absolute top-full right-0 mt-1 w-72 text-11 text-danger"
                    data-testid="release-setup-error"
                >
                    {error}
                </div>
            ) : null}
        </div>
    );
}

// The checkout's pipeline is not the one the release branch is made from (#1095): nothing started, the developer may
// start anyway.
function PipelineDriftNote({ drift, busy, onStart }: { drift: PipelineDrift; busy: boolean; onStart: () => void }) {
    const t = useT();
    return (
        <Callout tone="warning" compact plain data-testid="release-pipeline-drift">
            <div className="flex flex-col gap-2">
                <span className="flex flex-col gap-1 text-primary">
                    {drift.uncommitted ? <span>{t("mc.releaseMenu.driftUncommitted")}</span> : null}
                    {drift.base ? <span>{t("mc.releaseMenu.driftBase", { base: drift.base })}</span> : null}
                    <span className="text-muted">{t("mc.releaseMenu.driftHint")}</span>
                </span>
                <div className="flex justify-end">
                    <MoltenButton
                        variant="secondary"
                        type="button"
                        disabled={busy}
                        onClick={onStart}
                        className="px-2 py-1"
                        data-testid="release-start-anyway"
                    >
                        {t("mc.releaseMenu.startAnyway")}
                    </MoltenButton>
                </div>
            </div>
        </Callout>
    );
}

function MilestoneNote({ warning, error }: { warning: MilestoneWarning; error: string }) {
    const t = useT();
    if (error) {
        return <div className="text-11 text-muted">{t("mc.releaseMenu.milestoneError", { error })}</div>;
    }
    return (
        <Callout tone={warning.warn ? "warning" : "info"} compact plain>
            <div className="flex flex-col gap-1">
                <span className={warning.warn ? "text-primary" : undefined}>{warning.text}</span>
                {warning.issues.length ? (
                    <ul className="flex flex-col gap-0.5">
                        {warning.issues.map((issue) => (
                            <li key={issue.number} className="truncate text-muted">
                                #{issue.number} {issue.title}
                            </li>
                        ))}
                        {warning.more ? (
                            <li className="text-muted">{t("mc.releaseMenu.andMore", { count: warning.more })}</li>
                        ) : null}
                    </ul>
                ) : null}
            </div>
        </Callout>
    );
}
