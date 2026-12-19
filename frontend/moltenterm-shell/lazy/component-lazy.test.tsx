// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { Suspense } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { onDemandComponent } from "./component-lazy";

function Dialog({ title }: { title: string }) {
    return <div>dialog {title}</div>;
}

// The outer boundary stands for the block's loader: the wrapper holds its own, so nothing reaches it.
function render(Wrapper: React.ComponentType<{ title: string }>): string {
    return renderToStaticMarkup(
        <Suspense fallback={<span>outer loader</span>}>
            <Wrapper title="t" />
        </Suspense>
    );
}

describe("onDemandComponent", () => {
    it("loads nothing before it is drawn, and draws nothing while the component loads", () => {
        let loads = 0;
        const Wrapper = onDemandComponent(async () => {
            loads++;
            return Dialog;
        });
        expect(loads).toBe(0);
        expect(render(Wrapper)).toBe("");
        expect(loads).toBe(1);
    });

    it("draws the component with its props once it has loaded", async () => {
        const Wrapper = onDemandComponent(async () => Dialog);
        expect(render(Wrapper)).toBe("");
        await vi.waitFor(() => expect(render(Wrapper)).toBe("<div>dialog t</div>"), { timeout: 30000 });
    });

    it("loads the component once however often it is drawn", async () => {
        let loads = 0;
        const Wrapper = onDemandComponent(async () => {
            loads++;
            return Dialog;
        });
        render(Wrapper);
        await vi.waitFor(() => expect(render(Wrapper)).toBe("<div>dialog t</div>"), { timeout: 30000 });
        render(Wrapper);
        expect(loads).toBe(1);
    });
});
