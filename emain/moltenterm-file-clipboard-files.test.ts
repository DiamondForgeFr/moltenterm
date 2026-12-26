// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The clipboard of several files and folders (FR-FILE-006, #2899): what the file panel's Copy puts on it, and what its
// paste reads back. The system clipboard is never touched: the platform's calls are given to the code as a fake, and the
// folders are temporary ones.

import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({ ipcMain: {}, clipboard: {}, ClipboardItem: class {} }));

import {
    clipboardFilePaths,
    copyFilesToClipboard,
    filesRepresentations,
    kindOfEntry,
    makeClipboardWrites,
    parseFilenamesPlist,
    parseGnomeCopiedFiles,
    parseUriList,
    pathOfFileUrl,
    readClipboardFiles,
    type EntryKind,
    type FileListClipboardDeps,
} from "./moltenterm-file-clipboard";

const UriList = "text/uri-list";
const GnomeCopiedFiles = 'electron application/osclipboard;format="x-special/gnome-copied-files"';
const IsPosix = process.platform !== "win32";

type Fake = FileListClipboardDeps & {
    written: Record<string, string>[];
    formats: Record<string, string>;
    text: string;
};

// A clipboard of this file's own, and a disk of its own: the kinds are given by name.
function makeFake(
    platform: string,
    kinds: Record<string, EntryKind> = {},
    options: { failFirstWrite?: boolean; home?: string } = {}
): Fake {
    const fake: Fake = {
        platform,
        writes: makeClipboardWrites(),
        written: [],
        formats: {},
        text: "",
        homeDir: () => options.home ?? "/home/dev",
        kindOf: async (filePath) => kinds[filePath] ?? null,
        write: async (representations) => {
            if (options.failFirstWrite && fake.written.length === 0) {
                fake.written.push({});
                throw new Error("refused");
            }
            fake.written.push(representations);
            // what the platform now holds: the same files, under the platform's own names
            fake.formats = {};
            const uriList = representations[UriList] ?? "";
            if (platform === "linux") {
                fake.formats[UriList] = uriList;
            }
            if (platform === "darwin") {
                const paths = parseUriList(uriList);
                fake.formats["NSFilenamesPboardType"] =
                    `<array>${paths.map((p) => `<string>${p}</string>`).join("")}</array>`;
            }
        },
        readFormat: async (format) => fake.formats[format] ?? "",
        availableFormats: async () => Object.keys(fake.formats),
        readText: async () => fake.text,
    };
    return fake;
}

describe("filesRepresentations", () => {
    it("writes every file in one text/uri-list item, one address per line", () => {
        const [rep] = filesRepresentations(["/tmp/a b.md", "/tmp/folder"], "darwin");
        expect(rep[UriList]).toBe("file:///tmp/a%20b.md\r\nfile:///tmp/folder\r\n");
    });

    it("adds the file manager's own list on Linux, with the same files, and keeps the plain list as the fallback", () => {
        const reps = filesRepresentations(["/tmp/a.md", "/tmp/b.md"], "linux");
        expect(reps).toHaveLength(2);
        expect(reps[0][GnomeCopiedFiles]).toBe("copy\nfile:///tmp/a.md\nfile:///tmp/b.md");
        expect(reps[0][UriList]).toBe("file:///tmp/a.md\r\nfile:///tmp/b.md\r\n");
        expect(reps[1]).toEqual({ [UriList]: "file:///tmp/a.md\r\nfile:///tmp/b.md\r\n" });
    });
});

