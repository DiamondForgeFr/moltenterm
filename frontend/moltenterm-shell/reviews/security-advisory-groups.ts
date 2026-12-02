// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The security block's advisories by dependency (#2748, FR-REV-036 AC17): the list says which dependencies to update, not
// one line for each advisory: a package with 17 advisories is one row, with the fixed version that clears all 17, the
// highest severity and the widest reach. Pure, from the answer's advisories: wavesrv reads them, this only groups and
// orders them. The link of an advisory is built from its id alone, never from a text the scan's report gave.

import type { SecurityAdvisory, SecuritySurface } from "./reviews-security-model";
import { advisoryFixedVersions, compareVersions } from "./security-fix-panel-model";

// From the most to the least severe, as the scan words them (Severity of pkg/molten/secfix/secfix.go).
export const SeverityOrder = ["critical", "high", "moderate", "low", "info", "unknown"] as const;

export type SecuritySeverity = (typeof SeverityOrder)[number];

// From the widest reach to the narrowest: the app that ships, what the scan could not classify, what only the developer's
// build installs, what only the documentation site loads.
export const SurfaceOrder: readonly SecuritySurface[] = [
    "shipped-runtime",
    "needs-review",
    "developer-build-install",
    "docs-only",
];

export type SecurityDependencyGroup = {
    // the group's identity: ecosystem, package and installed version (one row, one fold)
    key: string;
    ecosystem: string;
    // "" for the advisories that name no package
    name: string;
    // "" when no installed version is known
    installed: string;
    // the lowest version that clears every advisory of the group, or every candidate when the installed line cannot be told
    fixed: string;
    // false when one advisory of the group lists no fixed version: the row says so rather than a wrong number
    fixedKnown: boolean;
    severity: SecuritySeverity;
    // the widest reach of the group's advisories, "" when the scan does not say (a report in another format)
    surface: SecuritySurface | "";
    // most severe first, then the newest
    advisories: SecurityAdvisory[];
};

// the key of the group of advisories that name no package: all one has is their ids, so its row opens by itself
export const UnnamedKey = "unnamed";

export function severityOf(severity: string): SecuritySeverity {
    const word = (severity ?? "").trim().toLowerCase();
    return (SeverityOrder as readonly string[]).includes(word) ? (word as SecuritySeverity) : "unknown";
}

// How much more severe: higher is worse.
function severityRank(severity: string): number {
    return SeverityOrder.length - SeverityOrder.indexOf(severityOf(severity));
}

// How wide: higher reaches further, -1 when no reach is told.
function surfaceRank(surface: string): number {
    const at = (SurfaceOrder as readonly string[]).indexOf(surface ?? "");
    return at < 0 ? -1 : SurfaceOrder.length - at;
}

function installedVersions(advisory: SecurityAdvisory): string[] {
    const listed = (advisory.version ?? "")
        .split(",")
        .map((version) => version.trim())
        .filter(Boolean);
    return listed.length > 0 ? [...new Set(listed)] : [""];
}

