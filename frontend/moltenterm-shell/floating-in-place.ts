// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The hook lives in the suite kit (suite/floating-in-place.ts, #2646), next to the popover that uses it; the surfaces
// that already import it from here keep their import.
export { placedFloatingStyles, useFloatingInPlace } from "./suite/floating-in-place";
