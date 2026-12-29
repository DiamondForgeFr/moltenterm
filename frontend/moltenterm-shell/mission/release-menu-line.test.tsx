// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The Release menu around an RC (FR-REL-010 AC-3, FR-REL-011): without one it offers "Freeze X.Y.Z" at its head when the
// caller can read the project again; with one it offers the RC's version, as a candidate or as the public release, and no
// computed number, and an open ticket of the RC's milestone keeps the public release back (the candidate leaves with
// them listed). The CI/CD panel's Release action gives neither, and its menu is as it was. Synthetic data only.

import { describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
    states: [] as any[],
    setters: [] as any[],
    freeze: vi.fn(),
}));
vi.mock("react", async (original) => ({
    ...(await original<typeof import("react")>()),
    useState: () => {
        const setter = vi.fn();
        mocks.setters.push(setter);
        return [mocks.states.shift(), setter];
    },
    useEffect: () => {},
    useRef: (value: unknown) => ({ current: value }),
}));
vi.mock("../i18n/i18n", async (original) => {
    const real = await original<typeof import("../i18n/i18n")>();
    return { ...real, useT: () => real.t, useTCount: () => real.tCount };
});
vi.mock("./release-setup-client", () => ({ setupCheck: vi.fn() }));
vi.mock("./mission-client", () => ({
    missionTrust: vi.fn(),
    missionRefresh: vi.fn(),
    missionLineShips: vi.fn(),
    missionFreezeLine: mocks.freeze,
    missionFreezeChoice: vi.fn(),
    missionFreezePreview: vi.fn(),
    releaseMilestone: vi.fn(),
    releaseStart: vi.fn(),
    MissionRouteId: "molten:mission",
}));
vi.mock("./runs-view", () => ({ TrustPrompt: () => null }));
vi.mock("./pipeline-tab-open", () => ({ openSetupTab: vi.fn() }));

import type { ReleaseProposal, ReleaseProposals } from "./next-release";
import { ReleaseMenu } from "./release-menu";
import { releasePlan, ReleasePlan } from "./release-model";
import type { ShipsReport } from "./release-ships";

const Steps = [{ id: "prepare", run: "true" }] as any[];
const Names = ["v1.1.0"];

function proposal(over: Partial<ReleaseProposal>): ReleaseProposal {
    return { channel: "public", how: "milestone", reason: "", ...over };
}

function proposals(publicOver: Partial<ReleaseProposal>, rcOver: Partial<ReleaseProposal> = {}): ReleaseProposals {
    return { public: proposal(publicOver), rc: proposal({ channel: "rc", ...publicOver, ...rcOver }) };
}

const Milestone = proposals(
    { how: "milestone", base: "1.1.1", version: "1.1.1", tag: "v1.1.1", source: "1.1.1", level: "patch" },
    { version: "1.1.1-1", tag: "v1.1.1-1" }
);
const Line = proposals(
    { how: "line", base: "1.1.1", version: "1.1.1", tag: "v1.1.1", source: "rc-1.1.1", level: "patch" },
    { version: "1.1.1-2", tag: "v1.1.1-2" }
);
const Taken = proposals({ how: "refused", base: "1.1.1", tag: "v1.1.1" });

function shipsOf(open: number): ShipsReport {
    return {
        line: "rc-1.1.1",
        version: "1.1.1",
        trunk: "develop",
        milestone: "1.1.1",
        github: true,
        candidates: ["v1.1.1-1"],
        commits: 4,
        tickets: [],
        open: Array.from({ length: open }, (_, i) => ({ number: 40 + i, title: `Ticket ${i}`, url: "" })),
        warnings: [],
    };
}

type MenuState = {
    plan: ReleasePlan;
    freezeVersion?: string;
    canFreeze?: boolean;
    freezing?: boolean;
    line?: { version: string; name: string };
    ships?: ShipsReport;
    onFrozen?: () => void;
    onShowShips?: () => void;
};

// The menu's useState calls, in order: open, plan, choice, version, busy, error, setupError, untrusted, drift, anchor,
// setupState, milestone, freezing, freezeVersion, canFreeze, ships.
const Setter = { open: 0, freezing: 12 };

