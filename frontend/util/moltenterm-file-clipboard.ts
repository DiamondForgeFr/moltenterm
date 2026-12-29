// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What the main process (emain/moltenterm-file-clipboard.ts) and the file panel agree on for "Copy file"
// (FR-FILE-005, DS-FILE-011): the platforms whose clipboard carries a file, and the answers of the copy.

// Windows follows in 1.1.0; where a platform is not listed, the action is not offered rather than offered and broken.
export const FileClipboardPlatforms: string[] = ["darwin", "linux"];

// "invalid" is anything that is not an absolute path of an existing regular file; "failed" is a refused clipboard write.
export type CopyFileResult = "copied" | "unsupported" | "invalid" | "failed";

export function platformCopiesFiles(platform: string): boolean {
    return FileClipboardPlatforms.includes(platform);
}

// Copy of several files and folders in one clipboard item, and the paste that reads them back (FR-FILE-006, #2899).
//
// "invalid" is any entry that is not an absolute path of an existing file, folder or link of this computer (nothing is
// written then); "unsupported" is a platform whose clipboard cannot carry files; "failed" is a refused clipboard write.
export type CopyFilesResult = CopyFileResult;

// The marker says what the clipboard held when the answer was made: two markers are equal only while the clipboard has not
// changed in between. It never holds the clipboard's content, only a digest of it.
export type CopyFilesAnswer = { result: CopyFilesResult; marker: string };

// The files the clipboard carries now, as absolute paths of this computer, whoever put them there. Files that another
// application cut are listed like any other: MoltenTerm never reads the "cut" of another application.
export type ClipboardFilesAnswer = { marker: string; files: string[] };

// What one item may carry: a longer list is refused rather than cut short.
export const MaxClipboardFiles = 5000;
