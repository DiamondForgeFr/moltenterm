// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The local CI's data on the panel side (FR-MC-011): mirrors pkg/molten/mission/ci.go. Kept apart from the components
// so the rules can be tested without the app.

import type { ServerText } from "../i18n/server-text";
import { labelRecord } from "./mission-i18n";

export type CiStatus = "running" | "success" | "failure" | "cancelled" | "interrupted" | "queued";
export type CiVerdictStatus = "success" | "failure" | "missing" | "running";

// Where a job of a run ran (#2980, #2984): this computer, or the remote CI.
export type CiPlace = "local" | "remote";

// A job of the remote CI that gave a job of the run its verdict, as the run's record keeps it for the History (#2984):
// its workflow's file, its own name, its run and its page, and how it ended (status in the words of every source). "stopped":
// the run does not follow it any more (another job gave a red verdict, the wait ran out, the run was cancelled or GitHub
// cancelled the job), and says neither that it passed nor that it failed.
export type CiRemoteJob = {
    file?: string;
    name: string;
    runid: number;
    url?: string;
    status: "todo" | "running" | "waiting" | "done" | "failed" | "stopped";
    conclusion?: string;
};

export type CiJobRecord = {
    name: string;
    title?: string;
    lane?: string;
    status: CiStatus;
    startedat?: number;
    finishedat?: number;
    exit?: number;
    // Why a queued job has not started: its lane waits for a heavy-work slot (#2768). A job that runs remote says what it
    // waits for (its push, its remote run).
    wait?: string;
    waittext?: ServerText;
    // Where the job ran (#2980, #2984) and why when it could have run elsewhere; for a remote one, the run that ran it
    // ("github-actions run 42"), its page, and the remote jobs that stood for it. Back: it started remote and ran here.
    place?: CiPlace;
    why?: string;
    whytext?: ServerText;
    where?: string;
    // The label of the project's own machine that ran the remote jobs (#2982), when one did: the panel names it where it
    // would say GitHub.
    runner?: string;
    url?: string;
    remote?: CiRemoteJob[];
    back?: boolean;
    // The job did not run: its green verdict on the same tree was kept (#2988), made on reusedfrom when known.
    reused?: boolean;
    reusedfrom?: string;
};

export type CiRunRecord = {
    id: string;
    dir: string;
    sha: string;
    tree: string;
    branch?: string;
    detached?: boolean;
    heads?: string[];
    startedat: number;
    finishedat?: number;
    status: CiStatus;
    force?: boolean;
    only?: string[];
    jobs: CiJobRecord[];
    error?: string;
    errortext?: ServerText;
};

export type CiBranch = { name: string; sha: string; date: number; verdict: CiVerdictStatus };

export type CiState = { runs: CiRunRecord[]; running?: string; branches: CiBranch[]; current?: string };

export const CiPrepareJob = "prepare";

export const CiStatusLabels: Record<CiStatus, string> = labelRecord("mc.ci.status", [
    "running",
    "success",
    "failure",
    "cancelled",
    "interrupted",
    "queued",
]);

export function upsertCiRun(runs: CiRunRecord[], run: CiRunRecord): CiRunRecord[] {
    const rest = (runs ?? []).filter((r) => r.id !== run.id);
    return [run, ...rest].sort((a, b) => b.startedat - a.startedat);
}

// The job a run opens on: the one picked, else the failed one, else the running one, else the first.
export function defaultCiJob(run: CiRunRecord, picked: string): string {
    if (run == null) {
        return null;
    }
    if (picked && (picked === CiPrepareJob || run.jobs.some((j) => j.name === picked))) {
        return picked;
    }
    if (run.error) {
        return CiPrepareJob;
    }
    return (
        run.jobs.find((j) => j.status === "failure")?.name ??
        run.jobs.find((j) => j.status === "running")?.name ??
        run.jobs[0]?.name ??
        CiPrepareJob
    );
}

// What the CI says about a branch as it is now, by the rule the Project's Now card reads for develop (#234): a run
// under way on the branch, else the result of the last run of its current commit, else the verdict kept for its code.
// A run of an older commit says nothing about the branch today, so it only shows as `last`.
export type BranchCi = {
    status: CiStatus | CiVerdictStatus;
    source: "running" | "run" | "verdict" | "none";
    running: CiRunRecord;
    // The branch's last run out of the queue, whichever commit it ran on.
    last: CiRunRecord;
};

