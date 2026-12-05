// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What the sysinfo chart draws with, loaded on demand by plot-lazy.ts. Named imports, not a namespace: the bundler
// keeps only these marks of Observable Plot and the d3 modules they use, as it did when the chart imported Plot
// statically (a dynamic import of the whole package keeps all of it, about 0.2 MB more).

import { areaY, dot, lineY, plot, pointerX, ruleX, ruleY, text, tip } from "@observablehq/plot";
import { svg } from "htl";

export const Plot = { areaY, dot, lineY, plot, pointerX, ruleX, ruleY, text, tip };

export const htl = { svg };
