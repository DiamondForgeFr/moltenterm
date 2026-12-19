// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The security surface of the Materials viewer (FR-MAT-019, #3004), read from its sources: a material is data, whoever
// wrote it, so what the viewer draws reaches neither the network nor the app. The backend's half (the page's policy, the
// capability's kind and MIME checks) is in pkg/web/preview_capability_test.go; Electron main's half (the frames it lets
// load a capability) is in emain/moltenterm-app-navigation.test.ts. The sources are read while the file is collected
// (AGENTS.md, "Whole-tree scans in vitest").

import { readFileSync } from "fs";
import { join, resolve } from "path";
import { describe, expect, it } from "vitest";
import { PreviewFrameNames } from "../../../emain/moltenterm-app-auth-policy";

const Library = resolve(__dirname);
const ViewerFiles = [
    "materials-viewer.tsx",
    "materials-viewer-stages.tsx",
    "materials-viewer-markdown.tsx",
    "materials-viewer-model.ts",
    "materials-viewer-hooks.ts",
    "materials-viewer-seam.ts",
    "materials-viewer-info.tsx",
    "materials-viewer-tags.tsx",
];

const Sources: Record<string, string> = Object.fromEntries(
    ViewerFiles.map((file) => [file, readFileSync(join(Library, file), "utf8")])
);

// A comment may name what the code never does; only the code is read.
function code(source: string): string {
    return source
        .split("\n")
        .filter((line) => !/^\s*(\/\/|\/\*|\*)/.test(line))
        .join("\n");
}

const Code: Record<string, string> = Object.fromEntries(
    Object.entries(Sources).map(([file, text]) => [file, code(text)])
);

describe("a page of a material runs in a sandboxed frame that reaches nothing", () => {
    const stages = Code["materials-viewer-stages.tsx"];

    it("allows scripts and nothing else: no same origin, no top navigation, no popup, no form", () => {
        const sandboxes = [...stages.matchAll(/sandbox="([^"]*)"/g)].map((m) => m[1]);
        expect(sandboxes).toEqual(["allow-scripts"]);
        for (const file of ViewerFiles) {
            expect(Code[file], file).not.toMatch(
                /allow-same-origin|allow-top-navigation|allow-popups|allow-forms|allow-modals/
            );
        }
    });

    it("sends no referrer", () => {
        const frames = stages.match(/<iframe[\s\S]*?\/>/g) ?? [];
        expect(frames).toHaveLength(2);
        for (const frame of frames) {
            expect(frame).toContain('referrerPolicy="no-referrer"');
        }
    });

    it("names its frames as Electron main lets them load a capability", () => {
        const names = [...stages.matchAll(/<iframe[\s\S]*?name="([^"]+)"/g)].map((m) => m[1]);
        expect(names.sort()).toEqual([...PreviewFrameNames].sort());
    });

    it("loads a page from a one-resource capability, never from the file's own address", () => {
        expect(stages).toMatch(/usePreviewResource\(path, "page"\)/);
        expect(stages).toMatch(/usePreviewResource\(path, "pdf"\)/);
        const page = stages.slice(stages.indexOf("function PageStage"), stages.indexOf("function PdfStage"));
        expect(page).not.toContain("logoUrl");
    });
});

describe("what the viewer draws is data, never code", () => {
    it.each(ViewerFiles)("%s writes no markup, runs no code and opens nothing", (file) => {
        expect(Code[file]).not.toMatch(
            /dangerouslySetInnerHTML|\.innerHTML|\.outerHTML|insertAdjacentHTML|document\.write|\beval\(|new Function\(|window\.open\(/
        );
    });

    it.each(ViewerFiles)("%s opens no other channel than the backend's own routes", (file) => {
        expect(Code[file]).not.toMatch(/XMLHttpRequest|new WebSocket|EventSource|navigator\.sendBeacon/);
    });

    it("reads a file only through the app's authenticated fetch, with no redirect followed", () => {
        const hooks = Code["materials-viewer-hooks.ts"];
        expect(hooks).toContain('import { fetch } from "@/util/fetchutil";');
        expect(hooks).toMatch(/redirect: "error"/);
        for (const file of ViewerFiles.filter((f) => f !== "materials-viewer-hooks.ts")) {
            expect(Code[file], file).not.toMatch(/(?<![\w.])fetch\(/);
        }
    });

    it("keeps Markdown to a short list of elements, with raw HTML shown as text", () => {
        const markdown = Code["materials-viewer-markdown.tsx"];
        expect(markdown).not.toMatch(/rehype|rehypeRaw|skipHtml={false}/);
        expect(markdown).toContain("allowedElements={MaterialMarkdownElements}");
        expect(markdown).toContain("unwrapDisallowed");
        expect(markdown).toContain("htmlAsText");
    });

    it("never reads a file that may hold a secret, whatever its kind says", () => {
        const model = Code["materials-viewer-model.ts"];
        expect(model).toMatch(/m\.copy === "secret" \|\| isSensitiveFile\(path\)/);
    });
});
