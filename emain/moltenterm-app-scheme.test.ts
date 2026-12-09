// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { AppSessionPartition } from "./moltenterm-app-auth-policy";
import {
    AppBlobPrefix,
    AppDocumentUrl,
    appFilePath,
    appRendererPreferences,
    AppScheme,
    AppSchemeOrigin,
    AppSchemePrivilegeReasons,
    AppSchemePrivileges,
    AppV8CacheOptions,
    contentTypeOf,
    installAppScheme,
    parseByteRange,
    registerAppSchemePrivileges,
    respondToAppRequest,
} from "./moltenterm-app-scheme";

// The tree of a built page, with a secret one folder above it that nothing may reach.
const Scratch = fs.mkdtempSync(path.join(os.tmpdir(), "mt-app-scheme-"));
const Root = path.join(Scratch, "frontend");
const Page = "<!doctype html><title>app</title>";
const Script = "export const answer = 42;\n";
fs.mkdirSync(path.join(Root, "assets"), { recursive: true });
fs.writeFileSync(path.join(Root, "index.html"), Page);
fs.writeFileSync(path.join(Root, "assets", "entry.js"), Script);
fs.writeFileSync(path.join(Root, "assets", "entry.js.map"), "{}");
fs.writeFileSync(path.join(Root, "assets", "clip.webm"), Buffer.from("0123456789"));
fs.writeFileSync(path.join(Root, "assets", "blob.unknownext"), "x");
fs.writeFileSync(path.join(Root, ".hidden"), "hidden");
fs.mkdirSync(path.join(Root, "assets", "folder.js"));
fs.writeFileSync(path.join(Scratch, "secret.txt"), "secret");
afterAll(() => fs.rmSync(Scratch, { recursive: true, force: true }));

const Policy = { "Content-Security-Policy": ["default-src 'none'"] };

function get(address: string, init: { method?: string; range?: string } = {}) {
    const headers = new Headers();
    if (init.range != null) headers.set("Range", init.range);
    return respondToAppRequest(
        { url: address, method: init.method ?? "GET", headers },
        { root: Root, securityHeaders: () => Policy }
    );
}

describe("the app scheme's address", () => {
    it("is one origin of its own, and the page's address is canonical for the registered-frame check", () => {
        expect(AppSchemeOrigin).toBe("molten-app://app");
        expect(AppDocumentUrl).toBe("molten-app://app/index.html");
        expect(new URL(AppDocumentUrl).href).toBe(AppDocumentUrl);
        expect(AppBlobPrefix).toBe("blob:molten-app://app/");
    });

    it("is the origin the backend's caller policy accepts", () => {
        const go = fs.readFileSync(path.join(__dirname, "..", "pkg", "authkey", "caller_policy.go"), "utf8");
        expect(/const AppSchemeOrigin = "([^"]+)"/.exec(go)?.[1]).toBe(AppSchemeOrigin);
    });
});

describe("the privileges of the scheme (#2847)", () => {
    it("are the ones the page needs, each with its reason, and none that widens its reach", () => {
        expect(Object.keys(AppSchemePrivileges).sort()).toEqual(Object.keys(AppSchemePrivilegeReasons).sort());
        for (const reason of Object.values(AppSchemePrivilegeReasons)) expect(reason.length).toBeGreaterThan(20);
        expect(AppSchemePrivileges).toEqual({
            standard: true,
            secure: true,
            supportFetchAPI: true,
            stream: true,
            codeCache: true,
        });
        // bypassCSP would lift the policy, corsEnabled would let any origin read the app's files, a service worker
        // would outlive the page, and an extension could run in it.
        for (const refused of ["bypassCSP", "corsEnabled", "allowServiceWorkers", "allowExtensions"]) {
            expect(Object.keys(AppSchemePrivileges)).not.toContain(refused);
        }
    });

    it("are registered once, for this scheme only", () => {
        const registerSchemesAsPrivileged = vi.fn();
        registerAppSchemePrivileges({ registerSchemesAsPrivileged });
        expect(registerSchemesAsPrivileged).toHaveBeenCalledExactlyOnceWith([
            { scheme: AppScheme, privileges: AppSchemePrivileges },
        ]);
    });

    it("ask for the code cache, which Chromium keeps for a standard scheme only", () => {
        expect(AppSchemePrivileges.codeCache).toBe(true);
        expect(AppSchemePrivileges.standard).toBe(true);
    });

    it("give a view of the page the first cache after its first load, and the dev server's page none", () => {
        expect(appRendererPreferences(false)).toEqual({ v8CacheOptions: "bypassHeatCheck" });
        expect(AppV8CacheOptions).toBe("bypassHeatCheck");
        expect(appRendererPreferences(true)).toEqual({});
    });
});

