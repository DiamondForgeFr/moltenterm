// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What a control of the CI/CD panel's Actions does when it is clicked (#2697): the trigger puts the app's launcher behind
// each action, and never one behind an action that runs: that control shows the run's row. The launchers themselves (the
// CI card, the Build and Release cards, the CD tab's confirmation, the sync) are the app's own and have their own tests.

import { globalStore } from "@/app/store/jotaiStore";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ActionControl } from "./cicd-actions";
import { ActionTrigger, CicdLaunch, CicdLaunchProvider, revealRun, showRunRow } from "./cicd-actions-launch";
import { cicdActionViews, type CicdActionView } from "./cicd-actions-model";
import type { CicdAction, CicdLast, CicdPlan } from "./cicd-live-client";

// The folds of the live blocks, as the developer left them (an atom the test sets) and what the panel opened for now.
const folding = vi.hoisted(() => ({ atom: null as any, opened: [] as string[] }));

vi.mock("./cicd-live-folds", async (original) => {
    const real = await original<typeof import("./cicd-live-folds")>();
    const { atom } = await import("jotai");
    folding.atom = atom({ session: {}, saved: {} });
    return {
        ...real,
        CicdLiveFolds: {
            getInstance: () => ({
                foldsAtom: folding.atom,
                openForNow: (dir: string, id: string) => folding.opened.push(`${dir}:${id}`),
            }),
        },
    };
});

function saveFolds(saved: Record<string, boolean>) {
    globalStore.set(folding.atom, { session: {}, saved });
}

// What the Release control gives the Release menu: the real menu is drawn, and its props are kept.
const released = vi.hoisted(() => ({ props: [] as any[] }));

vi.mock("./release-menu", async (original) => {
    const real = await original<typeof import("./release-menu")>();
    const { createElement } = await import("react");
    return {
        ...real,
        ReleaseMenu: (props: any) => {
            released.props.push(props);
            return createElement(real.ReleaseMenu, props);
        },
    };
});

const Now = 1_000_000_000;
const Repo = "https://github.com/acme/orbit-notes";

const actions: CicdAction[] = [
    { id: "ci", kind: "ci", place: "local" },
    { id: "build:gold", kind: "build", place: "local", targetid: "gold", title: "Gold" },
    { id: "build:rc", kind: "build", place: "local", targetid: "rc", title: "RC" },
    { id: "release", kind: "release", place: "local", channels: ["rc"] },
    { id: "step:lint", kind: "step", place: "local", targetid: "lint", title: "Lint" },
    {
        id: "step:deploy-prod",
        kind: "deploy",
        place: "local",
        targetid: "deploy-prod",
        title: "Deploy",
        environment: "production",
    },
    { id: "sync:1", kind: "sync", place: "local", targetid: "sync-1", title: "orbit-core" },
    {
        id: "workflow:nightly.yml",
        kind: "workflow",
        place: "github",
        targetid: "nightly.yml",
        title: "Nightly",
        file: "nightly.yml",
        dispatch: true,
    },
];

const plan: CicdPlan = { dir: "/p", at: Now, valid: true, present: true, actions, jobs: [] };

function last(state: CicdLast["state"]): CicdLast {
    return { state, progress: -1, startedat: Now };
}

function views(lasts: Record<string, CicdLast> = {}, github = Repo): CicdActionView[] {
    return cicdActionViews(plan, lasts, github);
}

function launcher(over: Partial<CicdLaunch> = {}): CicdLaunch {
    return {
        dir: "/p",
        projectName: "orbit-notes",
        pipeline: null,
        milestones: [],
        github: Repo,
        showShips: vi.fn(),
        lock: { pending: "", run: async () => true },
        syncing: new Set(),
        follow: vi.fn(),
        open: vi.fn(),
        started: vi.fn(),
        startBuild: vi.fn(async () => ""),
        deploy: vi.fn(),
        sync: vi.fn(),
        ...over,
    };
}

// The control a view's trigger draws, when the launch is as given.
function control(view: CicdActionView, launch: CicdLaunch): ActionControl {
    let drawn: ActionControl = null;
    renderToStaticMarkup(
        <CicdLaunchProvider value={launch}>
            <ActionTrigger
                view={view}
                render={(c) => {
                    drawn = c;
                    return null;
                }}
            />
        </CicdLaunchProvider>
    );
    return drawn;
}

const by = (all: CicdActionView[], id: string) => all.find((v) => v.id === id);

