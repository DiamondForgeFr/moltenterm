// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The line map in pixels (FR-MC-022, DS-MC-014), from the model of line-map-model.ts: time runs left to right over
// the window up to "now", then a short future holds the route to the next public release. main is the top line,
// develop the one below; branches hang under develop in lanes; stations sit on main with their labels slanted above
// it. An open release line takes a lane of its own between main and develop (FR-REL-010). Pure and tested: the
// component only draws what this returns.

import { t } from "../i18n/i18n";
import { when } from "../time-format";
import { BuildMarker } from "./line-map-builds";
import {
    LineMapBranch,
    LineMapCommit,
    LineMapFix,
    LineMapLine,
    LineMapLineStation,
    LineMapModel,
    LineMapStation,
} from "./line-map-model";
import { fixLabel } from "./release-line-model";

const Day = 86_400_000;

// Room left of the window for the line names, when the plot draws them itself.
const DefaultLeft = 84;
// main sits this far above develop; lanes start below develop and follow each other.
const LineGap = 130;
const FirstLaneGap = 80;
const LaneGap = 40;
// The horizontal room a branch's curve takes to leave or rejoin develop.
const Curve = 26;
const MinBranchWidth = 20;
// Station spacing on main, and between two labels: two slanted lines (tag, date) need about 28 px across their
// slant, which is 28 / sin(55°) ≈ 34 px along main.
export const StationGap = 34;
export const LabelGap = 34;
// Labels are slanted by this angle (degrees, upward to the right).
export const LabelAngle = 55;
const LabelSin = Math.sin((LabelAngle * Math.PI) / 180);
// The terminus is this far right of now.
const TerminusGap = 110;
const TerminusRadius = 16;
// Ticks keep at least this much room between them.
const MinTickSpacing = 120;
const TickSteps = [1, 2, 7, 14, 30, 60, 90];
// Character widths of the map's monospace text, at 11 px (stations) and 10 px (branches, dates).
const Char11 = 6.6;
const Char10 = 6.0;
const MaxStationLabel = 18;
// The terminus's interface type (IBM Plex Sans), measured in the app with room to spare: the SVG lets text overflow,
// and an underestimate makes the map scroll for a few pixels.
const SansBold20 = 13;
const Sans12 = 7.4;
const Sans11 = 6.8;

export const OverviewMinWidth = 800;
export const FullPxPerDay = 28;
export const OverviewMaxLanes = 5;
export const FullMaxLanes = 12;

// Fitted to a height (FR-SHELL-057, DS-SHELL-099): one row (a lane, the room under the last one) between 16 and 28 px;
// main sits two rows and a bit above develop, the first lane two rows under it; the dates take the bottom.
export const MinRow = 16;
export const MaxRow = 28;
const FittedLineExtra = 4;
const FittedBottom = 30;
// Above main when the slanted labels do not fit: one flat line of tag names.
const FlatLabelRoom = 26;
// With no main line, the builds' pills stand above develop and need this much.
const FlatSingleRoom = 36;
// Above main with no tag written: room for the station rings and the terminus's title.
const TightTop = 20;

export type LineMapGeometryOptions = {
    // The width the pane gives; the map keeps its minimum and scrolls beyond.
    width: number;
    full?: boolean;
    // The room left of the window. The component draws the line names in a column of its own, outside the plot, so it
    // passes a small one; without it, the plot keeps room for names drawn inside it.
    left?: number;
    // The height the pane gives: rows shrink between MaxRow and MinRow to fit it, and the plot fills it. Without it the
    // map keeps its natural spacing (the overview, which scrolls with its page).
    height?: number;
};

// The release line's lane (FR-REL-010) stands between main and develop: it takes this much more room, or two more rows when
// the map is fitted to a height.
const RcRoom = 48;
// A fix's tick: its state mark and the start of its carry link hang this far under the lane.
const FixMarkDy = 17;
const FixCarryDy = 23;
// Ticks and stations of the lane keep this far apart, and a label this far from the next label.
const RcItemGap = 30;
const RcLabelGap = 56;
const RcStationRadius = 6;

export type LineMapVertical = {
    mainY: number;
    lineGap: number;
    // main to the release line's lane; null without one.
    rcOffset: number;
    firstLaneGap: number;
    laneGap: number;
    // Station labels slanted (tag and date) or flat (tag only, one line above main).
    slanted: boolean;
    // False in the shortest panes: no tag is written, the stations keep their detail on hover.
    stationLabels: boolean;
    // A merged branch's label under its lane.
    mergedDy: number;
    // The row pitch when fitted to a height; null for the natural spacing.
    row: number;
};

