// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The workspace rail (FR-SHELL-001) on mock objects: three saved workspaces and one that is not saved, its tray and its
// tools, to look at the rail's tips (#2661): the unsaved item, the tray's buttons, the create button and each tool. There
// is no backend here, so the list the rail reads is the one below. ?theme=light shows the light theme.

import { WorkspaceService } from "@/app/store/services";
import { mockObjectForPreview } from "@/app/store/wos";
import type { WaveEnv } from "@/app/waveenv/waveenv";
import { PreviewClientId, PreviewTabId, PreviewWindowId, PreviewWorkspaceId } from "@/preview/mock/mockwaveenv";
import "../../moltenterm-shell/molten-button.css";
import "../../moltenterm-shell/moltenterm-shell.css";
import "../../moltenterm-shell/suite/button.css";
import { WorkspaceRail } from "../../moltenterm-shell/workspace-rail";

const query = new URLSearchParams(globalThis.location?.search);
if (query.get("theme") === "light") {
    globalThis.document?.documentElement.classList.add("mt-light", "df-light");
}

type Seed = { oid: string; name: string; icon: string; color: string; windowid: string };

const Workspaces: Seed[] = [
    { oid: PreviewWorkspaceId, name: "MoltenTerm", icon: "fire", color: "#ff7c0d", windowid: PreviewWindowId },
    { oid: "preview-rail-notulia", name: "Notulia", icon: "book", color: "#5b8def", windowid: "" },
    { oid: "preview-rail-andvari", name: "Andvari", icon: "key", color: "#2FA6A0", windowid: "" },
    { oid: "preview-rail-unsaved", name: "", icon: "", color: "", windowid: "" },
];

function workspaceOf(seed: Seed): Workspace {
    return {
        otype: "workspace",
        oid: seed.oid,
        version: 1,
        name: seed.name,
        icon: seed.icon,
        color: seed.color,
        tabids: [PreviewTabId],
        activetabid: PreviewTabId,
        meta: {},
    } as Workspace;
}

function seed() {
    mockObjectForPreview<Client>(`client:${PreviewClientId}`, {
        otype: "client",
        oid: PreviewClientId,
        version: 1,
        windowids: [PreviewWindowId],
        meta: {},
    } as Client);
    mockObjectForPreview<WaveWindow>(`window:${PreviewWindowId}`, {
        otype: "window",
        oid: PreviewWindowId,
        version: 1,
        workspaceid: PreviewWorkspaceId,
        pos: { x: 0, y: 0 },
        winsize: { width: 900, height: 640 },
        lastfocusts: 0,
        meta: {},
    });
    for (const workspace of Workspaces) {
        mockObjectForPreview<Workspace>(`workspace:${workspace.oid}`, workspaceOf(workspace));
    }
    mockObjectForPreview(`tab:${PreviewTabId}`, {
        otype: "tab",
        oid: PreviewTabId,
        version: 1,
        name: "Shell",
        blockids: [],
        meta: {},
    } as Tab);
    // The list the rail asks wavesrv for, answered here.
    WorkspaceService.waveEnv = {
        callBackendService: async (_service: string, method: string, args: any[]) => {
            if (method === "ListWorkspaces") {
                return Workspaces.map((w) => ({ workspaceid: w.oid, windowid: w.windowid }));
            }
            if (method === "GetWorkspace") {
                const found = Workspaces.find((w) => w.oid === args[0]);
                return found == null ? null : workspaceOf(found);
            }
            return null;
        },
    } as unknown as WaveEnv;
}

seed();

export function WorkspaceRailPreview() {
    return (
        <div
            className="flex overflow-hidden rounded-6 border border-border bg-background"
            style={{ width: 420, height: 560 }}
            data-testid="workspace-rail-preview"
        >
            <WorkspaceRail />
            <div className="flex-1" />
        </div>
    );
}
