// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What the Build local menu says (FR-MC-012): mirrors BuildsFacts in pkg/molten/mission/builds.go. Kept apart from the
// components so the wording can be tested without the app.

import { t, tCount } from "../i18n/i18n";
import { ServerText, serverText } from "../i18n/server-text";
import { ago } from "../time-format";
import { CiVerdictStatus } from "./ci-model";
import type { BuildVerify } from "./mission-model";

export type BuildManifest = {
    productName?: string;
    version?: string;
    buildId?: number;
    builtAt?: string;
    commit: string;
    // The branch the commit was taken from: the trunk or a release line (FR-REL-009); absent in a manifest written before
    // the gold recorded it.
    branch?: string;
    app?: string;
    notes?: any[];
};

// What a build is made from, and what a gold for a release freezes first (FR-REL-009): the options a build run takes
// besides its declaration. Must match RunRequest in pkg/molten/mission/runs.go.
export type BuildSource = "line" | "trunk";

export type BuildStart = {
    source?: BuildSource;
    freeze?: string;
    commit?: string;
};

// Must match release.ReleaseLine in pkg/molten/release/releaseline.go.
export type ReleaseLineFacts = { name: string; version: string; commit: string };

// Must match release.FixesSince in pkg/molten/release/goldsource.go, and GoldMarker in pkg/molten/mission/builds_source.go.
export type GoldMarkerFacts = {
    commit: string;
    branch?: string;
    current: boolean;
    known: boolean;
    online: boolean;
    count: number;
    tickets?: number[];
};

// Must match release.NextRelease.
export type NextReleaseFacts = { version: string; milestone: string; url?: string; opencount: number };

// Must match release.FreezePreview: what the confirmation of a gold for a release says before anything is created.
export type GoldFreezePreview = {
    version: string;
    line: string;
    milestone: string;
    url?: string;
    commit: string;
    subject?: string;
    since?: string;
    tickets: { number: number; title?: string; types?: string[] }[];
    moretickets?: number;
    open: { number: number; title: string; url: string }[];
    // The open milestones an open ticket can move to, the next one first.
    moves?: { number: number; title: string }[];
    opencount: number;
    // What a freeze asks for (FR-REL-010): the commit it takes by default and where that comes from, and the trunk's head
    // when it is another commit, with the commits it holds past the default one. Absent for a gold built for a release.
    defaultcommit?: string;
    defaultsubject?: string;
    defaultkind?: "gold" | "release" | "named" | "head";
    head?: string;
    headsubject?: string;
    headahead?: number;
};

export type BuildFacts = {
    id: string;
    title?: string;
    description?: string;
    kind?: string;
    verify?: string;
    artifact?: string;
    manifest?: string;
    last?: BuildManifest;
};

export type BuildsFacts = {
    trunk?: string;
    trunksha?: string;
    ci?: { status: CiVerdictStatus; failed?: string[]; missing?: string[]; sha: string };
    fetcherror?: string;
    builds: BuildFacts[];
    // What a gold is built from (FR-REL-009): the open release line and the trunk's changes since it was cut, the source
    // kept for the project, the installed gold against the line, and with no line open the milestone a gold for a release
    // would freeze. lineerror: the line could not be read, so the builds start from the trunk.
    line?: ReleaseLineFacts;
    trunkchanges?: number;
    source?: BuildSource;
    gold?: GoldMarkerFacts;
    next?: NextReleaseFacts;
    lineerror?: string;
};

export function lastBuildLine(last: BuildManifest, now: number): string {
    if (last == null) {
        return t("mc.builds.neverBuilt");
    }
    const age = last.builtAt ? ago(last.builtAt, now) : "";
    const commit = last.commit.slice(0, 7);
    if (last.branch) {
        return age
            ? t("mc.builds.lastAgeOn", { age, branch: last.branch, commit })
            : t("mc.builds.lastOn", { branch: last.branch, commit });
    }
    return age ? t("mc.builds.lastAge", { age, commit }) : t("mc.builds.last", { commit });
}

