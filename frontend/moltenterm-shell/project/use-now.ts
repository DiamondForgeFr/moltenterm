// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { useEffect, useState } from "react";
import { TabActivity, whileShown } from "../tab-activity";

// A clock that ticks once a second, or every `everyMs`, while something runs and the tab is visible.
export function useNow(active: boolean, everyMs: number = 1000): number {
    const [now, setNow] = useState(Date.now());
    useEffect(() => {
        if (!active) {
            return;
        }
        setNow(Date.now());
        return TabActivity.getInstance().every(whileShown(everyMs), () => setNow(Date.now()), "clock");
    }, [active, everyMs]);
    return now;
}
