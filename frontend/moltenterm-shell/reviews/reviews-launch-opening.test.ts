// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// #2631: Launch this version never hands a page to the system browser. A web version opens in a Web page panel of
// MoltenTerm, even when the developer's settings send that site to the installed browser; an app version opens no page
// at all (wavesrv starts it as a throw-away instance, pkg/molten/mission/launch.go).

import { readFileSync } from "fs";
import { beforeEach, describe, expect, it, vi } from "vitest";

const calls = vi.hoisted(() => ({
    browserOpen: vi.fn(async () => ({ engine: "installed" })),
    createBesideFocused: vi.fn(async (_def: unknown) => {}),
}));

vi.mock("@/app/store/jotaiStore", async () => {
    const { createStore } = await import("jotai");
    return { globalStore: createStore() };
});
vi.mock("@/app/store/global", async () => {
    const { atom } = await import("jotai");
    const empty = atom(null);
    return { atoms: { staticTabId: empty }, getBlockComponentModel: () => null, getSettingsKeyAtom: () => empty };
});
vi.mock("@/app/store/wos", () => ({
    getObjectValue: () => null,
    makeORef: (kind: string, id: string) => `${kind}:${id}`,
}));
vi.mock("@/app/store/wshclientapi", () => ({ RpcApi: {} }));
vi.mock("@/app/store/wshrpcutil", () => ({ TabRpcClient: {} }));
vi.mock("@/app/store/wps", () => ({ waveEventSubscribeSingle: () => () => {} }));
vi.mock("../mission/mission-client", () => ({ MissionRouteId: "mission" }));
vi.mock("../app-panel", () => ({ createBesideFocused: calls.createBesideFocused }));
// Every site is set to the installed browser: the developer's setting that sent the launch to it.
vi.mock("../browser/browser-engine", async (importOriginal) => ({
    ...(await importOriginal<typeof import("../browser/browser-engine")>()),
    BrowserEngineModel: { getInstance: () => ({ needsRouting: () => true }) },
    browserOpen: calls.browserOpen,
}));

import { openInBrowserPanel } from "../browser/browser-routing";
import { LaunchModel } from "./reviews-launch-client";
import type { LaunchState } from "./reviews-launch-model";

const RepoRoot = new URL("../../../", import.meta.url);

function running(extra: Partial<LaunchState> = {}): LaunchState {
    return {
        dir: "/p",
        id: "l1",
        target: { kind: "pr", number: 12, branch: "feature/12-x" },
        kind: "web",
        servedir: "/p",
        state: "running",
        steps: [{ id: "server-web", kind: "server", port: 5173, state: "done" }],
        url: "http://localhost:5173",
        startedat: 1,
        ...extra,
    };
}

async function settle() {
    for (let i = 0; i < 20; i++) {
        await Promise.resolve();
    }
    await new Promise((resolve) => setTimeout(resolve, 0));
}

describe("Launch this version opens no page in the system browser (#2631)", () => {
    beforeEach(() => {
        LaunchModel.resetInstance();
        calls.browserOpen.mockClear();
        calls.createBesideFocused.mockClear();
    });

    it("sends an ordinary link of such a site to the installed browser: the setting the launch must ignore", async () => {
        await openInBrowserPanel("http://localhost:5173");
        expect(calls.browserOpen).toHaveBeenCalledTimes(1);
        expect(calls.createBesideFocused).not.toHaveBeenCalled();
    });

    it("opens a web version, once it runs, in a Web page panel beside the review", async () => {
        const model = LaunchModel.getInstance();
        model.asked.add("l1");
        model.store(running(), "/p");
        await settle();
        expect(calls.browserOpen).not.toHaveBeenCalled();
        expect(calls.createBesideFocused).toHaveBeenCalledTimes(1);
        expect(JSON.stringify(calls.createBesideFocused.mock.calls[0][0])).toContain("http://localhost:5173");
    });

    it("opens the page again in a panel on the developer's click", async () => {
        LaunchModel.getInstance().open(running());
        await settle();
        expect(calls.browserOpen).not.toHaveBeenCalled();
        expect(calls.createBesideFocused).toHaveBeenCalledTimes(1);
    });

    it("opens no page for an app: it is its own window", async () => {
        const model = LaunchModel.getInstance();
        model.asked.add("l1");
        model.store(running({ kind: "app", url: "http://localhost:5173" }), "/p");
        model.open(running({ kind: "app", url: "http://localhost:5173" }));
        await settle();
        expect(calls.browserOpen).not.toHaveBeenCalled();
        expect(calls.createBesideFocused).not.toHaveBeenCalled();
    });
});

// The guard on the sources: no code of the launch action reaches the system browser, so a later change cannot route it
// there again without failing here.
describe("the launch action's code path (#2631)", () => {
    const files = [
        "frontend/moltenterm-shell/reviews/reviews-launch-client.ts",
        "frontend/moltenterm-shell/reviews/reviews-launch-model.ts",
        "frontend/moltenterm-shell/reviews/reviews-launch.tsx",
        "frontend/moltenterm-shell/reviews/reviews-launch-dialogs.tsx",
    ].map((file) => [file, readFileSync(new URL(file, RepoRoot), "utf8")] as const);

    it("never calls the system browser, the installed-browser routing or the routed link opener", () => {
        const offenders = files.flatMap(([file, source]) =>
            [
                /openExternal/,
                /openWebLink/,
                /openInterfaceLink/,
                /\bopenLink\(/,
                /browserOpen/,
                /\bopenInBrowserPanel\b/,
            ]
                .filter((pattern) => pattern.test(source))
                .map((pattern) => `${file}: ${pattern}`)
        );
        expect(offenders).toEqual([]);
    });

    it("dispatches the card's Launch to the launch dialogs only", () => {
        const card = readFileSync(
            new URL("frontend/moltenterm-shell/reviews/reviews-row-actions.tsx", RepoRoot),
            "utf8"
        );
        const branch = card.match(/case "launch":([\s\S]*?)return;/)?.[1];
        expect(branch?.trim()).toBe(
            "leave(action.id, async () => LaunchModel.getInstance().ask(dir, launchTargetOfPr(pr)));"
        );
    });

    it("keeps the launch's page out of the installed-browser routing", () => {
        const routing = readFileSync(new URL("frontend/moltenterm-shell/browser/browser-routing.ts", RepoRoot), "utf8");
        const launch = routing.match(/export function openLaunchInBrowserPanel[\s\S]*?\n\}\n/)?.[0] ?? "";
        expect(launch).toContain("openInBrowserPanelNow(url, true)");
        expect(launch).not.toMatch(/openInBrowserPanelNow\(url\)/);
    });
});
