// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What the RC ships (FR-REL-011): the one dialog the RC's entry and the Release menu open. In the order the developer
// decides in: the version, what blocks the public release, what to check, what leaves. The report is the one the collector
// reads from git and GitHub; the dialog draws it and makes no call of its own. Invented data only.

import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ loaded: null as any, carry: [] as any[], agent: [] as any[] }));

vi.mock("react", async (original) => ({
    ...(await original<typeof import("react")>()),
    useState: (init: unknown) => {
        const isLoaded = init != null && typeof init === "object" && "done" in (init as object);
        return [isLoaded && m.loaded ? m.loaded : init, vi.fn()];
    },
    useEffect: () => {},
}));
vi.mock("../i18n/i18n", async (original) => {
    const real = await original<typeof import("../i18n/i18n")>();
    return { ...real, useT: () => real.t, useTCount: () => real.tCount };
});
vi.mock("../dialog-frame", () => ({
    DialogFrame: ({ title, children, buttons }: any) => (
        <section data-title={title}>
            {children}
            {buttons}
        </section>
    ),
}));
vi.mock("../mission/line-carry-actions", () => ({
    CarryToLineButton: (props: any) => {
        m.carry.push(props);
        return <span data-testid="carry-stub">{props.ticket}</span>;
    },
    HandToAgentButton: (props: any) => {
        m.agent.push(props);
        return <span data-testid="agent-stub">{props.fix.ticket}</span>;
    },
}));
vi.mock("../mission/mission-client", () => ({
    missionLineShips: vi.fn(),
    missionMoveTickets: vi.fn(),
    missionCancelTicket: vi.fn(),
}));
vi.mock("../open-web-link", () => ({ openWebLink: vi.fn() }));

import type { ReleaseProposal } from "../mission/next-release";
import type { ShipsReport, ShipsTicket } from "../mission/release-ships";
import { ShipsDialog } from "./ships-dialog";

function ticket(number: number, over: Partial<ShipsTicket> = {}): ShipsTicket {
    return { number, title: `Ticket ${number}`, kind: "feat", milestone: "1.2.0", commits: 2, ...over };
}

const Report: ShipsReport = {
    line: "rc-1.2.0",
    version: "1.2.0",
    trunk: "develop",
    milestone: "1.2.0",
    since: "v1.1.0",
    github: true,
    candidates: ["v1.2.0-1"],
    commits: 9,
    tickets: [
        ticket(10, { kind: "breaking", candidate: "v1.2.0-1" }),
        ticket(11),
        ticket(12, { milestone: "1.1.0" }),
        ticket(13, { fix: true, kind: "fix", commits: 1 }),
    ],
    open: [],
    warnings: [],
};

const Warned: ShipsReport = {
    ...Report,
    warnings: [
        { kind: "othermilestone", ticket: 12, title: "Ticket 12", milestone: "1.1.0" },
        {
            kind: "notonline",
            ticket: 2961,
            title: "Late fix",
            offer: { ticket: 2961, title: "Late fix", commits: [], state: "pending" },
        },
        { kind: "closed", ticket: 2970, title: "Closed one" },
        { kind: "noticket", sha: "abcdef0123456", subject: "tidy up" },
        {
            kind: "notontrunk",
            ticket: 3018,
            title: "A conflicting fix",
            fix: {
                ticket: 3018,
                title: "A conflicting fix",
                source: "pr",
                pr: 3200,
                sha: "c0ffee",
                state: "conflict",
                ref: "r",
                conflict: { files: ["a.go"], branch: "b", commits: ["c0ffee"] },
            },
        },
    ],
};

const Blocked: ShipsReport = {
    ...Report,
    open: [
        { number: 41, title: "An open bug", url: "https://github.com/o/r/issues/41", assignees: ["alice"] },
        { number: 43, title: "Another open bug", url: "https://github.com/o/r/issues/43" },
    ],
    moves: [{ number: 13, title: "1.3.0" }],
};