function renderMenu(s: MenuState): any {
    mocks.setters = [];
    mocks.states = [
        true,
        s.plan,
        null,
        s.plan?.publicVersion ?? "",
        false,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        s.freezing ?? false,
        s.freezeVersion ?? "",
        s.canFreeze ?? true,
        s.ships ?? null,
    ];
    return ReleaseMenu({
        dir: "/tmp/synthetic",
        projectName: "Synthetic",
        session: null,
        rcSteps: Steps,
        publicSteps: Steps,
        milestones: [],
        onStarted: vi.fn(),
        onShowRelease: vi.fn(),
        line: s.line,
        trunk: "develop",
        onFrozen: s.onFrozen,
        onShowShips: s.onShowShips,
    });
}

function findAll(node: any, predicate: (node: any) => boolean, out: any[] = []): any[] {
    if (node == null || typeof node !== "object") {
        return out;
    }
    if (Array.isArray(node)) {
        node.forEach((child) => findAll(child, predicate, out));
        return out;
    }
    if (predicate(node)) {
        out.push(node);
    }
    findAll(node.props?.children, predicate, out);
    return out;
}

const channelTitles = (tree: any) =>
    findAll(tree, (n) => n.type?.name === "ChannelButton").map((n) => n.props.title as string);
const byTestId = (tree: any, id: string) =>
    findAll(tree, (n) => n.props?.testId === id || n.props?.["data-testid"] === id)[0];
const freezeDialog = (tree: any) => findAll(tree, (n) => n.type?.name === "GoldForReleaseDialog")[0];

describe("the Release menu offers to freeze the next milestone (AC-3)", () => {
    const plan = releasePlan(Milestone, Names);

    it("puts Freeze at the head of the menu, named for the milestone, when the caller reads the project again", () => {
        const tree = renderMenu({ plan, freezeVersion: "1.1.1", onFrozen: vi.fn() });
        expect(channelTitles(tree)[0]).toBe("Freeze 1.1.1");
        expect(byTestId(tree, "release-rc-heading").props.children).toBe("RC");
        expect(byTestId(tree, "release-freeze").props.hint).toContain("the release leaves from the RC");
    });

    it("says it freezes the next milestone when the proposal names none", () => {
        const tree = renderMenu({ plan: releasePlan(proposals({ how: "derived" }), Names), onFrozen: vi.fn() });
        expect(channelTitles(tree)[0]).toBe("Freeze the next milestone");
    });

    it("opens the confirmation, which names the commit and its tickets, and builds nothing", () => {
        const tree = renderMenu({ plan, freezeVersion: "1.1.1", onFrozen: vi.fn() });
        byTestId(tree, "release-freeze").props.onPick();
        expect(mocks.setters[Setter.freezing]).toHaveBeenCalledWith(true);
        const open = renderMenu({ plan, freezeVersion: "1.1.1", freezing: true, onFrozen: vi.fn() });
        expect(freezeDialog(open).props.mode).toBe("freeze");
        expect(freezeDialog(open).props.trunk).toBe("develop");
    });

    it("freezes the version of the confirmation at the commit chosen, then tells the caller to read again", async () => {
        mocks.freeze.mockReset();
        mocks.freeze.mockResolvedValue({ line: "rc-1.1.1", version: "1.1.1", commit: "abc" });
        const onFrozen = vi.fn();
        const tree = renderMenu({ plan, freezing: true, onFrozen });
        const problem = await freezeDialog(tree).props.onConfirm({ version: "1.1.1" }, "9e8d7c6");
        expect(problem).toBe("");
        expect(mocks.freeze).toHaveBeenCalledExactlyOnceWith("/tmp/synthetic", "1.1.1", "9e8d7c6");
        expect(onFrozen).toHaveBeenCalledTimes(1);
    });

    it("hands the refusal back as the dialog's text, and does not tell the caller", async () => {
        mocks.freeze.mockReset();
        mocks.freeze.mockRejectedValue(new Error("1.1.1 has open tickets"));
        const onFrozen = vi.fn();
        const tree = renderMenu({ plan, freezing: true, onFrozen });
        const problem = await freezeDialog(tree).props.onConfirm({ version: "1.1.1" }, "");
        expect(problem).toContain("1.1.1 has open tickets");
        expect(onFrozen).not.toHaveBeenCalled();
    });

    it("offers no Freeze off GitHub or without an open milestone, where the dialog could only show an error", () => {
        const tree = renderMenu({ plan, freezeVersion: "1.1.1", canFreeze: false, onFrozen: vi.fn() });
        expect(byTestId(tree, "release-freeze")).toBeUndefined();
        expect(byTestId(tree, "release-rc-heading")).toBeUndefined();
        expect(channelTitles(tree)[0]).toBe("Release candidate v1.1.1-1");
    });

    it("offers no Freeze to a caller that cannot read the project again: the CI/CD panel's menu is as it was", () => {
        const tree = renderMenu({ plan });
        expect(byTestId(tree, "release-freeze")).toBeUndefined();
        expect(channelTitles(tree)).toEqual(["Release candidate v1.1.1-1", "Public release v1.1.1"]);
    });
});

