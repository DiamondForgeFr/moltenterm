// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The CI/CD panel's Actions (#2697, epic #2693, mockup v5): the pipeline's actions as the bar on the Pipeline block's line,
// and unfolded as the Actions section above the runs. Everything is composed from the suite's kit (BarTool and BarPlace for
// the bar, FactRow over BlockRows under a GroupHeader band for the section); nothing here draws a mark, a band, a bar or a
// row. The data comes in as props (cicd-actions-model.ts); what starts an action is the `Trigger` of the environment, which
// draws the control it is given: the app's own launchers stand behind it (cicd-actions-launch.tsx), the preview server and
// the tests a stub.

import { cn } from "@/util/util";
import {
    ChevronDown,
    ChevronUp,
    CirclePlay,
    Cloud,
    ExternalLink,
    Globe,
    Hammer,
    Laptop,
    ListChecks,
    Play,
    RefreshCw,
    Rocket,
    Server,
} from "lucide-react";
import { ComponentType, createContext, ReactNode, useContext } from "react";
import { useT } from "../i18n/i18n";
import { StateMark } from "../state-mark";
import { BarPlace, BarTool } from "../suite/bar-tool";
import { MoltenButton } from "../suite/button";
import { FactRow } from "../suite/fact-row";
import { GroupHeader } from "../suite/group-header";
import { Callout, Tag } from "../suite/labels";
import type { SuiteIcon } from "../suite/suite";
import { BlockRows } from "../suite/suite";
import {
    cicdActionButtonText,
    cicdActionClickText,
    cicdActionLabel,
    cicdActionMark,
    cicdActionRun,
    cicdActionStateText,
    cicdActionTip,
    cicdActionTitle,
    cicdActionWhat,
    cicdBarViews,
    type CicdActionMark,
    type CicdActionView,
} from "./cicd-actions-model";
import type { CicdLive } from "./cicd-live-client";
import { isProductionLike } from "./deploy-model";
import { RowMark } from "./run-row";

// What a trigger draws its control from: the click, whether a card or a dialog is open under it, and whether the action
// waits for the answer of a launch.
export type ActionControl = {
    onClick: () => void;
    opens?: { open: boolean };
    busy?: boolean;
    disabled?: boolean;
};

export type ActionTriggerProps = {
    view: CicdActionView;
    render: (control: ActionControl) => ReactNode;
};

// What the bar and the section ask of their host. The trigger is a component, so what stands behind it (a card that opens
// under the control) keeps its state while the rows around it render again.
export type CicdActionsEnv = { Trigger: ComponentType<ActionTriggerProps> };

export const CicdActionsEnvContext = createContext<CicdActionsEnv>(null);

function useActionsEnv(): CicdActionsEnv {
    return useContext(CicdActionsEnvContext);
}

const Icon = "size-3.5 shrink-0";

// From 60 rem of the block the section has two columns, this computer's actions taking three fifths as the mockup draws it:
// they are the ones with a purpose line to read, and GitHub's few rows fit in the rest. Dense, so each column fills from the
// top whatever the order of the rows.
const TwoColumns =
    "@min-[60rem]:grid @min-[60rem]:grid-cols-[minmax(0,3fr)_minmax(0,2fr)] @min-[60rem]:grid-flow-dense";

function iconOf(view: CicdActionView): SuiteIcon {
    switch (view.kind) {
        case "ci":
            return ListChecks;
        case "build":
            return Hammer;
        case "release":
            return Rocket;
        case "deploy":
            return isProductionLike(view.action.environment) ? Globe : Server;
        case "sync":
            return RefreshCw;
        case "workflow":
            return CirclePlay;
        default:
            return Play;
    }
}

function ActionMarkView({ mark }: { mark: CicdActionMark }) {
    return mark === "working" ? <RowMark tone="working" /> : <StateMark kind={mark} />;
}

