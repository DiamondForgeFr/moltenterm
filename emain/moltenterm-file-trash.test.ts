// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// No test here touches the real trash or a folder of this computer outside its own temporary one: the system trash is a
// fake that records what it was handed, the files live in a temporary folder, and "home" is a folder made for the test.

import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { lstat, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import nodePath, { join } from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
    register: null as any,
    trashItem: vi.fn(async (_target: string) => {}),
}));
vi.mock("electron", () => ({
    ipcMain: {},
    shell: { trashItem: mocks.trashItem },
}));
vi.mock("./moltenterm-privileged-ipc", async (original) => ({
    ...(await original<typeof import("./moltenterm-privileged-ipc")>()),
    handleAppIpc: (...args: any[]) => mocks.register(...args),
}));

import { checkedTrashPath, FileTrashDeps, initFileTrashIpc, trashFile } from "./moltenterm-file-trash";
import { createPrivilegedIpc, IpcDeniedMessage } from "./moltenterm-privileged-ipc";

const IsPosix = process.platform !== "win32";

afterEach(() => vi.restoreAllMocks());

function makeDeps(overrides: Partial<FileTrashDeps> = {}): FileTrashDeps {
    return {
        path: nodePath.posix,
        platform: "linux",
        homeDir: () => "/home/sam",
        lstat: vi.fn(async (_target: string) => ({})),
        realpath: vi.fn(async (target: string) => target),
        trashItem: vi.fn(async (_target: string) => {}),
        ...overrides,
    };
}

function errorWithCode(code: string, message = code): Error {
    return Object.assign(new Error(message), { code });
}

describe("checkedTrashPath", () => {
    const deps = makeDeps();

    it("accepts an absolute path and cleans it, a trailing separator included", () => {
        expect(checkedTrashPath("/home/sam/atlas/notes.md", deps)).toBe("/home/sam/atlas/notes.md");
        expect(checkedTrashPath("/home/sam/atlas/", deps)).toBe("/home/sam/atlas");
        expect(checkedTrashPath("/home/sam//atlas/./notes.md", deps)).toBe("/home/sam/atlas/notes.md");
        expect(checkedTrashPath("/tmp/it's a file; $(x) `y`.txt", deps)).toBe("/tmp/it's a file; $(x) `y`.txt");
        expect(checkedTrashPath("/home/sam2/notes.md", deps)).toBe("/home/sam2/notes.md");
        expect(checkedTrashPath("/home/sam/..hidden/notes.md", deps)).toBe("/home/sam/..hidden/notes.md");
    });

    it("refuses what is not an absolute path", () => {
        for (const value of [undefined, null, 42, {}, ["/tmp/a.txt"], "", "a.txt", "./a.txt", "~other/a.txt", "~", "a\0b"]) {
            expect(checkedTrashPath(value, deps), String(value)).toBeNull();
        }
        expect(checkedTrashPath("/tmp/a\0.txt", deps)).toBeNull();
        expect(checkedTrashPath("/tmp/" + "a".repeat(5000), deps)).toBeNull();
    });

    it("refuses a path with a parent segment, whether or not it would stay inside", () => {
        for (const value of ["/home/sam/../sam/a.txt", "/home/sam/atlas/../notes.md", "/..", "/tmp/a/.."]) {
            expect(checkedTrashPath(value, deps), value).toBeNull();
        }
    });

    it("refuses a root, the home folder and a folder that holds it", () => {
        for (const value of ["/", "//", "/home/sam", "/home/sam/", "/home", "/home/sam/./"]) {
            expect(checkedTrashPath(value, deps), value).toBeNull();
        }
    });

    it("keeps the case of a path on a volume that is sensitive to it, and folds it on one that is not", () => {
        expect(checkedTrashPath("/home/Sam", makeDeps())).toBe("/home/Sam");
        expect(checkedTrashPath("/home/Sam", makeDeps({ platform: "darwin" }))).toBeNull();
    });

    it("applies the same rules to the paths of Windows", () => {
        const win = makeDeps({ path: nodePath.win32, platform: "win32", homeDir: () => "C:\\Users\\sam" });
        expect(checkedTrashPath("C:\\Users\\sam\\atlas\\notes.md", win)).toBe("C:\\Users\\sam\\atlas\\notes.md");
        expect(checkedTrashPath("C:/Users/sam/atlas/", win)).toBe("C:\\Users\\sam\\atlas");
        for (const value of [
            "C:\\",
            "C:\\Users",
            "c:\\users\\SAM",
            "C:\\Users\\sam",
            "C:\\Users\\sam\\..\\x.txt",
            "C:/Users/sam/../x.txt",
            "\\Users\\sam\\a.txt",
            "\\a.txt",
            "C:a.txt",
            "relative\\a.txt",
        ]) {
            expect(checkedTrashPath(value, win), value).toBeNull();
        }
    });
});