describe("the Release menu of an open RC (FR-REL-011)", () => {
    const plan = releasePlan(Line, Names);
    const line = { version: "1.1.1", name: "rc-1.1.1" };

    it("offers the line's candidate and public release, under the RC's heading, with no Freeze", () => {
        const tree = renderMenu({ plan, line, onFrozen: vi.fn() });
        expect(byTestId(tree, "release-line-heading").props.children).toBe("From the RC 1.1.1");
        expect(byTestId(tree, "release-freeze")).toBeUndefined();
        expect(channelTitles(tree)).toEqual(["Release candidate v1.1.1-2", "Public release v1.1.1"]);
        expect(byTestId(tree, "release-version-source").props.children).toBe("The number frozen on rc-1.1.1.");
    });

    it("offers nothing and says why when the RC's number is published already", () => {
        const tree = renderMenu({ plan: releasePlan(Taken, [...Names, "v1.1.1"]), line });
        expect(byTestId(tree, "release-line-refused").props.children).toBe(
            "v1.1.1 is already published: the RC has nothing left to release."
        );
        expect(byTestId(tree, "release-rc").props.disabled).toBe(true);
        expect(byTestId(tree, "release-public").props.disabled).toBe(true);
    });

    it("keeps the public release back while a ticket of the milestone is open, and says how many", () => {
        const tree = renderMenu({ plan, line, ships: shipsOf(2) });
        const pub = byTestId(tree, "release-public");
        expect(pub.props.disabled).toBe(true);
        expect(pub.props.hint).toBe("2 open tickets of milestone 1.1.1: the public release waits.");
        const one = byTestId(renderMenu({ plan, line, ships: shipsOf(1) }), "release-public");
        expect(one.props.hint).toBe("1 open ticket of milestone 1.1.1: the public release waits.");
    });

    it("lets the candidate leave with its open tickets, which are warned of, never refused (C6-A)", () => {
        const tree = renderMenu({ plan, line, ships: shipsOf(3) });
        expect(byTestId(tree, "release-rc").props.disabled).toBe(false);
    });

    it("lets the public release go once no ticket is open", () => {
        const tree = renderMenu({ plan, line, ships: shipsOf(0) });
        expect(byTestId(tree, "release-public").props.disabled).toBe(false);
        expect(byTestId(tree, "release-public").props.hint).toBe("Offered to all users once published.");
    });

    it("opens the list of what the RC ships from the menu, naming the open tickets when they wait", () => {
        const onShowShips = vi.fn();
        const quiet = renderMenu({ plan, line, ships: shipsOf(0), onShowShips });
        expect(byTestId(quiet, "release-ships").props.children).toContain("What v1.1.1 ships");
        const waiting = renderMenu({ plan, line, ships: shipsOf(2), onShowShips });
        const entry = byTestId(waiting, "release-ships");
        expect(JSON.stringify(entry.props.children)).toContain("What ships · 2 open tickets");
        entry.props.onClick();
        expect(mocks.setters[Setter.open]).toHaveBeenCalledWith(false);
        expect(onShowShips).toHaveBeenCalledTimes(1);
    });

    it("has no entry for the list where the caller keeps none, nor without an RC", () => {
        expect(byTestId(renderMenu({ plan, line }), "release-ships")).toBeUndefined();
        expect(
            byTestId(renderMenu({ plan: releasePlan(Milestone, Names), onShowShips: vi.fn() }), "release-ships")
        ).toBe(undefined);
    });
});
