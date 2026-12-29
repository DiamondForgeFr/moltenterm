// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Where the releases stand (FR-MC-002), ported from Notulia (src/lib/nextVersion.ts, devReleaseState.ts,
// releaseChannel.ts): the last public release, the last release candidate and what waits on the trunk, read from the tags
// and the conventional commits (`type(#N): subject`). The version the next release carries is not computed here (FR-REL-011):
// the collector hands it over (next-release.ts), from the one rule in Go, and this words its reason from the commits. The
// rules the tags are read with live in ../releases/versions.ts, the twin of pkg/molten/versions.

import { t, tCount } from "../i18n/i18n";
import {
    CommitInput,
    decideBump,
    DefaultTagPrefix,
    lastPublic,
    lastRc,
    PlanResult,
    releaseOf,
    VersionRules,
} from "../releases/versions";
import { RawCommit, RawTag, TreeData } from "./mission-model";

// A release candidate is a version with a suffix (v1.2.0-3), as in Notulia, read after the project's tag prefix (which
// may itself hold a dash, as release-1.2.0).
export function isPrereleaseTag(name: string, prefix: string = DefaultTagPrefix): boolean {
    return (name.startsWith(prefix) ? name.slice(prefix.length) : name).includes("-");
}

// The last releases and what waits, read from the tags and the commits. The version the next release carries is not here:
// it is the collector's (next-release.ts), one rule in Go.
export type ReleaseState = {
    lastPublic: RawTag;
    lastRc: RawTag;
    // What waits on the trunk without being on the release branch yet.
    pending: { total: number; feat: RawCommit[]; fix: RawCommit[]; other: number };
};

const TypeRegex = /^([a-z]+)(\([^)]*\))?!?:/;

// A tag's version: the tag without the project's prefix (release-1.2.0-3 → 1.2.0-3).
export function tagVersion(tag: string, prefix: string = DefaultTagPrefix): string {
    return tag.startsWith(prefix) ? tag.slice(prefix.length) : tag;
}

// The numbering rules a project's history is read with (versions.tagprefix, versions.firstpublic, versions.rcformat).
export function treeRules(tree: Pick<TreeData, "tagPrefix" | "firstPublic" | "rcFormat">): VersionRules {
    const rules: VersionRules = {
        tagprefix: tree?.tagPrefix || DefaultTagPrefix,
        firstpublic: tree?.firstPublic || "",
    };
    if (tree?.rcFormat) {
        rules.rcformat = tree.rcFormat;
    }
    return rules;
}

// The plan's reason in the interface language. ../releases/versions.ts keeps its English, the twin of
// pkg/molten/versions and of their shared test vectors; the window words the same cases from the plan itself.
export function planReasonText(plan: PlanResult, rules: VersionRules, commits: readonly CommitInput[]): string {
    if (plan.how === "decision" && !plan.lastpublic) {
        return t("mc.versionReason.firstPublic");
    }
    if ((plan.how !== "refused" && plan.how !== "derived") || !plan.lastpublic) {
        return plan.reason;
    }
    const decision = decideBump(releaseOf(rules, plan.lastpublic), commits);
    if (decision == null) {
        return plan.how === "refused" ? t("mc.versionReason.nothingVisible", { tag: plan.lastpublic }) : plan.reason;
    }
    if (plan.how !== "derived") {
        return plan.reason;
    }
    if (decision.breaking.length > 0) {
        return tCount("mc.versionReason.breaking", decision.breaking.length);
    }
    if (decision.level === "minor") {
        return tCount("mc.versionReason.features", decision.counts.feat ?? 0);
    }
    return tCount("mc.versionReason.fixes", decision.counts.fix ?? 0);
}

export function releaseState(
    tags: readonly RawTag[],
    ahead: readonly RawCommit[],
    rules: VersionRules = {}
): ReleaseState {
    const names = tags.map((t) => t.name);
    const publicName = lastPublic(rules, names);
    const rcName = lastRc(rules, names);
    const typed = ahead.map((c) => ({ c, type: TypeRegex.exec(c.subject)?.[1] ?? "" }));
    const feat = typed.filter((t) => t.type === "feat").map((t) => t.c);
    const fix = typed.filter((t) => t.type === "fix").map((t) => t.c);
    return {
        lastPublic: tags.find((t) => t.name.trim() === publicName) ?? null,
        lastRc: tags.find((t) => t.name.trim() === rcName) ?? null,
        pending: { total: ahead.length, feat, fix, other: ahead.length - feat.length - fix.length },
    };
}

// A conventional subject as a person reads it: its ticket, then its words.
export function readableSubject(subject: string): { ticket: string; text: string } {
    const match = /^[a-z]+(?:\(([^)]*)\))?!?:\s*(.+)$/.exec(subject ?? "");
    if (!match) {
        return { ticket: null, text: subject };
    }
    const ticket = /#(\d+)/.exec(match[1] ?? "")?.[1] ?? null;
    return { ticket, text: match[2] };
}
