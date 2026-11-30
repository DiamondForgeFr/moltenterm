// Copyright 2026, Command Line Inc.
// SPDX-License-Identifier: Apache-2.0

import { WaveEnv, WaveEnvSubset, useWaveEnv } from "@/app/waveenv/waveenv";
import { useAtomValue } from "jotai";
import { memo, useCallback } from "react";

type UpdateBannerEnv = WaveEnvSubset<{
    electron: {
        installAppUpdate: WaveEnv["electron"]["installAppUpdate"];
    };
    atoms: {
        updaterStatusAtom: WaveEnv["atoms"]["updaterStatusAtom"];
    };
}>;

function getUpdateStatusMessage(status: string): string {
    switch (status) {
        case "ready":
            return "Update";
        case "downloading":
            return "Downloading";
        case "installing":
            return "Installing";
        default:
            return null;
    }
}

const UpdateStatusBannerComponent = () => {
    const env = useWaveEnv<UpdateBannerEnv>();
    const appUpdateStatus = useAtomValue(env.atoms.updaterStatusAtom);
    const updateStatusMessage = getUpdateStatusMessage(appUpdateStatus);

    const onClick = useCallback(() => {
        env.electron.installAppUpdate();
    }, [env]);

    if (!updateStatusMessage) {
        return null;
    }

    const isReady = appUpdateStatus === "ready";
    const tooltipContent = isReady ? "Click to Install Update" : updateStatusMessage;

    // MOLTENTERM-PATCH (#145): the ready banner hovers to the accent's light tint, not Wave's green.
    return (
        // MOLTENTERM-PATCH (#2661): the suite's tip in place of Wave's Tooltip
        <div
            onClick={isReady ? onClick : undefined}
            className={`flex items-center gap-1 px-2 mb-1 h-[22px] text-xs font-medium text-black bg-accent rounded-sm transition-all ${isReady ? "cursor-pointer hover:bg-accenthover" : ""}`}
            style={{ WebkitAppRegion: "no-drag" } as any}
            data-tip={tooltipContent}
            data-tip-placement="bottom"
        >
            <i className="fa fa-download" />
            {updateStatusMessage}
        </div>
    );
};
UpdateStatusBannerComponent.displayName = "UpdateStatusBannerComponent";

export const UpdateStatusBanner = memo(UpdateStatusBannerComponent);
