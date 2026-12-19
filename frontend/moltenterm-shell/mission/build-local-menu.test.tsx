// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
    states: [] as any[],
    reveal: vi.fn(),
    open: vi.fn(),
}));
vi.mock("react", async (original) => ({
    ...(await original<typeof import("react")>()),
    useState: () => [mocks.states.shift(), vi.fn()],
    useEffect: () => {},
}));
vi.mock("@/app/store/global", () => ({
    getApi: () => ({ revealNativePath: mocks.reveal, openNativePath: mocks.open }),
}));
vi.mock("../i18n/i18n", async (original) => ({
    ...(await original<typeof import("../i18n/i18n")>()),
    useT: () => (key: string) => key,
}));

import { MoltenButton } from "../suite/button";
import { OptionRow } from "../suite/suite";
import { BuildLocalMenu } from "./build-local-menu";
import { GoldForReleaseDialog } from "./gold-release-dialog";

function find(node: any, predicate: (node: any) => boolean): any {
    if (node == null || typeof node !== "object") return null;
    if (Array.isArray(node)) return node.map((child) => find(child, predicate)).find(Boolean);
    if (predicate(node)) return node;
    return find(node.props?.children, predicate);
}

function findAll(node: any, predicate: (node: any) => boolean): any[] {
    if (node == null || typeof node !== "object") return [];
    if (Array.isArray(node)) return node.flatMap((child) => findAll(child, predicate));
    return [...(predicate(node) ? [node] : []), ...findAll(node.props?.children, predicate)];
}

describe("build folder action", () => {
    it.each([
        {
            artifact: "/tmp/Example.app",
            manifest: "/tmp/build.json",
            last: { commit: "abc" },
            target: "/tmp/Example.app",
        },
        {
            artifact: "/tmp/build #1.exe",
            manifest: "/tmp/build.json",
            last: { commit: "abc", app: "Example" },
            target: "/tmp/build #1.exe",
        },
        { artifact: "", manifest: "/tmp/build.json", last: { commit: "abc" }, target: "/tmp/build.json" },
    ])("wires the folder button to reveal $target without launching it", ({ artifact, manifest, last, target }) => {
        mocks.reveal.mockClear();
        mocks.open.mockClear();
        mocks.states = [true, { builds: [{ id: "build", artifact, manifest, last }] }, false, null, false, null, null];
        const element = BuildLocalMenu({
            dir: "/tmp/project",
            projectName: "Example",
            running: null,
            onBuild: vi.fn(),
            onShowRun: vi.fn(),
        });
        const button = find(
            element,
            (node) => node.type === MoltenButton && node.props["data-tip"] === "mc.builds.showInFolder"
        );
        expect(button).toBeTruthy();
        button.props.onClick();
        expect(mocks.reveal).toHaveBeenCalledExactlyOnceWith(target);
        expect(mocks.open).not.toHaveBeenCalled();
    });
});

