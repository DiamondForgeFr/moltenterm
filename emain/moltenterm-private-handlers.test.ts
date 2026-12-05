// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What each per-session handler does with a page of a private session (#2727): permissions and certificate choices are
// asked again and kept in memory for the session, never in a setting, and the site's icon is never kept.

import { EventEmitter } from "events";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const Mocks = vi.hoisted(() => {
    const made = new Map<string, any>();
    const sessionCreated: ((session: any) => void)[] = [];
    const makeSession = (name: string) => {
        const s: any = {
            name,
            setPermissionRequestHandler: (fn: any) => (s.request = fn),
            setPermissionCheckHandler: (fn: any) => (s.check = fn),
            setDevicePermissionHandler: (fn: any) => (s.device = fn),
            clearStorageData: async () => {},
            clearCache: async () => {},
            clearAuthCache: async () => {},
            clearHostResolverCache: async () => {},
            closeAllConnections: async () => {},
        };
        return s;
    };
    return {
        made,
        sessionCreated,
        defaultSession: makeSession("default"),
        fromPartition: (name: string) => {
            let s = made.get(name);
            if (s == null) {
                s = makeSession(name);
                made.set(name, s);
                for (const fn of sessionCreated) fn(s);
            }
            return s;
        },
        appListeners: new Map<string, (...args: any[]) => void>(),
        ipcListeners: new Map<string, (...args: any[]) => void>(),
        contents: new Map<number, any>(),
        setConfig: vi.fn(async (_client: any, _data: any) => {}),
    };
});

vi.mock("electron", () => ({
    session: { defaultSession: Mocks.defaultSession, fromPartition: Mocks.fromPartition },
    app: {
        on: (event: string, fn: any) => {
            if (event === "session-created") Mocks.sessionCreated.push(fn);
            else Mocks.appListeners.set(event, fn);
        },
    },
    webContents: { fromId: (id: number) => Mocks.contents.get(id) ?? null },
}));
vi.mock("@/app/store/wps", () => ({ waveEventSubscribeSingle: () => {} }));
vi.mock("@/app/store/wshclientapi", () => ({ RpcApi: { SetConfigCommand: Mocks.setConfig } }));
vi.mock("./emain-wsh", () => ({ ElectronWshClient: {} }));
vi.mock("./emain-platform", () => ({ getWaveDataDir: () => "/nonexistent-data" }));
vi.mock("./moltenterm-external-links", () => ({ allowPageExternalLaunch: async () => false }));
vi.mock("./moltenterm-popups", () => ({ isPanelPopup: () => false, popupGuestOf: () => null }));
vi.mock("./moltenterm-privileged-ipc", () => ({
    handleAppIpc: (channel: string, fn: any) => Mocks.ipcListeners.set(channel, fn),
    onAppIpc: (channel: string, fn: any) => Mocks.ipcListeners.set(channel, fn),
}));

import {
    chooseClientCertificate,
    ClientCertificateAnswerChannel,
    ClientCertificateAskChannel,
    initMoltentermClientCertificates,
    installMoltentermClientCertificateHandler,
} from "./moltenterm-client-certificates";
import { watchGuestFavicons } from "./moltenterm-favicons";
import { clearAllFamilies, familyOfBlock, releaseBlock, sessionForBlock } from "./moltenterm-private-sessions";
import {
    initMoltentermSitePermissions,
    installMoltentermSitePermissionHandlers,
    SitePermissionAnswerChannel,
    SitePermissionAskChannel,
} from "./moltenterm-site-permissions";

let nextId = 1;
function contents(type: string, url: string, host?: any, session: any = Mocks.defaultSession): any {
    const wc: any = new EventEmitter();
    wc.id = nextId++;
    wc.getType = () => type;
    wc.getURL = () => url;
    wc.mainFrame = { url };
    wc.isDestroyed = () => false;
    wc.hostWebContents = host;
    wc.session = session;
    wc.sent = [] as any[][];
    wc.send = (...args: any[]) => wc.sent.push(args);
    Mocks.contents.set(wc.id, wc);
    return wc;
}

