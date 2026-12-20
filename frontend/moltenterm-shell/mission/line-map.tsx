// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The line map (FR-MC-022, DS-MC-014): one inline SVG, time left to right, main on top, develop in the chart steel blue,
// the branches under it, every version tag a station on main, and the route to the next public release. The data
// is line-map-model.ts (computed by line-map-build.ts), the pixels line-map-geometry.ts; this file only draws and explains. Hovering or focusing a
// mark opens its detail (portalled, so no pane edge clips it); clicking opens it on GitHub.
//
// The motion (FR-MC-023, DS-MC-015) is CSS only, keyed on the frame's data-motion / data-intro / data-paused and on
// the SVG's data-ci, so nothing re-renders while it moves; line-map-motion.ts holds its logic. An infinite animation
// never shares an element with a load-sequence one (the sequence fades a wrapper instead): when the sequence ends and
// its rules stop matching, a glint or a dash must not jump.

import { atoms } from "@/app/store/global";
import { getWaveObjectAtom, makeORef } from "@/app/store/wos";
import { cn, fireAndForget } from "@/util/util";
import { atom, useAtomValue } from "jotai";
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from "react";
import { agentCallName } from "../agent-state-model";
import { AgentStates } from "../agent-state-store";
import { t as translate, useLocale, useT, useTCount } from "../i18n/i18n";
import { MenuPopover } from "../menu/menu-popover";
import { openWebLink } from "../open-web-link";
import { StateMark } from "../state-mark";
import { ciVerdictView } from "../status-bar-model";
import { MoltenButton } from "../suite/button";
import { SegmentedControl } from "../suite/controls";
import { Callout } from "../suite/labels";
import { LoadingState } from "../suite/suite";
import { ago, unit, when } from "../time-format";
import { filterBranches } from "../widget-options";
import { branchSourceText } from "./branch-source";
import { CiBranch } from "./ci-model";
import { releaseNotesText } from "./github";
import { HandToAgentButton } from "./line-carry-actions";
import { buildLineMap, gitFingerprint, lineFingerprint, prsFingerprint, worktreeHover } from "./line-map-build";
import { BuildMarker } from "./line-map-builds";
import {
    GeometryBranch,
    GeometryBuild,
    GeometryFix,
    GeometryLine,
    GeometryLineStation,
    GeometryStation,
    layoutLineMap,
    LineMapGeometry,
} from "./line-map-geometry";
import {
    canSetUpRelease,
    commitUrl,
    FullLineMapDayChoices,
    LineMapBranch,
    LineMapCommit,
    LineMapDayChoices,
    LineMapLine,
    LineMapLineStation,
    LineMapModel,
    LineMapStation,
    widerWindow,
} from "./line-map-model";
import {
    delayStyle,
    initialIntro,
    introDelay,
    IntroEvent,
    IntroGlints,
    IntroHead,
    IntroLength,
    IntroLineDraw,
    IntroPulse,
    IntroRoute,
    introStep,
    IntroTerminus,
    IntroTerminusText,
    motionAttrs,
} from "./line-map-motion";
import { useLineMapDays, useLocalBuilds } from "./line-map-store";
import { MissionSnapshot } from "./mission-model";
import { openSetupTab } from "./pipeline-tab-open";
import { fixLabel, fixMark, fixStateText } from "./release-line-model";
import { ReleaseSession } from "./release-model";
import { readableSubject } from "./versions";

const HideDelay = 160;
const LegendReopenGuard = 250;
// The line names' column: at most 120 px (DS-SHELL-099); 12 px semibold sans runs about 7.2 px a character.
const LabelColumnMax = 120;
const LabelColumnMin = 48;
const LabelChar = 7.2;
const LabelColumnPad = 20;
// The plot's room left of the window, now that the names have their own column.
const PlotLeft = 16;
// The overview's frame, before the map is laid out and at least once it is.
const OverviewHeight = 220;
// Every continuous motion moves in steps, by opacity or by an HTML transform. Measured in the app: a smooth animation,
// even a composited opacity one, makes Chromium draw a frame at every display refresh (15 to 20% of a core for one
// blinking dot), and a dashoffset or SVG transform animation restyles and repaints the whole SVG every frame. A stepped
// opacity animation, or a stepped transform on an HTML element, runs on the compositor and draws a frame only when a
// step changes. Every step below falls on one 0.25 s grid, so the whole map wakes at most four times a second while
// CI is idle.
// The glints: a light every GlintPeriod pixels along the line, moved forward in GlintSteps steps of 5 px per cycle.
const GlintPeriod = 160;
const GlintSteps = 32;
// Seconds per glint cycle: 20 px/s, and 80 px/s on develop while CI runs there.
const GlintCycle = 8;
const GlintCycleCi = 2;
// The route's dash pattern (6 on, 8 off) and its march: three copies a third of a period apart, 0.25 s each.
const RouteDash = 14;
const RouteEchoes = [0, 1, 2];
const RouteCycle = 0.75;
// The head's pulse: rings growing outward, each lit for 0.25 s, then a rest.
const PulseRings = [
    { r: 12, opacity: 0.7 },
    { r: 15.5, opacity: 0.45 },
    { r: 19, opacity: 0.25 },
];
const PulseStep = 0.25;
const PulseCycle = 2.5;
const BlinkCycle = 1.5;

// A copy's opacity over one cycle of a chase: on for its share, then off, in one step each (step-end timing), so the
// copies hand the light over one to the next.
function chaseKeyframes(name: string, copies: number): string {
    const share = (100 / copies).toFixed(3);
    return `@keyframes ${name} { 0% { opacity: 1; } ${share}% { opacity: 0; } 100% { opacity: 0; } }`;
}
const CommitsListed = 6;
const EarlierListed = 8;

const Styles = `
.lm-svg { display: block; overflow: visible; font-family: var(--font-mono); }
.lm-svg text { user-select: none; }
.lm-tick { stroke: var(--color-border); stroke-width: 1; }
.lm-ticktxt { font-size: 11px; fill: var(--color-muted); }
.lm-ticktxt-now { fill: var(--color-secondary); }
.lm-main { fill: none; stroke: var(--color-primary); stroke-opacity: .38; stroke-width: 4; stroke-linecap: round; }
.lm-dev { fill: none; stroke: var(--mt-chart-1); stroke-width: 6; stroke-linecap: round; }
.lm-future { fill: none; stroke: var(--color-primary); stroke-opacity: .35; stroke-width: 3; stroke-dasharray: 4 7; }
.lm-route { fill: none; stroke: var(--mt-action); stroke-width: 3; stroke-dasharray: 6 8; }
.lm-svg[data-setup="off"] .lm-route { stroke: var(--color-muted); }
.lm-br { fill: none; stroke: color-mix(in srgb, var(--color-muted) 80%, var(--color-background)); stroke-width: 2.5; stroke-linecap: round; }
.lm-br-open { fill: none; stroke: color-mix(in srgb, var(--mt-chart-1) 55%, var(--mt-white)); stroke-width: 3; stroke-linecap: round; }
.lm-br-guess { stroke-dasharray: 2 4; }
.lm-hitline { fill: none; stroke: transparent; stroke-width: 14; pointer-events: stroke; }
.lm-hitdot { fill: transparent; }
.lm-merge { fill: color-mix(in srgb, var(--color-muted) 80%, var(--color-background)); }
.lm-landed { fill: color-mix(in srgb, var(--mt-chart-1) 30%, var(--color-primary)); fill-opacity: .55; }
.lm-hit:hover .lm-landed { fill-opacity: 1; }
.lm-rc { fill: none; stroke: var(--color-primary); stroke-opacity: .45; stroke-width: 2; stroke-linecap: round; }
.lm-fork { fill: var(--color-primary); fill-opacity: .6; }
.lm-st { fill: var(--color-background); stroke: var(--color-primary); stroke-width: 2.5; }
.lm-st-public { stroke: var(--mt-chart-1); stroke-width: 3.5; }
.lm-earlier { fill: var(--color-background); stroke: var(--color-muted); stroke-width: 2; stroke-dasharray: 3 2; }
.lm-unread { fill: var(--color-hover); }
.lm-build-pill { fill: color-mix(in srgb, var(--color-success) 16%, var(--color-background)); stroke: color-mix(in srgb, var(--color-success) 65%, var(--color-background)); stroke-width: 1; }
.lm-build-chip { stroke-dasharray: 3 2; }
.lm-build-tick { stroke: color-mix(in srgb, var(--color-success) 65%, var(--color-background)); stroke-width: 1.5; }
.lm-build-text { font-size: 10px; font-weight: 500; fill: var(--color-primary); }
.lm-hit:hover .lm-build-pill, .lm-hit:focus-visible .lm-build-pill { fill: color-mix(in srgb, var(--color-success) 30%, var(--color-background)); }
.lm-stlabel, .lm-brlabel, .lm-livelabel, .lm-ticktxt { paint-order: stroke; stroke: var(--color-background); stroke-width: 3px; stroke-linejoin: round; }
.lm-stlabel { font-size: 11px; font-weight: 500; fill: var(--color-primary); }
.lm-stlabel-latest { fill: var(--mt-chart-1); }
.lm-stdate { font-size: 10px; font-weight: 400; fill: var(--color-muted); }
.lm-brlabel { font-size: 10px; fill: var(--color-muted); }
.lm-livelabel { font-size: 10px; fill: color-mix(in srgb, var(--mt-chart-1) 55%, var(--mt-white)); }
.lm-tip { fill: color-mix(in srgb, var(--mt-chart-1) 55%, var(--mt-white)); }
.lm-head { fill: var(--mt-chart-1); }
.lm-term { fill: var(--color-background); stroke: var(--mt-action); stroke-width: 3; }
.lm-termcore { fill: var(--mt-action); }
.lm-svg[data-setup="off"] .lm-term { stroke: var(--color-muted); }
.lm-svg[data-setup="off"] .lm-termcore { fill: var(--color-muted); }
.lm-hit-act:hover .lm-term, .lm-hit-act:focus-visible .lm-term { fill: color-mix(in srgb, var(--mt-action) 18%, var(--color-background)); }
.lm-hit-act:hover .lm-termtxt, .lm-hit-act:focus-visible .lm-termtxt { text-decoration: underline; }
.lm-termtxt { font-family: var(--font-sans); font-weight: 700; font-size: 20px; fill: var(--color-primary); }
.lm-termsub { font-family: var(--font-sans); font-size: 12px; fill: var(--color-secondary); }
.lm-termstatus { font-family: var(--font-sans); font-size: 11px; fill: var(--color-muted); }
.lm-termstatus.lm-urgent { fill: var(--color-warning); font-weight: 600; }
.lm-hit { outline: none; }
.lm-hit:focus-visible .lm-focus { stroke: var(--mt-focus-ring); stroke-width: 2; stroke-dasharray: 3 2; fill: none; }
.lm-hit .lm-focus { fill: none; stroke: none; }
.lm-hit:hover .lm-br, .lm-hit:focus-visible .lm-br { stroke: var(--color-secondary); }
.lm-hit:hover .lm-st, .lm-hit:focus-visible .lm-st { fill: color-mix(in srgb, var(--mt-chart-1) 25%, var(--color-background)); }
.lm-plot { position: relative; }
.lm-flows { position: absolute; inset: 0; pointer-events: none; }
.lm-pulse { pointer-events: none; }
.lm-glints { position: absolute; overflow: hidden; border-radius: 3px; }
.lm-glint-band {
    position: absolute; top: 0; bottom: 0; left: -${GlintPeriod}px; right: 0;
    background: repeating-linear-gradient(90deg, transparent 0 ${GlintPeriod - 12}px, color-mix(in srgb, var(--mt-chart-1) 12%, var(--mt-white)) ${GlintPeriod - 6}px, transparent ${GlintPeriod}px);
}
.lm-glints-dev { opacity: .55; }
.lm-glints-main { opacity: .32; }
.lm-ring { fill: none; stroke: var(--mt-chart-1); stroke-width: 1.5; opacity: 0; }
.lm-route-echo { display: none; }
.lm-clock { fill: none; }
.lm-rcl { fill: none; stroke: var(--color-primary); stroke-opacity: .7; stroke-width: 5; stroke-linecap: round; }
.lm-rchead { fill: var(--color-primary); fill-opacity: .85; }
.lm-fix { stroke: var(--color-primary); stroke-width: 2; }
.lm-fixlabel { font-size: 10px; font-weight: 500; fill: var(--color-secondary); paint-order: stroke; stroke: var(--color-background); stroke-width: 3px; stroke-linejoin: round; }
.lm-mk-ready { fill: var(--mt-state-ready); }
.lm-mk-running { fill: none; stroke: var(--mt-state-running); stroke-width: 2; }
.lm-mk-waiting { fill: var(--mt-state-waiting); }
.lm-mk-halo { fill: none; stroke: var(--mt-state-waiting); stroke-width: 1.2; opacity: .55; }
.lm-carry { fill: none; stroke: var(--color-secondary); stroke-width: 1.5; stroke-dasharray: 2 3; }
.lm-carry-open { fill: none; stroke: var(--mt-state-running); stroke-width: 1.5; stroke-dasharray: 2 3; }
.lm-freeze { font-size: 10px; fill: var(--color-secondary); paint-order: stroke; stroke: var(--color-background); stroke-width: 3px; stroke-linejoin: round; }
.lm-hit:hover .lm-fix, .lm-hit:focus-visible .lm-fix { stroke-width: 3; }
.lm-cibadge { display: none; pointer-events: none; }
.lm-cibadge rect { fill: var(--color-background); stroke: var(--mt-state-running); stroke-width: 1.5; }
.lm-cibadge circle { fill: var(--mt-state-running); }
.lm-cibadge text { font-size: 10px; font-weight: 500; fill: var(--mt-state-running); }
`;

