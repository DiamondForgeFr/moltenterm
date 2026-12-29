// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// A click on a file of the Validate window's Explanation (FR-REV-038 AC3) opens the PR's review on that file. A Review tab
// just created has no page yet, so the ask is left in the tab's meta, as Assisted review's is (review-assist.ts): the tab's
// page takes it once and shows the file. Only a path is carried, never a line or a blob: the tab reads the file itself.

import { globalStore } from "@/app/store/jotaiStore";
import * as WOS from "@/app/store/wos";
import { RpcApi } from "@/app/store/wshclientapi";
import { TabRpcClient } from "@/app/store/wshrpcutil";
import { fireAndForget } from "@/util/util";

export const ReviewFileMetaKey = "molten:review:file";

// An ask older than this is not honoured: the tab was opened much later, by other means.
export const ReviewFileMaxAgeMs = 2 * 60 * 1000;

export type ReviewFileRequest = { at: number; path: string };

export function readFileRequest(value: any, now: number): ReviewFileRequest {
    if (value == null || typeof value.at !== "number" || typeof value.path !== "string" || value.path === "") {
        return null;
    }
    if (Math.abs(now - value.at) > ReviewFileMaxAgeMs) {
        return null;
    }
    return { at: value.at, path: value.path };
}

export async function requestFile(tabId: string, path: string): Promise<void> {
    await RpcApi.SetMetaCommand(TabRpcClient, {
        oref: WOS.makeORef("tab", tabId),
        meta: { [ReviewFileMetaKey]: { at: Date.now(), path } } as MetaType,
    });
}

async function clearFile(tabId: string): Promise<void> {
    await RpcApi.SetMetaCommand(TabRpcClient, {
        oref: WOS.makeORef("tab", tabId),
        meta: { [ReviewFileMetaKey]: null } as MetaType,
    });
}

// watchFileRequests shows the file asked in the tab's meta, once per ask; the returned function stops watching.
export function watchFileRequests(tabId: string, show: (path: string) => void): () => void {
    if (!tabId) {
        return () => {};
    }
    const tabAtom = WOS.getWaveObjectAtom<Tab>(WOS.makeORef("tab", tabId));
    const done = new Set<number>();
    const check = () => {
        const meta = globalStore.get(tabAtom)?.meta as Record<string, any>;
        const request = readFileRequest(meta?.[ReviewFileMetaKey], Date.now());
        if (request == null || done.has(request.at)) {
            return;
        }
        done.add(request.at);
        fireAndForget(async () => {
            await clearFile(tabId);
            show(request.path);
        });
    };
    const unsub = globalStore.sub(tabAtom, check);
    check();
    return unsub;
}
