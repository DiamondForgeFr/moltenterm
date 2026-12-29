// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The header band while an RC is open (FR-REL-010 AC-2, AC-3, AC-4, AC-6): two stations side by side, the RC's with its own
// Release button and its way out, develop's counting only what waits since the fork. Invented data only.

import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const seen = vi.hoisted(() => ({ release: [] as any[], actions: [] as any[], gold: 0 }));

vi.mock("../mission/release-menu", () => ({
    ReleaseMenu: (props: any) => {
        seen.release.push(props);
        return <span data-testid="release-menu-stub" />;
    },
    ReleaseSetupEntry: () => <span data-testid="release-setup-stub" />,
}));
vi.mock("./project-actions", () => ({
    ProjectActions: (props: any) => {
        seen.actions.push(props);
        return <span data-testid="project-actions-stub">{props.releaseEntry}</span>;
    },
}));
vi.mock("./gold-marker", () => ({
    GoldMarker: () => {
        seen.gold++;
        return <span data-testid="gold-marker-stub" />;
    },
}));
vi.mock("./pending-changes-dialog", () => ({ PendingChangesDialog: () => null }));
vi.mock("../mission/abandon-rc-dialog", () => ({ AbandonRcDialog: () => null }));
vi.mock("../workspace-icon", () => ({ WorkspaceIcon: () => null }));

import type { MissionSnapshot } from "../mission/mission-model";
import type { LineFacts } from "../mission/release-line-facts";
import { LineStationHeader } from "./line-station-header";
import { NextStationHeader } from "./next-station-header";
import type { ProjectCardProps } from "./project-context";

const Line: LineFacts = {
    name: "rc-1.2.0",
    version: "1.2.0",
    trunk: "develop",
    commit: "f3024aaaaaaa",
    cut: "a3f9c21aaaaaaaa",
    cutdate: "2026-12-10T09:00:00Z",
    tickets: 16,
    fixes: [
        { title: "one", source: "pr", sha: "a1", state: "carried", ref: "r1", ticket: 3012 },
        { title: "two", source: "pr", sha: "a2", state: "pending", ref: "r2", ticket: 3018 },
    ],
    notontrunk: 1,
    toline: [],
    waiting: 9,
    waitingkinds: { feat: 5, fix: 3, other: 1 },
    waitingshas: ["w1", "w2"],
};

const Milestones = [
    { number: 1, title: "1.2.0", open_issues: 0, closed_issues: 16, due_on: "2026-12-19T00:00:00Z", html_url: "u1" },
    { number: 2, title: "1.3.0", open_issues: 11, closed_issues: 0, due_on: "2027-01-16T00:00:00Z", html_url: "u2" },
];

function props(line: LineFacts | null, over: Partial<ProjectCardProps> = {}): ProjectCardProps {
    const snapshot = {
        line,
        git: {
            trunk: "develop",
            release: "main",
            branches: [],
            tags: [],
            ahead: [
                { sha: "w1", date: "2026-12-11T10:00:00Z", subject: "feat(#2995): after the freeze" },
                { sha: "frozen", date: "2026-12-01T10:00:00Z", subject: "feat(#2977): held by the freeze" },
            ],
            sincepublic: [],
            tagprefix: "v",
            versionsdeclared: true,
        },
        github: { milestones: Milestones },
        // The collector's answer while the RC is open: the RC's number, and the milestones after it (Proposals.Following).
        nextrelease: {
            public: { channel: "public", how: "line", base: "1.2.0", tag: "v1.2.0", reason: "" },
            rc: { channel: "rc", how: "line", base: "1.2.0", tag: "v1.2.0-1", reason: "" },
            following: [{ number: 2, title: "1.3.0", open_issues: 11, html_url: "u2", due_on: "2027-01-16T00:00:00Z" }],
        },
        pipeline: { present: true },
    } as unknown as MissionSnapshot;
    return {
        project: { dir: "/p", workspace: null },
        projectName: "Orbit Notes",
        snapshot,
        refresh: () => {},
        pipeline: { schema: 1, name: "p", ci: { jobs: [{ name: "lint", run: "true" }] } },
        runs: [],
        ci: null,
        reloadCi: () => {},
        release: null,
        reloadRelease: () => {},
        startBuild: async () => "",
        startStep: () => {},
        runCi: () => {},
        showRuns: () => {},
        group: null,
        ...over,
    } as unknown as ProjectCardProps;
}

function element(html: string, testId: string): string {
    const at = html.indexOf(`data-testid="${testId}"`);
    return at < 0 ? "" : html.slice(html.lastIndexOf("<", at), html.indexOf(">", at) + 1);
}

// The milestone's due date is read against today: the clock is fixed, never waited on.
beforeEach(() => {
    seen.release = [];
    seen.actions = [];
    seen.gold = 0;
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-15T12:00:00Z"));
});

afterEach(() => {
    vi.useRealTimers();
});

