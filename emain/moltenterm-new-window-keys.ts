// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// New Window's keys (#2727). ⇧⌘N (Ctrl+Shift+N elsewhere) opens a private page, as in a browser, so New Window is ⌥⌘N on
// macOS. Off macOS Ctrl+Alt+N would be AltGr+N on keyboards that have an AltGr key, where it types a letter: New Window
// takes Ctrl+Shift+Alt+N there, which no layout uses for a character.

// The File menu's accelerator, in Electron's notation.
export function NewWindowMenuAccelerator(darwin: boolean): string {
    return darwin ? "Command+Alt+N" : "Ctrl+Shift+Alt+N";
}

// The Windows and Linux accelerator the tab view checks on a key press, in the key model's notation.
export const NewWindowWaveKey = "Ctrl:Shift:Alt:n";
