// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Invented readings of the tune (#2983, FR-MC-052) for the preview server and the tests: the project atelier, the machine
// vps-atelier, the job Go tests. The words are the engine's own codes (server.resources.tune.*), so a preview shows the
// sentences the app would, in both languages. Nothing here is read from a computer or a project.

import type { TuneChange, TuneProposal, TuneResult, TuneSettled } from "./ci-tune-model";

export const TuneDir = "/projects/atelier";

export const TuneNow = new Date(2026, 11, 20, 14, 30, 0).getTime();

const Min = 60_000;

export const PlaceGoTests: TuneProposal = {
    id: "place:gotest",
    band: "placement",
    kind: "place",
    title: "Move Go tests to GitHub",
    titletext: { code: "resources.tune.title.placeRemote", vars: { job: "Go tests" } },
    why: "the repository is public, so GitHub runs it at no cost; Go tests took 9 min a run and waited 14 min for a heavy-work slot on average (14 of its last 20 runs).",
    whytext: {
        code: "resources.tune.why.placePublicWaits",
        vars: { job: "Go tests", duration: "9", wait: "14", waited: "14", runs: "20" },
    },
    gain: "about 23 min less per run on this computer.",
    gaintext: { code: "resources.tune.gain.freed", vars: { minutes: "23" } },
    key: "-23 min a run",
    keytext: { code: "resources.tune.key.freed", vars: { minutes: "23" } },
    job: "gotest",
    from: "local",
    to: "remote",
    figures: "place:gotest:remote:20",
    gainms: 23 * Min,
};

export const SlotsLower: TuneProposal = {
    id: "slots",
    band: "budget",
    kind: "slots",
    title: "Lower the heavy-work slots to 1",
    titletext: { code: "resources.tune.title.slots", vars: { slots: "1" } },
    why: "memory was under pressure in 16 of the last 20 runs (80 %), in 12 of them while two or more heavy runs went side by side.",
    whytext: {
        code: "resources.tune.why.slotsSide",
        vars: { pressured: "16", runs: "20", percent: "80", side: "12" },
    },
    gain: "12 of those 16 runs had two or more heavy runs side by side: with at most 1 at a time, fewer can.",
    gaintext: { code: "resources.tune.gain.slots", vars: { side: "12", pressured: "16", slots: "1" } },
    cost: "a second run waits for the first: 12 of the last 20 runs had two side by side.",
    costtext: { code: "resources.tune.cost.slots", vars: { overlap: "12", runs: "20" } },
    key: "80 % of runs under pressure",
    keytext: { code: "resources.tune.key.pressure", vars: { percent: "80" } },
    setting: "slots",
    before: 2,
    after: 1,
    figures: "slots:2:1:16:20",
};

export const DevTools: TuneProposal = {
    id: "devtools",
    band: "system",
    kind: "devtools",
    title: "List MoltenTerm and your terminal as developer tools",
    titletext: { code: "resources.tune.title.devTools" },
    why: "the system's malware check was among the 10 heaviest processes in 14 of the last 20 heavy runs.",
    whytext: { code: "resources.tune.why.devTools", vars: { found: "14", runs: "20" } },
    gain: "the check stops scanning each program a test run starts; the gain is not measured, only how often the check ran.",
    gaintext: { code: "resources.tune.gain.devTools" },
    cost: "programs started by MoltenTerm and by your terminal are no longer checked by the system for malware: a harmful program they start would not be caught.",
    costtext: { code: "resources.tune.cost.devTools" },
    pane: "devtools",
    figures: "devtools:14:20",
};

export const SecondPlace: TuneProposal = {
    id: "place:vitest",
    band: "placement",
    kind: "place",
    title: "Move Vitest to vps-atelier",
    titletext: { code: "resources.tune.title.placeRunner", vars: { job: "Vitest", runner: "vps-atelier" } },
    why: "vps-atelier is a machine of the project, online, and no fork's pull request can start a job on it; Vitest took 6 min a run (last 20 runs).",
    whytext: {
        code: "resources.tune.why.placeRunner",
        vars: { runner: "vps-atelier", job: "Vitest", duration: "6", runs: "20" },
    },
    gain: "about 6 min less per run on this computer.",
    gaintext: { code: "resources.tune.gain.freed", vars: { minutes: "6" } },
    key: "-6 min a run",
    keytext: { code: "resources.tune.key.freed", vars: { minutes: "6" } },
    job: "vitest",
    from: "loaded",
    to: "remote",
    runner: "vps-atelier",
    figures: "place:vitest:remote:20",
    gainms: 6 * Min,
};

export const AppliedCores: TuneSettled = {
    id: "cores",
    band: "budget",
    kind: "cores",
    state: "applied",
    at: TuneNow - 2 * Min,
    title: "Keep 3 cores for you instead of 2",
    titletext: { code: "resources.tune.title.cores", vars: { cores: "3", before: "2" } },
    note: "Cores kept for you set to 3.",
    notetext: { code: "resources.tune.note.cores", vars: { value: "3" } },
    undo: true,
};

export const DismissedIndexing: TuneSettled = {
    id: "indexing",
    band: "system",
    kind: "indexing",
    state: "dismissed",
    at: TuneNow - 5 * Min,
    title: "Keep the agents' worktrees out of search indexing",
    undo: false,
};

export function tuneReading(partial: Partial<TuneResult> = {}): TuneResult {
    return {
        dir: TuneDir,
        at: TuneNow,
        read: {
            runs: 20,
            days: 7,
            visibility: "public",
            runners: [{ label: "vps-atelier", state: "online" }],
            runnersknown: true,
            slots: 2,
            agents: 6,
            keptcores: 2,
            keptmem: 0,
            agentmem: 0,
            agentmemfrom: "",
        },
        proposals: [PlaceGoTests, SlotsLower, DevTools],
        settled: [],
        nothing: false,
        ...partial,
    };
}

export const NudgePublic: TuneChange = {
    signature: "visibility:public",
    kind: "visibility",
    message:
        "The repository became public: GitHub runs its jobs at no cost. MoltenTerm can propose where each job runs and a new heavy-work budget.",
    messagetext: { code: "resources.tune.nudge.public" },
};

export const NudgeWaits: TuneChange = {
    signature: "waits:gotest",
    kind: "waits",
    subject: "gotest",
    message: "Go tests waited for a heavy-work slot in 14 of its last 20 runs (14 min on average).",
    messagetext: {
        code: "resources.tune.nudge.waits",
        vars: { job: "Go tests", waited: "14", runs: "20", minutes: "14" },
    },
};
