// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What the companion's Resources block says (FR-SHELL-162, #2769): how many more agents this computer can take and why,
// from the one reading wavesrv gives (`molten resources`, pkg/molten/resources). The sentence, the line's count and tag, the
// two meters' parts, the heavy-work rows, the agents' line and "How it is worked out" are all worked out here, in the
// language asked, with no window: the block only draws them. The numbers are the computer's, whichever workspace asks; the
// rows name the heavy runs of this workspace and count the ones of the others, by the workspace wavesrv read from the
// caller's own terminal (the holders only: a run that waits, or runs outside the queue, is always listed, since that is what
// the developer has to know). A run whose terminal wavesrv did not know says no workspace: the first name of its agent stands
// in. A value the system did not give is said in words, never guessed. Nothing here names a system.

import { jobLabel } from "../activity/job-words";
import type { AgentStatesData, ResourcesHeavyRun, ResourcesView, SlotFreeResult } from "../agent-state-model";
import { formatNumber, translate, translateCount } from "../i18n/i18n-core";
import { setSettingIds, settingOf, valueWords } from "../settings/resources-settings-model";
import type { MeterTone } from "../suite/meter";
import { duration, when } from "../time-format";

const GiB = 1024 ** 3;

// The block is narrow under this width, which is its own and not the companion's (a pane of 320 px holds a block about 296 px
// wide, one of 560 px a block of 510): its line drops its tag first and its rows drop their cores and memory.
export const NarrowWidthPx = 380;

// More marks than this make a row of them wider than the block: the agents' line stops there.
export const MaxAgentDots = 12;

// A share of the processor that counts as all of it, and the least a part draws (it would read 0.0).
const AllTaken = 0.98;
const LeastShown = 0.05;

type Vars = Record<string, string | number>;

export type ResourcesWords = {
    locale: string;
    t: (key: string, vars?: Vars) => string;
    tc: (key: string, count: number, vars?: Vars) => string;
    // A figure of the computer: 8.3, 6, 0.0. A whole number from 1 up is written without its decimal.
    fig: (value: number) => string;
    num: (value: number, digits?: number) => string;
};

export function resourcesWords(locale: string): ResourcesWords {
    return {
        locale,
        t: (key, vars) => translate(locale, key, vars),
        tc: (key, count, vars) => translateCount(locale, key, count, vars),
        fig: (value) => {
            const tenth = Math.round(value * 10) / 10;
            return formatNumber(locale, tenth, Number.isInteger(tenth) && tenth >= 1 ? 0 : 1);
        },
        num: (value, digits) => formatNumber(locale, value, digits),
    };
}

export type ResourcesOptions = {
    // The interface language the words are written in.
    locale: string;
    // The moment the ages are counted from (Unix ms).
    now: number;
    // The block's width is under NarrowWidthPx.
    narrow: boolean;
    // The workspace of the companion: a holder whose terminal is in another one is counted, not named.
    workspaceId?: string;
    // The first names (lower case) of the agents that work in another workspace and none in this one: the stand-in for a
    // holder that says no workspace. Empty when unknown.
    elsewhere?: ReadonlySet<string>;
};

function list(runs: readonly ResourcesHeavyRun[]): ResourcesHeavyRun[] {
    return (runs ?? []).filter((run) => run != null);
}

function sum(runs: readonly ResourcesHeavyRun[], pick: (run: ResourcesHeavyRun) => number): number {
    return runs.reduce((total, run) => total + (pick(run) > 0 ? pick(run) : 0), 0);
}

// The first names, lower case, of the agents that work in another workspace and none in this one.
export function elsewhereNames(states: AgentStatesData, workspaceId: string): ReadonlySet<string> {
    const here = new Set<string>();
    const other = new Set<string>();
    if (!workspaceId) {
        return other;
    }
    for (const state of Object.values(states?.states ?? {})) {
        const name = (state?.firstname ?? "").trim().toLowerCase();
        if (!name) {
            continue;
        }
        (state.workspaceid === workspaceId ? here : other).add(name);
    }
    for (const name of here) {
        other.delete(name);
    }
    return other;
}