// How the map stands vertically: natural, or fitted to the pane's height with rows between MinRow and MaxRow.
export function lineMapVertical(o: {
    height?: number;
    single: boolean;
    slantRoom: number;
    rows: number;
    // A release line's lane between main and develop.
    line?: boolean;
}): LineMapVertical {
    const lane = o.line && !o.single;
    if (!(o.height > 0)) {
        const gap = LineGap + (lane ? RcRoom : 0);
        return {
            mainY: o.slantRoom,
            lineGap: gap,
            rcOffset: lane ? Math.round(gap * 0.45) : null,
            firstLaneGap: FirstLaneGap,
            laneGap: LaneGap,
            slanted: true,
            stationLabels: true,
            mergedDy: 18,
            row: null,
        };
    }
    // Rows: two and a bit between main and develop (two more with a release line's lane), two to the first lane, one per
    // further lane, one under the last.
    const units = (o.single ? 0 : 2) + (lane ? 2 : 0) + (o.rows > 0 ? o.rows + 1 : 0) + 1;
    const fixed = FittedBottom + (o.single ? 0 : FittedLineExtra);
    const rowFor = (top: number) => (o.height - top - fixed) / units;
    const slanted = rowFor(o.slantRoom) >= MinRow;
    const flatTop = o.single ? FlatSingleRoom : FlatLabelRoom;
    // Shorter still, the tags give their line up: main and develop stay in view, a station shows its tag on hover.
    const stationLabels = slanted || rowFor(flatTop) >= MinRow || o.single;
    const top = slanted ? o.slantRoom : stationLabels ? flatTop : TightTop;
    const row = Math.floor(Math.min(MaxRow, Math.max(MinRow, rowFor(top))));
    const lineGap = (lane ? 4 : 2) * row + FittedLineExtra;
    return {
        mainY: Math.round(top),
        lineGap,
        rcOffset: lane ? Math.round(lineGap / 2) : null,
        firstLaneGap: 2 * row,
        laneGap: row,
        slanted,
        stationLabels,
        mergedDy: Math.min(18, Math.round(row * 0.75)),
        row,
    };
}

export type Point = { x: number; y: number };

export type GeometryBranch = {
    branch: LineMapBranch;
    path: string;
    lane: number;
    laneY: number;
    x1: number;
    x2: number;
    // Entered from the left edge: it left develop before the window.
    clipped: boolean;
    label: { x: number; y: number; text: string };
    merge: Point;
    tip: Point;
};

export type GeometryStation = {
    station: LineMapStation;
    x: number;
    y: number;
    r: number;
    label: { x: number; y: number; name: string; date: string; flat?: boolean };
    connector: string;
    source: Point;
};

// A fix on the release line's lane: its tick, its ticket above, the mark of its carry below, and the link down to where it
// landed on develop (or is on its way) when a carry pull request exists.
export type GeometryFix = {
    fix: LineMapFix;
    x: number;
    y: number;
    label: { x: number; y: number; text: string };
    mark: Point;
    carry: { path: string; end: Point; open: boolean };
};

export type GeometryLineStation = {
    station: LineMapLineStation;
    x: number;
    y: number;
    r: number;
    label: { x: number; y: number; name: string };
};

// The release line's lane: forked from develop at the freeze commit and running to now, or, once closed, back into develop
// like a merged branch.
export type GeometryLine = {
    line: LineMapLine;
    y: number;
    path: string;
    // It left develop before the window: no fork, the lane enters from the left edge.
    clipped: boolean;
    x1: number;
    x2: number;
    fork: Point;
    forkLabel: { x: number; y: number; text: string };
    // Open: the lane's head at now. Closed: where it rejoined develop.
    head: Point;
    merge: Point;
    // The closed lane's name, above its start.
    label: { x: number; y: number; text: string };
    fixes: GeometryFix[];
    stations: GeometryLineStation[];
};

// A local build's pill: at its commit on a line (a thin tick down to it), or, when the commit is out of the window, a
// chip at the left edge.
export type GeometryBuild = {
    marker: BuildMarker;
    chip: boolean;
    text: string;
    x: number;
    y: number;
    w: number;
    h: number;
    // The tick from the pill to the line it sits on; null for a chip, which sits on no line.
    tick: { x: number; y1: number; y2: number };
};

