// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Electron main's shipped dictionaries, each its own chunk next to dist/main/index.js and loaded on demand (#2854): main
// speaks one language at a time, so it imports the one it resolves, and another when the interface language changes
// (emain/moltenterm-i18n.ts). The two dictionaries were 1.69 MB of the entry chunk when they were imported up front
// (i18n-locales-eager.ts, which the tests and the preview server still use).

import { Dictionary, provideShippedLanguages } from "./i18n-core";

provideShippedLanguages(
    import.meta.glob("./locales/*.json", { import: "default" }) as unknown as Record<string, () => Promise<Dictionary>>
);
