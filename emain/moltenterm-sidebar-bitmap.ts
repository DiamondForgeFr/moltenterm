// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The sidebar snapshot's capture on Electron main's side (#2843, FR-SHELL-082). Reading a capture back as a PNG
// (`toPNG()`) encodes it on main's thread, 15 to 40 ms of every window's input, and each view asked for one after every
// change of its rows. Main now sends the capture's raw pixels (`toBitmap()` takes about 12 ms of a retina sidebar
// where the PNG took 31) and the page, which needs the pixels anyway to take the window's material out of them,
// encodes the result in its idle time. Nothing in this file encodes an image:
// emain/moltenterm-sidebar-bitmap.test.ts fails when it starts to.
// A view the hidden-view budget hid is captured too (#2438): its agents work, and the swipe slides in a capture that
// follows them. It is painted for the capture without being shown to its page (`stayHidden`, which would run its
// visibility handlers, a switch's among them). The page asks at most once every 5 s for such a view.

import type { BitmapOrder } from "./moltenterm-bitmap-order";

// must match CapturedBitmap in frontend/types/custom.d.ts
export type SidebarBitmap = { width: number; height: number; order: BitmapOrder; data: Uint8Array };

export type CaptureRect = { x: number; y: number; width: number; height: number };

export type CapturedImage = {
    isEmpty(): boolean;
    getSize(): { width: number; height: number };
    toBitmap(): Uint8Array;
};

export type CapturableView = {
    getVisible(): boolean;
    webContents: {
        isDestroyed(): boolean;
        capturePage(rect: CaptureRect, opts: { stayHidden: boolean }): Promise<CapturedImage>;
    };
};

// The sidebar is a few hundred pixels wide; a request far beyond a screen is no sidebar.
export const MaxRectCssPx = 4096;
// A capture is 4 bytes a pixel: the most main hands to a page in one answer.
export const MaxBitmapBytes = 64 * 1024 * 1024;

export function validRect(rect: unknown): rect is CaptureRect {
    const r = rect as Partial<CaptureRect>;
    if (r == null) {
        return false;
    }
    const whole = (n: unknown) => typeof n === "number" && Number.isInteger(n);
    return (
        whole(r.x) &&
        whole(r.y) &&
        whole(r.width) &&
        whole(r.height) &&
        r.width > 0 &&
        r.height > 0 &&
        r.width <= MaxRectCssPx &&
        r.height <= MaxRectCssPx
    );
}

// A message carries the whole buffer a view looks at, so a view onto a larger buffer is copied out first (a Node Buffer's
// own slice() is a view, which is why the copy is made by the typed array's constructor).
function ownBytes(bytes: Uint8Array): Uint8Array {
    return bytes.byteOffset === 0 && bytes.buffer.byteLength === bytes.byteLength ? bytes : new Uint8Array(bytes);
}

// The raw pixels of a rectangle of the view's page, null when there is nothing to hand out: the view is gone, the
// rectangle is not a sidebar's, the capture is empty or its size does not match its bytes, or the bitmap's byte order
// is not known.
export async function captureSidebarBitmap(
    view: CapturableView,
    rect: unknown,
    orderOf: () => BitmapOrder
): Promise<SidebarBitmap> {
    if (view == null || view.webContents.isDestroyed() || !validRect(rect)) {
        return null;
    }
    const order = orderOf();
    if (order == null) {
        return null;
    }
    const image = await view.webContents.capturePage(
        { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
        { stayHidden: !view.getVisible() }
    );
    if (image.isEmpty()) {
        return null;
    }
    const { width, height } = image.getSize();
    const data = image.toBitmap();
    if (!(width > 0) || !(height > 0) || data.length !== width * height * 4 || data.length > MaxBitmapBytes) {
        return null;
    }
    return { width, height, order, data: ownBytes(data) };
}