// The most severe first, then the newest, then by id so that the order is the same on every draw.
function compareAdvisories(a: SecurityAdvisory, b: SecurityAdvisory): number {
    const bySeverity = severityRank(b.severity) - severityRank(a.severity);
    if (bySeverity !== 0) {
        return bySeverity;
    }
    const aDay = a.published ?? "";
    const bDay = b.published ?? "";
    if (aDay !== bDay) {
        return aDay === "" ? 1 : bDay === "" ? -1 : aDay < bDay ? 1 : -1;
    }
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

type Entry = { advisory: SecurityAdvisory; installed: string };

// What it takes to clear every advisory of a group: the highest of the fixed versions each one needs. An advisory whose
// installed line cannot be told lists several (a 1.x and a 2.x fix for an installed version that is no number): they are
// told as they are, from the highest fix the others need up.
function fixedOf(entries: readonly Entry[]): { fixed: string; known: boolean } {
    const lists = entries.map(({ advisory, installed }) => advisoryFixedVersions({ ...advisory, version: installed }));
    const known = lists.length > 0 && lists.every((list) => list.length > 0);
    const needed = lists
        .filter((list) => list.length === 1)
        .map((list) => list[0])
        .sort(compareVersions);
    const floor = needed.at(-1);
    const ambiguous = lists.filter((list) => list.length > 1).flat();
    if (ambiguous.length === 0) {
        return { fixed: floor ?? "", known };
    }
    const above = ambiguous.filter((version) => floor == null || compareVersions(version, floor) >= 0);
    const told = [...new Set([...(floor != null ? [floor] : []), ...above])].sort(compareVersions);
    return { fixed: told.join(" / "), known };
}

function groupOf(key: string, entries: Entry[]): SecurityDependencyGroup {
    const [{ advisory: first, installed }] = entries;
    const advisories = entries.map((entry) => entry.advisory).sort(compareAdvisories);
    const { fixed, known } = fixedOf(entries);
    const surface = advisories.reduce<SecuritySurface | "">(
        (widest, a) => (surfaceRank(a.surface) > surfaceRank(widest) ? a.surface : widest),
        ""
    );
    return {
        key,
        ecosystem: (first.ecosystem ?? "").trim(),
        name: first.package ?? "",
        installed,
        fixed,
        fixedKnown: known,
        severity: severityOf(advisories[0].severity),
        surface,
        advisories,
    };
}

function compareGroups(a: SecurityDependencyGroup, b: SecurityDependencyGroup): number {
    if ((a.name === "") !== (b.name === "")) {
        return a.name === "" ? 1 : -1;
    }
    return (
        severityRank(b.severity) - severityRank(a.severity) ||
        surfaceRank(b.surface) - surfaceRank(a.surface) ||
        (a.name < b.name ? -1 : a.name > b.name ? 1 : 0) ||
        compareVersions(b.installed, a.installed) ||
        (a.ecosystem < b.ecosystem ? -1 : a.ecosystem > b.ecosystem ? 1 : 0)
    );
}

// securityDependencyGroups: one group per dependency (ecosystem, package and installed version), the most severe first, then
// the widest reach, then by name; the advisories that name no package are one last group. An advisory the scan found at
// two installed versions ("7.5.22, 6.2.1") is in both groups, since each is a row to update.
export function securityDependencyGroups(advisories: readonly SecurityAdvisory[]): SecurityDependencyGroup[] {
    const groups = new Map<string, Entry[]>();
    for (const advisory of advisories ?? []) {
        if (!advisory.package) {
            groups.set(UnnamedKey, [...(groups.get(UnnamedKey) ?? []), { advisory, installed: "" }]);
            continue;
        }
        for (const installed of installedVersions(advisory)) {
            const key = `${(advisory.ecosystem ?? "").trim().toLowerCase()}|${advisory.package}|${installed}`;
            groups.set(key, [...(groups.get(key) ?? []), { advisory, installed }]);
        }
    }
    return [...groups].map(([key, entries]) => groupOf(key, entries)).sort(compareGroups);
}

// The set of unfolded rows once one row is toggled: a new set, the one given is the component's state.
export function toggledKey(open: ReadonlySet<string>, key: string): Set<string> {
    const next = new Set(open);
    if (!next.delete(key)) {
        next.add(key);
    }
    return next;
}

// where an advisory's page is: GitHub's advisory database for a GHSA id, the Go vulnerability database for a GO id, OSV for
// any other plain id (a CVE, a PyPI or RustSec advisory), and nowhere for an npm advisory number
export type AdvisoryLink = { url: string; kind: "github" | "go" | "osv" };

const GhsaRe = /^GHSA(?:-[0-9a-z]{4}){3}$/;
const GoRe = /^GO-\d{4}-\d{3,}$/;
// the id of an advisory as wavesrv keeps it: a plain identifier, never a path, a scheme or a space
const PlainIdRe = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/;
const MaxIdLength = 64;

export function advisoryLink(id: string): AdvisoryLink {
    if (typeof id !== "string" || id.length > MaxIdLength || !PlainIdRe.test(id)) {
        return null;
    }
    if (id.startsWith("GHSA-")) {
        return GhsaRe.test(id) ? { url: `https://github.com/advisories/${id}`, kind: "github" } : null;
    }
    if (id.startsWith("GO-")) {
        return GoRe.test(id) ? { url: `https://pkg.go.dev/vuln/${id}`, kind: "go" } : null;
    }
    if (id.startsWith("NPM-")) {
        return null;
    }
    return { url: `https://osv.dev/vulnerability/${encodeURIComponent(id)}`, kind: "osv" };
}
