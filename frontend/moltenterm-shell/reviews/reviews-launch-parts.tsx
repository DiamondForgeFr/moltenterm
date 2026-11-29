// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What the launch bar and the launch dialogs share (FR-REV-031): the mark of a step.

import { cn } from "@/util/util";
import { DominoLoader } from "../suite/suite";

const StepIcon: Record<string, string> = {
    pending: "fa-circle text-muted",
    done: "fa-check text-success",
    failed: "fa-xmark text-danger",
    stopped: "fa-stop text-muted",
};

// The suite's dominoes are the one working indicator (#739).
export function StepMark({ state }: { state: string }) {
    if (state === "running") {
        return <DominoLoader />;
    }
    return <i className={cn("fa fa-solid text-10", StepIcon[state])} aria-hidden />;
}
