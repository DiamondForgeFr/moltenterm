// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { ClientModel } from "@/app/store/client-model";
import { atoms } from "@/app/store/global";
import { atom, useAtomValue } from "jotai";
import { ExplainSettingKey, explainEffectiveOn } from "../settings/explain-switch";

const NoSettings = atom<Record<string, unknown>>({});
const NoClient = atom<Client>(null);

// Whether the explanations write themselves, as the Settings switch shows it: the setting is not false and the developer's
// off mark is absent (explain-switch.ts). The Validate window's tips tell where to turn them off only then. Without the
// stores (a test, a preview) it is on, as an unset setting is.
export function useExplanationsOn(): boolean {
    const settings = useAtomValue(atoms?.settingsAtom ?? NoSettings) as Record<string, unknown>;
    const client = useAtomValue(ClientModel.getInstance().clientAtom ?? NoClient);
    return explainEffectiveOn(settings?.[ExplainSettingKey], client?.meta);
}
