// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// A shown file is read again when its panel takes the focus, but only when the file changed (FR-FILE-006, #2899).
//
// The panel used to do it by accident: the focus time it writes to its block's meta (#1625) made the connection and the
// stat again, and the read after them. That same accident sent a listing back to "Loading…" in the middle of a click, so
// the connection no longer follows the meta, and an agent that changed a file while the developer was elsewhere was no
// longer seen: the panel showed an old copy, and a save then wrote over the newer one. Here the panel asks the file for its
// modification time and size when it takes the focus (one stat, never an error on screen) and compares them with those the
// shown content was read with, which the read itself returns. Only a difference makes the file read again, through the
// `refreshVersion` the refresh button uses.
//
// The model's own file holds `fileFocus = makePreviewFileFocus(this)`, the stamp taken by the read, the one taken by a save
// and the start and stop of the watch; the rest is here.

import { globalStore } from "@/app/store/jotaiStore";
import { TabRpcClient } from "@/app/store/wshrpcutil";
import { formatRemoteUri } from "@/util/waveutil";
import type { PreviewModel } from "./preview-model";

// What the shown content was read with. A stamp that no real file has (-1) makes the next focus read the file again.
type ReadStamp = { path: string; modtime?: number; size?: number };

const NoSuchFile: ReadStamp = { path: "", modtime: -1, size: -1 };

// A side that the file system did not give is not a difference: a backend that reports no modification time must not
// send the panel back to "Loading…" at each focus.
function differs(read: number | undefined, now: number | undefined): boolean {
    return read != null && now != null && read != now;
}

export class PreviewFileFocus {
    model: PreviewModel;
    stamp: ReadStamp | null = null;
    running = false;
    lastRun: Promise<void> = Promise.resolve();
    stopWatch: () => void = () => {};

    constructor(model: PreviewModel) {
        this.model = model;
    }

    start() {
        const focused = this.model.nodeModel?.isFocused;
        if (focused == null) {
            return;
        }
        this.stopWatch = globalStore.sub(focused, () => {
            if (!globalStore.get(focused)) {
                return;
            }
            this.lastRun = this.refresh().catch((e) => console.log("file focus check failed", e));
        });
    }

    dispose() {
        this.stopWatch();
    }

    noteRead(path: string, data: FileData | null) {
        this.stamp = { path, modtime: data?.info?.modtime, size: data?.info?.size };
    }

    // The developer's own save moves the file's modification time and size: the stamp follows it, so the next focus does not
    // take the save for a change. When the size is not what was written, someone else wrote in between, and the stamp stays
    // one no file has, which reads the file again at the next focus: one read of what is on the disk, nothing lost.
    async noteSaved(text: string) {
        const path = this.shownPath();
        if (path == null) {
            return;
        }
        const unknown: ReadStamp = { ...NoSuchFile, path };
        this.stamp = unknown;
        const info = await this.statOf(path);
        if (
            this.stamp !== unknown ||
            info == null ||
            info.isdir ||
            info.size != new TextEncoder().encode(text).length
        ) {
            return;
        }
        this.stamp = { path, modtime: info.modtime, size: info.size };
    }

    async refresh() {
        const stamp = this.stamp;
        if (this.running || stamp == null || !this.canCheck(stamp)) {
            return;
        }
        this.running = true;
        let info: FileInfo | null;
        try {
            info = await this.statOf(stamp.path);
        } finally {
            this.running = false;
        }
        const current = this.stamp;
        if (info == null || info.isdir || info.notfound || current == null || current.path != stamp.path) {
            return;
        }
        if (!this.canCheck(current) || !(differs(current.modtime, info.modtime) || differs(current.size, info.size))) {
            return;
        }
        this.stamp = { path: current.path, modtime: info.modtime, size: info.size };
        const model = this.model;
        globalStore.set(model.refreshVersion, (version) => version + 1);
        // What the developer saved from this panel is shown ahead of the file's own content, so it goes too, or the new
        // read would not be the one on screen.
        if (globalStore.get(model.fileContentSaved) != null) {
            globalStore.set(model.fileContentSaved, null);
        }
    }

    // Edits not saved are the developer's: nothing replaces them. A connection that is not up has nothing to answer, and a
    // panel that moved to another file has nothing to compare.
    canCheck(stamp: ReadStamp): boolean {
        const model = this.model;
        if (globalStore.get(model.newFileContent) != null) {
            return false;
        }
        if (
            globalStore.get(model.connStatus)?.status != "connected" ||
            (globalStore.get(model.connectionError) ?? "") != ""
        ) {
            return false;
        }
        return this.shownPath() == stamp.path;
    }

    // The path the content is read with: the same one the model's read and stat make.
    shownPath(): string | null {
        const name = globalStore.get(this.model.metaFilePath);
        if (name == null) {
            return null;
        }
        return formatRemoteUri(name, globalStore.get(this.model.connectionImmediate));
    }

    // Straight to the backend, not through the model's stat: that atom is made again only when the connection or the path
    // changes, which is what keeps a listing on screen, and a failure here must put nothing on screen.
    async statOf(path: string): Promise<FileInfo | null> {
        try {
            const info = await this.model.env.rpc.FileInfoCommand(TabRpcClient, { info: { path } });
            return info?.staterror ? null : info;
        } catch (e) {
            return null;
        }
    }
}

export function makePreviewFileFocus(model: PreviewModel): PreviewFileFocus {
    return new PreviewFileFocus(model);
}

// The panel's Suspense hides the editor while the file is read again and shows it again as it was: a field that was hidden
// loses the keyboard, and the developer's next keys go nowhere. Once the editor is back the keyboard goes to it, when its
// panel is still the focused one and nothing else holds it (a field the developer went to, a button he pressed).
export function giveKeyboardBack(
    model: Pick<PreviewModel, "monacoRef" | "nodeModel">,
    page: Pick<Document, "activeElement" | "body"> | undefined = globalThis.document
): boolean {
    const editor = model.monacoRef.current;
    if (page == null || editor == null || !globalStore.get(model.nodeModel.isFocused)) {
        return false;
    }
    if (page.activeElement != null && page.activeElement !== page.body) {
        return false;
    }
    editor.focus();
    return true;
}