describe("which file an address names", () => {
    const named = (address: string) => {
        const file = appFilePath(address, Root);
        return file == null ? null : path.relative(Root, file).split(path.sep).join("/");
    };

    it("takes a file of the built page, whatever follows it", () => {
        expect(named("molten-app://app/index.html")).toBe("index.html");
        expect(named("molten-app://app/assets/entry.js")).toBe("assets/entry.js");
        expect(named("molten-app://app/assets/entry.js?v=1#top")).toBe("assets/entry.js");
        expect(named("molten-app://app/assets/clip%20name.webm")).toBe("assets/clip name.webm");
    });

    it("refuses an address that is not the app's: another scheme, another host, a port, credentials", () => {
        for (const address of [
            "file:///etc/passwd",
            "https://app/index.html",
            "other-app://app/index.html",
            "molten-app://evil/index.html",
            "molten-app://app.evil.test/index.html",
            "molten-app://app:80/index.html",
            "molten-app://user@app/index.html",
            "molten-app://user:pass@app/index.html",
            "molten-app:index.html",
            "not an address",
            "",
        ]) {
            expect(named(address), address).toBeNull();
        }
    });

    it("refuses every way out of the folder, however the dots and slashes are written (path traversal)", () => {
        for (const address of [
            "molten-app://app/assets/%2e%2e/%2e%2e/secret.txt",
            "molten-app://app/%2e%2e%2fsecret.txt",
            "molten-app://app/assets%2f..%2f..%2fsecret.txt",
            "molten-app://app/assets/..%2f..%2fsecret.txt",
            "molten-app://app/..%2fsecret.txt",
            "molten-app://app/assets%5c..%5c..%5csecret.txt",
            "molten-app://app/assets\\..\\..\\secret.txt",
            "molten-app://app/%252e%252e/secret.txt",
            "molten-app://app/assets/entry.js%00.png",
            "molten-app://app/%",
            "molten-app://app/%e0%a4%a",
            "molten-app://app/..",
            "molten-app://app/assets/..",
        ]) {
            const file = appFilePath(address, Root);
            if (file != null) {
                // The parser may have collapsed the dots already: then the file is inside, and never the secret one.
                expect(path.relative(Root, file).startsWith(".."), address).toBe(false);
                expect(file, address).not.toBe(path.join(Scratch, "secret.txt"));
            }
        }
        for (const address of [
            "molten-app://app/%2e%2e%2fsecret.txt",
            "molten-app://app/assets%2f..%2f..%2fsecret.txt",
            "molten-app://app/..%2fsecret.txt",
            "molten-app://app/assets%5c..%5c..%5csecret.txt",
            "molten-app://app/assets/entry.js%00.png",
            "molten-app://app/%",
        ]) {
            expect(appFilePath(address, Root), address).toBeNull();
        }
    });

    it("refuses the folder itself, a folder, an empty segment, a dot file and the names of another system", () => {
        for (const address of [
            "molten-app://app",
            "molten-app://app/",
            "molten-app://app/assets/",
            "molten-app://app//index.html",
            "molten-app://app/assets//entry.js",
            "molten-app://app/.hidden",
            "molten-app://app/assets/.hidden",
            "molten-app://app/.git/config",
            "molten-app://app/C:/Windows/win.ini",
            "molten-app://app/index.html:stream",
            "molten-app://app/a*b",
            "molten-app://app/a%3Fb",
        ]) {
            expect(named(address), address).toBeNull();
        }
    });
});

