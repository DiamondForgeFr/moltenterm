// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Carries out a palette entry (FR-SHELL-013). "in place" replaces the pane the palette lives in, or opens a new pane
// from the global palette; "right" splits the given pane to its right.

import {
    createBlock,
    createBlockSplitHorizontally,
    getApi,
    getBlockComponentModel,
    getFocusedBlockId,
    refocusNode,
    replaceBlock,
} from "@/app/store/global";
import { globalStore } from "@/app/store/jotaiStore";
import { getLayoutModelForStaticTab } from "@/layout/index";
import { Atom } from "jotai";
import { openFirstRun } from "../../moltenterm-onboarding/onboarding-open";
import { BossBubbleModel } from "../boss/boss-store";
import { resumeLastBrainstorm, startBrainstormFromSearch } from "../brainstorm/brainstorm-boot";
import { handOffActivePage } from "../browser/browser-routing";
import { openPanelFromPalette, runPanelPaletteEntry } from "../command-panel/command-panel-palette";
import { equalizeCurrentTab } from "../equalize/equalize-actions";
import { openNewView, openSuggestion } from "../newview/new-view";
import { openMoltentermView } from "../open-view";
import { openProjectTab } from "../project/project-tab";
import { reopenLastClosed } from "../reopen/reopen-store";
import { MoltentermSessionsView } from "../sessions/sessions-model";
import { openSettings } from "../settings/settings-open";
import { openShortcutsSheet } from "../shortcuts/shortcuts-keys";
import { currentPinMoves, currentView, runPinMove } from "../sidebar/view-pin-actions";
import { enterSplitPlacement, enterSplitPlacementFocused } from "../split/split-place";
import { TermUpdates } from "../termupdate/termupdate-store";
import { openCurrentWorkspaceEditor } from "../workspace-edit";
import { PaletteRun } from "./palette-model";

export type PalettePlacement = "replace" | "new" | "right";

export type PaletteTarget = { placement: PalettePlacement; blockId: string };

const CommandReadyTimeoutMs = 15000;
const CommandReadyPollMs = 100;

// An agent starts in a local shell terminal: the shell gets the workspace folder from wavesrv (#82, a shell block
// without cmd:cwd), runs the user's rc files (their PATH, their aliases), stays durable, and is still there when the
// agent exits. The command is typed once the shell runs, so it lands in the shell's history like any other.
export const AgentBlockDef: BlockDef = { meta: { view: "term", controller: "shell" } };

export function folderBlockDef(path: string): BlockDef {
    return { meta: { view: "term", controller: "shell", "cmd:cwd": path } };
}

async function openBlock(blockdef: BlockDef, target: PaletteTarget): Promise<string> {
    if (target.placement === "replace" && target.blockId) {
        return replaceBlock(target.blockId, blockdef, true);
    }
    if (target.placement === "right" && target.blockId) {
        return createBlockSplitHorizontally(blockdef, target.blockId, "after");
    }
    return createBlock(blockdef);
}

type ShellViewModel = { shellProcStatus?: Atom<string>; sendDataToController?: (data: string) => void };

function readyShell(blockId: string): ShellViewModel {
    const vm = getBlockComponentModel(blockId)?.viewModel as ShellViewModel;
    if (vm?.shellProcStatus == null || vm.sendDataToController == null) {
        return null;
    }
    return globalStore.get(vm.shellProcStatus) === "running" ? vm : null;
}

// Types command into the terminal block once its shell runs. Input written before the shell reads its first line is
// kept by the terminal, so "running" is enough: no need to wait for the prompt.
export function typeCommandWhenReady(blockId: string, command: string): Promise<boolean> {
    return new Promise((resolve) => {
        const started = Date.now();
        const tick = () => {
            const vm = readyShell(blockId);
            if (vm != null) {
                vm.sendDataToController(command + "\r");
                resolve(true);
                return;
            }
            if (Date.now() - started > CommandReadyTimeoutMs) {
                console.log(`palette: the terminal ${blockId} did not start, "${command}" was not typed`);
                resolve(false);
                return;
            }
            setTimeout(tick, CommandReadyPollMs);
        };
        tick();
    });
}

function focusBlock(blockId: string) {
    const layoutModel = getLayoutModelForStaticTab();
    const node = blockId ? layoutModel?.getNodeByBlockId(blockId) : null;
    if (node != null) {
        layoutModel.focusNode(node.id);
    }
}

export async function runPaletteEntry(run: PaletteRun, target: PaletteTarget): Promise<void> {
    switch (run.kind) {
        case "agent": {
            const blockId = await openBlock(AgentBlockDef, target);
            await typeCommandWhenReady(blockId, run.command);
            return;
        }
        case "widget":
            await openBlock(run.blockdef, target);
            return;
        case "folder":
            await openBlock(folderBlockDef(run.path), target);
            return;
        case "newtab":
            openNewView();
            return;
        case "newworkspace":
            getApi().createWorkspace();
            return;
        case "switchworkspace":
            getApi().switchWorkspace(run.workspaceId);
            return;
        case "editworkspace":
            openCurrentWorkspaceEditor();
            return;
        case "settings":
            await openSettings();
            return;
        case "projecttab":
            await openProjectTab();
            return;
        case "gettingstarted":
            await openFirstRun();
            return;
        case "sessions":
            await openMoltentermView(MoltentermSessionsView);
            return;
        case "bosscard": {
            // The palette's own input is gone by the time the card hides: the focus goes back to the pane it came from,
            // or to the one the layout has focused when the palette was the sidebar's field. refocusNode, not
            // focusBlock: the pane may already be the layout's focused one, which focusing the node again leaves alone.
            const origin = target.blockId || getFocusedBlockId();
            BossBubbleModel.getInstance().openCard(
                origin ? { isConnected: true, focus: () => refocusNode(origin) } : undefined
            );
            return;
        }
        case "brainstorm":
            await startBrainstormFromSearch(run.idea ?? "");
            return;
        case "brainstormresume":
            await resumeLastBrainstorm();
            return;
        case "brainstormreplay": {
            // The script and its player load only when asked (dev and local builds).
            const { playReplay } = await import("../brainstorm/brainstorm-replay");
            void playReplay();
            return;
        }
        case "focusorigin":
            focusBlock(target.blockId);
            return;
        case "openinbrowser":
            await handOffActivePage(target.blockId);
            return;
        case "updateterminals":
            await TermUpdates.getInstance().updateAll();
            return;
        case "shortcuts":
            openShortcutsSheet();
            return;
        case "checkupdates": {
            const { checkForUpdatesNow } = await import("../update/release-update-store");
            checkForUpdatesNow();
            return;
        }
        case "reopenclosed":
            await reopenLastClosed();
            return;
        case "splitplace":
            if (target.blockId) {
                enterSplitPlacement(target.blockId);
            } else {
                enterSplitPlacementFocused();
            }
            return;
        case "equalize":
            equalizeCurrentTab();
            return;
        case "pinview": {
            const view = currentView();
            if (view != null && currentPinMoves(view).includes(run.move)) {
                runPinMove(view, run.move);
            }
            return;
        }
        case "panelcommands":
            openPanelFromPalette(target.blockId);
            return;
        case "panelcommand":
            await runPanelPaletteEntry(target.blockId, run.entryId);
            return;
        case "suggestion":
            await openSuggestion(run.id);
            return;
    }
}
