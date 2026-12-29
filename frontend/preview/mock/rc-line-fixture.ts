// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// An invented RC of an invented project (FR-REL-010), for the previews of the Project panel: v1.2.0 frozen six days ago,
// three fixes since (one on develop, one on its way, one whose carry conflicts), two tickets of the milestone merged on
// develop after the freeze, and nine changes waiting on develop since the fork.

import type { LineFacts } from "../../moltenterm-shell/mission/release-line-facts";

const Day = 24 * 60 * 60 * 1000;

export const RcVersion = "1.2.0";
export const RcName = "rc-1.2.0";
export const RcCut = "a3f9c21d0e4b5a6978c1d2e3f405a6b7c8d9e0f1";
export const RcHead = "f3024b7a8c9d0e1f2a3b4c5d6e7f8091a2b3c4d5";
export const SecondFix = "f3018b7a8c9d0e1f2a3b4c5d6e7f8091a2b3c4d5";

export function rcLineFacts(now: number): LineFacts {
    const at = (daysAgo: number) => new Date(now - daysAgo * Day).toISOString();
    return {
        name: RcName,
        version: RcVersion,
        trunk: "develop",
        commit: RcHead,
        cut: RcCut,
        cutdate: at(6),
        milestone: RcVersion,
        since: "v1.1.0",
        tickets: 16,
        fixes: [
            {
                ticket: 3012,
                title: "The gold reads a manifest with no branch",
                source: "pr",
                pr: 3013,
                prurl: "https://example.test/pull/3013",
                sha: "f3012b7a8c9d0e1f2a3b4c5d6e7f8091a2b3c4d5",
                at: at(4),
                state: "carried",
                carry: {
                    number: 3015,
                    url: "https://example.test/pull/3015",
                    state: "MERGED",
                    branch: "fix/3012-carry",
                },
                ref: "refs/pull/3013/head",
            },
            {
                ticket: 3018,
                title: "The favourites list no longer flickers on first display",
                source: "pr",
                pr: 3019,
                prurl: "https://example.test/pull/3019",
                sha: SecondFix,
                at: at(2),
                state: "carrying",
                carry: { number: 3021, url: "https://example.test/pull/3021", state: "OPEN", branch: "fix/3018-carry" },
                ref: "refs/pull/3019/head",
            },
            {
                ticket: 3024,
                title: "A ticket with no milestone breaks the list",
                source: "pr",
                pr: 3025,
                prurl: "https://example.test/pull/3025",
                sha: RcHead,
                at: at(0.2),
                state: "conflict",
                conflict: {
                    files: ["frontend/list/list.ts"],
                    branch: "fix/3024-carry-to-develop",
                    commits: [RcHead],
                    prtitle: "fix(#3024): a ticket with no milestone breaks the list",
                },
                ref: "refs/pull/3025/head",
            },
        ],
        notontrunk: 2,
        toline: [
            {
                ticket: 2998,
                title: "Open a link in a new background tab",
                commits: [
                    { sha: "c2998a", subject: "feat(#2998): open a link in the background" },
                    { sha: "c2998b", subject: "fix(#2998): keep the focus on the page" },
                ],
                state: "pending",
            },
        ],
        waiting: 9,
        waitingkinds: { feat: 5, fix: 3, other: 1 },
        waitingshas: Array.from({ length: 9 }, (_, i) => `w${i}`),
    };
}
