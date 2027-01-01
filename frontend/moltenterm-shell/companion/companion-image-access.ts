// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// How a companion panel's chips read a pasted image (FR-SHELL-018, #2455): the host (companion-tips.tsx) provides it
// to the popover of a chip and to the dialog that shows the image full size.

import { createContext, useCallback, useContext, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { watchSentPictures } from "../conversation/sent-pictures";
import type { CompanionImage } from "./companion-tips-model";

export type ImageAccess = {
    // The image numbered n of the session, read once and kept for a while: null when it is not there. It fails when the image
    // was not read for now.
    load: (n: number, at: number) => Promise<CompanionImage>;
    // The image when this window holds it already, with nothing to read (sent-pictures.ts).
    have?: (n: number, at: number) => CompanionImage;
};

export const ImageAccessContext = createContext<ImageAccess>(null);

export function useCompanionImage(): ImageAccess {
    return useContext(ImageAccessContext);
}

// The size in pixels of the image a chip shows, known once the browser loaded it. It is kept with the image it belongs
// to, so that a later image never shows the size of an earlier one.
export function useImagePixels(image: CompanionImage): [[number, number], (pixels: [number, number]) => void] {
    const [measured, setMeasured] = useState<{ image: CompanionImage; pixels: [number, number] }>(null);
    return [
        measured != null && measured.image === image ? measured.pixels : null,
        (pixels) => setMeasured({ image, pixels }),
    ];
}

export type ChipImage = {
    // undefined while it is being read, null when there is none to show.
    image: CompanionImage;
    // It was not read for now (the time ran out, the app was starting): it may well be there, and retry reads it again.
    unread: boolean;
    retry: () => void;
};

export function useChipImage(n: number, at: number): ChipImage {
    const access = useCompanionImage();
    const [read, setRead] = useState<{ image: CompanionImage; unread: boolean }>({ image: undefined, unread: false });
    const [tries, setTries] = useState(0);
    const have = () => access?.have?.(n, at) ?? null;
    const now = useSyncExternalStore(watchSentPictures, have, have);
    // The window holds a few pictures only: one that is shown stays, whatever it lets go of.
    const shown = useRef<{ key: string; image: CompanionImage }>(null);
    const key = `${n}|${at}`;
    if (now != null) {
        shown.current = { key, image: now };
    }
    const held = shown.current?.key === key ? shown.current.image : null;
    const needsRead = held == null;
    useEffect(() => {
        if (!needsRead) {
            return;
        }
        let cancelled = false;
        setRead({ image: undefined, unread: false });
        if (access == null) {
            setRead({ image: null, unread: false });
            return;
        }
        access.load(n, at).then(
            (loaded) => !cancelled && setRead({ image: loaded ?? null, unread: false }),
            () => !cancelled && setRead({ image: null, unread: true })
        );
        return () => {
            cancelled = true;
        };
    }, [access, n, at, needsRead, tries]);
    const retry = useCallback(() => setTries((count) => count + 1), []);
    return held != null ? { image: held, unread: false, retry } : { ...read, retry };
}
