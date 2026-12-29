// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Dragging a row of a list by its handle (FR-MC-055, #2986): the Queue view's tasks and the priority editor's lines. The rows
// stay where they are while the pointer moves, the row in hand follows it, and the gap the pointer is over is the one the
// row would go to; the move itself is the caller's. The pointer is captured by the handle, so the drag goes on outside the
// panel, and Escape or a cancelled pointer puts nothing anywhere.

import { PointerEvent as ReactPointerEvent, RefObject, useCallback, useEffect, useRef, useState } from "react";
import { CloseTipsEvent } from "../suite/tips-model";
import { gapAt } from "./brokk-queue-drag";

export type RowDrag = {
    // The row in hand, the gap it is over (0 above the first row, count below the last) and how far the pointer went.
    from: number;
    gap: number;
    dy: number;
};

export type HandleProps = {
    onPointerDown: (e: ReactPointerEvent<HTMLElement>) => void;
    onPointerMove: (e: ReactPointerEvent<HTMLElement>) => void;
    onPointerUp: (e: ReactPointerEvent<HTMLElement>) => void;
    onPointerCancel: (e: ReactPointerEvent<HTMLElement>) => void;
};

type Held = {
    from: number;
    startY: number;
    extents: { top: number; bottom: number }[];
    pointer: number;
    moved: boolean;
};

// The handle's own tip would come back once the pointer is captured and sit over the row in hand, so the tips are closed
// again at the first move, after the capture has told the page where the pointer is.
function closeTips() {
    document.dispatchEvent(new Event(CloseTipsEvent));
}

export function useRowDrag({
    container,
    rowSelector,
    onDrop,
}: {
    container: RefObject<HTMLElement>;
    // The rows of the list, in order, under the container.
    rowSelector: string;
    onDrop: (from: number, gap: number) => void;
}): { drag: RowDrag; handle: (index: number) => HandleProps } {
    const [drag, setDrag] = useState<RowDrag>(null);
    const held = useRef<Held>(null);
    const drop = useRef(onDrop);
    drop.current = onDrop;

    const end = useCallback(() => {
        held.current = null;
        setDrag(null);
    }, []);

    useEffect(() => {
        if (drag == null) {
            return;
        }
        const onKey = (e: KeyboardEvent) => {
            if (e.key === "Escape") {
                e.stopPropagation();
                end();
            }
        };
        window.addEventListener("keydown", onKey, true);
        return () => window.removeEventListener("keydown", onKey, true);
    }, [drag == null, end]);

    const handle = (index: number): HandleProps => ({
        onPointerDown: (e) => {
            if (e.button !== 0 || container.current == null) {
                return;
            }
            const rows = Array.from(container.current.querySelectorAll<HTMLElement>(rowSelector));
            const extents = rows.map((row) => {
                const box = row.getBoundingClientRect();
                return { top: box.top, bottom: box.bottom };
            });
            e.currentTarget.setPointerCapture?.(e.pointerId);
            e.preventDefault();
            held.current = { from: index, startY: e.clientY, extents, pointer: e.pointerId, moved: false };
            closeTips();
            setDrag({ from: index, gap: index, dy: 0 });
        },
        onPointerMove: (e) => {
            const h = held.current;
            if (h == null || h.pointer !== e.pointerId) {
                return;
            }
            if (!h.moved) {
                h.moved = true;
                closeTips();
            }
            setDrag({ from: h.from, gap: gapAt(h.extents, e.clientY), dy: e.clientY - h.startY });
        },
        onPointerUp: (e) => {
            const h = held.current;
            if (h == null || h.pointer !== e.pointerId) {
                return;
            }
            const gap = gapAt(h.extents, e.clientY);
            e.currentTarget.releasePointerCapture?.(e.pointerId);
            end();
            drop.current(h.from, gap);
        },
        onPointerCancel: end,
    });
    return { drag, handle };
}
