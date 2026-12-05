// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What MoltenTerm already kept of a page that turns private or discreet, erased on the developer's request (#2727): the
// panel's 360 carpet previews, the cached icons of the sites it showed, and the page address in its downloads' records.
// The saved address and title of the block meta are rewritten by the window itself. What this cannot reach is said in the
// dialog: a lookalike visit count (a sum per domain with no source), log lines already written, the old pages of the
// database, and anything in the normal session's own cookies, cache and storage, which belong to the site.
//
// It logs nothing: the counts are what comes back.

import { PrivateEraseAnswer, validBlockId, validEraseRequest } from "../frontend/moltenterm-shell/browser/private-page";
import { removeCarpetThumbsOfBlock } from "./moltenterm-carpet-thumbs";
import { forgetDownloadPagesOfBlock } from "./moltenterm-downloads";
import { dropFaviconsOfOrigins } from "./moltenterm-favicons";
import { handleAppIpc } from "./moltenterm-privileged-ipc";

// renderer -> main (invoke): (blockId, { origins }) -> { ok, carpet, icons, downloads }
export const PrivateEraseChannel = "moltenterm-private-erase";

export async function erasePanelTraces(blockId: string, origins: string[]): Promise<PrivateEraseAnswer> {
    const [carpet, icons] = await Promise.all([removeCarpetThumbsOfBlock(blockId), dropFaviconsOfOrigins(origins)]);
    const downloads = forgetDownloadPagesOfBlock(blockId);
    return { ok: true, carpet, icons, downloads };
}

export function installMoltentermPrivateErase(): void {
    handleAppIpc(
        PrivateEraseChannel,
        async (_event, blockId: unknown, request: unknown): Promise<PrivateEraseAnswer> => {
            const valid = validEraseRequest(request);
            if (!validBlockId(blockId) || valid == null) {
                return { ok: false, carpet: 0, icons: 0, downloads: 0 };
            }
            return erasePanelTraces(blockId, valid.origins);
        }
    );
}
