// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The plan usage section of the companion (FR-SHELL-027, DS-SHELL-030): opt-in per agent and marked experimental, it
// shows each limit window of the agent's plan as a row of the usage week grid Brokk's block uses (usage-week, #2102),
// labelled by its window. wavesrv reads the source and publishes the gauges when they change; the section never polls
// the source. A failure is one muted line.

import { getSettingsKeyAtom } from "@/app/store/global";
import { makeORef } from "@/app/store/wos";
import { waveEventSubscribeSingle } from "@/app/store/wps";
import { TabRpcClient } from "@/app/store/wshrpcutil";
import { cn, fireAndForget } from "@/util/util";
import { useAtomValue } from "jotai";
import { ReactNode, useEffect, useRef, useState } from "react";
import { useT } from "../i18n/i18n";
import { MoltenButton } from "../suite/button";
import { EmptyLine } from "../suite/empty-line";
import { DominoLoader } from "../suite/suite";
import { whileShown } from "../tab-activity";
import { UsageWeekGrid, UsageWeekRow } from "../usage-week/usage-week";
import { everyInPanel, usePanelBlockId } from "../view360/offcarpet-model";
import { BlockTool } from "./companion-block";
import {
    CompanionUsageInfo,
    daysTitle,
    experimentalLabel,
    experimentalView,
    ExperimentalView,
    GaugeRow,
    gaugesView,
    GaugesView,
    usageFor,
    usageReadFor,
    UsageSetup,
    usageStale,
    withSessionRing,
} from "./companion-gauges-model";
import {
    CompanionRoute,
    CompanionUsageCommand,
    CompanionUsageEvent,
    CompanionUsageExperimentalCommand,
    CompanionUsageGaugesCommand,
} from "./companion-model";
import { useCompanionPref } from "./companion-prefs";
import { UsageRowsTool } from "./companion-usage-rows";
import { UsageRowsProps, withRowChoice } from "./companion-usage-rows-model";

const RpcTimeoutMs = 12000;
// While the setup shows, the settings are looked at again this often, read-only: pasting the snippet is detected
// even before Claude Code's next status line.
const SetupRecheckMs = 3000;
// Reset times and the age are relative: they are redrawn this often.
const ClockTickMs = 30000;
const CopiedMs = 1500;
// The compact form shows this many limits, one line each (#555); the others are in the details.
const CompactRows = 2;

function usageCall(command: string, data: any): Promise<CompanionUsageInfo> {
    return TabRpcClient.wshRpcCall(command, data, { route: CompanionRoute, timeout: RpcTimeoutMs });
}

// A network source may be called only for a companion the user can see (NFR-SHELL-013).
function visibleRead(): { fetch: boolean } {
    return usageReadFor(document.visibilityState);
}

function useNow(intervalMs: number): number {
    const [now, setNow] = useState(() => Date.now());
    const panelId = usePanelBlockId();
    useEffect(() => {
        return everyInPanel(panelId, whileShown(intervalMs), () => setNow(Date.now()), "clock");
    }, [intervalMs, panelId]);
    return now;
}

