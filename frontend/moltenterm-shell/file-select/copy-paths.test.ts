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
        expect(SelectionActions.map((action) => action.id)).toEqual(["trash", "copy-paths"]);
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
