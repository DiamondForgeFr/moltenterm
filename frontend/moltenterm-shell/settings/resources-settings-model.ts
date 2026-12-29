// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The four numbers of the budget the developer can set by hand (#2773, FR-SHELL-161), in the words Settings and the Resources
// block's gear say them in: the keys, their ranges (which pkg/molten/resources/settings.go and the schema state too),
// automatic worded with what it gives now ("auto: 2 slots"), and a typed number read. Pure: no window, no store.

import type { ResourcesSetting, ResourcesView } from "../agent-state-model";
import type { ResourcesWords } from "../companion/companion-resources-model";

export type ResourceSettingId = "reservecores" | "reservemem" | "slots" | "agents";

export const ResourceSettingIds: ResourceSettingId[] = ["reservecores", "reservemem", "slots", "agents"];

export const ResourceSettingKeys: Record<ResourceSettingId, string> = {
    reservecores: "molten:resources:reservecores",
    reservemem: "molten:resources:reservemem",
    slots: "molten:resources:slots",
    agents: "molten:resources:agents",
};

// The switch "free an idle slot by itself" (#3063): on unless the developer turned it off, so turning it on clears the key.
// Written to the same key as Settings (pkg/wconfig MoltenResourcesFreeIdle).
export const FreeIdleKey = "molten:resources:freeidle";

// must match MinSetting* and MaxSetting* in pkg/molten/resources/settings.go (the memory is in GB, whole numbers)
export const ResourceSettingRanges: Record<ResourceSettingId, { min: number; max: number }> = {
    reservecores: { min: 1, max: 32 },
    reservemem: { min: 1, max: 512 },
    slots: { min: 1, max: 8 },
    agents: { min: 1, max: 32 },
};

const GiB = 1024 ** 3;

export function resourceSettingOfKey(key: string): ResourceSettingId {
    return ResourceSettingIds.find((id) => ResourceSettingKeys[id] === key) ?? null;
}

// The setting as the reading gives it, null when it gives none (a wavesrv from before the settings).
export function settingOf(view: ResourcesView, id: ResourceSettingId): ResourcesSetting {
    return view?.settings?.[id] ?? null;
}

// A number of the budget in words: "3 cores", "13 GB", "2 slots", "6 agents". The memory comes in bytes.
export function valueWords(w: ResourcesWords, id: ResourceSettingId, value: number): string {
    switch (id) {
        case "reservecores":
            return w.tc("companion.resources.settings.value.cores", value, { value: w.num(value, 0) });
        case "reservemem":
            return w.t("companion.resources.gb", { value: w.fig(value / GiB) });
        case "slots":
            return w.tc("companion.resources.settings.value.slots", value, { value: w.num(value, 0) });
        case "agents":
            return w.tc("companion.resources.settings.value.agents", value, { value: w.num(value, 0) });
    }
}

// Automatic said in words with what it gives now: "auto: 2 slots". Null when the reading says nothing of it.
export function autoWords(w: ResourcesWords, view: ResourcesView, id: ResourceSettingId): string {
    const setting = settingOf(view, id);
    if (setting == null) {
        return null;
    }
    return w.t("companion.resources.settings.auto", { value: valueWords(w, id, setting.auto) });
}

// What the field of a setting shows: the number set, in the unit of the field (GB for the memory); empty when automatic.
export function fieldText(id: ResourceSettingId, setting: ResourcesSetting): string {
    if (setting == null || !setting.set) {
        return "";
    }
    return String(id === "reservemem" ? Math.round(setting.value / GiB) : setting.value);
}

export type ParsedSetting = { ok: boolean; value?: number };

// A number typed in a field. Empty, and the word auto, are automatic (value null: the key is cleared). A whole number is
// kept inside its range, as Settings does; anything else is no number, and the field goes back to what it held.
export function parseSetting(id: ResourceSettingId, raw: string): ParsedSetting {
    const text = (raw ?? "").trim();
    if (text === "" || text.toLowerCase() === "auto") {
        return { ok: true, value: null };
    }
    if (!/^\d+$/.test(text)) {
        return { ok: false };
    }
    const { min, max } = ResourceSettingRanges[id];
    return { ok: true, value: Math.min(max, Math.max(min, Number(text))) };
}

// What a field does once it is committed (Enter, or the focus leaving it): a number that changes what is saved is written,
// null clearing the key; anything else leaves the field showing what is saved.
export type Commit = { write: boolean; value?: number };

export function decideCommit(id: ResourceSettingId, draft: string, saved: string): Commit {
    const parsed = parseSetting(id, draft);
    if (!parsed.ok || String(parsed.value ?? "") === saved) {
        return { write: false };
    }
    return { write: true, value: parsed.value };
}

// The settings that are set, in the order of the block's reckoning, for the line that says them.
export function setSettingIds(view: ResourcesView): ResourceSettingId[] {
    return ResourceSettingIds.filter((id) => settingOf(view, id)?.set === true);
}