// Reads the terminal's plan usage when the companion shows its agent, then takes wavesrv's events.
function usePlanUsage(target: string, agent: string, now: number) {
    const [info, setInfo] = useState<CompanionUsageInfo>(null);
    const [failed, setFailed] = useState(false);
    const panelId = usePanelBlockId();
    // A Refresh may run the agent's own tool (Codex's app-server, a few seconds): the icon turns meanwhile.
    const [refreshing, setRefreshing] = useState(false);
    const accept = (next: CompanionUsageInfo) => {
        if (usageFor(next, target, agent)) {
            setInfo(next);
            setFailed(false);
        }
    };
    const call = (command: string, data: any) =>
        fireAndForget(async () => {
            try {
                accept(await usageCall(command, { blockid: target, ...data }));
            } catch {
                setFailed(true);
            }
        });
    useEffect(() => {
        setInfo(null);
        setFailed(false);
        if (!target || !agent) {
            return;
        }
        let cancelled = false;
        let unsubscribe = () => {};
        try {
            unsubscribe = waveEventSubscribeSingle({
                eventType: CompanionUsageEvent as WaveEventName,
                scope: makeORef("block", target),
                handler: (event) => {
                    if (!cancelled) {
                        accept(event.data as CompanionUsageInfo);
                    }
                },
            });
        } catch (e) {
            console.log("companion usage: no event bus", e);
        }
        fireAndForget(async () => {
            try {
                const first = await usageCall(CompanionUsageCommand, { blockid: target, ...visibleRead() });
                if (!cancelled) {
                    accept(first);
                }
            } catch {
                // No usage page or no agent: the section stays hidden.
            }
        });
        return () => {
            cancelled = true;
            unsubscribe();
        };
    }, [target, agent]);
    // wavesrv publishes a change of the gauges to the agent's other companions only: one made elsewhere (the command
    // panel, the settings file) reaches this one through the settings, and the section reads again.
    const gaugesSetting = JSON.stringify(useAtomValue(getSettingsKeyAtom("companion:usagegauges")) ?? []);
    const claudeSourceSetting = useAtomValue(getSettingsKeyAtom("companion:usageclaudeoauth")) === true;
    const kimiSourceSetting = useAtomValue(getSettingsKeyAtom("companion:usagekimioauth")) === true;
    const sourceSetting = agent === "kimi" ? kimiSourceSetting : agent === "claude" ? claudeSourceSetting : false;
    const settingsSeen = useRef(`${gaugesSetting}:${sourceSetting}`);
    useEffect(() => {
        const key = `${gaugesSetting}:${sourceSetting}`;
        if (key === settingsSeen.current || !target || !agent) {
            return;
        }
        settingsSeen.current = key;
        call(CompanionUsageCommand, visibleRead());
    }, [gaugesSetting, sourceSetting, target, agent]);
    const settingUp = info?.setup != null && info.gauges !== "off";
    useEffect(() => {
        if (!settingUp) {
            return;
        }
        return everyInPanel(
            panelId,
            whileShown(SetupRecheckMs),
            () => call(CompanionUsageCommand, visibleRead()),
            "companion-usage-setup"
        );
    }, [settingUp, target, panelId]);
    // A source wavesrv does not push (the experimental endpoint) is asked again only while the window shows
    // (NFR-SHELL-013); wavesrv keeps the call limits, this only asks. That also covers stale values.
    const refreshMs = info != null && info.gauges !== "off" ? (info.refreshms ?? 0) : 0;
    const stale = !(refreshMs > 0) && usageStale(info, now);
    useEffect(() => {
        if (stale) {
            call(CompanionUsageCommand, visibleRead());
        }
    }, [stale, now, target]);
    const refresh = () => {
        setRefreshing(true);
        fireAndForget(async () => {
            try {
                accept(await usageCall(CompanionUsageCommand, { blockid: target, refresh: true, fetch: true }));
            } catch {
                setFailed(true);
            } finally {
                setRefreshing(false);
            }
        });
    };
    useEffect(() => {
        if (!(refreshMs > 0)) {
            return;
        }
        const askIfVisible = () => {
            if (document.visibilityState === "visible") {
                call(CompanionUsageCommand, { fetch: true });
            }
        };
        return everyInPanel(panelId, whileShown(refreshMs), askIfVisible, "companion-usage");
    }, [refreshMs, target, panelId]);
    // wavesrv reads automatically only for a window that shows: it is told when this one hides or shows, and asks
    // once on show (its own call limits keep that from being a burst).
    useEffect(() => {
        if (!target || !agent) {
            return;
        }
        const reportVisibility = () => call(CompanionUsageCommand, visibleRead());
        document.addEventListener("visibilitychange", reportVisibility);
        return () => document.removeEventListener("visibilitychange", reportVisibility);
    }, [target, agent]);
    return {
        info,
        failed,
        refreshing,
        show: () => call(CompanionUsageGaugesCommand, { on: true }),
        hide: () => call(CompanionUsageGaugesCommand, { on: false }),
        refresh,
        setExperimental: (on: boolean) => call(CompanionUsageExperimentalCommand, { on }),
    };
}

// The usage in a block of the dashboard (#2441): its tools go to the block's tools notch, its body inside the block.
// State "hidden" is a usage with nothing to show (no gauges for the agent, no reading yet): the frame draws no block for
// it, and the main agent's block, which carries an attached usage (#2450), draws no row.
export type UsageFrameParts = { tools: ReactNode; body: ReactNode; state: string };
export type UsageFrame = (parts: UsageFrameParts) => ReactNode;

// The usage's three forms (#2450): the full block; its window rows alone, still a block of its own; and the same rows
// attached to the main agent's block, whose tools then carry what the usage block's would.
export type UsageForm = "full" | "minimal" | "attached";

