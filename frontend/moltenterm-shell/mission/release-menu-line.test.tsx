// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The Release menu around an RC (FR-REL-010 AC-3): without one it offers "Freeze X.Y.Z" at its head when the caller can
// read the project again; with one it offers the RC's version, as a candidate or as the public release, and no computed
// number. The CI/CD panel's Release action gives neither, and its menu is as it was. Synthetic data only.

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
    return { ...real, useT: () => real.t };
});
vi.mock("./release-setup-client", () => ({ setupCheck: vi.fn() }));
vi.mock("./mission-client", () => ({
    missionTrust: vi.fn(),
    missionRefresh: vi.fn(),
    missionFreezeLine: mocks.freeze,
    missionFreezeChoice: vi.fn(),
    missionFreezePreview: vi.fn(),
    releaseMilestone: vi.fn(),
    releaseStart: vi.fn(),
    MissionRouteId: "molten:mission",
}));
vi.mock("./runs-view", () => ({ TrustPrompt: () => null }));
vi.mock("./pipeline-tab-open", () => ({ openSetupTab: vi.fn() }));

import { RawTag } from "./mission-model";
import { ReleaseMenu } from "./release-menu";
import { lineRelease, plannedRelease, PlannedRelease, releasePlan, ReleasePlan } from "./release-model";
import { releaseState } from "./versions";

const Steps = [{ id: "prepare", run: "true" }] as any[];

function planOf(names: string[]): ReleasePlan {
    const features = ["feat(#1): a tour", "feat(#2): help pages"].map((subject, i) => ({
        sha: `f${i}`,
        date: "2026-11-05",
        subject,
    }));
    const tags: RawTag[] = names.map((name) => ({
        name,
        date: "2026-11-01",
        sha: "c" + name,
        notes: null,
        notesInternal: null,
    }));
    return releasePlan(releaseState(tags, features, features), names);
}

type MenuState = {
    plan: ReleasePlan;
    planned: PlannedRelease;
    freezeVersion?: string;
    canFreeze?: boolean;
    freezing?: boolean;
    line?: { version: string; name: string };
    onFrozen?: () => void;
};