// Whether a heavy run belongs to another workspace: by the workspace of its terminal when the reading says it, else by its
// agent's first name, which belongs to another workspace's agents and none of this one's.
function isElsewhere(run: ResourcesHeavyRun, workspaceId: string, elsewhere: ReadonlySet<string>): boolean {
    if (run.workspaceid && workspaceId) {
        return run.workspaceid !== workspaceId;
    }
    const name = (run.agent ?? "").trim().toLowerCase();
    return name !== "" && elsewhere?.has(name) === true;
}

// A holder that did nothing for long (#3063, FR-MC-058): wavesrv says it by `idlesince`.
export function isIdle(run: ResourcesHeavyRun): boolean {
    return run?.idlesince > 0;
}

// The slots that are idle, whatever workspace they belong to: the slots are the computer's.
export function idleHolders(view: ResourcesView): ResourcesHeavyRun[] {
    return list(view?.slots?.holders).filter(isIdle);
}

// Where an agent's terminal is, to go to it: the workspace, the tab and the panel.
export type AgentTarget = { workspaceid?: string; tabid?: string; blockid: string };

// The first names (lower case) of the agents whose slot is idle: the ones "Go to" has to find.
export function idleAgentNames(view: ResourcesView): string[] {
    const names = new Set<string>();
    for (const run of idleHolders(view)) {
        const name = (run.agent ?? "").trim().toLowerCase();
        if (name) {
            names.add(name);
        }
    }
    return [...names].sort();
}

// The terminal of each named agent (first names, lower case), among the agents MoltenTerm knows; a name that matches none is
// left out, and the row says nothing of it. First names are unique among the active agents (FR-CONT-014).
export function agentTargets(states: AgentStatesData, names: readonly string[]): Record<string, AgentTarget> {
    const wanted = new Set(names);
    const found: Record<string, AgentTarget> = {};
    if (wanted.size === 0) {
        return found;
    }
    for (const state of Object.values(states?.states ?? {})) {
        const name = (state?.firstname ?? "").trim().toLowerCase();
        if (!wanted.has(name) || found[name] != null || !state.blockid) {
            continue;
        }
        found[name] = { workspaceid: state.workspaceid, tabid: state.tabid, blockid: state.blockid };
    }
    return found;
}

// Why freeing a slot did not free it, as the word of its note ("gone": it is free already, "active": its command works
// again, "error": the call failed), or "" when it was freed.
export type FreeNote = "" | "gone" | "active" | "error";

// The developer's click on "Free the slot": asks wavesrv and says what came of it. A call that fails is logged and said; it
// never throws, so the row can always read the reading again.
export async function freeTheSlot(free: (id: string) => Promise<SlotFreeResult>, id: string): Promise<FreeNote> {
    try {
        const result = await free(id);
        if (result?.freed === true) {
            return "";
        }
        return result?.reason === "active" ? "active" : "gone";
    } catch (e) {
        console.log("companion: free slot", e);
        return "error";
    }
}

export function sameTargets(a: Record<string, AgentTarget>, b: Record<string, AgentTarget>): boolean {
    return JSON.stringify(a ?? {}) === JSON.stringify(b ?? {});
}

// Why no second heavy run starts beside another: the load, else the memory (a critical pressure, or a warning with no room
// for one more run).
function busyReason(view: ResourcesView): "loaded" | "memory" | "busy" {
    if (view.machine.loaded) {
        return "loaded";
    }
    return view.machine.pressure === "warn" || view.machine.pressure === "critical" ? "memory" : "busy";
}

// Why no agent starts for the computer's state: the limit wavesrv says (agents.cause), a real risk only.
function agentsBusyReason(view: ResourcesView): "loaded" | "memory" | "busy" {
    switch (view.agents.cause) {
        case "load":
            return "loaded";
        case "memory":
            return "memory";
        default:
            return "busy";
    }
}

// What stops a second heavy run from starting beside another: the computer is loaded, or its memory is critical or under
// warning with no room for one more run (wavesrv's own word, slots.open). It says nothing of agents.
export function isBusy(view: ResourcesView): boolean {
    return view?.machine?.loaded === true || view?.slots?.open === false;
}

// ── The sentence ─────────────────────────────────────────────────────────────────────────────────────────────────────────