export function PlanUsageSection({
    target,
    agent,
    frame,
    form,
    rows,
}: {
    target: string;
    agent: string;
    frame?: UsageFrame;
    form?: UsageForm;
    // The rows the developer chose to show (#2462); every row without it.
    rows?: UsageRowsProps;
}) {
    // The views are built by the model with t(): reading the language re-renders the section when it changes.
    useT();
    const now = useNow(ClockTickMs);
    const { info, failed, refreshing, show, hide, refresh, setExperimental } = usePlanUsage(target, agent, now);
    const [details, setDetails] = useCompanionPref("usagedetails");
    // Held here, so an update that changes the section's layout keeps an open confirmation.
    const [confirming, setConfirming] = useState(false);
    const experimental = experimentalView(info);
    const offered = experimental.kind === "off";
    useEffect(() => {
        if (!offered) {
            setConfirming(false);
        }
    }, [offered]);
    return (
        <PlanUsageBody
            view={withRowChoice(gaugesView(info, now), rows?.hidden ?? [])}
            rows={rows}
            experimental={experimental}
            confirming={confirming}
            onConfirming={setConfirming}
            failed={failed}
            refreshing={refreshing}
            onShow={show}
            onHide={hide}
            onRefresh={refresh}
            onExperimental={setExperimental}
            compact={!details}
            onDetails={setDetails}
            frame={frame}
            form={form}
        />
    );
}

// FR-AGC-008: a session behind another provider has none of its agent's plan gauges; one muted line says why, in place
// of the section. bare: inside the main agent's block, which carries the inset and the hairline (#2450).
export function ProviderUsageNote({ provider, native, bare }: { provider: string; native: string; bare?: boolean }) {
    const t = useT();
    const hint = native
        ? t("companion.gauges.providerHint", { provider, native })
        : t("companion.gauges.providerHintPlain", { provider });
    return (
        <div
            className={cn(
                "flex shrink-0 items-center gap-2 text-11 text-muted",
                !bare && "border-b border-border px-(--mt-companion-inset) py-1"
            )}
            data-testid="companion-plan-usage"
            data-state="provider"
            data-tip={hint}
        >
            <i className="fa fa-solid fa-gauge" aria-hidden="true" />
            <span>
                {t("companion.gauges.provider", { provider })}
                <span className="sr-only">: {hint}</span>
            </span>
        </div>
    );
}

export type PlanUsageActions = {
    onShow: () => void;
    onHide: () => void;
    onRefresh: () => void;
    onExperimental?: (on: boolean) => void;
    onConfirming?: (confirming: boolean) => void;
    // The compact form's details toggle (#555); without it the full section shows.
    onDetails?: (details: boolean) => void;
};

// A window's row in the week grid: the agent is the session's, so the row is labelled by its window in place of a logo.
// The exact percent and the reset time stay in its tooltip, with the source and age (`about`) when the form has no
// header to say them; the reset is also a small icon at the end of the row (#2458), in every form. The tooltip tells the
// figure of each day in every form: a narrow grid hides them under the blocks (#2451). A month is a row of the week
// grid like a week (#2532): its count to the reset is its chip.
export function weekRow(view: Extract<GaugesView, { kind: "enabled" }>, row: GaugeRow, about: string): UsageWeekRow {
    // A plain gauge (#2451) says its reset at the end of its bar, in every form; it has no days to tell.
    const plain = row.line.plain;
    // The day figures are always in the tooltip: a narrow grid hides them under the blocks (#2451).
    const days = plain ? "" : daysTitle(row.line, view.now);
    return {
        key: row.id,
        agent: view.agent,
        name: row.label,
        window: row.id,
        label: row.leadLabel,
        sublabel: row.subLabel || undefined,
        line: row.line,
        title: [`${row.label}: ${row.percent}`, row.countdown?.title ?? row.resets, days, row.explain, about]
            .filter((s) => !!s)
            .join("\n"),
        reset: plain ? undefined : row.resets || undefined,
        resets: plain ? row.resetsShort : undefined,
        chip: row.countdown,
    };
}

// The paragraph under the rows of the full block: how a row reads, how a month does (#2532) and what its lost days are,
// and, when the session draws a ring (#2473), what the ring is. "" when there is neither a row nor a ring to explain.
function usageExplain(view: Extract<GaugesView, { kind: "enabled" }>, t: (key: string) => string): string {
    return [
        view.rows.length > 0 ? t("companion.gauges.explain") : "",
        view.rows.some((row) => row.line.span?.monthly && !row.line.plain) ? t("companion.gauges.explainMonth") : "",
        view.rows.some((row) => row.line.span?.lost) ? t("companion.gauges.explainLost") : "",
        view.session != null ? t("companion.gauges.explainRing") : "",
    ]
        .filter((s) => !!s)
        .join(" ");
}

