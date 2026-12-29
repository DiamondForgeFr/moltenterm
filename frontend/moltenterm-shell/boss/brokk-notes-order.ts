// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The order of the Notifications panel across contexts (FR-BOSS-013, #2927): every context's cards are listed in every
// window, by priority and then by date (brokk-notes-model.ts); at the same priority the cards of the window's own context
// come first, whichever their date. A card that names no workspace is the app's and counts as the window's own.

import { OtherContext, ownContextFirst } from "../contexts/context-scope-model";
import { NotePriorities, NoteRow } from "./brokk-notes-model";

export function notesOwnContextFirst(rows: NoteRow[], other: OtherContext): NoteRow[] {
    return ownContextFirst(rows, other, (row) => NotePriorities.indexOf(row.priority));
}
