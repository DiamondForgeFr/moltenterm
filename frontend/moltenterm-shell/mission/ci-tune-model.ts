// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The tune of the heavy-work budget and of the placements (#2983, FR-MC-052): what wavesrv's one engine (pkg/molten/tune)
// proposes, and the words of the Tune block of the Jobs tab, of the nudge above the CI/CD panel and of the companion's band.
// The window shows what the backend answers and never works a figure out: a proposal carries its reason, its gain and its cost
// in English and as codes (serverText words them in the interface language), and the figures it was read with, which an
// answer sends back so that a proposal that moved since is refused and read again.

import type { ServerText } from "../i18n/server-text";

// must match Band* in pkg/molten/tune/tune.go
export const TuneBands = ["placement", "budget", "system"] as const;
export type TuneBand = (typeof TuneBands)[number];

// must match Place* in pkg/molten/tune/tune.go
export type TunePlace = "local" | "remote" | "loaded";

// must match Kind* in pkg/molten/tune/tune.go
export type TuneKind = "place" | "slots" | "cores" | "agents" | "devtools" | "indexing";

// must match State* in pkg/molten/tune/tune.go
export type TuneState = "applied" | "dismissed" | "done";

export type TuneProposal = {
    id: string;
    band: TuneBand;
    kind: TuneKind;
    title: string;
    titletext?: ServerText;
    why: string;
    whytext?: ServerText;
    gain: string;
    gaintext?: ServerText;
    cost?: string;
    costtext?: ServerText;
    key?: string;
    keytext?: ServerText;
    job?: string;
    from?: TunePlace;
    to?: TunePlace;
    runner?: string;
    setting?: string;
    before?: number;
    after?: number;
    pane?: string;
    folders?: string[];
    figures?: string;
    gainms?: number;
};

export type TuneSettled = {
    id: string;
    band: TuneBand;
    kind: TuneKind;
    state: TuneState;
    at: number;
    title: string;
    titletext?: ServerText;
    note?: string;
    notetext?: ServerText;
    job?: string;
    to?: string;
    setting?: string;
    pane?: string;
    undo: boolean;
};

export type TuneRead = {
    runs: number;
    days: number;
    visibility?: string;
    runners: { label: string; state: string }[];
    runnersknown: boolean;
    slots: number;
    agents: number;
    keptcores: number;
    keptmem: number;
    agentmem: number;
    agentmemfrom: string;
};

// must match tune.Result in pkg/molten/tune/tune.go
export type TuneResult = {
    dir: string;
    at: number;
    read: TuneRead;
    proposals: TuneProposal[];
    settled: TuneSettled[];
    nothing: boolean;
    unreadable?: boolean;
};

// must match tune.Change in pkg/molten/tune/nudge.go
export type TuneChange = {
    signature: string;
    kind: string;
    subject?: string;
    message: string;
    messagetext?: ServerText;
    warn?: boolean;
};

export type TuneNudge = { dir: string; changes: TuneChange[] };

// A proposal needs this many runs behind it (tune.MinRuns): fewer, and the block says it rather than proposing.
export const TuneMinRuns = 5;

// must match CiTuneDismiss, CiTuneDone and CiTuneUndo in pkg/molten/mission/ci_tune.go
export type TuneAction = "dismiss" | "done" | "undo";

export function proposalsOf(result: TuneResult, band: TuneBand): TuneProposal[] {
    return (result?.proposals ?? []).filter((p) => p.band === band);
}

export function settledOf(result: TuneResult, band: TuneBand): TuneSettled[] {
    return (result?.settled ?? []).filter((s) => s.band === band);
}

// The bands that have something to show: a proposal still open or an answer still listed.
export function shownBands(result: TuneResult): TuneBand[] {
    return TuneBands.filter((band) => proposalsOf(result, band).length + settledOf(result, band).length > 0);
}

// A proposal that is applied from the system's own settings is opened there; every other one is applied in the window.
export function opensSettings(p: Pick<TuneProposal, "band">): boolean {
    return p.band === "system";
}

export function tooFewRuns(result: TuneResult): boolean {
    return result != null && result.read.runs < TuneMinRuns;
}

// The number the window writes back to the proposal's setting, as it is said in a confirmation: automatic is "auto".
export function settingValue(p: TuneProposal): string {
    return p.kind === "agents" ? "auto" : String(p.after ?? 0);
}

export function placeKey(place: TunePlace | undefined): string {
    return place === "remote" || place === "loaded" ? `mc.tune.place.${place}` : "mc.tune.place.local";
}

// The key of the band's word.
export function bandKey(band: TuneBand): string {
    return `mc.tune.bands.${band}`;
}

// The id of a proposal, as a safe piece of a test id or a key.
export function tuneKeyOf(id: string): string {
    return id.replace(/[^a-z0-9]+/gi, "-");
}

// How many proposals are open: the count the toolbar, the companion's tag and the block's pill show.
export function openCount(result: TuneResult): number {
    return result?.proposals?.length ?? 0;
}
