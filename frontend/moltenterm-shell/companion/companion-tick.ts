// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { useEffect, useState } from "react";
import { TabActivity, whileShown } from "../tab-activity";

// A clock for what counts down on screen: ticks while `active` and the view shows, once a second. Apart from the permission
// store so that a view that only reads the clock does not load the store's connection to wavesrv.
export function useTick(active: boolean, everyMs = 1000): number {
    const [now, setNow] = useState(() => Date.now());
    useEffect(() => {
        if (!active) {
            return;
        }
        setNow(Date.now());
        return TabActivity.getInstance().every(whileShown(everyMs), () => setNow(Date.now()), "permit-tick");
    }, [active, everyMs]);
    return now;
}
