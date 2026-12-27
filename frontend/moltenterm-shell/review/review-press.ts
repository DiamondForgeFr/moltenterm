// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The one press that counts, for every button of the Validate window that merges, queues, confirms a warning, asks the
// agent or removes something (FR-REV-038). A step's button gives way to another one at the same place, and React keeps
// the same element for both, so a double click on Continue lands its second click on Merge. Three rules keep it from
// acting:
//  - the second (or third) click of a rapid series (detail above 1) and a key held down (repeat) never act, and a held
//    key cannot click either;
//  - a click acts only when its press began on this button: the pointer, the mouse or the key went down while this
//    button, not the one that stood there before, was shown. A click with no press before it (detail 0: assistive
//    technology, a script) is a deliberate one and acts, unless a press began on another button;
//  - a press that ends elsewhere never stays armed: a pointer that left the button, a right click, a touch that became a
//    scroll, a key that lost the focus, or a context menu, each take the press back, so the next click is judged on its
//    own. A press is armed by the pointer and by the mouse alike, since an assistive technology may send mouse events
//    and no pointer event.

export type PressEvent = {
    detail?: number;
    repeat?: boolean;
    key?: string;
    button?: number;
    preventDefault?: () => void;
    nativeEvent?: { detail?: number; repeat?: boolean };
};

export function isRepeatedPress(e: PressEvent | undefined): boolean {
    const detail = e?.detail ?? e?.nativeEvent?.detail ?? 0;
    const repeat = e?.repeat ?? e?.nativeEvent?.repeat ?? false;
    return detail > 1 || repeat;
}

// The button a press began on, by the id it was given: one press at a time, for the whole window.
let Began: string | null = null;

export type PressProps<E extends PressEvent> = {
    onClick: (e: E) => void;
    onKeyDown: (e: PressEvent) => void;
    onPointerDown: (e?: PressEvent) => void;
    onMouseDown: (e?: PressEvent) => void;
    onPointerCancel: () => void;
    onPointerLeave: () => void;
    onMouseLeave: () => void;
    onBlur: () => void;
    onContextMenu: () => void;
};

// pressProps: the handlers of a button that acts on a deliberate press only. id names the button (one per action, stable
// from one render to the next); act gets the event, as an onClick does.
export function pressProps<E extends PressEvent>(id: string, act: (e: E) => void): PressProps<E> {
    const arm = (e?: PressEvent) => {
        if ((e?.button ?? 0) !== 0) {
            return;
        }
        Began = id;
    };
    const disarm = () => {
        if (Began === id) {
            Began = null;
        }
    };
    return {
        onPointerDown: arm,
        onMouseDown: arm,
        onPointerCancel: disarm,
        onPointerLeave: disarm,
        onMouseLeave: disarm,
        onBlur: disarm,
        onContextMenu: disarm,
        onKeyDown: (e: PressEvent) => {
            if (isRepeatedPress(e)) {
                e.preventDefault?.();
                return;
            }
            if (e.key === "Enter" || e.key === " ") {
                Began = id;
            }
        },
        onClick: (e) => {
            const began = Began;
            Began = null;
            if (isRepeatedPress(e)) {
                return;
            }
            const detail = e?.detail ?? e?.nativeEvent?.detail ?? 0;
            const pressedHere = began === id;
            if (!pressedHere && (detail > 0 || began != null)) {
                return;
            }
            act(e);
        },
    };
}
