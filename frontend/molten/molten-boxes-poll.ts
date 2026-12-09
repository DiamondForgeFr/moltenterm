// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { TabActivity, whileShown } from "../moltenterm-shell/tab-activity";

export const PositionPollMs = 250;
// A window that shows without the focus rarely changes its layout, and a resize redraws the boxes by itself (the
// `resize` listener of molten-boxes.tsx): a look every second is enough there (#2849).
export const UnfocusedPositionPollMs = 1000;

// The boxes follow their block by looking at where it is: every 250 ms while the window has the focus, every second
// while it shows without, never where nobody can see it. A view that shows again looks at once.
export function pollAnchors(
    update: () => void,
    activity: Pick<TabActivity, "every"> = TabActivity.getInstance()
): () => void {
    return activity.every(whileShown(PositionPollMs, UnfocusedPositionPollMs), update, "molten-box-anchors");
}
