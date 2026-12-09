// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The scheme that serves the application page (#2847, FR-BRW-014). The page used to be a `file:` document, and Chromium
// keeps a V8 code cache only for the schemes that ask for it (`codeCache` needs `standard`): every renderer compiled the
// whole entry from scratch, the hot spare and each new window included. `molten-app://app/<file>` serves the files of
// the built page (`dist/frontend`) and nothing else, and only on the private app session: a guest, a popup and every
// other session know the scheme but have no handler for it, so they get a network error.
//
// The page's security stays what it was: the same Content-Security-Policy on every response (set here, and again by the
// session's own header hook), the same preload, the same registered-frame check on the document address, the same private
// in-memory session. The privileges below are the ones the page used as a `file:` document and nothing more.
//
// Nothing V8 caches is written to disk. The app session is in memory (AppSessionPartition has no `persist:`), and so is
// its generated code cache: the first view that loads the entry produces it, the hot spare and every later window of the
// same run consume it, and it is gone when the app quits. No folder is given to the session for it (Electron's
// `session.setCodeCachePath` is never called, which a test checks in every file of emain/): a cache on disk would let
// whoever can write that folder run code in the page's renderer in place of the signed script.

import fs from "node:fs";
import path from "node:path";

export const AppScheme = "molten-app";
export const AppHost = "app";
export const AppSchemeOrigin = `${AppScheme}://${AppHost}`;
export const AppDocumentUrl = `${AppSchemeOrigin}/index.html`;
// The address of a blob the page creates (the PDF viewer's frame, a mod imported from a blob).
export const AppBlobPrefix = `blob:${AppSchemeOrigin}/`;
// The first load of the entry produces the cache, instead of the second one (Chromium's default waits to see a script
// twice): the hot spare and the windows opened after the first view consume it, within the run.
export const AppV8CacheOptions = "bypassHeatCheck";

// Every privilege the scheme has, with the reason. `moltenterm-app-scheme.test.ts` fails when one is added without a
// reason, and when one of the privileges that would widen the page's reach shows up.
export const AppSchemePrivilegeReasons: Readonly<Record<string, string>> = {
    standard:
        "an origin of its own (molten-app://app) and relative URLs; Chromium keeps a code cache only for a standard scheme",
    secure: "a secure context, as the `file:` page was: crypto.randomUUID, the async clipboard, WebCodecs",
    supportFetchAPI:
        "the page fetches its own files (wasm, data); as a `file:` page it did through grantFileProtocolExtraPrivileges",
    stream: "Brokk's video clips are played from the page's own files, which needs ranges and streaming",
    codeCache: "the V8 code cache for the entry and its chunks: the point of the scheme",
};

export const AppSchemePrivileges = {
    standard: true,
    secure: true,
    supportFetchAPI: true,
    stream: true,
    codeCache: true,
} as const;

type SchemeRegistry = {
    registerSchemesAsPrivileged: (schemes: { scheme: string; privileges: Record<string, boolean> }[]) => void;
};

// Before the `ready` event, once: Electron refuses a second call, and any other scheme of this app joins this list.
export function registerAppSchemePrivileges(registry: SchemeRegistry): void {
    registry.registerSchemesAsPrivileged([{ scheme: AppScheme, privileges: { ...AppSchemePrivileges } }]);
}

// Spread into the webPreferences of a view that shows the app page, never into a guest's.
export function appRendererPreferences(devServer: boolean): { v8CacheOptions?: typeof AppV8CacheOptions } {
    return devServer ? {} : { v8CacheOptions: AppV8CacheOptions };
}

const ServedTypes: Readonly<Record<string, string>> = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".mjs": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".map": "application/json; charset=utf-8",
    ".txt": "text/plain; charset=utf-8",
    ".wasm": "application/wasm",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".gif": "image/gif",
    ".webp": "image/webp",
    ".avif": "image/avif",
    ".ico": "image/x-icon",
    ".woff2": "font/woff2",
    ".woff": "font/woff",
    ".ttf": "font/ttf",
    ".otf": "font/otf",
    ".webm": "video/webm",
    ".mp4": "video/mp4",
    ".mp3": "audio/mpeg",
    ".ogg": "audio/ogg",
    ".wav": "audio/wav",
};
const FallbackType = "application/octet-stream";
// A segment no built file has a reason to hold: Windows' drive letters and alternate streams, wildcards, quotes.
const RefusedSegment = /[:*?"<>|]/;

export function contentTypeOf(file: string): string {
    return ServedTypes[path.extname(file).toLowerCase()] ?? FallbackType;
}

function isInside(root: string, file: string): boolean {
    const relative = path.relative(root, file);
    return relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative);
}