// The line of a reading kept because no fresh one could be read (#2451): its age and when it comes back.
function StaleNote({ text }: { text: string }) {
    if (!text) {
        return null;
    }
    return (
        <p className="m-0 text-11 leading-snug text-muted" data-testid="companion-plan-usage-stale">
            {text}
        </p>
    );
}

export function PlanUsageBody({
    view: given,
    experimental,
    confirming,
    failed,
    refreshing,
    onShow,
    onHide,
    onRefresh,
    onExperimental,
    onConfirming,
    compact,
    onDetails,
    frame,
    form,
    rows,
}: {
    view: GaugesView;
    experimental?: ExperimentalView;
    confirming?: boolean;
    failed?: boolean;
    refreshing?: boolean;
    compact?: boolean;
    frame?: UsageFrame;
    form?: UsageForm;
    // The rows the view leaves out are chosen where the frame offers it (#2462).
    rows?: UsageRowsProps;
} & PlanUsageActions) {
    const t = useT();
    // The session is no row: it is a ring round today's letter (#2473), and a row the developer hid draws no ring.
    const view = withSessionRing(given);
    const listed = view.kind === "enabled" ? (view.listed ?? []) : [];
    const listedKey = JSON.stringify(listed);
    const onListed = rows?.onListed;
    useEffect(() => {
        onListed?.(listed);
    }, [onListed, listedKey]);
    const extra = (
        <ExperimentalRow
            view={experimental}
            onSet={onExperimental}
            confirming={confirming ?? false}
            onConfirming={onConfirming ?? (() => {})}
        />
    );
    if (view.kind === "hidden") {
        return frame != null ? frame({ tools: null, body: null, state: "hidden" }) : null;
    }
    if (frame != null) {
        return (
            <FramedUsage
                view={view}
                extra={extra}
                failed={failed}
                refreshing={refreshing}
                onShow={onShow}
                onHide={onHide}
                onRefresh={onRefresh}
                frame={frame}
                form={form ?? "full"}
                rows={rows}
            />
        );
    }
    if (view.kind === "off") {
        return (
            <div
                className="flex shrink-0 items-center gap-2 border-b border-border px-(--mt-companion-inset) py-1 text-11 text-muted"
                data-testid="companion-plan-usage"
                data-state="off"
            >
                <i className="fa fa-solid fa-gauge" aria-hidden="true" />
                <span>{t("companion.gauges.title")}</span>
                <MoltenButton
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="ml-auto shrink-0 rounded-6 px-1.5"
                    aria-label={t("companion.gauges.show")}
                    onClick={onShow}
                >
                    {t("companion.gauges.showShort")}
                </MoltenButton>
            </div>
        );
    }
    if (view.kind === "unavailable") {
        return (
            <div
                className="shrink-0 border-b border-border px-(--mt-companion-inset) py-1 text-11 text-muted"
                data-testid="companion-plan-usage"
                data-state="unavailable"
            >
                <div className="flex items-center gap-2">
                    <i className="fa fa-solid fa-gauge" aria-hidden="true" />
                    <span data-tip={view.reason}>
                        {t("companion.gauges.unavailable")}
                        <span className="sr-only">: {view.reason}</span>
                    </span>
                    <MoltenButton
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="ml-auto shrink-0 rounded-6 px-1.5"
                        aria-label={t("companion.gauges.hide")}
                        onClick={onHide}
                    >
                        {t("companion.gauges.hideShort")}
                    </MoltenButton>
                </div>
                {extra}
            </div>
        );
    }
    if (view.kind === "setup") {
        return <StatusLineSetupCard setup={view.setup} failed={failed} onHide={onHide} extra={extra} />;
    }
    if (compact && onDetails != null) {
        return <CompactGauges view={view} onDetails={() => onDetails(true)} />;
    }
    const explain = usageExplain(view, t);
    return (
        <section
            className="shrink-0 border-b border-border px-(--mt-companion-inset) pt-2 pb-2.5"
            aria-label={t("companion.gauges.title")}
            data-testid="companion-plan-usage"
            data-state="enabled"
        >
            <GaugesHeader
                source={view.source}
                age={view.age}
                refreshing={refreshing}
                onRefresh={onRefresh}
                onHide={onHide}
                onLess={onDetails != null ? () => onDetails(false) : null}
            />
            <div className="mt-1.5" data-testid="companion-gauges">
                <UsageWeekGrid
                    popovers
                    rows={view.rows.map((row) => weekRow(view, row, ""))}
                    session={view.session}
                    now={view.now}
                    legend={view.rows.length > 0}
                    dayFigures
                />
            </div>
            {view.stale ? (
                <div className="mt-1.5">
                    <StaleNote text={view.stale} />
                </div>
            ) : null}
            {explain ? (
                <p className="mt-1.5 text-11 leading-snug text-muted" data-testid="companion-plan-usage-explain">
                    {explain}
                </p>
            ) : null}
            {view.credits ? (
                <div className="mt-1.5 text-11 text-secondary" data-testid="companion-plan-usage-credits">
                    {view.credits}
                </div>
            ) : null}
            {extra}
        </section>
    );
}

