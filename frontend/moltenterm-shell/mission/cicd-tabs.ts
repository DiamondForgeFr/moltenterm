// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The tabs of the CI/CD panel (#2699, epic #2693) and where the names the panel had before reach them. The panel opens on
// Live, then Jobs, History and Builds and releases; "CI local", "CI remote" and "CD" are gone, but a setting saved with one
// of them and a caller that asks for one (the activity popover, the release card) still land on the tab that holds what
// that tab held. Pure and import-free: the setting's rules, the command panel and the openers all read it.

export const CicdTabIds = ["live", "jobs", "history", "builds"] as const;

export type CicdTabId = (typeof CicdTabIds)[number];

export const CicdTabDefault: CicdTabId = "live";

// What the history lists: everything, what ran on this computer, what ran on GitHub, what failed.
export const HistoryFilters = ["all", "local", "github", "failed"] as const;

export type HistoryFilter = (typeof HistoryFilters)[number];

// The part of the history a caller wants in view when it opens the tab: the trunk and release branches' CI, which a
// release waits on.
export type HistorySection = "trunk";

// What shows when a panel opens: a tab, the history's filter and the part of it to bring into view, and whether the Jobs tab
// opens its Tune block (#2983: the companion's "Open in CI/CD" on the placements to tune).
export type CicdTarget = { tab: CicdTabId; filter?: HistoryFilter; section?: HistorySection; tune?: boolean };

// What a caller asked the History tab to bring into view, and when it asked (a new ask has a new time): a part of the tab, or
// the local CI's run of a commit, which unfolds (#2740).
export type HistoryFocus = { section?: HistorySection; sha?: string; at: number };

// The names the panel's tabs had until #2699, as they may still be saved in the settings or asked by a caller. The local CI
// tab listed the runs of this computer and the remote one those of GitHub: the history, filtered the same way. The CD tab
// is Builds and releases.
export type RetiredCicdTab = "local" | "remote" | "cd";

export type CicdTabName = CicdTabId | RetiredCicdTab;

const RetiredTabs = new Map<string, CicdTarget>([
    ["local", { tab: "history", filter: "local" }],
    ["remote", { tab: "history", filter: "github" }],
    ["cd", { tab: "builds" }],
]);

export function isCicdTabId(value: unknown): value is CicdTabId {
    return (CicdTabIds as readonly unknown[]).includes(value);
}

export function isHistoryFilter(value: unknown): value is HistoryFilter {
    return (HistoryFilters as readonly unknown[]).includes(value);
}

// The target of a tab name, a retired one included; anything else (a setting never written, a value from a newer build)
// opens the default tab.
export function cicdTarget(name: unknown): CicdTarget {
    if (isCicdTabId(name)) {
        return { tab: name };
    }
    const retired = typeof name === "string" ? RetiredTabs.get(name) : null;
    return retired ? { ...retired } : { tab: CicdTabDefault };
}

// A caller names a tab (retired names included) or gives the whole target.
export function asCicdTarget(request: CicdTabName | CicdTarget): CicdTarget {
    return typeof request === "string" ? cicdTarget(request) : { ...request };
}