// The load sequence: only while the frame says so, and only with motion on.
const Intro = `.lm-frame[data-motion="full"][data-intro="play"]`;
// The continuous motion, with motion on.
const Moving = `.lm-frame[data-motion="full"]`;

export const MotionStyles = `
${Intro} .lm-main, ${Intro} .lm-dev { stroke-dasharray: 1; animation: lm-draw ${IntroLineDraw}s cubic-bezier(.45,.05,.55,.95) both; }
${Intro} .lm-rc { stroke-dasharray: 1; animation: lm-draw .45s var(--mt-ease) var(--lm-d, 0s) both; }
${Intro} .lm-rcl { stroke-dasharray: 1; animation: lm-draw .6s var(--mt-ease) var(--lm-d, 0s) both; }
${Intro} .lm-br:not(.lm-br-guess) { stroke-dasharray: 1; animation: lm-draw .6s var(--mt-ease) var(--lm-d, 0s) both; }
${Intro} .lm-br-guess { animation: lm-fade .6s var(--mt-ease) var(--lm-d, 0s) both; }
${Intro} .lm-br-open { stroke-dasharray: 1; animation: lm-draw .7s var(--mt-ease) var(--lm-d, 0s) both; }
${Intro} .lm-st, ${Intro} .lm-merge, ${Intro} .lm-fork, ${Intro} .lm-head, ${Intro} .lm-term {
    transform-box: fill-box; transform-origin: center; animation: lm-pop .35s cubic-bezier(.3,1.6,.5,1) var(--lm-d, 0s) both;
}
${Intro} .lm-landed, ${Intro} .lm-stlabel, ${Intro} .lm-brlabel, ${Intro} .lm-livelabel, ${Intro} .lm-wrap {
    animation: lm-fade .4s ease var(--lm-d, 0s) both;
}
${Intro} .lm-flows { animation: lm-fade 1s ease var(--lm-d, 0s) both; }
${Intro} .lm-clock { animation: lm-clock ${IntroLength}s linear both; }
${Moving} .lm-glint-band { animation: lm-glide ${GlintCycle}s steps(${GlintSteps}) infinite; }
${Moving} .lm-plot[data-ci="running"] .lm-glints-dev { opacity: .9; }
${Moving} .lm-plot[data-ci="running"] .lm-glints-dev .lm-glint-band { animation-duration: ${GlintCycleCi}s; }
${Moving} .lm-route-echo { display: inline; animation: lm-chase ${RouteCycle}s step-end infinite; }
${RouteEchoes.map((k) => `${Moving} .lm-route-echo-${k} { stroke-dashoffset: ${(-(k * RouteDash) / RouteEchoes.length).toFixed(2)}; animation-delay: ${((k * RouteCycle) / RouteEchoes.length - RouteCycle).toFixed(3)}s; }`).join("\n")}
${Moving} .lm-route-base { display: none; }
${Moving} .lm-ring { animation: lm-ripple ${PulseCycle}s step-end calc(var(--lm-k) * ${PulseStep}s) infinite; }
${Moving} .lm-tip { animation: lm-blink ${BlinkCycle}s step-end infinite; }
.lm-frame[data-paused="true"] .lm-plot * { animation-play-state: paused !important; }
.lm-frame[data-motion="reduce"] .lm-flows, .lm-frame[data-motion="reduce"] .lm-pulse { display: none; }
.lm-frame[data-motion="reduce"] .lm-cibadge { display: inline; }
@keyframes lm-draw { from { stroke-dashoffset: 1; } to { stroke-dashoffset: 0; } }
@keyframes lm-fade { from { opacity: 0; } }
@keyframes lm-pop { from { transform: scale(0); } to { transform: scale(1); } }
@keyframes lm-clock { from { opacity: 0; } to { opacity: 0; } }
@keyframes lm-glide { from { transform: translateX(0); } to { transform: translateX(${GlintPeriod}px); } }
${chaseKeyframes("lm-chase", RouteEchoes.length)}
${chaseKeyframes("lm-ripple", PulseCycle / PulseStep)}
@keyframes lm-blink { 50% { opacity: .25; } }
`;

type MapItem =
    | { kind: "station"; station: LineMapStation }
    | { kind: "branch"; g: GeometryBranch }
    | { kind: "rc"; g: GeometryLine }
    | { kind: "fix"; g: GeometryFix }
    | { kind: "linestation"; station: LineMapLineStation }
    | { kind: "commit"; commit: LineMapCommit }
    | { kind: "head" }
    | { kind: "build"; marker: BuildMarker }
    | { kind: "earlier" }
    | { kind: "terminus" }
    | { kind: "day"; day: number; commits: LineMapCommit[] }
    | { kind: "hidden"; branches: LineMapBranch[] };

function itemUrl(item: MapItem, model: LineMapModel): string {
    switch (item.kind) {
        case "station":
            return item.station.url;
        case "branch":
            return item.g.branch.url;
        case "rc":
            return item.g.line.url;
        case "fix":
            return item.g.fix.url;
        case "linestation":
            return item.station.url;
        case "commit":
            return commitUrl(model, item.commit.sha);
        case "head":
            return commitUrl(model, model.head?.sha);
    }
    return null;
}

function itemLabel(item: MapItem, model: LineMapModel, setup: boolean): string {
    switch (item.kind) {
        case "station":
            return translate("mc.lineMap.label.station", {
                name: item.station.name,
                kind: item.station.kind === "rc" ? translate("mc.lineMap.rc") : translate("mc.lineMap.publicRelease"),
                day: when(item.station.at, "day"),
            });
        case "branch":
            return translate("mc.lineMap.label.branch", {
                name: item.g.branch.name,
                state:
                    item.g.branch.state === "open"
                        ? translate("mc.lineMap.inProgress")
                        : translate("mc.lineMap.merged"),
            });
        case "rc":
            return translate("mc.lineMap.label.rc", { name: rcLaneName(item.g.line) });
        case "fix":
            return translate("mc.lineMap.label.fix", {
                label: fixLabel(item.g.fix),
                state: fixStateText(item.g.fix, model.trunk),
            });
        case "linestation":
            return translate("mc.lineMap.label.station", {
                name: item.station.name,
                kind: translate("mc.lineMap.rc"),
                day: when(item.station.at, "day"),
            });
        case "commit":
            return translate("mc.lineMap.label.commit", {
                sha: item.commit.sha.slice(0, 7),
                subject: item.commit.subject,
            });
        case "head":
            return translate("mc.lineMap.label.head", { trunk: model.trunk });
        case "build":
            return translate("mc.lineMap.label.build", {
                label: item.marker.label,
                commit: item.marker.commit.slice(0, 7),
            });
        case "earlier":
            return translate("mc.lineMap.label.earlier", { count: model.earlier.length });
        case "terminus":
            return setup
                ? translate("mc.lineMap.label.setUpRelease", { tag: model.terminus.tag })
                : translate("mc.lineMap.label.terminus");
        case "day":
            return translate("mc.lineMap.label.day", { count: item.commits.length, day: when(item.day, "day") });
        case "hidden":
            return translate("mc.lineMap.label.hidden", { count: item.branches.length });
    }
}

