// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import * as electron from "electron";
import { createHash } from "node:crypto";
import { lstat, stat } from "node:fs/promises";
import os from "node:os";
import { posix } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
    ClipboardFilesAnswer,
    CopyFileResult,
    CopyFilesAnswer,
    MaxClipboardFiles,
    platformCopiesFiles,
} from "../frontend/util/moltenterm-file-clipboard";
import { expandNativeHome } from "./moltenterm-home-path";
import { handleAppIpc } from "./moltenterm-privileged-ipc";

// must match the channels in emain/preload.ts
const CopyFileChannel = "moltenterm-copy-file";
const CopyFilesChannel = "moltenterm-copy-files";
const ReadFilesChannel = "moltenterm-read-clipboard-files";

// Electron maps text/uri-list to the platform's copied-files format (NSFilenamesPboardType on macOS, where the system
// adds public.file-url and the legacy file flavors by itself). Linux file managers of the GNOME family read
// x-special/gnome-copied-files instead.
const UriListType = "text/uri-list";
const GnomeCopiedFilesType = 'electron application/osclipboard;format="x-special/gnome-copied-files"';

export type FileClipboardDeps = {
    platform: string;
    homeDir: () => string;
    isRegularFile: (filePath: string) => Promise<boolean>;
    write: (representations: Record<string, string>) => Promise<void>;
};

// The absolute path of a file named by the window, or null. The listing of this computer names a file below the home
// folder "~/..." (#2899 review): that is read as the home folder's own path. Only an absolute path passes after that: "~"
// alone (a folder) and relative paths would depend on a folder the window does not control.
export function checkedFilePath(value: unknown, home: string = os.homedir()): string | null {
    if (typeof value !== "string" || value === "" || value.includes("\0") || value === "~") {
        return null;
    }
    const expanded = expandNativeHome(value, home, process.platform);
    if (expanded == null || !posix.isAbsolute(expanded)) {
        return null;
    }
    return posix.resolve(expanded);
}

// The writes to try, richest first. All representations of an entry go in one write: a later write replaces the
// clipboard, it does not add to it.
export function fileRepresentations(filePath: string, platform: string): Record<string, string>[] {
    return filesRepresentations([filePath], platform);
}

// The same for several entries: one item holds every one of them, so a file manager or a mail app receives them all.
export function filesRepresentations(filePaths: string[], platform: string): Record<string, string>[] {
    const urls = filePaths.map((filePath) => pathToFileURL(filePath, { windows: false }).href);
    const uriList = { [UriListType]: urls.map((url) => url + "\r\n").join("") };
    if (platform !== "linux") {
        return [uriList];
    }
    return [{ ...uriList, [GnomeCopiedFilesType]: "copy\n" + urls.join("\n") }, uriList];
}

// A link to a regular file counts as that file; a link to a folder, a device, a socket and a pipe do not.
export async function isRegularFile(filePath: string): Promise<boolean> {
    try {
        return (await stat(filePath)).isFile();
    } catch {
        return false;
    }
}

function makeDefaultDeps(): FileClipboardDeps {
    return {
        platform: process.platform,
        homeDir: () => os.homedir(),
        isRegularFile,
        write: (representations) => electron.clipboard.write([new electron.ClipboardItem(representations)]),
    };
}

// Puts the file itself on the system clipboard. The file is never read: only its path goes out, as a file URL.
export async function copyFileToClipboard(
    value: unknown,
    deps: FileClipboardDeps = makeDefaultDeps()
): Promise<CopyFileResult> {
    if (!platformCopiesFiles(deps.platform)) {
        return "unsupported";
    }
    const filePath = checkedFilePath(value, deps.homeDir());
    if (filePath == null || !(await deps.isRegularFile(filePath))) {
        return "invalid";
    }
    for (const representations of fileRepresentations(filePath, deps.platform)) {
        try {
            await deps.write(representations);
            return "copied";
        } catch (e) {
            console.error("Failed to put a file on the clipboard:", e);
        }
    }
    return "failed";
}