function privateGuest(blockId: string, url: string, host: any): any {
    const { partition } = sessionForBlock(blockId);
    return contents("webview", url, host, Mocks.made.get(partition));
}

function request(wc: any, permission: string, details: any = {}): Promise<boolean> {
    return new Promise((resolve) => wc.session.request(wc, permission, resolve, details));
}

function asks(host: any, channel: string): any[][] {
    return host.sent.filter((s: any[]) => s[0] === channel);
}

async function waitFor(cond: () => boolean): Promise<void> {
    const deadline = Date.now() + 30000;
    while (!cond()) {
        if (Date.now() > deadline) {
            throw new Error("condition not met");
        }
        await new Promise((r) => setTimeout(r, 5));
    }
}

const Settings = {
    "browser:sitepermissions": {
        "meet.invented.example": { camera: "allow", microphone: "allow" },
        "ads.invented.example": { notifications: "block" },
    },
    "browser:clientcertificates": { "bank.invented.example": "sha256/remembered" },
};

const Remembered = { fingerprint: "sha256/remembered", subjectName: "CN=invented", issuerName: "CN=Root", data: "PEM" };

beforeAll(() => {
    installMoltentermSitePermissionHandlers();
    installMoltentermClientCertificateHandler();
});

beforeEach(async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    await clearAllFamilies();
    Mocks.setConfig.mockClear();
    initMoltentermSitePermissions({ settings: Settings } as any);
    initMoltentermClientCertificates({ settings: Settings } as any);
});

describe("site permissions in a private session (#2727)", () => {
    it("hooks a private session when it is made, like every other", () => {
        const { partition } = sessionForBlock("hooked");
        const session = Mocks.made.get(partition);
        expect(session.request).toBeTypeOf("function");
        expect(session.check).toBeTypeOf("function");
        expect(session.device()).toBe(false);
    });

    it("asks again for what the settings remember as allowed, where a normal page is let in", async () => {
        const host = contents("browserView", "file:///app/index.html");
        const normal = contents("webview", "https://meet.invented.example/room", host);
        expect(
            await request(normal, "media", {
                mediaTypes: ["video", "audio"],
                requestingUrl: "https://meet.invented.example/room",
            })
        ).toBe(true);
        expect(asks(host, SitePermissionAskChannel)).toHaveLength(0);
        const guest = privateGuest("p1", "https://meet.invented.example/room", host);
        void request(guest, "media", {
            mediaTypes: ["video", "audio"],
            requestingUrl: "https://meet.invented.example/room",
        });
        await waitFor(() => asks(host, SitePermissionAskChannel).length === 1);
        expect(asks(host, SitePermissionAskChannel)[0].slice(3)).toEqual([
            "meet.invented.example",
            ["camera", "microphone"],
        ]);
    });

    it("keeps the answer for the session only: not in a setting, and gone when the session is", async () => {
        const host = contents("browserView", "file:///app/index.html");
        const guest = privateGuest("p2", "https://meet.invented.example/room", host);
        const details = { mediaTypes: ["video"], requestingUrl: "https://meet.invented.example/room" };
        const granted = request(guest, "media", details);
        await waitFor(() => asks(host, SitePermissionAskChannel).length === 1);
        const [, requestId] = asks(host, SitePermissionAskChannel)[0];
        Mocks.ipcListeners.get(SitePermissionAnswerChannel)(
            { sender: host, senderFrame: host.mainFrame },
            requestId,
            "allow"
        );
        expect(await granted).toBe(true);
        expect(Mocks.setConfig).not.toHaveBeenCalled();
        expect(familyOfBlock("p2").permissions).toEqual({ "meet.invented.example": { camera: "allow" } });
        expect(guest.session.check(guest, "media", "https://meet.invented.example", { mediaType: "video" })).toBe(true);
        expect(await request(guest, "media", details)).toBe(true);
        await releaseBlock("p2");
        expect(familyOfBlock("p2")).toBeNull();
        const again = privateGuest("p2", "https://meet.invented.example/room", host);
        expect(again.session).not.toBe(guest.session);
        void request(again, "media", details);
        await waitFor(() => asks(host, SitePermissionAskChannel).length === 2);
    });

    it("keeps a block remembered in the settings", async () => {
        const host = contents("browserView", "file:///app/index.html");
        const guest = privateGuest("p3", "https://ads.invented.example/", host);
        expect(await request(guest, "notifications", { requestingUrl: "https://ads.invented.example/" })).toBe(false);
        expect(asks(host, SitePermissionAskChannel)).toHaveLength(0);
    });

    it("does not let one private session's answer reach another's, nor a normal page's", async () => {
        const host = contents("browserView", "file:///app/index.html");
        const a = privateGuest("pa", "https://new.invented.example/", host);
        const granted = request(a, "geolocation", { requestingUrl: "https://new.invented.example/" });
        await waitFor(() => asks(host, SitePermissionAskChannel).length === 1);
        const [, requestId] = asks(host, SitePermissionAskChannel)[0];
        Mocks.ipcListeners.get(SitePermissionAnswerChannel)(
            { sender: host, senderFrame: host.mainFrame },
            requestId,
            "allow"
        );
        expect(await granted).toBe(true);
        const b = privateGuest("pb", "https://new.invented.example/", host);
        expect(b.session.check(b, "geolocation", "https://new.invented.example", {})).toBe(false);
        const normal = contents("webview", "https://new.invented.example/", host);
        expect(normal.session.check(normal, "geolocation", "https://new.invented.example", {})).toBe(false);
    });
});

