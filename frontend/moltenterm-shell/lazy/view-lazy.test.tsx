// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { Suspense } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { lazyViewComponent } from "./view-lazy";

function Page({ model }: { model: string }) {
    return <div>page of {model}</div>;
}

// The block's boundary holds the loader (block.tsx); here it holds nothing, so the markup is what the view has drawn.
function render(View: ViewComponent): string {
    return renderToStaticMarkup(
        <Suspense fallback={null}>
            <View {...({ model: "m" } as any)} />
        </Suspense>
    );
}

// The macrotask lets every promise that can settle settle, so a "not yet" check looks at a quiet state.
function settle(): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, 0));
}

describe("lazyViewComponent", () => {
    it("loads nothing before it is drawn, and draws nothing while the component loads", () => {
        let loads = 0;
        const View = lazyViewComponent(async () => {
            loads++;
            return Page;
        });
        expect(loads).toBe(0);
        expect(render(View)).toBe("");
        expect(loads).toBe(1);
    });

    it("draws the component once it has loaded", async () => {
        const View = lazyViewComponent(async () => Page);
        expect(render(View)).toBe("");
        await vi.waitFor(() => expect(render(View)).toBe("<div>page of m</div>"), { timeout: 30000 });
    });

    it("waits for the library the component needs the moment it renders", async () => {
        let release: () => void;
        const library = new Promise<void>((resolve) => {
            release = resolve;
        });
        let ready = false;
        const View = lazyViewComponent(
            async () => Page,
            () => library.then(() => void (ready = true))
        );
        expect(render(View)).toBe("");
        await settle();
        expect(ready).toBe(false);
        expect(render(View)).toBe("");
        release();
        await vi.waitFor(() => expect(render(View)).toBe("<div>page of m</div>"), { timeout: 30000 });
        expect(ready).toBe(true);
    });
});