// Several files and folders (FR-FILE-006, #2899). What the platform carries, and what is read back from it, is the file
// list only: the entries are never opened or read, only looked at without following a link (a link goes as the link).

export type EntryKind = "file" | "folder" | "link" | "special";

export type FileListClipboardDeps = {
    platform: string;
    homeDir: () => string;
    // The entry's own kind, never its target's; null when nothing is at the path.
    kindOf: (filePath: string) => Promise<EntryKind | null>;
    write: (representations: Record<string, string>) => Promise<void>;
    // The text of one clipboard format ("" when the clipboard has none), the formats it holds and its plain text. Electron's
    // clipboard is asynchronous.
    readFormat: (format: string) => Promise<string>;
    availableFormats: () => Promise<string[]>;
    readText: () => Promise<string>;
    // The copies this process wrote; the one of the process unless a test gives its own.
    writes?: ClipboardWrites;
};

// What this process knows of its own writes to the clipboard. Every window and every tab view reads the one system
// clipboard through the one main process, and each keeps its own record of what it copied or cut: a marker that named only
// what the clipboard holds would give a cut and a later copy of the same list the same marker, and a view that cut would
// move what another view copied afterwards. The count tells the second write from the first.
export type ClipboardWrites = {
    // What the clipboard held as the last write left it, and the number of that write.
    digest: string;
    seq: number;
    // The reads and the writes go one after the other: a read that came between a write and its record would name the
    // new clipboard with the old number.
    queue: Promise<unknown>;
};

export function makeClipboardWrites(): ClipboardWrites {
    return { digest: "", seq: 0, queue: Promise.resolve() };
}

const ProcessWrites = makeClipboardWrites();

function inOrder<T>(writes: ClipboardWrites, task: () => Promise<T>): Promise<T> {
    const run = writes.queue.then(task, task);
    writes.queue = run.catch(() => undefined);
    return run;
}

// The platform's own names for the list of copied files.
const MacFilenamesFormat = "NSFilenamesPboardType";
const GnomeCopiedFilesFormat = "x-special/gnome-copied-files";

export async function kindOfEntry(filePath: string): Promise<EntryKind | null> {
    try {
        const info = await lstat(filePath);
        if (info.isSymbolicLink()) {
            return "link";
        }
        if (info.isDirectory()) {
            return "folder";
        }
        return info.isFile() ? "file" : "special";
    } catch {
        return null;
    }
}

function makeListDeps(): FileListClipboardDeps {
    return {
        platform: process.platform,
        homeDir: () => os.homedir(),
        kindOf: kindOfEntry,
        write: (representations) => electron.clipboard.write([new electron.ClipboardItem(representations)]),
        readFormat: readClipboardFormat,
        availableFormats: availableClipboardFormats,
        readText: () => electron.clipboard.readText(),
    };
}

// A format of the platform that has no MIME type is named by the clipboard as the custom type that wraps it; the plain name
// is tried too, since which of the two a given platform lists is the platform's.
function formatTypes(format: string): string[] {
    return [format, `electron application/osclipboard;format="${format}"`];
}

async function availableClipboardFormats(): Promise<string[]> {
    try {
        return (await electron.clipboard.read()).flatMap((item) => item.types);
    } catch {
        return [];
    }
}

async function readClipboardFormat(format: string): Promise<string> {
    try {
        const wanted = formatTypes(format);
        for (const item of await electron.clipboard.read()) {
            const type = item.types.find((candidate) => wanted.includes(candidate));
            if (type == null) {
                continue;
            }
            const payload = await item.getType(type);
            return typeof payload === "string" ? payload : "text" in payload ? await payload.text() : "";
        }
    } catch {
        return "";
    }
    return "";
}

function decodeXml(text: string): string {
    return text
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .replace(/&quot;/g, '"')
        .replace(/&apos;/g, "'")
        .replace(/&amp;/g, "&");
}