const DayListed = 12;

function DayDetail({ day, commits, model }: { day: number; commits: readonly LineMapCommit[]; model: LineMapModel }) {
    const t = useT();
    const tickets = new Set(commits.map((c) => readableSubject(c.subject).ticket).filter(Boolean));
    const newestFirst = [...commits].reverse();
    return (
        <>
            <div className="font-semibold text-primary">
                {when(day, "day")}
                <span className="ml-1.5 font-normal text-muted">
                    ·{" "}
                    {t(commits.length === 1 ? "mc.lineMap.commitOn" : "mc.lineMap.commitsOn", {
                        count: commits.length,
                        trunk: model.trunk,
                    })}
                    {tickets.size
                        ? ", " +
                          t(tickets.size === 1 ? "mc.lineMap.ticket" : "mc.lineMap.tickets", { count: tickets.size })
                        : ""}
                </span>
            </div>
            <div className="flex flex-col gap-0.5 border-t border-border pt-1.5">
                {newestFirst.slice(0, DayListed).map((c) => (
                    <div key={c.sha} className="flex min-w-0 items-baseline gap-1.5">
                        <Subject subject={c.subject} />
                    </div>
                ))}
                {commits.length > DayListed ? (
                    <span className="text-muted">
                        {t("mc.releaseMenu.andMore", { count: commits.length - DayListed })}
                    </span>
                ) : null}
            </div>
        </>
    );
}

function HiddenDetail({ branches }: { branches: readonly LineMapBranch[] }) {
    const t = useT();
    return (
        <>
            <div className="font-semibold text-primary">
                {branches.length === 1
                    ? t("mc.lineMap.moreBranch")
                    : t("mc.lineMap.moreBranches", { count: branches.length })}
            </div>
            <div className="flex flex-col gap-0.5 border-t border-border pt-1.5">
                {branches.slice(0, DayListed).map((b) => (
                    <div key={b.id} className="flex min-w-0 items-baseline gap-2">
                        <span className="min-w-0 truncate font-mono text-11 text-primary">{b.name}</span>
                        <span className="ml-auto shrink-0 text-muted">
                            {t(b.count === 1 && !b.countCapped ? "mc.lineMap.commit" : "mc.lineMap.commits", {
                                count: `${b.count}${b.countCapped ? "+" : ""}`,
                            })}
                            {b.prNumber ? ` · PR #${b.prNumber}` : ""}
                            {b.agentTree ? ` · ${t("mc.lineMap.agentTree")}` : ""}
                        </span>
                    </div>
                ))}
                {branches.length > DayListed ? (
                    <span className="text-muted">
                        {t("mc.releaseMenu.andMore", { count: branches.length - DayListed })}
                    </span>
                ) : null}
            </div>
            <div className="pt-1 text-11 text-muted">{t("mc.lineMap.fullSizeLanes")}</div>
        </>
    );
}

