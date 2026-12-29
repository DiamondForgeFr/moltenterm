// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The state of the drag to split (FR-SHELL-060), apart from the wiring of drop-zones.ts so that a panel can read it, a
// listing of a folder in particular: it draws its own hint for a file drag only while no split zone is shown over it.

import { atom, Atom, PrimitiveAtom } from "jotai";
import type { DropState } from "./drop-session";

export const panelDropStateAtom = atom(null) as PrimitiveAtom<DropState>;

// A split zone is shown over this panel: the drag will open or move something beside it, so the panel's own mark for a drop
// (its hint, its row) stays away.
export function splitZoneOver(state: DropState, blockId: string): boolean {
    return state?.zone != null && state.target?.blockId === blockId;
}

const SplitZoneOverAtoms = new Map<string, Atom<boolean>>();

// The state is written at each move of the pointer, and a component that reads it renders at that rate: a panel reads this
// atom instead, which changes only when a zone appears over it or leaves it.
export function splitZoneOverAtom(blockId: string): Atom<boolean> {
    let derived = SplitZoneOverAtoms.get(blockId);
    if (derived == null) {
        derived = atom((get) => splitZoneOver(get(panelDropStateAtom), blockId));
        SplitZoneOverAtoms.set(blockId, derived);
    }
    return derived;
}

export function forgetSplitZoneOver(blockId: string) {
    SplitZoneOverAtoms.delete(blockId);
}
