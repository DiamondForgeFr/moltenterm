// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The Resources group of Settings (#2773, FR-SHELL-161): the four numbers of the budget as rows of the Agents section, in both
// languages, with the units the schema names, and automatic said in words with what it gives (the words are the model's,
// resources-settings-model.test.ts).

import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("../workspace-project", () => ({ ProjectMetaKey: "molten:project", WorkspaceFolderMetaKey: "molten:folder" }));
// The settings the window keeps are an atom the app fills at its start: the test gives an empty one.
vi.mock("@/app/store/global", async (importOriginal) => {
    const actual = await importOriginal<typeof import("@/app/store/global")>();
    const { atom } = await import("jotai");
    return { ...actual, atoms: { ...actual.atoms, settingsAtom: atom({}) } };
});

import builtinDefaults from "../../../pkg/wconfig/defaultconfig/settings.json";
import settingsSchema from "../../../schema/settings.json";
import { hasKey, translate } from "../i18n/i18n-core";
import {
    FreeIdleKey,
    ResourceSettingIds,
    ResourceSettingKeys,
    ResourceSettingRanges,
    type ResourceSettingId,
} from "./resources-settings-model";
import {
    buildCatalog,
    clampSetting,
    groupSlug,
    localizeSettingEntry,
    sectionEntries,
    type SettingEntry,
    type SettingsSchema,
} from "./settings-catalog";
import { settingsGroupIcon } from "./settings-icons";
import { ResourcesAutoNote } from "./settings-resources";

const catalog = buildCatalog(settingsSchema as SettingsSchema, builtinDefaults as Record<string, unknown>, "darwin");
const entryOf = (id: ResourceSettingId): SettingEntry => catalog.find((e) => e.key === ResourceSettingKeys[id]);
const inFrench = (e: SettingEntry) => localizeSettingEntry(e, (key, vars) => translate("fr", key, vars));
const inEnglish = (e: SettingEntry) => localizeSettingEntry(e, (key, vars) => translate("en", key, vars));

describe("the Resources group of Settings", () => {
    it("is four number rows of the Agents section, in the order the gear gives them, then the switch that frees an idle slot", () => {
        const group = sectionEntries(catalog, "agents").filter((e) => e.group === "Resources");
        expect(group.map((e) => e.key)).toEqual([
            ...ResourceSettingIds.map((id) => ResourceSettingKeys[id]),
            FreeIdleKey,
        ]);
        for (const e of group) {
            expect(e.control, e.key).toBe(e.key === FreeIdleKey ? "toggle" : "number");
            expect(e.scope, e.key).toBe("global");
        }
        expect(settingsGroupIcon(groupSlug("Resources"))).toBe("resources");
    });

    it("has a switch for the idle slot that is on unless turned off, worded in both languages (#3063)", () => {
        const entry = catalog.find((e) => e.key === FreeIdleKey);
        expect(entry.defaultValue).toBe(true);
        for (const part of ["label", "description"]) {
            expect(hasKey(`settings.items.${FreeIdleKey}.${part}`), part).toBe(true);
        }
        const english = inEnglish(entry);
        const french = inFrench(entry);
        expect(french.label).not.toBe(english.label);
        expect(french.description).not.toBe(english.description);
        expect(english.group).toBe("Resources");
        expect(french.group).toBe("Ressources");
    });

    it("keeps each number in its range, as the gear does, whatever is typed", () => {
        for (const id of ResourceSettingIds) {
            const { min, max } = ResourceSettingRanges[id];
            const e = entryOf(id);
            expect(e.range, id).toMatchObject({ min, max, step: 1 });
            expect(clampSetting(e, "0"), id).toBe(min);
            expect(clampSetting(e, String(max + 10)), id).toBe(max);
            expect(clampSetting(e, "automatic"), id).toBeNull();
            expect(clampSetting(e, ""), id).toBeNull();
        }
    });

    it("has no default of its own: empty is automatic, and the field says Auto", () => {
        for (const id of ResourceSettingIds) {
            expect((builtinDefaults as Record<string, unknown>)[ResourceSettingKeys[id]], id).toBeUndefined();
            expect(entryOf(id).defaultValue, id).toBeUndefined();
        }
    });

    it("names its units, in both languages", () => {
        const units = ResourceSettingIds.map((id) => [inEnglish(entryOf(id)).unit, inFrench(entryOf(id)).unit]);
        expect(units).toEqual([
            ["cores", "cœurs"],
            ["GB", "Go"],
            ["slots", "places"],
            ["agents", "agents"],
        ]);
    });

    it("has its words in both dictionaries, so that no row falls back to the metadata's English", () => {
        for (const id of ResourceSettingIds) {
            for (const part of ["label", "description"]) {
                expect(hasKey(`settings.items.${ResourceSettingKeys[id]}.${part}`), `${id} ${part}`).toBe(true);
            }
            const english = inEnglish(entryOf(id));
            const french = inFrench(entryOf(id));
            expect(french.label, id).not.toBe(english.label);
            expect(french.description, id).not.toBe(english.description);
            expect(french.group, id).toBe("Ressources");
            expect(english.group, id).toBe("Resources");
        }
    });

    it("names no operating system", () => {
        const system = /\b(?:mac|macos|linux|windows|ubuntu|darwin|finder)\b/i;
        for (const id of ResourceSettingIds) {
            expect(JSON.stringify([inEnglish(entryOf(id)), inFrench(entryOf(id))]), id).not.toMatch(system);
        }
    });
});

describe("the line that says what automatic gives", () => {
    it("draws nothing until the reading arrives, and nothing at all for another key", () => {
        // The reading is asked once the row shows (an effect), which a static render never runs.
        expect(renderToStaticMarkup(<ResourcesAutoNote entryKey={ResourceSettingKeys.slots} />)).toBe("");
        expect(renderToStaticMarkup(<ResourcesAutoNote entryKey="moltenterm:theme" />)).toBe("");
    });
});
