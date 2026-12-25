// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The images of the message being written (FR-CONV-003, AC-7, #3070): their thumbnails above the field, each one with a round
// control that takes it out of the draft, a click that shows it full size, and a tile with the domino for an image whose copy is
// being made. The thumbnails are made from the bytes the window already holds, never from a path. Only presentation: what adds
// or takes out an image is the model's, called from the handlers that hand the callbacks in.

import { X } from "lucide-react";
import { lazy, Suspense } from "react";
import { useT } from "../../i18n/i18n";
import { MoltenButton } from "../../suite/button";
import { DominoLoader } from "../../suite/suite";
import type { DraftImage, StagingImage } from "./composer-attach";

const ImageViewer = lazy(() => import("./composer-image-viewer").then((m) => ({ default: m.ImageViewer })));

export function ImageStrip({
    images,
    staging,
    onOpen,
    onRemove,
}: {
    images: DraftImage[];
    staging: StagingImage[];
    onOpen: (id: string) => void;
    onRemove: (id: string) => void;
}) {
    const t = useT();
    if (images.length === 0 && staging.length === 0) {
        return null;
    }
    return (
        <div
            className="mt-composer-images"
            role="list"
            aria-label={t("conversation.composer.imageList")}
            data-testid="composer-images"
        >
            {images.map((image, i) => {
                const open = image.page
                    ? t("conversation.composer.imageOpenPage", { n: i + 1, page: image.page })
                    : t("conversation.composer.imageOpen", { n: i + 1 });
                return (
                    <div key={image.id} className="mt-composer-image" role="listitem" data-testid="composer-image">
                        <MoltenButton
                            type="button"
                            variant="ghost"
                            className="mt-composer-thumb"
                            aria-label={open}
                            data-tip={open}
                            onClick={() => onOpen(image.id)}
                            data-testid="composer-image-open"
                        >
                            <img src={image.url} alt="" draggable={false} />
                        </MoltenButton>
                        <MoltenButton
                            type="button"
                            variant="icon"
                            size="sm"
                            className="mt-composer-thumb-x"
                            aria-label={t("conversation.composer.imageRemove", { n: i + 1 })}
                            data-tip={t("conversation.composer.imageRemove", { n: i + 1 })}
                            onClick={() => onRemove(image.id)}
                            data-testid="composer-image-remove"
                        >
                            <X size={11} strokeWidth={2.5} aria-hidden />
                        </MoltenButton>
                    </div>
                );
            })}
            {staging.map((s) => (
                <div
                    key={s.key}
                    className="mt-composer-image mt-composer-thumb"
                    role="listitem"
                    data-pending=""
                    data-testid="composer-image-staging"
                >
                    <DominoLoader label={t("conversation.composer.imageStaging")} />
                </div>
            ))}
        </div>
    );
}

// The enlarged image, loaded the first time a thumbnail is clicked.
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
