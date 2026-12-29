// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The security fix block at the top of the Integration list (FR-REV-036 AC17, #2591): which blocks the panel shows, in which
// of its steps, with what, and which of them holds the panel's one filled button. Pure, from the answer (securityblocks and
// securityfixes, #2588 and #2589): wavesrv starts, follows and stops the fix, this only says what to draw.
// The steps are the mockup's four (the first-time ask, working, ready to merge, after the merge) and the ones a fix has
// that the mockup does not draw: it waits for a place, it needs the developer, it was stopped, it failed.

import type { ReviewPr, ReviewsAnswer } from "./reviews-model";
import { sharedSecurityPrNumbers, type SecurityAdvisory, type SecurityBlock } from "./reviews-security-model";
import {
    isSecurityFixPr,
    isSecurityUnblockActed,
    mergedSecurityFixes,
    securityFixOfBlock,
    securityFixUnblocks,
    type SecurityFix,
    type SecurityFixConsent,
    type SecurityUnblocked,
} from "./security-fix-model";

// How long a merged fix still stands for its advisories, and the panel says what its merge unblocked: the scan on the trunk
// turns green only after its own run. Must match mergedCovers in pkg/molten/secfix/fix.go.
export const SecurityFixMergedShownMs = 3 * 60 * 60 * 1000;

// ask: no fix stands for the block (the developer launches it; the first time, the ask is three buttons); waiting: it waits
// for a place for its agent; working: its agent works; needsyou: the agent or MoltenTerm waits for the developer; ready: its
// pull request can be merged; merged: it landed and the blocked pull requests resume; stopped and failed: it ended, and is
// never started again on its own.
export type SecurityBlockStep = "ask" | "waiting" | "working" | "needsyou" | "ready" | "merged" | "stopped" | "failed";

export type SecurityFixBlockView = {
    // The block's fingerprint (a merged fix's own, once the block is gone): what "See the alert" brings into view.
    key: string;
    step: SecurityBlockStep;
    consent: SecurityFixConsent;
    // Null once the scan is green again and only the merged fix is left to tell.
    block: SecurityBlock;
    fix: SecurityFix;
    advisories: SecurityAdvisory[];
    // The pull requests the block holds (ask), or the ones the fix's merge unblocks (the other steps), by PR number.
    prs: number[];
    // The fix's own pull request, as the list holds it.
    pr: ReviewPr;
    // The developer is needed: it takes the panel's filled button.
    needsYou: boolean;
    // The fix's pull request is a draft again: the developer takes it out of draft, MoltenTerm does not do it twice.
    draftAgain: boolean;
};

// A version read as its numbers: "1.7.0", "v1.7.0", "2.1.3-beta.1". null when it starts with no number.
function versionParts(version: string): [number, number, number] {
    const m = /^v?(\d+)(?:\.(\d+))?(?:\.(\d+))?/.exec((version ?? "").trim());
    return m == null ? null : [Number(m[1]), Number(m[2] ?? 0), Number(m[3] ?? 0)];
}

// The line of a version, the way a fix is made for it: the major, and below 1.0 the minor too (0.4 and 0.5 are two lines).
function versionLine(parts: [number, number, number]): string {
    return parts[0] > 0 ? String(parts[0]) : `0.${parts[1]}`;
}

function atLeast(a: [number, number, number], b: [number, number, number]): boolean {
    for (let i = 0; i < 3; i++) {
        if (a[i] !== b[i]) {
            return a[i] > b[i];
        }
    }
    return true;
}

// Which of two versions is higher, by their numbers: negative when a is lower, positive when it is higher. A version that
// reads as no number ("main") is lower than any that does.
export function compareVersions(a: string, b: string): number {
    const x = versionParts(a);
    const y = versionParts(b);
    if (x == null || y == null) {
        return x == null && y == null ? 0 : x == null ? -1 : 1;
    }
    for (let i = 0; i < 3; i++) {
        if (x[i] !== y[i]) {
            return x[i] - y[i];
        }
    }
    return 0;
}

