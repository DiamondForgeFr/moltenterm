// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The security block's advisories grouped by dependency (#2748, FR-REV-036 AC17): one group for a package whatever the
// number of advisories on it, with the fixed version that clears all of them, the highest severity and the widest reach,
// and the link of each advisory built from its id alone.

import { describe, expect, it } from "vitest";
import type { SecurityAdvisory } from "./reviews-security-model";
import { advisoryLink, securityDependencyGroups, toggledKey } from "./security-advisory-groups";

function adv(id: string, over: Partial<SecurityAdvisory> = {}): SecurityAdvisory {
    return { id, ecosystem: "npm", package: "tar", version: "7.5.22", fixed: "7.5.23", severity: "moderate", ...over };
}

const Tar17: SecurityAdvisory[] = Array.from({ length: 17 }, (_, i) =>
    adv(`GHSA-aaaa-bbbb-${i.toString(36).padStart(4, "0")}`, {
        fixed: i === 3 ? "7.5.24" : "7.5.23",
        severity: i === 0 ? "high" : i < 8 ? "moderate" : "low",
        published: `2026-11-${String(10 + (i % 15)).padStart(2, "0")}`,
    })
);

describe("advisories grouped by dependency (#2748)", () => {
    it("makes one group of 17 advisories on one package, with the fix that clears all of them", () => {
        const groups = securityDependencyGroups(Tar17);
        expect(groups).toHaveLength(1);
        const [tar] = groups;
        expect(tar.name).toBe("tar");
        expect(tar.ecosystem).toBe("npm");
        expect(tar.installed).toBe("7.5.22");
        expect(tar.advisories).toHaveLength(17);
        expect(tar.fixed).toBe("7.5.24");
        expect(tar.fixedKnown).toBe(true);
        expect(tar.severity).toBe("high");
    });

    it("gives the group the widest reach of its advisories, and none when the report names none", () => {
        const wide = securityDependencyGroups([
            adv("GHSA-aaaa-bbbb-cccc", { surface: "docs-only" }),
            adv("GHSA-aaaa-bbbb-dddd", { surface: "shipped-runtime" }),
            adv("GHSA-aaaa-bbbb-eeee", { surface: "developer-build-install" }),
        ]);
        expect(wide[0].surface).toBe("shipped-runtime");
        expect(securityDependencyGroups([adv("GHSA-aaaa-bbbb-cccc")])[0].surface).toBe("");
        const unknown = securityDependencyGroups([
            adv("GHSA-aaaa-bbbb-cccc", { surface: "needs-review" }),
            adv("GHSA-aaaa-bbbb-dddd", { surface: "docs-only" }),
        ]);
        expect(unknown[0].surface).toBe("needs-review");
    });

    it("sorts the dependencies by severity, then reach, then name", () => {
        const groups = securityDependencyGroups([
            adv("GHSA-aaaa-bbbb-0001", { package: "zeta", severity: "moderate", surface: "shipped-runtime" }),
            adv("GHSA-aaaa-bbbb-0002", { package: "alpha", severity: "moderate", surface: "docs-only" }),
            adv("GHSA-aaaa-bbbb-0003", { package: "mid", severity: "critical", surface: "docs-only" }),
            adv("GHSA-aaaa-bbbb-0004", { package: "beta", severity: "moderate", surface: "shipped-runtime" }),
            adv("GHSA-aaaa-bbbb-0005", { package: "gamma", severity: "moderate", surface: "needs-review" }),
            adv("GHSA-aaaa-bbbb-0006", { package: "delta", severity: "moderate", surface: "developer-build-install" }),
        ]);
        expect(groups.map((g) => g.name)).toEqual(["mid", "beta", "zeta", "gamma", "delta", "alpha"]);
    });

    it("keeps two installed versions of one package as two groups, each advisory in both", () => {
        const groups = securityDependencyGroups([
            adv("GHSA-aaaa-bbbb-cccc", { version: "7.5.22, 6.2.1", fixed: "", fixes: ["7.5.23", "6.2.2"] }),
            adv("GHSA-aaaa-bbbb-dddd", { version: "7.5.22", fixed: "7.5.24" }),
        ]);
        expect(groups.map((g) => [g.name, g.installed, g.fixed, g.advisories.length])).toEqual([
            ["tar", "7.5.22", "7.5.24", 2],
            ["tar", "6.2.1", "6.2.2", 1],
        ]);
        expect(new Set(groups.map((g) => g.key)).size).toBe(2);
    });

    it("keeps the same package of two ecosystems apart", () => {
        const groups = securityDependencyGroups([
            adv("GHSA-aaaa-bbbb-cccc", { ecosystem: "npm", package: "left-pad" }),
            adv("GHSA-aaaa-bbbb-dddd", { ecosystem: "pip", package: "left-pad" }),
        ]);
        expect(groups.map((g) => g.ecosystem).sort()).toEqual(["npm", "pip"]);
    });

    it("does not tell a fixed version when one advisory of the group has none", () => {
        const [group] = securityDependencyGroups([
            adv("GHSA-aaaa-bbbb-cccc", { fixed: "7.5.24" }),
            adv("GHSA-aaaa-bbbb-dddd", { fixed: "" }),
        ]);
        expect(group.fixedKnown).toBe(false);
        const [none] = securityDependencyGroups([adv("GHSA-aaaa-bbbb-cccc", { fixed: undefined })]);
        expect(none.fixedKnown).toBe(false);
        expect(none.fixed).toBe("");
    });

    it("picks the fixed version of the installed line, as the advisory table did", () => {
        const [group] = securityDependencyGroups([
            adv("GHSA-aaaa-bbbb-cccc", { version: "1.4.0", fixed: "1.7.0", fixes: ["1.7.0", "2.1.3"] }),
            adv("GHSA-aaaa-bbbb-dddd", { version: "1.4.0", fixed: "1.5.0" }),
        ]);
        expect(group.fixed).toBe("1.7.0");
        expect(group.fixedKnown).toBe(true);
    });

    it("tells every fixed version when the installed line cannot be told", () => {
        const [group] = securityDependencyGroups([
            adv("GHSA-aaaa-bbbb-cccc", { version: "main", fixed: "1.5.4", fixes: ["1.5.4", "2.0.1"] }),
        ]);
        expect(group.installed).toBe("main");
        expect(group.fixed).toBe("1.5.4 / 2.0.1");
    });

    it("puts the advisories of a group by severity, then the newest first", () => {
        const [group] = securityDependencyGroups([
            adv("GHSA-aaaa-bbbb-0001", { severity: "moderate", published: "2026-11-01" }),
            adv("GHSA-aaaa-bbbb-0002", { severity: "high", published: "2026-10-01" }),
            adv("GHSA-aaaa-bbbb-0003", { severity: "moderate", published: "2026-11-20" }),
            adv("GHSA-aaaa-bbbb-0004", { severity: "moderate" }),
            adv("GHSA-aaaa-bbbb-0005", { severity: "low", published: "2026-12-01" }),
        ]);
        expect(group.advisories.map((a) => a.id)).toEqual([
            "GHSA-aaaa-bbbb-0002",
            "GHSA-aaaa-bbbb-0003",
            "GHSA-aaaa-bbbb-0001",
            "GHSA-aaaa-bbbb-0004",
            "GHSA-aaaa-bbbb-0005",
        ]);
    });

    it("reads a severity it does not know, or none, as unknown, the lowest", () => {
        const [group] = securityDependencyGroups([
            adv("GHSA-aaaa-bbbb-0001", { severity: "catastrophic" }),
            adv("GHSA-aaaa-bbbb-0002", { severity: undefined }),
        ]);
        expect(group.severity).toBe("unknown");
        const [mixed] = securityDependencyGroups([
            adv("GHSA-aaaa-bbbb-0001", { severity: "catastrophic" }),
            adv("GHSA-aaaa-bbbb-0002", { severity: "low" }),
        ]);
        expect(mixed.severity).toBe("low");
    });

    it("puts the advisories that name no package in one last group", () => {
        const groups = securityDependencyGroups([
            { id: "GO-2026-0001" },
            adv("GHSA-aaaa-bbbb-cccc", { package: "tar", severity: "low" }),
            { id: "CVE-2026-0002", severity: "critical" },
        ]);
        expect(groups.map((g) => g.name)).toEqual(["tar", ""]);
        const unnamed = groups[1];
        expect(unnamed.advisories.map((a) => a.id)).toEqual(["CVE-2026-0002", "GO-2026-0001"]);
        expect(unnamed.fixedKnown).toBe(false);
    });

    it("gives nothing for no advisory", () => {
        expect(securityDependencyGroups([])).toEqual([]);
        expect(securityDependencyGroups(undefined)).toEqual([]);
    });

    it("toggles a key without touching the set it is given", () => {
        const none = new Set<string>();
        const one = toggledKey(none, "a");
        expect([...one]).toEqual(["a"]);
        expect(none.size).toBe(0);
        expect([...toggledKey(one, "a")]).toEqual([]);
        expect([...toggledKey(one, "b")].sort()).toEqual(["a", "b"]);
    });
});

