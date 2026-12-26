// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The state of the drag to split (FR-SHELL-060), apart from the wiring of drop-zones.ts so that a panel can read it, a
// listing of a folder in particular: it draws its own hint for a file drag only while no split zone is shown over it.

import { atom, PrimitiveAtom } from "jotai";
import type { DropState } from "./drop-session";

export const panelDropStateAtom = atom(null) as PrimitiveAtom<DropState>;

// A split zone is shown over this panel: the drag will open or move something beside it, so the panel's own mark for a drop
// (its hint, its row) stays away.
export function splitZoneOver(state: DropState, blockId: string): boolean {
    return state?.zone != null && state.target?.blockId === blockId;
}