describe("copyFilesToClipboard", () => {
    const kinds: Record<string, EntryKind> = {
        "/home/dev/work/a.md": "file",
        "/home/dev/work/drafts": "folder",
        "/home/dev/work/shared": "link",
        "/home/dev/work/run.sock": "special",
    };

    it("puts the files, the folders and the links on the clipboard, in one item, and answers with a marker", async () => {
        const fake = makeFake("darwin", kinds);
        const answer = await copyFilesToClipboard(
            ["~/work/a.md", "/home/dev/work/drafts", "/home/dev/work/shared"],
            fake
        );
        expect(answer.result).toBe("copied");
        expect(typeof answer.marker).toBe("string");
        expect(fake.written).toHaveLength(1);
        expect(fake.written[0][UriList]).toBe(
            "file:///home/dev/work/a.md\r\nfile:///home/dev/work/drafts\r\nfile:///home/dev/work/shared\r\n"
        );
    });

    it("writes a link as the link's own address, never the target's", async () => {
        const fake = makeFake("linux", kinds);
        await copyFilesToClipboard(["/home/dev/work/shared"], fake);
        expect(fake.written[0][UriList]).toBe("file:///home/dev/work/shared\r\n");
    });

    it("writes nothing when one entry is not an absolute path of an existing file, folder or link", async () => {
        for (const bad of [
            "relative.md",
            "~other/a.md",
            "/home/dev/work/missing.md",
            "/home/dev/work/run.sock",
            "/home/dev/a\0b",
            42,
            null,
        ]) {
            const fake = makeFake("darwin", kinds);
            const answer = await copyFilesToClipboard(["/home/dev/work/a.md", bad], fake);
            expect(answer.result, String(bad)).toBe("invalid");
            expect(fake.written, String(bad)).toHaveLength(0);
        }
    });

    it("refuses what is not a list, an empty list and a list longer than one item may carry", async () => {
        for (const value of [
            undefined,
            null,
            "/home/dev/work/a.md",
            {},
            [],
            new Array(5001).fill("/home/dev/work/a.md"),
        ]) {
            const fake = makeFake("darwin", kinds);
            expect((await copyFilesToClipboard(value, fake)).result).toBe("invalid");
            expect(fake.written).toHaveLength(0);
        }
    });

    it("says unsupported, and writes nothing, where the platform's clipboard cannot carry files", async () => {
        const fake = makeFake("win32", kinds);
        expect((await copyFilesToClipboard(["/home/dev/work/a.md"], fake)).result).toBe("unsupported");
        expect(fake.written).toHaveLength(0);
    });

    it("falls back to the plain list when the richer write is refused, and says failed when every write is", async () => {
        const fallback = makeFake("linux", kinds, { failFirstWrite: true });
        expect((await copyFilesToClipboard(["/home/dev/work/a.md"], fallback)).result).toBe("copied");
        const refused = makeFake("darwin", kinds);
        refused.write = async () => {
            throw new Error("refused");
        };
        expect((await copyFilesToClipboard(["/home/dev/work/a.md"], refused)).result).toBe("failed");
    });

    it("reads a leading ~/ as the home folder, and refuses it with no home folder to read it against", async () => {
        const fake = makeFake("darwin", { "/home/dev/a.md": "file" });
        expect((await copyFilesToClipboard(["~/a.md"], fake)).result).toBe("copied");
        const homeless = makeFake("darwin", { "/home/dev/a.md": "file" }, { home: "" });
        expect((await copyFilesToClipboard(["~/a.md"], homeless)).result).toBe("invalid");
    });

    it("lists a path given twice once", async () => {
        const fake = makeFake("darwin", kinds);
        await copyFilesToClipboard(["~/work/a.md", "/home/dev/work/a.md"], fake);
        expect(fake.written[0][UriList]).toBe("file:///home/dev/work/a.md\r\n");
    });
});

