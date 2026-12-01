// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { EventEmitter } from "events";
import { readFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { configurePrivilegedIpc } from "./moltenterm-privileged-ipc";

const Mocks = vi.hoisted(() => ({
    appListeners: new Map<string, (...args: any[]) => void>(),
    ipcListeners: new Map<string, (...args: any[]) => void>(),
    contents: new Map<number, any>(),
    popupGuests: new Map<number, any>(),
    rpcCalls: [] as any[][],
}));

vi.mock("electron", () => ({
    session: {
        defaultSession: {
            setPermissionRequestHandler() {},
            setPermissionCheckHandler() {},
            setDevicePermissionHandler() {},
        },
    },
    app: { on: (event: string, fn: any) => Mocks.appListeners.set(event, fn) },
    ipcMain: { on: (channel: string, fn: any) => Mocks.ipcListeners.set(channel, fn) },
    webContents: { fromId: (id: number) => Mocks.contents.get(id) ?? null },
}));
vi.mock("@/app/store/wps", () => ({ waveEventSubscribeSingle: () => {} }));
// Any call of the RPC client is recorded: the password must never be in one.
vi.mock("@/app/store/wshclientapi", () => ({
    RpcApi: new Proxy(
        {},
        {
            get:
                (_t, name) =>
                (...args: any[]) =>
                    Mocks.rpcCalls.push([String(name), ...args]),
        }
    ),
}));
vi.mock("./emain-wsh", () => ({ ElectronWshClient: {} }));
vi.mock("./moltenterm-external-links", () => ({ allowPageExternalLaunch: async () => false }));
vi.mock("./moltenterm-popups", () => ({
    isPanelPopup: (id: number) => Mocks.popupGuests.has(id),
    popupGuestOf: (id: number) => Mocks.popupGuests.get(id) ?? null,
}));

import {
    HttpAuthAnswerChannel,
    HttpAuthAskChannel,
    HttpAuthDoneChannel,
    installMoltentermHttpAuthHandler,
    pendingHttpAuthOf,
} from "./moltenterm-http-auth";
import { httpAuthStateOf, onHttpAuthAsked } from "./moltenterm-http-auth-agent";

const Password = "pw-2726-☃-secret";
const User = "camille.martin";

let nextId = 1;
function contents(type: string, url: string, host?: any): any {
    const wc: any = new EventEmitter();
    wc.id = nextId++;
    wc.getType = () => type;
    wc.getURL = () => url;
    wc.mainFrame = { url };
    wc.isDestroyed = () => false;
    wc.hostWebContents = host;
    wc.sent = [] as any[][];
    wc.send = (...args: any[]) => wc.sent.push(args);
    Mocks.contents.set(wc.id, wc);
    return wc;
}

function tab(url = "https://intranet.exemple.dev/"): { host: any; guest: any } {
    const host = contents("browserView", "file:///app/index.html");
    return { host, guest: contents("webview", url, host) };
}

type Challenge = {
    url?: string;
    navigation?: boolean;
    first?: boolean;
    proxy?: boolean;
    host?: string;
    port?: number;
    realm?: string;
    scheme?: string;
};

// What Electron does: an event to prevent, and a callback that settles the request.
function challenge(wc: any, c: Challenge = {}) {
    const event = { preventDefault: vi.fn() };
    const callback = vi.fn();
    const url = c.url ?? "https://intranet.exemple.dev/private";
    Mocks.appListeners.get("login")(
        event,
        wc,
        { url, pid: 1, isRequestForNavigation: c.navigation ?? true, firstAuthAttempt: c.first ?? true },
        {
            isProxy: c.proxy ?? false,
            scheme: c.scheme ?? "basic",
            host: c.host ?? "intranet.exemple.dev",
            port: c.port ?? 443,
            realm: c.realm ?? "Recette, accès restreint",
        },
        callback
    );
    return { event, callback };
}

function asks(host: any): any[][] {
    return host.sent.filter((s: any[]) => s[0] === HttpAuthAskChannel);
}

function dones(host: any): any[][] {
    return host.sent.filter((s: any[]) => s[0] === HttpAuthDoneChannel);
}

function answer(sender: any, requestId: string, decision: string, user?: string, pass?: string): void {
    Mocks.ipcListeners.get(HttpAuthAnswerChannel)(
        { sender, senderFrame: sender.mainFrame },
        requestId,
        decision,
        user,
        pass
    );
}

function navigate(wc: any): void {
    wc.emit("did-start-navigation", { isMainFrame: true, isSameDocument: false });
}

beforeAll(() => {
    configurePrivilegedIpc(
        (event) =>
            Mocks.contents.get(event.sender.id) === event.sender &&
            event.sender.getType() === "browserView" &&
            event.senderFrame === event.sender.mainFrame &&
            event.senderFrame.url === "file:///app/index.html"
    );
    installMoltentermHttpAuthHandler();
});

beforeEach(() => {
    Mocks.popupGuests.clear();
    Mocks.rpcCalls.length = 0;
});

afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
});

