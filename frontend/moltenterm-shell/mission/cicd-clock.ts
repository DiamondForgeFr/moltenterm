// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The clock the rows of the CI/CD panel's History and Builds and releases tabs read (#2699): every second while a run goes (its
// time ticks), every half minute at rest (its age moves). It runs only while the panel shows.

import { useEffect, useState } from "react";
import { whileShown } from "../tab-activity";
import { everyInPanel, usePanelBlockId } from "../view360/offcarpet-model";

const BusyClockMs = 1000;
const RestClockMs = 30000;

export function usePanelClock(busy: boolean, key: string): number {
    const panelId = usePanelBlockId();
    const [now, setNow] = useState(Date.now());
    useEffect(() => {
        setNow(Date.now());
        return everyInPanel(panelId, whileShown(busy ? BusyClockMs : RestClockMs), () => setNow(Date.now()), key);
    }, [busy, panelId, key]);
    return now;
}
