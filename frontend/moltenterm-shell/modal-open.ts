// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The overlay rule (FR-SHELL-054, DS-SHELL-096): every modal dims the app with this scrim (tokens.css) and no surface
// draws its own; command surfaces (palette, command panel, menus, popovers) have none, only shadow-command.
export const ScrimClass = "molten-scrim";

// A modal is up when its scrim is, or Wave's own modal backdrop (About, message boxes). The keys that open the
// palette, the shortcuts sheet or a command panel do nothing then (#746): the modal waits for an answer and keeps the
// keyboard, and what they open would act behind it.
export function modalIsOpen(): boolean {
    if (typeof document === "undefined") {
        return false;
    }
    return document.querySelector(`.${ScrimClass}, .modal-backdrop`) != null;
}

// Wave's modal is a wrapper that holds a backdrop and, beside it (never inside it), the dialog: what the keyboard focus
// sits in is the wrapper.
export const WaveModalClass = "modal-wrapper";

// The keyboard focus is inside a modal: no key goes to a block then, whatever the element that has it (a button is no
// input, so the key model took its Enter for the block's, which opened a file behind a dialog, #2899).
export function modalHoldsFocus(): boolean {
    if (typeof document === "undefined") {
        return false;
    }
    const active = document.activeElement;
    return active != null && active.closest(`.${ScrimClass}, .${WaveModalClass}`) != null;
}
