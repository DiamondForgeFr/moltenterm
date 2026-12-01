// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Opening the CI/CD panel on one of its tabs from elsewhere (the release run panel's link to the CI it waits on,
// #836). Kept apart from the view so its callers do not load it. A caller names a tab, or one of the names the panel had
// before #2699 (local, remote, cd), which land on the tab that holds what that one held (cicd-tabs.ts).

import { globalStore } from "@/app/store/jotaiStore";
import { atom, PrimitiveAtom } from "jotai";
import type { PanelOrigin } from "../app-panel-model";
import { openMoltentermView } from "../open-view";
import { asCicdTarget, type CicdTabName, type CicdTarget } from "./cicd-tabs";

export const CicdViewType = "molten-cicd";

// sha: the commit whose local CI run the panel brings into view (the header's CI verdict is about one commit, #2740).
export type CicdTabRequest = CicdTarget & { at: number; sha?: string };

export const CicdTabRequestAtom = atom(null) as PrimitiveAtom<CicdTabRequest>;

// From a call to action inside a panel (the release card's link), origin opens the CI/CD panel beside that panel, or
// focuses the view's own one on the tab (#1844). The panel's saved tab (cicd:runs) is never written: the view reads the
// request and keeps it to itself.
export async function openCicdTab(
    request: CicdTabName | CicdTarget,
    origin?: PanelOrigin,
    sha?: string
): Promise<void> {
    globalStore.set(CicdTabRequestAtom, { ...asCicdTarget(request), at: Date.now(), sha: sha || undefined });
    await openMoltentermView(CicdViewType, origin);
}