export function branchCi(ci: CiState, name: string): BranchCi {
    const runs = (ci?.runs ?? []).filter((r) => r.branch === name);
    const running = ci?.running ? (runs.find((r) => r.id === ci.running) ?? null) : null;
    const last = runs.find((r) => r.status !== "queued") ?? null;
    if (running) {
        return { status: "running", source: "running", running, last };
    }
    const branch = (ci?.branches ?? []).find((b) => b.name === name);
    if (last && (branch == null || !branch.sha || last.sha === branch.sha)) {
        return { status: last.status, source: "run", running, last };
    }
    const verdict = branch?.verdict;
    if (verdict === "success" || verdict === "failure" || verdict === "running") {
        return { status: verdict, source: "verdict", running, last };
    }
    return { status: "missing", source: "none", running, last };
}

export function branchMark(status: CiStatus | CiVerdictStatus): string {
    switch (status) {
        case "success":
            return " ✓";
        case "failure":
            return " ✗";
        case "running":
            return " …";
    }
    return "";
}

export function shortSha(sha: string): string {
    return (sha ?? "").slice(0, 7);
}

// What a run tested (#1072): its branch, or the detached commit with the branches at it; "no branch" only for records
// older than the label.
export function ciRunLabel(run: CiRunRecord, t: (key: string, vars?: Record<string, string>) => string): string {
    if (run.branch) {
        return run.branch;
    }
    if (!run.detached) {
        return t("mc.ciLocal.noBranch");
    }
    if (run.heads?.length) {
        return t("mc.ciLocal.detachedOn", { sha: shortSha(run.sha), branches: run.heads.join(", ") });
    }
    return t("mc.ciLocal.detached", { sha: shortSha(run.sha) });
}

export function ciRunDuration(run: Pick<CiRunRecord, "startedat" | "finishedat">, now: number): number {
    return (run.finishedat || now) - run.startedat;
}

export type AnsiSegment = { text: string; color?: string; bold?: boolean; dim?: boolean };

// Colours for the log pane, which is always dark.
const AnsiColors = [
    "#6b7280",
    "#f87171",
    "#4ade80",
    "#facc15",
    "#60a5fa",
    "#c084fc",
    "#22d3ee",
    "#e5e7eb",
    "#9ca3af",
    "#fca5a5",
    "#86efac",
    "#fde047",
    "#93c5fd",
    "#d8b4fe",
    "#67e8f9",
    "#ffffff",
];

// Splits a log into styled segments from its SGR colour codes; every other control sequence is dropped.
export function parseAnsi(text: string): AnsiSegment[] {
    const segments: AnsiSegment[] = [];
    let style: Omit<AnsiSegment, "text"> = {};
    // eslint-disable-next-line no-control-regex
    const pattern = /\x1b\[([0-9;?]*)([A-Za-z])|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[()][A-Za-z0-9]|\r(?!\n)/g;
    let last = 0;
    const push = (chunk: string) => {
        if (chunk === "") {
            return;
        }
        const prev = segments[segments.length - 1];
        if (prev && prev.color === style.color && !!prev.bold === !!style.bold && !!prev.dim === !!style.dim) {
            prev.text += chunk;
            return;
        }
        segments.push({ text: chunk, ...style });
    };
    for (const match of (text ?? "").matchAll(pattern)) {
        push(text.slice(last, match.index));
        last = match.index + match[0].length;
        if (match[2] !== "m") {
            continue;
        }
        const codes = match[1] === "" ? [0] : match[1].split(";").map((c) => Number(c));
        for (let i = 0; i < codes.length; i++) {
            const code = codes[i];
            if (code === 0) {
                style = {};
            } else if (code === 1) {
                style = { ...style, bold: true };
            } else if (code === 2) {
                style = { ...style, dim: true };
            } else if (code === 22) {
                style = { ...style, bold: false, dim: false };
            } else if (code === 39) {
                style = { ...style, color: undefined };
            } else if (code >= 30 && code <= 37) {
                style = { ...style, color: AnsiColors[code - 30] };
            } else if (code >= 90 && code <= 97) {
                style = { ...style, color: AnsiColors[code - 90 + 8] };
            } else if (code === 38 && codes[i + 1] === 5) {
                const n = codes[i + 2];
                style = { ...style, color: n < 16 ? AnsiColors[n] : undefined };
                i += 2;
            } else if (code === 38 && codes[i + 1] === 2) {
                const [r, g, b] = codes.slice(i + 2, i + 5);
                style = { ...style, color: `rgb(${r ?? 0}, ${g ?? 0}, ${b ?? 0})` };
                i += 4;
            }
        }
    }
    push((text ?? "").slice(last));
    return segments;
}
