// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// "New private page" from a key or the app menu (#2727): a web page panel in a session of its own, to the right of the
// focused panel, as the page a link needs. The panel and its chooser code load on use, out of the JS every view loads
// up front (NFR-PERF-003).

import { fireAndForget } from "@/util/util";
import { privateBlockDef } from "./private-page";

export function openNewPrivatePage(): void {
    fireAndForget(async () => {
        const { createBesideFocused } = await import("../app-panel");
        await createBesideFocused(privateBlockDef("private"));
    });
}
