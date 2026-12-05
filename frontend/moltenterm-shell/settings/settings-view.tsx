// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The waveconfig view as MoltenTerm shows it (FR-SHELL-050): the settings screen, or, once a JSON file is open (from
// Advanced, or a "file" in the block's meta such as the rail's Edit widgets.json), Wave's editor under a bar that
// leads back to the screen. The view model stays Wave's (waveconfig-model.ts, MOLTENTERM-PATCH #404).

import { globalStore } from "@/app/store/jotaiStore";
import { makeORef } from "@/app/store/wos";
import { TabRpcClient } from "@/app/store/wshrpcutil";
import { WaveConfigView } from "@/app/view/waveconfig/waveconfig";
import type { WaveConfigViewModel } from "@/app/view/waveconfig/waveconfig-model";
import { useAtomValue } from "jotai";
import { lazy, memo, Suspense } from "react";
import { useT } from "../i18n/i18n";
import { MoltenButton } from "../suite/button";

// The screen loads when a settings block first opens, out of the JS every tab view loads up front (NFR-PERF-003,
// bundle.initialJsMB).
const SettingsScreen = lazy(() => import("./settings-screen").then((m) => ({ default: m.SettingsScreen })));

// Back to the screen: the editor's unsaved changes are confirmed first, then the block forgets its file.
export function closeConfigFile(model: WaveConfigViewModel) {
    if (!model.confirmDiscardChanges()) {
        return;
    }
    model.discardChanges();
    globalStore.set(model.selectedFileAtom, null);
    void model.env.rpc.SetMetaCommand(TabRpcClient, { oref: makeORef("block", model.blockId), meta: { file: null } });
}

const SecretsFilePath = "secrets";

export function openConfigFile(model: WaveConfigViewModel, path: string) {
    const file = [...model.getConfigFiles(), ...model.getDeprecatedConfigFiles()].find((f) => f.path === path);
    if (file == null) {
        return;
    }
    void model.loadFile(file);
}

export const MoltentermSettingsView = memo((props: ViewComponentProps<WaveConfigViewModel>) => {
    const { blockId, model } = props;
    const t = useT();
    const selectedFile = useAtomValue(model.selectedFileAtom);
    const metaFile = useAtomValue(model.env.getBlockMetaKeyAtom(blockId, "file"));
    // Secrets are a section of the screen since #534: a block opened on the "secrets" file shows it there.
    const secretsFile = selectedFile?.path === SecretsFilePath || metaFile === SecretsFilePath;
    if ((selectedFile == null && !metaFile) || secretsFile) {
        const files = model.getConfigFiles().map((f) => ({ path: f.path, name: f.name, description: f.description }));
        return (
            <Suspense fallback={null}>
                <SettingsScreen
                    blockId={blockId}
                    files={files}
                    model={model}
                    initialSection={secretsFile ? "secrets" : undefined}
                    onOpenFile={(path) => openConfigFile(model, path)}
                />
            </Suspense>
        );
    }
    return (
        <div className="flex h-full w-full min-h-0 flex-col">
            <div className="flex h-row-lg shrink-0 items-center gap-2 border-b border-line px-2">
                <MoltenButton
                    type="button"
                    variant="ghost"
                    onClick={() => closeConfigFile(model)}
                    className="inline-flex h-row items-center gap-1.5 px-2"
                >
                    <i className="fa fa-solid fa-chevron-left text-11" aria-hidden />
                    {t("settings.title")}
                </MoltenButton>
                <span className="text-12 text-muted">{t("settings.files.title")}</span>
            </div>
            <div className="relative min-h-0 flex-1">
                <WaveConfigView {...props} />
            </div>
        </div>
    );
});

MoltentermSettingsView.displayName = "MoltentermSettingsView";