// The path of a file: URL of this computer, or null for any other address (another scheme, another host, a relative or an
// unreadable one). The address is decoded as a whole: a "%2F" in a name is not a separator.
export function pathOfFileUrl(url: string): string | null {
    const text = url.trim();
    if (!/^file:/i.test(text)) {
        return null;
    }
    try {
        const parsed = new URL(text);
        if (parsed.host !== "" && parsed.host !== "localhost") {
            return null;
        }
        const filePath = fileURLToPath(parsed, { windows: false });
        return posix.isAbsolute(filePath) && !filePath.includes("\0") ? posix.resolve(filePath) : null;
    } catch {
        return null;
    }
}

function pathsOfUrls(urls: string[]): string[] {
    const seen = new Set<string>();
    const paths: string[] = [];
    for (const url of urls) {
        const filePath = pathOfFileUrl(url);
        if (filePath != null && !seen.has(filePath)) {
            seen.add(filePath);
            paths.push(filePath);
        }
    }
    return paths;
}

// text/uri-list: one address per line, a line that starts with "#" is a comment.
export function parseUriList(text: string): string[] {
    return pathsOfUrls(text.split(/\r?\n/).filter((line) => line.trim() !== "" && !line.startsWith("#")));
}

// x-special/gnome-copied-files: a first line "copy" or "cut", then one address per line. Whether another application cut
// the files is not read: MoltenTerm only ever copies what it did not cut itself.
export function parseGnomeCopiedFiles(text: string): string[] {
    const lines = text.split(/\r?\n/);
    const first = lines[0]?.trim().toLowerCase();
    return pathsOfUrls(first === "copy" || first === "cut" ? lines.slice(1) : lines);
}

// NSFilenamesPboardType: a property list whose array holds one path per <string>.
export function parseFilenamesPlist(text: string): string[] {
    const array = text.match(/<array>([\s\S]*?)<\/array>/);
    if (array == null) {
        return [];
    }
    const paths: string[] = [];
    for (const m of array[1].matchAll(/<string>([\s\S]*?)<\/string>/g)) {
        const filePath = decodeXml(m[1]);
        if (posix.isAbsolute(filePath) && !filePath.includes("\0") && !paths.includes(posix.resolve(filePath))) {
            paths.push(posix.resolve(filePath));
        }
    }
    return paths;
}

// The lines of a text, each trimmed, without the empty ones.
function linesOf(text: string): string[] {
    return text
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line !== "");
}

// The addresses of a text/uri-list that stand for files and not for a text that reads like them. A link copied from a page
// or a text written by a terminal (OSC 52) is plain text, and where the platform lets that text appear under the uri-list
// type its lines are the very lines of the plain text. A file manager's list is not the clipboard's text (it is the files'
// names, or nothing): a list equal to the text is not files (#2899).
async function uriListFiles(deps: Pick<FileListClipboardDeps, "readFormat" | "readText">): Promise<string[]> {
    const listed = await deps.readFormat(UriListType);
    const files = parseUriList(listed);
    if (files.length === 0) {
        return files;
    }
    const listedLines = linesOf(listed);
    const textLines = linesOf(await deps.readText());
    const same = textLines.length === listedLines.length && textLines.every((line, i) => line === listedLines[i]);
    return same ? [] : files;
}

// The files the clipboard carries now, as the platform lists them; none where the platform has no list that this file
// can read, which is then "no files", never a guess.
export async function clipboardFilePaths(
    deps: Pick<FileListClipboardDeps, "platform" | "readFormat" | "readText">
): Promise<string[]> {
    if (deps.platform === "darwin") {
        const listed = parseFilenamesPlist(await deps.readFormat(MacFilenamesFormat));
        const files = listed.length > 0 ? listed : await uriListFiles(deps);
        return files.slice(0, MaxClipboardFiles);
    }
    if (deps.platform === "linux") {
        const gnome = parseGnomeCopiedFiles(await deps.readFormat(GnomeCopiedFilesFormat));
        const files = gnome.length > 0 ? gnome : parseUriList(await deps.readFormat(UriListType));
        return files.slice(0, MaxClipboardFiles);
    }
    return [];
}

