// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// "New private page" from a key or the app menu (#2727): a web page panel in a session of its own, to the right of the
// focused panel, as the page a link needs. The panel and its chooser code load on use, out of the JS every view loads
// up front (NFR-PERF-003). Its address field takes the focus, as a new web page's does (#2936).

import { getBlockComponentModel } from "@/app/store/global";
import { fireAndForget } from "@/util/util";
import type { AddressTarget } from "./address-focus";
import { privateBlockDef } from "./private-page";

export function openNewPrivatePage(): void {
    fireAndForget(async () => {
        const [{ createBesideFocused }, { requestAddressFocus }] = await Promise.all([
            import("../app-panel"),
            import("./address-focus"),
        ]);
        const blockId = await createBesideFocused(privateBlockDef("private"));
        requestAddressFocus(blockId, getBlockComponentModel(blockId)?.viewModel as unknown as AddressTarget);
    });
}
