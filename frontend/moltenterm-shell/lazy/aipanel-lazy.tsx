// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Wave's AI panel brings the AI SDK (ai, @ai-sdk/react) and zod, about 0.4 MB of JS. The workspace never mounts it
// (MoltentermNoAI, #25) and only the app builder's window draws it, so it loads there, not with every tab view
// (NFR-PERF-003, bundle.initialJsMB, #2616). The build fails if the SDK reaches the entry again (entry-guard.ts).

import type * as WaveAIPanelModule from "@/app/aipanel/aipanel";
import { ComponentProps, lazy, Suspense } from "react";

const LazyAIPanel = lazy(() => import("@/app/aipanel/aipanel").then((m) => ({ default: m.AIPanel })));

export function AIPanel(props: ComponentProps<typeof WaveAIPanelModule.AIPanel>) {
    return (
        <Suspense fallback={null}>
            <LazyAIPanel {...props} />
        </Suspense>
    );
}
