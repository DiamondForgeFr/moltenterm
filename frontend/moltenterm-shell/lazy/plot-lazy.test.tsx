// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

// The real libraries are about 0.55 MB with d3: the sysinfo chart takes them on demand, once for the window (#2616).
const loaded = vi.hoisted(() => ({ libs: 0 }));
vi.mock("./plot-libs", () => {
    loaded.libs++;
    return { Plot: { plot: () => "a chart" }, htl: { svg: () => "an svg" } };
});

import { loadedPlotLibs, loadPlotLibs, usePlotLibs } from "./plot-lazy";

function Chart() {
    const libs = usePlotLibs();
    if (libs == null) {
        return null;
    }
    return <div>{String(libs.Plot.plot({}))}</div>;
}

describe("the sysinfo chart's libraries", () => {
    // first, before anything asks for them
    it("are not loaded at import time", () => {
        expect(loaded.libs).toBe(0);
        expect(loadedPlotLibs()).toBeNull();
    });

    it("leave the chart empty until they have loaded", () => {
        expect(renderToStaticMarkup(<Chart />)).toBe("");
    });

    it("load once for every chart that asks", async () => {
        const [first, second] = await Promise.all([loadPlotLibs(), loadPlotLibs()]);
        expect(first).toBe(second);
        expect(String(first.Plot.plot({}))).toBe("a chart");
        expect(String(first.htl.svg``)).toBe("an svg");
        expect(await loadPlotLibs()).toBe(first);
        expect(loadedPlotLibs()).toBe(first);
        expect(loaded.libs).toBe(1);
    });

    it("let a chart mounted after the load draw at once", () => {
        expect(renderToStaticMarkup(<Chart />)).toBe("<div>a chart</div>");
    });
});