describe("what a response carries", () => {
    it("serves a file with its type, its length, the policy and no sniffing", async () => {
        const response = await get(AppDocumentUrl);
        expect(response.status).toBe(200);
        expect(await response.text()).toBe(Page);
        expect(response.headers.get("Content-Type")).toBe("text/html; charset=utf-8");
        expect(response.headers.get("Content-Length")).toBe(String(Buffer.byteLength(Page)));
        expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
        expect(response.headers.get("Accept-Ranges")).toBe("bytes");
        expect(response.headers.get("Content-Security-Policy")).toBe("default-src 'none'");
    });

    it("types a module script as JavaScript, which a module script needs", async () => {
        expect((await get(`${AppSchemeOrigin}/assets/entry.js`)).headers.get("Content-Type")).toBe(
            "text/javascript; charset=utf-8"
        );
        expect(contentTypeOf("entry.mjs")).toBe("text/javascript; charset=utf-8");
        expect(contentTypeOf("ENTRY.JS")).toBe("text/javascript; charset=utf-8");
        expect(contentTypeOf("a.css")).toBe("text/css; charset=utf-8");
        expect(contentTypeOf("a.wasm")).toBe("application/wasm");
        expect(contentTypeOf("a.woff2")).toBe("font/woff2");
        expect(contentTypeOf("a.webm")).toBe("video/webm");
        expect(contentTypeOf("a.svg")).toBe("image/svg+xml");
        expect(contentTypeOf("a.js.map")).toBe("application/json; charset=utf-8");
        expect(contentTypeOf("a.unknownext")).toBe("application/octet-stream");
        expect(contentTypeOf("noextension")).toBe("application/octet-stream");
    });

    it("answers HEAD with the headers of the file and no body", async () => {
        const response = await get(AppDocumentUrl, { method: "HEAD" });
        expect(response.status).toBe(200);
        expect(await response.text()).toBe("");
        expect(response.headers.get("Content-Length")).toBe(String(Buffer.byteLength(Page)));
        expect(response.headers.get("Content-Security-Policy")).toBe("default-src 'none'");
    });

    it("refuses any other method, with the policy still on the answer", async () => {
        for (const method of ["POST", "PUT", "DELETE", "PATCH", "OPTIONS"]) {
            const response = await get(AppDocumentUrl, { method });
            expect(response.status, method).toBe(405);
            expect(response.headers.get("Allow")).toBe("GET, HEAD");
            expect(response.headers.get("Content-Security-Policy")).toBe("default-src 'none'");
        }
    });

    it("answers 404 for a file that is not there, a folder, and everything outside the folder, the same for each", async () => {
        const answers: string[] = [];
        for (const address of [
            `${AppSchemeOrigin}/missing.js`,
            `${AppSchemeOrigin}/assets/folder.js`,
            `${AppSchemeOrigin}/%2e%2e%2fsecret.txt`,
            `${AppSchemeOrigin}/assets%2f..%2f..%2fsecret.txt`,
            `${AppSchemeOrigin}/.hidden`,
            "molten-app://evil/index.html",
            "file:///etc/passwd",
        ]) {
            const response = await get(address);
            expect(response.status, address).toBe(404);
            expect(response.headers.get("Content-Security-Policy"), address).toBe("default-src 'none'");
            const body = await response.text();
            answers.push(body);
            expect(body).not.toContain("secret");
        }
        expect(new Set(answers).size).toBe(1);
    });

    it("serves a file of a type it does not know as bytes, never as a page", async () => {
        const response = await get(`${AppSchemeOrigin}/assets/blob.unknownext`);
        expect(response.status).toBe(200);
        expect(response.headers.get("Content-Type")).toBe("application/octet-stream");
        expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
    });

    it("takes the range of a media element", async () => {
        const address = `${AppSchemeOrigin}/assets/clip.webm`;
        const from = await get(address, { range: "bytes=2-5" });
        expect(from.status).toBe(206);
        expect(await from.text()).toBe("2345");
        expect(from.headers.get("Content-Range")).toBe("bytes 2-5/10");
        expect(from.headers.get("Content-Length")).toBe("4");
        const open = await get(address, { range: "bytes=7-" });
        expect(open.status).toBe(206);
        expect(await open.text()).toBe("789");
        const suffix = await get(address, { range: "bytes=-3" });
        expect(await suffix.text()).toBe("789");
        const past = await get(address, { range: "bytes=4-99" });
        expect(await past.text()).toBe("456789");
        expect(past.headers.get("Content-Range")).toBe("bytes 4-9/10");
        const none = await get(address, { range: "bytes=10-" });
        expect(none.status).toBe(416);
        expect(none.headers.get("Content-Range")).toBe("bytes */10");
        expect(none.headers.get("Content-Security-Policy")).toBe("default-src 'none'");
        for (const header of ["bytes=0-1,3-4", "items=0-1", "bytes=5-2", "bytes=", "garbage"]) {
            const whole = await get(address, { range: header });
            expect(whole.status, header).toBe(200);
            expect(await whole.text(), header).toBe("0123456789");
        }
    });

    it("reads the range the way the header says", () => {
        expect(parseByteRange(null, 10)).toBeNull();
        expect(parseByteRange("bytes=0-0", 10)).toEqual({ start: 0, end: 0 });
        expect(parseByteRange("bytes=0-", 10)).toEqual({ start: 0, end: 9 });
        expect(parseByteRange("bytes=-1", 10)).toEqual({ start: 9, end: 9 });
        expect(parseByteRange("bytes=-99", 10)).toEqual({ start: 0, end: 9 });
        expect(parseByteRange("bytes=-0", 10)).toBe("unsatisfiable");
        expect(parseByteRange("bytes=0-", 0)).toBe("unsatisfiable");
        expect(parseByteRange("bytes=-5", 0)).toBe("unsatisfiable");
        expect(parseByteRange("bytes=10-12", 10)).toBe("unsatisfiable");
    });

    it("sends nothing at all, and no page, when the policy cannot be made", async () => {
        const log = vi.spyOn(console, "log").mockImplementation(() => {});
        const response = await respondToAppRequest(
            { url: AppDocumentUrl, method: "GET", headers: new Headers() },
            {
                root: Root,
                securityHeaders: () => {
                    throw new Error("endpoint unavailable");
                },
            }
        );
        expect(response.status).toBe(500);
        expect(await response.text()).toBe("");
        expect(response.headers.get("Content-Type")).toBeNull();
        expect(log).toHaveBeenCalled();
        log.mockRestore();
    });

    it("takes the Request an Electron handler is given", async () => {
        const response = await respondToAppRequest(new Request(`${AppSchemeOrigin}/assets/entry.js`), {
            root: Root,
            securityHeaders: () => Policy,
        });
        expect(await response.text()).toBe(Script);
    });
});

