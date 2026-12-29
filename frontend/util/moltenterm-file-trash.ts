// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What the main process (emain/moltenterm-file-trash.ts) and the file panel agree on for "Move to trash" (FR-FILE-006).
//
//   trashed  the system trash took the entry
//   invalid  not a path the call accepts: not absolute, a ".." segment, a root, the home folder or one of its parents
//   missing  nothing is at the path any more
//   denied   the system refused for permission
//   failed   the trash refused for another reason
//
// Whatever the answer but "trashed", the entry is where it was: no answer stands for a deletion, and the panel never
// deletes an entry of this computer by another way when the trash refuses it.
export type TrashResult = "trashed" | "invalid" | "missing" | "denied" | "failed";

export const TrashResults: TrashResult[] = ["trashed", "invalid", "missing", "denied", "failed"];
