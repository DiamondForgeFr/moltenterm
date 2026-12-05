// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The Project header's actions (FR-MC-021): Run CI on develop is the molten primary, Build local, Release and Clean
// branches are calm secondaries of the same size (MoltenButton), and an action under way reads as running.

import { cn } from "@/util/util";
import { DominoLoader } from "../suite/suite";

// The sign of an action under way: the inline dominoes in the accent (DS-SHELL-154, #1714; it was a pulsing dot). They
// stand still under reduced motion (the media query and MoltenTerm's setting).
export function RunningDot({ className }: { className?: string }) {
    return <DominoLoader className={cn("text-accent", className)} />;
}