// The usage as a block of the dashboard (#2441): the week day by day for every limit, its source and age, and the
// refresh and hide tools in the block's tools notch. In the minimal form and attached to the main agent (#2450), a
// reading is its window rows alone, with their days (#2458); a details tool unfolds the full block in its place, for as
// long as this one shows, so the legend, the paragraph and the model limits stay one click away without touching the
// saved choice. Attached, the tools are the main agent's, and "Hide" (turn the gauges off) is not among them: it stays
// on the block.
function FramedUsage({
    view,
    extra,
    failed,
    refreshing,
    onShow,
    onHide,
    onRefresh,
    frame,
    form,
    rows,
}: {
    view: Exclude<GaugesView, { kind: "hidden" }>;
    extra: ReactNode;
    failed?: boolean;
    refreshing?: boolean;
    onShow: () => void;
    onHide: () => void;
    onRefresh: () => void;
    frame: UsageFrame;
    form: UsageForm;
    rows?: UsageRowsProps;
}) {
    const t = useT();
    const [unfolded, setUnfolded] = useState(false);
    const attached = form === "attached";
    const rowsOnly = form !== "full" && !unfolded;
    const hide = attached ? null : (
        <BlockTool label={t("companion.gauges.hideShort")} onClick={onHide} testId="companion-plan-usage-hide">
            {t("companion.gauges.hideShort")}
        </BlockTool>
    );
    if (view.kind === "off") {
        return frame({
            state: "off",
            tools: (
                <BlockTool label={t("companion.gauges.show")} onClick={onShow} testId="companion-plan-usage-show">
                    {t("companion.gauges.showShort")}
                </BlockTool>
            ),
            body: (
                <EmptyLine loose data-testid="companion-plan-usage" data-state="off">
                    {t("companion.dash.usageOff")}
                </EmptyLine>
            ),
        });
    }
    if (view.kind === "unavailable") {
        return frame({
            state: "unavailable",
            tools: hide,
            body: (
                <div data-testid="companion-plan-usage" data-state="unavailable">
                    <EmptyLine loose data-tip={view.reason}>
                        {t("companion.gauges.unavailable")}
                        <span className="sr-only">: {view.reason}</span>
                    </EmptyLine>
                    {extra}
                </div>
            ),
        });
    }
    if (view.kind === "setup") {
        return frame({
            state: "setup",
            tools: null,
            body: <StatusLineSetupCard setup={view.setup} failed={failed} onHide={onHide} extra={extra} bare />,
        });
    }
    const explain = usageExplain(view, t);
    // The choice of the rows (#2462) is among the tools while the block draws its rows alone, where they have room; in the
    // full block the tools chip already holds the age, the refresh and Hide, so it stands in the line of the source.
    const rowsTool =
        rows?.onSet != null && (view.listed?.length ?? 0) > 1 ? (
            <UsageRowsTool
                choices={view.listed}
                name={t("companion.gauges.title")}
                onSet={(id, hide) =>
                    rows.onSet(
                        id,
                        hide,
                        view.listed.map((choice) => choice.id)
                    )
                }
            />
        ) : null;
    return frame({
        state: "enabled",
        tools: (
            <>
                {form === "full" ? null : (
                    <BlockTool
                        label={t(unfolded ? "companion.gauges.compact" : "companion.gauges.details")}
                        onClick={() => setUnfolded(!unfolded)}
                        expanded={unfolded}
                        testId="companion-plan-usage-unfold"
                    >
                        <i
                            className={cn("fa fa-solid", unfolded ? "fa-chevron-up" : "fa-chevron-down")}
                            aria-hidden="true"
                        />
                    </BlockTool>
                )}
                {rowsOnly || !view.age ? null : <span className="mt-cb-tool-meta">{view.age}</span>}
                {rowsOnly ? rowsTool : null}
                <BlockTool
                    label={t("companion.gauges.refresh")}
                    onClick={onRefresh}
                    busy={refreshing}
                    testId="companion-plan-usage-refresh"
                >
                    {refreshing ? (
                        <DominoLoader className="mt-dominos-icon" />
                    ) : (
                        <i className="fa fa-solid fa-rotate-right" aria-hidden="true" />
                    )}
                </BlockTool>
                {rowsOnly ? null : hide}
            </>
        ),
        body: rowsOnly ? (
            <MinimalGauges view={view} />
        ) : (
            <div
                className="flex flex-col gap-2.5"
                aria-label={t("companion.gauges.title")}
                data-testid="companion-plan-usage"
                data-state="enabled"
            >
                <div className="flex items-start gap-2">
                    <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
                        <ExperimentalBadge />
                        {view.source ? (
                            <span className="text-11 text-muted">
                                {t("companion.gauges.from", { source: view.source })}
                            </span>
                        ) : null}
                    </div>
                    {rowsTool != null ? <span className="flex shrink-0">{rowsTool}</span> : null}
                </div>
                <div data-testid="companion-gauges">
                    <UsageWeekGrid
                        popovers
                        rows={view.rows.map((row) => weekRow(view, row, ""))}
                        session={view.session}
                        now={view.now}
                        legend={view.rows.length > 0}
                        dayFigures
                    />
                </div>
                <StaleNote text={view.stale} />
                {explain ? (
                    <p className="m-0 text-11 leading-snug text-muted" data-testid="companion-plan-usage-explain">
                        {explain}
                    </p>
                ) : null}
                {view.credits ? (
                    <div className="text-11 text-secondary" data-testid="companion-plan-usage-credits">
                        {view.credits}
                    </div>
                ) : null}
                {extra}
            </div>
        ),
    });
}

