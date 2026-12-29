// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The RC's block under the line map (FR-REL-010, frame 4): each fix with where its carry stands, the tickets the RC lacks
// with "Carry to the RC", a block folded while nothing waits, and no block at all without an RC (AC-6). Invented data only.

import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../mission/line-carry-actions", () => ({
    HandToAgentButton: (p: any) => <span data-testid="hand-stub" data-ticket={p.fix.ticket} data-trunk={p.trunk} />,
    CarryToLineButton: (p: any) => <span data-testid="carry-stub" data-ticket={p.ticket} />,
}));

import type { LineFacts } from "../mission/release-line-facts";
import type { ProjectCardProps } from "./project-context";
import { hasRcBlock, RcBlock } from "./rc-block";
import { RcBlockView } from "./rc-block-view";

const Carry = { number: 3015, url: "u", state: "merged", branch: "fix/3012-carry" };

function line(over: Partial<LineFacts> = {}): LineFacts {
    return {
        name: "rc-1.2.0",
        version: "1.2.0",
        trunk: "develop",
        commit: "f3024aaaaaaa",
        cut: "a3f9c21aaaaaaaa",
        cutdate: "2026-12-10T09:00:00Z",
        tickets: 16,
        fixes: [
            {
                ticket: 3012,
                title: "The gold reads a manifest with no branch",
                source: "pr",
                sha: "f3012",
                at: "2026-12-11T10:00:00Z",
                state: "carried",
                carry: Carry,
                ref: "r1",
            },
            {
                ticket: 3018,
                title: "The Release menu lists the RC",
                source: "pr",
                sha: "f3018",
                at: "2026-12-13T10:00:00Z",
                state: "carrying",
                carry: { ...Carry, number: 3019, state: "open" },
                ref: "r2",
            },
            {
                ticket: 3024,
                title: "A crash on the list",
                source: "pr",
                sha: "f3024",
                at: "2026-12-15T08:00:00Z",
                state: "conflict",
                ref: "r3",
            },
        ],
        notontrunk: 2,
        toline: [
            {
                ticket: 2998,
                title: "A late fix of the milestone",
                commits: [
                    { sha: "c1", subject: "fix(#2998): one" },
                    { sha: "c2", subject: "fix(#2998): two" },
                ],
                state: "pending",
            },
            {
                ticket: 2999,
                title: "Another one",
                commits: [{ sha: "c3", subject: "fix(#2999): one" }],
                state: "carrying",
                carry: { ...Carry, number: 3030, state: "open" },
            },
        ],
        waiting: 3,
        waitingkinds: { feat: 1, fix: 2, other: 0 },
        ...over,
    };
}

function props(facts: LineFacts | null): ProjectCardProps {
    return {
        project: { dir: "/p" },
        snapshot: { line: facts, git: { trunk: "develop" } },
    } as unknown as ProjectCardProps;
}

const render = (facts: LineFacts | null) => renderToStaticMarkup(<RcBlockView {...props(facts)} />);

beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-15T12:00:00Z"));
});

afterEach(() => {
    vi.useRealTimers();
});

describe("the RC's block under the map (frame 4)", () => {
    it("is a section block titled by the RC, open because something waits for the developer", () => {
        const html = render(line());
        expect(html).toContain("RC 1.2.0");
        expect(html).toContain('data-testid="rc-block"');
        expect(html).toContain("data-waiting");
        expect(html).not.toContain("data-folded");
        expect(html).toContain("2 need you");
    });

    it("lists each fix with its ticket, its title and where its carry stands", () => {
        const html = render(line());
        expect(html.match(/data-testid="rc-block-fix"/g)).toHaveLength(3);
        expect(html).toContain("#3012 The gold reads a manifest with no branch");
        expect(html).toContain("on develop · #3015");
        expect(html).toContain("carry in progress · PR #3019");
        expect(html).toContain("carry conflicts with develop");
        expect(html).toContain("Merged on the RC on");
    });

    it("hands only the conflicting carry to an agent", () => {
        const html = render(line());
        expect(html.match(/data-testid="hand-stub"/g)).toHaveLength(1);
        expect(html).toContain('data-ticket="3024"');
        expect(html).toContain('data-trunk="develop"');
    });

    it("lists the tickets of the milestone the RC lacks, and offers to carry only the one not carried yet", () => {
        const html = render(line());
        expect(html).toContain("From milestone 1.2.0, merged on develop after the freeze");
        expect(html.match(/data-testid="rc-block-offer"/g)).toHaveLength(2);
        expect(html).toContain("#2998 A late fix of the milestone");
        expect(html).toContain("2 commits");
        expect(html).toContain("1 commit");
        expect(html).toContain("not in the RC");
        expect(html).toContain("to carry");
        expect(html).toContain("carry to the RC open · PR #3030");
        expect(html.match(/data-testid="carry-stub"/g)).toHaveLength(1);
        expect(html).toContain('data-ticket="2998"');
    });

    it("folds on its line, with the count of its fixes, when nothing waits", () => {
        const html = render(line({ fixes: line().fixes.filter((f) => f.state !== "conflict"), toline: [] }));
        expect(html).toContain("data-folded");
        expect(html).not.toContain("data-waiting");
        expect(html).toContain("2 fixes");
        expect(html).not.toContain("From milestone");
    });

    it("says there is no fix yet, without a band of offers, for an RC that took none", () => {
        const html = render(line({ fixes: [], toline: [] }));
        expect(html).toContain("no fix yet");
        expect(html).toContain('data-testid="rc-block-no-fix"');
        expect(html).toContain("No fix has entered the RC since the freeze.");
    });

    it("names the RC as the RC on screen, never by its branch", () => {
        const text = render(line()).replace(/<[^>]*>/g, " ");
        expect(text).not.toContain("rc-1.2.0");
        expect(text).not.toMatch(/release line/i);
    });
});

describe("a project with no RC open (AC-6)", () => {
    it("has no RC block: the card is not there, and its view draws nothing", () => {
        expect(hasRcBlock(props(null))).toBe(false);
        expect(hasRcBlock(props(line()))).toBe(true);
        expect(renderToStaticMarkup(<RcBlock {...props(null)} />)).toBe("");
        expect(render(null)).toBe("");
    });
});