describe("the files of the clipboard", () => {
    it("reads an address list: files of this computer only, comments and blank lines left out", () => {
        expect(
            parseUriList(
                [
                    "# a comment",
                    "file:///tmp/a%20b.md",
                    "",
                    "file://localhost/tmp/c.md",
                    "file://other-host/tmp/d.md",
                    "https://example.org/e.md",
                    "file:///tmp/f%2Fg.md",
                    "relative.md",
                    "file:///tmp/a%20b.md",
                ].join("\r\n")
            )
        ).toEqual(["/tmp/a b.md", "/tmp/c.md"]);
    });

    it("reads the file manager's list: a first line that says copy or cut is not an address, and cut is read as a copy", () => {
        expect(parseGnomeCopiedFiles("copy\nfile:///tmp/a.md\nfile:///tmp/b.md")).toEqual(["/tmp/a.md", "/tmp/b.md"]);
        expect(parseGnomeCopiedFiles("cut\nfile:///tmp/a.md")).toEqual(["/tmp/a.md"]);
        expect(parseGnomeCopiedFiles("")).toEqual([]);
    });

    it("reads a property list of paths, with its escapes", () => {
        const plist = `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><array>
<string>/tmp/a &amp; b.md</string>
<string>/tmp/folder</string>
<string>relative.md</string>
</array></plist>`;
        expect(parseFilenamesPlist(plist)).toEqual(["/tmp/a & b.md", "/tmp/folder"]);
        expect(parseFilenamesPlist("")).toEqual([]);
        expect(parseFilenamesPlist("<plist><string>/tmp/not-in-an-array</string></plist>")).toEqual([]);
    });

    it("reads only the lists it knows, per platform, and none elsewhere", async () => {
        const mac = makeFake("darwin");
        mac.formats["NSFilenamesPboardType"] = "<array><string>/tmp/a.md</string></array>";
        mac.formats[UriList] = "file:///tmp/not-read.md";
        expect(await clipboardFilePaths(mac)).toEqual(["/tmp/a.md"]);
        delete mac.formats["NSFilenamesPboardType"];
        expect(await clipboardFilePaths(mac)).toEqual(["/tmp/not-read.md"]);
        const linux = makeFake("linux");
        linux.formats["x-special/gnome-copied-files"] = "copy\nfile:///tmp/a.md";
        linux.formats[UriList] = "file:///tmp/b.md";
        expect(await clipboardFilePaths(linux)).toEqual(["/tmp/a.md"]);
        delete linux.formats["x-special/gnome-copied-files"];
        expect(await clipboardFilePaths(linux)).toEqual(["/tmp/b.md"]);
        const windows = makeFake("win32");
        windows.formats["FileNameW"] = "C:\\a.md";
        expect(await clipboardFilePaths(windows)).toEqual([]);
    });

    it("does not read a text that reads like file addresses as files on macOS: a copied link, a terminal's OSC 52", async () => {
        const mac = makeFake("darwin");
        // Where the platform lets the plain text appear under the uri-list type, its lines are the clipboard's own text.
        mac.formats[UriList] = "file:///etc/hosts\r\nfile:///tmp/a.md\r\n";
        mac.text = "file:///etc/hosts\nfile:///tmp/a.md";
        expect(await clipboardFilePaths(mac)).toEqual([]);
        mac.text = "  file:///etc/hosts\r\n\r\nfile:///tmp/a.md  ";
        expect(await clipboardFilePaths(mac)).toEqual([]);
        // A list of files that a file manager put there next to its own text (the names): files.
        mac.text = "hosts\na.md";
        expect(await clipboardFilePaths(mac)).toEqual(["/etc/hosts", "/tmp/a.md"]);
        mac.text = "";
        expect(await clipboardFilePaths(mac)).toEqual(["/etc/hosts", "/tmp/a.md"]);
        // The platform's own list is read as before, the text beside it being what it likes.
        mac.formats["NSFilenamesPboardType"] = "<array><string>/tmp/a.md</string></array>";
        mac.text = "file:///tmp/a.md";
        expect(await clipboardFilePaths(mac)).toEqual(["/tmp/a.md"]);
    });

    it("answers a marker that changes with the files, the formats and the text, and stays while the clipboard does", async () => {
        const fake = makeFake("linux");
        fake.formats[UriList] = "file:///tmp/a.md";
        const first = await readClipboardFiles(fake);
        expect(first.files).toEqual(["/tmp/a.md"]);
        expect((await readClipboardFiles(fake)).marker).toBe(first.marker);
        fake.formats[UriList] = "file:///tmp/b.md";
        const second = await readClipboardFiles(fake);
        expect(second.marker).not.toBe(first.marker);
        fake.text = "some text";
        expect((await readClipboardFiles(fake)).marker).not.toBe(second.marker);
    });

    it("tells the marker of a copy it made, so the window knows the clipboard is still that copy's", async () => {
        const fake = makeFake("linux", { "/home/dev/a.md": "file" });
        const answer = await copyFilesToClipboard(["/home/dev/a.md"], fake);
        const later = await readClipboardFiles(fake);
        expect(later.files).toEqual(["/home/dev/a.md"]);
        expect(later.marker).toBe(answer.marker);
        // another application copies other files: the marker is no longer the copy's
        fake.formats = { [UriList]: "file:///tmp/elsewhere.md" };
        const other = await readClipboardFiles(fake);
        expect(other.marker).not.toBe(answer.marker);
    });

    it("gives two copies of the same list two markers, and reads back the later one's while it holds", async () => {
        const fake = makeFake("linux", { "/home/dev/a.md": "file" });
        const first = await copyFilesToClipboard(["/home/dev/a.md"], fake);
        const second = await copyFilesToClipboard(["/home/dev/a.md"], fake);
        expect(first.result).toBe("copied");
        expect(second.result).toBe("copied");
        expect(second.marker).not.toBe(first.marker);
        const later = await readClipboardFiles(fake);
        expect(later.marker).toBe(second.marker);
        expect(later.marker).not.toBe(first.marker);
        expect((await readClipboardFiles(fake)).marker).toBe(later.marker);
    });

    it("counts a copy once however many writes it took to be accepted", async () => {
        const fake = makeFake("linux", { "/home/dev/a.md": "file" }, { failFirstWrite: true });
        const answer = await copyFilesToClipboard(["/home/dev/a.md"], fake);
        expect(answer.result).toBe("copied");
        expect(fake.written).toHaveLength(2);
        expect((await readClipboardFiles(fake)).marker).toBe(answer.marker);
        const second = await copyFilesToClipboard(["/home/dev/a.md"], fake);
        expect(second.marker).not.toBe(answer.marker);
        expect((await readClipboardFiles(fake)).marker).toBe(second.marker);
    });

    it("gives each of two copies asked at once its own marker, the later one's being what is read after", async () => {
        const fake = makeFake("linux", { "/home/dev/a.md": "file" });
        const [first, second] = await Promise.all([
            copyFilesToClipboard(["/home/dev/a.md"], fake),
            copyFilesToClipboard(["/home/dev/a.md"], fake),
        ]);
        expect(first.marker).not.toBe(second.marker);
        expect((await readClipboardFiles(fake)).marker).toBe(second.marker);
    });

    it("reads no number into a clipboard that nothing of this process wrote", async () => {
        const fake = makeFake("linux", { "/home/dev/a.md": "file" });
        fake.formats[UriList] = "file:///home/dev/a.md";
        const read = await readClipboardFiles(fake);
        const answer = await copyFilesToClipboard(["/home/dev/a.md"], fake);
        expect(read.marker).not.toContain("#");
        expect(answer.marker).toContain("#");
        expect(answer.marker).not.toBe(read.marker);
    });

    it("never gives the marker of a copy to a clipboard another application wrote, whatever it holds", async () => {
        const fake = makeFake("linux", { "/home/dev/a.md": "file" });
        const answer = await copyFilesToClipboard(["/home/dev/a.md"], fake);
        fake.formats = { [UriList]: "file:///tmp/elsewhere.md" };
        const other = await readClipboardFiles(fake);
        expect(other.marker).not.toBe(answer.marker);
        expect((await readClipboardFiles(fake)).marker).toBe(other.marker);
        const again = await copyFilesToClipboard(["/home/dev/a.md"], fake);
        expect(again.marker).not.toBe(answer.marker);
        expect(again.marker).not.toBe(other.marker);
    });

    it("answers no files, never an error, when the platform's read fails", async () => {
        const fake = makeFake("darwin");
        fake.readFormat = async () => {
            throw new Error("no clipboard");
        };
        const answer = await readClipboardFiles(fake);
        expect(answer.files).toEqual([]);
    });
});

