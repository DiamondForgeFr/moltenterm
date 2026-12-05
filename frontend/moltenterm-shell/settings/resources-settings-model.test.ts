// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The four numbers of the budget the developer can set (#2773, FR-SHELL-161): the words of "auto: 2 slots", a typed number
// read, and the ranges, which the schema of settings.json states too.

import { describe, expect, it } from "vitest";
import settingsSchema from "../../../schema/settings.json";
import type { ResourcesView } from "../agent-state-model";
import { busyReading, gib, setBy } from "../companion/companion-resources-fixture";
import { resourcesWords } from "../companion/companion-resources-model";
import {
    autoWords,
    decideCommit,
    fieldText,
    parseSetting,
    ResourceSettingIds,
    ResourceSettingKeys,
    resourceSettingOfKey,
    ResourceSettingRanges,
    setSettingIds,
    settingOf,
    valueWords,
} from "./resources-settings-model";

const Now = 1_760_000_000_000;
const en = resourcesWords("en");
const fr = resourcesWords("fr");

// French sets a no-break space before a colon and between a number and its unit; the tests read them as plain spaces.
const plain = (text: string) => text.replace(/\s/g, " ");

type SchemaProperty = { minimum?: number; maximum?: number; "x-moltenterm"?: { range?: { min: number; max: number } } };
const properties = (
    settingsSchema as unknown as { $defs: { SettingsType: { properties: Record<string, SchemaProperty> } } }
).$defs.SettingsType.properties;

describe("the keys and the ranges", () => {
    it("are the keys of settings.json, each with the range the schema states", () => {
        for (const id of ResourceSettingIds) {
            const property = properties[ResourceSettingKeys[id]];
            expect(property, id).toBeTruthy();
            const { min, max } = ResourceSettingRanges[id];
            expect([property.minimum, property.maximum], id).toEqual([min, max]);
            expect(property["x-moltenterm"]?.range, id).toMatchObject({ min, max });
        }
    });

    it("tells a key of the budget from any other", () => {
        expect(resourceSettingOfKey("molten:resources:slots")).toBe("slots");
        expect(resourceSettingOfKey("molten:resources:reservemem")).toBe("reservemem");
        expect(resourceSettingOfKey("moltenterm:theme")).toBeNull();
        expect(resourceSettingOfKey("")).toBeNull();
    });
});

describe("automatic, in words, with what it gives now", () => {
    const view = busyReading(Now);

    it("says each number of the budget with its unit, in English", () => {
        expect(autoWords(en, view, "slots")).toBe("auto: 2 slots");
        expect(autoWords(en, view, "agents")).toBe("auto: 6 agents");
        expect(autoWords(en, view, "reservecores")).toBe("auto: 3 cores");
        expect(autoWords(en, view, "reservemem")).toBe("auto: 12.8 GB");
    });

    it("says it in French, with the space the language puts before a colon", () => {
        expect(plain(autoWords(fr, view, "slots"))).toBe("auto : 2 places");
        expect(plain(autoWords(fr, view, "agents"))).toBe("auto : 6 agents");
        expect(plain(autoWords(fr, view, "reservecores"))).toBe("auto : 3 cœurs");
        expect(plain(autoWords(fr, view, "reservemem"))).toBe("auto : 12,8 Go");
        expect(autoWords(fr, view, "slots")).toContain("auto :");
    });

    it("counts one as the singular of each language, and zero as French does", () => {
        expect(valueWords(en, "slots", 1)).toBe("1 slot");
        expect(valueWords(fr, "slots", 1)).toBe("1 place");
        expect(valueWords(fr, "slots", 0)).toBe("0 place");
        expect(valueWords(en, "agents", 1)).toBe("1 agent");
        expect(valueWords(en, "reservecores", 1)).toBe("1 core");
    });

    it("says what automatic gives even when the developer set a number, so that clearing it is no surprise", () => {
        const set = setBy(view, { slots: 4 });
        expect(autoWords(en, set, "slots")).toBe("auto: 2 slots");
        expect(settingOf(set, "slots")).toEqual({ set: true, value: 4, auto: 2 });
    });

    it("says nothing when the reading says nothing of it", () => {
        const older: ResourcesView = { ...view, settings: undefined };
        expect(autoWords(en, older, "slots")).toBeNull();
        expect(settingOf(older, "slots")).toBeNull();
        expect(autoWords(en, null, "slots")).toBeNull();
    });
});

