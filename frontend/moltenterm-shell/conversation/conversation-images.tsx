// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The images of a session in the conversation (FR-CONV-002, #3069, AC-6): an image the developer pasted shows as a mark with
// its picture at its place in the text (image-mark.tsx, #3159), never as a link or as "[Image #1]", and a click shows it full
// size. Its number is the session's, which the agent and the companion call it by. The image is read by wavesrv
// from the session's transcript by its number and the time of its message, never by a path or an address, and held in the
// same bounded cache the companion's chips use; an image that cannot be read says so. One this window sent is shown from its
// memory, with no read at all (sent-pictures.ts).

import { createContext, lazy, Suspense, useContext, useEffect, useMemo, useState } from "react";
import { ImageAccess, ImageAccessContext, useChipImage } from "../companion/companion-image-access";
import { ImageLoader, readCompanionImage } from "../companion/companion-tips";
import { CompanionImage, ImageCache, imageSource } from "../companion/companion-tips-model";
import { ConvImage } from "./conversation-model";
import { ImageMark } from "./image-mark";
import { sentPicture } from "./sent-pictures";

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
        () =>
            read == null
                ? null
                : {
                      load: (n, at) => cache.load(`${blockId}|${n}|${at}`, () => read(n, at)),
                      have: (n, at) => sentPicture(blockId, n, at),
                  },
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

// The mark of an image as it stands: found is undefined while it is being read, null when it cannot be found, or was not read for
// now (unread).
export function RecordedMark({
    n,
    found,
    unread = false,
    onOpen,
    onRetry,
}: {
    n: number;
    found: CompanionImage;
    unread?: boolean;
    onOpen?: () => void;
    onRetry?: () => void;
}) {
    return (
        <ImageMark
            n={Math.max(n, 0)}
            src={found != null ? imageSource(found) : ""}
            gone={found === null && !unread}
            unread={unread}
            onOpen={onOpen}
            onRetry={onRetry}
        />
    );
}

function ReadMark({ image, fallbackAt }: { image: ConvImage; fallbackAt?: number }) {
    const open = useContext(OpenImageContext);
    const at = image.at ?? fallbackAt ?? 0;
    const { image: found, unread, retry } = useChipImage(image.n, at);
    return (
        <RecordedMark n={image.n} found={found} unread={unread} onOpen={() => open?.(image.n, at)} onRetry={retry} />
    );
}

type Piece = { text: string } | { image: ConvImage };

// A message's text with its images where the developer put them. The record keeps no space at the ends of a text: an image that
// opens or closes one is parted from its words here.
export function placedImages(text: string, images: ConvImage[]): Piece[] {
    const end = text.length;
    const placed = images
        .map((image) => ({ image, pos: Math.min(Math.max(image.pos ?? 0, 0), end) }))
        .sort((a, b) => a.pos - b.pos);
    const opens = end > 0 && placed.some(({ pos }) => pos === 0) ? " " : "";
    const closes = end > 0 && placed.some(({ pos }) => pos === end) ? " " : "";
    const whole = opens + text + closes;
    const pieces: Piece[] = [];
    let from = 0;
    const writeTo = (to: number) => {
        if (to > from) {
            pieces.push({ text: whole.slice(from, to) });
            from = to;
        }
    };
    for (const { image, pos } of placed) {
        writeTo(pos === 0 ? 0 : pos === end ? whole.length : pos + opens.length);
        pieces.push({ image });
    }
    writeTo(whole.length);
    return pieces;
}

// An image with no usable number is unreadable at once, with no question to wavesrv.
export function MessageText({ text, images, at }: { text: string; images: ConvImage[]; at?: number }) {
    if ((images?.length ?? 0) === 0) {
        return <>{text}</>;
    }
    return (
        <>
            {placedImages(text ?? "", images).map((piece, i) => {
                if ("text" in piece) {
                    return piece.text;
                }
                const { image } = piece;
                return image.n > 0 ? (
                    <ReadMark key={`${i}:${image.n}`} image={image} fallbackAt={at} />
                ) : (
                    <RecordedMark key={`${i}:${image.n}`} n={image.n} found={null} />
                );
            })}
        </>
    );
}
