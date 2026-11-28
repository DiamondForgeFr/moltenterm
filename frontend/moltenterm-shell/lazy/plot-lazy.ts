// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Observable Plot and htl, with the d3 modules Plot pulls, are about 0.55 MB of JS that only the sysinfo chart draws
// with. They load when the first chart mounts, not with every tab view (NFR-PERF-003, bundle.initialJsMB, #2616); the
// build fails if they reach the entry again (entry-guard.ts).

import { useEffect, useState } from "react";
import type * as PlotLibsModule from "./plot-libs";

export type PlotLibs = { Plot: typeof PlotLibsModule.Plot; htl: typeof PlotLibsModule.htl };

let loaded: PlotLibs = null;
let loading: Promise<PlotLibs> = null;

export function loadedPlotLibs(): PlotLibs {
    return loaded;
}

// One load for the whole window; a failed one is forgotten, so the next chart that mounts tries again.
export function loadPlotLibs(): Promise<PlotLibs> {
    loading ??= import("./plot-libs").then(
        (m) => {
            loaded = { Plot: m.Plot, htl: m.htl };
            return loaded;
        },
        (e) => {
            loading = null;
            throw e;
        }
    );
    return loading;
}

// null until the libraries are there: the first chart of the window waits for them, the next ones draw at once.
export function usePlotLibs(): PlotLibs {
    const [libs, setLibs] = useState(loaded);
    useEffect(() => {
        if (libs != null) {
            return;
        }
        let live = true;
        loadPlotLibs().then(
            (l) => {
                if (live) {
                    setLibs(l);
                }
            },
            (e) => console.log("sysinfo: the chart libraries did not load", e)
        );
        return () => {
            live = false;
        };
    }, []);
    return libs;
}
