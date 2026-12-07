// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Electron main's interface language (FR-I18N-001, DS-I18N-002, DS-I18N-003): the app menu, the dock menu, the menu
// entries MoltenTerm adds and the native dialogs follow app:language, resolved with the same rules and dictionaries as
// the renderer (frontend/moltenterm-shell/i18n/i18n-core.ts). The OS preferred languages come from
// app.getPreferredSystemLanguages(), never from the bundle's localizations; they go to the renderers through IPC, and
// the language picked from them to wavesrv through MOLTENTERM_SYSTEM_LANGUAGE (review:language's default,
// DS-I18N-006). A renderer's resolved code is
// taken when main has that language (a pack the renderer registered and forwarded, #624).
//
// Main loads only the dictionary of the language it resolves (#2854, i18n-locales-main.ts), a chunk imported on
// demand, and another one when the language changes. `currentLocale` names a language only once its texts are loaded:
// a change keeps the old language speaking until the new one is there, so mt() never shows a raw key for it. The first
// load is the one that has no old language to keep: main starts it while wavesrv starts (preloadMainLanguage) and
// awaits it in initMoltentermI18n, before the first menu, window or dialog exists.

import { waveEventSubscribeSingle } from "@/app/store/wps";
import * as electron from "electron";
import {
    availableLanguageCodes,
    FallbackLanguage,
    I18nVars,
    isLanguageReady,
    loadLanguage,
    resolveLanguage,
    SystemLanguage,
    translate,
} from "../frontend/moltenterm-shell/i18n/i18n-core";
import "../frontend/moltenterm-shell/i18n/i18n-locales-main";
import { LanguagePackInput, LanguagePackRegistry } from "../frontend/moltenterm-shell/i18n/language-packs";
import { onAppIpc } from "./moltenterm-privileged-ipc";

export const MoltentermSystemLanguageVarName = "MOLTENTERM_SYSTEM_LANGUAGE";
export const SystemLanguagesChannel = "moltenterm-system-languages";
export const SetLocaleChannel = "moltenterm-set-locale";
export const SetLanguagePacksChannel = "moltenterm-set-language-packs";

// The packs the renderer forwards (#624): the renderer already chose one pack per code and checked it, so main only
// registers them. Every renderer sends the same set; the last one sent is kept.
const mainPacks = new LanguagePackRegistry();

function isForwardedPack(value: any): value is LanguagePackInput {
    return (
        value != null &&
        typeof value.modId === "string" &&
        typeof value.code === "string" &&
        typeof value.name === "string" &&
        value.dict != null &&
        typeof value.dict === "object"
    );
}

// Undefined until the first config: that first note always resolves the language, even when app:language is unset and the
// OS language is the one to load.
let languageSetting: unknown = undefined;
let rendererLocale: string = null;
// The language mt() speaks: always one whose texts are loaded, except before the first load ends.
let currentLocale = FallbackLanguage;
// The language the setting, the OS and the renderer ask for, which becomes currentLocale once it is loaded.
let wantedLocale = FallbackLanguage;
// The switch to the wanted language in progress: settled when it happened or was given up.
let switching: Promise<void> = Promise.resolve();
let osLanguages: string[] = null;
const changeListeners = new Set<(locale: string) => void>();

export function systemLanguages(): string[] {
    if (osLanguages != null) return osLanguages;
    try {
        const list = electron.app.getPreferredSystemLanguages();
        const languages = Array.isArray(list) ? list.filter((l) => typeof l === "string" && l !== "") : [];
        // An empty answer (asked too early) is not kept: the next call asks again.
        if (languages.length > 0) osLanguages = languages;
        return languages;
    } catch (e) {
        console.log("getPreferredSystemLanguages failed", e);
        return [];
    }
}

// The text of a key in main's current language. It is synchronous and never waits: nothing in main speaks before
// initMoltentermI18n has resolved (emain.ts), and a language change keeps the loaded language until the new one is there.
export function mt(key: string, vars?: I18nVars): string {
    return translate(currentLocale, key, vars);
}