// The source the next build starts from: the open line unless the developer kept the trunk; with no line, the trunk.
export function effectiveSource(facts: BuildsFacts): BuildSource {
    return facts?.line != null && facts.source !== "trunk" ? "line" : "trunk";
}

// The gold build a gold for the next release is made with: offered only with no release line open and a milestone to
// freeze (FR-REL-009 AC-3), and for the build the caller asked for, when it asked for one alone.
export function goldForRelease(facts: BuildsFacts, only?: string): BuildFacts {
    if (facts?.next == null || facts.line != null) {
        return null;
    }
    const gold = (facts.builds ?? []).find((b) => b.kind === "gold");
    return gold != null && (only == null || only === gold.id) ? gold : null;
}

// The words of a release line for the developer: "RC 1.2.0" from its version, never its branch name.
export function lineTitle(line: ReleaseLineFacts): string {
    return t("mc.builds.source.line", { version: line.version });
}

export function shortSha(sha: string): string {
    return (sha ?? "").slice(0, 7);
}

// The trunk's head and how far it went on since the line was cut, under the trunk's name in the source choice; "" when
// neither is known.
export function trunkAheadLine(facts: BuildsFacts): string {
    const count = facts?.trunkchanges ?? 0;
    const parts = [shortSha(facts?.trunksha)].filter((s) => s);
    if (count > 0) {
        parts.push(tCount("mc.builds.source.ahead", count));
    }
    return parts.join(" · ");
}

export function lineHeadLine(line: ReleaseLineFacts): string {
    return [line.name, shortSha(line.commit)].filter((s) => s).join(" · ");
}

// Where the installed gold stands against the open release line (AC-5 of FR-REL-009), as the Project panel says it: up to
// date, behind (how many fixes came since, and which tickets), built from another branch, or not known. A gold being built
// is the build run's own state, which the panel reads from the runs.
export type GoldMarkerView = {
    state: "current" | "behind" | "other" | "unknown";
    // "rc-1.2.0 · 7c2e4b1": what the installed gold was built from.
    built: string;
    // What it says about the line, in words.
    since: string;
};

export function goldMarkerView(facts: BuildsFacts): GoldMarkerView {
    const line = facts?.line;
    const gold = facts?.gold;
    if (line == null || gold == null) {
        return null;
    }
    const built = [gold.branch, shortSha(gold.commit)].filter((s) => s).join(" · ");
    if (gold.current || (gold.known && gold.online && gold.count === 0)) {
        return { state: "current", built, since: t("project.gold.current", { line: line.name }) };
    }
    if (!gold.known) {
        return { state: "unknown", built, since: t("project.gold.unknown", { line: line.name }) };
    }
    if (!gold.online) {
        return { state: "other", built, since: t("project.gold.other", { line: line.name }) };
    }
    const tickets = (gold.tickets ?? []).map((n) => `#${n}`).join(", ");
    return {
        state: "behind",
        built,
        since: tickets
            ? tCount("project.gold.behindTickets", gold.count, { tickets })
            : tCount("project.gold.behind", gold.count),
    };
}

// What the CI says about the trunk, for a build the CI gates. A red job runs again before the build, which stops only
// if it fails again.
// A build that accepts GitHub's CI ("ci") may not run the local one at all, so it does not promise it (#2277).
export function ciLine(facts: BuildsFacts, verify?: string): string {
    if (facts?.line != null && effectiveSource(facts) === "line") {
        return t(verify === "ci-local" ? "mc.builds.ciFirstLineLocal" : "mc.builds.ciFirstLine", {
            line: facts.line.name,
        });
    }
    const trunk = facts?.trunk || t("mc.builds.theTrunk");
    switch (facts?.ci?.status) {
        case "success":
            return t("mc.builds.ciGreen", { trunk });
        case "failure":
            return t("mc.builds.ciRed", { trunk, jobs: (facts.ci.failed ?? []).join(", ") });
        case "running":
            return t("mc.builds.ciRunning", { trunk });
    }
    return t(verify === "ci-local" ? "mc.builds.ciFirst" : "mc.builds.ciFirstGithub", { trunk });
}