// The sentence that answers "how many more agents can I launch": the lead, the part that matters (drawn strong) and the
// tail that says why, with its own punctuation.
export type ResourcesSentence = { lead: string; strong: string; tail: string };

export function resourcesSentence(view: ResourcesView, w: ResourcesWords): ResourcesSentence {
    const { machine, slots, agents } = view;
    if (!machine.known) {
        return {
            lead: "",
            strong: w.t("companion.resources.say.unknown.strong"),
            tail: w.tc("companion.resources.say.unknown.tail", slots.max, { max: agents.max }),
        };
    }
    if (!(agents.available > 0)) {
        const why: string[] = [];
        if (agents.working >= agents.max || agents.reason === "agentlimit") {
            why.push(w.tc("companion.resources.say.ceiling.agents", agents.working, { max: agents.max }));
        }
        if (agents.reason === "machinebusy") {
            why.push(w.t(`companion.resources.say.ceiling.${agentsBusyReason(view)}`));
        }
        return {
            lead: "",
            strong: w.t("companion.resources.say.ceiling.strong"),
            tail: w.t("companion.resources.say.ceiling.tail", {
                why: why.join(w.t("companion.resources.say.ceiling.and")),
            }),
        };
    }
    const lead = w.t("companion.resources.say.room.lead");
    const strong = w.tc("companion.resources.say.room.agents", agents.available);
    const free = slots.open ? Math.max(0, slots.ceiling - slots.inuse) : 0;
    if (slots.open && free > 0) {
        return { lead, strong, tail: w.tc("companion.resources.say.room.free", free) };
    }
    const taken = slots.open
        ? w.tc("companion.resources.say.why.taken", slots.ceiling)
        : w.t("companion.resources.say.why.busy");
    const queued = list(slots.queued).length;
    const why = queued > 0 ? `${taken}, ${w.t("companion.resources.say.why.queued", { count: queued })}` : taken;
    return { lead, strong, tail: w.t("companion.resources.say.room.waits", { why }) };
}

// ── The summary and the warning ──────────────────────────────────────────────────────────────────────────────────────────

const PressureKeys: Record<string, string> = {
    normal: "companion.resources.summary.memoryNormal",
    warn: "companion.resources.summary.memoryWarn",
    critical: "companion.resources.summary.memoryCritical",
};

// "This computer · 10 cores · 64 GB · load 0.9 per core · memory normal": an unknown value is said in words.
export function resourcesSummary(view: ResourcesView, w: ResourcesWords): string {
    const { machine } = view;
    const parts = [w.t("companion.resources.summary.computer")];
    if (machine.cores > 0) {
        parts.push(w.tc("companion.resources.cores", machine.cores, { value: w.fig(machine.cores) }));
    }
    if (machine.memtotal > 0) {
        parts.push(w.t("companion.resources.gb", { value: w.fig(machine.memtotal / GiB) }));
    }
    parts.push(
        machine.percore != null
            ? w.t("companion.resources.summary.load", { value: w.num(machine.percore, 1) })
            : w.t("companion.resources.summary.loadUnknown")
    );
    parts.push(w.t(PressureKeys[machine.pressure] ?? "companion.resources.summary.memoryUnknown"));
    return parts.join(" · ");
}

// The compact warning: the computer is loaded or short of memory, so no heavy run starts beside another, and nothing is
// stopped (an agent is refused only for a real risk, and the line of the agents says so). Null when it is neither.
export function resourcesWarning(view: ResourcesView, w: ResourcesWords): string {
    if (!isBusy(view)) {
        return null;
    }
    const why = busyReason(view);
    if (why === "loaded") {
        return view.machine.percore != null
            ? w.t("companion.resources.callout.loaded", { load: w.num(view.machine.percore, 1) })
            : w.t("companion.resources.callout.loadedUnknown");
    }
    return w.t(`companion.resources.callout.${why}`);
}

// ── The line of the block ────────────────────────────────────────────────────────────────────────────────────────────────

export type ResourcesTag = { text: string; tone: "warning" };

