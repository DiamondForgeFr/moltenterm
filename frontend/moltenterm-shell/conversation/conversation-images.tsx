// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The images of a session in the conversation (FR-CONV-002, #3069, AC-6): an image the developer pasted shows as a
// picture at its place, never as a link or as "[Image #1]", and a click shows it full size. The image is read by wavesrv
// from the session's transcript by its number and the time of its message, never by a path or an address, and held in the
// same bounded cache the companion's chips use; an image that cannot be read says so.

import { createContext, lazy, Suspense, useContext, useEffect, useMemo, useState } from "react";
import { ImageAccess, ImageAccessContext, useChipImage } from "../companion/companion-image-access";
import { ImageLoader, readCompanionImage } from "../companion/companion-tips";
import { CompanionImage, ImageCache, imageSource } from "../companion/companion-tips-model";
import { useT } from "../i18n/i18n";
import { DominoLoader } from "../suite/suite";
import { ConvImage } from "./conversation-model";

const ImageDialog = lazy(() => import("../companion/companion-image-dialog").then((m) => ({ default: m.ImageDialog })));

type OpenImage = (n: number, at: number) => void;

const OpenImageContext = createContext<OpenImage>(null);

// The one place the images of the conversation are read and enlarged. blockId: the terminal whose session holds them.
// loadImage: the way an image is read, wavesrv's by default (the preview and the tests give their own). Without a block
// or a loader no image can be read, and each one says so.
export function ConversationImages({
    blockId,
    loadImage,
    children,
}: {
    blockId?: string;
    loadImage?: ImageLoader;
    children: React.ReactNode;
}) {
    const [full, setFull] = useState<{ n: number; at: number }>(null);
    const cache = useMemo(() => new ImageCache(), []);
    const read = useMemo(() => loadImage ?? (blockId ? readCompanionImage(blockId) : null), [loadImage, blockId]);
    useEffect(() => () => cache.clear(), [cache]);
    const access = useMemo<ImageAccess>(
        () => (read == null ? null : { load: (n, at) => cache.load(`${blockId}|${n}|${at}`, () => read(n, at)) }),
        [cache, read, blockId]
    );
    const open = useMemo<OpenImage>(() => (n, at) => setFull({ n, at }), []);
    return (
        <ImageAccessContext.Provider value={access}>
            <OpenImageContext.Provider value={open}>
                {children}
                {full != null ? (
                    <Suspense fallback={null}>
                        <ImageDialog n={full.n} at={full.at} onClose={() => setFull(null)} />
                    </Suspense>
                ) : null}
            </OpenImageContext.Provider>
        </ImageAccessContext.Provider>
    );
}

// The room of a picture that is being read, so that the list does not move when it arrives.
const PendingHeightPx = 96;

function Gone({ n }: { n: number }) {
    const t = useT();
    return (
        <div className="mt-conv-note" data-testid="conversation-image-gone">
            {t("conversation.image.gone", { n: Math.max(n, 0) })}
        </div>
    );
}

// An image with no usable number is unreadable at once, with no question to wavesrv.
function Thumb({ image, fallbackAt }: { image: ConvImage; fallbackAt?: number }) {
    return image.n > 0 ? <ReadThumb image={image} fallbackAt={fallbackAt} /> : <Gone n={image.n} />;
}

// The picture as it stands: found is undefined while it is being read, null when it cannot be found.
export function ThumbView({ n, found, onOpen }: { n: number; found: CompanionImage; onOpen?: () => void }) {
    const t = useT();
    if (found === null) {
        return <Gone n={n} />;
    }
    if (found === undefined) {
        return (
            <div className="mt-conv-thumb" data-pending="" style={{ height: PendingHeightPx }}>
                <DominoLoader label={t("conversation.image.loading", { n })} />
            </div>
        );
    }
    return (
        <button
            type="button"
            className="mt-conv-thumb"
            aria-label={t("conversation.image.open", { n })}
            data-tip={t("conversation.image.open", { n })}
            data-testid="conversation-image"
            onClick={onOpen}
        >
            <img src={imageSource(found)} alt={t("conversation.image.alt", { n })} draggable={false} />
        </button>
    );
}

function ReadThumb({ image, fallbackAt }: { image: ConvImage; fallbackAt?: number }) {
    const open = useContext(OpenImageContext);
    const at = image.at ?? fallbackAt ?? 0;
    const found = useChipImage(image.n, at);
    return <ThumbView n={image.n} found={found} onOpen={() => open?.(image.n, at)} />;
}

export function MessageImages({ images, at }: { images: ConvImage[]; at?: number }) {
    if ((images?.length ?? 0) === 0) {
        return null;
    }
    return (
        <div className="mt-conv-thumbs" data-testid="conversation-images">
            {images.map((image) => (
                <Thumb key={`${image.n}:${image.at ?? at}`} image={image} fallbackAt={at} />
            ))}
        </div>
    );
}
