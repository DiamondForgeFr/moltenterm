// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { fetch as appFetch } from "../frontend/util/fetchutil";
import {
    AppOrigin,
    AuthKey,
    getAppDocumentUrl,
    getTrustedAppSession,
    nativeBackendHeaders,
    registerTrustedAppContents,
} from "./authkey";
import { AppSessionPartition, CallerHeader, CallerProofHeader } from "./moltenterm-app-auth-policy";
import { AppDocumentUrl, AppScheme } from "./moltenterm-app-scheme";
import { onGuestIpc } from "./moltenterm-privileged-ipc";
import { GateHello, installWebviewInputGate, WebviewInputChannel } from "./moltenterm-webview-input-gate";

const env = vi.hoisted(() => ({
    contents: new Map<number, any>(),
    ipc: new Map<string, (event: any) => void>(),
    beforeHeaders: null as (details: any, callback: (result: any) => void) => void,
    install: vi.fn(),
    installPolicy: vi.fn(),
    headersReceived: null as (details: any, callback: (result: any) => void) => void,
    appSession: {} as any,
    handle: vi.fn(),
    codeCache: vi.fn(),
    partitions: [] as string[],
    base: "",
}));
vi.mock("electron", () => ({
    ipcMain: { on: (name: string, callback: any) => env.ipc.set(name, callback) },
    webContents: {
        fromId: (id: number) => {
            // Electron throws on anything but an integer (#928).
            if (!Number.isInteger(id)) throw new TypeError(`conversion failure from ${typeof id}`);
            return env.contents.get(id);
        },
    },
    session: {
        fromPartition: (partition: string) => {
            env.partitions.push(partition);
            return env.appSession;
        },
    },
    net: undefined,
}));
vi.mock("./emain-platform", () => ({ getElectronAppBasePath: () => env.base, isDevVite: false }));
vi.mock("../frontend/util/endpoints", () => ({
    getWebServerEndpoint: () => "http://127.0.0.1:12345",
    getWSServerEndpoint: () => "ws://127.0.0.1:12346",
}));

env.base = fs.mkdtempSync(path.join(os.tmpdir(), "mt-app-auth-"));
fs.mkdirSync(path.join(env.base, "frontend"));
fs.writeFileSync(path.join(env.base, "frontend", "index.html"), "<!doctype html><title>app</title>");
afterAll(() => fs.rmSync(env.base, { recursive: true, force: true }));

env.appSession.protocol = { handle: env.handle };
env.appSession.setCodeCachePath = env.codeCache;
env.appSession.webRequest = {
    onBeforeSendHeaders: (_filter: any, callback: any) => {
        env.install();
        env.beforeHeaders = callback;
    },
    onHeadersReceived: (_filter: any, callback: any) => {
        env.installPolicy();
        env.headersReceived = callback;
    },
};

function contents(id: number, app = true) {
    const value = Object.assign(new EventEmitter(), {
        id,
        session: app ? getTrustedAppSession() : {},
        mainFrame: { url: getAppDocumentUrl() },
        destroyed: false,
        getURL() {
            return this.mainFrame.url;
        },
        isDestroyed() {
            return this.destroyed;
        },
    });
    env.contents.set(id, value);
    if (app) registerTrustedAppContents(value as any);
    return value;
}

function request(wc: any, frame = wc.mainFrame, resourceType = "xhr", url = "http://127.0.0.1:12345/info") {
    let headers: any;
    env.beforeHeaders(
        {
            webContentsId: wc.id,
            frame,
            resourceType,
            url,
            requestHeaders: {
                "x-authkey": "copied",
                "X-Molten-Caller": "main",
                "x-molten-proof": "copied",
                Range: "bytes=0-3",
            },
        },
        (result) => {
            headers = result.requestHeaders;
        }
    );
    return headers;
}

afterEach(() => vi.unstubAllGlobals());