// The slots in use over the ceiling, and a warning tag that the narrow block drops first: the idle slots (FR-MC-058, the one
// thing a developer can act on), else loaded, else the runs outside the queue. A command whose slot was freed runs outside
// the queue by the developer's own choice or MoltenTerm's, so it is not counted as an unqueued run.
export function resourcesLine(
    view: ResourcesView,
    w: ResourcesWords,
    narrow: boolean
): { count: string; tag: ResourcesTag } {
    const count = `${view.slots.inuse} / ${view.slots.ceiling}`;
    if (narrow) {
        return { count, tag: null };
    }
    const idle = idleHolders(view).length;
    if (idle > 0) {
        return { count, tag: { text: w.tc("companion.resources.tag.idle", idle), tone: "warning" } };
    }
    if (isBusy(view)) {
        return { count, tag: { text: w.t("companion.resources.tag.loaded"), tone: "warning" } };
    }
    const outside = list(view.slots.outside).filter((run) => run.freed !== true).length;
    if (outside > 0) {
        return { count, tag: { text: w.t("companion.resources.tag.unqueued", { count: outside }), tone: "warning" } };
    }
    return { count, tag: null };
}

// ── The meters ───────────────────────────────────────────────────────────────────────────────────────────────────────────

export type ResourcesMeterPart = { id: string; tone: MeterTone; value: number; legend: string };

export type ResourcesMeter = {
    id: "cpu" | "mem";
    name: string;
    total: number;
    summary: string;
    parts: ResourcesMeterPart[];
    // The ceiling of the heavy work, in the unit of the total, and its words; null when the reading gives no reserve.
    markAt: number;
    markTip: string;
    label: string;
};

function labelOf(w: ResourcesWords, name: string, parts: ResourcesMeterPart[], markTip: string): string {
    const words = parts.map((part) => part.legend).join(", ");
    return markTip
        ? w.t("companion.resources.meter.labelMark", { name, parts: words, mark: markTip })
        : w.t("companion.resources.meter.label", { name, parts: words });
}

// The parts of a meter in order: a part that would read 0.0 is not drawn, but for the one that is always there (what is left).
function partsOf(w: ResourcesWords) {
    const parts: ResourcesMeterPart[] = [];
    const add = (id: string, tone: MeterTone, value: number, key: string, always = false) => {
        if (always || value >= LeastShown) {
            parts.push({ id, tone, value, legend: w.t(key, { value: w.fig(value) }) });
        }
    };
    return { parts, add };
}

function cpuMeter(view: ResourcesView, w: ResourcesWords): ResourcesMeter {
    const { machine, reserve, slots } = view;
    const total = machine.cores;
    if (!(total > 0)) {
        return null;
    }
    const heavy = Math.min(
        total,
        sum([...list(slots.holders), ...list(slots.small?.running)], (r) => r.cores)
    );
    const unqueued = Math.min(
        total - heavy,
        sum(list(slots.outside), (r) => r.cores)
    );
    const { parts, add } = partsOf(w);
    add("heavy", "running", heavy, "companion.resources.cpu.legend.heavy");
    add("unqueued", "warning", unqueued, "companion.resources.cpu.legend.unqueued");
    let summary = w.t("companion.resources.cpu.unknown");
    if (machine.cpubusy != null) {
        const used = Math.min(total, Math.max(machine.cpubusy * total, heavy + unqueued));
        add("other", "neutral", used - heavy - unqueued, "companion.resources.cpu.legend.other");
        add("free", "free", total - used, "companion.resources.cpu.legend.free", true);
        if (used >= total * AllTaken) {
            const waiting = machine.load1 != null && machine.load1 > total ? Math.round(machine.load1) : 0;
            summary = [
                w.t("companion.resources.cpu.allTaken"),
                waiting > 0 ? w.t("companion.resources.cpu.waiting", { count: waiting }) : "",
            ]
                .filter(Boolean)
                .join(" · ");
        } else {
            summary = w.tc("companion.resources.cpu.of", used, { used: w.fig(used), total: w.fig(total) });
        }
    }
    const ceiling = reserve?.cores > 0 && reserve.cores < total ? total - reserve.cores : null;
    const markTip =
        ceiling == null ? "" : w.t("companion.resources.cpu.mark", { at: w.fig(ceiling), total: w.fig(total) });
    const name = w.t("companion.resources.cpu.name");
    return {
        id: "cpu",
        name,
        total,
        summary,
        parts,
        markAt: ceiling,
        markTip,
        label: labelOf(w, name, parts, markTip),
    };
}