describe("the link of an advisory is built from its id, never from the report's text (#2748)", () => {
    it("opens a GHSA id on GitHub, a Go id on the Go vulnerability database, any other id on OSV", () => {
        expect(advisoryLink("GHSA-7q4m-x2vr-9hcf")).toEqual({
            url: "https://github.com/advisories/GHSA-7q4m-x2vr-9hcf",
            kind: "github",
        });
        expect(advisoryLink("GO-2026-9101")).toEqual({ url: "https://pkg.go.dev/vuln/GO-2026-9101", kind: "go" });
        expect(advisoryLink("CVE-2026-1234")).toEqual({
            url: "https://osv.dev/vulnerability/CVE-2026-1234",
            kind: "osv",
        });
        expect(advisoryLink("PYSEC-2026-17")).toEqual({
            url: "https://osv.dev/vulnerability/PYSEC-2026-17",
            kind: "osv",
        });
    });

    it("has no link for an NPM id, or for a text that is no id", () => {
        expect(advisoryLink("NPM-1099001")).toBeNull();
        for (const bad of [
            "",
            undefined,
            "GHSA-xxxx",
            "GHSA-7q4m-x2vr-9hcf/../../evil",
            "GO-2026-1; rm -rf /",
            "https://evil.example/x",
            "javascript:alert(1)",
            "CVE 2026 1234",
            "-leading",
            "a".repeat(65),
        ]) {
            expect(advisoryLink(bad), String(bad)).toBeNull();
        }
    });
});
