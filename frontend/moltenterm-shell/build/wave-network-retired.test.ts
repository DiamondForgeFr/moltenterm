// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// MoltenTerm is a soft fork of Wave Terminal, and no part of the app reaches Wave's servers or shows Wave's pages
// (#2827, PRIVACY.md). The cloud addresses are deleted (pkg/wcloud), usage telemetry cannot be enabled, and the Wave
// views, modals and links that pointed at waveterm.dev are gone. This guard reads the sources and fails when an address
// of that host comes back in code: a string, a JSX text or attribute, a Go string or a configuration value. Tests,
// comments, UPSTREAM.md and docs/ (Wave's documentation, not shipped) may still name it, and so does Taskfile.yml's
// release tooling (Wave's S3 tasks, run by hand, never part of a build: only the extensions below are read).
//
// The scan runs while the file is collected (collection has no timeout, AGENTS.md "Whole-tree scans"), and the tests
// assert on its result.

import { makeViewModel } from "@/app/block/blockregistry";
import { getModalComponent } from "@/app/modals/modalregistry";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { extname, join, resolve } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const Root = resolve(__dirname, "../../..");
const WaveHost = /waveterm\.dev/i;

// The code of the app and of its build: every directory that holds a source file, and the files at the root.
const ScannedDirs = ["frontend", "emain", "cmd", "pkg", "tsunami", "schema", "scripts", "db", "public", ".github"];
const ScriptKinds: Record<string, ts.ScriptKind> = {
    ".ts": ts.ScriptKind.TS,
    ".tsx": ts.ScriptKind.TSX,
    ".js": ts.ScriptKind.JS,
    ".jsx": ts.ScriptKind.JSX,
    ".mjs": ts.ScriptKind.JS,
    ".cjs": ts.ScriptKind.JS,
};
const GoExt = ".go";
const DataExts = new Set([".json", ".yml", ".yaml", ".html", ".css", ".scss", ".sh", ".plist", ".toml"]);
const NotCode = /(?:\.(?:test|spec)\.[cm]?[jt]sx?$)|(?:_test\.go$)|(?:-fixture\.[jt]sx?$)|(?:^|\/)(?:node_modules|dist|testdata)\//;

// A fixture the app never loads, with the reason it may name the host. A stale entry fails.
const Allowed: Record<string, string> = {
    "frontend/preview/previews/widgets.preview.tsx":
        "the preview server's mock of the default widgets (a web widget on a fixed address): a dev tool the app never loads",
};

type Hit = { file: string; line: number };

function isCodeFile(rel: string): boolean {
    const ext = extname(rel);
    return (ext in ScriptKinds || ext === GoExt || DataExts.has(ext)) && !NotCode.test(rel);
}

// What a node shows or sends: a string, a template part or a JSX text. A comment is trivia, never a node.
function textOf(node: ts.Node): string | undefined {
    if (
        ts.isStringLiteral(node) ||
        ts.isNoSubstitutionTemplateLiteral(node) ||
        ts.isTemplateHead(node) ||
        ts.isTemplateMiddle(node) ||
        ts.isTemplateTail(node) ||
        ts.isJsxText(node)
    ) {
        return node.text;
    }
    return undefined;
}

function scriptHits(file: string, text: string): Hit[] {
    const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ScriptKinds[extname(file)]);
    const hits: Hit[] = [];
    const visit = (node: ts.Node) => {
        const shown = textOf(node);
        if (shown != null && WaveHost.test(shown)) {
            hits.push({ file, line: source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1 });
        }
        ts.forEachChild(node, visit);
    };
    visit(source);
    return hits;
}

// The Go source with its comments blanked and its strings kept, line breaks included.
function goCodeOf(text: string): string {
    let out = "";
    let i = 0;
    const quoted = (end: string, escapes: boolean) => {
        out += text[i++];
        while (i < text.length && text[i] !== end) {
            if (escapes && text[i] === "\\" && i + 1 < text.length) {
                out += text[i++];
            }
            out += text[i++];
        }
        out += text[i++] ?? "";
    };
    while (i < text.length) {
        const two = text.slice(i, i + 2);
        if (two === "//") {
            while (i < text.length && text[i] !== "\n") {
                i++;
            }
        } else if (two === "/*") {
            i += 2;
            while (i < text.length && text.slice(i, i + 2) !== "*/") {
                out += text[i] === "\n" ? "\n" : "";
                i++;
            }
            i += 2;
        } else if (text[i] === '"') {
            quoted('"', true);
        } else if (text[i] === "`") {
            quoted("`", false);
        } else if (text[i] === "'") {
            quoted("'", true);
        } else {
            out += text[i++];
        }
    }
    return out;
}

function linesHits(file: string, code: string): Hit[] {
    return code
        .split("\n")
        .flatMap((line, index) => (WaveHost.test(line) ? [{ file, line: index + 1 }] : []));
}