describe("what a build is made from (FR-REL-009)", () => {
    const gold = { id: "gold", title: "Gold", kind: "gold" };
    const line = { name: "rc-1.2.0", version: "1.2.0", commit: "7c2e4b1d0f3a9e8b6c5d4a3b2c1d0e9f8a7b6c5d" };
    const withLine = {
        trunk: "develop",
        trunksha: "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678",
        trunkchanges: 4,
        builds: [gold],
        line,
    };
    const withNext = { trunk: "develop", builds: [gold], next: { version: "1.2.0", milestone: "1.2.0", opencount: 0 } };

    // The state of one render: open, facts, fetching, choice, busy, error, anchor, freezing, confirming.
    function render(
        facts: any,
        extra: { choice?: string; freezing?: boolean; confirming?: boolean } = {},
        props: any = {}
    ) {
        mocks.states = [
            true,
            facts,
            false,
            extra.choice ?? null,
            false,
            null,
            null,
            extra.freezing ?? false,
            extra.confirming ?? false,
        ];
        const onBuild = vi.fn(async (_id: string, _build?: any) => "");
        const element = BuildLocalMenu({
            dir: "/tmp/project",
            projectName: "Example",
            running: null,
            onBuild,
            onShowRun: vi.fn(),
            ...props,
        });
        return { element, onBuild };
    }
    const primary = (element: any) =>
        find(element, (node) => node.type === MoltenButton && node.props.variant === "primary");

    it("offers the line and the trunk with their head commits, the line chosen by default (AC-2)", () => {
        const { element } = render(withLine);
        const rows = findAll(element, (node) => node.type === OptionRow);
        expect(rows.map((row) => [row.props.value, row.props.label, row.props.meta, row.props.selected])).toEqual([
            ["line", "RC 1.2.0", "rc-1.2.0 · 7c2e4b1", true],
            ["trunk", "develop", "a1b2c3d · 4 more changes", false],
        ]);
    });

    it("shows the trunk chosen when the developer kept it", () => {
        const { element } = render({ ...withLine, source: "trunk" });
        const rows = findAll(element, (node) => node.type === OptionRow);
        expect(rows.map((row) => row.props.selected)).toEqual([false, true]);
    });

    it("offers no source with no line open, and no gold for a release while one is open", () => {
        expect(find(render(withNext).element, (node) => node.props?.["data-testid"] === "build-sources")).toBeFalsy();
        expect(
            find(render(withLine).element, (node) => node.props?.["data-testid"] === "gold-for-release")
        ).toBeFalsy();
    });

    it("builds what the menu says: the source chosen goes with the build", async () => {
        const line = render(withLine, { choice: "gold" });
        expect(primary(line.element).props.children).toBeTruthy();
        primary(line.element).props.onClick();
        expect(line.onBuild).toHaveBeenCalledExactlyOnceWith("gold", { source: "line" });

        const trunk = render({ ...withLine, source: "trunk" }, { choice: "gold" });
        primary(trunk.element).props.onClick();
        expect(trunk.onBuild).toHaveBeenCalledExactlyOnceWith("gold", { source: "trunk" });

        const none = render({ trunk: "develop", builds: [gold] }, { choice: "gold" });
        primary(none.element).props.onClick();
        expect(none.onBuild).toHaveBeenCalledExactlyOnceWith("gold", undefined);
    });

    it("names the line in the button that builds from it, and the trunk's build is a plain one", () => {
        expect(JSON.stringify(primary(render(withLine, { choice: "gold" }).element).props.children)).toContain(
            "mc.builds.buildFromLine"
        );
        expect(
            JSON.stringify(primary(render({ ...withLine, source: "trunk" }, { choice: "gold" }).element).props.children)
        ).toContain("mc.builds.buildOne");
    });

    it("offers a gold for the next release with no line open, and asks nothing before the click (AC-3)", () => {
        const { element, onBuild } = render(withNext);
        const card = find(element, (node) => node.props?.["data-testid"] === "gold-for-release");
        expect(card).toBeTruthy();
        expect(JSON.stringify(card.props.children)).toContain("mc.builds.goldForRelease");
        expect(primary(element).props.disabled).toBe(true);
        expect(onBuild).not.toHaveBeenCalled();
    });

    it("opens the confirmation, and builds nothing, from the primary button once the gold for a release is chosen", () => {
        const { element, onBuild } = render(withNext, { freezing: true });
        expect(primary(element).props.disabled).toBe(false);
        expect(JSON.stringify(primary(element).props.children)).toContain("mc.builds.goldForReleaseGo");
        primary(element).props.onClick();
        expect(onBuild).not.toHaveBeenCalled();
    });

    it("freezes the version at the commit the confirmation named, and nothing else", async () => {
        const { element, onBuild } = render(withNext, { confirming: true });
        const dialog = find(element, (node) => node.type === GoldForReleaseDialog);
        expect(dialog.props.trunk).toBe("develop");
        const failure = await dialog.props.onConfirm({ version: "1.2.0", commit: "9f8e7d6c5b4a" });
        expect(failure).toBe("");
        expect(onBuild).toHaveBeenCalledExactlyOnceWith("gold", { freeze: "1.2.0", commit: "9f8e7d6c5b4a" });
    });

    it("keeps the confirmation open and says why when the build is refused", async () => {
        const { element, onBuild } = render(withNext, { confirming: true });
        onBuild.mockResolvedValueOnce("a gold build is already running");
        const dialog = find(element, (node) => node.type === GoldForReleaseDialog);
        expect(await dialog.props.onConfirm({ version: "1.2.0", commit: "9f8e7d6c5b4a" })).toBe(
            "a gold build is already running"
        );
    });

    it("says the builds start from the trunk when the line could not be read", () => {
        const { element } = render({
            trunk: "develop",
            builds: [gold],
            lineerror: "could not list the branches of origin",
        });
        const note = find(element, (node) => node.props?.["data-testid"] === "build-sources-unread");
        expect(JSON.stringify(note.props.children)).toContain("mc.builds.sourcesUnread");
    });

    it("offers no gold for a release under the action of another build of the CI/CD panel", () => {
        const { element } = render(withNext, {}, { only: "rc" });
        expect(find(element, (node) => node.props?.["data-testid"] === "gold-for-release")).toBeFalsy();
    });
});