// The memory of the agents' process trees holds the heavy runs they started, which are drawn on their own: the agents'
// part is what is left of the trees once those are taken out.
function memMeter(view: ResourcesView, w: ResourcesWords): ResourcesMeter {
    const { machine, reserve, slots, agents } = view;
    if (!(machine.memtotal > 0)) {
        return null;
    }
    const total = machine.memtotal / GiB;
    const heavy = Math.min(
        total,
        sum([...list(slots.holders), ...list(slots.small?.running), ...list(slots.outside)], (r) => r.mem) / GiB
    );
    const agentsOnly = Math.min(total - heavy, Math.max(0, (agents.mem ?? 0) / GiB - heavy));
    const { parts, add } = partsOf(w);
    let summary = w.t("companion.resources.mem.unknown");
    add("agents", "running-soft", agentsOnly, "companion.resources.mem.legend.agents");
    add("heavy", "running", heavy, "companion.resources.mem.legend.heavy");
    if (machine.memavailable != null) {
        const used = Math.min(total, Math.max(total - machine.memavailable / GiB, agentsOnly + heavy));
        add("other", "neutral", used - agentsOnly - heavy, "companion.resources.mem.legend.other");
        add("free", "free", total - used, "companion.resources.mem.legend.free", true);
        summary = w.t("companion.resources.mem.of", { used: w.fig(used), total: w.fig(total) });
    }
    const ceiling = reserve?.mem > 0 && reserve.mem < machine.memtotal ? (machine.memtotal - reserve.mem) / GiB : null;
    const markTip =
        ceiling == null ? "" : w.t("companion.resources.mem.mark", { at: w.fig(ceiling), total: w.fig(total) });
    const name = w.t("companion.resources.mem.name");
    return {
        id: "mem",
        name,
        total,
        summary,
        parts,
        markAt: ceiling,
        markTip,
        label: labelOf(w, name, parts, markTip),
    };
}

// ── The heavy work's rows ────────────────────────────────────────────────────────────────────────────────────────────────

// holder: a run that has a place. queued: it waits for one. outside: it started without one. freed: it had one, and the place
// was given back while it runs (#3063). small: a test run on one or two files, which takes no place, and smallwaits: one that
// waits for the few small runs before it (#3178).
export type ResourcesRowKind = "holder" | "queued" | "outside" | "freed" | "small" | "smallwaits";

export function isWaitingRow(kind: ResourcesRowKind): boolean {
    return kind === "queued" || kind === "smallwaits";
}

// What a slot that did nothing for long says and asks (#3063, FR-MC-058): why the row is marked, and what freeing it does.
export type ResourcesIdle = {
    // "No activity for 22 min. It may be stuck, and 2 runs wait for its slot."
    say: string;
    // "Free this slot? Next to start: Basile's tests (go test)." The next run is named only when one starts.
    ask: string;
    // "The command is not stopped: it goes on without a slot."
    stays: string;
    // "Go to Clara", when the run has an agent; empty when it has none.
    goTo: string;
};

export type ResourcesRow = {
    key: string;
    kind: ResourcesRowKind;
    // The id of the slot a holder holds (what freeing it names), "" for a run that has none.
    id: string;
    // The first name of the agent, in the case wavesrv gave it.
    agent: string;
    // Set for a holder whose slot is idle.
    idle: ResourcesIdle;
    ticket: number;
    // The first name of the agent that runs it, and what it runs in plain words.
    name: string;
    job: string;
    // The line under the title: "2.9 cores · 1.8 GB · fix/2758-telemetry-flood"; the narrow form is the branch alone.
    meta: string;
    // A queued run's place: 1 and the ordinal's suffix ("st", "er"), set after the word that says it waits.
    place: { n: number; suffix: string };
    // How long it runs, or has waited.
    age: string;
    tip: string;
};

const OrdinalKeys: Record<string, string> = {
    one: "companion.resources.ordinal.one",
    two: "companion.resources.ordinal.two",
    few: "companion.resources.ordinal.few",
};

function ordinalSuffix(w: ResourcesWords, n: number): string {
    let form = "other";
    try {
        form = new Intl.PluralRules(w.locale, { type: "ordinal" }).select(n);
    } catch {
        form = new Intl.PluralRules("en", { type: "ordinal" }).select(n);
    }
    return w.t(OrdinalKeys[form] ?? "companion.resources.ordinal.other");
}

