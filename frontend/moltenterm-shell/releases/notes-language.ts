// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// A release's notes in the interface language (#2834, UPSTREAM.md, "Release notes"): the reference notes are in English,
// and each language of the project's versions.notelanguages has a translation of them. A language with none reads the
// English ones, never nothing.

export type LocalizedNotes = Record<string, string>;

// The notes for a locale: its own language ("pt-br"), else its base language ("fr" for "fr-CA"), else the reference.
export function notesIn(reference: string, localized: LocalizedNotes | undefined, locale: string): string {
    const wanted = (locale ?? "").toLowerCase();
    if (!localized || !wanted) {
        return reference;
    }
    for (const code of [wanted, wanted.split("-")[0]]) {
        const text = localized[code];
        if (typeof text === "string" && text.trim() !== "") {
            return text;
        }
    }
    return reference;
}
