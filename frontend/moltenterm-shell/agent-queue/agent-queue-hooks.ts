// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { globalStore } from "@/app/store/jotaiStore";
import { useAtomValue } from "jotai";
import { useState } from "react";
import { useNow } from "../project/use-now";
import { isInLine, QueueLaunch, TerminalGraceMs } from "./agent-queue-model";
import { AgentQueue } from "./agent-queue-store";

// Every launch of the queue as this window last read it, the ones in line and the ones just started.
export function useQueueLaunches(): QueueLaunch[] {
    return useAtomValue(AgentQueue.getInstance().snapshotAtom, { store: globalStore }).launches;
}

// The clock the launches' words read ("tries again in 4 min", the terminal that has not shown): it ticks while one is
// waiting on time, and only while the tab is shown.
export function useQueueClock(launches: readonly QueueLaunch[]): number {
    const needsClock = launches.some((l) => (isInLine(l) && (l.retryat ?? 0) > 0) || l.state === "started");
    return useNow(needsClock, TerminalGraceMs / 6);
}

// True once, for an agent whose row was a launch in line a moment ago: its portrait comes in over the seat. A row drawn
// again later shows the agent as it is.
export function useArrival(launchId: string): boolean {
    const [arrival] = useState(() => launchId != null && AgentQueue.getInstance().takeArrival(launchId));
    return arrival;
}
