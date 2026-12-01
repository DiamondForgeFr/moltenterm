// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What each click of a header's context part opens (#2740, FR-SHELL-160): the CI verdict opens the local CI on the
// commit it is about, never the CI/CD panel's saved tab.

import { globalStore } from "@/app/store/jotaiStore";
import { beforeEach, describe, expect, it, vi } from "vitest";

const env = vi.hoisted(() => ({
    opened: [] as { view: string; origin: unknown }[],
    overview: 0,
    links: [] as string[],
}));

vi.mock("../open-view", () => ({
    openMoltentermView: async (view: string, origin?: unknown) => {
        env.opened.push({ view, origin });
    },
}));
vi.mock("../project/project-tab", () => ({
    openProjectOverview: async () => {
        env.overview++;
    },
}));
vi.mock("../open-web-link", () => ({
    openWebLink: async (url: string) => {
        env.links.push(url);
    },
}));

import { CicdTabRequestAtom, CicdViewType } from "../mission/cicd-open";
import { runContextClick } from "./context-click";
import type { HeaderContextPart } from "./header-model";

const Sha = "3f9c2a1d5e7b8c04a6f1d2e3b4c5d6e7f8091a2b";
const Origin = { blockId: "block-term", newView: false };
const Ci = { status: "failure", label: "failed", iconClass: "fa-circle-xmark text-error" };

const ciPart: HeaderContextPart = { key: "ci", text: "failed", click: "ci", ci: Ci, sha: Sha };

beforeEach(() => {
    env.opened = [];
    env.overview = 0;
    env.links = [];
    globalStore.set(CicdTabRequestAtom, null);
});

describe("a click on the CI verdict in a terminal's header (#2740)", () => {
    it("opens the CI/CD panel beside the terminal, on this computer's runs of the commit", async () => {
        runContextClick(ciPart, Origin);
        await vi.waitFor(() => expect(env.opened).toEqual([{ view: CicdViewType, origin: Origin }]), {
            timeout: 30000,
        });
        expect(globalStore.get(CicdTabRequestAtom)).toMatchObject({ tab: "history", filter: "local", sha: Sha });
    });

    it("asks the view for that and nothing else, so the panel's saved tab is left as it was", async () => {
        runContextClick(ciPart, Origin);
        await vi.waitFor(() => expect(env.opened.length).toBe(1), { timeout: 30000 });
        expect(globalStore.get(CicdTabRequestAtom)).toEqual({
            tab: "history",
            filter: "local",
            sha: Sha,
            at: expect.any(Number),
        });
    });

    it("asks for no commit when the verdict does not carry one", async () => {
        runContextClick({ ...ciPart, sha: undefined }, Origin);
        await vi.waitFor(() => expect(env.opened.length).toBe(1), { timeout: 30000 });
        expect(globalStore.get(CicdTabRequestAtom)).toMatchObject({ tab: "history", filter: "local" });
        expect(globalStore.get(CicdTabRequestAtom).sha).toBeUndefined();
    });
});

describe("the other clicks of a header's context", () => {
    it("opens the project overview from the branch", async () => {
        runContextClick({ key: "branch", text: "develop", click: "overview" }, Origin);
        await vi.waitFor(() => expect(env.overview).toBe(1), { timeout: 30000 });
        expect(env.opened).toEqual([]);
    });

    it("opens the pull request from its number", async () => {
        const pr = { number: 12, title: "Cart", url: "https://example.test/pull/12" };
        runContextClick({ key: "pr", text: "#12", click: "pr", pr }, Origin);
        await vi.waitFor(() => expect(env.links).toEqual(["https://example.test/pull/12"]), { timeout: 30000 });
    });

    it("does nothing for a part with no click", () => {
        runContextClick({ key: "project", text: "shop-web" }, Origin);
        expect(env.opened).toEqual([]);
        expect(env.overview).toBe(0);
        expect(env.links).toEqual([]);
    });
});
