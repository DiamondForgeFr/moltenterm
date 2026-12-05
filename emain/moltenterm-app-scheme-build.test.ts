// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { AppDocumentUrl, AppSchemeOrigin, contentTypeOf, respondToAppRequest } from "./moltenterm-app-scheme";

// The real build of the page (`task perf:bundle`, `npm run build:prod`), when one exists: the fixtures of
// moltenterm-app-scheme.test.ts prove the rules, this proves the scheme serves what the build wrote. Listed while the
// file is collected: a scan of the tree has no timeout there, and a loaded machine stretches it past a test's 5 s.
const Dist = path.join(__dirname, "..", "dist", "frontend");
const Built = fs.existsSync(path.join(Dist, "index.html"));
const Files: string[] = Built
    ? fs
          .readdirSync(Dist, { recursive: true, withFileTypes: true })
          .filter((e) => e.isFile())
          .map((e) => path.relative(Dist, path.join(e.parentPath, e.name)).split(path.sep).join("/"))
    : [];
const Policy = { "Content-Security-Policy": ["default-src 'none'"] };

function request(address: string, method = "GET") {
    return respondToAppRequest(
        { url: address, method, headers: new Headers() },
        { root: Dist, securityHeaders: () => Policy }
    );
}

describe.skipIf(!Built)("the built page, served by the app scheme (#2847)", () => {
    it("serves every file of the build, with its size and a type, and nothing is refused", async () => {
        expect(Files.length).toBeGreaterThan(100);
        const refused: string[] = [];
        for (const file of Files) {
            const address = `${AppSchemeOrigin}/${file.split("/").map(encodeURIComponent).join("/")}`;
            const response = await request(address, "HEAD");
            const size = fs.statSync(path.join(Dist, file)).size;
            if (response.status !== 200 || response.headers.get("Content-Length") !== String(size)) {
                refused.push(`${file}: ${response.status}`);
            }
        }
        expect(refused).toEqual([]);
    }, 120_000);

    it("types every file of the build, so none is sent as bytes", () => {
        const untyped = Files.filter((file) => contentTypeOf(file) === "application/octet-stream");
        expect(untyped).toEqual([]);
    });

    it("serves the document and its entry script, byte for byte", async () => {
        const page = await request(AppDocumentUrl);
        expect(page.status).toBe(200);
        const html = await page.text();
        expect(html).toBe(fs.readFileSync(path.join(Dist, "index.html"), "utf8"));
        const entry = /<script type="module"[^>]*src="\.\/(assets\/[^"]+)"/.exec(html)?.[1];
        expect(entry).toBeTruthy();
        const script = await request(`${AppSchemeOrigin}/${entry}`);
        expect(script.status).toBe(200);
        expect(script.headers.get("Content-Type")).toBe("text/javascript; charset=utf-8");
        expect(Buffer.from(await script.arrayBuffer()).equals(fs.readFileSync(path.join(Dist, entry!)))).toBe(true);
    }, 60_000);

    it("finds every file the document names", async () => {
        const html = fs.readFileSync(path.join(Dist, "index.html"), "utf8");
        const named = [...html.matchAll(/(?:src|href)="\.\/([^"#?]+)"/g)].map((m) => m[1]);
        expect(named.length).toBeGreaterThan(3);
        for (const file of named) {
            expect((await request(`${AppSchemeOrigin}/${file}`, "HEAD")).status, file).toBe(200);
        }
    });
});
