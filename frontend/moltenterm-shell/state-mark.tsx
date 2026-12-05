// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The state mark (FR-SHELL-116): the suite's StatusDot (suite/labels.tsx, one shape per state in its heat colour, so a
// state never rests on its colour alone) with MoltenTerm's working beat on it. A running arc holds the beat while it
// shows, which turns it a quarter per beat; without the beat it stands still.

import { cn } from "@/util/util";
import { StatusDot, StatusDotStates, type StatusDotState } from "./suite/labels";
import { useWorkingBeat } from "./working-beat";

export const StateMarkKinds = StatusDotStates;

export type StateMarkKind = StatusDotState;

// label: the state's accessible name, when no text next to the mark already says it; without it the mark is hidden
// from assistive technologies.
export function StateMark({
    kind,
    label,
    className,
    testId,
}: {
    kind: StateMarkKind;
    label?: string;
    className?: string;
    testId?: string;
}) {
    const running = kind === "running";
    useWorkingBeat(running);
    return (
        <StatusDot
            state={kind}
            label={label}
            className={cn(running && "mt-beat-turn", className)}
            data-tip={label || undefined}
            data-testid={testId}
        />
    );
}