// The minimal form (#2450): one week-grid row per usage window, and no legend, paragraph, source line or foot link. Each
// row is its label, the day letters above its seven blocks (today's pace colours, the reset day's ring, today's mark),
// the figure of each day under them (#2458) and its percent at the right, with the reset time behind its small icon;
// the source is in the row's tooltip and its accessible name. A reading of credits alone, with no window, shows the
// credits line, which is then the only thing there is to read.
function MinimalGauges({ view }: { view: Extract<GaugesView, { kind: "enabled" }> }) {
    const t = useT();
    const about = [view.source ? t("companion.gauges.from", { source: view.source }) : "", view.age]
        .filter((s) => !!s)
        .join(" · ");
    return (
        <div
            role="group"
            aria-label={t("companion.gauges.title")}
            data-testid="companion-plan-usage"
            data-state="enabled"
            data-minimal="true"
        >
            <div data-testid="companion-gauges">
                {view.rows.length > 0 || view.session != null ? (
                    <UsageWeekGrid
                        popovers
                        rows={view.rows.map((row) => weekRow(view, row, about))}
                        session={view.session}
                        now={view.now}
                        minimal
                        dayFigures
                    />
                ) : (
                    <div className="text-11 text-secondary" data-testid="companion-plan-usage-credits">
                        {view.credits}
                    </div>
                )}
            </div>
            {view.stale ? (
                <div className="mt-1">
                    <StaleNote text={view.stale} />
                </div>
            ) : null}
        </div>
    );
}

function ExperimentalSourceBadge() {
    const t = useT();
    return (
        <span
            className="rounded-4 border border-warning/50 px-1 text-11 font-medium tracking-wide text-warning"
            data-tip={t("companion.gauges.experimentalSourceTitle")}
        >
            {experimentalLabel()}
        </span>
    );
}