const Proposal: ReleaseProposal = {
    channel: "public",
    how: "line",
    base: "1.2.0",
    tag: "v1.2.0",
    source: "rc-1.2.0",
    commitssuggest: "2.0.0",
    commitslevel: "major",
    understates: true,
    reason: "",
};

function render(loaded: unknown, proposal?: ReleaseProposal): string {
    m.loaded = loaded;
    m.carry = [];
    m.agent = [];
    return renderToStaticMarkup(
        <ShipsDialog dir="/p" prefix="v" proposal={proposal} onClose={() => {}} onChanged={() => {}} />
    );
}

const Done = (report: ShipsReport) => ({ report, error: "", done: true });
const text = (html: string) => html.replace(/<[^>]*>/g, " ");

describe("while the report is read", () => {
    it("says it reads, with no list and no version yet", () => {
        const html = render({ report: null, error: "", done: false });
        expect(html).toContain('data-title="What the RC ships"');
        expect(html).toContain("Reading what the RC ships");
        expect(html).not.toContain("rc-ships-leaves");
        expect(html).not.toContain("rc-ships-version");
    });

    it("says what failed, and that no RC is open when the report is empty", () => {
        expect(render({ report: null, error: "boom", done: true })).toContain("What the RC ships could not be read");
        expect(render({ report: null, error: "", done: true })).toContain("No RC is open: there is nothing to list.");
    });
});

describe("the version (AC-3)", () => {
    it("is the tag of the RC's number, with where it comes from and the commits' suggestion as a note", () => {
        const html = render(Done(Report), Proposal);
        expect(html).toContain('data-title="What v1.2.0 ships"');
        expect(html).toMatch(/data-testid="rc-ships-tag">v1.2.0</);
        expect(html).toContain("The number frozen on rc-1.2.0.");
        expect(html).toContain("The commits alone would suggest v2.0.0 (a major version)");
        expect(html).toContain("this number understates the changes");
    });

    it("says the RC's own name when the collector hands no proposal, and draws no note", () => {
        const html = render(Done(Report));
        expect(html).toContain("The number frozen on rc-1.2.0.");
        expect(html).not.toContain("rc-ships-note");
    });
});