function BarAction({
    view,
    views,
    live,
    now,
}: {
    view: CicdActionView;
    views: readonly CicdActionView[];
    live: CicdLive;
    now: number;
}) {
    const { Trigger } = useActionsEnv();
    const run = cicdActionRun(live, views, view);
    return (
        <Trigger
            view={view}
            render={(control) => (
                <BarTool
                    label={cicdActionTitle(view.action)}
                    tip={cicdActionTip(view, views, now, run)}
                    icon={iconOf(view)}
                    text={cicdActionLabel(view.action)}
                    mark={<ActionMarkView mark={cicdActionMark(view.last)} />}
                    opens={control.opens}
                    busy={control.busy}
                    disabled={control.disabled}
                    onClick={control.onClick}
                    testId={`cicd-action-${view.id}`}
                    data-mode={view.mode}
                />
            )}
        />
    );
}

export type CicdActionsBarProps = {
    views: readonly CicdActionView[];
    live: CicdLive;
    now: number;
    // The Actions section is unfolded: the chevron turns up.
    open: boolean;
    onToggle: () => void;
};

// The content of the Pipeline block's bar: this computer's actions, then the GitHub workflows started by hand, each with
// its last run's state, and the chevron that unfolds the section. The block draws the bar and the kit fits it to the line.
export function CicdActionsBar({ views, live, now, open, onToggle }: CicdActionsBarProps) {
    const t = useT();
    const tools = cicdBarViews(views);
    const here = tools.filter((view) => view.place === "local");
    const github = tools.filter((view) => view.place === "github");
    return (
        <>
            {here.length > 0 ? <BarPlace icon={Laptop} label={t("mc.cicd.actions.here")} /> : null}
            {here.map((view) => (
                <BarAction key={view.id} view={view} views={views} live={live} now={now} />
            ))}
            {github.length > 0 ? <BarPlace icon={Cloud} label={t("mc.cicd.actions.github")} /> : null}
            {github.map((view) => (
                <BarAction key={view.id} view={view} views={views} live={live} now={now} />
            ))}
            <BarTool
                label={t(open ? "mc.cicd.actions.fold" : "mc.cicd.actions.unfold")}
                icon={open ? ChevronUp : ChevronDown}
                expanded={open}
                onClick={onToggle}
                testId="cicd-actions-toggle"
            />
        </>
    );
}

function ActionButton({
    view,
    views,
    control,
}: {
    view: CicdActionView;
    views: readonly CicdActionView[];
    control: ActionControl;
}) {
    const holder = view.heldBy ? views.find((other) => other.id === view.heldBy) : undefined;
    const leading =
        view.mode === "github" || view.mode === "none"
            ? ExternalLink
            : view.mode === "launch" && view.asks !== "menu"
              ? Play
              : null;
    const Leading = leading;
    return (
        <MoltenButton
            variant="secondary"
            size="sm"
            type="button"
            className="inline-flex items-center gap-1.5"
            disabled={control.disabled}
            aria-busy={control.busy || undefined}
            aria-expanded={control.opens ? control.opens.open : undefined}
            aria-haspopup={control.opens ? "dialog" : undefined}
            data-tip={cicdActionClickText(view, holder)}
            onClick={control.onClick}
            data-testid={`cicd-action-button-${view.id}`}
            data-mode={view.mode}
        >
            {Leading ? <Leading className={Icon} aria-hidden /> : null}
            {cicdActionButtonText(view)}
            {view.mode === "launch" && view.asks === "menu" ? <ChevronDown className={Icon} aria-hidden /> : null}
        </MoltenButton>
    );
}

// Where a row stands when the section has two columns (from 60 rem): its column, whether it carries the hairline between the
// columns, and whether it opens the right-hand one (its top hairline is the left column's rows', not its own).
type RowColumn = { column: 1 | 2; divided: boolean; opens: boolean };