// Claude Code's experimental source (FR-SHELL-028): off by default, turned on only through the confirmation that
// says what is read; turning it off is one click.
export function ExperimentalRow({
    view,
    onSet,
    confirming,
    onConfirming,
}: {
    view: ExperimentalView;
    onSet: (on: boolean) => void;
    confirming: boolean;
    onConfirming: (confirming: boolean) => void;
}) {
    const t = useT();
    const setConfirming = onConfirming;
    if (view == null || view.kind === "none" || onSet == null) {
        return null;
    }
    const frame = "mt-2 border-t border-border/60 pt-1.5 text-11";
    if (view.kind === "on") {
        return (
            <div className={frame} data-testid="companion-plan-usage-experimental" data-state="on">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                    <span className="text-secondary">{view.label}</span>
                    <ExperimentalSourceBadge />
                    <MoltenButton
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="ml-auto shrink-0 rounded-6 px-1.5"
                        onClick={() => onSet(false)}
                    >
                        {t("companion.gauges.turnOff")}
                    </MoltenButton>
                </div>
                {view.reason ? (
                    <div className="mt-0.5 text-muted" data-tip={view.reason}>
                        {view.unavailable}
                        <span className="sr-only">: {view.reason}</span>
                    </div>
                ) : null}
            </div>
        );
    }
    if (confirming) {
        return (
            <div
                className={frame}
                role="group"
                aria-label={t("companion.gauges.turnOnLabel")}
                data-testid="companion-plan-usage-experimental"
                data-state="confirm"
            >
                <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                    <span className="text-secondary">{view.label}</span>
                    <ExperimentalSourceBadge />
                </div>
                <p className="mt-1 text-12 text-primary">{view.statement}</p>
                <div className="mt-2 flex items-center gap-2">
                    <MoltenButton
                        type="button"
                        variant="primary"
                        onClick={() => {
                            setConfirming(false);
                            onSet(true);
                        }}
                    >
                        {t("companion.gauges.turnOn")}
                    </MoltenButton>
                    <MoltenButton
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="shrink-0 rounded-6 px-1.5"
                        onClick={() => setConfirming(false)}
                    >
                        {t("common.cancel")}
                    </MoltenButton>
                </div>
            </div>
        );
    }
    return (
        <div className={frame} data-testid="companion-plan-usage-experimental" data-state="off">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                <span className="text-secondary">{view.label}</span>
                <ExperimentalSourceBadge />
                <MoltenButton
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="ml-auto shrink-0 rounded-6 px-1.5"
                    onClick={() => setConfirming(true)}
                >
                    {t("companion.gauges.turnOnEllipsis")}
                </MoltenButton>
            </div>
            <p className="mt-0.5 text-muted">{view.explanation}</p>
        </div>
    );
}

function ExperimentalBadge() {
    const t = useT();
    return (
        <span
            className="rounded-4 border border-warning/50 px-1 text-11 font-medium tracking-wide text-warning uppercase"
            data-tip={t("companion.gauges.experimentalTitle")}
        >
            {t("companion.gauges.experimental")}
        </span>
    );
}

function GaugesHeader({
    source,
    age,
    refreshing,
    onRefresh,
    onHide,
    onLess,
}: {
    source: string;
    age: string;
    refreshing?: boolean;
    onRefresh: () => void;
    onHide: () => void;
    onLess?: () => void;
}) {
    const t = useT();
    return (
        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
            <span className="text-11 font-semibold tracking-wide text-muted uppercase">
                {t("companion.gauges.title")}
            </span>
            <ExperimentalBadge />
            <div className="ml-auto flex items-center gap-1">
                {age ? <span className="text-11 text-muted">{age}</span> : null}
                <MoltenButton
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="shrink-0 rounded-6 px-1.5"
                    onClick={onRefresh}
                    data-tip={t("companion.gauges.refresh")}
                    aria-label={t("companion.gauges.refresh")}
                    aria-busy={refreshing || undefined}
                >
                    {refreshing ? (
                        <DominoLoader className="mt-dominos-icon" />
                    ) : (
                        <i className="fa fa-solid fa-rotate-right" aria-hidden="true" />
                    )}
                </MoltenButton>
                <MoltenButton
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="shrink-0 rounded-6 px-1.5"
                    onClick={onHide}
                >
                    {t("companion.gauges.hideShort")}
                </MoltenButton>
                {onLess != null ? (
                    <MoltenButton
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="shrink-0 rounded-6 px-1.5"
                        onClick={onLess}
                        data-tip={t("companion.gauges.compact")}
                        aria-label={t("companion.gauges.compact")}
                        data-testid="companion-plan-usage-less"
                    >
                        <i className="fa fa-solid fa-chevron-up" aria-hidden="true" />
                    </MoltenButton>
                ) : null}
            </div>
            {source ? <div className="w-full text-11 text-muted">{t("companion.gauges.from", { source })}</div> : null}
        </div>
    );
}