const CommentLine = /^\s*(?:#|\/\/|\*|\/\*|<!--)/;

function hitsIn(file: string, text: string): Hit[] {
    if (!WaveHost.test(text)) {
        return [];
    }
    const ext = extname(file);
    if (ext in ScriptKinds) {
        return scriptHits(file, text);
    }
    if (ext === GoExt) {
        return linesHits(file, goCodeOf(text));
    }
    return linesHits(
        file,
        text
            .split("\n")
            .map((line) => (CommentLine.test(line) ? "" : line))
            .join("\n")
    );
}

function codeFiles(): string[] {
    const found: string[] = [];
    for (const dir of ScannedDirs) {
        if (!existsSync(join(Root, dir))) {
            continue;
        }
        for (const rel of readdirSync(join(Root, dir), { recursive: true }).map(String)) {
            const path = `${dir}/${rel.split("\\").join("/")}`;
            if (isCodeFile(path)) {
                found.push(path);
            }
        }
    }
    for (const name of readdirSync(Root)) {
        if (isCodeFile(name) && !/^package-lock\.json$/.test(name) && !/^Taskfile\./.test(name)) {
            found.push(name);
        }
    }
    return found.sort();
}

// Read while the file is collected.
const Files = codeFiles();
const Mentions: string[] = [];
const AllHits: Hit[] = [];
for (const file of Files) {
    const text = readFileSync(join(Root, file), "utf8");
    if (WaveHost.test(text)) {
        Mentions.push(file);
        AllHits.push(...hitsIn(file, text));
    }
}
const Unallowed = AllHits.filter((hit) => !(hit.file in Allowed));

describe("no address of Wave's servers or site in the code (#2827)", () => {
    it("reads the code of the app, Electron main, the backend and the build", () => {
        expect(Files.length).toBeGreaterThan(1000);
        expect(Files).toContain("pkg/wcloud/wcloud.go");
        expect(Files).toContain("frontend/app/block/blockregistry.ts");
        expect(Files).toContain("electron-builder.config.cjs");
        expect(Files).toContain(".github/workflows/ci.yml");
    });

    it("sees the comments that still name the host, and finds no address in them", () => {
        const hitFiles = AllHits.map((hit) => hit.file);
        for (const file of ["frontend/app/block/blockregistry.ts", "frontend/app/workspace/widgets.tsx"]) {
            expect(Mentions, file).toContain(file);
            expect(hitFiles, file).not.toContain(file);
        }
    });

    it("finds none in a string, a JSX text or attribute, a Go string or a configuration value", () => {
        expect(
            Unallowed.map((hit) => `${hit.file}:${hit.line}`),
            "an address of waveterm.dev reaches a user or a network: remove it, or point it at a MoltenTerm page"
        ).toEqual([]);
    });

    it("keeps an exception only while the file still needs it", () => {
        for (const file of Object.keys(Allowed)) {
            expect(AllHits.some((hit) => hit.file === file), `${file}: ${Allowed[file]}`).toBe(true);
        }
    });
});

describe("the guard tells an address from a comment", () => {
    const hit = (file: string, text: string) => hitsIn(file, text).map((h) => h.line);

    it("sees a string, a template, a JSX attribute and a JSX text", () => {
        expect(hit("a.ts", 'open("https://docs.waveterm.dev/x");')).toEqual([1]);
        expect(hit("a.ts", "const a = 1;\nconst u = `https://${h}.waveterm.dev/x`;")).toEqual([2]);
        expect(hit("a.tsx", 'const a = <a href="https://waveterm.dev/privacy">x</a>;')).toEqual([1]);
        expect(hit("a.tsx", "const a = <a>https://docs.waveterm.dev</a>;")).toEqual([1]);
        expect(hit("a.cjs", 'module.exports = { homepage: "https://www.waveterm.dev" };')).toEqual([1]);
    });

    it("leaves a line comment, a block comment and a JSX comment", () => {
        expect(hit("a.ts", "// docs.waveterm.dev\n/* docs.waveterm.dev */\nconst a = 1;")).toEqual([]);
        expect(hit("a.tsx", "const a = <div>{/* docs.waveterm.dev */}</div>;")).toEqual([]);
    });

    it("sees a Go string, a raw string and an address after code, and leaves a Go comment", () => {
        expect(hit("a.go", 'const E = "https://api.waveterm.dev/central"')).toEqual([1]);
        expect(hit("a.go", "// x\nconst E = `https://waveterm.dev`")).toEqual([2]);
        expect(hit("a.go", 'x := "a" // https://waveterm.dev\ny := "https://waveterm.dev"')).toEqual([2]);
        expect(hit("a.go", "// https://waveterm.dev\n/* docs.waveterm.dev\n*/\nvar a = 1")).toEqual([]);
        expect(hit("a.go", 'var a = "a//b" + "https://waveterm.dev"')).toEqual([1]);
    });

    it("sees a configuration value and leaves a commented line", () => {
        expect(hit("a.json", '{\n  "url": "https://waveterm.dev"\n}')).toEqual([2]);
        expect(hit("a.yml", "# https://waveterm.dev\nurl: https://waveterm.dev")).toEqual([2]);
    });
});

describe("the Wave views and modals that linked to waveterm.dev are not reachable", () => {
    it("opens no Wave upgrade onboarding modal", () => {
        expect(getModalComponent("UpgradeOnboardingModal")).toBeUndefined();
        expect(getModalComponent("UpgradeOnboardingPatch")).toBeUndefined();
        expect(existsSync(join(Root, "frontend/app/onboarding/onboarding-upgrade.tsx"))).toBe(false);
    });

    it("opens a tips block as MoltenTerm's own page, never Wave's quick tips", () => {
        const tips = makeViewModel("block-1", "tips", null, null, null);
        expect(tips.constructor.name).toBe("TipsViewModel");
        expect(existsSync(join(Root, "frontend/app/element/quicktips.tsx"))).toBe(false);
    });
});

describe("PRIVACY.md tells what the app does about Wave and about Markdown images (#2827)", () => {
    const privacy = readFileSync(join(Root, "PRIVACY.md"), "utf8");

    it("says that no server of Wave Terminal is contacted", () => {
        expect(privacy).toMatch(/Wave Terminal/);
        expect(privacy).toMatch(/none of Wave/);
    });

    it("says that a Markdown file or an answer requests no image or other web resource on its own", () => {
        expect(privacy).toMatch(/^## Markdown and answers$/m);
        expect(privacy).toMatch(/remote image/);
    });
});