describe("client certificates in a private session (#2727)", () => {
    const list = [Remembered];

    it("never presents the certificate the settings remember for the site, and asks", async () => {
        const host = contents("browserView", "file:///app/index.html");
        const normal = contents("webview", "https://bank.invented.example/", host);
        expect(
            (await chooseClientCertificate(normal, "https://bank.invented.example/", list as any))?.fingerprint
        ).toBe("sha256/remembered");
        const guest = privateGuest("c1", "https://bank.invented.example/", host);
        void chooseClientCertificate(guest, "https://bank.invented.example/", list as any);
        await waitFor(() => asks(host, ClientCertificateAskChannel).length === 1);
    });

    it("keeps the choice in the session, not in a setting", async () => {
        const host = contents("browserView", "file:///app/index.html");
        const guest = privateGuest("c2", "https://bank.invented.example/", host);
        const picked = chooseClientCertificate(guest, "https://bank.invented.example/", list as any);
        await waitFor(() => asks(host, ClientCertificateAskChannel).length === 1);
        const [, requestId] = asks(host, ClientCertificateAskChannel)[0];
        Mocks.ipcListeners.get(ClientCertificateAnswerChannel)(
            { sender: host, senderFrame: host.mainFrame },
            requestId,
            "use",
            "sha256/remembered"
        );
        expect((await picked)?.fingerprint).toBe("sha256/remembered");
        expect(Mocks.setConfig).not.toHaveBeenCalled();
        expect(familyOfBlock("c2").certificates).toEqual({ "bank.invented.example": "sha256/remembered" });
        expect((await chooseClientCertificate(guest, "https://bank.invented.example/", list as any))?.fingerprint).toBe(
            "sha256/remembered"
        );
    });
});

describe("the site's icon in a private session (#2727)", () => {
    it("is not watched on a private page, and is on a normal one", () => {
        const host = contents("browserView", "file:///app/index.html");
        const normal = contents("webview", "https://site.invented.example/", host);
        watchGuestFavicons(normal);
        expect(normal.listenerCount("page-favicon-updated")).toBe(1);
        const guest = privateGuest("f1", "https://site.invented.example/", host);
        watchGuestFavicons(guest);
        expect(guest.listenerCount("page-favicon-updated")).toBe(0);
    });
});
