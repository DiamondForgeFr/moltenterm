// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The RC's block under the line map (FR-REL-010): this card only decides whether it is there. Its rows
// (rc-block-view.tsx) are code the Project view needs only while a release line is open, so they load then, not with the
// window; without a line the card draws nothing and nothing is read.

import { lazy, Suspense } from "react";
import type { ProjectCardProps } from "./project-context";

const RcBlockView = lazy(() => import("./rc-block-view").then((m) => ({ default: m.RcBlockView })));

export function hasRcBlock(props: ProjectCardProps): boolean {
    return props.snapshot?.line != null;
}

export function RcBlock(props: ProjectCardProps) {
    if (!hasRcBlock(props)) {
        return null;
    }
    return (
        <Suspense fallback={null}>
            <RcBlockView {...props} />
        </Suspense>
    );
}