describe("Electron app caller integration", () => {
    it("installs one hook for the shared private session, before app requests", () => {
        const first = contents(1);
        const second = contents(2);
        expect(env.install).toHaveBeenCalledTimes(1);
        for (const wc of [first, second]) {
            const headers = request(wc);
            expect(headers["X-AuthKey"]).toBe(AuthKey);
            expect(headers[CallerHeader]).toBe("renderer");
            expect(headers[CallerProofHeader]).toMatch(/^[a-f0-9]{64}$/);
            expect(headers.Range).toBe("bytes=0-3");
        }
    });

    it("gives the shared private session one content security policy, for the app's files only (#1977)", () => {
        contents(11);
        contents(12);
        expect(env.installPolicy).toHaveBeenCalledTimes(1);
        const answer = (url: string, responseHeaders: Record<string, string[]> = {}) => {
            let result: any;
            env.headersReceived({ url, webContentsId: 11, resourceType: "mainFrame", responseHeaders }, (value: any) => {
                result = value;
            });
            return result.responseHeaders;
        };
        const page = answer(getAppDocumentUrl(), { "Content-Security-Policy": ["script-src *"] });
        expect(Object.keys(page)).toEqual(["Content-Security-Policy"]);
        expect(page["Content-Security-Policy"][0]).toContain("script-src 'self'");
        expect(page["Content-Security-Policy"][0]).toContain("connect-src http://127.0.0.1:12345 ws://127.0.0.1:12346");
        expect(page["Content-Security-Policy"][0]).not.toContain("script-src *");
        const guestLike = { "Content-Type": ["text/html"] };
        expect(answer("https://example.test/", guestLike)).toBe(guestLike);
    });

    it("serves the packaged page by the app scheme on the private app session, once, with its code cache in memory (#2847)", async () => {
        contents(31);
        contents(32);
        expect(AppOrigin).toBe("");
        expect(getAppDocumentUrl()).toBe(AppDocumentUrl);
        expect(env.handle).toHaveBeenCalledTimes(1);
        expect(env.handle.mock.calls[0][0]).toBe(AppScheme);
        // The session is the in-memory one, and no folder is ever named for its code cache: neither the app's own path
        // helper (the mocked electron has no `app`, so asking it for a folder would throw) nor the session is asked.
        expect(env.partitions.length).toBeGreaterThan(0);
        expect(new Set(env.partitions)).toEqual(new Set([AppSessionPartition]));
        expect(env.codeCache).not.toHaveBeenCalled();
        const handler = env.handle.mock.calls[0][1];
        const page = await handler(new Request(AppDocumentUrl));
        expect(page.status).toBe(200);
        expect(await page.text()).toBe("<!doctype html><title>app</title>");
        const policy = page.headers.get("Content-Security-Policy");
        expect(policy).toContain("script-src 'self' 'wasm-unsafe-eval' blob:");
        expect(policy).toContain("connect-src http://127.0.0.1:12345 ws://127.0.0.1:12346");
        // The scheme's origin is not the dev server's: it must never bring the dev server's allowances.
        expect(/script-src ([^;]*)/.exec(policy)?.[1]).not.toContain("unsafe-inline");
        expect(policy).not.toContain(AppScheme);
        const hooked = await new Promise<any>((resolve) =>
            env.headersReceived({ url: AppDocumentUrl, webContentsId: 31, responseHeaders: {} }, resolve)
        );
        expect(hooked.responseHeaders["Content-Security-Policy"]).toEqual([policy]);
        expect((await handler(new Request(`${AppDocumentUrl}/../../secret`))).status).toBe(404);
        expect((await handler(new Request("molten-app://app/%2e%2e%2f%2e%2e%2fsecret"))).status).toBe(404);
    });

    it("trusts the page of the app scheme as the registered document, and no file or other address", () => {
        const app = contents(33);
        expect(request(app)["X-AuthKey"]).toBe(AuthKey);
        for (const url of [
            "file:///app/frontend/index.html",
            "molten-app://app/other.html",
            "molten-app://app/index.html?x=1",
            "molten-app://evil/index.html",
            "other-app://app/index.html",
        ]) {
            app.mainFrame.url = url;
            expect(request(app), url).toEqual({ Range: "bytes=0-3" });
        }
        app.mainFrame.url = AppDocumentUrl;
        expect(request(app)["X-AuthKey"]).toBe(AuthKey);
    });

    it("strips copied credentials from guests, popups, child frames, navigation and retired contents", () => {
        const app = contents(3);
        const guest = contents(4, false);
        expect(request(guest)).toEqual({ Range: "bytes=0-3" });
        expect(request(contents(5, false))).toEqual({ Range: "bytes=0-3" });
        expect(request(app, { url: getAppDocumentUrl() })).toEqual({ Range: "bytes=0-3" });
        for (const type of ["mainFrame", "subFrame"])
            expect(request(app, app.mainFrame, type)).toEqual({ Range: "bytes=0-3" });
        expect(request(app, app.mainFrame, "xhr", "https://example.test/info")).toEqual({ Range: "bytes=0-3" });
        app.mainFrame.url = "https://example.test";
        expect(request(app)).toEqual({ Range: "bytes=0-3" });
        app.mainFrame.url = getAppDocumentUrl();
        app.emit("destroyed");
        expect(request(app)).toEqual({ Range: "bytes=0-3" });
    });

    it("never throws for a request without a usable webContentsId, and gives it no credentials (#928)", () => {
        const app = contents(9);
        const copied = { "x-authkey": "copied", "X-Molten-Caller": "main", "x-molten-proof": "copied", Range: "bytes=0-3" };
        const base = { frame: app.mainFrame, resourceType: "xhr", url: "http://127.0.0.1:12345/info" };
        for (const webContentsId of [undefined, null, "9", 9.5, NaN, Number.MAX_SAFE_INTEGER + 1, 404]) {
            const callback = vi.fn();
            expect(() => env.beforeHeaders({ ...base, webContentsId, requestHeaders: { ...copied } }, callback)).not.toThrow();
            expect(callback).toHaveBeenCalledOnce();
            expect(callback.mock.calls[0][0]).toEqual({ requestHeaders: { Range: "bytes=0-3" } });
        }
    });

    it("sends the request on without credentials when the hook fails (#928)", () => {
        const app = contents(10);
        const failing = {
            webContentsId: app.id,
            frame: app.mainFrame,
            url: "http://127.0.0.1:12345/info",
            requestHeaders: { "x-authkey": "copied", "X-Molten-Caller": "main", "x-molten-proof": "copied", Range: "bytes=0-3" },
            get resourceType(): string {
                throw new Error("detached");
            },
        };
        const callback = vi.fn();
        const error = vi.spyOn(console, "error").mockImplementation(() => {});
        expect(() => env.beforeHeaders(failing, callback)).not.toThrow();
        error.mockRestore();
        expect(callback).toHaveBeenCalledOnce();
        expect(callback.mock.calls[0][0]).toEqual({ requestHeaders: { Range: "bytes=0-3" } });
        expect(request(app)["X-AuthKey"]).toBe(AuthKey);
    });

    it("gates get-auth-key on the live registered main frame", () => {
        const app = contents(6);
        for (const [sender, senderFrame, expected] of [
            [app, app.mainFrame, AuthKey],
            [app, { url: getAppDocumentUrl() }, null],
            [contents(7, false), app.mainFrame, null],
        ]) {
            const event = { sender, senderFrame, returnValue: undefined };
            env.ipc.get("get-auth-key")(event);
            expect(event.returnValue).toBe(expected);
        }
    });

    // The page gate fails closed (#2868): a guard refusal holds every key and press, so a webview the app page hosts must
    // pass the guard with the app page's real address (#2847), its hello and its asks then getting emain's own answer.
    it("lets the page gate of a webview hosted by the app page reach emain through the guest guard (#2868)", () => {
        const answered: unknown[] = [];
        onGuestIpc(WebviewInputChannel, (event, report) => {
            answered.push(report);
            event.returnValue = true;
        });
        const guard = env.ipc.get(WebviewInputChannel) as (event: any, report: unknown) => void;
        const guestOf = (host: any) => ({
            mainFrame: { url: "https://example.test/" },
            hostWebContents: host,
            isDestroyed: () => false,
            getType: () => "webview",
        });
        const gateOf = (guest: any, log: (message: string) => void) => {
            const call = (report: unknown) => {
                const event = { sender: guest, senderFrame: guest.mainFrame, returnValue: undefined as unknown };
                guard(event, report);
                return event.returnValue;
            };
            const ipc = { send: (_channel: string, report: unknown) => void call(report), sendSync: (_channel: string, report: unknown) => call(report), on: () => {} };
            const listeners = new Map<string, (event: any) => void>();
            const target = { addEventListener: (type: string, listener: (event: any) => void) => listeners.set(type, listener) };
            installWebviewInputGate(ipc, target, target, log);
            return (type: string, extra: Record<string, unknown>) => {
                const e = { type, isTrusted: true, preventDefault: vi.fn(), stopImmediatePropagation: vi.fn(), ...extra };
                listeners.get(type)(e);
                return e;
            };
        };

        const app = contents(40);
        expect(app.getURL()).toBe("molten-app://app/index.html");
        expect(getAppDocumentUrl()).toBe(AppDocumentUrl);
        const log = vi.fn();
        const dispatch = gateOf(guestOf(app), log);
        expect(answered).toEqual([GateHello]);
        const key = dispatch("keydown", { key: "a", code: "KeyA" });
        const press = dispatch("pointerdown", { button: 0, clientX: 1, clientY: 2 });
        expect(answered).toHaveLength(3);
        expect(key.preventDefault).not.toHaveBeenCalled();
        expect(press.preventDefault).not.toHaveBeenCalled();
        expect(log).not.toHaveBeenCalled();

        // A host that fails the app's check (here a page that left the app's document) is refused: the input is held,
        // and the console says so once.
        const stray = contents(41);
        stray.mainFrame.url = "file:///app/frontend/index.html";
        const strayLog = vi.fn();
        const strayDispatch = gateOf(guestOf(stray), strayLog);
        const heldKey = strayDispatch("keydown", { key: "b", code: "KeyB" });
        strayDispatch("keydown", { key: "c", code: "KeyC" });
        expect(answered).toHaveLength(3);
        expect(heldKey.preventDefault).toHaveBeenCalled();
        expect(strayLog).toHaveBeenCalledTimes(1);
        expect(strayLog.mock.calls[0][0]).toContain("null");
    });

    it("keeps guest partitions separate without changing existing default/custom cookie partitions", () => {
        const app = contents(8);
        for (const partition of [AppSessionPartition, `persist:${AppSessionPartition}`]) {
            const event = { preventDefault: vi.fn() };
            app.emit("will-attach-webview", event, {}, { partition });
            expect(event.preventDefault).toHaveBeenCalledOnce();
        }
        for (const partition of [undefined, "persist:existing-site"]) {
            const event = { preventDefault: vi.fn() };
            const preferences: any = { session: env.appSession };
            app.emit("will-attach-webview", event, preferences, { partition });
            expect(event.preventDefault).not.toHaveBeenCalled();
            expect(preferences.session).toBeUndefined();
            expect(preferences.partition).toBe(partition ?? "");
        }
    });

    it("attaches a guest without Node, isolated and sandboxed, with only the page preload (#1961)", () => {
        const app = contents(9);
        const attach = (preferences: any, params: any) => {
            const event = { preventDefault: vi.fn() };
            app.emit("will-attach-webview", event, preferences, params);
            return event.preventDefault.mock.calls.length === 0;
        };
        const injected: any = {
            nodeIntegration: true,
            nodeIntegrationInSubFrames: true,
            contextIsolation: false,
            sandbox: false,
            webSecurity: false,
            webviewTag: true,
            preload: "/tmp/evil.cjs",
        };
        expect(attach(injected, { src: "https://example.test/" })).toBe(true);
        expect(injected).toMatchObject({
            nodeIntegration: false,
            nodeIntegrationInSubFrames: false,
            contextIsolation: true,
            sandbox: true,
            webSecurity: true,
            webviewTag: false,
        });
        expect(injected.preload).toBeUndefined();
        const ownPreload = path.join(env.base, "preload", "preload-webview.cjs");
        const own: any = { preload: ownPreload };
        expect(attach(own, { src: "https://example.test/" })).toBe(true);
        expect(own.preload).toBe(ownPreload);
        expect(attach({}, { src: "javascript:alert(1)" })).toBe(false);
        expect(attach({}, { src: "molten-app://app/index.html" })).toBe(false);
    });

    it("protects native global-fetch fallback and refuses redirect credential forwarding", async () => {
        const fetch = vi.fn().mockResolvedValue(new Response("ok"));
        vi.stubGlobal("fetch", fetch);
        await appFetch("http://127.0.0.1:12345/info", { redirect: "follow" });
        const init = fetch.mock.calls[0][1];
        expect(Object.fromEntries(init.headers)).toEqual(Object.fromEntries(new Headers(nativeBackendHeaders())));
        expect(init.redirect).toBe("error");
        for (const url of [
            "https://example.test",
            "http://127.0.0.1:12345.example.test",
            "http://user@127.0.0.1:12345/info",
        ]) {
            await appFetch(url, { headers: { ...nativeBackendHeaders(), Accept: "application/json" } });
            expect(Object.fromEntries(fetch.mock.calls.at(-1)[1].headers)).toEqual({ accept: "application/json" });
        }
    });
});
