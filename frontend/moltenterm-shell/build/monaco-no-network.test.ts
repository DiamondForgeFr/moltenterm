// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The code editor fetches nothing on its own (#2823, PRIVACY.md "Editor"). Given a request service, Monaco's JSON worker
// follows the `$schema` address of every file that is opened, and the remote schema's descriptions then reach the
// DOMPurify 3.2.7 that Monaco vendors, which the app's override does not cover (security/UPGRADES.md). Two things keep it
// shut: nothing turns `enableSchemaRequest` on (a Wave sync cannot do it silently), and the schemas the app registers
// itself stay inline, so they validate without a single request.

import { MonacoSchemas } from "@/app/monaco/schemaendpoints";
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { getLanguageService } from "monaco-editor/esm/external/vscode-json-languageservice/lib/esm/jsonLanguageService.js";
import { TextDocument } from "monaco-editor/esm/external/vscode-languageserver-textdocument/lib/esm/main.js";
import { describe, expect, it } from "vitest";

const Root = resolve(__dirname, "../../..");
const MonacoEnv = "frontend/app/monaco/monaco-env.ts";
const SourceFile = /\.(c|m)?[jt]sx?$/;
const NotSource = /\.(test|spec)\.|node_modules|\/dist\//;

type Setting = { path: string; line: number; value: string };

function sourceFiles(dir: string): string[] {
    const rtn: string[] = [];
    for (const name of readdirSync(join(Root, dir), { recursive: true }).map(String)) {
        const path = join(dir, name).split("\\").join("/");
        if (SourceFile.test(name) && !NotSource.test(path)) {
            rtn.push(path);
        }
    }
    return rtn;
}

// Scanned while the file is collected, not in a test: collection has no timeout (AGENTS.md, "Whole-tree scans").
const Settings: Setting[] = [];
for (const path of [...sourceFiles("frontend"), ...sourceFiles("emain")]) {
    const text = readFileSync(join(Root, path), "utf8");
    if (!text.includes("enableSchemaRequest")) {
        continue;
    }
    text.split("\n").forEach((line, index) => {
        const found = line.match(/\benableSchemaRequest\b\s*:?\s*(\S*)/);
        if (found != null) {
            Settings.push({ path, line: index + 1, value: found[1].replace(/[,;]$/, "") });
        }
    });
}

const FileOf = (name: string) => `file:///home/user/WAVECONFIGPATH/${name}`;

// What each registered schema must flag: a document the schema rejects, so a diagnostic proves it was found and read.
const RejectedDocument: Record<string, { file: string; text: string; message: RegExp }> = {
    "wave://schema/settings.json": {
        file: "settings.json",
        text: '{"term:fontsize": "big"}',
        message: /Incorrect type\. Expected "number"/,
    },
    "wave://schema/connections.json": { file: "connections.json", text: "[]", message: /Incorrect type\. Expected "object"/ },
    "wave://schema/aipresets.json": { file: "presets/ai.json", text: "[]", message: /Incorrect type\. Expected "object"/ },
    "wave://schema/backgrounds.json": { file: "backgrounds.json", text: "[]", message: /Incorrect type\. Expected "object"/ },
    "wave://schema/waveai.json": { file: "waveai.json", text: "[]", message: /Incorrect type\. Expected "object"/ },
    "wave://schema/widgets.json": { file: "widgets.json", text: "[]", message: /Incorrect type\. Expected "object"/ },
};

describe("the editor makes no schema request (#2823)", () => {
    it("finds the settings it guards", () => {
        expect(Settings.map((s) => s.path)).toContain(MonacoEnv);
    });

    it("turns it on nowhere, and states it off for both the JSON and the YAML service", () => {
        const on = Settings.filter((s) => s.value !== "false");
        expect(on, `enableSchemaRequest must be false: ${JSON.stringify(on)}`).toEqual([]);
        const env = Settings.filter((s) => s.path === MonacoEnv && /^false$/.test(s.value));
        expect(env.length).toBe(2);
    });

    it("registers only the app's own schemas, inline, with local references", () => {
        expect(MonacoSchemas.map((s) => s.uri).sort()).toEqual(Object.keys(RejectedDocument).sort());
        const external: string[] = [];
        const visit = (node: unknown, where: string) => {
            if (node == null || typeof node !== "object") {
                return;
            }
            for (const [key, value] of Object.entries(node)) {
                if (key === "$ref" && typeof value === "string" && !value.startsWith("#")) {
                    external.push(`${where}: ${value}`);
                }
                visit(value, where);
            }
        };
        for (const schema of MonacoSchemas) {
            expect(typeof schema.schema, schema.uri).toBe("object");
            visit(schema.schema, schema.uri);
        }
        expect(external).toEqual([]);
    });

    it("validates each registered schema with a request service that fails on any call", async () => {
        const requests: string[] = [];
        const languageService = getLanguageService({
            workspaceContext: { resolveRelativePath: (relative: string, base: string) => new URL(relative, base).toString() },
            schemaRequestService: (uri: string) => {
                requests.push(uri);
                return Promise.reject(new Error(`unexpected schema request: ${uri}`));
            },
        });
        languageService.configure({
            validate: true,
            allowComments: false,
            schemas: MonacoSchemas.map((s) => ({ uri: s.uri, fileMatch: s.fileMatch, schema: s.schema })),
        });
        for (const schema of MonacoSchemas) {
            const wanted = RejectedDocument[schema.uri];
            const doc = TextDocument.create(FileOf(wanted.file), "json", 1, wanted.text);
            const diagnostics = await languageService.doValidation(doc, languageService.parseJSONDocument(doc));
            expect(
                diagnostics.some((d: { message: string }) => wanted.message.test(d.message)),
                `${schema.uri}: ${JSON.stringify(diagnostics.map((d: { message: string }) => d.message))}`
            ).toBe(true);
        }
        expect(requests).toEqual([]);
    });
});
