// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The calls of the metadata index (FR-MAT-020) to the materials registry of wavesrv: the developer's keyword edit and the
// text read out of a copy. Both go to the registry of this computer; nothing here reaches the network.

import { TabRpcClient } from "@/app/store/wshrpcutil";
import { MaterialTagCommand, MaterialTextCommand, normalizeKeyword } from "./materials-metadata";
import { type Material, MaterialsRoute } from "./materials-model";

const CallTimeoutMs = 5000;

// Adds a keyword to a material, or removes it; the registry remembers a removal so that no agent brings the keyword back
// (AC6). It answers with the material as it is kept now.
export async function editMaterialKeyword(m: Material, keyword: string, remove: boolean): Promise<Material> {
    return TabRpcClient.wshRpcCall(
        MaterialTagCommand,
        { project: m.project, id: m.id, tag: normalizeKeyword(keyword), remove },
        { route: MaterialsRoute, timeout: CallTimeoutMs }
    );
}

// The text read out of the copy, for the "See the text" row (AC3). "" for a material that has none.
export async function readMaterialText(m: Material): Promise<string> {
    const answer: { text?: string } = await TabRpcClient.wshRpcCall(
        MaterialTextCommand,
        { project: m.project, id: m.id },
        { route: MaterialsRoute, timeout: CallTimeoutMs }
    );
    return answer?.text ?? "";
}
