// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Electron main loads only the interface language it resolves (#2854) and loads another one when app:language changes,
// without a restart. Each test starts from a fresh module graph, without the test setup's dictionaries (what main
// starts with).

import { beforeEach, describe, expect, it, vi } from "vitest";

type Core = typeof import("../frontend/moltenterm-shell/i18n/i18n-core");
type Main = typeof import("./moltenterm-i18n");

const Timeout = 60_000;

let core: Core;
let main: Main;
let osLanguages: string[];
let ipc: Map<string, (event: any, ...args: any[]) => void>;
let configHandler: (event: any) => void;

beforeEach(async () => {
    vi.resetModules();
    osLanguages = ["en-US"];
    ipc = new Map();
    configHandler = null;
    vi.doMock("electron", () => ({ app: { getPreferredSystemLanguages: () => osLanguages } }));
    vi.doMock("./moltenterm-privileged-ipc", () => ({
        onAppIpc: (channel: string, listener: (event: any, ...args: any[]) => void) => ipc.set(channel, listener),
    }));
    vi.doMock("@/app/store/wps", () => ({
        waveEventSubscribeSingle: (sub: { handler: (event: any) => void }) => {
            configHandler = sub.handler;
        },
    }));
    core = await import("../frontend/moltenterm-shell/i18n/i18n-core");
    main = await import("./moltenterm-i18n");
    main.initMoltentermI18nIpc();
}, Timeout);

function config(language?: string): FullConfigType {
    return { settings: language == null ? {} : { "app:language": language } } as unknown as FullConfigType;
}

describe("the main process dictionaries (#2854)", () => {
    it("knows the shipped languages without loading any", () => {
        expect(core.availableLanguageCodes()).toEqual(["en", "fr"]);
        expect(core.isLanguageLoaded("en")).toBe(false);
        expect(core.isLanguageLoaded("fr")).toBe(false);
    });

    it("loads English alone for an English interface", async () => {
        await main.initMoltentermI18n(config());
        expect(main.mainLocale()).toBe("en");
        expect(main.mt("language.name")).toBe("English");
        expect(core.isLanguageLoaded("en")).toBe(true);
        expect(core.isLanguageLoaded("fr")).toBe(false);
    });

    it("loads French alone for a French setting", async () => {
        await main.initMoltentermI18n(config("fr"));
        expect(main.mainLocale()).toBe("fr");
        expect(main.mt("language.name")).toBe("Français");
        expect(core.isLanguageLoaded("fr")).toBe(true);
        expect(core.isLanguageLoaded("en")).toBe(false);
    });

    it("follows the OS when the setting is unset", async () => {
        osLanguages = ["fr-FR", "en"];
        await main.initMoltentermI18n(config());
        expect(main.mainLocale()).toBe("fr");
        expect(main.mt("language.name")).toBe("Français");
        expect(core.isLanguageLoaded("en")).toBe(false);
    });

    it("loads the language of the launch settings before the first config, without announcing it", async () => {
        const listener = vi.fn();
        main.onMainLocaleChange(listener);
        await main.preloadMainLanguage("fr");
        expect(core.isLanguageLoaded("fr")).toBe(true);
        expect(core.isLanguageLoaded("en")).toBe(false);
        expect(main.mainLocale()).toBe("en");
        expect(listener).not.toHaveBeenCalled();

        const settled = main.initMoltentermI18n(config("fr"));
        expect(main.mainLocale()).toBe("fr");
        expect(main.mt("language.name")).toBe("Français");
        expect(listener).toHaveBeenCalledExactlyOnceWith("fr");
        await settled;
    });

    it("preloads the OS language when the launch settings name none", async () => {
        osLanguages = ["fr-CA"];
        await main.preloadMainLanguage(undefined);
        expect(core.isLanguageLoaded("fr")).toBe(true);
        expect(core.isLanguageLoaded("en")).toBe(false);
    });

    it("takes a language change without a restart, speaking the old language until the new one is there", async () => {
        const listener = vi.fn();
        await main.initMoltentermI18n(config("en"));
        main.onMainLocaleChange(listener);

        const changed = main.noteLanguageSetting({ "app:language": "fr" });
        expect(core.isLanguageLoaded("fr")).toBe(false);
        expect(main.mainLocale()).toBe("en");
        expect(main.mt("language.name")).toBe("English");
        expect(listener).not.toHaveBeenCalled();

        await changed;
        expect(main.mainLocale()).toBe("fr");
        expect(main.mt("language.name")).toBe("Français");
        expect(listener).toHaveBeenCalledExactlyOnceWith("fr");

        main.noteLanguageSetting({ "app:language": "en" });
        expect(main.mainLocale()).toBe("en");
        expect(main.mt("language.name")).toBe("English");
        expect(listener).toHaveBeenLastCalledWith("en");
        expect(listener).toHaveBeenCalledTimes(2);
    });

    it("takes the change that the config event brings", async () => {
        await main.initMoltentermI18n(config("en"));
        expect(configHandler).not.toBeNull();

        configHandler({ data: { fullconfig: config("fr") } });
        await vi.waitFor(() => expect(main.mainLocale()).toBe("fr"), { timeout: Timeout });
        expect(main.mt("language.name")).toBe("Français");
    });

    it("keeps the latest choice when an earlier one finishes loading after it", async () => {
        const listener = vi.fn();
        await main.initMoltentermI18n(config("en"));
        main.onMainLocaleChange(listener);

        const slow = main.noteLanguageSetting({ "app:language": "fr" });
        await main.noteLanguageSetting({ "app:language": "en" });
        await slow;
        expect(main.mainLocale()).toBe("en");
        expect(main.mt("language.name")).toBe("English");
        expect(listener).not.toHaveBeenCalled();
    });

    it("follows the language a renderer resolved once main has its texts", async () => {
        await main.initMoltentermI18n(config("en"));
        const send = ipc.get(main.SetLocaleChannel);
        expect(send).toBeDefined();

        send({}, "fr");
        await vi.waitFor(() => expect(main.mainLocale()).toBe("fr"), { timeout: Timeout });
        expect(main.mt("language.name")).toBe("Français");
    });

    it("loads English with a language pack's language, which falls back to it", async () => {
        osLanguages = ["fr"];
        await main.initMoltentermI18n(config("xx"));
        expect(main.mainLocale()).toBe("fr");
        expect(core.isLanguageLoaded("en")).toBe(false);

        const forward = ipc.get(main.SetLanguagePacksChannel);
        forward({}, [{ modId: "mod.xx", code: "xx", name: "Pack", dict: { language: { name: "Pack" } } }]);
        await vi.waitFor(() => expect(main.mainLocale()).toBe("xx"), { timeout: Timeout });
        expect(core.isLanguageLoaded("en")).toBe(true);
        expect(main.mt("language.name")).toBe("Pack");
        expect(main.mt("common.cancel")).toBe(core.translate("en", "common.cancel"));
    });

    it(
        "keeps speaking the loaded language when the new one fails to load",
        async () => {
            const listener = vi.fn();
            await main.initMoltentermI18n(config("en"));
            main.onMainLocaleChange(listener);
            core.provideShippedLanguages({ "./locales/fr.json": () => Promise.reject(new Error("no such chunk")) });

            await main.noteLanguageSetting({ "app:language": "fr" });
            expect(main.mainLocale()).toBe("en");
            expect(main.mt("language.name")).toBe("English");
            expect(listener).not.toHaveBeenCalled();
        },
        Timeout
    );
});
