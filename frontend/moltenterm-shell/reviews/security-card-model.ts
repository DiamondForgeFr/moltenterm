// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What a shared security block says on the cards of the Integration panel (FR-REV-036 AC15 to AC17, FR-REV-001): the
// pull requests whose failed dependency scan is not their own, and the pull request of a security fix. Pure, from the
// answer: the card state (reviews-card-model.ts), the merge order (reviews-queue-model.ts) and the sidebar's counts read
// the same facts, so a card is counted in the section it is listed in.

import { phrase, type Phrase } from "../i18n/phrase";
import { duration } from "../time-format";
import type { ReviewCheck, ReviewDependency, ReviewPr, ReviewsAnswer } from "./reviews-model";
import type { SecurityReason } from "./reviews-security-model";
import {
    isSecurityFixHolding,
    isSecurityFixInFlight,
    isSecurityFixPr,
    securityFixesOf,
    securityFixOfBlock,
    securityFixPrOf,
    securityFixUnblocks,
    type SecurityFix,
} from "./security-fix-model";

// The failed scan of a pull request, when it belongs to a shared block.
export type SecurityBlockedFacts = {
    fingerprint: string;
    // The scan checks that failed on the pull request, as the block names them (cleaned as wavesrv cleans them).
    checks: string[];
    // Why the failure is not the pull request's own.
    reasons: SecurityReason[];
    // The fix in flight that stands for the block; null when none does and the block asks the developer.
    fix: SecurityFix;
    // The fix of the block that merged lately: the pull request waits to be read again on the fixed trunk.
    merged: SecurityFix;
};

// The pull request is a security fix's own, in flight.
export type SecurityOwnFacts = { fix: SecurityFix; unblocks: number[] };

// #2712: a mandatory fix is in flight on the pull request's base and the pull request is not its own: whatever its own
// state, it waits for the fix to merge first (a pull request green only because its scan was skipped is not safe to merge).
export type SecurityHeldFacts = { fix: SecurityFix };

export type SecurityCardFacts = { blocked?: SecurityBlockedFacts; own?: SecurityOwnFacts; held?: SecurityHeldFacts };

// The fix that holds the pull request (#2712): the one its failed scan waits for, else the mandatory fix on its base.
export function holdingFix(facts: SecurityCardFacts): SecurityFix {
    return facts?.blocked?.fix ?? facts?.held?.fix ?? null;
}

// The mandatory fixes (#2712): the security fixes that hold, each with the branch it fixes. Every other pull request into
// that branch waits for it; a run that stalled with nothing to merge holds nothing (#2819).
function mandatoryFixes(answer: ReviewsAnswer): { fix: SecurityFix; trunk: string }[] {
    return securityFixesOf(answer)
        .filter(isSecurityFixHolding)
        .map((fix) => ({ fix, trunk: fix.trunk || answer?.target || "" }))
        .filter((entry) => entry.trunk !== "");
}

