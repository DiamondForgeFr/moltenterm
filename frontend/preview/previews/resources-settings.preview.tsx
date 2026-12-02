// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The budget's settings (#2773, FR-SHELL-161) on invented data, with no app instance. ?view=gear (the default) is the
// companion's Resources block with its gear's popover open; ?view=settings is the real Settings screen on Agents, where the
// four numbers are rows of the Resources group with automatic said in words. ?state=auto (nothing set), set (the slots and the
// memory kept set by the developer), learned (the shares learned from use, so "How it is worked out" says since when) or
// disk (the volume the data lives on is short of space); ?how=1 opens "How it is worked out"; ?lang=fr, ?theme=light.
// A number written in the popover or in Settings is kept in memory and read again, as the app does.

import { atoms, globalStore } from "@/app/store/global";
import { RpcApi } from "@/app/store/wshclientapi";
import { TabRpcClient } from "@/app/store/wshrpcutil";
import { useState } from "react";
import { ResourcesCommand, type ResourcesSettings, type ResourcesView } from "../../moltenterm-shell/agent-state-model";
import { ResourcesSection } from "../../moltenterm-shell/companion/companion-resources";
import {
    calmReading,
    gib,
    learnedReading,
    ResourcesStates,
    shortDiskReading,
} from "../../moltenterm-shell/companion/companion-resources-fixture";
import { I18nModel } from "../../moltenterm-shell/i18n/i18n";
import {
    ResourceSettingIds,
    ResourceSettingKeys,
    type ResourceSettingId,
} from "../../moltenterm-shell/settings/resources-settings-model";
import { SettingsScreen } from "../../moltenterm-shell/settings/settings-screen";
import { installPreviewRpc } from "../mock/preview-rpc";

import "../../moltenterm-shell/companion/companion-dashboard.css";
import "../../moltenterm-shell/molten-button.css";
import "../../moltenterm-shell/moltenterm-shell.css";
import "../../moltenterm-shell/suite/button.css";

const query = new URLSearchParams(globalThis.location?.search);
if (query.get("lang")) {
    I18nModel.getInstance().setLanguageSetting(query.get("lang"));
}
if (query.get("theme") === "light") {
    globalThis.document?.documentElement.classList.add("mt-light", "df-light");
}

const Now = Date.UTC(2026, 11, 2, 12);
const View = query.get("view") ?? "gear";
const State = query.get("state") ?? "auto";

// What settings.json holds, in the unit of its keys (the memory in GB).
const saved: Record<string, unknown> =
    State === "set" ? { "molten:resources:slots": 3, "molten:resources:reservemem": 20 } : {};

const bases: Record<string, (now: number) => ResourcesView> = { learned: learnedReading, disk: shortDiskReading };

// What wavesrv would answer: the reading of the state, with each number the developer set in force.
function reading(): ResourcesView {
    const base = (bases[State] ?? calmReading)(Now);
    const settings: ResourcesSettings = { ...base.settings };
    for (const id of ResourceSettingIds) {
        const value = saved[ResourceSettingKeys[id]] as number;
        const auto = base.settings[id].auto;
        settings[id] =
            value != null
                ? { set: true, value: id === "reservemem" ? gib(value) : value, auto }
                : { set: false, value: base.settings[id].value, auto };
    }
    return { ...base, settings };
}

async function write(id: ResourceSettingId, value: number): Promise<void> {
    if (value == null) {
        delete saved[ResourceSettingKeys[id]];
    } else {
        saved[ResourceSettingKeys[id]] = value;
    }
    globalStore.set(atoms.fullConfigAtom, { settings: { ...saved } } as FullConfigType);
}

function installAnswers() {
    installPreviewRpc("preview:resources-settings");
    TabRpcClient.wshRpcCall = ((command: string) =>
        Promise.resolve(command === ResourcesCommand ? reading() : null)) as typeof TabRpcClient.wshRpcCall;
    RpcApi.SetConfigCommand = async (_client, settings) => {
        for (const [key, value] of Object.entries(settings)) {
            const id = ResourceSettingIds.find((one) => ResourceSettingKeys[one] === key);
            if (id != null) {
                await write(id, value as number);
            }
        }
    };
    globalStore.set(atoms.fullConfigAtom, { settings: { ...saved } } as FullConfigType);
}

export function ResourcesSettingsPreview() {
    useState(installAnswers);
    const [view, setView] = useState(reading);
    if (View === "settings") {
        return (
            <div className="h-[800px] w-full">
                <SettingsScreen blockId="resources-fixture" files={[]} onOpenFile={() => {}} initialSection="agents" />
            </div>
        );
    }
    return (
        <div
            className="df-tile-room mx-auto flex flex-col gap-4 pt-[120px]"
            style={{ width: Number(query.get("width") ?? 520) }}
        >
            <ResourcesSection
                workspaceId="ws1"
                fixture={view}
                states={ResourcesStates}
                onWrite={async (id, value) => {
                    await write(id, value);
                    setView(reading());
                }}
                settingsOpen={query.get("how") !== "1"}
                howOpen={query.get("how") === "1"}
            />
        </div>
    );
}
