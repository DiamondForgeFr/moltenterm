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
// What it does with a path. It reads a leading "~/" as this computer's home folder (the listing names every entry below
// it that way), checks the path (checkedTrashPath), looks at it without following a link (lstat), and hands that very
// path to the system trash, which moves the entry, a link included, as itself. It never deletes: there is no unlink, rm
// or rename in this file, and when the trash refuses an entry, the entry stays where it is and the caller is told so. A
// permanent deletion is a different, asked action, on a connection only.

import * as electron from "electron";
import { lstat, realpath } from "node:fs/promises";
import os from "node:os";
import nodePath from "node:path";
import type { TrashResult } from "../frontend/util/moltenterm-file-trash";
import { expandNativeHome } from "./moltenterm-home-path";
import { handleAppIpc } from "./moltenterm-privileged-ipc";

// must match the channel in emain/preload.ts
const TrashItemChannel = "moltenterm-trash-item";
const MaxPathLength = 4096;

// What looking at an entry tells that identifies it on its volume: the device and the inode (the file index on Windows).
export type EntryIdentity = { dev?: number | bigint; ino?: number | bigint };

export type FileTrashDeps = {
    // The path rules of the platform the paths come from (the host's own by default).
    path: nodePath.PlatformPath;
    platform: string;
    homeDir: () => string;
    // Looks at the path without following a final link; rejects with the system's error when nothing is there.
    lstat: (target: string) => Promise<EntryIdentity>;
    realpath: (target: string) => Promise<string>;
    trashItem: (target: string) => Promise<void>;
};

function makeDefaultDeps(): FileTrashDeps {
    return {
        path: nodePath,
        platform: process.platform,
        homeDir: () => os.homedir(),
        lstat: (target) => lstat(target, { bigint: true }),
        realpath,
        trashItem: (target) => electron.shell.trashItem(target),
    };
}

// Names that are the same on a volume that ignores case (Windows, and macOS by default) and, on macOS, that ignore the
// Unicode form of an accent: a refusal compares them folded, which is the safe side on a volume that does not.
function fold(platform: string, value: string): string {
    if (platform === "darwin") {
        return value.normalize("NFC").toLowerCase();
    }
    return platform === "win32" ? value.toLowerCase() : value;
}

// Whether trashing `target` would take `home` with it: it is the home folder, or a folder that holds it.
function coversHome(target: string, home: string, deps: Pick<FileTrashDeps, "path" | "platform">): boolean {
    const rel = deps.path.relative(fold(deps.platform, target), fold(deps.platform, home));
    const outside = rel === ".." || rel.startsWith(".." + deps.path.sep);
    return rel === "" || (!outside && !deps.path.isAbsolute(rel));
}

// Windows reads a device prefix as another way to write the same path, and drops a dot or a space that ends a name: both
// would name the home folder by a path the comparison by name does not see. A listing never shows either.
function hasWindowsAlias(value: string): boolean {
    if (/^[\\/]{2}[?.][\\/]/.test(value)) {
        return true;
    }
    return value.split(/[\\/]/).some((segment) => segment !== "." && segment !== ".." && /[. ]$/.test(segment));
}

// The cleaned absolute path of an entry the window names, or null. The listing of this computer names an entry below
// the home folder "~/...": that is read as the home folder's path first, and the same rules apply to it. Only an
// absolute path of this computer passes: "~" alone is the home folder, which is never trashed, relative paths would
// depend on a folder the window does not control, a ".." segment is refused rather than resolved (it is never what a
// listing shows), and a root, the home folder and a folder that holds it are never trashed.
export function checkedTrashPath(
    value: unknown,
    deps: Pick<FileTrashDeps, "path" | "platform" | "homeDir"> = makeDefaultDeps()
): string | null {
    if (typeof value !== "string" || value === "" || value.length > MaxPathLength || value.includes("\0")) {
        return null;
    }
    const home = deps.homeDir();
    const expanded = expandNativeHome(value, home, deps.platform);
    if (expanded == null) {
        return null;
    }
    const { path } = deps;
    const windows = path.sep === "\\";
    if (!path.isAbsolute(expanded) || (windows && (path.parse(expanded).root.length < 2 || hasWindowsAlias(expanded)))) {
        return null;
    }
    if (expanded.split(windows ? /[\\/]/ : "/").includes("..")) {
        return null;
    }
    const resolved = path.resolve(expanded);
    if (path.parse(resolved).root === resolved) {
        return null;
    }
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

// A name for a thing on its volume that no spelling changes: its device and its inode. A volume that gives no inode (or a
// zero one, as some network shares and FAT do) identifies nothing, so nothing is compared.
function identityOf(stat: EntryIdentity): string | null {
    if (stat == null || stat.dev == null || stat.ino == null || String(stat.ino) === "0") {
        return null;
    }
    return `${stat.dev}:${stat.ino}`;
}

// The identities of the home folder and of every folder above it, by the path it is given and by its real place: what
// trashing any of them would take with it, whatever the entry's path calls it (another spelling of an accent, a short
// name, a link, a mount).
async function homeAndParentsIdentities(deps: FileTrashDeps): Promise<Set<string>> {
    const home = deps.homeDir();
    const found = new Set<string>();
    if (home === "") {
        return found;
    }
    const starts = [deps.path.resolve(home)];
    try {
        starts.push(await deps.realpath(home));
    } catch {
        // The home folder's real place is another name for it; without it the given path still counts.
    }
    const names = new Set<string>();
    for (const start of starts) {
        for (let dir = start; !names.has(dir); dir = deps.path.dirname(dir)) {
            names.add(dir);
            if (deps.path.dirname(dir) === dir) {
                break;
            }
        }
    }
    for (const name of names) {
        try {
            const id = identityOf(await deps.lstat(name));
            if (id != null) {
                found.add(id);
            }
        } catch {
            // A folder that cannot be looked at cannot be compared; the other names still are.
        }
    }
    return found;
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
    let seen: EntryIdentity;
    try {
        seen = await deps.lstat(target);
    } catch (e) {
        return resultOfError(e);
    }
    const id = identityOf(seen);
    if (id != null && (await homeAndParentsIdentities(deps)).has(id)) {
        return "invalid";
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
