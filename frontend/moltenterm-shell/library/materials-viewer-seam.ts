// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The one seam between the materials viewer (#3004) and the metadata index (#3005, FR-MAT-020). The viewer's side column
// and its (i) button are `MaterialInfo` and `MaterialInfoToggle`, with the names and the props of material-info.tsx of
// #3005; the keywords its field proposes come from `knownKeywords`, the page count of a PDF from `materialPages`. Until
// the index is merged the viewer draws its own column (materials-viewer-info.tsx) from what the registry already has.
//
// What the second pull request to merge does, and nothing else:
//   export { MaterialInfo, MaterialInfoToggle } from "./material-info";
//   export type { MaterialInfoCalls, MaterialInfoProps } from "./material-info";
//   export { projectKeywords as knownKeywords } from "./materials-metadata";
//   export type { KeywordCount } from "./materials-metadata";
// then deletes materials-viewer-info.tsx and the `viewer.find` and `viewer.from` strings. `materialPages` reads
// `index.pages` of #3005's Material and needs no wiring. The section passes `{ material, known, currentWorkspaceId, live }`
// to the column (MaterialInfoHost, which gives `live` while a panel shows the material) and the viewer passes
// `{ open, onToggle }` to the button, as material-info.tsx of #3005 reads them.

import type { Material } from "./materials-model";
import type { KeywordCount } from "./materials-viewer-info";

export { MaterialInfo, MaterialInfoToggle } from "./materials-viewer-info";
export type { KeywordCount, MaterialInfoCalls, MaterialInfoProps } from "./materials-viewer-info";

// The keywords the materials of a project use, the most used first. The index of #3005 keeps them on the material.
export function knownKeywords(_materials: Material[], _project: string): KeywordCount[] {
    return [];
}

// The page count of a PDF, when the index has read it: the foot says "Page 2 of 6" instead of "Page 2". The index adds
// `index.pages` to the material; until then the field is absent and the count is unknown (0).
export function materialPages(m: Material): number {
    return (m as Material & { index?: { pages?: number } })?.index?.pages ?? 0;
}
