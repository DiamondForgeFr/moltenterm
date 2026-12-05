// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The mark of a run in the CI/CD panel's History and Builds and releases tabs (#2699): the domino while it goes, else the
// state's own shape, named for assistive technologies. Shared by the two tabs' rows.

import { useT } from "../i18n/i18n";
import { StateMark } from "../state-mark";
import type { CicdState } from "./cicd-live-client";
import { cicdStateMark } from "./cicd-live-model";
import { RowMark } from "./run-row";

export function RunMark({ state }: { state: CicdState }) {
    const t = useT();
    const word = t(`mc.cicd.history.state.${state}`);
    if (state === "running") {
        return (
            <span role="img" aria-label={word} data-tip={word} className="inline-flex">
                <RowMark tone="working" />
            </span>
        );
    }
    return <StateMark kind={cicdStateMark(state)} label={word} />;
}