describe("what a field shows and what a number typed in it means", () => {
    it("shows the number set, in the field's unit, and nothing when automatic", () => {
        const set = setBy(busyReading(Now), { slots: 4, reservemem: gib(20), reservecores: 5, agents: 9 });
        expect(ResourceSettingIds.map((id) => fieldText(id, settingOf(set, id)))).toEqual(["5", "20", "4", "9"]);
        const automatic = busyReading(Now);
        expect(ResourceSettingIds.map((id) => fieldText(id, settingOf(automatic, id)))).toEqual(["", "", "", ""]);
        expect(fieldText("slots", null)).toBe("");
    });

    it("reads a whole number inside its range, and keeps one outside it at the nearest end", () => {
        expect(parseSetting("slots", "4")).toEqual({ ok: true, value: 4 });
        expect(parseSetting("slots", " 4 ")).toEqual({ ok: true, value: 4 });
        expect(parseSetting("slots", "0")).toEqual({ ok: true, value: 1 });
        expect(parseSetting("slots", "99")).toEqual({ ok: true, value: 8 });
        expect(parseSetting("agents", "33")).toEqual({ ok: true, value: 32 });
        expect(parseSetting("reservecores", "64")).toEqual({ ok: true, value: 32 });
        expect(parseSetting("reservemem", "1000")).toEqual({ ok: true, value: 512 });
        expect(parseSetting("reservemem", "12")).toEqual({ ok: true, value: 12 });
    });

    it("reads an empty field, and the word auto, as automatic", () => {
        for (const raw of ["", "  ", "auto", "Auto", " AUTO "]) {
            expect(parseSetting("slots", raw), raw).toEqual({ ok: true, value: null });
        }
        expect(parseSetting("slots", undefined)).toEqual({ ok: true, value: null });
    });

    it("refuses what is no whole number, and the field goes back to what it held", () => {
        for (const raw of ["2.5", "-3", "two", "3 slots", "1e2", "0x4", "--", "NaN"]) {
            expect(parseSetting("slots", raw), raw).toEqual({ ok: false });
        }
    });

    it("writes a number that changes what is saved, clears the key for an empty field, and leaves the rest alone", () => {
        // saved is what the field showed: the number set, empty when automatic.
        expect(decideCommit("slots", "4", "")).toEqual({ write: true, value: 4 });
        expect(decideCommit("slots", "5", "4")).toEqual({ write: true, value: 5 });
        expect(decideCommit("slots", "", "4")).toEqual({ write: true, value: null });
        expect(decideCommit("slots", "auto", "4")).toEqual({ write: true, value: null });
        expect(decideCommit("slots", "99", "4")).toEqual({ write: true, value: 8 });
        expect(decideCommit("reservemem", "20", "")).toEqual({ write: true, value: 20 });
        // Nothing changed: nothing is written, whatever the way it is said.
        expect(decideCommit("slots", "4", "4")).toEqual({ write: false });
        expect(decideCommit("slots", " 4 ", "4")).toEqual({ write: false });
        expect(decideCommit("slots", "", "")).toEqual({ write: false });
        expect(decideCommit("slots", "auto", "")).toEqual({ write: false });
        expect(decideCommit("slots", "99", "8")).toEqual({ write: false });
        // What is no number goes back to what is saved.
        expect(decideCommit("slots", "two", "4")).toEqual({ write: false });
        expect(decideCommit("agents", "2.5", "")).toEqual({ write: false });
    });

    it("lists the numbers that are set, in the order of the block's reckoning", () => {
        expect(setSettingIds(busyReading(Now))).toEqual([]);
        expect(setSettingIds(setBy(busyReading(Now), { agents: 9, reservecores: 5 }))).toEqual([
            "reservecores",
            "agents",
        ]);
        expect(setSettingIds(null)).toEqual([]);
    });
});
