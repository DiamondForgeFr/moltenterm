// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What the open RC of an invented project ships (FR-REL-011), for the previews of the Project panel and of the Release
// menu: v1.2.0, whose milestone holds two open tickets, with every kind of warning, the tickets of the milestone and of
// others, and the fixes taken since the freeze. A scene picks what the collector would have read.

import type { ReleaseProposal } from "../../moltenterm-shell/mission/next-release";
import type { ShipsReport, ShipsTicket, ShipsWarning } from "../../moltenterm-shell/mission/release-ships";

const Day = 24 * 60 * 60 * 1000;

// all: two open tickets, every warning, the tickets grouped by milestone. clean: nothing blocks and nothing is to check.
// offline: GitHub could not be read, so the list comes from git alone.
export type ShipsScene = "all" | "clean" | "offline";

function ticket(number: number, title: string, over: Partial<ShipsTicket> = {}): ShipsTicket {
    return { number, title, kind: "feat", milestone: "1.2.0", commits: 2, ...over };
}

const InMilestone: ShipsTicket[] = [
    ticket(2971, "Rename the sync folder setting", { kind: "breaking", commits: 3, candidate: "v1.2.0-1" }),
    ticket(2975, "Search finds notes by their tags", { commits: 4, candidate: "v1.2.0-1" }),
    ticket(2980, "The sidebar keeps its width between launches", { candidate: "v1.2.0-1" }),
    ticket(2983, "A note that lost its title on reopening", { kind: "fix", commits: 1, candidate: "v1.2.0-1" }),
    ticket(2990, "Reword the sync guide", { kind: "other", commits: 1, candidate: "v1.2.0-2" }),
    ticket(2995, "Pasting an image no longer duplicates it", { kind: "fix", commits: 2, candidate: "v1.2.0-2" }),
];

const Everything: ShipsTicket[] = [
    ...InMilestone,
    ticket(2950, "A sepia theme", { milestone: "1.1.0", commits: 3, candidate: "v1.2.0-1" }),
    ticket(2962, "A link that opened in the wrong tab", { kind: "fix", milestone: "", commits: 1 }),
    ticket(3012, "The gold reads a manifest with no branch", { kind: "fix", commits: 1, fix: true }),
    ticket(3018, "The favourites list no longer flickers", { kind: "fix", commits: 2, fix: true }),
];

function warnings(now: number): ShipsWarning[] {
    return [
        { kind: "othermilestone", ticket: 2950, title: "A sepia theme", milestone: "1.1.0" },
        {
            kind: "notonline",
            ticket: 2998,
            title: "Open a link in a new background tab",
            offer: {
                ticket: 2998,
                title: "Open a link in a new background tab",
                commits: [{ sha: "c2998a", subject: "feat(#2998): open a link in the background" }],
                state: "pending",
            },
        },
        {
            kind: "notonline",
            ticket: 2999,
            title: "Keep the focus on the page",
            offer: {
                ticket: 2999,
                title: "Keep the focus on the page",
                commits: [],
                state: "carrying",
                carry: { number: 3101, url: "https://example.test/pull/3101", state: "OPEN", branch: "fix/2999-carry" },
            },
        },
        { kind: "closed", ticket: 2970, title: "A theme tweak closed by hand" },
        { kind: "noticket", sha: "9f3a1c2d4e5b6a7", subject: "tidy the build scripts" },
        {
            kind: "noticket",
            sha: "b81d0c9e8f7a6b5",
            subject: "fix a typo in the sync guide",
            fix: {
                title: "fix a typo in the sync guide",
                source: "push",
                sha: "b81d0c9e8f7a6b5",
                state: "pending",
                ref: "r",
            },
        },
        {
            kind: "notontrunk",
            ticket: 3024,
            title: "A ticket with no milestone breaks the list",
            fix: {
                ticket: 3024,
                title: "A ticket with no milestone breaks the list",
                source: "pr",
                pr: 3025,
                sha: "f3024b7a8c9d0e1",
                at: new Date(now - 0.2 * Day).toISOString(),
                state: "conflict",
                conflict: {
                    files: ["frontend/list/list.ts"],
                    branch: "fix/3024-carry-to-develop",
                    commits: ["f3024b7a8c9d0e1"],
                    prtitle: "fix(#3024): a ticket with no milestone breaks the list",
                },
                ref: "refs/pull/3025/head",
            },
        },
    ];
}

// The open tickets the preview has moved or cancelled, which its next read no longer lists.
export const SettledTickets = new Set<number>();

export function shipsReport(scene: ShipsScene, now: number): ShipsReport {
    const at = (daysAgo: number) => new Date(now - daysAgo * Day).toISOString();
    const open = [
        {
            number: 3041,
            title: "Export breaks on notes with a table",
            url: "https://example.test/issues/3041",
            createdat: at(21),
            assignees: ["flore"],
        },
        {
            number: 3047,
            title: "A crash when the folder is read-only",
            url: "https://example.test/issues/3047",
            createdat: at(2),
        },
    ];
    const base: ShipsReport = {
        line: "rc-1.2.0",
        version: "1.2.0",
        trunk: "develop",
        milestone: "1.2.0",
        since: "v1.1.0",
        github: true,
        candidates: ["v1.2.0-1", "v1.2.0-2"],
        commits: 41,
        tickets: Everything,
        moretickets: 4,
        open: open.filter((t) => !SettledTickets.has(t.number)),
        moves: [{ number: 3, title: "1.3.0" }],
        warnings: warnings(now),
        untrackedmore: 2,
    };
    if (scene === "clean") {
        return { ...base, tickets: InMilestone, moretickets: 0, commits: 17, open: [], warnings: [], untrackedmore: 0 };
    }
    if (scene === "offline") {
        return {
            ...base,
            github: false,
            githuberror: "Get https://api.github.com/repos/acme/notes/issues: no such host",
            milestone: "",
            tickets: Everything.map((t) => ({ ...t, milestone: "" })),
            moretickets: 0,
            open: [],
            moves: [],
            warnings: base.warnings.filter((w) => w.kind === "noticket" || w.kind === "notontrunk"),
            untrackedmore: 0,
        };
    }
    return base;
}

// The collector's proposal while the RC is open: its number, with what the commits alone would suggest as a note.
export const LineProposal: ReleaseProposal = {
    channel: "public",
    how: "line",
    base: "1.2.0",
    version: "1.2.0",
    tag: "v1.2.0",
    level: "minor",
    source: "rc-1.2.0",
    lastpublic: "v1.1.0",
    commitssuggest: "2.0.0",
    commitslevel: "major",
    understates: true,
    reason: "",
};
