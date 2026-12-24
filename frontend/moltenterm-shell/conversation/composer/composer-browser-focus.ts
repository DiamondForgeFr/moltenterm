// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Which browser panel the writer looked at last (FR-CONV-003, AC-8, #3070). "Capture a page" is chosen from the message field of a
// terminal, so the focus is on that terminal when it runs: the page to capture is the browser panel the writer had in front of
// them before, which only a record of the focus can say. The record is the id of a block, kept while the window shows it.

import { atoms } from "@/app/store/global";
import { globalStore } from "@/app/store/jotaiStore";
import { getLayoutModelForStaticTab } from "@/layout/index";

let last = "";
let stop: () => void = null;

export function lastFocusedBrowser(): string {
    return last;
}

// Follows the focus of the tab the window shows, and of the next one when the writer changes tab. `isBrowser` says whether a
// block is a browser panel: the view's type is the window's to know, not this record's.
export function watchBrowserFocus(isBrowser: (blockId: string) => boolean): void {
    if (stop != null) {
        return;
    }
    let unlayout: () => void = null;
    const bind = () => {
        unlayout?.();
        unlayout = null;
        const layout = getLayoutModelForStaticTab();
        if (layout?.focusedNode == null) {
            return;
        }
        const note = () => {
            const blockId = globalStore.get(layout.focusedNode)?.data?.blockId;
            if (blockId && isBrowser(blockId)) {
                last = blockId;
            }
        };
        note();
        unlayout = globalStore.sub(layout.focusedNode, note);
    };
    bind();
    const untab = globalStore.sub(atoms.staticTabId, bind);
    stop = () => {
        untab();
        unlayout?.();
        stop = null;
    };
}

export function stopBrowserFocusWatch(): void {
    stop?.();
    last = "";
}
