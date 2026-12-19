// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The one seam between the materials viewer (#3004) and the metadata index (#3005). The viewer's side column states what
// the registry already has; what the index adds (the about line, the keywords, the extracted text) comes through
// `MaterialFindFacts`. Until the index exists nothing is returned, and the column says only what it knows. #3005 replaces
// the body of this hook with a read of its own store: no other file of the viewer changes.

import { EmptyFindFacts, MaterialFindFacts } from "./materials-viewer-model";
import { Material } from "./materials-model";

export function useMaterialFindFacts(_m: Material): MaterialFindFacts {
    return EmptyFindFacts;
}
