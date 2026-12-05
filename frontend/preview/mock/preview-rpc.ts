// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { RpcApi } from "@/app/store/wshclientapi";
import { initWshrpc } from "@/app/store/wshrpcutil";

// A surface whose model asks the backend (block meta, lists, states) has none in the preview: every typed call answers
// nothing, and the stores that call the tab's client directly get a client that is never connected, so they fail
// quietly instead of throwing while the surface renders.
export function installPreviewRpc(routeId: string): void {
    RpcApi.setMockRpcClient({
        mockWshRpcCall: () => Promise.resolve(null),
        async *mockWshRpcStream() {
            yield null;
        },
    });
    initWshrpc(routeId);
}