// How wavesrv keeps a check's name on one short line (secfix.CleanLine, 80): the block names the checks that way.
export function cleanCheckName(name: string): string {
    const clean = (name ?? "")
        .replace(/[`<>]/g, "")
        .replace(/[\p{Cc}\s]+/gu, " ")
        .trim();
    const runes = [...clean];
    return runes.length > 80 ? `${runes.slice(0, 80).join("").trim()}…` : clean;
}

const FactsCache = new WeakMap<ReviewsAnswer, Record<number, SecurityCardFacts>>();

// securityCardFacts: by pull request number, what the answer's blocks and fixes say of each pull request. Kept by answer,
// since every card asks for it.
export function securityCardFacts(answer: ReviewsAnswer): Record<number, SecurityCardFacts> {
    if (answer == null) {
        return {};
    }
    const known = FactsCache.get(answer);
    if (known != null) {
        return known;
    }
    const rtn: Record<number, SecurityCardFacts> = {};
    const prs: ReviewPr[] = [...(answer.ready ?? []), ...(answer.drafts ?? [])];
    for (const pr of prs) {
        if (pr.securityblock == null) {
            continue;
        }
        const block = (answer.securityblocks ?? []).find((b) => b.fingerprint === pr.securityblock);
        const entry = block?.prs.find((p) => p.number === pr.number);
        if (block == null || entry == null || !entry.shared) {
            continue;
        }
        const fix = securityFixOfBlock(answer, block);
        rtn[pr.number] = {
            blocked: {
                fingerprint: block.fingerprint,
                checks: entry.checks ?? [],
                reasons: entry.reasons ?? [],
                fix: fix != null && isSecurityFixHolding(fix) ? fix : null,
                merged: fix?.state === "merged" ? fix : null,
            },
        };
    }
    // #2819: the pull request that merges for a fix is its own, or an open one that fixes its advisories already: either is
    // offered first and never held behind the fix.
    for (const fix of securityFixesOf(answer)) {
        const number = securityFixPrOf(fix);
        if (number <= 0 || !isSecurityFixInFlight(fix)) {
            continue;
        }
        rtn[number] = { ...rtn[number], own: { fix, unblocks: securityFixUnblocks(answer, fix) } };
    }
    const fixes = mandatoryFixes(answer);
    for (const pr of prs) {
        const facts = rtn[pr.number];
        if (facts?.own != null || facts?.blocked?.fix != null) {
            continue;
        }
        const hold = fixes.find((entry) => entry.trunk === pr.base && !isSecurityFixPr(entry.fix, pr.number));
        if (hold != null) {
            rtn[pr.number] = { ...facts, held: { fix: hold.fix } };
        }
    }
    FactsCache.set(answer, rtn);
    return rtn;
}

function checkEndMs(check: ReviewCheck): number {
    const ms = Date.parse(check?.completedat ?? "");
    return Number.isFinite(ms) ? ms : 0;
}

// The failed checks that fail only because the scan failed (#2712): a required gate that sums up its run. Read without its
// name: the one failed check of the scan's own workflow run besides the scan, ended at or after it. A second failure in the
// run (a test job) means something else broke, and nothing there is taken for a gate.
export function securityGateChecks(facts: SecurityCardFacts, failed: readonly ReviewCheck[]): ReviewCheck[] {
    const scan = securityScanChecks(facts, failed);
    if (scan.length === 0) {
        return [];
    }
    const rtn: ReviewCheck[] = [];
    for (const runid of new Set(scan.map((check) => check.runid ?? 0))) {
        if (runid <= 0) {
            continue;
        }
        const scanEnd = Math.max(...scan.filter((check) => check.runid === runid).map(checkEndMs));
        const others = failed.filter((check) => check.runid === runid && !scan.includes(check));
        if (others.length === 1 && scanEnd > 0 && checkEndMs(others[0]) >= scanEnd) {
            rtn.push(others[0]);
        }
    }
    return rtn;
}

// Whether every failed check of the pull request is a scan check of its shared block, or a gate that fails because of it:
// nothing else fails on it, so the block says all there is to say, and nothing is the developer's to do on the card itself.
export function securityCoversFailing(facts: SecurityCardFacts, failed: readonly ReviewCheck[]): boolean {
    const blocked = facts?.blocked;
    if (blocked == null || failed.length === 0) {
        return false;
    }
    const gates = securityGateChecks(facts, failed);
    return failed.every((check) => blocked.checks.includes(cleanCheckName(check.name)) || gates.includes(check));
}

// The failed checks of the pull request that belong to its shared block.
export function securityScanChecks(facts: SecurityCardFacts, failed: readonly ReviewCheck[]): ReviewCheck[] {
    const blocked = facts?.blocked;
    if (blocked == null) {
        return [];
    }
    return failed.filter((check) => blocked.checks.includes(cleanCheckName(check.name)));
}

// Where a fix is to be found: its pull request, else its ticket (an issue, which opens on GitHub), else nowhere yet (it
// waits for a place, or its agent has not opened anything).
export type SecurityFixRef = { number: number; kind: "pr" | "issue"; url?: string };

export function securityFixRef(fix: SecurityFix): SecurityFixRef {
    if (fix == null) {
        return null;
    }
    const pr = securityFixPrOf(fix);
    if (pr > 0) {
        return { number: pr, kind: "pr", url: pr === fix.pr ? fix.prurl : fix.fixedbyurl };
    }
    if (fix.ticket != null && fix.ticket > 0) {
        return { number: fix.ticket, kind: "issue", url: fix.ticketurl };
    }
    return null;
}

// The card's "Go to #N" target for a ref.
export function securityFixTarget(ref: SecurityFixRef): ReviewDependency {
    return ref == null ? null : { number: ref.number, kind: ref.kind, url: ref.url, state: "open", from: "relation" };
}

// How a fix is named on a card and in the block (#2712): its ticket and its pull request the way a card shows its own,
// "#2710 · PR #2711", so the numbers match from one to the other.
export function securityFixName(fix: SecurityFix): Phrase {
    const pr = securityFixPrOf(fix);
    // A pull request that fixes the advisories already (#2819) is named alone: the fix's own ticket is not its ticket.
    const ticket = fix?.ticket != null && fix.ticket > 0 && pr === (fix?.pr ?? 0) ? fix.ticket : 0;
    if (ticket > 0 && pr > 0) {
        return phrase("reviews.card.fixName.both", { ticket, pr });
    }
    if (pr > 0) {
        return phrase("reviews.card.fixName.pr", { pr });
    }
    if (ticket > 0) {
        return phrase("reviews.card.fixName.ticket", { ticket });
    }
    return null;
}

// Where the fix stands, for the cards it holds (#2712): its agent at work and for how long, waiting for the developer or for
// a place, or ready to merge.
export function securityFixStatePhrase(fix: SecurityFix, now: number): Phrase {
    switch (fix?.state) {
        case "ready":
            return phrase("reviews.card.fixState.ready");
        case "needsyou":
            return phrase("reviews.card.fixState.needsYou");
        case "waiting":
            return phrase("reviews.card.fixState.waiting");
    }
    const elapsed = fix?.startedat > 0 ? duration(Math.max(0, now - fix.startedat), "coarse") : "";
    const name = (fix?.agentname ?? "").trim();
    if (fix?.external) {
        return phrase("reviews.card.fixState.external");
    }
    if (name) {
        return elapsed
            ? phrase("reviews.card.fixState.workingSince", { name, elapsed })
            : phrase("reviews.card.fixState.working", { name });
    }
    return elapsed
        ? phrase("reviews.card.fixState.workingAnonSince", { elapsed })
        : phrase("reviews.card.fixState.workingAnon");
}

// The fix pull requests in the merge order's first place, by number, with the pull requests their merge unblocks: a
// fix in flight with a pull request and something to unblock. The order puts them before the others (FR-REV-036 AC15).
export function securityUnblockFirst(answer: ReviewsAnswer): Record<number, number[]> {
    const rtn: Record<number, number[]> = {};
    for (const [number, facts] of Object.entries(securityCardFacts(answer))) {
        if (facts.own != null && facts.own.unblocks.length > 0) {
            rtn[Number(number)] = facts.own.unblocks;
        }
    }
    return rtn;
}
