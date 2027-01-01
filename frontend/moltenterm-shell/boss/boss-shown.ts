// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Whether the foreman speaks for MoltenTerm (FR-BOSS-005, #2149): on unless the developer hid him in Settings. Read from
// the setting itself, so that a toast or a conversation loads none of his group.

import { getSettingsKeyAtom } from "@/app/store/global";
import { globalStore } from "@/app/store/jotaiStore";
import { useAtomValue } from "jotai";
import { bossName, BossNameSettingKey, bossSettingOn, BossShowSettingKey } from "./boss-name";

function shownAtom() {
    return getSettingsKeyAtom(BossShowSettingKey as keyof SettingsType);
}

export function bossShown(): boolean {
    return bossSettingOn(globalStore.get(shownAtom()));
}

export function useBossShown(): boolean {
    return bossSettingOn(useAtomValue(shownAtom(), { store: globalStore }));
}

// The name MoltenTerm speaks under, as the developer gave it; "" while he is hidden.
export function useBossVoice(): string {
    const name = useAtomValue(getSettingsKeyAtom(BossNameSettingKey as keyof SettingsType), { store: globalStore });
    return useBossShown() ? bossName(name) : "";
}
