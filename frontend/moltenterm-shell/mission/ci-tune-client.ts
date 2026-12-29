// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The window's calls of the tune (#2983, FR-MC-052). The read commands answer a window, a terminal and an agent alike; the
// four that change something are a window's only: the backend refuses them from anywhere else (route.go, windowCommands),
// so this file is the only place that can apply a proposal.

import { TabRpcClient } from "@/app/store/wshrpcutil";
import type { TuneAction, TuneNudge, TuneResult } from "./ci-tune-model";
import { MissionRouteId } from "./mission-client";

// must match CiTuneCommand and the commands after it in pkg/molten/mission/collector.go
export const MissionCiTuneCommand = "moltenmissioncitune";
export const MissionCiTuneApplyCommand = "moltenmissioncituneapply";
export const MissionCiTuneSettleCommand = "moltenmissioncitunesettle";
export const MissionCiTuneOpenCommand = "moltenmissioncituneopen";
export const MissionCiTuneNudgeCommand = "moltenmissioncitunenudge";
export const MissionCiTuneNudgeAckCommand = "moltenmissioncitunenudgeack";

// A read stays on this computer: the runs on disk, a few local git commands, and gh once when it asks again.
const TuneTimeoutMs = 20000;

function tuneCall<T>(command: string, data: unknown): Promise<T> {
    return TabRpcClient.wshRpcCall(command, data, { route: MissionRouteId, timeout: TuneTimeoutMs });
}

export function ciTune(dir: string, refresh: boolean): Promise<TuneResult> {
    return tuneCall(MissionCiTuneCommand, { dir, refresh: refresh || undefined });
}

// Applies one proposal, the one the developer confirmed, as it was read: figures are the ones it was shown with.
export function ciTuneApply(dir: string, id: string, figures: string): Promise<TuneResult> {
    return tuneCall(MissionCiTuneApplyCommand, { dir, id, figures });
}

// Not now, It is done (a setting of the system, by hand) or Undo: none of them changes a placement or a budget but Undo, which
// puts back what an applied proposal replaced.
export function ciTuneSettle(dir: string, id: string, figures: string, action: TuneAction): Promise<TuneResult> {
    return tuneCall(MissionCiTuneSettleCommand, { dir, id, figures, action });
}

// Opens the pane of the system's settings that a system proposal names (a fixed list in the backend); it changes nothing.
export function ciTuneOpen(dir: string, id: string): Promise<void> {
    return tuneCall(MissionCiTuneOpenCommand, { dir, id });
}

export function ciTuneNudge(dir: string): Promise<TuneNudge> {
    return tuneCall(MissionCiTuneNudgeCommand, { dir });
}

// The developer answered these nudges (opened the tune, or said not now): they are not said again.
export function ciTuneNudgeAck(dir: string, signatures: string[]): Promise<TuneNudge> {
    return tuneCall(MissionCiTuneNudgeAckCommand, { dir, signatures });
}
