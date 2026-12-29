// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The file panel's copy, cut, paste and drag, attached to the panel's model (FR-FILE-006 AC-8, AC-9, AC-11, AC-12): a run
// must outlive the view of the folder it began in, which is made again for each folder (use-file-transfer.ts). The model's
// own file holds one line, `fileTransfer = makePreviewFileTransfer(this)`; the rest is here and in the file-select folder.

import { globalStore } from "@/app/store/jotaiStore";
import { TabRpcClient } from "@/app/store/wshrpcutil";
import { tellClosedTransfer } from "../../../moltenterm-shell/file-select/closed-run-notice";
import { attachFileTransfer, type FileTransfer } from "../../../moltenterm-shell/file-select/use-file-transfer";
import type { PreviewModel } from "./preview-model";

// What the panel does to an entry: the engine's three calls through the backend (the run's with a long wait: a big folder
// takes its time), the system clipboard through the application window, the listing's refresh through the view that is
// shown, the bound that confines the panel, and the notice of a run that ended after the panel was closed.
export function makePreviewFileTransfer(model: PreviewModel): FileTransfer {
    return attachFileTransfer(
        model,
        {
            check: (data) => model.env.rpc.FileTransferCheckCommand(TabRpcClient, data),
            transfer: (data, opts) => model.env.rpc.FileTransferCommand(TabRpcClient, data, opts),
            cancel: async (token) => {
                await model.env.rpc.FileTransferCancelCommand(TabRpcClient, { token });
            },
            closedRun: tellClosedTransfer,
            clip: {
                copyFiles: (paths) => model.env.electron.copyFilesToClipboard(paths),
                readFiles: () => model.env.electron.readClipboardFiles(),
            },
        },
        {
            // The model's field initializers run before its constructor sets the block's id, so the id is read when asked.
            get panel() {
                return model.blockId;
            },
            scope: () => globalStore.get(model.confine.scopeAtom),
            refresh: () => model.refreshCallback?.(),
        }
    );
}