describe("HTTP authentication in the browser panel (#2726)", () => {
    it("prevents the default at once and asks in the tab, with the host, the scheme and nothing of the server's own text", () => {
        const { host, guest } = tab();
        const { event, callback } = challenge(guest);
        expect(event.preventDefault).toHaveBeenCalledTimes(1);
        expect(callback).not.toHaveBeenCalled();
        expect(asks(host)).toHaveLength(1);
        const [, requestId, guestId, ask] = asks(host)[0];
        expect(typeof requestId).toBe("string");
        expect(guestId).toBe(guest.id);
        expect(ask).toEqual({
            requestid: requestId,
            host: "intranet.exemple.dev",
            proxy: false,
            scheme: "https",
            site: "",
            refused: false,
            left: 3,
            user: "",
        });
        expect(JSON.stringify(asks(host))).not.toContain("restreint");
    });

    it("names a port that is not the scheme's own, and a plain http page", () => {
        const { host, guest } = tab("http://recette.exemple.dev:8080/");
        challenge(guest, { url: "http://recette.exemple.dev:8080/", host: "recette.exemple.dev", port: 8080 });
        expect(asks(host)[0][3]).toMatchObject({ host: "recette.exemple.dev:8080", scheme: "http", proxy: false });
    });

    it("shows a host that mixes scripts in its ASCII form", () => {
        const { host, guest } = tab();
        challenge(guest, { host: "intrаnet.exemple.dev" });
        expect(asks(host)[0][3].host).toBe("xn--intrnet-5fg.exemple.dev");
    });

    it("cancels with no argument when the user cancels, and tells the tab the question is gone", () => {
        const { host, guest } = tab();
        const { callback } = challenge(guest);
        const requestId = asks(host)[0][1];
        answer(host, requestId, "dismiss");
        expect(callback).toHaveBeenCalledTimes(1);
        expect(callback.mock.calls[0]).toEqual([]);
        expect(dones(host)).toEqual([[HttpAuthDoneChannel, requestId]]);
    });

    it("gives the credentials to the one request, once", () => {
        const { host, guest } = tab();
        const { callback } = challenge(guest);
        const requestId = asks(host)[0][1];
        answer(host, requestId, "signin", User, Password);
        answer(host, requestId, "signin", User, Password);
        expect(callback).toHaveBeenCalledTimes(1);
        expect(callback).toHaveBeenCalledWith(User, Password);
        expect(dones(host)).toHaveLength(1);
    });

    it("accepts an empty user name: some proxies take one", () => {
        const { host, guest } = tab();
        const { callback } = challenge(guest);
        answer(host, asks(host)[0][1], "signin", "", Password);
        expect(callback).toHaveBeenCalledWith("", Password);
    });

    it("asks again after a refusal, keeps the user name and counts the tries", () => {
        const { host, guest } = tab();
        const first = challenge(guest);
        answer(host, asks(host)[0][1], "signin", User, "wrong-1");
        expect(first.callback).toHaveBeenCalledWith(User, "wrong-1");
        const second = challenge(guest, { first: false });
        expect(asks(host)).toHaveLength(2);
        expect(asks(host)[1][3]).toMatchObject({ refused: true, left: 2, user: User });
        answer(host, asks(host)[1][1], "signin", User, "wrong-2");
        expect(second.callback).toHaveBeenCalledWith(User, "wrong-2");
        challenge(guest, { first: false });
        expect(asks(host)[2][3]).toMatchObject({ refused: true, left: 1, user: User });
    });

    it("cancels the third refusal without asking, and stays silent until the page is loaded again", () => {
        const { host, guest } = tab();
        challenge(guest);
        answer(host, asks(host)[0][1], "signin", User, "wrong-1");
        challenge(guest, { first: false });
        answer(host, asks(host)[1][1], "signin", User, "wrong-2");
        challenge(guest, { first: false });
        answer(host, asks(host)[2][1], "signin", User, "wrong-3");
        const third = challenge(guest, { first: false });
        expect(third.callback.mock.calls).toEqual([[]]);
        expect(asks(host)).toHaveLength(3);
        const fourth = challenge(guest);
        expect(fourth.callback.mock.calls).toEqual([[]]);
        expect(asks(host)).toHaveLength(3);
        navigate(guest);
        challenge(guest);
        expect(asks(host)).toHaveLength(4);
        expect(asks(host)[3][3]).toMatchObject({ refused: false, left: 3, user: "" });
    });

    it("counts one wrong password once, whatever number of requests it was refused for", () => {
        const { host, guest } = tab();
        const a = challenge(guest, { navigation: false, url: "https://intranet.exemple.dev/a.js" });
        const b = challenge(guest, { navigation: false, url: "https://intranet.exemple.dev/b.js" });
        expect(asks(host)).toHaveLength(1);
        answer(host, asks(host)[0][1], "signin", User, "wrong");
        expect(a.callback).toHaveBeenCalledWith(User, "wrong");
        expect(b.callback).toHaveBeenCalledWith(User, "wrong");
        challenge(guest, { first: false, navigation: false, url: "https://intranet.exemple.dev/a.js" });
        challenge(guest, { first: false, navigation: false, url: "https://intranet.exemple.dev/b.js" });
        expect(asks(host)).toHaveLength(2);
        expect(asks(host)[1][3]).toMatchObject({ refused: true, left: 2 });
    });

    it("does not raise the dialog again for the page's other requests after the user cancelled", () => {
        const { host, guest } = tab();
        challenge(guest);
        answer(host, asks(host)[0][1], "dismiss");
        const later = challenge(guest, { navigation: false, url: "https://intranet.exemple.dev/api.json" });
        expect(later.callback.mock.calls).toEqual([[]]);
        expect(asks(host)).toHaveLength(1);
        navigate(guest);
        challenge(guest);
        expect(asks(host)).toHaveLength(2);
    });

    it("asks for the proxy, naming it and the page it was asked for", () => {
        const { host, guest } = tab("https://docs.exemple.dev/");
        challenge(guest, {
            proxy: true,
            host: "proxy.exemple.dev",
            port: 3128,
            url: "https://docs.exemple.dev/guide",
            navigation: false,
        });
        expect(asks(host)[0][3]).toMatchObject({
            host: "proxy.exemple.dev:3128",
            proxy: true,
            scheme: "https",
            site: "docs.exemple.dev",
        });
    });

    it("cancels a sub-resource of another origin without asking, and asks for the page's own", () => {
        const { host, guest } = tab();
        const foreign = challenge(guest, {
            navigation: false,
            url: "https://tracker.exemple.dev/pixel.gif",
            host: "tracker.exemple.dev",
        });
        expect(foreign.event.preventDefault).toHaveBeenCalled();
        expect(foreign.callback.mock.calls).toEqual([[]]);
        expect(asks(host)).toEqual([]);
        challenge(guest, { navigation: false, url: "https://intranet.exemple.dev/api.json" });
        expect(asks(host)).toHaveLength(1);
    });

    it("gives MoltenTerm's own renderers and requests from no page the cancel", () => {
        const app = contents("browserView", "file:///app/index.html");
        const own = challenge(app);
        expect(own.event.preventDefault).toHaveBeenCalled();
        expect(own.callback.mock.calls).toEqual([[]]);
        const none = challenge(null);
        expect(none.event.preventDefault).toHaveBeenCalled();
        expect(none.callback.mock.calls).toEqual([[]]);
        expect(app.sent).toEqual([]);
    });

    it("never asks for a page nothing shows a question for", () => {
        const orphan = contents("webview", "https://intranet.exemple.dev/");
        expect(challenge(orphan).callback.mock.calls).toEqual([[]]);
        const destroyedHost = contents("browserView", "file:///app/index.html");
        const guest = contents("webview", "https://intranet.exemple.dev/", destroyedHost);
        destroyedHost.isDestroyed = () => true;
        expect(challenge(guest).callback.mock.calls).toEqual([[]]);
    });

    it("asks a popup's question in its opener's tab", () => {
        const { host, guest } = tab();
        const popup = contents("window", "https://intranet.exemple.dev/popup");
        Mocks.popupGuests.set(popup.id, guest);
        const { callback } = challenge(popup);
        expect(asks(host)).toHaveLength(1);
        expect(asks(host)[0][2]).toBe(guest.id);
        answer(host, asks(host)[0][1], "signin", User, Password);
        expect(callback).toHaveBeenCalledWith(User, Password);
    });

    it("asks one question for the requests of the same server at once, and answers them all", () => {
        const { host, guest } = tab();
        const first = challenge(guest);
        const second = challenge(guest, { navigation: false, url: "https://intranet.exemple.dev/app.css" });
        expect(asks(host)).toHaveLength(1);
        answer(host, asks(host)[0][1], "signin", User, Password);
        expect(first.callback).toHaveBeenCalledWith(User, Password);
        expect(second.callback).toHaveBeenCalledWith(User, Password);
        const other = challenge(guest, { realm: "Another realm" });
        expect(other.callback).not.toHaveBeenCalled();
        expect(asks(host)).toHaveLength(2);
    });

    it("accepts the answer from the tab's window only", () => {
        const { host, guest } = tab();
        const { callback } = challenge(guest);
        const requestId = asks(host)[0][1];
        answer(contents("browserView", "file:///app/index.html"), requestId, "signin", User, Password);
        answer(guest, requestId, "signin", User, Password);
        answer(contents("browserView", "https://evil.example/"), requestId, "signin", User, Password);
        expect(callback).not.toHaveBeenCalled();
        answer(host, requestId, "dismiss");
        expect(callback.mock.calls).toEqual([[]]);
    });

    it("takes a malformed answer for a cancel", () => {
        const cases: [string, any, any][] = [
            ["signin", 12, Password],
            ["signin", User, { toString: () => Password }],
            ["signin", User, undefined],
            ["signin", User, "x".repeat(4097)],
            ["signin", "x".repeat(4097), Password],
            ["approve", User, Password],
        ];
        for (const [decision, user, pass] of cases) {
            const { host, guest } = tab();
            const { callback } = challenge(guest);
            answer(host, asks(host)[0][1], decision, user, pass);
            expect(callback.mock.calls, JSON.stringify([decision, typeof user, typeof pass])).toEqual([[]]);
        }
    });

    it("takes the longest credential it accepts", () => {
        const { host, guest } = tab();
        const { callback } = challenge(guest);
        answer(host, asks(host)[0][1], "signin", "u".repeat(4096), "p".repeat(4096));
        expect(callback).toHaveBeenCalledWith("u".repeat(4096), "p".repeat(4096));
    });

    it("withdraws the question when the page moves on, closes, or its window is gone", () => {
        const { host, guest } = tab();
        const moved = challenge(guest);
        guest.emit("did-start-navigation", { isMainFrame: false, isSameDocument: false });
        guest.emit("did-start-navigation", { isMainFrame: true, isSameDocument: true });
        expect(dones(host)).toHaveLength(0);
        navigate(guest);
        expect(moved.callback.mock.calls).toEqual([[]]);
        expect(dones(host)).toEqual([[HttpAuthDoneChannel, asks(host)[0][1]]]);

        const closed = challenge(guest);
        guest.emit("destroyed");
        expect(closed.callback.mock.calls).toEqual([[]]);

        const second = tab();
        const reloaded = challenge(second.guest);
        navigate(second.host);
        expect(reloaded.callback.mock.calls).toEqual([[]]);

        const third = tab();
        const gone = challenge(third.guest);
        third.host.emit("destroyed");
        expect(gone.callback.mock.calls).toEqual([[]]);

        const fourth = tab();
        const crashed = challenge(fourth.guest);
        fourth.host.emit("render-process-gone");
        expect(crashed.callback.mock.calls).toEqual([[]]);
    });

    it("cancels the request when nobody answers", () => {
        vi.useFakeTimers();
        vi.spyOn(console, "log").mockImplementation(() => {});
        const { host, guest } = tab();
        const { callback } = challenge(guest);
        expect(asks(host)).toHaveLength(1);
        vi.advanceTimersByTime(5 * 60 * 1000 - 1);
        expect(callback).not.toHaveBeenCalled();
        vi.advanceTimersByTime(2);
        expect(callback.mock.calls).toEqual([[]]);
        expect(dones(host)).toHaveLength(1);
    });

    it("leaves no listener on a tab that was answered", () => {
        const { host, guest } = tab();
        const before = guest.listenerCount("did-start-navigation");
        challenge(guest);
        answer(host, asks(host)[0][1], "dismiss");
        expect(guest.listenerCount("did-start-navigation")).toBe(before + 1);
        expect(guest.listenerCount("destroyed")).toBe(1);
        expect(host.listenerCount("did-start-navigation")).toBe(0);
        expect(host.listenerCount("destroyed")).toBe(0);
        expect(host.listenerCount("render-process-gone")).toBe(0);
    });

    it("cancels, never throws into Electron, when the window does not take the question", () => {
        vi.spyOn(console, "log").mockImplementation(() => {});
        const { host, guest } = tab();
        host.send = () => {
            throw new Error(`boom ${Password}`);
        };
        const { callback } = challenge(guest);
        expect(callback.mock.calls).toEqual([[]]);
        expect(pendingHttpAuthOf(guest.id)).toBeNull();
    });
});

