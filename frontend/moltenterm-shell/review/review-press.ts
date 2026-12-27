// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The one press that counts, for every button of the Validate window that merges, queues, confirms a warning or removes
// something (FR-REV-038). A step's button gives way to another one at the same place, and React keeps the same element
// for both, so a double click on Continue lands its second click on Merge. Two rules keep it from acting:
//  - the second (or third) click of a rapid series (detail above 1) and a key held down (repeat) never act, and a held
//    key cannot click either;
//  - a click acts only when its press began on this button: the pointer or the key went down while this button, not the
//    one that stood there before, was shown. A click with no press before it (detail 0: assistive technology, a script)
//    is a deliberate one and acts, unless a press began on another button.

export type PressEvent = {
    detail?: number;
    repeat?: boolean;
    key?: string;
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

// pressProps: the handlers of a button that acts on a deliberate press only. id names the button (one per action, stable
// from one render to the next); act gets the event, as an onClick does.
export function pressProps<E extends PressEvent>(
    id: string,
    act: (e: E) => void
): {
    onClick: (e: E) => void;
    onKeyDown: (e: PressEvent) => void;
    onPointerDown: () => void;
} {
    return {
        onPointerDown: () => {
            Began = id;
        },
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