function titleOf(run: ResourcesHeavyRun, w: ResourcesWords): { name: string; job: string } {
    return { name: (run.agent ?? "").trim(), job: jobLabel(w.t, { kind: run.kind ?? "" }) };
}

function ageOf(since: number, now: number, locale: string): string {
    return since > 0 && now >= since ? duration(now - since, "coarse", locale) : "";
}

// The run that starts when a held slot is given back: the first one in the queue, when the slots left are fewer than the
// ceiling (the same rule wavesrv frees a slot by: the slot of an idle command is not given to a run that would not start).
export function nextToStart(view: ResourcesView): ResourcesHeavyRun {
    const { slots } = view;
    const rest = list(slots.holders).length - 1;
    if (!(rest < slots.ceiling) || !(slots.open || rest === 0)) {
        return null;
    }
    const queued = [...list(slots.queued)].sort((a, b) => (a.position ?? 0) - (b.position ?? 0));
    return queued[0] ?? null;
}

// "#421 Basile · tests (go test)": a run as its own row names it, so the developer finds it under the one they free.
function runWords(run: ResourcesHeavyRun, w: ResourcesWords): string {
    const { name, job } = titleOf(run, w);
    const ticket = run.ticket > 0 ? `#${run.ticket}` : "";
    return [ticket, [name, job].filter(Boolean).join(" · ")].filter(Boolean).join(" ");
}

// What an idle slot says and asks (#3063): how long it did nothing, how many runs wait for it, which one starts when it is
// freed, and that its command is not stopped.
function idleOf(run: ResourcesHeavyRun, view: ResourcesView, w: ResourcesWords, o: ResourcesOptions): ResourcesIdle {
    if (!isIdle(run)) {
        return null;
    }
    const age = duration(Math.max(0, o.now - run.idlesince), "coarse", w.locale);
    const waiting = list(view.slots.queued).length;
    const next = nextToStart(view);
    const name = (run.agent ?? "").trim();
    return {
        say:
            waiting > 0
                ? w.tc("companion.resources.idle.sayWaiting", waiting, { age })
                : w.t("companion.resources.idle.say", { age }),
        ask:
            next != null
                ? w.t("companion.resources.idle.askNext", { run: runWords(next, w) })
                : w.t("companion.resources.idle.ask"),
        stays: w.t("companion.resources.idle.stays"),
        goTo: name ? w.t("companion.resources.idle.goTo", { name }) : "",
    };
}

function rowOf(
    kind: ResourcesRowKind,
    run: ResourcesHeavyRun,
    index: number,
    w: ResourcesWords,
    o: ResourcesOptions,
    view: ResourcesView
): ResourcesRow {
    const { name, job } = titleOf(run, w);
    const ticket = run.ticket > 0 ? run.ticket : 0;
    const age = ageOf(run.since, o.now, w.locale);
    const facts: string[] = [];
    const waits = isWaitingRow(kind);
    if (run.small === true) {
        facts.push(w.t("companion.resources.row.small"));
    }
    if (waits) {
        facts.push(w.t("companion.resources.row.queued"));
    } else if (kind === "outside") {
        facts.push(w.t("companion.resources.row.startedOutside"));
    } else if (kind === "freed") {
        facts.push(w.t("companion.resources.row.stillRunning"));
    }
    const idle = kind === "holder" ? idleOf(run, view, w, o) : null;
    if (!waits && !o.narrow) {
        // An idle or freed command did almost nothing and was measured: its zero is a fact (the reading leaves a zero out).
        if (run.cores > 0 || idle != null || kind === "freed") {
            const cores = run.cores > 0 ? run.cores : 0;
            const value = cores >= LeastShown ? w.fig(cores) : w.num(0, 0);
            facts.push(w.tc("companion.resources.cores", cores >= LeastShown ? cores : 0, { value }));
        }
        if (run.mem > 0) {
            facts.push(w.t("companion.resources.gb", { value: w.fig(run.mem / GiB) }));
        }
    }
    if ((kind === "holder" || kind === "small") && run.branch) {
        facts.push(run.branch);
    }
    return {
        key: `${kind}:${run.id ?? index}`,
        kind,
        id: run.id ?? "",
        agent: name,
        idle,
        ticket,
        name,
        job,
        meta: facts.join(" · "),
        place: waits && run.position > 0 ? { n: run.position, suffix: ordinalSuffix(w, run.position) } : null,
        age: waits && age ? w.t("companion.resources.row.waiting", { age }) : age,
        tip: [ticket > 0 ? `#${ticket}` : "", name, job, run.branch ?? ""].filter(Boolean).join(" · "),
    };
}

