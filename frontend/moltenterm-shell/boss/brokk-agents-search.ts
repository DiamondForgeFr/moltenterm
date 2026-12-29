// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// How the Agents panel's search reads a text (FR-BOSS-009, AC126, #2091): the letters as the developer types them, so that
// "ines" finds "Inès" and "BIL" finds "Billing", and the pieces of a text that the search found, for the highlight. Pure.

const Marks = /\p{M}/gu;

export function fold(text: string): string {
    return (text ?? "").normalize("NFD").replace(Marks, "").toLowerCase();
}

export function matches(text: string, query: string): boolean {
    const needle = fold(query.trim());
    return needle !== "" && fold(text).includes(needle);
}

export type Piece = { text: string; hit: boolean };

// The text in pieces, the found ones marked. A letter that folds to several (or none) keeps its place in the text it
// came from, so a piece never cuts a letter in two.
export function highlight(text: string, query: string): Piece[] {
    const source = text ?? "";
    const needle = fold(query.trim());
    if (needle === "" || source === "") {
        return [{ text: source, hit: false }];
    }
    let hay = "";
    const start: number[] = [];
    const length: number[] = [];
    let at = 0;
    for (const ch of source) {
        const folded = fold(ch);
        if (folded === "" && length.length > 0) {
            length[length.length - 1] += ch.length;
        }
        for (let i = 0; i < folded.length; i++) {
            start.push(at);
            length.push(ch.length);
        }
        hay += folded;
        at += ch.length;
    }
    const pieces: Piece[] = [];
    let cursor = 0;
    let from = 0;
    for (;;) {
        const found = hay.indexOf(needle, from);
        if (found < 0) {
            break;
        }
        const last = found + needle.length - 1;
        const begin = Math.max(start[found], cursor);
        const end = start[last] + length[last];
        if (begin > cursor) {
            pieces.push({ text: source.slice(cursor, begin), hit: false });
        }
        pieces.push({ text: source.slice(begin, end), hit: true });
        cursor = end;
        from = found + needle.length;
    }
    if (cursor < source.length) {
        pieces.push({ text: source.slice(cursor), hit: false });
    }
    return pieces.length > 0 ? pieces : [{ text: source, hit: false }];
}