// The fixed versions the panel shows for an advisory (FR-REV-036 AC12): the database lists one for each affected line of the
// package (a 1.x and a 2.x fix, say), and the fix bumps to the one of the installed line, never below the installed version.
// That one when it can be told; every one of them when the installed version is not known, reads as no number, or no listed
// fix is on its line.
export function advisoryFixedVersions(advisory: SecurityAdvisory): string[] {
    const listed = (advisory?.fixes ?? []).length > 1 ? advisory.fixes : advisory?.fixed ? [advisory.fixed] : [];
    if (listed.length < 2) {
        return [...listed];
    }
    const installed = versionParts(advisory.version);
    if (installed == null) {
        return [...listed];
    }
    const line = versionLine(installed);
    const own = listed.filter((fixed) => {
        const parts = versionParts(fixed);
        return parts != null && versionLine(parts) === line && atLeast(parts, installed);
    });
    return own.length > 0 ? own : [...listed];
}

// The ticket of an open pull request of the answer, 0 when it has none (#2712): the block names a pull request the way its
// card does, "#2700 · PR #2706", so the two can be matched.
export function securityPrTicket(answer: ReviewsAnswer, number: number): number {
    const pr = [...(answer?.ready ?? []), ...(answer?.drafts ?? [])].find((p) => p.number === number);
    return pr?.ticket != null && pr.ticket > 0 ? pr.ticket : 0;
}

// What the developer can still hide: the ask ("Later") and what the merge unblocked ("Hide").
export type SecurityFixHidden = { later: (key: string) => boolean; dismissed: (key: string) => boolean };

const NothingHidden: SecurityFixHidden = { later: () => false, dismissed: () => false };

const NeedsYou = new Set<SecurityBlockStep>(["ask", "needsyou", "ready", "failed"]);

// The key a hidden merged fix is remembered by: a later fix of the same advisories is another one.
export function mergedFixKey(fix: SecurityFix): string {
    return `${fix.fingerprint}:${fix.mergedat ?? fix.updatedat}`;
}

// The fix's pull request is a draft again (FR-REV-036 AC12): wavesrv records it as needing the developer, with the reason
// "notready", once MoltenTerm took the pull request out of draft (the call was seen to work, or was made twice) and it is a
// draft anyway. The other "notready" needs (the call failed, the local CI has not run) are not that: no call was seen to
// work. The panel never says "ready" for it: "ready" is wavesrv's word that the pull request is not a draft, and the list's
// own draft flag is not asked, since the list may lag a poll behind the call that just took the pull request out of draft.
function isDraftAgain(fix: SecurityFix): boolean {
    return (
        fix?.state === "needsyou" &&
        fix.reason === "notready" &&
        (fix.readyconfirmed === true || fix.readyretried === true)
    );
}

function stepOf(fix: SecurityFix): SecurityBlockStep {
    switch (fix?.state) {
        case "waiting":
            return "waiting";
        case "working":
            return "working";
        case "needsyou":
            return "needsyou";
        case "ready":
            return "ready";
        case "merged":
            return "merged";
        case "stopped":
            return "stopped";
        case "failed":
            return "failed";
    }
    return "ask";
}

function mergedStillShown(fix: SecurityFix, now: number): boolean {
    return now - (fix.mergedat ?? fix.updatedat) < SecurityFixMergedShownMs;
}

function prOfFix(answer: ReviewsAnswer, fix: SecurityFix): ReviewPr {
    if (fix?.pr == null || fix.pr <= 0) {
        return null;
    }
    return [...(answer?.ready ?? []), ...(answer?.drafts ?? [])].find((pr) => pr.number === fix.pr) ?? null;
}

function viewOf(
    answer: ReviewsAnswer,
    block: SecurityBlock,
    fix: SecurityFix,
    consent: SecurityFixConsent
): SecurityFixBlockView {
    const step = stepOf(fix);
    const advisories = block?.advisories ?? (fix?.ids ?? []).map((id): SecurityAdvisory => ({ id }));
    const prs =
        fix == null
            ? sharedSecurityPrNumbers(block)
            : step === "merged" && (fix.unblocks?.length ?? 0) > 0
              ? fix.unblocks
              : securityFixUnblocks(answer, fix);
    return {
        key: block?.fingerprint ?? fix.fingerprint,
        step,
        consent,
        block,
        fix,
        advisories,
        prs,
        pr: prOfFix(answer, fix),
        needsYou: NeedsYou.has(step),
        draftAgain: isDraftAgain(fix),
    };
}

function union<T>(a: readonly T[], b: readonly T[], keyOf: (item: T) => string): T[] {
    const seen = new Set(a.map(keyOf));
    return [...a, ...b.filter((item) => !seen.has(keyOf(item)))];
}