export function mainLocale(): string {
    return currentLocale;
}

export function onMainLocaleChange(listener: (locale: string) => void): () => void {
    changeListeners.add(listener);
    return () => changeListeners.delete(listener);
}

function wantedLanguage(): string {
    const available = availableLanguageCodes();
    const next = resolveLanguage(languageSetting, systemLanguages(), available).locale;
    if (rendererLocale != null && rendererLocale !== next && available.includes(rendererLocale)) {
        return rendererLocale;
    }
    return next;
}

function switchTo(next: string) {
    // A later choice replaced this one while it loaded, or the language went away (a pack removed): that choice has its
    // own switch.
    if (next !== wantedLocale || !isLanguageReady(next)) return;
    if (next === currentLocale) return;
    currentLocale = next;
    console.log("moltenterm interface language", currentLocale);
    for (const listener of [...changeListeners]) {
        try {
            listener(currentLocale);
        } catch (e) {
            console.log("locale listener error", e);
        }
    }
}

// Switches to the language now wanted once its texts are loaded (at once when they are). Never rejects: a language that
// fails to load leaves the current one speaking.
function recompute(): Promise<void> {
    const next = wantedLanguage();
    wantedLocale = next;
    if (isLanguageReady(next)) {
        switchTo(next);
        switching = Promise.resolve();
        return switching;
    }
    switching = loadLanguage(next).then(
        () => switchTo(next),
        (e) => console.log("loading the interface language failed", next, e)
    );
    return switching;
}

// Resolves once main speaks the language the settings now ask for.
export function noteLanguageSetting(settings: Record<string, unknown>): Promise<void> {
    if (settings == null) return switching;
    const value = settings["app:language"] ?? null;
    if (value === languageSetting) return switching;
    languageSetting = value;
    rendererLocale = null;
    return recompute();
}

// Before wavesrv starts: loads the dictionary of the language the launch settings (settings.json, read at launch) and
// the OS give, while wavesrv starts, so that initMoltentermI18n finds it. Main does not speak it yet: no menu exists, and
// the config that follows may name another language (which then loads too).
export function preloadMainLanguage(launchLanguageSetting: unknown): Promise<void> {
    const wanted = resolveLanguage(launchLanguageSetting ?? null, systemLanguages()).locale;
    return loadLanguage(wanted).catch((e) => console.log("preloading the interface language failed", wanted, e));
}

// Before wavesrv starts: its review session takes the language MoltenTerm picks from the OS as review:language's
// default when app:language is unset (pkg/molten/i18nlang).
export function exportSystemLanguageToEnv() {
    process.env[MoltentermSystemLanguageVarName] = resolveLanguage(SystemLanguage, systemLanguages()).locale;
}

// After wshrpc is up: the first settings, then every config event. Resolves once main speaks the configured language, so
// the first menu, window and dialog have their texts.
export async function initMoltentermI18n(fullConfig: FullConfigType) {
    const first = noteLanguageSetting((fullConfig?.settings ?? {}) as Record<string, unknown>);
    waveEventSubscribeSingle({
        eventType: "config",
        handler: (event) => {
            const settings = (event?.data as { fullconfig?: FullConfigType })?.fullconfig?.settings;
            noteLanguageSetting(settings as Record<string, unknown>);
        },
    });
    await first;
}

export function initMoltentermI18nIpc() {
    onAppIpc(SystemLanguagesChannel, (event) => {
        event.returnValue = systemLanguages();
    });
    onAppIpc(SetLanguagePacksChannel, (_event, packs: unknown) => {
        if (!Array.isArray(packs)) return;
        mainPacks.apply(packs.filter(isForwardedPack).map((p) => ({ ...p, enabledAt: 0 })));
        recompute();
    });
    onAppIpc(SetLocaleChannel, (_event, locale: unknown) => {
        if (typeof locale !== "string" || locale === "") return;
        rendererLocale = locale;
        recompute();
    });
}