function Subject({ subject }: { subject: string }) {
    const s = readableSubject(subject);
    return (
        <span className="min-w-0 truncate">
            {s.ticket ? <span className="text-muted">#{s.ticket} </span> : null}
            {s.text}
        </span>
    );
}

function CommitLines({ commits }: { commits: readonly LineMapCommit[] }) {
    const t = useT();
    if (commits.length === 0) {
        return null;
    }
    return (
        <div className="flex flex-col gap-0.5 border-t border-border pt-1.5">
            {commits.slice(0, CommitsListed).map((c) => (
                <div key={c.sha} className="flex min-w-0 items-baseline gap-1.5">
                    <code className="shrink-0 text-11 text-muted">{c.sha.slice(0, 7)}</code>
                    <Subject subject={c.subject} />
                </div>
            ))}
            {commits.length > CommitsListed ? (
                <span className="text-muted">
                    {t("mc.releaseMenu.andMore", { count: commits.length - CommitsListed })}
                </span>
            ) : null}
        </div>
    );
}

function Hint({ url, what }: { url: string; what: string }) {
    const t = useT();
    return (
        <div className="pt-1 text-11 text-muted">
            {url ? t("mc.lineMap.clickToOpen", { what }) : t("mc.lineMap.notOnGithub")}
        </div>
    );
}

function StationDetail({ s }: { s: LineMapStation }) {
    const t = useT();
    const notes = s.notes ? releaseNotesText(s.notes).trim() : "";
    return (
        <>
            <div className="font-semibold text-primary">
                {s.name}
                <span className="ml-1.5 font-normal text-muted">
                    · {s.kind === "rc" ? t("mc.lineMap.rc") : t("mc.lineMap.publicRelease")}
                </span>
            </div>
            <div className="text-secondary">{t("mc.lineMap.tagged", { when: when(s.date), ago: ago(s.date) })}</div>
            {s.source ? (
                <div className="flex min-w-0 items-baseline gap-1.5 text-secondary">
                    <span className="shrink-0 text-muted">{t("mc.lineMap.fromDevelop")}</span>
                    <code className="shrink-0 text-11 text-muted">{s.source.sha.slice(0, 7)}</code>
                    <Subject subject={s.source.subject} />
                </div>
            ) : null}
            {notes ? (
                <div className="line-clamp-6 border-t border-border pt-1.5 leading-relaxed whitespace-pre-line text-secondary">
                    {notes.slice(0, 600)}
                </div>
            ) : (
                <div className="text-muted">{t("mc.lineMap.noNotes")}</div>
            )}
            <Hint url={s.url} what={t("mc.lineMap.what.version")} />
        </>
    );
}

// The agents' panes and the folder each works in, for a branch's hover (#1133).
const AgentPanesAtom = atom((get) =>
    Object.values(get(AgentStates.getInstance().dataAtom).states ?? {})
        .filter((s) => s != null)
        .map((s) => ({
            name: agentCallName(s),
            cwd: get(getWaveObjectAtom<Block>(makeORef("block", s.blockid)))?.meta?.["cmd:cwd"] ?? "",
        }))
);

function WorktreeLine({ worktree }: { worktree: string }) {
    const t = useT();
    const panes = useAtomValue(AgentPanesAtom);
    const hover = worktreeHover(worktree, panes);
    return (
        <div className="break-all text-muted" data-tip={worktree} data-testid="line-map-worktree">
            {hover.agent
                ? t("mc.lineMap.worktreeAgent", { folder: hover.folder, name: hover.agent })
                : t("mc.lineMap.worktree", { folder: hover.folder })}
        </div>
    );
}

function BranchDetail({ b }: { b: GeometryBranch["branch"] }) {
    const t = useT();
    const verdict = ciVerdictView(b.ci);
    const count = t(b.count === 1 && !b.countCapped ? "mc.lineMap.commit" : "mc.lineMap.commits", {
        count: `${b.count}${b.countCapped ? "+" : ""}`,
    });
    return (
        <>
            <div className="font-semibold break-all text-primary">
                {b.name}
                <span className="ml-1.5 font-normal text-muted">
                    · {b.state === "open" ? t("mc.lineMap.inProgress") : t("mc.lineMap.merged")}
                    {b.agentTree ? ` · ${t("mc.lineMap.agentTree")}` : ""}
                </span>
            </div>
            <div className="text-secondary">
                {b.state === "open"
                    ? t("mc.lineMap.aheadOfDevelop", { count })
                    : t("mc.lineMap.mergedAt", { count, when: when(b.merge) })}
            </div>
            <div className="text-muted">
                {b.forkKnown ? t("mc.lineMap.leftDevelop", { when: when(b.fork) }) : t("mc.lineMap.forkUnknown")}
            </div>
            {b.worktree ? <WorktreeLine worktree={b.worktree} /> : null}
            {b.pr ? (
                <div className="text-secondary">
                    PR #{b.pr.number}
                    {b.pr.draft ? " " + t("mc.lineMap.draft") : ""} · {b.pr.merge.label}
                    {b.pr.checks.passed + b.pr.checks.failed + b.pr.checks.pending > 0
                        ? " · " +
                          t("mc.lineMap.checks", {
                              passed: b.pr.checks.passed,
                              failed: b.pr.checks.failed,
                              pending: b.pr.checks.pending,
                          })
                        : ""}
                </div>
            ) : b.prNumber ? (
                <div className="text-secondary">PR #{b.prNumber}</div>
            ) : null}
            {verdict ? (
                <div className="flex items-center gap-1.5 text-secondary">
                    <i className={cn("fa fa-solid text-11", verdict.iconClass)} />
                    {t("mc.lineMap.localCi", { verdict: verdict.label })}
                </div>
            ) : null}
            <CommitLines commits={b.commits} />
            <Hint
                url={b.url}
                what={
                    b.prNumber
                        ? t("mc.lineMap.what.pr")
                        : b.ticket
                          ? t("mc.lineMap.what.ticket")
                          : t("mc.lineMap.what.it")
                }
            />
        </>
    );
}

function BuildDetail({ m, model }: { m: BuildMarker; model: LineMapModel }) {
    const t = useT();
    const tCount = useTCount();
    const manifest = m.build.manifest;
    const where = m.build.artifact ?? "";
    return (
        <>
            <div className="font-semibold text-primary">
                {m.label}
                <span className="ml-1.5 font-normal text-muted">
                    · {t("mc.lineMap.buildId", { id: manifest.buildId ?? manifest.version ?? m.build.id })}
                </span>
            </div>
            <div className="flex min-w-0 items-baseline gap-1.5 text-secondary">
                <code className="shrink-0 text-11 text-muted">{m.commit.slice(0, 7)}</code>
                {m.subject ? (
                    <Subject subject={m.subject} />
                ) : (
                    <span className="text-muted">{t("mc.lineMap.notInHistory")}</span>
                )}
            </div>
            {manifest.builtAt ? (
                <div className="text-secondary">
                    {t("mc.lineMap.builtAt", { when: when(manifest.builtAt), ago: ago(manifest.builtAt) })}
                </div>
            ) : null}
            {where ? (
                <div className="min-w-0 break-all text-muted">{t("mc.lineMap.deliveredTo", { where })}</div>
            ) : null}
            <div className="text-secondary">
                {m.place === "line"
                    ? m.fixesSince > 0
                        ? tCount("mc.lineMap.onLine", m.fixesSince)
                        : t("mc.lineMap.onLineCurrent")
                    : m.behind == null
                      ? t("mc.lineMap.standsUnknown", { trunk: model.trunk })
                      : m.behind === 0
                        ? t("mc.lineMap.upToDate", { trunk: model.trunk })
                        : t(m.behind === 1 && !m.behindCapped ? "mc.lineMap.commitSince" : "mc.lineMap.commitsSince", {
                              count: `${m.behind}${m.behindCapped ? "+" : ""}`,
                              trunk: model.trunk,
                          })}
            </div>
            {m.tag ? <div className="text-muted">{t("mc.lineMap.madeFrom", { tag: m.tag })}</div> : null}
        </>
    );
}

function FixDetail({ g, model, dir }: { g: GeometryFix; model: LineMapModel; dir: string }) {
    const t = useT();
    const fix = g.fix;
    return (
        <>
            <div className="font-semibold break-all text-primary">
                {fixLabel(fix)}
                {fix.title ? <span className="ml-1.5 font-normal text-secondary">{fix.title}</span> : null}
            </div>
            <div className="text-secondary">
                {fix.pr
                    ? t("mc.lineMap.fixMergedPr", { when: when(fix.at), pr: fix.pr })
                    : t("mc.lineMap.fixMerged", { when: when(fix.at) })}
            </div>
            <div className="flex items-center gap-1.5 text-secondary" data-testid="line-map-fix-state">
                <StateMark kind={fixMark(fix.state)} />
                {fixStateText(fix, model.trunk)}
            </div>
            {fix.state === "conflict" ? (
                <div className="pt-1">
                    <HandToAgentButton dir={dir} line={model.line.name} trunk={model.trunk} fix={fix} />
                </div>
            ) : null}
            <Hint url={fix.url} what={fix.pr ? t("mc.lineMap.what.pr") : t("mc.lineMap.what.commit")} />
        </>
    );
}

function RcDetail({ g, model }: { g: GeometryLine; model: LineMapModel }) {
    const t = useT();
    const tCount = useTCount();
    const line = g.line;
    return (
        <>
            <div className="font-semibold break-all text-primary">
                {rcLaneName(line)}
                <span className="ml-1.5 font-normal text-muted">
                    · {line.closed ? t("mc.lineMap.closed") : t("mc.lineMap.lineOpen")}
                </span>
            </div>
            {Number.isFinite(line.forkAt) ? (
                <div className="text-secondary">
                    {t("mc.lineMap.frozenOn", {
                        when: when(line.forkAt),
                        sha: line.cut.slice(0, 7),
                        trunk: model.trunk,
                    })}
                </div>
            ) : null}
            {line.closed ? (
                <div className="text-secondary">
                    {t("mc.lineMap.closedOn", { when: when(line.closedAt), trunk: model.trunk })}
                </div>
            ) : (
                <div className="text-secondary">{tCount("mc.lineMap.lineFixes", line.fixes.length)}</div>
            )}
            <Hint url={line.url} what={t("mc.lineMap.what.line")} />
        </>
    );
}

function LineStationDetail({ s }: { s: LineMapLineStation }) {
    const t = useT();
    const notes = s.notes ? releaseNotesText(s.notes).trim() : "";
    return (
        <>
            <div className="font-semibold text-primary">
                {s.name}
                <span className="ml-1.5 font-normal text-muted">· {t("mc.lineMap.rc")}</span>
            </div>
            <div className="text-secondary">{t("mc.lineMap.tagged", { when: when(s.date), ago: ago(s.date) })}</div>
            {notes ? (
                <div className="line-clamp-6 border-t border-border pt-1.5 leading-relaxed whitespace-pre-line text-secondary">
                    {notes.slice(0, 600)}
                </div>
            ) : (
                <div className="text-muted">{t("mc.lineMap.noNotes")}</div>
            )}
            <Hint url={s.url} what={t("mc.lineMap.what.version")} />
        </>
    );
}

export function Detail({
    item,
    model,
    trunkCi,
    setup,
    dir,
}: {
    item: MapItem;
    model: LineMapModel;
    trunkCi: string;
    setup: boolean;
    dir?: string;
}) {
    const t = useT();
    switch (item.kind) {
        case "station":
            return <StationDetail s={item.station} />;
        case "branch":
            return <BranchDetail b={item.g.branch} />;
        case "rc":
            return <RcDetail g={item.g} model={model} />;
        case "fix":
            return <FixDetail g={item.g} model={model} dir={dir} />;
        case "linestation":
            return <LineStationDetail s={item.station} />;
        case "build":
            return <BuildDetail m={item.marker} model={model} />;
        case "commit":
            return (
                <>
                    <div className="flex min-w-0 items-baseline gap-1.5 font-medium text-primary">
                        <code className="shrink-0 text-11 text-muted">{item.commit.sha.slice(0, 7)}</code>
                        <Subject subject={item.commit.subject} />
                    </div>
                    <div className="text-secondary">
                        {t("mc.lineMap.onTrunk", { trunk: model.trunk, when: when(item.commit.date) })}
                    </div>
                    <Hint url={commitUrl(model, item.commit.sha)} what={t("mc.lineMap.what.commit")} />
                </>
            );
        case "head": {
            const verdict = ciVerdictView(trunkCi);
            return (
                <>
                    <div className="font-semibold text-primary">
                        {t("mc.lineMap.label.head", { trunk: model.trunk })}
                    </div>
                    {branchSourceText(model.trunkFrom) ? (
                        <div className="text-muted" data-testid="line-map-trunk-from">
                            {t("mc.frame.trunkFrom", { from: branchSourceText(model.trunkFrom) })}
                        </div>
                    ) : null}
                    {model.head ? (
                        <div className="flex min-w-0 items-baseline gap-1.5 text-secondary">
                            <code className="shrink-0 text-11 text-muted">{model.head.sha.slice(0, 7)}</code>
                            <Subject subject={model.head.subject} />
                        </div>
                    ) : null}
                    {model.head ? (
                        <div className="text-muted">{t("mc.lineMap.lastCommit", { when: ago(model.head.date) })}</div>
                    ) : null}
                    <div className="text-secondary">
                        {t("mc.lineMap.localCi", { verdict: verdict ? verdict.label : t("mc.lineMap.notKnownYet") })}
                    </div>
                    <div className="text-secondary">
                        {t(
                            model.terminus.waiting === 1
                                ? "mc.lineMap.changeWaitingFor"
                                : "mc.lineMap.changesWaitingFor",
                            {
                                count: model.terminus.waiting,
                                release: model.release ?? t("mc.lineMap.aRelease"),
                            }
                        )}
                    </div>
                </>
            );
        }
        case "earlier":
            return (
                <>
                    <div className="font-semibold text-primary">
                        {t(model.earlier.length === 1 ? "mc.lineMap.versionBefore" : "mc.lineMap.versionsBefore", {
                            count: model.earlier.length,
                        })}
                    </div>
                    {model.earlier.slice(0, EarlierListed).map((s) => (
                        <div key={s.name} className="flex items-baseline gap-2">
                            <span
                                className={cn(
                                    "font-medium",
                                    s.kind === "public" ? "text-[var(--mt-chart-1)]" : "text-primary"
                                )}
                            >
                                {s.name}
                            </span>
                            <span className="text-muted">{when(s.at, "day")}</span>
                        </div>
                    ))}
                    {model.earlier.length > EarlierListed ? (
                        <div className="text-muted">
                            {t("mc.releaseMenu.andMore", { count: model.earlier.length - EarlierListed })}
                        </div>
                    ) : null}
                    <div className="pt-1 text-11 text-muted">{t("mc.lineMap.longerWindow")}</div>
                </>
            );
        case "terminus":
            return (
                <>
                    <div className="font-semibold text-primary">
                        {model.terminus.tag ?? t("mc.lineMap.nextTitle")} · {t("mc.lineMap.publicRelease")}
                    </div>
                    <div className="text-secondary">{model.terminus.note}</div>
                    {model.terminus.state === "nothing" ? null : model.terminus.state === "planned" ? (
                        <div className="text-muted" data-testid="line-map-terminus-planned">
                            {t("mc.lineMap.plannedNothing", { trunk: model.trunk })}
                        </div>
                    ) : (
                        <div className="text-muted">
                            {t(model.terminus.waiting === 1 ? "mc.lineMap.changeNotYet" : "mc.lineMap.changesNotYet", {
                                count: model.terminus.waiting,
                                trunk: model.trunk,
                                release: model.release ?? t("mc.lineMap.aRelease"),
                            })}
                        </div>
                    )}
                    {setup ? <div className="pt-1 text-11 text-muted">{t("mc.lineMap.clickToSetUp")}</div> : null}
                </>
            );
        case "day":
            return <DayDetail day={item.day} commits={item.commits} model={model} />;
        case "hidden":
            return <HiddenDetail branches={item.branches} />;
    }
}

// A window with nothing in it (#2556): a fresh clone of an older history would draw an empty line. The panel says when
// the last activity was and offers the window that reaches it.
export function QuietWindow({
    days,
    lastActivity,
    wider,
    onWiden,
}: {
    days: number;
    lastActivity: number;
    wider: number;
    onWiden: () => void;
}) {
    const t = useT();
    return (
        <Callout plain role="status" data-testid="line-map-quiet">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <span className="min-w-0 flex-1">
                    {t("mc.lineMap.quiet", { days, when: when(lastActivity), ago: ago(lastActivity) })}
                    {wider ? null : (
                        <span className="text-muted" data-testid="line-map-quiet-older">
                            {" "}
                            {t("mc.lineMap.quietOlder")}
                        </span>
                    )}
                </span>
                {wider ? (
                    <MoltenButton
                        variant="secondary"
                        size="sm"
                        type="button"
                        onClick={onWiden}
                        className="rounded-6"
                        data-testid="line-map-widen"
                    >
                        {t("mc.lineMap.widen", { days: wider })}
                    </MoltenButton>
                ) : null}
            </div>
        </Callout>
    );
}

function WindowChoice({
    days,
    choices,
    onChange,
}: {
    days: number;
    choices: readonly number[];
    onChange: (days: number) => void;
}) {
    const t = useT();
    return (
        <SegmentedControl
            label={t("mc.lineMap.timeWindow")}
            size="sm"
            numeric
            segments={choices.map((d) => ({
                value: String(d),
                label: unit(d, "day"),
                title: t("mc.lineMap.showLastDays", { days: d }),
            }))}
            selected={String(days)}
            onSelect={(value) => onChange(Number(value))}
        />
    );
}

function Legend() {
    const t = useT();
    const item = "inline-flex items-center gap-2";
    const swatch = "flex w-[18px] shrink-0 justify-center";
    return (
        <div className="flex flex-col gap-1.5 text-12 text-secondary" data-testid="line-map-legend">
            <span className={item}>
                <span className={swatch}>
                    <span className="h-[5px] w-[18px] rounded-full bg-[var(--mt-chart-1)]" />
                </span>
                {t("mc.lineMap.legend.develop")}
            </span>
            <span className={item}>
                <span className={swatch}>
                    <span className="h-1 w-[18px] rounded-full bg-primary opacity-40" />
                </span>
                {t("mc.lineMap.legend.main")}
            </span>
            <span className={item}>
                <span className={swatch}>
                    <span className="h-2.5 w-[3px] rounded-4 bg-primary opacity-50" />
                </span>
                {t("mc.lineMap.legend.landed")}
            </span>
            <span className={item}>
                <span className={swatch}>
                    <span className="h-[3px] w-[18px] rounded-full bg-muted" />
                </span>
                {t("mc.lineMap.legend.merged")}
            </span>
            <span className={item}>
                <span className={swatch}>
                    <span className="h-[3px] w-[18px] rounded-full bg-[color-mix(in_srgb,var(--mt-chart-1)_55%,var(--mt-white))]" />
                </span>
                {t("mc.lineMap.legend.inProgress")}
            </span>
            <span className={item}>
                <span className={swatch}>
                    <span className="h-2.5 w-2.5 rounded-full border-2 border-primary" />
                </span>
                {t("mc.lineMap.legend.rc")}
            </span>
            <span className={item}>
                <span className={swatch}>
                    <span className="h-3.5 w-3.5 rounded-full border-[3px] border-[var(--mt-chart-1)]" />
                </span>
                {t("mc.lineMap.legend.public")}
            </span>
            <span className={item}>
                <span className={swatch}>
                    <span className="h-2.5 w-[18px] rounded-full border border-success/60 bg-success/20" />
                </span>
                {t("mc.lineMap.legend.build")}
            </span>
        </div>
    );
}

// The legend behind a ghost button (FR-SHELL-057 AC2): a popover under it, closed by Escape, a click outside or the
// button again, the focus staying on the button.
function LegendButton() {
    const t = useT();
    const [open, setOpen] = useState(false);
    const buttonRef = useRef<HTMLButtonElement>(null);
    const closedAt = useRef(0);
    const close = () => {
        closedAt.current = Date.now();
        setOpen(false);
        buttonRef.current?.focus({ preventScroll: true });
    };
    return (
        <>
            <MoltenButton
                ref={buttonRef}
                variant="ghost"
                size="sm"
                type="button"
                onClick={() => {
                    // A press on the button while open is also a press outside the popover, which closed it already.
                    if (!open && Date.now() - closedAt.current < LegendReopenGuard) {
                        return;
                    }
                    setOpen(!open);
                }}
                aria-expanded={open}
                aria-haspopup="dialog"
                className="flex h-6 items-center gap-1.5 rounded-6"
                data-tip={t("mc.lineMap.legendTitle")}
                data-testid="line-map-legend-button"
            >
                <i className="fa fa-solid fa-circle-info text-11" aria-hidden />
                {t("mc.lineMap.legendButton")}
            </MoltenButton>
            {open && buttonRef.current ? (
                <MenuPopover
                    anchor={buttonRef.current}
                    onClose={close}
                    placement="bottom-end"
                    role="dialog"
                    ariaLabel={t("mc.lineMap.legendLabel")}
                    className="w-56 p-3"
                >
                    <Legend />
                </MenuPopover>
            ) : null}
        </>
    );
}

// The line names in a column of their own (FR-SHELL-057 AC1, DS-SHELL-099): it stays at the left edge while the plot
// scrolls under it, at most 120 px with the names truncated.
// The RC's lane is named for the RC, as everywhere on screen (#2976): its branch name is for the places where git is the subject.
function rcLaneName(line: LineMapLine): string {
    return translate("mc.lineMap.rcLane", { version: line.version });
}

function lineNames(
    model: LineMapModel,
    geo: LineMapGeometry
): { name: string; y: number; trunk: boolean; rc?: boolean }[] {
    const names = [{ name: model.trunk, y: geo.devY, trunk: true, rc: false }];
    if (geo.rc != null) {
        names.unshift({ name: rcLaneName(geo.rc.line), y: geo.rc.y, trunk: false, rc: true });
    }
    if (!geo.single && model.release) {
        names.unshift({ name: model.release, y: geo.mainY, trunk: false, rc: false });
    }
    return names;
}

export function labelColumnWidth(names: readonly string[]): number {
    const longest = Math.max(0, ...names.map((n) => (n ?? "").length));
    return Math.round(Math.min(LabelColumnMax, Math.max(LabelColumnMin, longest * LabelChar + LabelColumnPad)));
}

// Opaque, so the plot passes under it: half the theme's sink over the app's background, a sunk surface in both themes.
// The sink, never --mt-black, which stays black in the light theme and turned the column mid-grey (#2734). The trunk's
// name is pulled towards the main text in the light theme only (--mt-tone-ink is unset in dark), so it reads at 4.5:1 on
// that column; the dark theme keeps the line's own blue.
function LineLabels({ model, geo, width }: { model: LineMapModel; geo: LineMapGeometry; width: number }) {
    return (
        <div
            className="sticky left-0 z-[1] shrink-0 border-r border-line bg-[color-mix(in_srgb,var(--color-background)_50%,var(--mt-sink))]"
            style={{ width, height: geo.height }}
            data-testid="line-map-labels"
        >
            {lineNames(model, geo).map((l) => (
                <span
                    key={l.name}
                    className={cn(
                        "absolute right-2 left-2 truncate text-12 leading-4 font-semibold",
                        l.trunk
                            ? "text-[color-mix(in_srgb,var(--mt-chart-1)_70%,var(--mt-tone-ink,var(--mt-chart-1)))]"
                            : l.rc
                              ? "text-primary"
                              : "text-secondary"
                    )}
                    style={{ top: l.y - 8 }}
                    data-tip={l.name}
                    data-testid={`line-map-label-${l.trunk ? "trunk" : l.rc ? "rc" : "release"}`}
                >
                    {l.name}
                </span>
            ))}
        </div>
    );
}

// The frame's inner size, scrollbars left out: the map fits its width and, full size, its height.
function useInnerSize(ref: React.RefObject<HTMLDivElement>): { width: number; height: number } {
    const [size, setSize] = useState({ width: 0, height: 0 });
    useLayoutEffect(() => {
        const el = ref.current;
        if (!el) {
            return;
        }
        const measure = () =>
            setSize((current) =>
                current.width === el.clientWidth && current.height === el.clientHeight
                    ? current
                    : { width: el.clientWidth, height: el.clientHeight }
            );
        measure();
        const observer = new ResizeObserver(measure);
        observer.observe(el);
        return () => observer.disconnect();
    }, [ref]);
    return size;
}

// Hidden under reduced motion: there is no sequence to replay (AC6).
export function ReplayButton({ reduced, onReplay }: { reduced: boolean; onReplay: () => void }) {
    const t = useT();
    if (reduced) {
        return null;
    }
    return (
        <MoltenButton
            variant="secondary"
            size="sm"
            type="button"
            onClick={onReplay}
            className="flex items-center gap-1.5 rounded-6"
            data-tip={t("mc.lineMap.replayTitle")}
            data-testid="line-map-replay"
        >
            <i className="fa fa-solid fa-rotate-left text-11" />
            {t("mc.lineMap.replay")}
        </MoltenButton>
    );
}

// Paused while the page is hidden or the map is out of view: nobody sees it, so nothing should run.
function usePaused(ref: React.RefObject<HTMLDivElement>): boolean {
    const [hidden, setHidden] = useState(() => document.hidden);
    const [outOfView, setOutOfView] = useState(false);
    useEffect(() => {
        const onVisibility = () => setHidden(document.hidden);
        document.addEventListener("visibilitychange", onVisibility);
        return () => document.removeEventListener("visibilitychange", onVisibility);
    }, []);
    useEffect(() => {
        const el = ref.current;
        if (!el || typeof IntersectionObserver === "undefined") {
            return;
        }
        const observer = new IntersectionObserver((entries) => {
            const last = entries[entries.length - 1];
            setOutOfView(!last.isIntersecting);
        });
        observer.observe(el);
        return () => observer.disconnect();
    }, [ref]);
    return hidden || outOfView;
}

type IntroAction = { event: IntroEvent; reduced: boolean };

export type LineMapProps = {
    dir: string;
    snapshot: MissionSnapshot;
    ciBranches?: CiBranch[];
    // The branch the local CI runs on right now, if any.
    ciRunning?: string;
    // The release under way, if any: the terminus shows the number a public one carries.
    session?: ReleaseSession;
    full?: boolean;
    onFullSize?: () => void;
    // The panel whose command panel options apply (FR-SHELL-049): its window over the project's, its branch filter.
    blockId?: string;
    // Off draws the map as reduced motion does.
    animation?: boolean;
    branchFilter?: unknown;
    // The project's name, for the setup the next version opens; the folder's name when absent.
    projectName?: string;
};

// The same value as last render when its key did not change: every snapshot event decodes new objects, and the map
// should only be rebuilt when what it draws changed.
function useStable<T>(value: T, key: string): T {
    const last = useRef<{ key: string; value: T }>(null);
    if (last.current == null || last.current.key !== key) {
        last.current = { key, value };
    }
    return last.current.value;
}

export function LineMap({
    dir,
    snapshot,
    ciBranches,
    ciRunning,
    session,
    full = false,
    onFullSize,
    blockId,
    animation = true,
    branchFilter,
    projectName,
}: LineMapProps) {
    const t = useT();
    const [setupError, setSetupError] = useState<string>(null);
    // The model and its layout carry words: they are built again in a new interface language.
    const locale = useLocale();
    const [days, setDays] = useLineMapDays(dir, full, blockId);
    const box = useRef<HTMLDivElement>(null);
    const inner = useInnerSize(box);
    const [hover, setHover] = useState<{ item: MapItem; anchor: Element }>(null);
    const hideTimer = useRef<number>(null);
    const reduced = useAtomValue(atoms.prefersReducedMotionAtom) || animation === false;
    const paused = usePaused(box);
    const [intro, dispatchIntro] = useReducer(
        (state: ReturnType<typeof initialIntro>, action: IntroAction) => introStep(state, action.event, action.reduced),
        reduced,
        initialIntro
    );
    const git = useStable(snapshot?.git, gitFingerprint(snapshot?.git));
    const releaseLine = useStable(snapshot?.line, lineFingerprint(snapshot?.line));
    const proposals = useStable(snapshot?.nextrelease, JSON.stringify(snapshot?.nextrelease ?? null));
    const prs = useStable(snapshot?.github?.prs, prsFingerprint(snapshot?.github?.prs));
    const releases = useStable(
        snapshot?.github?.releases,
        (snapshot?.github?.releases ?? []).map((r) => `${r.tagName}:${r.isDraft}`).join(",")
    );
    const ci = useStable(ciBranches, (ciBranches ?? []).map((b) => `${b.name}:${b.verdict}`).join(","));
    const release = useStable(session, session ? `${session.channel}:${session.version}:${session.tag}` : "");
    const milestones = useStable(
        snapshot?.github?.milestones,
        (snapshot?.github?.milestones ?? []).map((m) => `${m?.number}:${m?.title}:${m?.due_on ?? ""}`).join(",")
    );
    // "now" follows each new read of the project, not the clock: the map holds still between refreshes.
    const now = useMemo(() => Date.now(), [git, days]);
    const fetched = useLocalBuilds(dir, gitFingerprint(git));
    const builds = useStable(
        fetched,
        (fetched ?? []).map((b) => `${b.id}:${b.manifest.commit}:${b.manifest.builtAt}`).join(",")
    );
    const model = useMemo(() => {
        if (!git) {
            return null;
        }
        const built = buildLineMap({
            git,
            prs,
            ciBranches: ci,
            releases,
            session: release,
            milestones,
            builds,
            line: releaseLine,
            nextrelease: proposals,
            now,
            days,
        });
        return { ...built, branches: filterBranches(built.branches, branchFilter) };
    }, [git, releaseLine, proposals, prs, releases, ci, release, milestones, builds, now, days, branchFilter, locale]);
    // A detail opened on a mark the new data no longer has would float detached, with old figures.
    useEffect(() => setHover(null), [model]);
    useEffect(
        () => () => {
            if (hideTimer.current != null) {
                window.clearTimeout(hideTimer.current);
            }
        },
        []
    );
    const labelWidth = model
        ? labelColumnWidth([
              model.trunk,
              ...(model.release && model.release !== model.trunk ? [model.release] : []),
              ...(model.line ? [rcLaneName(model.line)] : []),
          ])
        : 0;
    const plotWidth = inner.width - labelWidth;
    // Full size, the map fits the pane's height (rows of 16 to 28 px); in the overview it keeps its natural height.
    const fitHeight = full ? inner.height : undefined;
    const geo = useMemo(
        () =>
            model && plotWidth > 0
                ? layoutLineMap(model, { width: plotWidth, full, left: PlotLeft, height: fitHeight })
                : null,
        [model, plotWidth, full, fitHeight]
    );
    const trunkCi = (ciBranches ?? []).find((b) => b.name === git?.trunk)?.verdict;
    useEffect(() => {
        if (reduced) {
            dispatchIntro({ event: "reduce", reduced });
        }
    }, [reduced]);
    const onAnimationEnd = useCallback(
        (e: React.AnimationEvent<HTMLDivElement>) => {
            if (e.animationName === "lm-clock") {
                dispatchIntro({ event: "end", reduced });
            }
        },
        [reduced]
    );

    // A map wider than its pane opens on "now": the recent part is what one looks for first. Only a new width or
    // window scrolls back; a refresh leaves the user where they scrolled.
    const geoWidth = geo?.width;
    useLayoutEffect(() => {
        const el = box.current;
        if (el == null || geoWidth == null) {
            return;
        }
        el.scrollLeft = el.scrollWidth;
    }, [geoWidth, days]);

    const keep = useCallback(() => {
        if (hideTimer.current != null) {
            window.clearTimeout(hideTimer.current);
            hideTimer.current = null;
        }
    }, []);
    const hideSoon = useCallback(() => {
        keep();
        hideTimer.current = window.setTimeout(() => setHover(null), HideDelay);
    }, [keep]);
    const show = useCallback(
        (item: MapItem, anchor: Element) => {
            keep();
            setHover({ item, anchor });
        },
        [keep]
    );

    const canSetUp = model != null && !!dir && canSetUpRelease(model.terminus, release);
    // Stable while the model is: hovering re-renders the frame and the detail, never the map itself.
    const hit = useCallback(
        (item: MapItem): React.SVGProps<SVGGElement> => {
            const url = model ? itemUrl(item, model) : null;
            const setup = canSetUp && item.kind === "terminus";
            const open = () => {
                if (setup) {
                    setSetupError(null);
                    openSetupTab(dir, projectName, undefined, setSetupError);
                    return;
                }
                if (!url) {
                    return;
                }
                fireAndForget(() => openWebLink(url));
            };
            return {
                tabIndex: 0,
                role: url ? "link" : "button",
                "aria-label": model ? itemLabel(item, model, setup) : undefined,
                className: cn("lm-hit", (url || setup) && "cursor-pointer", setup && "lm-hit-act"),
                onPointerEnter: (e: React.PointerEvent<SVGGElement>) => show(item, e.currentTarget),
                onPointerLeave: hideSoon,
                onFocus: (e: React.FocusEvent<SVGGElement>) => show(item, e.currentTarget),
                onBlur: hideSoon,
                onClick: open,
                onKeyDown: (e: React.KeyboardEvent<SVGGElement>) => {
                    if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        open();
                    }
                    if (e.key === "Escape") {
                        setHover(null);
                    }
                },
            };
        },
        [model, show, hideSoon, canSetUp, dir, projectName]
    );

    const choices = full ? FullLineMapDayChoices : LineMapDayChoices;
    const wider = widerWindow(model, choices);
    return (
        <section
            className={cn("flex min-w-0 flex-col", full ? "h-full gap-1.5" : "gap-2")}
            aria-label={t("mc.lineMap.viewName")}
            data-testid="line-map"
        >
            <style>{Styles + MotionStyles}</style>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
                <span className="text-11 font-medium tracking-wide text-secondary uppercase">
                    {t("mc.lineMap.header", { days })}
                </span>
                <LegendButton />
                <span className="flex-1" />
                <WindowChoice days={days} choices={choices} onChange={setDays} />
                <ReplayButton reduced={reduced} onReplay={() => dispatchIntro({ event: "replay", reduced })} />
                {onFullSize ? (
                    <MoltenButton
                        variant="secondary"
                        size="sm"
                        type="button"
                        onClick={onFullSize}
                        className="flex items-center gap-1.5 rounded-6"
                        data-tip={t(full ? "mc.lineMap.exitFullSizeTitle" : "mc.lineMap.fullSizeTitle")}
                        aria-pressed={full}
                        data-testid="line-map-fullsize"
                    >
                        <i
                            className={cn(
                                "fa fa-solid text-11",
                                full ? "fa-down-left-and-up-right-to-center" : "fa-up-right-and-down-left-from-center"
                            )}
                        />
                        {t(full ? "mc.lineMap.exitFullSize" : "mc.lineMap.fullSize")}
                    </MoltenButton>
                ) : null}
            </div>
            {model?.quiet ? (
                <QuietWindow
                    days={days}
                    lastActivity={model.lastActivity}
                    wider={wider}
                    onWiden={() => setDays(wider)}
                />
            ) : null}
            <div
                ref={box}
                className={cn(
                    "lm-frame overflow-x-auto overflow-y-hidden rounded-4 border border-border",
                    full && "min-h-0 flex-1 overflow-y-auto"
                )}
                style={full ? undefined : { minHeight: OverviewHeight }}
                data-testid="line-map-scroll"
                {...motionAttrs({ reduced, paused, intro: intro.phase })}
                onAnimationEnd={onAnimationEnd}
            >
                {geo && model ? (
                    <div className="flex w-max min-w-full">
                        <LineLabels model={model} geo={geo} width={labelWidth} />
                        <MapSvg
                            key={intro.run}
                            geo={geo}
                            model={model}
                            ciRunning={ciRunning}
                            hit={hit}
                            canSetUp={canSetUp}
                        />
                    </div>
                ) : (
                    <LoadingState
                        className={cn("w-full", full && "h-full")}
                        height={full ? undefined : OverviewHeight}
                    />
                )}
            </div>
            {hover && model ? (
                <MenuPopover
                    anchor={hover.anchor}
                    onClose={() => setHover(null)}
                    placement="top-start"
                    onPointerEnter={keep}
                    onPointerLeave={hideSoon}
                    className="flex w-80 flex-col gap-1 p-2.5 text-12"
                >
                    <Detail item={hover.item} model={model} trunkCi={trunkCi} setup={canSetUp} dir={dir} />
                </MenuPopover>
            ) : null}
            {setupError ? (
                <div className="text-11 text-danger" data-testid="line-map-setup-error">
                    {setupError}
                </div>
            ) : null}
        </section>
    );
}

