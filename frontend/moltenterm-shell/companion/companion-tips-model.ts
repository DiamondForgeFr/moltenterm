// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The companion's pasted images (FR-SHELL-018, #2455), pure: which element asks for an image's popover, how long it
// waits, what it reads. The words of every other tip are the suite's (suite/tips-model.ts, a data-tip read by the host
// of the app). A pasted image's chip names its number with data-image and claims its own popover with data-tip-own, and
// the answer's markdown, whose links are the only elements it can place, gets #mt-image-N links from imageLinks, which
// its renderer draws as the same chip.

import { unwireError } from "../i18n/server-text";

// A pasted image's chip: its number in the session, and the time (Unix ms) of the message that holds it. The time
// is read from the element or its nearest ancestor that has one (the answer block names its answer's time).
export const ImageAttr = "data-image";
export const ImageAtAttr = "data-image-at";

// The popover of an image is about this large, in CSS pixels.
export const ImageMaxWidth = 320;
export const ImageMaxHeight = 240;
// The images the window keeps, by their size in bytes, so that a chip hovered again does not read the transcript again.
export const ImageCacheBytes = 16 * 1024 * 1024;

const AnswerImageHref = /^#mt-image-(\d{1,7})$/;
const ImagePlaceholder = /\[Image #(\d{1,7})\]/g;
const InlineCodeOrImage = /(`+)(?:(?!\1)[\s\S])*?\1|\[Image #(\d{1,7})\]/g;

export type ImageTip = { kind: "image"; element: HTMLElement; n: number; at: number };

// The number an answer's link to #mt-image-N names, 0 for any other address.
export function pastedImageNumber(href: string): number {
    const m = AnswerImageHref.exec(href ?? "");
    return m == null ? 0 : Number(m[1]);
}

export function imageTime(element: Element): number {
    const holder = element.closest(`[${ImageAtAttr}]`);
    const at = Number(holder?.getAttribute(ImageAtAttr));
    return at > 0 ? at : 0;
}

function elementOf(node: EventTarget): Element {
    if (node == null) {
        return null;
    }
    if (typeof (node as Element).closest === "function") {
        return node as Element;
    }
    return (node as Node).parentElement ?? null;
}

// imageTargetOf is the pasted image's chip at or above a node, inside the panel, null when there is none.
export function imageTargetOf(node: EventTarget, within: Element = null): ImageTip {
    const element = elementOf(node)?.closest(`[${ImageAttr}]`) as HTMLElement;
    if (element == null || (within != null && !within.contains(element))) {
        return null;
    }
    const n = Number(element.getAttribute(ImageAttr));
    return n > 0 ? { kind: "image", element, n, at: imageTime(element) } : null;
}

// The message text as parts: the text between the placeholders and the numbers the placeholders name.
export type MessagePart = { text: string } | { image: number };

export function messageParts(text: string): MessagePart[] {
    const rtn: MessagePart[] = [];
    let last = 0;
    for (const m of (text ?? "").matchAll(ImagePlaceholder)) {
        if (m.index > last) {
            rtn.push({ text: text.slice(last, m.index) });
        }
        rtn.push({ image: Number(m[1]) });
        last = m.index + m[0].length;
    }
    if (last < (text ?? "").length) {
        rtn.push({ text: text.slice(last) });
    }
    return rtn;
}

// imageLinks makes each "[Image #N]" of an answer's markdown a link to #mt-image-N, which the answer shows as a chip.
// Code, inline or fenced by the caller, is left as written.
export function imageLinks(line: string): string {
    return line.replace(InlineCodeOrImage, (match, _ticks, n) =>
        n == null ? match : `[\\[Image #${n}\\]](#mt-image-${n})`
    );
}

export function hasImagePlaceholder(text: string): boolean {
    return /\[Image #\d{1,7}\]/.test(text ?? "");
}

// The data URL of an image the window got from wavesrv.
export type CompanionImage = { mime: string; data: string };

export function imageSource(image: CompanionImage): string {
    return `data:${image.mime};base64,${image.data}`;
}

// The size of an image in bytes, from its base64.
export function imageBytes(image: CompanionImage): number {
    const data = image.data ?? "";
    const padding = data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0;
    return Math.max(0, Math.floor((data.length * 3) / 4) - padding);
}

// wavesrv read the session and the image is not in it, or cannot be shown. must match errNoImage in
// pkg/molten/companion/images.go; any other failure says nothing of the image.
function isGone(e: unknown): boolean {
    const message = e instanceof Error ? e.message : String(e ?? "");
    return unwireError(message).text?.code === "companion.noimage";
}

// A small cache of the images read, by key, bounded by ImageCacheBytes: the oldest go first. A read that failed is not
// kept: it gives null when the image is not there, and fails when it was not read for now.
export class ImageCache {
    private entries = new Map<string, Promise<CompanionImage>>();
    private sizes = new Map<string, number>();
    private total = 0;

    get(key: string): Promise<CompanionImage> {
        return this.entries.get(key);
    }

    load(key: string, read: () => Promise<CompanionImage>): Promise<CompanionImage> {
        const cached = this.entries.get(key);
        if (cached != null) {
            return cached;
        }
        const promise = read().then(
            (image) => {
                this.note(key, image?.data.length ?? 0);
                return image;
            },
            (e) => {
                this.entries.delete(key);
                if (!isGone(e)) {
                    throw e;
                }
                return null as CompanionImage;
            }
        );
        this.entries.set(key, promise);
        return promise;
    }

    private note(key: string, size: number) {
        this.sizes.set(key, size);
        this.total += size;
        for (const oldest of this.entries.keys()) {
            if (this.total <= ImageCacheBytes || oldest === key) {
                break;
            }
            this.total -= this.sizes.get(oldest) ?? 0;
            this.sizes.delete(oldest);
            this.entries.delete(oldest);
        }
    }

    clear() {
        this.entries.clear();
        this.sizes.clear();
        this.total = 0;
    }
}
