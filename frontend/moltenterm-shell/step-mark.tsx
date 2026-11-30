// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The mark of a step in the suite's step timeline (suite/step-timeline.tsx) as MoltenTerm draws it: the kit's check for a
// done step, and the state mark (state-mark.tsx, whose running arc turns with the working beat) for the others. The
// companion's plan and a run's unfolded steps share it, so a step is the same mark on both.

import { StateMark, type StateMarkKind } from "./state-mark";
import { DoneMark, type StepRowKind } from "./suite/step-timeline";

const StepStates: Record<Exclude<StepRowKind, "done">, StateMarkKind> = {
    current: "running",
    waiting: "waiting",
    failed: "blocked",
    todo: "draft",
};

export function stepMark(kind: StepRowKind, label: string) {
    if (kind === "done") {
        return <DoneMark label={label} />;
    }
    return <StateMark kind={StepStates[kind]} label={label} />;
}