describe("trashFile", () => {
    it("hands the checked path to the trash and says it was trashed", async () => {
        const deps = makeDeps();
        expect(await trashFile("/home/sam/atlas/notes.md", deps)).toBe("trashed");
        expect(deps.trashItem).toHaveBeenCalledExactlyOnceWith("/home/sam/atlas/notes.md");
    });

    it("refuses a bad value before looking at the disk or the trash", async () => {
        const deps = makeDeps();
        for (const value of [undefined, "", "notes.md", "~", "~/", "~/atlas/../x", "/home/sam/atlas/../x", "/", "/home/sam", "/home", "/tmp/a\0b"]) {
            expect(await trashFile(value, deps), String(value)).toBe("invalid");
        }
        expect(deps.lstat).not.toHaveBeenCalled();
        expect(deps.trashItem).not.toHaveBeenCalled();
    });

    it("refuses a path that names the home folder through a link in its parent", async () => {
        const deps = makeDeps({
            realpath: vi.fn(async (target: string) => (target === "/mnt/alias" ? "/home" : target)),
        });
        expect(await trashFile("/mnt/alias/sam", deps)).toBe("invalid");
        expect(deps.trashItem).not.toHaveBeenCalled();
        expect(await trashFile("/mnt/alias/sam2", deps)).toBe("trashed");
    });

    it("answers missing for an entry that is not there, and trashes nothing", async () => {
        for (const code of ["ENOENT", "ENOTDIR"]) {
            const deps = makeDeps({
                lstat: vi.fn(async () => {
                    throw errorWithCode(code);
                }),
            });
            expect(await trashFile("/home/sam/atlas/gone.md", deps), code).toBe("missing");
            expect(deps.trashItem).not.toHaveBeenCalled();
        }
    });

    it("answers denied when the disk or the trash refuses by permission, and failed for any other refusal", async () => {
        vi.spyOn(console, "error").mockImplementation(() => {});
        const refusing = (e: Error) => makeDeps({ trashItem: vi.fn(async () => Promise.reject(e)) });
        expect(await trashFile("/home/sam/a.md", refusing(errorWithCode("EACCES")))).toBe("denied");
        expect(await trashFile("/home/sam/a.md", refusing(errorWithCode("EPERM")))).toBe("denied");
        expect(await trashFile("/home/sam/a.md", refusing(new Error("Operation not permitted")))).toBe("denied");
        expect(await trashFile("/home/sam/a.md", refusing(errorWithCode("ENOENT")))).toBe("missing");
        expect(await trashFile("/home/sam/a.md", refusing(new Error("the trash is full")))).toBe("failed");
        const lstatDenied = makeDeps({
            lstat: vi.fn(async () => {
                throw errorWithCode("EACCES");
            }),
        });
        expect(await trashFile("/home/sam/a.md", lstatDenied)).toBe("denied");
        expect(lstatDenied.trashItem).not.toHaveBeenCalled();
    });

    it("never answers trashed when the trash rejected", async () => {
        vi.spyOn(console, "error").mockImplementation(() => {});
        for (const reason of [errorWithCode("EACCES"), new Error("busy"), "a string", undefined, null, 42]) {
            const deps = makeDeps({ trashItem: vi.fn(async () => Promise.reject(reason)) });
            expect(await trashFile("/home/sam/a.md", deps)).not.toBe("trashed");
        }
    });
});

