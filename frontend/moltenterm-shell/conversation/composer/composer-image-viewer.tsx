// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// An image of the message being written, at its full size (FR-CONV-003, AC-7, #3070): the shell's dialog over the thumbnail's own
// bytes. Loaded when a thumbnail is first clicked, so that the dialog stays out of the startup bundle.

import { useState } from "react";
import { DialogFrame } from "../../dialog-frame";
import { formatSize } from "../../downloads/downloads-format";
import { useT } from "../../i18n/i18n";
import { MoltenButton } from "../../suite/button";
import type { DraftImage } from "./composer-attach";

export function ImageViewer({ image, n, onClose }: { image: DraftImage; n: number; onClose: () => void }) {
    const t = useT();
    // The size the browser read from the picture itself, when wavesrv did not say it.
    const [read, setRead] = useState<[number, number]>(null);
    const width = image.width || read?.[0] || 0;
    const height = image.height || read?.[1] || 0;
    const bytes = formatSize(image.bytes);
    const subtitle = width > 0 && height > 0 ? t("conversation.composer.imageSize", { width, height, bytes }) : bytes;
    return (
        <DialogFrame
            role="composer-image"
            title={
                image.page
                    ? t("conversation.composer.imageTitlePage", { n, page: image.page })
                    : t("conversation.composer.imageTitle", { n })
            }
            subtitle={subtitle}
            widthClass="w-fit min-w-[360px]"
            onEscape={onClose}
            onBackdrop={onClose}
            buttons={
                <MoltenButton type="button" variant="secondary" onClick={onClose} autoFocus>
                    {t("common.close")}
                </MoltenButton>
            }
        >
            <img
                src={image.url}
                alt={t("conversation.composer.imageAlt", { n })}
                className="block max-w-none self-start"
                data-testid="composer-image-full"
                onLoad={(e) => setRead([e.currentTarget.naturalWidth, e.currentTarget.naturalHeight])}
            />
        </DialogFrame>
    );
}