export type ResourcesHeavy = {
    title: string;
    // "2 slots of 2".
    count: string;
    rows: ResourcesRow[];
    // The holders that belong to another workspace's agents, counted, not named; null when there are none.
    others: string;
    // When nothing runs, waits or is taken elsewhere.
    empty: string;
};

export function resourcesHeavy(view: ResourcesView, w: ResourcesWords, o: ResourcesOptions): ResourcesHeavy {
    const { slots } = view;
    const holders = list(slots.holders);
    // An idle slot is named whatever workspace holds it: it holds up every run that waits, and the developer is the one who
    // can free it (#3063).
    const here = holders.filter((run) => isIdle(run) || !isElsewhere(run, o.workspaceId, o.elsewhere));
    const elsewhere = holders.length - here.length;
    const outside = list(slots.outside);
    const rows = [
        ...here.map((run, i) => rowOf("holder", run, i, w, o, view)),
        ...list(slots.small?.running).map((run, i) => rowOf("small", run, i, w, o, view)),
        ...list(slots.small?.queued).map((run, i) => rowOf("smallwaits", run, i, w, o, view)),
        ...[...list(slots.queued)]
            .sort((a, b) => (a.position ?? 0) - (b.position ?? 0))
            .map((run, i) => rowOf("queued", run, i, w, o, view)),
        ...outside.filter((run) => run.freed === true).map((run, i) => rowOf("freed", run, i, w, o, view)),
        ...outside.filter((run) => run.freed !== true).map((run, i) => rowOf("outside", run, i, w, o, view)),
    ];
    return {
        title: w.t("companion.resources.heavy.title"),
        count: w.tc("companion.resources.heavy.count", slots.inuse, { ceiling: slots.ceiling }),
        rows,
        others: elsewhere > 0 ? w.tc("companion.resources.row.elsewhere", elsewhere) : null,
        empty: rows.length === 0 && elsewhere === 0 ? w.tc("companion.resources.heavy.none", slots.ceiling) : null,
    };
}

// ── The agents' line and the reckoning ───────────────────────────────────────────────────────────────────────────────────

export type ResourcesAgentsLine = {
    // One mark per agent the computer takes: the ones at work first (running), then the places left (draft).
    dots: ("running" | "draft")[];
    // "4 working of 6 possible".
    words: string;
    // "2 more", empty when none may start.
    more: string;
};

export function resourcesAgentsLine(view: ResourcesView, w: ResourcesWords): ResourcesAgentsLine {
    const { agents } = view;
    const working = Math.max(0, agents.working);
    const max = Math.max(0, agents.max);
    const total = Math.min(MaxAgentDots, Math.max(working, max));
    const running = Math.min(working, total);
    return {
        dots: [
            ...Array.from({ length: running }, (): "running" => "running"),
            ...Array.from({ length: total - running }, (): "draft" => "draft"),
        ],
        words: w.t("companion.resources.agents.of", { working, max }),
        more: agents.available > 0 ? w.t("companion.resources.agents.more", { count: agents.available }) : "",
    };
}

// The line that says which numbers of the budget the developer set, and what automatic would give for each. Null when none.
function reckoningSet(view: ResourcesView, w: ResourcesWords): string {
    const ids = setSettingIds(view);
    if (ids.length === 0) {
        return null;
    }
    const list = ids.map((id) => {
        const setting = settingOf(view, id);
        return w.t(`companion.resources.how.set.${id}`, {
            value: valueWords(w, id, setting.value),
            auto: valueWords(w, id, setting.auto),
        });
    });
    return w.t("companion.resources.how.set.line", { list: list.join(", ") });
}

