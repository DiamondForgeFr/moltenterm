// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// An image of the message being written, or on its way, at its full size (FR-CONV-003, AC-7, #3070): the viewer is loaded the
// first time a mark is clicked (image-mark.tsx).

import { lazy, Suspense } from "react";
import type { DraftImage } from "./composer-attach";

const ImageViewer = lazy(() => import("./composer-image-viewer").then((m) => ({ default: m.ImageViewer })));

export function EnlargedImage({ image, n, onClose }: { image: DraftImage; n: number; onClose: () => void }) {
    if (image == null) {
        return null;
    }
    return (
        <Suspense fallback={null}>
            <ImageViewer image={image} n={n} onClose={onClose} />
        </Suspense>
    );
}