type HitProps = (item: MapItem) => React.SVGProps<SVGGElement>;

function StationMark({ g, hit, geo }: { g: GeometryStation; hit: HitProps; geo: LineMapGeometry }) {
    const s = g.station;
    return (
        <g {...hit({ kind: "station", station: s })} data-kind={s.kind} data-testid={`line-map-station-${s.name}`}>
            <circle className="lm-hitdot" cx={g.x} cy={g.y} r={g.r + 6} />
            <circle className="lm-focus" cx={g.x} cy={g.y} r={g.r + 4} />
            <circle
                className={cn("lm-st", s.kind === "public" && "lm-st-public")}
                cx={g.x}
                cy={g.y}
                r={g.r}
                style={delayStyle(introDelay(geo, "station", g.x))}
            />
            {g.label?.flat ? (
                <text
                    className={cn("lm-stlabel", s.latest && "lm-stlabel-latest")}
                    x={g.label.x}
                    y={g.label.y}
                    textAnchor="middle"
                    style={delayStyle(introDelay(geo, "label", g.x))}
                >
                    {g.label.name}
                </text>
            ) : g.label ? (
                <text
                    className={cn("lm-stlabel", s.latest && "lm-stlabel-latest")}
                    transform={`translate(${g.label.x} ${g.label.y}) rotate(-55)`}
                    style={delayStyle(introDelay(geo, "label", g.x))}
                >
                    {g.label.name}
                    <tspan className="lm-stdate" x="0" dy="12">
                        {g.label.date}
                    </tspan>
                </text>
            ) : null}
        </g>
    );
}