// A session that would take a folder for its code cache: the installer must never ask it for one.
function fakeSession() {
    const handlers = new Map<string, (request: Request) => Promise<Response>>();
    const setCodeCachePath = vi.fn();
    return {
        handlers,
        setCodeCachePath,
        session: {
            protocol: {
                handle: vi.fn((scheme: string, handler: (request: Request) => Promise<Response>) =>
                    handlers.set(scheme, handler)
                ),
            },
            setCodeCachePath,
        },
    };
}

// Every source file of Electron main, read while the file is collected (a scan of a tree has no timeout there).
const MainSources = fs
    .readdirSync(__dirname, { withFileTypes: true })
    .filter((e) => e.isFile() && /\.(ts|cts|mts)$/.test(e.name) && !/\.test\.(ts|cts|mts)$/.test(e.name))
    .map((e) => ({ name: e.name, text: fs.readFileSync(path.join(__dirname, e.name), "utf8") }));

describe("the V8 code cache stays in memory (#2847)", () => {
    const options = { root: Root, securityHeaders: () => Policy };

    it("is never given a folder: the installer does not ask the session for one", () => {
        const { session, setCodeCachePath } = fakeSession();
        installAppScheme(session, options);
        expect(setCodeCachePath).not.toHaveBeenCalled();
    });

    it("is never given a folder by any file of Electron main", () => {
        const call = /\bsetCodeCachePath\s*\(/;
        // The scan sees a call however it is written, a comment that names the method is not one.
        expect(call.test("session.setCodeCachePath(dir)")).toBe(true);
        expect(call.test("ses . setCodeCachePath (path.join(a, b))")).toBe(true);
        expect(call.test("`session.setCodeCachePath` is never called")).toBe(false);
        expect(MainSources.length).toBeGreaterThan(100);
        expect(MainSources.filter((file) => call.test(file.text)).map((file) => file.name)).toEqual([]);
    });

    it("belongs to a session that is in memory: its partition has no persist: prefix, and a guest cannot take it", () => {
        expect(AppSessionPartition.startsWith("persist:")).toBe(false);
        expect(AppSessionPartition).not.toContain("/");
    });

    it("is asked for by the views of the page and by no guest", () => {
        expect(appRendererPreferences(false)).toEqual({ v8CacheOptions: "bypassHeatCheck" });
        expect(appRendererPreferences(true)).toEqual({});
        expect(
            MainSources.filter((f) => /v8CacheOptions/.test(f.text) && !/^moltenterm-app-scheme\.ts$/.test(f.name))
        ).toEqual([]);
    });
});

describe("installing the scheme on a session", () => {
    const options = { root: Root, securityHeaders: () => Policy };

    it("handles the scheme on that session once, and answers from the built page", async () => {
        const { session, handlers } = fakeSession();
        installAppScheme(session, options);
        installAppScheme(session, options);
        expect(session.protocol.handle).toHaveBeenCalledTimes(1);
        expect([...handlers.keys()]).toEqual([AppScheme]);
        const response = await handlers.get(AppScheme)!(new Request(AppDocumentUrl));
        expect(await response.text()).toBe(Page);
        expect(response.headers.get("Content-Security-Policy")).toBe("default-src 'none'");
    });

    it("says in the main log that the code cache is in memory", () => {
        const { session } = fakeSession();
        const log = vi.spyOn(console, "log").mockImplementation(() => {});
        installAppScheme(session, options);
        expect(log).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("code cache in memory"));
        log.mockRestore();
    });

    it("leaves every other session without a handler", () => {
        const app = fakeSession();
        const guest = fakeSession();
        installAppScheme(app.session, options);
        expect(guest.session.protocol.handle).not.toHaveBeenCalled();
        expect(guest.setCodeCachePath).not.toHaveBeenCalled();
    });
});
