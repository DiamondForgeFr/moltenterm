// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The sign-in popups of a private page (#2727): the window's title names no site and no page, and the popups of a session go
// when that session is cleared. The windows, the tab view and the private sessions are fakes.

import { EventEmitter } from "node:events";
import { beforeEach, describe, expect, it, vi } from "vitest";

const Mocks = vi.hoisted(() => ({
    families: new Map<unknown, { mode: string } | null>(),
    cleared: [] as ((family: { session: unknown }) => void)[],
}));

vi.mock("./emain-window", () => ({ getWaveWindowById: () => null }));
vi.mock("./moltenterm-background", () => ({ isBackgroundMode: () => false }));
vi.mock("./moltenterm-external-links", () => ({ openExternalLink: vi.fn() }));
vi.mock("./moltenterm-i18n", () => ({ mt: (key: string) => `[${key}]` }));
vi.mock("./moltenterm-private-sessions", () => ({
    familyOfContents: (wc: { session: unknown }) => Mocks.families.get(wc.session) ?? null,
    onPrivateFamilyCleared: (listener: (family: { session: unknown }) => void) => Mocks.cleared.push(listener),
}));

import { attachWebviewWindowOpen } from "./moltenterm-popups";

type FakeContents = EventEmitter & Record<string, any>;

function fakeContents(
    id: number,
    session: object,
    url = "https://bank.invented.example/account",
    title = "Account 4242"
) {
    const wc: FakeContents = Object.assign(new EventEmitter(), {
        id,
        session,
        isDestroyed: () => false,
        getURL: () => url,
        getTitle: () => title,
        setWindowOpenHandler: vi.fn(),
        hostWebContents: null,
    });
    return wc;
}

function fakeWindow(wc: FakeContents) {
    const win: FakeContents = Object.assign(new EventEmitter(), {
        webContents: wc,
        isDestroyed: () => false,
        show: vi.fn(),
        close: vi.fn(),
        setTitle: vi.fn(),
        getParentWindow: () => null,
    });
    return win;
}

function openPopup(session: object, id: number, url?: string, title?: string) {
    const guest = fakeContents(id, session);
    const tabView: any = { webContents: { isDestroyed: () => false, send: vi.fn() }, waveWindowId: "w" };
    attachWebviewWindowOpen(tabView, guest as any);
    const popupWc = fakeContents(id + 1000, session, url, title);
    const win = fakeWindow(popupWc);
    guest.emit("did-create-window", win);
    return { guest, popupWc, win };
}

beforeEach(() => {
    Mocks.families.clear();
});

describe("the popup of a private page", () => {
    it("is titled by its mode, never by the site or the page, and keeps that title when the page names itself", () => {
        const session = {};
        Mocks.families.set(session, { mode: "private" });
        const { popupWc, win } = openPopup(session, 1);
        popupWc.emit("did-navigate", {}, "https://bank.invented.example/login");
        popupWc.emit("page-title-updated", { preventDefault: vi.fn() }, "Account 4242");
        const titles = win.setTitle.mock.calls.map(([title]: [string]) => title);
        expect(titles.length).toBeGreaterThan(0);
        for (const title of titles) {
            expect(title).toBe("[browser.private.titlePrivate]");
            expect(title).not.toMatch(/invented|Account|4242/);
        }
    });

    it("says the discreet mode for a discreet page", () => {
        const session = {};
        Mocks.families.set(session, { mode: "discreet" });
        const { popupWc, win } = openPopup(session, 2);
        popupWc.emit("did-navigate", {}, "https://bank.invented.example/");
        expect(win.setTitle).toHaveBeenLastCalledWith("[browser.private.titleDiscreet]");
    });

    it("keeps naming the site for a page of the usual session", () => {
        const session = {};
        const { popupWc, win } = openPopup(session, 3, "https://accounts.example.org/signin", "Sign in");
        popupWc.emit("did-navigate", {}, "https://accounts.example.org/signin");
        expect(win.setTitle).toHaveBeenLastCalledWith("accounts.example.org — Sign in");
    });

    it("is closed when its session is cleared, and the popups of another session stay open", () => {
        const first = {};
        const second = {};
        Mocks.families.set(first, { mode: "private" });
        Mocks.families.set(second, { mode: "private" });
        const a = openPopup(first, 10);
        const b = openPopup(first, 20);
        const other = openPopup(second, 30);
        expect(Mocks.cleared).toHaveLength(1);
        Mocks.cleared[0]({ session: first });
        expect(a.win.close).toHaveBeenCalledTimes(1);
        expect(b.win.close).toHaveBeenCalledTimes(1);
        expect(other.win.close).not.toHaveBeenCalled();
    });
});
