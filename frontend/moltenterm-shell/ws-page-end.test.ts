// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { WSControl } from "@/app/store/ws";
import { waitForNativeWebSocket } from "@/util/wsutil";
import type { AddressInfo } from "net";
import { afterEach, describe, expect, it } from "vitest";
import { WebSocketServer } from "ws";
import { CloseSocketFnName, closeSocketWhenPageEnds } from "./ws-page-end";

const Deadline = 30_000;

function makePage() {
    const listeners: ((e: PageTransitionEvent) => void)[] = [];
    return {
        addEventListener(type: "pagehide", listener: (e: PageTransitionEvent) => void) {
            expect(type).toBe("pagehide");
            listeners.push(listener);
        },
        hide(persisted: boolean) {
            for (const fn of listeners) {
                fn({ persisted } as PageTransitionEvent);
            }
        },
    } as any;
}

function waitFor(cond: () => boolean, what: string): Promise<void> {
    const started = Date.now();
    return new Promise((resolve, reject) => {
        const tick = () => {
            if (cond()) {
                resolve();
                return;
            }
            if (Date.now() - started > Deadline) {
                reject(new Error(`never: ${what}`));
                return;
            }
            setTimeout(tick, 5);
        };
        tick();
    });
}

// A real socket server standing for wavesrv: it records each connection and the close code it reads.
async function startServer() {
    const server = new WebSocketServer({ port: 0, host: "127.0.0.1" });
    await new Promise<void>((resolve) => server.once("listening", () => resolve()));
    const closes: number[] = [];
    let connections = 0;
    server.on("connection", (sock) => {
        connections++;
        sock.on("close", (code) => closes.push(code));
    });
    const port = (server.address() as AddressInfo).port;
    return {
        url: `ws://127.0.0.1:${port}`,
        closes,
        connections: () => connections,
        stop: () =>
            new Promise<void>((resolve) => {
                for (const client of server.clients) {
                    client.terminate();
                }
                server.close(() => resolve());
            }),
    };
}

let stopServer: () => Promise<void> = null;

afterEach(async () => {
    await stopServer?.();
    stopServer = null;
});

// #2900: main asks a tab's renderer to close its socket before it closes the renderer, so wavesrv reads a close frame,
// not the 1006 of a renderer gone under the socket.
describe("WSControl.shutdownAndWait", () => {
    it(
        "closes this socket with a close frame, waits for the handshake, and never reconnects",
        async () => {
            await waitForNativeWebSocket();
            const server = await startServer();
            stopServer = server.stop;
            const ws = new WSControl(server.url, "tab:test", () => {});
            ws.connectNow("test");
            await waitFor(() => ws.open, "the socket opened");
            await ws.shutdownAndWait();
            await waitFor(() => server.closes.length === 1, "the server read the close");
            expect(server.closes).toEqual([1005]);
            expect(ws.noReconnect).toBe(true);
            ws.reconnect();
            ws.connectNow("again");
            expect(server.connections()).toBe(1);
            clearInterval(ws.pingTimer);
        },
        Deadline * 2
    );

    it("answers at once, and shutdown does not throw, for a socket that never connected", async () => {
        const ws = new WSControl("ws://127.0.0.1:1", "tab:test", () => {});
        clearInterval(ws.pingTimer);
        await ws.shutdownAndWait();
        expect(() => ws.shutdown()).not.toThrow();
        expect(ws.noReconnect).toBe(true);
    });
});

describe("closeSocketWhenPageEnds", () => {
    it("lets main close the socket and wait for it", async () => {
        const page = makePage();
        let waited = 0;
        closeSocketWhenPageEnds({ shutdown: () => {}, shutdownAndWait: async () => void waited++ }, page);
        await page[CloseSocketFnName]();
        expect(waited).toBe(1);
    });

    it("closes the socket, for good, when the page unloads (a reload)", () => {
        const page = makePage();
        let shutdowns = 0;
        closeSocketWhenPageEnds({ shutdown: () => shutdowns++, shutdownAndWait: async () => {} }, page);
        expect(shutdowns).toBe(0);
        page.hide(false);
        expect(shutdowns).toBe(1);
    });

    it("keeps the socket of a page kept to come back (back/forward cache)", () => {
        const page = makePage();
        let shutdowns = 0;
        closeSocketWhenPageEnds({ shutdown: () => shutdowns++, shutdownAndWait: async () => {} }, page);
        page.hide(true);
        expect(shutdowns).toBe(0);
    });

    it("does nothing without a socket", () => {
        const page = makePage();
        closeSocketWhenPageEnds(null, page);
        expect(page[CloseSocketFnName]).toBeUndefined();
        page.hide(false);
    });
});
