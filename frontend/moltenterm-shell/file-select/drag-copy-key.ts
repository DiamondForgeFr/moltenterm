// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The key that makes a drop a copy instead of a move (FR-FILE-006 AC-8): Option on macOS, Ctrl elsewhere, as the platform's
// own file manager has it. The drag of the panel is react-dnd's, whose drop handler is given no event, so the modifiers are
// read from the browser's own drag events: the `dragover` that comes while the pointer travels (for the hint) and the `drop`
// itself, which window's capture phase sees before react-dnd's handler runs. What decides is the key as it is at the drop,
// never the one that was held when the drag began.

import { useEffect, useRef, useState } from "react";

export type DragKeys = { altKey?: boolean; ctrlKey?: boolean; metaKey?: boolean };

export function copyKeyHeld(e: DragKeys, mac: boolean): boolean {
    return mac ? e.altKey === true : e.ctrlKey === true;
}

export type DragCopyKey = {
    // The key as of the last drag event, for the hint.
    held: boolean;
    // The key as of the drop, read by the drop handler.
    atDrop: () => boolean;
};

// Listens only while `active` (a drag of the panel's entries is over this panel).
export function useDragCopyKey(active: boolean, mac: boolean): DragCopyKey {
    const [held, setHeld] = useState(false);
    const last = useRef(false);
    useEffect(() => {
        if (!active) {
            return;
        }
        const read = (e: DragEvent) => {
            last.current = copyKeyHeld(e, mac);
            setHeld(last.current);
        };
        window.addEventListener("dragover", read, true);
        window.addEventListener("drop", read, true);
        return () => {
            window.removeEventListener("dragover", read, true);
            window.removeEventListener("drop", read, true);
            // The next drag starts with no key held: a drop that comes before its first drag event reads this, not the
            // key of the drag before.
            last.current = false;
            setHeld(false);
        };
    }, [active, mac]);
    return { held, atDrop: () => last.current };
}