describe("an action that runs is not launched again (#2697)", () => {
    it("shows its run when its control is clicked, whichever its kind, and starts nothing", () => {
        const lasts = Object.fromEntries(
            actions.filter((a) => a.kind !== "workflow").map((a) => [a.id, last("running")])
        );
        const all = views(lasts);
        for (const action of actions.filter((a) => a.kind !== "workflow")) {
            const launch = launcher();
            const drawn = control(by(all, action.id), launch);
            expect(drawn.opens, action.id).toBeUndefined();
            drawn.onClick();
            expect(launch.follow, action.id).toHaveBeenCalledWith(by(all, action.id));
            expect(launch.deploy, action.id).not.toHaveBeenCalled();
            expect(launch.sync, action.id).not.toHaveBeenCalled();
            expect(launch.startBuild, action.id).not.toHaveBeenCalled();
            expect(launch.started, action.id).not.toHaveBeenCalled();
        }
    });

    it("shows the run that holds it when another build, or another step, runs", () => {
        const all = views({ "build:gold": last("running"), "step:lint": last("running") });
        for (const id of ["build:rc", "step:deploy-prod"]) {
            const launch = launcher();
            const drawn = control(by(all, id), launch);
            expect(drawn.opens, id).toBeUndefined();
            drawn.onClick();
            expect(launch.follow, id).toHaveBeenCalledWith(by(all, id));
            expect(launch.deploy, id).not.toHaveBeenCalled();
        }
    });

    it("keeps the control of a run that is going usable while another launch waits for the answer", () => {
        const launch = launcher({ lock: { pending: "build:rc", run: async () => true } });
        const drawn = control(by(views({ ci: last("running") }), "ci"), launch);
        expect(drawn.disabled).toBeFalsy();
        drawn.onClick();
        expect(launch.follow).toHaveBeenCalledTimes(1);
    });
});

describe("an action that is not running is launched through its own launcher (#2697)", () => {
    it("runs an adapter step and starts a sync at once, and hands a deploy to the confirmation first", () => {
        const all = views();
        const launch = launcher();
        control(by(all, "step:lint"), launch).onClick();
        control(by(all, "step:deploy-prod"), launch).onClick();
        control(by(all, "sync:1"), launch).onClick();
        expect(launch.deploy).toHaveBeenNthCalledWith(1, by(all, "step:lint"));
        expect(launch.deploy).toHaveBeenNthCalledWith(2, by(all, "step:deploy-prod"));
        expect(launch.sync).toHaveBeenCalledWith(by(all, "sync:1"));
        expect(launch.follow).not.toHaveBeenCalled();
    });

    it("opens a card under the CI, a build and the release, which choose before they start", () => {
        const all = views();
        for (const id of ["ci", "build:gold", "release"]) {
            const drawn = control(by(all, id), launcher());
            expect(drawn.opens, id).toEqual({ open: false });
            expect(drawn.disabled, id).toBeFalsy();
        }
    });

    it("holds every launch while one waits for the answer, and marks the one that waits as busy", () => {
        const all = views();
        const launch = launcher({ lock: { pending: "step:lint", run: async () => true } });
        for (const id of ["ci", "build:gold", "release", "step:deploy-prod", "sync:1"]) {
            expect(control(by(all, id), launch).disabled, id).toBe(true);
        }
        const waiting = control(by(all, "step:lint"), launch);
        expect(waiting.disabled).toBe(true);
        expect(waiting.busy).toBe(true);
        expect(control(by(all, "ci"), launch).busy).toBeFalsy();
    });

    it("keeps a sync that runs from holding the other launches, and from being started twice", () => {
        const all = views();
        const launch = launcher({ syncing: new Set(["sync:1"]) });
        const sync = control(by(all, "sync:1"), launch);
        expect(sync.busy).toBe(true);
        expect(sync.disabled).toBe(true);
        expect(control(by(all, "step:lint"), launch).disabled).toBe(false);
        expect(control(by(all, "build:gold"), launch).disabled).toBe(false);
    });
});

describe("the Release control under an open RC (FR-REL-011, #2915)", () => {
    function releaseProps(launch: CicdLaunch) {
        released.props = [];
        control(by(views(), "release"), launch);
        expect(released.props).toHaveLength(1);
        return released.props[0];
    }

    it("gives the menu the RC and the way to the list of what it ships, where the open tickets are moved, cancelled or finished", () => {
        const line = { version: "1.2.0", name: "rc-1.2.0" };
        const showShips = vi.fn();
        const props = releaseProps(launcher({ line, showShips }));
        expect(props.line).toEqual(line);
        props.onShowShips();
        expect(showShips).toHaveBeenCalledTimes(1);
    });

    it("gives the menu neither when no RC is open: the public release is the menu's own choice then", () => {
        const props = releaseProps(launcher());
        expect(props.line).toBeUndefined();
        expect(props.onShowShips).toBeUndefined();
    });
});