// One week-grid row per limit: its window, seven day blocks and the percent; the reset, the source and age in the
// tooltip, the rest in the details.
function CompactGauges({ view, onDetails }: { view: Extract<GaugesView, { kind: "enabled" }>; onDetails: () => void }) {
    const t = useT();
    const rows = view.rows.slice(0, CompactRows);
    const more = view.rows.length - rows.length + (view.credits ? 1 : 0);
    const about = [view.source ? t("companion.gauges.from", { source: view.source }) : "", view.age]
        .filter((s) => !!s)
        .join(" · ");
    return (
        <section
            className="relative shrink-0 px-(--mt-companion-inset) py-1"
            aria-label={t("companion.gauges.title")}
            data-testid="companion-plan-usage"
            data-state="enabled"
            data-compact="true"
        >
            <div data-testid="companion-gauges">
                {rows.length === 0 && view.credits ? (
                    <div className="truncate pr-14 text-11 text-secondary">{view.credits}</div>
                ) : null}
                {rows.length > 0 || view.session != null ? (
                    <UsageWeekGrid
                        popovers
                        rows={rows.map((row) => weekRow(view, row, about))}
                        session={view.session}
                        now={view.now}
                        dayFigures
                    />
                ) : null}
            </div>
            <StaleNote text={view.stale} />
            {/* In the grid's empty corner, over the initials' line, so the rows keep the whole width. */}
            <MoltenButton
                type="button"
                variant="ghost"
                size="sm"
                className="absolute top-1 right-3 shrink-0 rounded-6 px-1.5"
                onClick={onDetails}
                data-tip={more > 0 ? t("companion.gauges.detailsMore", { count: more }) : t("companion.gauges.details")}
                aria-label={t("companion.gauges.details")}
                data-testid="companion-plan-usage-details"
            >
                {more > 0 ? <span className="mr-1 tabular-nums">+{more}</span> : null}
                <i className="fa fa-solid fa-chevron-down" aria-hidden="true" />
            </MoltenButton>
        </section>
    );
}

function StatusLineSetupCard({
    setup,
    failed,
    onHide,
    extra,
    bare,
}: {
    setup: UsageSetup;
    failed?: boolean;
    onHide: () => void;
    extra?: ReactNode;
    // Inside a dashboard block, which carries the title and the inset (#2441).
    bare?: boolean;
}) {
    const t = useT();
    const [copied, setCopied] = useState(false);
    const timer = useRef<ReturnType<typeof setTimeout>>(null);
    useEffect(() => () => clearTimeout(timer.current), []);
    const copy = () =>
        fireAndForget(async () => {
            await navigator.clipboard.writeText(setup.snippet);
            setCopied(true);
            clearTimeout(timer.current);
            timer.current = setTimeout(() => setCopied(false), CopiedMs);
        });
    return (
        <section
            className={cn("shrink-0 text-12", !bare && "border-b border-border px-(--mt-companion-inset) pt-2 pb-3")}
            aria-label={t("companion.gauges.setupLabel")}
            data-testid="companion-plan-usage"
            data-state="setup"
        >
            <div className="flex items-center gap-2">
                {bare ? null : (
                    <span className="text-11 font-semibold tracking-wide text-muted uppercase">
                        {t("companion.gauges.title")}
                    </span>
                )}
                <ExperimentalBadge />
            </div>
            <p className="mt-1.5 text-secondary">{t("companion.gauges.setupIntro")}</p>
            <p className="mt-1.5 text-secondary">
                {setup.current ? t("companion.gauges.setupReplace") : t("companion.gauges.setupAdd")}{" "}
                <code className="font-mono text-primary">{setup.file}</code>
                {setup.current ? t("companion.gauges.setupWith") : t("companion.gauges.setupColon")}
            </p>
            <pre
                className="mt-1 max-h-48 overflow-auto rounded-4 border border-border bg-black/30 px-2 py-1.5 font-mono text-11 leading-relaxed break-all whitespace-pre-wrap text-secondary select-text"
                data-language={setup.language}
                data-testid="companion-plan-usage-snippet"
            >
                {setup.snippet}
            </pre>
            <p className="mt-1.5 text-muted">{t("companion.gauges.setupNote")}</p>
            {failed ? <p className="mt-1 text-muted">{t("companion.gauges.setupFailed")}</p> : null}
            <div className="mt-2 flex items-center gap-2">
                <MoltenButton type="button" variant="primary" onClick={copy}>
                    <i className={cn("fa fa-solid mr-1.5", copied ? "fa-check" : "fa-copy")} aria-hidden="true" />
                    {copied ? t("companion.gauges.copied") : t("companion.gauges.copy")}
                </MoltenButton>
                <MoltenButton
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="shrink-0 rounded-6 px-1.5"
                    onClick={onHide}
                >
                    {t("companion.gauges.hide")}
                </MoltenButton>
            </div>
            {extra}
        </section>
    );
}
