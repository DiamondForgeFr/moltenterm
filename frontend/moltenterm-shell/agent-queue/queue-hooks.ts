// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The queue manager as a window reads it (FR-MC-055, #2986). The store starts with the first reader, which is the Agents
// panel: it loads the first time Brokk's group opens, so nothing of the queue manager is on the startup path.

import { globalStore } from "@/app/store/jotaiStore";
import { useAtomValue } from "jotai";
import type { QueueManagerSnapshot } from "./queue-model";
import { QueueManager } from "./queue-store";

export function useQueueManager(): { snapshot: QueueManagerSnapshot; loaded: boolean; unreachable: boolean } {
    const manager = QueueManager.getInstance();
    const snapshot = useAtomValue(manager.snapshotAtom, { store: globalStore });
    const loaded = useAtomValue(manager.loadedAtom, { store: globalStore });
    const unreachable = useAtomValue(manager.unreachableAtom, { store: globalStore });
    return { snapshot, loaded, unreachable };
}