// How the Verify phase went, in a line the build's row keeps for the whole run (#2277); empty before it started.
export function verifyLine(verify: BuildVerify): string {
    switch (verify?.by) {
        case "github":
            return tCount("mc.builds.verify.github", verify.jobs ?? 0, {
                run: String(verify.runid ?? ""),
                sha: verify.sha ?? "",
            });
        case "waiting":
            return verify.total
                ? t("mc.builds.verify.waiting", {
                      run: String(verify.runid ?? ""),
                      done: verify.done ?? 0,
                      total: verify.total,
                  })
                : t("mc.builds.verify.waitingStart", { run: String(verify.runid ?? "") });
        case "local":
            return t("mc.builds.verify.notUsed", { reason: serverText(verify.whytext, verify.why) });
    }
    return "";
}

export function buildCardTitle(projectName: string, build: Pick<BuildFacts, "id" | "title">): string {
    const title = build.title || build.id;
    return title.toLowerCase().startsWith(projectName.toLowerCase()) ? title : `${projectName} ${title}`;
}

// The local build panel (FR-MC-013): what a build run shows, derived from its record, the phases its build declares
// and the manifest delivered.

export type BuildPhaseDef = { id: string; title?: string; text?: string };
export type BuildPhaseStatus = "todo" | "running" | "done" | "failed";

export type BuildRunInput = {
    state: "running" | "success" | "failure" | "cancelled" | "lost";
    phases: string[];
    startedat: number;
    commit?: string;
    stopped?: string;
    stoppedtext?: ServerText;
    verify?: BuildVerify;
};

export type BuildRunView = {
    phases: { id: string; title: string; status: BuildPhaseStatus }[];
    line: string;
    // How the commit was verified, kept under the line for the whole run.
    verification: string;
    delivered: BuildManifest;
    showLog: boolean;
};

function phaseTitle(phase: BuildPhaseDef): string {
    return phase.title || phase.id.charAt(0).toUpperCase() + phase.id.slice(1);
}

// The delivered build is this run's when its manifest names the run's commit and was written after it started.
export function deliveredBy(run: BuildRunInput, manifest: BuildManifest): BuildManifest {
    if (run.state !== "success" || manifest == null || !run.commit || manifest.commit !== run.commit) {
        return null;
    }
    const builtAt = Date.parse(manifest.builtAt ?? "");
    return builtAt >= run.startedat - 60_000 ? manifest : null;
}

export function buildRunView(run: BuildRunInput, declared: BuildPhaseDef[], manifest: BuildManifest): BuildRunView {
    const defs: BuildPhaseDef[] = declared?.length ? declared : [...new Set(run.phases)].map((id) => ({ id }));
    const ids = defs.map((d) => d.id);
    const seen = run.phases.filter((p) => ids.includes(p));
    const current = seen.length ? ids.indexOf(seen[seen.length - 1]) : 0;
    const done = run.state === "success";
    const phases = defs.map((def, i) => {
        let status: BuildPhaseStatus = "todo";
        if (done || i < current) {
            status = "done";
        } else if (i === current) {
            status = run.state === "running" ? "running" : "failed";
        }
        return { id: def.id, title: phaseTitle(def), status };
    });
    const at = defs[current] ? phaseTitle(defs[current]) : t("mc.builds.theBuild");
    const delivered = deliveredBy(run, manifest);
    let line = defs[current]?.text ?? "";
    if (done) {
        line = delivered
            ? t("mc.builds.delivered", {
                  product: delivered.productName ?? "",
                  version: delivered.version ?? "",
                  commit: delivered.commit.slice(0, 7),
                  count: (delivered.notes ?? []).length,
              }).replace(/\s+/g, " ")
            : t("mc.builds.built");
    } else if (run.state === "failure" && run.stopped) {
        line = serverText(run.stoppedtext, run.stopped);
    } else if (run.state === "failure") {
        line = t("mc.builds.failedDuring", { phase: at });
    } else if (run.state === "lost") {
        line = t("mc.builds.lostDuring", { phase: at });
    } else if (run.state === "cancelled") {
        line = t("mc.builds.cancelledDuring", { phase: at });
    }
    return { phases, line, verification: verifyLine(run.verify), delivered, showLog: !done };
}