// What an agent takes: the default, what the agents at work now take, or what this computer learned of its own agents
// and since when.
function reckoningMemory(view: ResourcesView, w: ResourcesWords): string {
    const { machine, reserve, agents } = view;
    const vars = {
        total: w.fig(machine.memtotal / GiB),
        reserve: w.fig(reserve.mem / GiB),
        per: w.fig(agents.permem / GiB),
    };
    if (agents.permemfrom === "learned") {
        return w.t("companion.resources.how.memoryLearned", {
            ...vars,
            since: when(agents.permemsince, "dayLong", { locale: w.locale }),
        });
    }
    return w.t(
        agents.permemfrom === "measured" ? "companion.resources.how.memoryMeasured" : "companion.resources.how.memory",
        vars
    );
}

// The agents a place serves: a third of an agent's time in tests and builds, or what this computer learned of its own
// agents. Nothing when the developer set the number of agents, which the line "set by you" then says.
function reckoningAgents(view: ResourcesView, w: ResourcesWords): string {
    const { agents } = view;
    if (settingOf(view, "agents")?.set === true) {
        return null;
    }
    if (agents.perslotfrom === "learned" && agents.perslot > 0) {
        return w.t("companion.resources.how.agentsLearned", {
            share: Math.round(100 / agents.perslot),
            since: when(agents.perslotsince, "dayLong", { locale: w.locale }),
            perslot: agents.perslot,
            max: agents.max,
        });
    }
    return w.t("companion.resources.how.agents", { perslot: agents.perslot, max: agents.max });
}

// "How it is worked out": the budget in words, with this computer's numbers, one line per step, which shares were learned
// and since when, and which numbers the developer set.
export function resourcesReckoning(view: ResourcesView, w: ResourcesWords): string[] {
    const { machine, reserve, slots, agents } = view;
    const set = reckoningSet(view, w);
    if (!machine.known) {
        return [w.tc("companion.resources.how.unknown", slots.max, { max: agents.max }), set].filter(
            (line) => line != null
        );
    }
    const lines = [
        w.tc("companion.resources.how.cores", machine.cores, {
            cores: w.fig(machine.cores),
            reserve: w.fig(reserve.cores),
            heavy: w.fig(Math.max(0, machine.cores - reserve.cores)),
        }),
        w.tc("companion.resources.how.threads", slots.max, { threads: w.fig(slots.threads) }),
    ];
    if (machine.memtotal > 0) {
        lines.push(reckoningMemory(view, w));
    }
    lines.push(reckoningAgents(view, w), set);
    return lines.filter((line) => line != null);
}

// ── The disk ─────────────────────────────────────────────────────────────────────────────────────────────────────────────

// The compact warning of a volume short of space (under 5 GB free): builds and test runs may fail. Null when it is not, or
// when it could not be read.
export function resourcesDiskWarning(view: ResourcesView, w: ResourcesWords): string {
    const data = view.disk?.data;
    if (view.disk?.low !== true || data == null) {
        return null;
    }
    return w.t("companion.resources.callout.disk", { value: w.fig(data.free / GiB) });
}

// ── The block ────────────────────────────────────────────────────────────────────────────────────────────────────────────

export type ResourcesBlock = {
    count: string;
    tag: ResourcesTag;
    summary: string;
    warning: string;
    // The volume the data lives on is short of space; null when it is not.
    diskWarning: string;
    sentence: ResourcesSentence;
    meters: ResourcesMeter[];
    heavy: ResourcesHeavy;
    agents: ResourcesAgentsLine;
    reckoning: string[];
};

export function resourcesBlock(view: ResourcesView, o: ResourcesOptions): ResourcesBlock {
    const w = resourcesWords(o.locale);
    const line = resourcesLine(view, w, o.narrow);
    return {
        count: line.count,
        tag: line.tag,
        summary: resourcesSummary(view, w),
        warning: resourcesWarning(view, w),
        diskWarning: resourcesDiskWarning(view, w),
        sentence: resourcesSentence(view, w),
        meters: [cpuMeter(view, w), memMeter(view, w)].filter((meter) => meter != null),
        heavy: resourcesHeavy(view, w, o),
        agents: resourcesAgentsLine(view, w),
        reckoning: resourcesReckoning(view, w),
    };
}
