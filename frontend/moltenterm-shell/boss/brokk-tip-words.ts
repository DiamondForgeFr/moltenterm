// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The words of a tip as the developer reads them (FR-BOSS-015, #2941): its lead, its line in the interface language with
// Brokk's name in it, and its mark (the shortcut with the keys of this platform, or a literal text), cut out of the line so
// that the bubble draws it as code and the rest as plain text. Read at the moment the bubble is drawn or timed, never kept:
// the language changes without a restart.

import type { TFunction } from "../i18n/i18n";
import { formatShortcutById } from "../shortcuts/format";
import { splitTipText, TipBubble, TipEntry, TipMarkToken, tipPlainText } from "./brokk-tips";

export type TipWords =
    | { kind: "tip"; lead: string; before: string; mark: string; after: string; marked: boolean; plain: string }
    | { kind: "off"; text: string; plain: string };

export function tipMarkText(entry: TipEntry): string {
    if (entry.mark == null) {
        return "";
    }
    return "shortcut" in entry.mark ? formatShortcutById(entry.mark.shortcut) : entry.mark.code;
}

export function tipWords(bubble: TipBubble, tr: TFunction, name: string): TipWords {
    if (bubble.kind === "off") {
        const text = tr("boss.tips.turnedOff", { name });
        return { kind: "off", text, plain: text };
    }
    const lead = tr("boss.tips.lead");
    const text = tr(bubble.entry.key, { name, mark: TipMarkToken });
    const mark = tipMarkText(bubble.entry);
    return { kind: "tip", lead, ...splitTipText(text), mark, plain: tipPlainText(lead, text, mark) };
}