// A branch's start in the load sequence, from where it leaves develop.
function branchDelay(geo: LineMapGeometry, g: GeometryBranch): number {
    return introDelay(geo, g.branch.state === "open" ? "open" : "branch", g.x1);
}

function BuildMark({ g, hit, geo }: { g: GeometryBuild; hit: HitProps; geo: LineMapGeometry }) {
    const m = g.marker;
    return (
        <g {...hit({ kind: "build", marker: m })} data-place={m.place} data-testid={`line-map-build-${m.flavor}`}>
            <g className="lm-wrap" style={delayStyle(introDelay(geo, "station", g.x + g.w / 2))}>
                {g.tick ? (
                    <line className="lm-build-tick" x1={g.tick.x} x2={g.tick.x} y1={g.tick.y1} y2={g.tick.y2} />
                ) : null}
                <rect className="lm-focus" x={g.x - 2} y={g.y - 2} width={g.w + 4} height={g.h + 4} rx={g.h / 2 + 2} />
                <rect
                    className={cn("lm-build-pill", g.chip && "lm-build-chip")}
                    x={g.x}
                    y={g.y}
                    width={g.w}
                    height={g.h}
                    rx={g.h / 2}
                />
                <text className="lm-build-text" x={g.x + g.w / 2} y={g.y + g.h / 2 + 3.5} textAnchor="middle">
                    {g.text}
                </text>
            </g>
        </g>
    );
}

