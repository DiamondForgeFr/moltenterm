// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// A component that is drawn only on a gesture, or in a window that is not the workspace, loads when it is first drawn, not
// with the entry every tab view evaluates (NFR-PERF-003, bundle.initialJsMB, #3022). The wrapper has the component's props
// and its own boundary: nothing is drawn while the component loads, so the surface around it never falls back to the
// block's loader. A view's component takes `lazyViewComponent` (view-lazy.ts) instead.

import { lazy, Suspense, type ComponentType } from "react";

export function onDemandComponent<P extends object>(load: () => Promise<ComponentType<P>>): ComponentType<P> {
    const Loaded = lazy(async () => ({ default: await load() }));
    function OnDemandComponent(props: P) {
        return (
            <Suspense fallback={null}>
                <Loaded {...(props as any)} />
            </Suspense>
        );
    }
    OnDemandComponent.displayName = "OnDemandComponent";
    return OnDemandComponent;
}