// A server of the test's own, on this computer, that wants invented Basic credentials: it plays Chromium's side of the
// exchange (a 401, the credentials given to the callback sent again, a 401 again with firstAuthAttempt false).
describe("against a local server that asks for credentials (#2726)", () => {
    const Wanted = "Basic " + Buffer.from(`${User}:${Password}`).toString("base64");
    let server: http.Server;
    let port = 0;

    beforeAll(async () => {
        server = http.createServer((req, res) => {
            if (req.headers.authorization === Wanted) {
                res.writeHead(200, { "Content-Type": "text/plain" });
                res.end("the page");
                return;
            }
            res.writeHead(401, { "WWW-Authenticate": 'Basic realm="Recette"', "Content-Type": "text/plain" });
            res.end("This site is locked.");
        });
        await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
        port = (server.address() as AddressInfo).port;
    });

    afterAll(async () => {
        server.closeAllConnections();
        await new Promise<void>((resolve) => server.close(() => resolve()));
    });

    const get = async (credentials?: [string, string]): Promise<{ status: number; www: string | null }> => {
        const headers: Record<string, string> = { Connection: "close" };
        if (credentials != null) {
            headers.Authorization = "Basic " + Buffer.from(`${credentials[0]}:${credentials[1]}`).toString("base64");
        }
        const response = await fetch(`http://127.0.0.1:${port}/private`, { headers });
        await response.text();
        return { status: response.status, www: response.headers.get("www-authenticate") };
    };

    it("signs in after one refusal: the second try gets the page", async () => {
        const { host, guest } = tab(`http://127.0.0.1:${port}/`);
        const url = `http://127.0.0.1:${port}/private`;
        const ask = (first: boolean) =>
            challenge(guest, { url, host: "127.0.0.1", port, first, realm: "Recette", navigation: true });

        const locked = await get();
        expect(locked.status).toBe(401);
        expect(locked.www).toContain("Basic");
        const first = ask(true);
        expect(asks(host)[0][3]).toMatchObject({ host: `127.0.0.1:${port}`, scheme: "http", proxy: false });
        answer(host, asks(host)[0][1], "signin", User, "not-the-password");
        const refused = await get(first.callback.mock.calls[0] as [string, string]);
        expect(refused.status).toBe(401);

        const second = ask(false);
        expect(asks(host)[1][3]).toMatchObject({ refused: true, left: 2, user: User });
        answer(host, asks(host)[1][1], "signin", User, Password);
        const accepted = await get(second.callback.mock.calls[0] as [string, string]);
        expect(accepted.status).toBe(200);
    });

    it("gives up after three refusals, and the page shows what the server sent", async () => {
        const { host, guest } = tab(`http://127.0.0.1:${port}/`);
        const url = `http://127.0.0.1:${port}/private`;
        let outcome = { status: 0, www: null as string | null };
        let tries = 0;
        let callback = challenge(guest, { url, host: "127.0.0.1", port, first: true }).callback;
        while (asks(host).length > tries) {
            answer(host, asks(host)[tries][1], "signin", User, `wrong-${tries}`);
            outcome = await get(callback.mock.calls[0] as [string, string]);
            expect(outcome.status).toBe(401);
            tries++;
            callback = challenge(guest, { url, host: "127.0.0.1", port, first: false }).callback;
        }
        expect(tries).toBe(3);
        expect(callback.mock.calls).toEqual([[]]);
        const body = await get();
        expect(body.status).toBe(401);
    });
});