// The listing of this computer names an entry below the home folder "~/..." (wavebase.ReplaceHomeDir, #2899 review): the
// window hands that name to main as it got it, so main reads it against the home folder, then applies the same rules.
describe("the paths the listing gives of this computer (~/...)", () => {
    it("reads a leading ~/ as the home folder's path and trashes what it names", async () => {
        const deps = makeDeps();
        expect(checkedTrashPath("~/atlas/notes.md", deps)).toBe("/home/sam/atlas/notes.md");
        expect(await trashFile("~/atlas/notes.md", deps)).toBe("trashed");
        expect(deps.lstat).toHaveBeenCalledWith("/home/sam/atlas/notes.md");
        expect(deps.trashItem).toHaveBeenCalledExactlyOnceWith("/home/sam/atlas/notes.md");
    });

    it("reads the same on Windows", () => {
        const win = makeDeps({ path: nodePath.win32, platform: "win32", homeDir: () => "C:\\Users\\sam" });
        expect(checkedTrashPath("~\\atlas\\notes.md", win)).toBe("C:\\Users\\sam\\atlas\\notes.md");
        expect(checkedTrashPath("~/atlas/notes.md", win)).toBe("C:\\Users\\sam\\atlas\\notes.md");
    });

    it("keeps every rule for the path it expands to: the home folder alone, a parent segment, a name that is not the user's", async () => {
        const deps = makeDeps();
        for (const value of ["~", "~/", "~/.", "~/atlas/..", "~/../sam2/a.md", "~/atlas/../../etc/a", "~sam/a.md", "~~/a.md"]) {
            expect(checkedTrashPath(value, deps), value).toBeNull();
            expect(await trashFile(value, deps), value).toBe("invalid");
        }
        expect(deps.lstat).not.toHaveBeenCalled();
        expect(deps.trashItem).not.toHaveBeenCalled();
    });

    it("never turns ~/... into a path of the root when the home folder is not known", async () => {
        const deps = makeDeps({ homeDir: () => "" });
        expect(checkedTrashPath("~/a.md", deps)).toBeNull();
        expect(await trashFile("~/a.md", deps)).toBe("invalid");
        expect(deps.trashItem).not.toHaveBeenCalled();
    });

    it("answers missing for a ~/ entry that is not there, and trashes nothing", async () => {
        const deps = makeDeps({
            lstat: vi.fn(async () => {
                throw errorWithCode("ENOENT");
            }),
        });
        expect(await trashFile("~/atlas/gone.md", deps)).toBe("missing");
        expect(deps.trashItem).not.toHaveBeenCalled();
    });
});