// Two blocks one fix stands for are one card (#3064): the advisories and pull requests of both, under the first's key, so
// "Stop" or "See the alert" never stands twice for one fix and nothing either block held is lost.
function joinedView(view: SecurityFixBlockView, block: SecurityBlock): SecurityFixBlockView {
    const advisoryKey = (advisory: SecurityAdvisory) => `${advisory.id}\u0000${advisory.package ?? ""}`;
    const joined: SecurityBlock = {
        ...view.block,
        advisories: union(view.block.advisories, block.advisories, advisoryKey),
        prs: union(view.block.prs, block.prs, (pr) => String(pr.number)),
        trunkfailing: view.block.trunkfailing || block.trunkfailing,
        trunknamed: view.block.trunknamed || block.trunknamed,
        trunkrun: Math.max(view.block.trunkrun ?? 0, block.trunkrun ?? 0) || undefined,
    };
    const fix = view.fix;
    const own = (fix.unblocks?.length ?? 0) > 0 && view.step === "merged";
    const more = own ? [] : sharedSecurityPrNumbers(block).filter((number) => !isSecurityFixPr(fix, number));
    return {
        ...view,
        block: joined,
        advisories: union(view.advisories, block.advisories, advisoryKey),
        prs: union(view.prs, more, String),
    };
}

// securityFixBlocks: the blocks the panel shows, at the top of the list: each shared block with the fix that stands for it,
// then the fixes that merged lately and whose blocked pull requests are still to resume. A merged fix with nothing to
// unblock, or one the developer hid, shows nothing; a block whose merged fix is old asks again. Blocks one fix stands for
// are one card. now: Unix ms.
export function securityFixBlockViews(
    answer: ReviewsAnswer,
    consent: SecurityFixConsent,
    now: number,
    hidden: SecurityFixHidden = NothingHidden
): SecurityFixBlockView[] {
    const views: SecurityFixBlockView[] = [];
    const told = new Set<string>();
    // The card each fix already has, by the fix; -1 when its card is hidden.
    const cardOf = new Map<SecurityFix, number>();
    for (const block of answer?.securityblocks ?? []) {
        if (!block.shared || told.has(block.fingerprint)) {
            continue;
        }
        let fix = securityFixOfBlock(answer, block);
        if (fix?.state === "merged" && !mergedStillShown(fix, now)) {
            fix = null;
        }
        if (fix != null && cardOf.has(fix)) {
            const at = cardOf.get(fix);
            if (at >= 0) {
                views[at] = joinedView(views[at], block);
            }
            continue;
        }
        if (fix?.state === "merged") {
            told.add(fix.fingerprint);
            const view = viewOf(answer, block, fix, consent);
            const shown = view.prs.length > 0 && !hidden.dismissed(mergedFixKey(fix));
            cardOf.set(fix, shown ? views.length : -1);
            if (shown) {
                views.push(view);
            }
            continue;
        }
        const view = viewOf(answer, block, fix, consent);
        if (view.step === "ask" && hidden.later(view.key)) {
            continue;
        }
        if (fix != null) {
            cardOf.set(fix, views.length);
        }
        views.push(view);
    }
    for (const fix of mergedSecurityFixes(answer)) {
        if (told.has(fix.fingerprint) || !mergedStillShown(fix, now) || hidden.dismissed(mergedFixKey(fix))) {
            continue;
        }
        told.add(fix.fingerprint);
        const view = viewOf(answer, null, fix, consent);
        if (view.prs.length > 0) {
            views.push(view);
        }
    }
    const first = views.find((view) => view.needsYou);
    return views.map((view) => ({ ...view, needsYou: view.needsYou && view === first }));
}

// The key of the block that holds the panel's one filled button, null when none needs the developer: only the first block
// that does, the others stay calm.
export function securityFilledBlock(views: readonly SecurityFixBlockView[]): string {
    return views.find((view) => view.needsYou)?.key ?? null;
}

// What a merged fix's blocked pull request is doing now (FR-REV-036 AC17, the mockup's fourth step): what the step after the
// merge did with it (#2590: Fix.Unblocked, one outcome for each pull request), and what the list says of it, which is the
// truth of its checks: they run, are green, failed, or still wait for the pull request to be brought onto the fixed trunk.
// starting: the step just brought it back and its checks have not started yet, the list still holds the failure of the old head.
export type SecurityUnblockProgress = "running" | "green" | "red" | "waiting" | "starting" | "gone";

