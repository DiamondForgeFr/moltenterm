// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The pictures of the messages this window sent (#3209): once the session's record of a message is there, its images are shown
// from the window's memory, with no read of the transcript. A picture is known by its terminal, its number and the time of its
// message's record, as the record names it: a number given again later is another picture. The newest ones only are held, and
// those of a closed terminal go with it; an older one is read from the transcript, as any other.

import type { CompanionImage } from "../companion/companion-tips-model";
import { onForgetKept } from "./conversation-kept";

export const MaxSentPictures = 24;
// The characters of their base64 text.
export const MaxSentPictureChars = 24 * 1024 * 1024;

type Held = { blockId: string; image: CompanionImage };

const held = new Map<string, Held>();
const listeners = new Set<() => void>();

function keyOf(blockId: string, n: number, at: number): string {
    return `${blockId}|${n}|${at}`;
}

function trim() {
    let chars = 0;
    for (const { image } of held.values()) {
        chars += image.data.length;
    }
    for (const [key, { image }] of held) {
        if (held.size <= MaxSentPictures && chars <= MaxSentPictureChars) {
            return;
        }
        chars -= image.data.length;
        held.delete(key);
    }
}

export function sentPicture(blockId: string, n: number, at: number): CompanionImage {
    return at > 0 ? (held.get(keyOf(blockId, n, at))?.image ?? null) : null;
}

// Says nothing to those who listen: it is called while the view draws the record (ComposerModel.handOver). Tells whether the
// picture is a new one.
export function holdSentPicture(blockId: string, n: number, at: number, image: CompanionImage): boolean {
    const key = keyOf(blockId, n, at);
    if (!(n > 0) || !(at > 0) || !image?.data || held.has(key)) {
        return false;
    }
    held.set(key, { blockId, image });
    trim();
    return held.has(key);
}

export function tellSentPictures() {
    listeners.forEach((listener) => listener());
}

export function watchSentPictures(listener: () => void): () => void {
    listeners.add(listener);
    return () => void listeners.delete(listener);
}

export function forgetSentPictures(blockId: string) {
    for (const [key, one] of held) {
        if (one.blockId === blockId) {
            held.delete(key);
        }
    }
}

onForgetKept(forgetSentPictures);