describe("what blocks, what to check, what leaves (AC-1, AC-2)", () => {
    it("lists them in that order, the open tickets first", () => {
        const html = render(Done({ ...Blocked, warnings: Warned.warnings }), Proposal);
        const at = (id: string) => html.indexOf(`data-testid="${id}"`);
        expect(at("rc-ships-version")).toBeGreaterThan(-1);
        expect(at("rc-ships-version")).toBeLessThan(at("ships-open-blocked"));
        expect(at("ships-open-blocked")).toBeLessThan(at("rc-ships-check"));
        expect(at("rc-ships-check")).toBeLessThan(at("rc-ships-leaves"));
    });

    it("draws the open tickets with their three exits, and the public release's wait, as a block", () => {
        const html = render(Done(Blocked), Proposal);
        expect(html.match(/data-testid="ships-open-open"/g)).toHaveLength(2);
        expect(html).toContain("Blocks the release");
        expect(html).toContain(
            "Milestone 1.2.0 has 2 open tickets: the release waits until each is moved, cancelled or finished."
        );
        expect(html).toContain("Move all to 1.3.0");
        expect(html.match(/data-testid="ships-open-cancel"/g)).toHaveLength(2);
        expect(html.match(/data-testid="ships-open-finish"/g)).toHaveLength(2);
    });

    it("draws no blocking block when no ticket is open", () => {
        expect(render(Done(Report))).not.toContain("ships-open");
    });

    it("draws each warning as a row, as a warning and never as a refusal", () => {
        const html = render(Done(Warned));
        const check = html.slice(
            html.indexOf('data-testid="rc-ships-check"'),
            html.indexOf('data-testid="rc-ships-leaves"')
        );
        for (const kind of ["othermilestone", "notonline", "closed", "noticket", "notontrunk"]) {
            expect(check).toContain(`rc-ships-warning-${kind}`);
        }
        expect(check).toContain("Warnings: the release can leave all the same.");
        expect(check).toContain("Merged before the freeze: it ships in v1.2.0.");
        expect(check).toContain("milestone 1.1.0");
        expect(html).not.toContain("rc-ships-blocked");
    });

    it("offers 'Carry to the RC' for a ticket the RC lacks, and hands a conflicting fix to the agent", () => {
        render(Done(Warned));
        expect(m.carry.map((p) => p.ticket)).toEqual([2961]);
        expect(m.carry[0].dir).toBe("/p");
        expect(m.agent).toHaveLength(1);
        expect(m.agent[0]).toMatchObject({ dir: "/p", line: "rc-1.2.0", trunk: "develop" });
        expect(m.agent[0].fix).toMatchObject({ ticket: 3018, pr: 3200 });
    });

    it("draws no check block when nothing is to be checked", () => {
        expect(render(Done(Report))).not.toContain("rc-ships-check");
    });

    it("groups what leaves by ticket and milestone, with the fixes since the freeze, and counts them", () => {
        const html = render(Done(Report));
        const leaves = html.slice(html.indexOf('data-testid="rc-ships-leaves"'));
        expect(leaves).toContain("4 tickets");
        expect(leaves).toContain("9 commits");
        expect(leaves).toContain("Since v1.1.0, candidates included.");
        expect(leaves).toContain("Milestone 1.2.0");
        expect(leaves).toContain("Another milestone");
        expect(leaves).toContain("Fixes since the freeze");
        expect(leaves.match(/data-testid="ships-ticket"/g)).toHaveLength(4);
        expect(leaves).toContain("2 commits · in v1.2.0-1");
        expect(leaves).toContain("breaking");
    });

    it("tags a ticket of another milestone with it, the one to look at", () => {
        const html = render(Done(Report));
        expect(html.match(/data-testid="ships-ticket-milestone"/g)).toHaveLength(1);
        expect(html).toContain("milestone 1.1.0");
    });

    it("shows a group's first tickets and counts the rest, and the tickets the report only counts", () => {
        const many = Array.from({ length: 11 }, (_, i) => ticket(100 + i));
        const html = render(Done({ ...Report, tickets: many, moretickets: 6 }));
        expect(html.match(/data-testid="ships-ticket"/g)).toHaveLength(8);
        expect(html).toContain("and 3 more tickets");
        expect(html).toContain("and 6 more tickets");
        expect(html).toContain("17 tickets");
    });

    it("says nothing ships yet when no commit does", () => {
        const html = render(Done({ ...Report, tickets: [], commits: 0 }));
        expect(html).toContain("No commit of the RC ships anything yet since the last release.");
    });
});

describe("when GitHub could not be read (AC-1)", () => {
    const Offline: ShipsReport = {
        ...Report,
        github: false,
        githuberror: "401 Bad credentials",
        milestone: "",
        tickets: [ticket(10, { milestone: "" }), ticket(11, { milestone: "" })],
        open: [],
    };

    it("says the list comes from git alone, and what GitHub answered", () => {
        const html = render(Done(Offline));
        expect(html).toContain("GitHub could not be read: the list comes from git alone");
        expect(html).toContain("GitHub said: 401 Bad credentials");
    });

    it("lists the tickets under one heading, never under a milestone it could not read", () => {
        const html = render(Done(Offline));
        expect(html).toContain("ships-group-all");
        expect(html).not.toContain("ships-group-milestone");
        expect(html).not.toContain("ships-group-other");
        expect(html).not.toContain("ships-ticket-milestone");
    });

    it("lists what could not be read, when the report says so", () => {
        const html = render(Done({ ...Report, unread: ["The milestone of #14 could not be read."] }));
        expect(html).toContain("rc-ships-unread");
        expect(html).toContain("The milestone of #14 could not be read.");
    });
});

describe("the words", () => {
    it("never names the release line, a machine or a system", () => {
        const html = text(render(Done({ ...Blocked, warnings: Warned.warnings }), Proposal));
        expect(html).not.toMatch(/release line/i);
        expect(html).not.toMatch(/\b(mac|macos|windows|finder)\b/i);
    });
});