function BranchMark({ g, hit, geo }: { g: GeometryBranch; hit: HitProps; geo: LineMapGeometry }) {
    const b = g.branch;
    const open = b.state === "open";
    const guess = !b.forkKnown && !open;
    const start = branchDelay(geo, g);
    return (
        <g {...hit({ kind: "branch", g })} data-state={b.state} data-testid={`line-map-branch-${b.name}`}>
            <path className="lm-hitline" d={g.path} />
            {/* pathLength lets the load sequence draw a solid branch; a dashed one keeps its dashes in pixels. */}
            <path
                className={cn(open ? "lm-br-open" : "lm-br", guess && "lm-br-guess")}
                d={g.path}
                pathLength={guess ? undefined : 1}
                style={delayStyle(start)}
            />
            {g.tip ? (
                <g className="lm-wrap" style={delayStyle(start + 0.7)}>
                    <circle className="lm-tip" cx={g.tip.x} cy={g.tip.y} r={5} />
                </g>
            ) : null}
        </g>
    );
}

// A fix's state in the heat scale's shapes: a filled dot when carried, an arc when its carry is on its way, a haloed dot
// when it waits.
function HeatMark({ state, x, y }: { state: GeometryFix["fix"]["state"]; x: number; y: number }) {
    const mark = fixMark(state);
    return (
        <>
            {mark === "waiting" ? <circle className="lm-mk-halo" cx={x} cy={y} r={6.5} /> : null}
            <circle className={`lm-mk-${mark}`} cx={x} cy={y} r={mark === "running" ? 3.5 : 4} />
        </>
    );
}

function FixMark({ g, hit, geo }: { g: GeometryFix; hit: HitProps; geo: LineMapGeometry }) {
    const f = g.fix;
    return (
        <g {...hit({ kind: "fix", g })} data-state={f.state} data-testid={`line-map-fix-${fixLabel(f)}`}>
            <rect className="lm-hitdot" x={g.x - 10} y={g.y - 16} width={20} height={44} />
            <g className="lm-wrap" style={delayStyle(introDelay(geo, "station", g.x))}>
                <line className="lm-fix" x1={g.x} x2={g.x} y1={g.y - 8} y2={g.y + 8} />
                {g.label ? (
                    <text className="lm-fixlabel" x={g.label.x} y={g.label.y} textAnchor="middle">
                        {g.label.text}
                    </text>
                ) : null}
                <HeatMark state={f.state} x={g.mark.x} y={g.mark.y} />
            </g>
        </g>
    );
}

function LineStationMark({ g, hit, geo }: { g: GeometryLineStation; hit: HitProps; geo: LineMapGeometry }) {
    const s = g.station;
    return (
        <g {...hit({ kind: "linestation", station: s })} data-kind="rc" data-testid={`line-map-station-${s.name}`}>
            <circle className="lm-hitdot" cx={g.x} cy={g.y} r={g.r + 6} />
            <circle className="lm-focus" cx={g.x} cy={g.y} r={g.r + 4} />
            <circle className="lm-st" cx={g.x} cy={g.y} r={g.r} style={delayStyle(introDelay(geo, "station", g.x))} />
            {g.label ? (
                <text
                    className="lm-stlabel"
                    x={g.label.x}
                    y={g.label.y}
                    textAnchor="middle"
                    style={delayStyle(introDelay(geo, "label", g.x))}
                >
                    {g.label.name}
                </text>
            ) : null}
        </g>
    );
}

// The release line's lane (FR-REL-010): forked from develop at the freeze commit, a tick for each fix it took, a station for
// each candidate cut on it. Closed, it comes back into develop like a merged branch.
function RcLane({ g, hit, geo }: { g: GeometryLine; hit: HitProps; geo: LineMapGeometry }) {
    const start = introDelay(geo, "branch", g.x1);
    return (
        <g data-testid="line-map-rc" data-state={g.line.closed ? "closed" : "open"}>
            <g {...hit({ kind: "rc", g })} data-testid={`line-map-lane-${g.line.name}`}>
                <path className="lm-hitline" d={g.path} />
                <path className="lm-rcl" d={g.path} pathLength={1} style={delayStyle(start)} />
            </g>
            {g.label ? (
                <text className="lm-brlabel" x={g.label.x} y={g.label.y}>
                    {g.label.text}
                </text>
            ) : null}
            {g.fixes.map((f) => (
                <FixMark key={f.fix.key} g={f} hit={hit} geo={geo} />
            ))}
            {g.stations.map((s) => (
                <LineStationMark key={s.station.name} g={s} hit={hit} geo={geo} />
            ))}
            {g.head ? <circle className="lm-rchead" cx={g.head.x} cy={g.head.y} r={4.5} /> : null}
        </g>
    );
}

// Where the lane meets develop, and the carries of its fixes to develop: a thin dashed link from the tick down to where the
// fix landed, or is on its way. Over develop's line, so that the dots are seen.
function RcJoins({ g, geo }: { g: GeometryLine; geo: LineMapGeometry }) {
    const start = introDelay(geo, "branch", g.x1);
    return (
        <g className="pointer-events-none" data-testid="line-map-carries">
            {g.fork ? (
                <circle className="lm-fork" cx={g.fork.x} cy={g.fork.y} r={4.5} style={delayStyle(start)} />
            ) : null}
            {g.merge ? (
                <circle className="lm-merge" cx={g.merge.x} cy={g.merge.y} r={4} style={delayStyle(start + 0.55)} />
            ) : null}
            {g.forkLabel ? (
                <text className="lm-freeze" x={g.forkLabel.x} y={g.forkLabel.y} textAnchor="middle">
                    {g.forkLabel.text}
                </text>
            ) : null}
            {g.fixes.map((f) =>
                f.carry ? (
                    <g key={`k-${f.fix.key}`} className="lm-wrap" style={delayStyle(introDelay(geo, "station", f.x))}>
                        <path className={f.carry.open ? "lm-carry-open" : "lm-carry"} d={f.carry.path} />
                        {f.carry.open ? (
                            <circle className="lm-mk-running" cx={f.carry.end.x} cy={f.carry.end.y} r={4.5} />
                        ) : (
                            <circle className="lm-landed" cx={f.carry.end.x} cy={f.carry.end.y} r={4} />
                        )}
                    </g>
                ) : null
            )}
        </g>
    );
}

// The running CI as a static badge by develop's head: under reduced motion the glints cannot say it (AC6).
function CiBadge({ geo }: { geo: LineMapGeometry }) {
    const t = useT();
    // "CI running" at 10 px monospace, after the dot, with room on both sides.
    const w = 90;
    const h = 18;
    const x = geo.head.x - 14 - w;
    const y = geo.head.y - 30;
    return (
        <g className="lm-cibadge" data-testid="line-map-ci-badge">
            <rect x={x} y={y} width={w} height={h} rx={h / 2} />
            <circle cx={x + 10} cy={y + h / 2} r={3} />
            <text x={x + 18} y={y + h / 2 + 3.5}>
                {t("mc.lineMap.ciRunning")}
            </text>
        </g>
    );
}