export type LandedMark = {
    x: number;
    y: number;
    w: number;
    h: number;
    // The day's start in days mode, the commit's time in commits mode.
    at: number;
    commits: LineMapCommit[];
};

// One tick per commit while they keep this much room on average; past it, one mark per day, its height growing with
// the day's count (square root, so one busy day does not flatten the others).
const MinPxPerCommit = 6;
const TickHeight = 10;
const DayMarkMin = 6;
const DayMarkMax = 18;

export function landedMarks(
    commits: readonly LineMapCommit[],
    xOf: (t: number) => number,
    pxPerDay: number,
    plotWidth: number,
    y: number
): { mode: "commits" | "days"; marks: LandedMark[] } {
    if (commits.length * MinPxPerCommit <= plotWidth) {
        return {
            mode: "commits",
            marks: commits.map((c) => ({ x: xOf(c.at), y, w: 1.5, h: TickHeight, at: c.at, commits: [c] })),
        };
    }
    const byDay = new Map<number, LineMapCommit[]>();
    for (const c of commits) {
        const day = new Date(c.at).setHours(0, 0, 0, 0);
        byDay.set(day, [...(byDay.get(day) ?? []), c]);
    }
    const busiest = Math.max(1, ...[...byDay.values()].map((list) => list.length));
    const w = Math.max(3, Math.min(14, pxPerDay * 0.6));
    const marks = [...byDay.entries()]
        .sort((a, b) => a[0] - b[0])
        .map(([day, list]) => ({
            x: xOf(day + Day / 2),
            y,
            w,
            h: DayMarkMin + (DayMarkMax - DayMarkMin) * Math.sqrt(list.length / busiest),
            at: day,
            commits: list,
        }));
    return { mode: "days", marks };
}

export type LineMapGeometry = {
    width: number;
    height: number;
    left: number;
    // The row pitch when fitted to a height, null at the natural spacing.
    row: number;
    nowX: number;
    mainY: number;
    devY: number;
    // The release line's lane between them; null without one.
    rc: GeometryLine;
    single: boolean;
    // labelX: where the date is centred, moved right of its tick when centring it would cut it at the plot's left edge.
    ticks: { x: number; label: string; now: boolean; labelX: number }[];
    tickTop: number;
    tickBottom: number;
    main: { x1: number; x2: number; y: number };
    develop: { x1: number; x2: number; y: number };
    future: string;
    route: string;
    branches: GeometryBranch[];
    lanes: number;
    // Branches past the lane cap: not drawn, counted; a merged one still marks where it landed on develop.
    // Merged branches past the lane cap keep a dot where they landed; open ones past it are counted, with their list.
    landings: Point[];
    hidden: { branches: LineMapBranch[]; text: string; x: number; y: number };
    stations: GeometryStation[];
    builds: GeometryBuild[];
    earlier: { x: number; y: number; count: number; label: { x: number; y: number; text: string; flat?: boolean } };
    // The work that landed on develop: one tick per commit, or one mark per day when the commits would crowd.
    landed: { mode: "commits" | "days"; marks: LandedMark[] };
    // The part of the window before the history read: shaded, with its date.
    unread: { x1: number; x2: number; label: string };
    head: Point;
    // urgent: the status is a due date that has come or passed, in the warning colour as the header's chip.
    terminus: Point & { r: number; title: string; sub: string; status: string; textX: number; urgent: boolean };
};