// The file an address names under `root`, or null when it names none of the app's files. The address has been through
// Chromium's URL parser, which already removed `.` and `..` segments; the checks below do not rely on that: an encoded
// slash (`%2f`) or dot (`%2e`) decodes into a segment that is refused, and the joined path must stay under `root`.
export function appFilePath(address: string, root: string): string | null {
    let url: URL;
    try {
        url = new URL(address);
    } catch {
        return null;
    }
    if (url.protocol !== `${AppScheme}:` || url.host !== AppHost || url.username !== "" || url.password !== "") {
        return null;
    }
    let decoded: string;
    try {
        decoded = decodeURIComponent(url.pathname);
    } catch {
        return null;
    }
    if (decoded.includes("\0") || decoded.includes("\\")) {
        return null;
    }
    const segments = decoded.split("/").slice(1);
    for (const segment of segments) {
        if (
            segment === "" ||
            segment === "." ||
            segment === ".." ||
            segment.startsWith(".") ||
            RefusedSegment.test(segment)
        ) {
            return null;
        }
    }
    const file = path.join(root, ...segments);
    return isInside(root, file) ? file : null;
}

export type ByteRange = { start: number; end: number };

// A single `bytes=` range over a body of `size` bytes: the range, null when the header asks for the whole body (absent,
// another unit, several ranges, or a syntax that is not a range: RFC 9110 lets a server ignore those), "unsatisfiable"
// when it lies past the end.
export function parseByteRange(header: string | null, size: number): ByteRange | null | "unsatisfiable" {
    const match = /^bytes=(\d*)-(\d*)$/.exec((header ?? "").trim());
    if (match == null || (match[1] === "" && match[2] === "")) {
        return null;
    }
    if (match[1] === "") {
        const suffix = Number(match[2]);
        if (suffix === 0 || size === 0) {
            return "unsatisfiable";
        }
        return { start: Math.max(0, size - suffix), end: size - 1 };
    }
    const start = Number(match[1]);
    const last = match[2] === "" ? size - 1 : Number(match[2]);
    if (match[2] !== "" && last < start) {
        return null;
    }
    if (start >= size) {
        return "unsatisfiable";
    }
    return { start, end: Math.min(last, size - 1) };
}

export type AppResponseOptions = {
    // The folder of the built page: the one thing the scheme serves.
    root: string;
    // Added to every response, errors included: the Content-Security-Policy.
    securityHeaders: () => Record<string, string[]>;
};

function headersOf(base: Record<string, string>, extra: Record<string, string[]>): Headers {
    const headers = new Headers(base);
    for (const [name, values] of Object.entries(extra)) {
        for (const value of values) {
            headers.append(name, value);
        }
    }
    return headers;
}

type AppRequest = { url: string; method: string; headers: { get: (name: string) => string | null } };

export async function respondToAppRequest(request: AppRequest, options: AppResponseOptions): Promise<Response> {
    try {
        const security = options.securityHeaders();
        const fail = (status: number, extra: Record<string, string> = {}) =>
            new Response(null, {
                status,
                headers: headersOf({ "X-Content-Type-Options": "nosniff", ...extra }, security),
            });
        const method = request.method.toUpperCase();
        if (method !== "GET" && method !== "HEAD") {
            return fail(405, { Allow: "GET, HEAD" });
        }
        const file = appFilePath(request.url, options.root);
        if (file == null) {
            return fail(404);
        }
        // No stat first: a missing file and a folder both fail the read, and inside app.asar one call is the sure one.
        const body = await fs.promises.readFile(file).catch((): Buffer => null);
        if (body == null) {
            return fail(404);
        }
        const range = parseByteRange(request.headers.get("range"), body.length);
        if (range === "unsatisfiable") {
            return fail(416, { "Content-Range": `bytes */${body.length}` });
        }
        const part = range == null ? body : body.subarray(range.start, range.end + 1);
        const base: Record<string, string> = {
            "Content-Type": contentTypeOf(file),
            "Content-Length": String(part.length),
            "Accept-Ranges": "bytes",
            "X-Content-Type-Options": "nosniff",
        };
        if (range != null) {
            base["Content-Range"] = `bytes ${range.start}-${range.end}/${body.length}`;
        }
        // readFile's Buffer always sits on its own ArrayBuffer, which is what BodyInit asks for.
        return new Response(method === "HEAD" ? null : (part as Uint8Array<ArrayBuffer>), {
            status: range == null ? 200 : 206,
            headers: headersOf(base, security),
        });
    } catch (e) {
        console.log("app scheme: a request failed", e);
        return new Response(null, { status: 500 });
    }
}

// All the installer asks of a session: a handler. It is given no way to name a folder for the code cache.
export type AppSchemeSession = {
    protocol: { handle: (scheme: string, handler: (request: Request) => Promise<Response>) => void };
};

const installedSessions = new WeakSet<object>();

// The one place the handler is installed: on the private app session (a session is handed out by getTrustedAppSession),
// never on the default session or on a guest's partition.
export function installAppScheme(session: AppSchemeSession, options: AppResponseOptions): void {
    if (installedSessions.has(session)) {
        return;
    }
    installedSessions.add(session);
    session.protocol.handle(AppScheme, (request) => respondToAppRequest(request, options));
    console.log("app scheme: handled on the private app session, V8 code cache in memory");
}