function ActionRow({
    view,
    views,
    live,
    now,
    layout,
}: {
    view: CicdActionView;
    views: readonly CicdActionView[];
    live: CicdLive;
    now: number;
    layout: RowColumn;
}) {
    const t = useT();
    const { Trigger } = useActionsEnv();
    const place = view.place;
    const run = cicdActionRun(live, views, view);
    const mark = cicdActionMark(view.last);
    return (
        <FactRow
            density="compact"
            className={cn(
                layout.column === 1 ? "@min-[60rem]:col-start-1" : "@min-[60rem]:col-start-2",
                layout.opens && "@min-[60rem]:border-t-0",
                layout.divided && (layout.column === 1 ? "@min-[60rem]:border-r" : "@min-[60rem]:border-l"),
                layout.divided && "@min-[60rem]:border-border/60"
            )}
            title={cicdActionTitle(view.action)}
            meta={
                <Tag icon={place === "local" ? Laptop : Cloud}>
                    {place === "local" ? t("mc.cicd.live.here") : t("mc.cicd.live.github")}
                </Tag>
            }
            description={cicdActionWhat(view.action)}
            status={
                <span
                    className={cn("inline-flex items-center gap-1.5", view.going && "text-[var(--df-state-running)]")}
                    data-testid={`cicd-action-state-${view.id}`}
                    data-mark={mark}
                >
                    <ActionMarkView mark={mark} />
                    {cicdActionStateText(view.last, now, run)}
                </span>
            }
            actions={
                <>
                    {view.kind === "workflow" && view.action.automatic ? (
                        <Tag data-tip={t("mc.cicd.actions.automaticTip")}>{t("mc.cicd.actions.automatic")}</Tag>
                    ) : null}
                    <Trigger
                        view={view}
                        render={(control) => <ActionButton view={view} views={views} control={control} />}
                    />
                </>
            }
            data-testid={`cicd-action-${view.id}-row`}
        />
    );
}

export type CicdActionsSectionProps = {
    views: readonly CicdActionView[];
    live: CicdLive;
    now: number;
    // Why a launch did not start, said once at the top of the section until it is dismissed.
    error?: string;
    onDismissError?: () => void;
    // The question a build asks when every heavy-work slot is taken (#2768), drawn by the launcher: the section only gives it
    // its place, under the band.
    ask?: ReactNode;
};

// The Actions section, above the runs while the actions are unfolded: its band, then one row per action. From 60 rem of the
// block, this computer's actions stand on the left and GitHub's on the right; below, one column.
export function CicdActionsSection({ views, live, now, error, onDismissError, ask }: CicdActionsSectionProps) {
    const t = useT();
    const here = views.filter((view) => view.place === "local");
    const github = views.filter((view) => view.place === "github");
    const twoColumns = here.length > 0 && github.length > 0;
    const dividerOnHere = here.length >= github.length;
    return (
        <>
            <GroupHeader
                form="band"
                title={t("mc.cicd.actions.title")}
                inset={16}
                first
                data-testid="cicd-actions-band"
            />
            {error ? (
                <BlockRows>
                    <div className="px-4 py-3">
                        <Callout tone="danger" data-testid="cicd-actions-error">
                            {error}
                            {onDismissError ? (
                                <MoltenButton
                                    variant="link"
                                    size="sm"
                                    type="button"
                                    className="ml-2"
                                    onClick={onDismissError}
                                    data-testid="cicd-actions-error-dismiss"
                                >
                                    {t("mc.cicd.actions.dismissError")}
                                </MoltenButton>
                            ) : null}
                        </Callout>
                    </div>
                </BlockRows>
            ) : null}
            {ask != null ? <BlockRows data-testid="cicd-actions-ask">{ask}</BlockRows> : null}
            <BlockRows
                className={cn(twoColumns && TwoColumns)}
                data-testid="cicd-actions-rows"
            >
                {here.map((view) => (
                    <ActionRow
                        key={view.id}
                        view={view}
                        views={views}
                        live={live}
                        now={now}
                        layout={{ column: 1, divided: twoColumns && dividerOnHere, opens: false }}
                    />
                ))}
                {github.map((view, index) => (
                    <ActionRow
                        key={view.id}
                        view={view}
                        views={views}
                        live={live}
                        now={now}
                        layout={{ column: 2, divided: twoColumns && !dividerOnHere, opens: twoColumns && index === 0 }}
                    />
                ))}
            </BlockRows>
        </>
    );
}