function truncate(text: string, max: number): string {
    return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

// The axis dates are 11px text: about this wide per character, generously, so the estimate never falls short.
const TickLabelCharWidth = 6.5;
const TickLabelMargin = 2;

function tickLabelHalfWidth(label: string): number {
    return (label.length * TickLabelCharWidth) / 2;
}

export function tickStep(pxPerDay: number): number {
    return TickSteps.find((s) => s * pxPerDay >= MinTickSpacing) ?? TickSteps[TickSteps.length - 1];
}

// The terminus reads "v<next> · public release", then where it stands: the Project header's chip (the due date, or
// "to decide", the bump level, "chosen"), with what waits for it when the number follows from the commits.
export function terminusText(model: LineMapModel): { title: string; sub: string; status: string } {
    const term = model.terminus;
    const title = term.tag ?? t("mc.lineMap.next");
    const sub = t("mc.lineMap.publicRelease");
    // The release leaves from the open line: the number is the line's, and what waits on develop is not its business.
    if (term.fromLine) {
        return { title, sub: term.chip || sub, status: t("mc.lineMap.fromLine", { version: term.fromLine }) };
    }
    if (term.noscheme) {
        return { title, sub, status: t("mc.lineMap.noVersionScheme") };
    }
    if (term.state === "nothing" || !term.tag) {
        return { title, sub, status: t("mc.lineMap.nothingToRelease") };
    }
    // A milestone's number has no chip before the first public release (no level) when its milestone has no due date: what
    // waits is then all there is to say (#3125).
    const counts = term.state === "derived" || (term.state === "planned" && term.waiting > 0);
    if (!counts && term.chip) {
        return { title, sub, status: term.chip };
    }
    const waiting =
        term.waiting === 0
            ? t("mc.lineMap.allOnMain")
            : term.waiting === 1
              ? t("mc.lineMap.oneWaiting")
              : t("mc.lineMap.waiting", { count: term.waiting });
    return { title, sub, status: term.chip ? `${term.chip} · ${waiting}` : waiting };
}

function labelHeight(name: string, date: string): number {
    const length = Math.max(name.length * Char11, date.length * Char10);
    return length * LabelSin + 14;
}

// Stations along main: each at its date, but never closer than the gap to the previous one; pushed back from the
// right edge as a whole when they overflow, and the gap shrinks when even that does not fit.
export function spreadStations(
    wanted: readonly number[],
    min: number,
    max: number,
    gap: number = StationGap
): number[] {
    const n = wanted.length;
    if (n === 0) {
        return [];
    }
    const g = n > 1 ? Math.min(gap, (max - min) / (n - 1)) : gap;
    const out = wanted.map((x) => Math.min(Math.max(x, min), max));
    for (let i = 1; i < n; i++) {
        out[i] = Math.max(out[i], out[i - 1] + g);
    }
    for (let i = n - 1; i >= 0; i--) {
        const limit = i === n - 1 ? max : out[i + 1] - g;
        out[i] = Math.max(min, Math.min(out[i], limit));
    }
    return out;
}

// Which stations keep a label: public releases first, then the latest tag, then the most recent, as long as no label
// lands closer than the label gap to one already kept. The others show their detail on hover.
export function chooseLabels(
    stations: readonly { x: number; kind: string; latest: boolean; at: number }[],
    gap: number = LabelGap
): boolean[] {
    const order = stations
        .map((s, i) => ({ s, i }))
        .sort(
            (a, b) =>
                Number(b.s.kind === "public") - Number(a.s.kind === "public") ||
                Number(b.s.latest) - Number(a.s.latest) ||
                b.s.at - a.s.at
        );
    const kept: number[] = [];
    const rtn = stations.map(() => false);
    for (const { s, i } of order) {
        if (kept.every((x) => Math.abs(x - s.x) >= gap)) {
            kept.push(s.x);
            rtn[i] = true;
        }
    }
    return rtn;
}

type LaneItem = { start: number; end: number; labelStart: number };

// Greedy first fit: a branch takes the first lane free at its start, its label counted in. Past the lane cap it is
// not drawn (-1): branches piled on shared lanes read as one grey mass, and the hover, a shorter window or the full
// size show them instead.
export function assignLanes(items: readonly LaneItem[], maxLanes: number): number[] {
    const ends: number[] = [];
    return items.map((item) => {
        let lane = ends.findIndex((end) => end <= item.start);
        if (lane < 0 && ends.length < maxLanes) {
            lane = ends.length;
            ends.push(-Infinity);
        }
        if (lane < 0) {
            return -1;
        }
        ends[lane] = item.end;
        return lane;
    });
}

function branchPath(x1: number, x2: number, devY: number, laneY: number, clipped: boolean, open: boolean): string {
    const c = Math.min(Curve, (x2 - x1) / 2);
    const leave = clipped
        ? `M ${x1} ${laneY}`
        : `M ${x1} ${devY} C ${x1 + c * 0.7} ${devY} ${x1 + c * 0.25} ${laneY} ${x1 + c} ${laneY}`;
    if (open) {
        return `${leave} L ${x2} ${laneY}`;
    }
    return `${leave} L ${x2 - c} ${laneY} C ${x2 - c * 0.25} ${laneY} ${x2 - c * 0.7} ${devY} ${x2} ${devY}`;
}

function connectorPath(sx: number, x: number, devY: number, mainY: number): string {
    const dx = x - sx;
    if (dx >= 24) {
        const k = Math.min(20, dx * 0.6);
        return `M ${sx} ${devY} C ${sx + k} ${devY} ${x - k} ${mainY} ${x} ${mainY}`;
    }
    const h = (devY - mainY) / 2;
    return `M ${sx} ${devY} C ${sx} ${devY - h} ${x} ${mainY + h} ${x} ${mainY}`;
}

const BuildPillHeight = 16;
const BuildPillGap = 18;
const BuildPillPad = 14;
// Between a pill and the line it sits on, room for the tick.
const BuildTickLength = 14;

export function buildText(m: BuildMarker): string {
    switch (m.place) {
        case "develop":
        case "main":
        case "line":
            return m.label;
        case "unknown":
            return t("mc.lineMap.buildNotFound", { label: m.label });
    }
    if (m.behind == null) {
        return t("mc.lineMap.buildBefore", { label: m.label });
    }
    const count = `${m.behind}${m.behindCapped ? "+" : ""}`;
    return m.behind === 1 && !m.behindCapped
        ? t("mc.lineMap.buildBehindOne", { label: m.label })
        : t("mc.lineMap.buildBehind", { label: m.label, count });
}

// The builds' pills and chips. Those on develop (and the chips) stand above it, those on main under it; a pill that
// would overlap one beside it goes one row further from its line.
export function layoutBuilds(
    markers: readonly BuildMarker[],
    o: {
        xOf: (t: number) => number;
        left: number;
        mainY: number;
        devY: number;
        single: boolean;
        // The release line's lane, when one is open: the gold made from one of its commits stands on it.
        rcY?: number;
    }
): GeometryBuild[] {
    const drafts = markers.map((marker) => {
        const text = buildText(marker);
        const w = Math.round(text.length * Char10 + BuildPillPad);
        const onLine = marker.place === "line" && o.rcY != null;
        const chip = marker.place !== "develop" && marker.place !== "main" && !onLine;
        const x = Math.max(chip ? 0 : o.xOf(marker.at), o.left + 4 + w / 2);
        return { marker, chip, text, x, w, onMain: marker.place === "main", onLine };
    });
    const rows = new Map<string, number[]>();
    return drafts
        .sort((a, b) => a.x - b.x)
        .map((d) => {
            const rowKey = d.onMain ? "main" : d.onLine ? "line" : "develop";
            const ends = rows.get(rowKey) ?? [];
            const left = d.x - d.w / 2;
            let row = ends.findIndex((end) => end + 6 <= left);
            if (row < 0) {
                row = ends.length;
            }
            ends[row] = left + d.w;
            rows.set(rowKey, ends);
            // With no main above develop, the pills hang under it, where nothing is written.
            const below = d.onMain || (o.single && !d.onLine);
            const lineY = d.onMain ? o.mainY : d.onLine ? o.rcY : o.devY;
            const y = below
                ? lineY + BuildTickLength + row * BuildPillGap
                : lineY - BuildTickLength - BuildPillHeight - row * BuildPillGap;
            return {
                marker: d.marker,
                chip: d.chip,
                text: d.text,
                x: left,
                y,
                w: d.w,
                h: BuildPillHeight,
                tick: d.chip ? null : { x: o.xOf(d.marker.at), y1: below ? y : y + BuildPillHeight, y2: lineY },
            };
        });
}

export function branchLabel(branch: LineMapBranch, full: boolean): string {
    const name = truncate(branch.name, full ? 32 : 24);
    if (branch.state !== "open") {
        return name;
    }
    const count = `${branch.count}${branch.countCapped ? "+" : ""} commit${branch.count === 1 ? "" : "s"}`;
    return [name, count, branch.prNumber ? `PR #${branch.prNumber}` : null].filter(Boolean).join(" · ");
}

// The release line's lane. It leaves develop at the freeze commit (from the left edge when that was before the window) and
// runs to now; closed, it comes back into develop. Its fixes and candidates share the lane, kept apart by RcItemGap, and
// the labels of the candidates win the room when two would touch.
export function layoutLine(
    line: LineMapLine,
    o: {
        y: number;
        devY: number;
        left: number;
        nowX: number;
        start: number;
        xOf: (t: number) => number;
    }
): GeometryLine {
    const open = !line.closed;
    const clipped = !(line.forkAt >= o.start);
    const forkX = clipped ? o.left : o.xOf(line.forkAt);
    const endX = open ? o.nowX : o.xOf(line.closedAt);
    const x1 = Math.min(forkX, endX - MinBranchWidth);
    const x2 = Math.max(endX, x1 + MinBranchWidth);
    const curve = Math.min(Curve, (x2 - x1) / 2);
    const floor = clipped ? x1 + 8 : x1 + curve + 8;
    const ceil = open ? x2 - 6 : x2 - curve - 8;

    type Entry = { at: number; fix?: LineMapFix; station?: LineMapLineStation };
    const entries: Entry[] = [
        ...line.fixes.filter((f) => f.at >= o.start).map((fix) => ({ at: fix.at, fix })),
        ...line.stations.map((station) => ({ at: station.at, station })),
    ].sort((a, b) => a.at - b.at);
    const xs = spreadStations(
        entries.map((e) => o.xOf(e.at)),
        Math.min(floor, ceil),
        Math.max(floor, ceil),
        RcItemGap
    );
    const kept = chooseLabels(
        entries.map((e, i) => ({ x: xs[i], kind: e.station ? "public" : "fix", latest: false, at: e.at })),
        RcLabelGap
    );
    const fixes: GeometryFix[] = [];
    const stations: GeometryLineStation[] = [];
    entries.forEach((e, i) => {
        const x = xs[i];
        if (e.station) {
            stations.push({
                station: e.station,
                x,
                y: o.y,
                r: RcStationRadius,
                label: kept[i]
                    ? { x, y: o.y - RcStationRadius - 6, name: truncate(e.station.name, MaxStationLabel) }
                    : null,
            });
            return;
        }
        const carries = e.fix.state === "carried" || e.fix.state === "carrying";
        const landing = Math.min(o.nowX, x + 12);
        const startY = Math.min(o.y + FixCarryDy, (o.y + o.devY) / 2);
        const midY = (o.y + o.devY) / 2;
        const running = e.fix.state === "carrying";
        fixes.push({
            fix: e.fix,
            x,
            y: o.y,
            label: kept[i] ? { x, y: o.y - 13, text: fixLabel(e.fix) } : null,
            mark: { x, y: o.y + FixMarkDy },
            carry: carries
                ? {
                      path: `M ${x} ${startY} C ${x} ${midY + 8} ${landing} ${midY} ${landing} ${o.devY - (running ? 5 : 4)}`,
                      end: { x: landing, y: o.devY },
                      open: running,
                  }
                : null,
        });
    });
    return {
        line,
        y: o.y,
        path: branchPath(x1, x2, o.devY, o.y, clipped, open),
        clipped,
        x1,
        x2,
        fork: clipped ? null : { x: x1, y: o.devY },
        forkLabel:
            clipped || x1 < o.left + 36
                ? null
                : { x: x1, y: o.devY + 19, text: t("mc.lineMap.frozenAt", { sha: line.cut.slice(0, 7) }) },
        head: open ? { x: o.nowX, y: o.y } : null,
        merge: open ? null : { x: x2, y: o.devY },
        label: open
            ? null
            : {
                  x: Math.max(o.left + 4, x1 + 8),
                  y: o.y - 8,
                  text: t("mc.lineMap.lineClosed", { version: line.version }),
              },
        fixes,
        stations,
    };
}

export function layoutLineMap(model: LineMapModel, o: LineMapGeometryOptions): LineMapGeometry {
    const single = model.release == null;
    const { title, sub, status } = terminusText(model);
    const right =
        TerminusGap +
        TerminusRadius +
        10 +
        Math.max(title.length * SansBold20, sub.length * Sans12, status.length * Sans11) +
        20;
    const left = o.left ?? DefaultLeft;
    const minWidth = o.full ? left + model.days * FullPxPerDay + right : OverviewMinWidth;
    const width = Math.round(Math.max(o.width || 0, minWidth));
    const nowX = Math.round(width - right);
    const span = Math.max(1, model.now - model.start);
    const xOf = (t: number) =>
        left + ((Math.min(Math.max(t, model.start), model.now) - model.start) / span) * (nowX - left);
    const maxLanes = o.full ? FullMaxLanes : OverviewMaxLanes;

    // Stations and their labels decide how much room main needs above it.
    const earlierCount = model.earlier.length;
    const minStationX = left + (earlierCount ? StationGap : 0);
    const xs = spreadStations(
        model.stations.map((s) => xOf(s.at)),
        minStationX,
        nowX
    );
    const placed = model.stations.map((s, i) => ({ s, x: xs[i] }));
    const candidates = placed.map(({ s, x }) => ({ x, kind: s.kind, latest: s.latest, at: s.at }));
    const slantedLabels = chooseLabels(candidates);
    const labelTexts = placed.map(({ s }) => ({ name: truncate(s.name, MaxStationLabel), date: when(s.at, "day") }));
    const earlierText = earlierCount ? t("mc.lineMap.earlier", { count: earlierCount }) : "";
    const tallest = Math.max(
        40,
        ...labelTexts.filter((_, i) => slantedLabels[i]).map((t) => labelHeight(t.name, t.date)),
        earlierCount ? labelHeight(earlierText, "") : 0
    );

    // Branches, in lanes under develop.
    const drafts = model.branches.map((b) => {
        const open = b.state === "open";
        const clipped = b.fork < model.start;
        let x2 = open ? nowX : xOf(b.merge);
        let x1 = clipped ? left : xOf(b.fork);
        if (x2 - x1 < MinBranchWidth) {
            x1 = Math.max(left, x2 - MinBranchWidth);
            x2 = Math.max(x2, x1 + MinBranchWidth);
        }
        const labelStart = open ? nowX + 12 : x1 + Curve + 4;
        // An open branch's label runs into the future, up to the map's right edge.
        const fits = Math.max(8, Math.floor((width - labelStart - 8) / Char10));
        const text = open ? truncate(branchLabel(b, !!o.full), fits) : branchLabel(b, !!o.full);
        const end = open ? Infinity : Math.max(x2, labelStart + text.length * Char10) + 10;
        return { b, open, clipped, x1, x2, text, labelStart, end };
    });
    const lanes = assignLanes(
        drafts.map((d) => ({ start: d.x1, end: d.end, labelStart: d.labelStart })),
        maxLanes
    );
    const drawnLanes = lanes.filter((k) => k >= 0);
    const rowCount =
        (drawnLanes.length ? Math.max(...drawnLanes) + 1 : 0) + (drafts.some((d, i) => d.open && lanes[i] < 0) ? 1 : 0);
    const v = lineMapVertical({
        height: o.height,
        single,
        slantRoom: Math.round(Math.min(150, tallest + 24)),
        rows: rowCount,
        line: model.line != null,
    });
    const mainY = v.mainY;
    const devY = single ? mainY : mainY + v.lineGap;
    const rcY = v.rcOffset != null ? mainY + v.rcOffset : null;
    const rc =
        model.line != null && rcY != null
            ? layoutLine(model.line, { y: rcY, devY, left, nowX, start: model.start, xOf })
            : null;
    // Flat labels hold one line each, so they keep apart by the widest tag name.
    const flatGap = Math.max(LabelGap, ...labelTexts.map((t) => t.name.length * Char11 + 10));
    const labelled = !v.stationLabels
        ? candidates.map(() => false)
        : v.slanted
          ? slantedLabels
          : chooseLabels(candidates, flatGap);
    const laneY = (k: number) => devY + v.firstLaneGap + k * v.laneGap;
    const branches: GeometryBranch[] = [];
    const hidden: LineMapBranch[] = [];
    drafts.forEach((d, i) => {
        const lane = lanes[i];
        if (lane < 0) {
            hidden.push(d.b);
            return;
        }
        const y = laneY(lane);
        branches.push({
            branch: d.b,
            path: branchPath(d.x1, d.x2, devY, y, d.clipped, d.open),
            lane,
            laneY: y,
            x1: d.x1,
            x2: d.x2,
            clipped: d.clipped,
            label: d.open
                ? { x: d.labelStart, y: y + 4, text: d.text }
                : { x: d.labelStart, y: y + v.mergedDy, text: d.text },
            merge: d.open ? null : { x: d.x2, y: devY },
            tip: d.open ? { x: d.x2, y } : null,
        });
    });
    const laneCount = branches.length ? Math.max(...branches.map((b) => b.lane)) + 1 : 0;
    const hiddenOpen = hidden.filter((b) => b.state === "open");
    // The open branches past the cap are counted on the row under the last lane, beside the open tips at now.
    const hiddenY = laneY(laneCount);
    const builds = layoutBuilds(model.builds ?? [], {
        xOf,
        left: left,
        mainY,
        devY,
        single,
        rcY: rc?.head ? rcY : undefined,
    });
    const underDevelop = builds.filter((b) => b.y > devY).map((b) => b.y + b.h);
    const lastRowY = hiddenOpen.length ? hiddenY : laneCount ? laneY(laneCount - 1) : devY;
    const lowest = Math.max(
        v.row != null
            ? lastRowY + v.row
            : hiddenOpen.length
              ? hiddenY + 12
              : laneCount
                ? laneY(laneCount - 1) + 26
                : devY + 30,
        ...underDevelop
    );
    // Fitted to a height, the plot fills it: the dates sit at the pane's bottom.
    const height = Math.max(Math.round(lowest + 8) + 22, v.row != null ? Math.floor(o.height) : 0);
    const tickBottom = height - 22;

    const stations: GeometryStation[] = placed.map(({ s, x }, i) => {
        const r = s.kind === "public" ? 9 : 6;
        const sourceX = s.source ? xOf(s.source.at) : x;
        const label = !labelled[i]
            ? null
            : v.slanted
              ? { x: x + 3, y: mainY - r - 8, ...labelTexts[i] }
              : { x, y: mainY - r - 6, name: labelTexts[i].name, date: "", flat: true };
        return {
            station: s,
            x,
            y: mainY,
            r,
            label,
            connector: single ? null : connectorPath(sourceX, x, devY, mainY),
            source: single ? null : { x: sourceX, y: devY },
        };
    });

    const pxPerDay = (nowX - left) / Math.max(1, model.days);
    const step = tickStep(pxPerDay);
    const ticks: LineMapGeometry["ticks"] = [{ x: nowX, label: t("mc.lineMap.now"), now: true, labelX: nowX }];
    for (let k = 1; model.now - k * step * Day >= model.start - 60_000; k++) {
        const at = model.now - k * step * Day;
        const x = xOf(at);
        const label = when(at, "day");
        ticks.push({ x, label, now: false, labelX: Math.max(x, tickLabelHalfWidth(label) + TickLabelMargin) });
    }
    ticks.reverse();

    const termX = nowX + TerminusGap;
    // The public release leaves from the open line when there is one, from develop otherwise.
    const routeY = rc?.head ? rcY : devY;
    const route = single
        ? `M ${nowX} ${devY} L ${termX - TerminusRadius} ${devY}`
        : `M ${nowX} ${routeY} C ${nowX + 90} ${routeY} ${termX - 84} ${mainY} ${termX - TerminusRadius} ${mainY}`;

    return {
        width,
        height,
        left: left,
        row: v.row,
        nowX,
        mainY,
        devY,
        rc,
        single,
        ticks,
        tickTop: Math.max(8, mainY - 40),
        tickBottom,
        main: { x1: left, x2: nowX, y: mainY },
        develop: { x1: left, x2: nowX, y: devY },
        future: single ? null : `M ${nowX} ${mainY} L ${termX - TerminusRadius} ${mainY}`,
        route,
        branches,
        lanes: laneCount,
        landings: hidden.filter((b) => b.state === "merged").map((b) => ({ x: xOf(b.merge), y: devY })),
        hidden: hiddenOpen.length
            ? {
                  branches: hiddenOpen,
                  text:
                      hiddenOpen.length === 1
                          ? t("mc.lineMap.hiddenBranch")
                          : t("mc.lineMap.hiddenBranches", { count: hiddenOpen.length }),
                  x: nowX + 12,
                  y: hiddenY + 4,
              }
            : null,
        stations,
        builds,
        earlier: earlierCount
            ? {
                  x: left,
                  y: mainY,
                  count: earlierCount,
                  label: v.slanted
                      ? { x: left + 3, y: mainY - 14, text: earlierText }
                      : { x: Math.max(2, left - 6), y: mainY - 10, text: earlierText, flat: true },
              }
            : null,
        landed: landedMarks(model.commits, xOf, pxPerDay, nowX - left, devY),
        unread:
            model.historyFrom != null
                ? {
                      x1: left,
                      x2: xOf(model.historyFrom),
                      label: t("mc.lineMap.historyFrom", { day: when(model.historyFrom, "day") }),
                  }
                : null,
        head: { x: nowX, y: devY },
        terminus: {
            x: termX,
            y: mainY,
            r: TerminusRadius,
            title,
            sub,
            status,
            textX: termX + TerminusRadius + 10,
            urgent: model.terminus.state !== "nothing" && model.terminus.urgent === true,
        },
    };
}