// A folder has other names than the one the home folder is written with, and trashing any of them takes the home folder
// with it (#2899 review): by name where a name is enough, and by what the entry is on its volume where it is not.
describe("another name for the home folder or a folder above it", () => {
    it("takes the other Unicode form of an accent for the same name on macOS, and not on a volume that tells them apart", async () => {
        const mac = makeDeps({ platform: "darwin", homeDir: () => "/Users/jos\u00e9" });
        expect(checkedTrashPath("/Users/jose\u0301", mac)).toBeNull();
        expect(await trashFile("/Users/jose\u0301", mac)).toBe("invalid");
        expect(await trashFile("/Users/jose\u0301/atlas/a.md", mac)).toBe("trashed");
        const linux = makeDeps({ homeDir: () => "/home/jos\u00e9" });
        expect(checkedTrashPath("/home/jose\u0301", linux)).toBe("/home/jose\u0301");
    });

    it("refuses on Windows a trailing dot or space, a device prefix and a short name of the home folder", async () => {
        const home = "C:\\Users\\samantha";
        const ids: Record<string, string> = { [home]: "7:100", "C:\\Users": "7:50", "C:\\": "7:2", "C:\\Users\\SAMANT~1": "7:100" };
        const win = makeDeps({
            path: nodePath.win32,
            platform: "win32",
            homeDir: () => home,
            lstat: vi.fn(async (target: string) => {
                const id = ids[target] ?? "7:900";
                const [dev, ino] = id.split(":").map(Number);
                return { dev, ino };
            }),
        });
        for (const alias of ["C:\\Users\\samantha.", "C:\\Users\\samantha ", "\\\\?\\C:\\Users\\samantha", "\\\\.\\C:\\Users\\samantha", "C:\\Users\\samantha\\atlas."]) {
            expect(checkedTrashPath(alias, win), alias).toBeNull();
            expect(await trashFile(alias, win), alias).toBe("invalid");
        }
        expect(await trashFile("C:\\Users\\SAMANT~1", win)).toBe("invalid");
        expect(win.trashItem).not.toHaveBeenCalled();
        expect(await trashFile("C:\\Users\\samantha\\atlas\\notes.md", win)).toBe("trashed");
    });

    describe("compared by device and inode", () => {
        // The volume the paths are on: a path that is not listed is another entry of it.
        function volume(table: Record<string, string>, overrides: Partial<FileTrashDeps> = {}): FileTrashDeps {
            return makeDeps({
                lstat: vi.fn(async (target: string) => {
                    const [dev, ino] = (table[target] ?? "1:900").split(":");
                    return { dev: Number(dev), ino: Number(ino) };
                }),
                ...overrides,
            });
        }
        const Table = { "/home/sam": "1:100", "/home": "1:50", "/": "1:2" };

        it("refuses a path that is the home folder under another name", async () => {
            const deps = volume({ ...Table, "/mnt/bind-of-home": "1:100" });
            expect(checkedTrashPath("/mnt/bind-of-home", deps)).toBe("/mnt/bind-of-home");
            expect(await trashFile("/mnt/bind-of-home", deps)).toBe("invalid");
            expect(deps.trashItem).not.toHaveBeenCalled();
        });

        it("refuses a path that is a folder above the home folder under another name", async () => {
            const deps = volume({ ...Table, "/mnt/bind-of-parent": "1:50" });
            expect(await trashFile("/mnt/bind-of-parent", deps)).toBe("invalid");
            expect(deps.trashItem).not.toHaveBeenCalled();
        });

        it("compares the real place of the home folder too, and the folders above it", async () => {
            const deps = volume(
                { ...Table, "/data/sam": "1:300", "/data": "1:60", "/mnt/second-name-of-data": "1:60" },
                { realpath: vi.fn(async (target: string) => (target === "/home/sam" ? "/data/sam" : target)) }
            );
            expect(await trashFile("/mnt/second-name-of-data", deps)).toBe("invalid");
            expect(deps.trashItem).not.toHaveBeenCalled();
        });

        it("trashes an entry that is none of them, on the same volume or another one", async () => {
            const deps = volume({ ...Table, "/mnt/other-device": "2:100", "/mnt/plain": "1:900" });
            expect(await trashFile("/mnt/plain", deps)).toBe("trashed");
            expect(await trashFile("/mnt/other-device", deps)).toBe("trashed");
            expect(deps.trashItem).toHaveBeenCalledTimes(2);
        });

        it("compares nothing on a volume that gives no inode or a zero one", async () => {
            const noInode = makeDeps({ lstat: vi.fn(async () => ({ dev: 1, ino: 0 })) });
            expect(await trashFile("/home/sam/atlas/a.md", noInode)).toBe("trashed");
            const bare = makeDeps({ lstat: vi.fn(async () => ({})) });
            expect(await trashFile("/home/sam/atlas/a.md", bare)).toBe("trashed");
        });

        it("still trashes when a folder above the home folder cannot be looked at", async () => {
            const deps = makeDeps({
                lstat: vi.fn(async (target: string) => {
                    if (target === "/home") {
                        throw errorWithCode("EACCES");
                    }
                    return { dev: 1, ino: { "/home/sam": 100, "/": 2 }[target] ?? 900 };
                }),
            });
            expect(await trashFile("/home/sam/atlas/a.md", deps)).toBe("trashed");
        });
    });
});

