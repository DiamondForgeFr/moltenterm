// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What this computer takes (#2769, FR-SHELL-161): the reading of the heavy-work slots and the agents the companion's Resources
// block and the activity popover's strip show. wavesrv measures when it is asked and keeps nothing running, so a window asks
// only while the thing that shows it is on screen, every few seconds, and never in the background: the block through its
// panel's activity (everyInPanel, whileShown), the popover while it is open. The same pattern as the machine's load
// (activity-load.ts), over the same reading wavesrv judges it with.

import { TabRpcClient } from "@/app/store/wshrpcutil";
import { useEffect, useState } from "react";
import {
    AgentStatesRoute,
    ResourcesCommand,
    ResourcesView,
    SlotFreeCommand,
    SlotFreeResult,
} from "../agent-state-model";
import { TabActivity, whileShown } from "../tab-activity";

// How often the reading is asked again while it shows.
export const ResourcesPollMs = 5000;
const ResourcesRpcTimeoutMs = 4000;

export async function readResources(): Promise<ResourcesView> {
    return await TabRpcClient.wshRpcCall(ResourcesCommand, null, {
        route: AgentStatesRoute,
        timeout: ResourcesRpcTimeoutMs,
    });
}

// Gives back the heavy-work slot `id` names, asked from the window by the developer's own click (#3063): wavesrv refuses the
// same command from an agent or a terminal. The answer says what it did, and why not when it did nothing.
export async function freeSlot(id: string): Promise<SlotFreeResult> {
    return await TabRpcClient.wshRpcCall(
        SlotFreeCommand,
        { id },
        {
            route: AgentStatesRoute,
            timeout: ResourcesRpcTimeoutMs,
        }
    );
}

export type ResourcesWatch = {
    read: () => Promise<ResourcesView>;
    onView: (view: ResourcesView) => void;
    // A failed ask leaves the last reading; the caller hears of it to tell that there is none yet.
    onError?: (error: unknown) => void;
    // Whether what shows the reading is on screen now: nothing is asked while it is not.
    shown?: () => boolean;
    // Runs `ask` again on the caller's beat, which pauses while what shows the reading is hidden, and gives the way to
    // stop it. The beat is the caller's: the block's follows its panel, the popover's follows the tab.
    schedule: (ask: () => void) => () => void;
};

// Asks now when shown, then on the caller's beat; asks never overlap, and an answer that comes after the stop is dropped. The
// returned function stops it.
export function watchResources(watch: ResourcesWatch): () => void {
    let stopped = false;
    let asking = false;
    const ask = async () => {
        if (stopped || asking || watch.shown?.() === false) {
            return;
        }
        asking = true;
        try {
            const view = await watch.read();
            if (!stopped) {
                watch.onView(view);
            }
        } catch (e) {
            if (!stopped) {
                watch.onError?.(e);
            }
        } finally {
            asking = false;
        }
    };
    void ask();
    const stopBeat = watch.schedule(() => void ask());
    return () => {
        stopped = true;
        stopBeat();
    };
}

// The reading while the component shows, on the tab's own beat: nothing is asked before it mounts nor after it unmounts, nor
// while the window is hidden (the activity popover's).
export function useResources(): ResourcesView {
    const [view, setView] = useState<ResourcesView>(null);
    useEffect(
        () =>
            watchResources({
                read: readResources,
                onView: setView,
                onError: (e) => console.log("activity: resources", e),
                schedule: (ask) =>
                    TabActivity.getInstance().every(whileShown(ResourcesPollMs), ask, "activity-resources"),
            }),
        []
    );
    return view;
}
