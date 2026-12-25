// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The file panel's Move to trash and Delete permanently, attached to the panel's model (FR-FILE-006): a run must outlive
// the view of the folder it began in, which is made again for each folder (use-file-remove.ts). The model's own file holds
// one line, `fileRemove = makePreviewFileRemove(this)`; the rest is here and in the file-select folder.

import { TabRpcClient } from "@/app/store/wshrpcutil";
import { tellClosedRun } from "../../../moltenterm-shell/file-select/closed-run-notice";
import { makeRemoveServices } from "../../../moltenterm-shell/file-select/file-remove";
import { attachFileRemove, type FileRemove } from "../../../moltenterm-shell/file-select/use-file-remove";
import type { PreviewModel } from "./preview-model";

// What the panel does to an entry: the trash of this computer through the application window, a connection's delete by
// the backend (both hops of it with a long wait), the listing's refresh through the view that is shown, and the notice of
// a run that ended after the panel was closed.
export function makePreviewFileRemove(model: PreviewModel): FileRemove {
    return attachFileRemove(
        model,
        makeRemoveServices({
            trashItem: (path) => model.env.electron.trashItem(path),
            deleteFile: (data, opts) => model.env.rpc.FileDeleteCommand(TabRpcClient, data, opts),
            refresh: () => model.refreshCallback?.(),
            closedRun: tellClosedRun,
        })
    );
}