describe("the module deletes nothing by itself", () => {
    const source = readFileSync(join(__dirname, "moltenterm-file-trash.ts"), "utf8")
        .split("\n")
        .filter((line) => !line.trim().startsWith("//"))
        .join("\n");

    it("has no call that removes, renames or truncates a file, and imports no process or write API", () => {
        for (const word of ["unlink", "rmdir", "rmSync", "rename", "truncate", "writeFile", "child_process", "execFile", "spawn"]) {
            expect(source, word).not.toContain(word);
        }
        expect(source).not.toMatch(/\bfs\.[a-z]*(rm|remove|unlink)/i);
        expect(source).not.toMatch(/\brm\(/);
    });
});

describe.runIf(IsPosix)("trashFile on a temporary folder", () => {
    const base = mkdtempSync(join(tmpdir(), "mt2899-trash-"));
    const home = join(base, "home");
    mkdirSync(home);
    afterAll(() => rmSync(base, { recursive: true, force: true }));

    function diskDeps(overrides: Partial<FileTrashDeps> = {}): FileTrashDeps {
        return makeDeps({
            path: nodePath,
            platform: process.platform,
            homeDir: () => home,
            lstat,
            realpath,
            ...overrides,
        });
    }

    it("hands a link over as the link, never as its target, and leaves the target as it was", async () => {
        const folder = join(base, "target-folder");
        mkdirSync(folder);
        writeFileSync(join(folder, "kept.md"), "neutral content");
        const link = join(base, "link-to-folder");
        symlinkSync(folder, link);
        const deps = diskDeps();
        expect(await trashFile(link + "/", deps)).toBe("trashed");
        expect(deps.trashItem).toHaveBeenCalledExactlyOnceWith(link);
        expect(lstatSync(link).isSymbolicLink()).toBe(true);
        expect(readdirSync(folder)).toEqual(["kept.md"]);
    });

    it("takes a link whose target is missing, which a path that follows links would call missing", async () => {
        const broken = join(base, "broken-link");
        symlinkSync(join(base, "not-there"), broken);
        const deps = diskDeps();
        expect(await trashFile(broken, deps)).toBe("trashed");
        expect(deps.trashItem).toHaveBeenCalledExactlyOnceWith(broken);
    });

    it("leaves a file where it is when the trash refuses it, whatever the reason", async () => {
        vi.spyOn(console, "error").mockImplementation(() => {});
        const file = join(base, "kept-by-refusal.md");
        writeFileSync(file, "neutral content");
        for (const reason of [errorWithCode("EACCES"), new Error("the trash is full"), errorWithCode("ENOENT")]) {
            const deps = diskDeps({ trashItem: vi.fn(async () => Promise.reject(reason)) });
            expect(await trashFile(file, deps)).not.toBe("trashed");
            expect(existsSync(file)).toBe(true);
            expect(readFileSync(file, "utf8")).toBe("neutral content");
        }
    });

    it("answers missing for a path that is not there", async () => {
        const deps = diskDeps();
        expect(await trashFile(join(base, "no-such-entry.md"), deps)).toBe("missing");
        expect(deps.trashItem).not.toHaveBeenCalled();
    });

    it("never trashes the folder it treats as home, nor the one that holds it", async () => {
        const deps = diskDeps();
        expect(await trashFile(home, deps)).toBe("invalid");
        expect(await trashFile(base, deps)).toBe("invalid");
        expect(deps.trashItem).not.toHaveBeenCalled();
        const inside = join(home, "atlas");
        mkdirSync(inside);
        expect(await trashFile(inside, deps)).toBe("trashed");
    });

    it("never trashes the home folder through a link that leads to it", async () => {
        const alias = join(base, "alias-of-base");
        symlinkSync(base, alias);
        const deps = diskDeps();
        expect(await trashFile(join(alias, "home"), deps)).toBe("invalid");
        expect(deps.trashItem).not.toHaveBeenCalled();
    });
});

describe("the moltenterm-trash-item channel", () => {
    const frame = {};
    const host = { mainFrame: frame };
    const handlers = new Map<string, (...args: any[]) => any>();

    beforeEach(() => {
        handlers.clear();
        mocks.trashItem.mockClear();
        const ipc = createPrivilegedIpc(
            { on: () => {}, removeListener: () => {}, handle: (channel: string, handler: any) => handlers.set(channel, handler) } as any,
            (event) => event.sender === host && event.senderFrame === frame
        );
        mocks.register = ipc.handleApp;
        initFileTrashIpc();
    });

    it("is registered once, as an application channel", () => {
        expect([...handlers.keys()]).toEqual(["moltenterm-trash-item"]);
    });

    it("refuses a page, a webview or a subframe, and trashes nothing", async () => {
        const handler = handlers.get("moltenterm-trash-item");
        await expect(
            Promise.resolve().then(() => handler({ sender: {}, senderFrame: frame }, "/tmp/mt2899-sample.md"))
        ).rejects.toThrow(IpcDeniedMessage);
        await expect(
            Promise.resolve().then(() => handler({ sender: host, senderFrame: {} }, "/tmp/mt2899-sample.md"))
        ).rejects.toThrow(IpcDeniedMessage);
        expect(mocks.trashItem).not.toHaveBeenCalled();
    });

    it("answers the application window, and validates what it is given", async () => {
        const handler = handlers.get("moltenterm-trash-item");
        const event = { sender: host, senderFrame: frame };
        const dir = mkdtempSync(join(tmpdir(), "mt2899-ipc-"));
        try {
            const file = join(dir, "sample.md");
            writeFileSync(file, "neutral content");
            expect(await handler(event, "relative.md")).toBe("invalid");
            expect(await handler(event, dir + "/../x.md")).toBe("invalid");
            expect(await handler(event, "/")).toBe("invalid");
            expect(await handler(event, undefined)).toBe("invalid");
            expect(mocks.trashItem).not.toHaveBeenCalled();
            expect(await handler(event, file)).toBe("trashed");
            expect(mocks.trashItem).toHaveBeenCalledExactlyOnceWith(file);
            expect(existsSync(file)).toBe(true);
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    });
});