export const MapSvg = memo(function MapSvg({
    geo,
    model,
    ciRunning,
    hit,
    canSetUp,
}: {
    geo: LineMapGeometry;
    model: LineMapModel;
    ciRunning: string;
    hit: HitProps;
    canSetUp: boolean;
}) {
    const trunkCi = ciRunning && ciRunning === model.trunk ? "running" : "idle";
    const dev = `M ${geo.develop.x1} ${geo.develop.y} L ${geo.develop.x2} ${geo.develop.y}`;
    const main = `M ${geo.main.x1} ${geo.main.y} L ${geo.main.x2} ${geo.main.y}`;
    const at = (x: number) => delayStyle(introDelay(geo, "line", x));
    return (
        <div className="lm-plot" style={{ width: geo.width, height: geo.height }} data-ci={trunkCi}>
            <svg
                className="lm-svg"
                width={geo.width}
                height={geo.height}
                viewBox={`0 0 ${geo.width} ${geo.height}`}
                role="group"
                aria-label={translate("mc.lineMap.svgLabel", { days: model.days })}
                data-ci={trunkCi}
                data-setup={canSetUp ? "on" : "off"}
                data-single={geo.single ? "true" : undefined}
            >
                {/* Times the load sequence: its end tells the map the sequence played. */}
                <rect className="lm-clock" width={0} height={0} />
                {geo.unread ? (
                    <g data-testid="line-map-unread">
                        <rect
                            className="lm-unread"
                            x={geo.unread.x1}
                            y={geo.tickTop}
                            width={Math.max(0, geo.unread.x2 - geo.unread.x1)}
                            height={geo.tickBottom - geo.tickTop}
                        />
                        <text className="lm-ticktxt" x={geo.unread.x1 + 6} y={geo.tickTop + 12}>
                            {geo.unread.label}
                        </text>
                    </g>
                ) : null}
                {geo.ticks.map((t) => (
                    <g key={`${t.x}-${t.label}`}>
                        <line className="lm-tick" x1={t.x} x2={t.x} y1={geo.tickTop} y2={geo.tickBottom} />
                        <text
                            className={cn("lm-ticktxt", t.now && "lm-ticktxt-now")}
                            x={t.labelX}
                            y={geo.height - 6}
                            textAnchor="middle"
                        >
                            {t.label}
                        </text>
                    </g>
                ))}

                {geo.single ? null : <path className="lm-main" d={main} pathLength={1} />}
                <g className="lm-wrap" style={delayStyle(IntroRoute)}>
                    {geo.future ? <path className="lm-future" d={geo.future} /> : null}
                    <path className="lm-route lm-route-base" d={geo.route} />
                    {RouteEchoes.map((k) => (
                        <path key={k} className={`lm-route lm-route-echo lm-route-echo-${k}`} d={geo.route} />
                    ))}
                </g>

                {geo.stations.map((g) =>
                    g.connector ? (
                        <path
                            key={`c-${g.station.name}`}
                            className="lm-rc"
                            d={g.connector}
                            pathLength={1}
                            style={at(g.source?.x ?? g.x)}
                        />
                    ) : null
                )}
                {geo.branches.map((g) => (
                    <BranchMark key={g.branch.id} g={g} hit={hit} geo={geo} />
                ))}
                {/* Labels above every branch: a deeper lane's curve passes through the lanes above it. */}
                <g className="pointer-events-none">
                    {geo.branches.map((g) =>
                        g.label ? (
                            <text
                                key={`l-${g.branch.id}`}
                                className={g.branch.state === "open" ? "lm-livelabel" : "lm-brlabel"}
                                x={g.label.x}
                                y={g.label.y}
                                style={delayStyle(branchDelay(geo, g) + 0.5)}
                            >
                                {g.label.text}
                            </text>
                        ) : null
                    )}
                </g>

                {geo.rc ? <RcLane g={geo.rc} hit={hit} geo={geo} /> : null}

                <path className="lm-dev" d={dev} pathLength={1} />
                {/* The glints: light flowing along the lines, spaced in pixels so they keep their spacing and speed at
                every width; not a vehicle (FR-MC-023 rules out a train). */}

                {/* The work that landed on develop answers the pointer only: hundreds of marks in the tab order would
                bury the stations and branches a keyboard user is after. */}
                <g data-testid="line-map-landed" data-mode={geo.landed.mode}>
                    {geo.landed.marks.map((m) => (
                        <g
                            key={`${m.at}-${m.commits[0].sha}`}
                            {...hit(
                                geo.landed.mode === "commits"
                                    ? { kind: "commit", commit: m.commits[0] }
                                    : { kind: "day", day: m.at, commits: m.commits }
                            )}
                            tabIndex={-1}
                        >
                            <rect
                                className="lm-hitdot"
                                x={m.x - Math.max(4, m.w)}
                                y={m.y - 10}
                                width={Math.max(8, m.w * 2)}
                                height={20}
                            />
                            <rect
                                className="lm-landed"
                                x={m.x - m.w / 2}
                                y={m.y - m.h / 2}
                                width={m.w}
                                height={m.h}
                                rx={Math.min(1.5, m.w / 2)}
                                style={at(m.x)}
                            />
                        </g>
                    ))}
                </g>
                {geo.branches.map((g) =>
                    g.merge ? (
                        <circle
                            key={`m-${g.branch.id}`}
                            className="lm-merge"
                            cx={g.merge.x}
                            cy={g.merge.y}
                            r={3.5}
                            style={delayStyle(branchDelay(geo, g) + 0.55)}
                        />
                    ) : null
                )}
                {geo.landings.map((p, i) => (
                    <circle key={`h-${i}`} className="lm-merge" cx={p.x} cy={p.y} r={2.5} style={at(p.x)} />
                ))}
                {geo.rc ? <RcJoins g={geo.rc} geo={geo} /> : null}
                {geo.hidden ? (
                    <g {...hit({ kind: "hidden", branches: geo.hidden.branches })} data-testid="line-map-hidden">
                        <text
                            className="lm-livelabel"
                            x={geo.hidden.x}
                            y={geo.hidden.y}
                            style={delayStyle(introDelay(geo, "open", geo.hidden.x) + 0.5)}
                        >
                            {geo.hidden.text}
                        </text>
                    </g>
                ) : null}
                {geo.stations.map((g) =>
                    g.source ? (
                        <circle
                            key={`f-${g.station.name}`}
                            className="lm-fork"
                            cx={g.source.x}
                            cy={g.source.y}
                            r={3}
                            style={at(g.source.x)}
                        />
                    ) : null
                )}

                {geo.earlier ? (
                    <g {...hit({ kind: "earlier" })} data-testid="line-map-earlier">
                        <g className="lm-wrap" style={delayStyle(introDelay(geo, "station", geo.earlier.x))}>
                            <circle className="lm-hitdot" cx={geo.earlier.x} cy={geo.earlier.y} r={12} />
                            <circle className="lm-focus" cx={geo.earlier.x} cy={geo.earlier.y} r={10} />
                            <circle className="lm-earlier" cx={geo.earlier.x} cy={geo.earlier.y} r={6} />
                            <text
                                className="lm-stdate"
                                transform={
                                    geo.earlier.label.flat
                                        ? `translate(${geo.earlier.label.x} ${geo.earlier.label.y})`
                                        : `translate(${geo.earlier.label.x} ${geo.earlier.label.y}) rotate(-55)`
                                }
                            >
                                {geo.earlier.label.text}
                            </text>
                        </g>
                    </g>
                ) : null}
                {geo.stations.map((g) => (
                    <StationMark key={g.station.name} g={g} hit={hit} geo={geo} />
                ))}
                {geo.builds.map((g) => (
                    <BuildMark key={g.marker.key} g={g} hit={hit} geo={geo} />
                ))}

                <g className="lm-pulse lm-wrap" style={delayStyle(IntroPulse)} aria-hidden="true">
                    {PulseRings.map((ring, k) => (
                        <circle
                            key={ring.r}
                            className="lm-ring"
                            cx={geo.head.x}
                            cy={geo.head.y}
                            r={ring.r}
                            strokeOpacity={ring.opacity}
                            style={{ ["--lm-k" as string]: k } as React.CSSProperties}
                        />
                    ))}
                </g>
                <g {...hit({ kind: "head" })} data-testid="line-map-head">
                    <circle className="lm-focus" cx={geo.head.x} cy={geo.head.y} r={13} />
                    <circle className="lm-head" cx={geo.head.x} cy={geo.head.y} r={9} style={delayStyle(IntroHead)} />
                </g>
                {trunkCi === "running" ? <CiBadge geo={geo} /> : null}

                <g {...hit({ kind: "terminus" })} data-testid="line-map-terminus">
                    <circle className="lm-focus" cx={geo.terminus.x} cy={geo.terminus.y} r={geo.terminus.r + 4} />
                    <circle
                        className="lm-term"
                        cx={geo.terminus.x}
                        cy={geo.terminus.y}
                        r={geo.terminus.r}
                        style={delayStyle(IntroTerminus)}
                    />
                    <g className="lm-wrap" style={delayStyle(IntroTerminusText)}>
                        <circle className="lm-termcore" cx={geo.terminus.x} cy={geo.terminus.y} r={7} />
                        <text className="lm-termtxt" x={geo.terminus.textX} y={geo.terminus.y - 4}>
                            {geo.terminus.title}
                        </text>
                        <text className="lm-termsub" x={geo.terminus.textX} y={geo.terminus.y + 13}>
                            {geo.terminus.sub}
                        </text>
                        <text
                            className={cn("lm-termstatus", geo.terminus.urgent && "lm-urgent")}
                            x={geo.terminus.textX}
                            y={geo.terminus.y + 28}
                        >
                            {geo.terminus.status}
                        </text>
                    </g>
                </g>
            </svg>
            {/* The glints: light flowing along the lines, spaced in pixels so they keep their spacing and speed at
                every width; not a vehicle (FR-MC-023 rules out a train). HTML over the SVG, so their stepped
                transform stays on the compositor. */}
            <div className="lm-flows" style={delayStyle(IntroGlints)} aria-hidden="true">
                {geo.single ? null : <Glints line={geo.main} thickness={4} kind="main" />}
                <Glints line={geo.develop} thickness={6} kind="dev" />
            </div>
        </div>
    );
});
MapSvg.displayName = "MapSvg";

function Glints({
    line,
    thickness,
    kind,
}: {
    line: { x1: number; x2: number; y: number };
    thickness: number;
    kind: "dev" | "main";
}) {
    return (
        <div
            className={`lm-glints lm-glints-${kind}`}
            style={{
                left: line.x1,
                top: line.y - thickness / 2,
                width: Math.max(0, line.x2 - line.x1),
                height: thickness,
            }}
        >
            <div className="lm-glint-band" />
        </div>
    );
}
