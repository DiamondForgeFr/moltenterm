// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The Release menu words the number the collector proposes and decides none (FR-REL-011, AC-3 and AC-4): a milestone's or
// the open RC's number, the commits' suggestion as a note beside it, and no second choice. Synthetic data: last tag
// v1.1.0, the next open milestone is 1.2.0, develop carries 2 features.

import { describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
    states: [] as any[],
    setters: [] as any[],
    releaseStart: vi.fn(),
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
    releaseMilestone: vi.fn(),
    releaseStart: mocks.releaseStart,
    MissionRouteId: "molten:mission",
}));
vi.mock("./runs-view", () => ({ TrustPrompt: () => null }));
vi.mock("./pipeline-tab-open", () => ({ openSetupTab: vi.fn() }));

import { MoltenButton } from "../suite/button";
import { TextField } from "../suite/fields";
import type { ReleaseProposal, ReleaseProposals } from "./next-release";
import { ReleaseMenu } from "./release-menu";
import { releasePlan, ReleasePlan } from "./release-model";
import type { ShipsReport } from "./release-ships";

const Steps = [{ id: "prepare", run: "true" }] as any[];
const Names = ["v1.1.0"];
const Commits = [{ subject: "feat(#1): a tour" }, { subject: "feat(#2): help pages" }];

function proposal(over: Partial<ReleaseProposal>): ReleaseProposal {
    return { channel: "public", how: "derived", reason: "", ...over };
}

function proposals(publicOver: Partial<ReleaseProposal>, rcOver: Partial<ReleaseProposal> = {}): ReleaseProposals {
    return { public: proposal(publicOver), rc: proposal({ channel: "rc", ...publicOver, ...rcOver }) };
}

const Milestone = proposals(
    {
        how: "milestone",
        base: "1.2.0",
        version: "1.2.0",
        tag: "v1.2.0",
        level: "minor",
        source: "1.2.0",
        lastpublic: "v1.1.0",
        commitssuggest: "1.1.1",
        commitslevel: "patch",
    },
    { version: "1.2.0-1", tag: "v1.2.0-1" }
);
const Derived = proposals(
    { how: "derived", base: "1.2.0", version: "1.2.0", tag: "v1.2.0", level: "minor", lastpublic: "v1.1.0" },
    { version: "1.2.0-1", tag: "v1.2.0-1" }
);
const FirstPublic = proposals(
    { how: "decision", base: "1.0.0", version: "1.0.0", tag: "v1.0.0" },
    { version: "1.0.0-1", tag: "v1.0.0-1" }
);

type MenuState = {
    plan: ReleasePlan;
    choice?: "rc" | "public";
    version?: string;
    ships?: ShipsReport;
    onShowShips?: () => void;
};

// The menu's useState calls, in order: open, plan, choice, version, busy, error, setupError, untrusted, drift, anchor,
// setupState, milestone, freezing, freezeVersion, canFreeze, ships.
function renderMenu(s: MenuState): any {
    mocks.setters = [];
    mocks.states = [
        true,
        s.plan,
        s.choice ?? null,
        s.version ?? s.plan?.publicVersion ?? "",
        false,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        false,
        "",
        false,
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
        line: s.ships ? { version: "1.2.0", name: "rc-1.2.0" } : undefined,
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
const startButton = (tree: any) => findAll(tree, (n) => n.type === MoltenButton && n.props.variant === "primary")[0];

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("the Release menu words the collector's number (FR-REL-011)", () => {
    const plan = releasePlan(Milestone, Names, {}, Commits);

    it("offers the milestone's RC and public release, and no number of its own", () => {
        const tree = renderMenu({ plan });
        expect(channelTitles(tree)).toEqual(["Release candidate v1.2.0-1", "Public release v1.2.0"]);
    });

    it("says where the number comes from, and what the commits alone would suggest only as a note", () => {
        const tree = renderMenu({ plan });
        expect(byTestId(tree, "release-version-source").props.children).toBe("The number of milestone 1.2.0.");
        expect(byTestId(tree, "release-commits-note").props.children).toBe(
            "The commits alone would suggest v1.1.1 (a patch version)."
        );
    });

    it("notes a number that understates the changes, and writes every version as a tag", () => {
        const understated = releasePlan(
            proposals(
                { ...Milestone.public, commitssuggest: "2.0.0", commitslevel: "major", understates: true },
                { version: "1.2.0-1", tag: "v1.2.0-1" }
            ),
            Names
        );
        const tree = renderMenu({ plan: understated });
        expect(byTestId(tree, "release-commits-note").props.children).toBe(
            "The commits alone would suggest v2.0.0 (a major version): this number understates the changes."
        );
        expect(channelTitles(tree)).toEqual(["Release candidate v1.2.0-1", "Public release v1.2.0"]);
    });

    it("draws no version note for a number the commits derive: the hint is the reason", () => {
        const derived = releasePlan(Derived, Names, {}, Commits);
        const tree = renderMenu({ plan: derived });
        expect(byTestId(tree, "release-version-note")).toBeUndefined();
        expect(channelTitles(tree)).toEqual(["Release candidate v1.2.0-1", "Public release v1.2.0"]);
    });

    it("starts the proposed tag of the chosen channel, through the same release steps, without a confirmation", async () => {
        mocks.releaseStart.mockReset();
        mocks.releaseStart.mockResolvedValue({});
        const tree = renderMenu({ plan, choice: "public" });
        expect(startButton(tree).props.children).toContain("Start v1.2.0");
        startButton(tree).props.onClick();
        await settle();
        expect(mocks.releaseStart).toHaveBeenCalledExactlyOnceWith("/tmp/synthetic", "public", "v1.2.0", undefined);
        mocks.releaseStart.mockClear();
        const rc = renderMenu({ plan, choice: "rc" });
        startButton(rc).props.onClick();
        await settle();
        expect(mocks.releaseStart).toHaveBeenCalledExactlyOnceWith("/tmp/synthetic", "rc", "v1.2.0-1", undefined);
    });

    it("asks for the first public number when it is a choice, and starts only a number the project can release", async () => {
        mocks.releaseStart.mockReset();
        mocks.releaseStart.mockResolvedValue({});
        const first = releasePlan(FirstPublic, [], { tagprefix: "v", firstpublic: "1.0.0" });
        const typing = renderMenu({ plan: first, choice: "public", version: "1.0.0" });
        expect(findAll(typing, (n) => n.type === TextField)).toHaveLength(1);
        expect(startButton(typing).props.disabled).toBe(false);
        const below = renderMenu({ plan: first, choice: "public", version: "0.9.0" });
        expect(startButton(below).props.disabled).toBe(true);
        startButton(typing).props.onClick();
        await settle();
        expect(mocks.releaseStart).toHaveBeenCalledExactlyOnceWith("/tmp/synthetic", "public", "v1.0.0", undefined);
    });

    it("offers nothing to start when no release is worth one", () => {
        const nothing = releasePlan(proposals({ how: "refused", lastpublic: "v1.1.0", reason: "nothing" }), Names);
        const tree = renderMenu({ plan: nothing });
        expect(byTestId(tree, "release-rc").props.disabled).toBe(true);
        expect(byTestId(tree, "release-public").props.disabled).toBe(true);
        expect(startButton(tree).props.disabled).toBe(true);
    });
});