// The menu's useState calls, in order: open, plan, planned, choice, fromPlan, confirming, confirmedTag, version, busy,
// error, setupError, untrusted, drift, anchor, setupState, milestone, freezing, freezeVersion, canFreeze.
function renderMenu(s: MenuState): any {
    mocks.setters = [];
    mocks.states = [
        true,
        s.plan,
        s.planned,
        null,
        false,
        false,
        null,
        s.plan.publicVersion ?? "",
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
    const plan = planOf(["v1.1.0"]);
    const planned = plannedRelease(plan, { tag: "v1.1.1", milestonefirst: true, bigger: true });

    it("puts Freeze at the head of the menu, named for the milestone, when the caller reads the project again", () => {
        const tree = renderMenu({ plan, planned, freezeVersion: "1.1.1", onFrozen: vi.fn() });
        expect(channelTitles(tree)[0]).toBe("Freeze 1.1.1");
        expect(byTestId(tree, "release-rc-heading").props.children).toBe("RC");
        expect(byTestId(tree, "release-freeze").props.hint).toContain("the release leaves from the RC");
    });

    it("says it freezes the next milestone when the station names none", () => {
        const tree = renderMenu({ plan, planned: null, onFrozen: vi.fn() });
        expect(channelTitles(tree)[0]).toBe("Freeze the next milestone");
    });

    it("opens the confirmation, which names the commit and its tickets, and builds nothing", () => {
        const tree = renderMenu({ plan, planned, freezeVersion: "1.1.1", onFrozen: vi.fn() });
        byTestId(tree, "release-freeze").props.onPick();
        expect(mocks.setters[16]).toHaveBeenCalledWith(true);
        const open = renderMenu({ plan, planned, freezeVersion: "1.1.1", freezing: true, onFrozen: vi.fn() });
        expect(freezeDialog(open).props.mode).toBe("freeze");
        expect(freezeDialog(open).props.trunk).toBe("develop");
    });

    it("freezes the version of the confirmation at the commit chosen, then tells the caller to read again", async () => {
        mocks.freeze.mockReset();
        mocks.freeze.mockResolvedValue({ line: "rc-1.1.1", version: "1.1.1", commit: "abc" });
        const onFrozen = vi.fn();
        const tree = renderMenu({ plan, planned, freezing: true, onFrozen });
        const problem = await freezeDialog(tree).props.onConfirm({ version: "1.1.1" }, "9e8d7c6");
        expect(problem).toBe("");
        expect(mocks.freeze).toHaveBeenCalledExactlyOnceWith("/tmp/synthetic", "1.1.1", "9e8d7c6");
        expect(onFrozen).toHaveBeenCalledTimes(1);
    });

    it("hands the refusal back as the dialog's text, and does not tell the caller", async () => {
        mocks.freeze.mockReset();
        mocks.freeze.mockRejectedValue(new Error("1.1.1 has open tickets"));
        const onFrozen = vi.fn();
        const tree = renderMenu({ plan, planned, freezing: true, onFrozen });
        const problem = await freezeDialog(tree).props.onConfirm({ version: "1.1.1" }, "");
        expect(problem).toContain("1.1.1 has open tickets");
        expect(onFrozen).not.toHaveBeenCalled();
    });

    it("offers no Freeze off GitHub or without an open milestone, where the dialog could only show an error", () => {
        const tree = renderMenu({ plan, planned, freezeVersion: "1.1.1", canFreeze: false, onFrozen: vi.fn() });
        expect(byTestId(tree, "release-freeze")).toBeUndefined();
        expect(byTestId(tree, "release-rc-heading")).toBeUndefined();
        expect(channelTitles(tree)[0]).toBe("Release candidate v1.1.1-1");
    });

    it("offers no Freeze to a caller that cannot read the project again: the CI/CD panel's menu is as it was", () => {
        const tree = renderMenu({ plan, planned });
        expect(byTestId(tree, "release-freeze")).toBeUndefined();
        expect(channelTitles(tree)).toEqual([
            "Release candidate v1.1.1-1",
            "Public release v1.1.1",
            "Release candidate v1.2.0-1",
            "Public release v1.2.0",
        ]);
    });
});

describe("the Release menu of an RC (AC-3)", () => {
    const line = { version: "1.2.0", name: "rc-1.2.0" };
    const plan = planOf(["v1.1.0", "v1.2.0-1"]);

    it("offers the RC's next candidate and its public release, and no computed number, no Freeze", () => {
        const tree = renderMenu({ plan, planned: lineRelease(plan, "1.2.0"), line, onFrozen: vi.fn() });
        expect(channelTitles(tree)).toEqual(["Release candidate v1.2.0-2", "Public release v1.2.0"]);
        expect(byTestId(tree, "release-planned-heading").props.children).toBe("From the RC 1.2.0");
        expect(byTestId(tree, "release-computed-heading")).toBeUndefined();
        expect(byTestId(tree, "release-freeze")).toBeUndefined();
    });

    it("says the RC has nothing left to release once its public tag exists", () => {
        const tagged = planOf(["v1.1.0", "v1.2.0-1", "v1.2.0"]);
        const tree = renderMenu({ plan: tagged, planned: lineRelease(tagged, "1.2.0"), line });
        expect(channelTitles(tree)).toEqual([]);
        expect(byTestId(tree, "release-planned-refused").props.children).toBe(
            "v1.2.0 is already published: the RC has nothing left to release."
        );
    });

    it("labels its button for the RC's version", () => {
        const tree = renderMenu({ plan, planned: lineRelease(plan, "1.2.0"), line });
        const button = findAll(tree, (n) => typeof n.props?.["aria-expanded"] === "boolean")[0];
        expect(JSON.stringify(button.props.children)).toContain("Release 1.2.0");
    });
});
