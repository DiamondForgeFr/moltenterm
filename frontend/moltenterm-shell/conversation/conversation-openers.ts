// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What a mark of the conversation opens (FR-CONV-009, #3172), loaded with the first click: the Integration panel on a pull
// request it lists, the file panel on a file. The file panel keeps its own rule for a file outside the project: it asks.

import type { PanelOrigin } from "../app-panel-model";
import { ReviewsModel } from "../reviews/reviews-store";
import { blockPlace, fileStatCache, openFileInPreview } from "../term-copy/term-copy";
import type { FileTarget } from "./conversation-links";

export async function openPullRequest(dir: string, number: number, origin?: PanelOrigin): Promise<void> {
    await ReviewsModel.getInstance().openReviews(dir, number, undefined, origin);
}

function joined(folder: string, path: string): string {
    return folder === "" || /^[/~]/.test(path) ? path : `${folder.replace(/\/+$/, "")}/${path}`;
}

// The file as the agent means it: from the terminal's folder, else from the project's. One that is in neither opens too, so
// that the file panel says it is not there rather than the click doing nothing.
export async function openProjectFile(target: FileTarget, blockId: string, projectDir: string): Promise<void> {
    const place = blockPlace(blockId);
    const folders = [place.cwd, place.conn === "" ? projectDir : ""].filter((folder) => folder);
    let info: FileInfo = null;
    for (const folder of folders.length > 0 ? folders : [""]) {
        info ??= await fileStatCache.stat(place.conn, folder, target.path);
    }
    await openFileInPreview(
        {
            path: info?.path ?? joined(folders[0] ?? "", target.path),
            line: info?.isdir ? undefined : target.line,
            col: info?.isdir ? undefined : target.col,
            conn: place.conn,
        },
        blockId
    );
}
