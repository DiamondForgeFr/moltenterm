// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What a row of Settings' Resources group adds to the generic row (#2773, FR-SHELL-161): under its description, automatic said
// in words with what it gives on this computer now ("auto: 2 slots"), read from the same budget as the Resources block's gear.
// The budget is read when the row shows and again when one of the four numbers changed, since a number moves what automatic
// gives for the others; it is not polled.

import { atoms, globalStore } from "@/app/store/global";
import { useAtomValue } from "jotai";
import { useEffect, useState } from "react";
import { readResources } from "../activity/resources-watch";
import type { ResourcesView } from "../agent-state-model";
import { resourcesWords } from "../companion/companion-resources-model";
import { useLocale } from "../i18n/i18n";
import { autoWords, ResourceSettingIds, ResourceSettingKeys, resourceSettingOfKey } from "./resources-settings-model";

// The four rows ask at once when the section opens: they share one answer for a moment instead of asking four times.
const SharedForMs = 1500;
let recent: { at: number; promise: Promise<ResourcesView> } = null;

function readShared(): Promise<ResourcesView> {
    const now = Date.now();
    if (recent != null && now - recent.at < SharedForMs) {
        return recent.promise;
    }
    const promise = readResources();
    recent = { at: now, promise };
    promise.catch(() => {
        if (recent?.promise === promise) {
            recent = null;
        }
    });
    return promise;
}

// The four numbers as settings.json holds them, as a key the reading is asked again for when it changes.
function useSettingsRevision(): string {
    const settings = useAtomValue(atoms.settingsAtom, { store: globalStore }) as Record<string, unknown>;
    return ResourceSettingIds.map((id) => String(settings?.[ResourceSettingKeys[id]] ?? "")).join("|");
}

export function ResourcesAutoNote({ entryKey }: { entryKey: string }) {
    const locale = useLocale();
    const revision = useSettingsRevision();
    const [view, setView] = useState<ResourcesView>(null);
    useEffect(() => {
        let stopped = false;
        readShared()
            .then((reading) => {
                if (!stopped) {
                    setView(reading);
                }
            })
            .catch((e) => console.log("settings: resources", e));
        return () => {
            stopped = true;
        };
    }, [revision]);
    const id = resourceSettingOfKey(entryKey);
    const words = id != null && view != null ? autoWords(resourcesWords(locale), view, id) : null;
    if (words == null) {
        return null;
    }
    return (
        <div className="truncate text-12 text-muted" data-tip={words} data-testid={`settings-resources-auto-${id}`}>
            {words}
        </div>
    );
}
