// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it, vi } from "vitest";

vi.mock("@/app/store/global", () => ({ getApi: () => ({ switchWorkspace: vi.fn() }) }));
vi.mock("../project/project-tab", () => ({ showProjectTab: vi.fn() }));

import { labelOfRow, workspaceIdForDir } from "./brokk-workspace-tag";

function ws(oid: string, name: string, dir: string, meta: Record<string, unknown> = {}): Workspace {
    return {
        oid,
        name,
        icon: "rocket",
        color: "#58C142",
        tabids: [],
        meta: { "molten:project": dir, ...meta },
        otype: "workspace",
        version: 1,
    } as unknown as Workspace;
}

// The product has a desktop app and a site; the novel has one project, its repository inside its folder.
const Known = new Map([
    [
        "a",
        ws("a", "Forge", "/src/forge", {
            "molten:projecttype": "desktop",
            "molten:projects": [
                { id: "p1", type: "desktop", dir: "/src/forge", branch: "" },
                { id: "p2", type: "site", dir: "/src/forge-site", branch: "" },
            ],
        }),
    ],
    ["b", ws("b", "Novel", "/src/novel", { "molten:projectrepo": "/src/novel/book" })],
]);

describe("the workspace of a pull request (FR-BOSS-013, AC-3)", () => {
    it("is the one whose project it is, a trailing slash aside", () => {
        expect(workspaceIdForDir(Known, "/src/forge")).toBe("a");
        expect(workspaceIdForDir(Known, "/src/novel/")).toBe("b");
    });

    it("is found for another project of a workspace, and for the repository inside a project's folder", () => {
        expect(workspaceIdForDir(Known, "/src/forge-site")).toBe("a");
        expect(workspaceIdForDir(Known, "/src/novel/book")).toBe("b");
    });

    it("is none for a folder no workspace works in", () => {
        expect(workspaceIdForDir(Known, "/src/elsewhere")).toBe("");
        expect(workspaceIdForDir(Known, "")).toBe("");
    });
});

describe("the tag of a card (FR-BOSS-013, AC-3)", () => {
    it("names the workspace, and the project the pull request belongs to when the workspace has several", () => {
        const first = labelOfRow(Known, "b", { dir: "/src/forge" });
        expect(first).toMatchObject({ id: "a", name: "Forge", current: false });
        expect(first.project).toBe("desktop");
        expect(labelOfRow(Known, "b", { dir: "/src/forge-site" })).toMatchObject({ id: "a", project: "site" });
    });

    it("tells the window's own workspace from the others", () => {
        expect(labelOfRow(Known, "a", { dir: "/src/forge" }).current).toBe(true);
        expect(labelOfRow(Known, "a", { dir: "/src/novel/book" })).toMatchObject({ id: "b", current: false });
    });

    it("keeps the workspace a row names, and the label of a row that names none", () => {
        expect(labelOfRow(Known, "b", { workspaceid: "a" })).toMatchObject({ id: "a" });
        expect(labelOfRow(Known, "b", {})).toBeNull();
        expect(labelOfRow(Known, "b", { dir: "/src/elsewhere" })).toBeNull();
    });
});