describe("pathOfFileUrl", () => {
    it("decodes an address as a whole and refuses what is not a file of this computer", () => {
        expect(pathOfFileUrl("file:///tmp/a%20b.md")).toBe("/tmp/a b.md");
        expect(pathOfFileUrl("FILE:///tmp/x")).toBe("/tmp/x");
        for (const bad of [
            "",
            "/tmp/x",
            "https://x/tmp",
            "file://host/tmp/x",
            "file:///tmp/a%2Fb",
            "file:///tmp/a%00b",
        ]) {
            expect(pathOfFileUrl(bad), bad).toBeNull();
        }
    });
});

describe.runIf(IsPosix)("kindOfEntry", () => {
    const dir = mkdtempSync(join(tmpdir(), "mt2899-clip-"));
    afterAll(() => rmSync(dir, { recursive: true, force: true }));

    it("looks at the entry itself, never at the target of a link, and names a pipe special", async () => {
        writeFileSync(join(dir, "file.md"), "neutral content");
        mkdirSync(join(dir, "folder"));
        symlinkSync(join(dir, "folder"), join(dir, "link-to-folder"));
        symlinkSync(join(dir, "missing"), join(dir, "broken-link"));
        execFileSync("mkfifo", [join(dir, "pipe")]);
        expect(await kindOfEntry(join(dir, "file.md"))).toBe("file");
        expect(await kindOfEntry(join(dir, "folder"))).toBe("folder");
        expect(await kindOfEntry(join(dir, "link-to-folder"))).toBe("link");
        expect(await kindOfEntry(join(dir, "broken-link"))).toBe("link");
        expect(await kindOfEntry(join(dir, "pipe"))).toBe("special");
        expect(await kindOfEntry(join(dir, "missing"))).toBeNull();
    });
});
