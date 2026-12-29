// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Copy paths (FR-FILE-006 AC-10, TC-FILE-006): the text that reaches the clipboard, on synthetic paths.

import { formatRemoteUri } from "@/util/waveutil";
import { describe, expect, it } from "vitest";
import { pathsText, pathText } from "./copy-paths";
import { copyPaths, CopyPathsAction, SelectionActions } from "./selection-actions";

const Local = ["/work/demo/alpha.txt", "/work/demo/bravo", "/work/demo/charlie.md"];

describe("the text of the paths", () => {
    it("is one absolute path per line, in the order given, with nothing after the last", () => {
        const text = pathsText(Local, "");
        expect(text).toBe("/work/demo/alpha.txt\n/work/demo/bravo\n/work/demo/charlie.md");
        expect(text.endsWith("\n")).toBe(false);
        expect(text.split("\n")).toEqual(Local);
    });

    it("is the same for the names of this computer", () => {
        for (const conn of [undefined, null, "", "local", "local:main"]) {
            expect(pathsText(Local, conn)).toBe(Local.join("\n"));
        }
    });

    it("writes an entry of another computer as the address the panel shows, one per line", () => {
        const text = pathsText(Local, "devbox");
        expect(text.split("\n")).toEqual(Local.map((p) => formatRemoteUri(p, "devbox")));
        expect(text.split("\n")[0].startsWith("wsh://devbox/")).toBe(true);
    });

    it("drops the separator a folder came with, but not the root's", () => {
        expect(pathText("/work/demo/sub/", "")).toBe("/work/demo/sub");
        expect(pathText("/work/demo/sub//", "")).toBe("/work/demo/sub");
        expect(pathText("/", "")).toBe("/");
        expect(pathText("/work/demo/sub/", "devbox")).toBe(formatRemoteUri("/work/demo/sub", "devbox"));
    });

    it("gives a row of a flat result list its own full path, whatever folder it comes from", () => {
        const flat = ["/work/demo/src/a/one.ts", "/work/demo/docs/two.md", "/work/demo/three.txt"];
        expect(pathsText(flat, "")).toBe(flat.join("\n"));
    });

    it("keeps a name with a space, a quote or an accent as it is", () => {
        const odd = ["/work/demo/my file.txt", "/work/demo/it's.md", "/work/demo/résumé.pdf"];
        expect(pathsText(odd, "")).toBe(odd.join("\n"));
    });

    it("is empty for no path", () => {
        expect(pathsText([], "")).toBe("");
    });
});

// #2899 review (item 1): the listing of this computer names an entry below the home folder "~/...", which means nothing in
// a chat, a terminal or a mail. The text gets the home folder's own path; a connection's "~" is left as it is.
describe("the paths of the listing below the home folder", () => {
    const Home = "/Users/sam";
    const Listed = ["~/work/demo/alpha.txt", "~/notes", "/opt/shared/readme.md"];

    it("are written with the home folder's own path, the others as they are", () => {
        expect(pathsText(Listed, "", Home)).toBe("/Users/sam/work/demo/alpha.txt\n/Users/sam/notes\n/opt/shared/readme.md");
        expect(pathText("~", "", Home)).toBe("/Users/sam");
    });

    it("are the same for every name of this computer, and take the separator of the folder off", () => {
        for (const conn of [undefined, null, "", "local", "local:main"]) {
            expect(pathText("~/work/demo/", conn, Home), String(conn)).toBe("/Users/sam/work/demo");
        }
    });

    it("do not double the separator of a home folder written with one, nor a Windows one's", () => {
        expect(pathText("~/notes", "", "/Users/sam/")).toBe("/Users/sam/notes");
        expect(pathText("~/notes", "", "C:\\Users\\sam")).toBe("C:\\Users\\sam/notes");
    });

    it("are left as the listing wrote them when the home folder cannot be read", () => {
        expect(pathText("~/notes", "", "")).toBe("~/notes");
    });

    it("only read the beginning of a path: another user's folder and a name with a tilde stay", () => {
        expect(pathText("~other/notes", "", Home)).toBe("~other/notes");
        expect(pathText("/work/~/notes", "", Home)).toBe("/work/~/notes");
        expect(pathText("/work/demo/a~b.txt", "", Home)).toBe("/work/demo/a~b.txt");
    });

    it("stay with the connection's own '~' on a connection, which has its own home", () => {
        expect(pathText("~/work/demo/alpha.txt", "devbox", Home)).toBe(formatRemoteUri("~/work/demo/alpha.txt", "devbox"));
        expect(pathsText(["~/a", "~/b"], "devbox", Home).split("\n")).toEqual([
            formatRemoteUri("~/a", "devbox"),
            formatRemoteUri("~/b", "devbox"),
        ]);
    });

    it("reach the clipboard as absolute paths through the action", async () => {
        const written: string[] = [];
        await copyPaths(
            { paths: Listed, conn: "" },
            async (text) => void written.push(text),
            Home
        );
        expect(written).toEqual(["/Users/sam/work/demo/alpha.txt\n/Users/sam/notes\n/opt/shared/readme.md"]);
    });
});

describe("the action", () => {
    it("writes the text once and answers true", async () => {
        const written: string[] = [];
        const ok = await copyPaths({ paths: Local, conn: "" }, async (text) => void written.push(text));
        expect(ok).toBe(true);
        expect(written).toEqual([Local.join("\n")]);
    });

    it("writes nothing and answers false for an empty selection", async () => {
        const written: string[] = [];
        const ok = await copyPaths({ paths: [], conn: "" }, async (text) => void written.push(text));
        expect(ok).toBe(false);
        expect(written).toEqual([]);
    });

    it("lets a refused write reach the caller, which says so", async () => {
        await expect(copyPaths({ paths: Local, conn: "" }, () => Promise.reject(new Error("denied")))).rejects.toThrow(
            "denied"
        );
    });

    it("is declared in the bar's list with its words, and no declared action is inert", () => {
        expect(SelectionActions.map((action) => action.id)).toEqual(["trash", "copy", "copy-paths", "give"]);
        expect(SelectionActions).toContain(CopyPathsAction);
        expect(CopyPathsAction).toMatchObject({
            id: "copy-paths",
            labelKey: "fileSelect.copyPaths",
            tipKey: "fileSelect.copyPathsTip",
            doneKey: "fileSelect.copied",
        });
        expect(typeof CopyPathsAction.run).toBe("function");
    });
});