describe("a GitHub workflow is opened, never launched (#2697)", () => {
    it("opens the workflow's page on GitHub", () => {
        const launch = launcher();
        control(by(views(), "workflow:nightly.yml"), launch).onClick();
        expect(launch.open).toHaveBeenCalledWith(`${Repo}/actions/workflows/nightly.yml`);
        expect(launch.deploy).not.toHaveBeenCalled();
        expect(launch.started).not.toHaveBeenCalled();
    });

    it("has nothing to open without a GitHub address, and its control is disabled", () => {
        const launch = launcher({ github: "" });
        const drawn = control(by(views({}, ""), "workflow:nightly.yml"), launch);
        expect(drawn.disabled).toBe(true);
        drawn.onClick();
        expect(launch.open).not.toHaveBeenCalled();
    });

    it("shows the run of a workflow that goes, without opening anything", () => {
        const all = views({ "workflow:nightly.yml": last("running") });
        const launch = launcher();
        control(by(all, "workflow:nightly.yml"), launch).onClick();
        expect(launch.follow).toHaveBeenCalledTimes(1);
        expect(launch.open).not.toHaveBeenCalled();
    });
});

describe("showing a run's row (#2697)", () => {
    function rows(count: number) {
        return Array.from({ length: count }, () => ({ scrollIntoView: vi.fn() }));
    }

    function root(runs: ReturnType<typeof rows>, waiting: ReturnType<typeof rows>) {
        return {
            querySelectorAll: (selector: string) => (selector.includes("cicd-live-runs") ? runs : waiting),
        } as unknown as ParentNode;
    }

    it("scrolls to the row at the place the tab draws it, among the runs or the waiting ones", () => {
        const runs = rows(3);
        const waiting = rows(2);
        showRunRow(root(runs, waiting), { list: "runs", index: 1 });
        expect(runs[1].scrollIntoView).toHaveBeenCalledWith({ block: "nearest" });
        expect(runs[0].scrollIntoView).not.toHaveBeenCalled();
        showRunRow(root(runs, waiting), { list: "waiting", index: 0 });
        expect(waiting[0].scrollIntoView).toHaveBeenCalledWith({ block: "nearest" });
    });

    it("does nothing when the run is on no list or the tab is not there", () => {
        const runs = rows(1);
        showRunRow(root(runs, []), null);
        showRunRow(null, { list: "runs", index: 0 });
        showRunRow(root(runs, []), { list: "runs", index: 5 });
        expect(runs[0].scrollIntoView).not.toHaveBeenCalled();
    });

    describe("a run the developer follows, in a block they folded (#2747)", () => {
        afterEach(() => {
            saveFolds({});
            folding.opened = [];
            vi.unstubAllGlobals();
        });

        // The rows exist once the block has drawn them: the Nth look at the page finds them.
        function drawnAfter(looks: number, runs: ReturnType<typeof rows>) {
            let seen = 0;
            return {
                querySelectorAll: () => (++seen > looks ? runs : []),
            } as unknown as ParentNode;
        }

        it("scrolls at once to a run in an open block, and opens nothing", () => {
            const runs = rows(2);
            revealRun(drawnAfter(0, runs), "/p", { list: "runs", index: 1 });
            expect(runs[1].scrollIntoView).toHaveBeenCalledWith({ block: "nearest" });
            expect(folding.opened).toEqual([]);
        });

        it("opens the block that holds it for now, then scrolls once the block has drawn the row", () => {
            vi.stubGlobal("requestAnimationFrame", (draw: () => void) => draw());
            saveFolds({ running: false, waiting: false });
            const runs = rows(2);
            revealRun(drawnAfter(3, runs), "/p", { list: "runs", index: 0 });
            expect(folding.opened).toEqual(["/p:running"]);
            expect(runs[0].scrollIntoView).toHaveBeenCalledWith({ block: "nearest" });
            revealRun(drawnAfter(0, runs), "/p", { list: "waiting", index: 1 });
            expect(folding.opened).toEqual(["/p:running", "/p:waiting"]);
        });

        it("gives up after a few frames when the row never comes, and never changes the developer's fold", () => {
            vi.stubGlobal("requestAnimationFrame", (draw: () => void) => draw());
            saveFolds({ running: false });
            const runs = rows(1);
            revealRun(drawnAfter(1000, runs), "/p", { list: "runs", index: 0 });
            expect(runs[0].scrollIntoView).not.toHaveBeenCalled();
            expect((globalStore.get(folding.atom) as { saved: Record<string, boolean> }).saved).toEqual({
                running: false,
            });
        });

        it("does nothing for no run or no tab", () => {
            revealRun(null, "/p", { list: "runs", index: 0 });
            revealRun(drawnAfter(0, rows(1)), "/p", null);
            expect(folding.opened).toEqual([]);
        });
    });
});
