// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// "Move to trash" of the file panel (FR-FILE-006, DS-FILE-013): one path of this computer goes to the system trash.
//
// Who can call it. Only the application's own window: the channel is registered with handleAppIpc, which answers only to
// the main frame of the contents MoltenTerm itself registered (a web page of the browser panel, a subframe, any other
// renderer and a stranger's window are refused before this file runs). An agent has no renderer: it reaches files by
// `wsh` and `molten`, which speak to the backend, and neither has this channel. The page's own preload is a different
// preload that exposes none of this.
//
// What it does with a path. It checks it (checkedTrashPath), looks at it without following a link (lstat), and hands that
// very path to the system trash, which moves the entry, a link included, as itself. It never deletes: there is no
// unlink, rm or rename in this file, and when the trash refuses an entry, the entry stays where it is and the caller is
// told so. A permanent deletion is a different, asked action, on a connection only.

import * as electron from "electron";
import { lstat, realpath } from "node:fs/promises";
import os from "node:os";
import nodePath from "node:path";
import type { TrashResult } from "../frontend/util/moltenterm-file-trash";
import { handleAppIpc } from "./moltenterm-privileged-ipc";

// must match the channel in emain/preload.ts
const TrashItemChannel = "moltenterm-trash-item";
const MaxPathLength = 4096;

export type FileTrashDeps = {
    // The path rules of the platform the paths come from (the host's own by default).
    path: nodePath.PlatformPath;
    platform: string;
    homeDir: () => string;
    // Looks at the path without following a final link; rejects with the system's error when nothing is there.
    lstat: (target: string) => Promise<unknown>;
    realpath: (target: string) => Promise<string>;
    trashItem: (target: string) => Promise<void>;
};

function makeDefaultDeps(): FileTrashDeps {
    return {
        path: nodePath,
        platform: process.platform,
        homeDir: () => os.homedir(),
        lstat,
        realpath,
        trashItem: (target) => electron.shell.trashItem(target),
    };
}

// Names that are the same on a volume that ignores case (Windows, and macOS by default): a refusal compares them folded,
// which is the safe side on a volume that does not.
function fold(platform: string, value: string): string {
    return platform === "win32" || platform === "darwin" ? value.toLowerCase() : value;
}

// Whether trashing `target` would take `home` with it: it is the home folder, or a folder that holds it.
function coversHome(target: string, home: string, deps: Pick<FileTrashDeps, "path" | "platform">): boolean {
    const rel = deps.path.relative(fold(deps.platform, target), fold(deps.platform, home));
    const outside = rel === ".." || rel.startsWith(".." + deps.path.sep);
    return rel === "" || (!outside && !deps.path.isAbsolute(rel));
}

// The cleaned absolute path of an entry the window names, or null. Only an absolute path of this computer passes: "~"
// and relative paths would depend on a folder the window does not control, a ".." segment is refused rather than
// resolved (it is never what a listing shows), and a root, the home folder and a folder that holds it are never trashed.
export function checkedTrashPath(
    value: unknown,
    deps: Pick<FileTrashDeps, "path" | "platform" | "homeDir"> = makeDefaultDeps()
): string | null {
    if (typeof value !== "string" || value === "" || value.length > MaxPathLength || value.includes("\0")) {
        return null;
    }
    const { path } = deps;
    const windows = path.sep === "\\";
    if (!path.isAbsolute(value) || (windows && path.parse(value).root.length < 2)) {
        return null;
    }
    if (value.split(windows ? /[\\/]/ : "/").includes("..")) {
        return null;
    }
    const resolved = path.resolve(value);
    if (path.parse(resolved).root === resolved) {
        return null;
    }
    const home = deps.homeDir();
    if (home !== "" && coversHome(resolved, path.resolve(home), deps)) {
        return null;
    }
    return resolved;
}

// A parent that is a link to the home folder's parent names the home folder by another path: the real place of the
// entry's folder, with its own name, is compared as well.
async function namesHomeByAlias(target: string, deps: FileTrashDeps): Promise<boolean> {
    const home = deps.homeDir();
    if (home === "") {
        return false;
    }
    try {
        const [parent, realHome] = await Promise.all([deps.realpath(deps.path.dirname(target)), deps.realpath(home)]);
        return coversHome(deps.path.join(parent, deps.path.basename(target)), realHome, deps);
    } catch {
        return false;
    }
}

function codeOf(e: unknown): string {
    const code = (e as { code?: unknown })?.code;
    return typeof code === "string" ? code : "";
}

function resultOfError(e: unknown): TrashResult {
    const code = codeOf(e);
    if (code === "ENOENT" || code === "ENOTDIR") {
        return "missing";
    }
    if (code === "EACCES" || code === "EPERM") {
        return "denied";
    }
    const message = e instanceof Error ? e.message : String(e ?? "");
    if (/no such file|not found|does not exist/i.test(message)) {
        return "missing";
    }
    if (/permission|not permitted|access is denied|operation not allowed/i.test(message)) {
        return "denied";
    }
    return "failed";
}

// Moves the entry at the path to the system trash. The entry is looked at once without following a link, and the path
// that was looked at is the one handed over, cleaned of a trailing separator (which would make the system follow a link
// to a folder) and nothing else.
export async function trashFile(value: unknown, deps: FileTrashDeps = makeDefaultDeps()): Promise<TrashResult> {
    const target = checkedTrashPath(value, deps);
    if (target == null || (await namesHomeByAlias(target, deps))) {
        return "invalid";
    }
    try {
        await deps.lstat(target);
    } catch (e) {
        return resultOfError(e);
    }
    try {
        await deps.trashItem(target);
        return "trashed";
    } catch (e) {
        console.error("The system trash refused an entry:", e instanceof Error ? e.message : String(e));
        return resultOfError(e);
    }
}

export function initFileTrashIpc() {
    handleAppIpc(TrashItemChannel, (_event, value: unknown) => trashFile(value));
}