describe("what an agent learns of a sign-in (#2726)", () => {
    it("hears when its tab is asked, and reads a host and nothing else", () => {
        const { host, guest } = tab();
        const heard: number[] = [];
        const off = onHttpAuthAsked((id) => heard.push(id));
        expect(httpAuthStateOf(guest.id)).toEqual({ waiting: false, host: "" });
        challenge(guest);
        expect(heard).toEqual([guest.id]);
        expect(httpAuthStateOf(guest.id)).toEqual({ waiting: true, host: "intranet.exemple.dev" });
        expect(Object.keys(httpAuthStateOf(guest.id)).sort()).toEqual(["host", "waiting"]);
        answer(host, asks(host)[0][1], "signin", User, Password);
        expect(httpAuthStateOf(guest.id)).toEqual({ waiting: false, host: "" });
        off();
        challenge(guest);
        expect(heard).toEqual([guest.id]);
    });
});

describe("the password goes only to Electron's callback (#2726)", () => {
    it("is in no log, no message to a window, no RPC and no question, through a refusal and a sign-in", () => {
        const logs: unknown[][] = [];
        for (const method of ["log", "info", "warn", "error", "debug"] as const) {
            vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
                logs.push(args);
            });
        }
        const { host, guest } = tab();
        const wrong = "wrong-" + Password;
        const first = challenge(guest);
        answer(host, asks(host)[0][1], "signin", User, wrong);
        expect(first.callback).toHaveBeenCalledWith(User, wrong);
        const retry = challenge(guest, { first: false });
        expect(asks(host)[1][3].user).toBe(User);
        answer(host, asks(host)[1][1], "signin", User, Password);
        expect(retry.callback).toHaveBeenCalledWith(User, Password);
        const timedOut = challenge(guest, { realm: `other ${Password}` });
        guest.emit("destroyed");
        expect(timedOut.callback.mock.calls).toEqual([[]]);

        const everywhere = JSON.stringify({
            logs,
            sent: host.sent,
            guest: guest.sent,
            rpc: Mocks.rpcCalls,
            state: httpAuthStateOf(guest.id),
            pending: pendingHttpAuthOf(guest.id),
        });
        expect(everywhere).not.toContain(Password);
        expect(everywhere).not.toContain("wrong-");
        const callbackArgs = JSON.stringify([first.callback.mock.calls, retry.callback.mock.calls]);
        expect(callbackArgs).toContain(Password);
        expect(Mocks.rpcCalls).toEqual([]);
    });
});

describe("the source of the handler", () => {
    const source = readFileSync("emain/moltenterm-http-auth.ts", "utf8");

    it("logs only fixed sentences: never an argument, an object or an error", () => {
        const calls = Array.from(source.matchAll(/console\.\w+\(/g));
        const fixed = Array.from(source.matchAll(/console\.\w+\(\s*"[^"$`\\]*"\s*\)/g));
        expect(calls.length).toBeGreaterThan(0);
        expect(fixed.length).toBe(calls.length);
    });

    it("reaches for no RPC client, setting, store or file", () => {
        for (const word of [
            "RpcApi",
            "ElectronWshClient",
            "wshclientapi",
            "SetConfigCommand",
            "localStorage",
            "writeFile",
            "appendFile",
            "globalStore",
            "electron.session",
        ]) {
            expect(source, word).not.toContain(word);
        }
    });

    it("never names the password except to hand it to the callback", () => {
        const uses = source.split("\n").filter((line) => /\bpass\b/.test(line) && !/^\s*\/\//.test(line));
        for (const line of uses) {
            expect(line, line).toMatch(
                /answer\.pass|pass: unknown|validHttpAuthAnswer\(decision, user, pass\)|\(username, password\)|callback\(username, password\)/
            );
        }
    });
});