describe("the header band with an RC open (AC-2)", () => {
    let html = "";
    beforeEach(() => {
        html = renderToStaticMarkup(<LineStationHeader {...props(Line)} />);
    });

    it("has two rows: the RC's and develop's, in the order of the release", () => {
        expect(html).toContain('data-lines="two"');
        expect(html.indexOf('data-testid="next-station-rc"')).toBeGreaterThan(-1);
        expect(html.indexOf('data-testid="next-station-rc"')).toBeLessThan(
            html.indexOf('data-testid="next-station-develop"')
        );
        expect(html).toContain("lane-swatch-rc");
        expect(html).toContain("lane-swatch-develop");
    });

    it("says the RC by its number, its public version and the commit it was cut from, never a freeze time the record lacks", () => {
        expect(html).toContain("RC 1.2.0");
        expect(html).toContain(">v1.2.0<");
        expect(html).toMatch(/Cut from the commit of [^<]*10[^<]* \(a3f9c21\)/);
        expect(html).not.toMatch(/Frozen on/);
        expect(html).toContain("due in 4 days");
    });

    it("counts what the RC ships and the fixes it took, and says what the trunk lacks", () => {
        const ships = html.slice(html.indexOf('data-testid="rc-ships"'));
        expect(ships).toContain(">16<");
        expect(ships).toContain("What v1.2.0 ships");
        expect(ships).toContain("of which 2 fixes since the freeze");
        expect(ships).toContain("1 not on develop yet");
    });

    it("shows develop's station: the milestone after the RC's, what waits since the fork", () => {
        const develop = html.slice(html.indexOf('data-testid="next-station-develop"'));
        expect(develop).toContain("develop · next station");
        expect(develop).toContain(">v1.3.0<");
        expect(develop).toContain("The milestone 1.3.0; 11 open tickets.");
        expect(develop).toContain("Waiting on develop");
        expect(develop).toContain(">9<");
        expect(develop).toContain("changes since the RC forked");
    });

    it("lists only the commits since the fork under develop, never what the freeze holds", () => {
        expect(html).toContain("after the freeze");
        expect(html).not.toContain("held by the freeze");
    });

    it("names no release line and no machine: the line is the RC", () => {
        expect(html).not.toMatch(/release line/i);
    });
});

describe("the RC's own buttons (AC-3)", () => {
    it("gives the Release menu the line, so that it offers the RC's version and no other", () => {
        renderToStaticMarkup(<LineStationHeader {...props(Line)} />);
        expect(seen.release).toHaveLength(1);
        expect(seen.release[0].line).toEqual({ version: "1.2.0", name: "rc-1.2.0" });
        expect(seen.release[0].trunk).toBe("develop");
        expect(seen.release[0].onFrozen).toBeUndefined();
    });

    it("keeps the project's actions on develop's row, with no Release button of their own", () => {
        const html = renderToStaticMarkup(<LineStationHeader {...props(Line)} />);
        expect(seen.actions).toHaveLength(1);
        expect(seen.actions[0].releaseEntry).toBeNull();
        const develop = html.slice(html.indexOf('data-testid="next-station-develop"'));
        expect(develop).toContain("project-actions-stub");
        expect(html.slice(0, html.indexOf('data-testid="next-station-develop"'))).not.toContain("project-actions-stub");
    });

    it("offers the way out of the RC behind a labelled more button", () => {
        const html = renderToStaticMarkup(<LineStationHeader {...props(Line)} />);
        const more = element(html, "rc-more");
        expect(more).toContain('aria-label="More actions for the RC"');
        expect(more).toContain('aria-haspopup="menu"');
        expect(more).toContain('aria-expanded="false"');
    });

    it("draws no Release menu and no gold when the project has no pipeline", () => {
        const html = renderToStaticMarkup(<LineStationHeader {...props(Line, { pipeline: null })} />);
        expect(seen.release).toHaveLength(0);
        expect(seen.gold).toBe(0);
        expect(html).toContain('data-testid="rc-more"');
    });
});

describe("what ships (AC-4)", () => {
    it("is an entry on each station, the RC's a button named for its version", () => {
        const html = renderToStaticMarkup(<LineStationHeader {...props(Line)} />);
        const ships = element(html, "rc-ships");
        expect(ships).toContain("<button");
        expect(ships).toContain('data-tip="List what v1.2.0 ships"');
        expect(element(html, "next-station-waiting")).toContain("<button");
    });

    it("shows the ticket count as unknown when git could not count them", () => {
        const html = renderToStaticMarkup(<LineStationHeader {...props({ ...Line, tickets: -1 })} />);
        expect(html.slice(html.indexOf('data-testid="rc-ships"'))).toContain(">…<");
    });
});

describe("a project with no RC open is as it was (AC-6)", () => {
    let html = "";
    beforeEach(() => {
        html = renderToStaticMarkup(<NextStationHeader {...props(null)} />);
    });

    it("draws the single station band, with no second row and no lane swatch", () => {
        expect(html).toContain('data-testid="next-station"');
        expect(html).toContain('data-testid="next-station-version"');
        expect(html).toContain('data-testid="next-station-waiting"');
        expect(html).not.toContain("data-lines");
        expect(html).not.toContain("next-station-rc");
        expect(html).not.toContain("next-station-develop");
        expect(html).not.toContain("lane-swatch");
    });

    it("keeps the Release menu in the band, with no line and with the freeze entry's callback", () => {
        expect(seen.release).toHaveLength(1);
        expect(seen.release[0].line).toBeUndefined();
        expect(typeof seen.release[0].onFrozen).toBe("function");
        expect(seen.actions[0].releaseEntry).not.toBeNull();
    });
});