// running: the step after the merge works on the block now (the fix says unblocking), none: it did not (a fix MoltenTerm only
// followed had nothing to bring back, or a merge seen before the step existed), done: it ended and said what it did.
export type SecurityUnblockPhase = "none" | "running" | "done";

export function securityUnblockPhase(fix: SecurityFix): SecurityUnblockPhase {
    if (fix?.unblocking === true) {
        return "running";
    }
    return (fix?.unblockedat ?? 0) > 0 || (fix?.unblocked ?? []).length > 0 ? "done" : "none";
}

// The sentence under the title of a merged fix: the step works on them, it did what it could on every pull request (all), on
// some of them only (some), on none (none), or the fix carries nothing of it (unknown: the pull requests resume).
export type SecurityUnblockSummary = "unknown" | "running" | "all" | "some" | "none";

export function securityUnblockSummary(fix: SecurityFix): SecurityUnblockSummary {
    const phase = securityUnblockPhase(fix);
    if (phase === "none") {
        return "unknown";
    }
    if (phase === "running") {
        return "running";
    }
    const told = securityUnblockOutcomes(null, fix).filter((item) => item.outcome !== "gone");
    if (told.length === 0) {
        return "unknown";
    }
    const acted = told.filter((item) => isSecurityUnblockActed(item)).length;
    return acted === told.length ? "all" : acted > 0 ? "some" : "none";
}

// What the step after the merge did with each pull request of the block (#2590), in the order it took them.
export function securityUnblockOutcomes(_answer: ReviewsAnswer, fix: SecurityFix): SecurityUnblocked[] {
    return fix?.unblocked ?? [];
}

export type SecurityUnblockRow = {
    pr: number;
    progress: SecurityUnblockProgress;
    outcome?: SecurityUnblocked;
    // The step works on the block and has not said what it does with this one yet.
    pending: boolean;
};

// securityUnblockRows: one row per pull request the merged fix unblocked, in the order of the block, then the ones the step
// told of that the block no longer holds.
export function securityUnblockRows(
    answer: ReviewsAnswer,
    fix: SecurityFix,
    outcomes: readonly SecurityUnblocked[] = securityUnblockOutcomes(answer, fix)
): SecurityUnblockRow[] {
    const listed = [...(answer?.ready ?? []), ...(answer?.drafts ?? [])];
    const running = securityUnblockPhase(fix) === "running";
    const numbers = [...(fix?.unblocks ?? [])];
    for (const outcome of outcomes) {
        if (!numbers.includes(outcome.pr)) {
            numbers.push(outcome.pr);
        }
    }
    return numbers.map((number) => {
        const outcome = outcomes.find((o) => o.pr === number);
        let progress = progressOf(listed.find((p) => p.number === number));
        if (progress === "waiting" && (outcome?.outcome === "updated" || outcome?.outcome === "rerun")) {
            progress = "starting";
        }
        return { pr: number, progress, pending: running && outcome == null, ...(outcome != null ? { outcome } : {}) };
    });
}

export type SecurityUnblockMark = "running" | "ready" | "blocked" | "draft";

// The mark of a row, the heat scale: amber while something runs for it, green when its checks passed, red when it is the
// developer's (it conflicts, it could not be brought back, its checks failed), grey when it waits for someone else.
export function securityUnblockMark(row: SecurityUnblockRow): SecurityUnblockMark {
    switch (row.outcome?.outcome) {
        case "handed":
            return "running";
        case "queued":
        case "waits":
        case "gone":
            return "draft";
        case "conflicts":
        case "failed":
            return "blocked";
    }
    switch (row.progress) {
        case "running":
        case "starting":
            return "running";
        case "green":
            return "ready";
        case "red":
            return "blocked";
    }
    return "draft";
}

function progressOf(pr: ReviewPr): SecurityUnblockProgress {
    if (pr == null) {
        return "gone";
    }
    const ci = pr.ci;
    if ((ci?.pending ?? 0) > 0 || ci?.state === "pending") {
        return "running";
    }
    if (pr.securityblock != null && (ci?.failure ?? 0) > 0) {
        return "waiting";
    }
    if ((ci?.failure ?? 0) > 0) {
        return "red";
    }
    return "green";
}
