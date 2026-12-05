// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// A view's component loads when its first block mounts, not with the entry every tab view evaluates (NFR-PERF-003,
// bundle.initialJsMB, #2846). The view's model stays in the entry: the registry builds it as soon as a block of that
// view exists, and the sidebar, the cards and the palette read its stores. The block draws the domino loader while the
// component loads (block.tsx wraps the view in Suspense with LazyViewLoading).

import { lazy, type ComponentType } from "react";

// `load` resolves to the component; `before` is a library the component needs the moment it renders, fetched in parallel.
export function lazyViewComponent<P>(
    load: () => Promise<ComponentType<P>>,
    before?: () => Promise<unknown>
): ViewComponent {
    return lazy(async () => {
        const [component] = await Promise.all([load(), before?.()]);
        return { default: component };
    }) as unknown as ViewComponent;
}