async function digestOf(deps: FileListClipboardDeps, files: string[]): Promise<string> {
    try {
        const formats = (await deps.availableFormats()).join("|");
        const text = (await deps.readText()).slice(0, 4096);
        return createHash("sha1")
            .update([formats, text, files.join("\n")].join("\0"))
            .digest("hex");
    } catch {
        return "";
    }
}

// The digest of what the clipboard holds, and "#" and the number of the write that left it so while it still holds just
// that: another application's copy has another digest, so it never carries the number of a write of ours.
async function markerOf(deps: FileListClipboardDeps, files: string[]): Promise<string> {
    const digest = await digestOf(deps, files);
    const writes = deps.writes ?? ProcessWrites;
    return digest !== "" && digest === writes.digest ? `${digest}#${writes.seq}` : digest;
}

async function readNow(deps: FileListClipboardDeps): Promise<ClipboardFilesAnswer> {
    let files: string[] = [];
    try {
        files = await clipboardFilePaths(deps);
    } catch (e) {
        console.error("Failed to read the files of the clipboard:", e);
    }
    return { marker: await markerOf(deps, files), files };
}

// What the clipboard carries now and a marker that changes whenever the clipboard does, and whenever a copy is written over
// an identical one: the window compares markers to know that a copy it made is still what is on the clipboard.
export async function readClipboardFiles(deps: FileListClipboardDeps = makeListDeps()): Promise<ClipboardFilesAnswer> {
    return inOrder(deps.writes ?? ProcessWrites, () => readNow(deps));
}

// The write was accepted: it is counted, and the clipboard is now what it left.
async function recordWrite(deps: FileListClipboardDeps, writes: ClipboardWrites): Promise<void> {
    let files: string[] = [];
    try {
        files = await clipboardFilePaths(deps);
    } catch {
        files = [];
    }
    writes.digest = await digestOf(deps, files);
    writes.seq += 1;
}

// Puts the entries themselves on the system clipboard, in one item. Nothing is written unless every one of them is an
// absolute path of this computer (a leading "~/" is the home folder) that names an existing file, folder or link; a
// socket, a device and a pipe are never offered. Only the paths go out.
export async function copyFilesToClipboard(
    value: unknown,
    deps: FileListClipboardDeps = makeListDeps()
): Promise<CopyFilesAnswer> {
    const writes = deps.writes ?? ProcessWrites;
    return inOrder(writes, () => copyInOrder(value, deps, writes));
}

async function copyInOrder(
    value: unknown,
    deps: FileListClipboardDeps,
    writes: ClipboardWrites
): Promise<CopyFilesAnswer> {
    // The marker is read after the write, so it names the clipboard as this copy left it.
    const answer = async (result: CopyFilesAnswer["result"]): Promise<CopyFilesAnswer> => ({
        result,
        marker: (await readNow(deps)).marker,
    });
    if (!platformCopiesFiles(deps.platform)) {
        return answer("unsupported");
    }
    if (!Array.isArray(value) || value.length === 0 || value.length > MaxClipboardFiles) {
        return answer("invalid");
    }
    const home = deps.homeDir();
    const paths: string[] = [];
    for (const item of value) {
        const filePath = checkedFilePath(item, home);
        if (filePath == null) {
            return answer("invalid");
        }
        if (!paths.includes(filePath)) {
            paths.push(filePath);
        }
    }
    for (const filePath of paths) {
        const kind = await deps.kindOf(filePath);
        if (kind == null || kind === "special") {
            return answer("invalid");
        }
    }
    for (const representations of filesRepresentations(paths, deps.platform)) {
        try {
            await deps.write(representations);
        } catch (e) {
            console.error("Failed to put files on the clipboard:", e);
            continue;
        }
        await recordWrite(deps, writes);
        return answer("copied");
    }
    return answer("failed");
}

export function initFileClipboardIpc() {
    handleAppIpc(CopyFileChannel, (_event, value: unknown) => copyFileToClipboard(value));
    handleAppIpc(CopyFilesChannel, (_event, value: unknown) => copyFilesToClipboard(value));
    handleAppIpc(ReadFilesChannel, () => readClipboardFiles());
}
