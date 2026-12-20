// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The words of a tip as the developer reads them (FR-BOSS-015, #2941): its lead, its line in the interface language with
// Brokk's name in it, and its mark (the shortcut with the keys of this platform, or a literal text), cut out of the line so
// that the bubble draws it as code and the rest as plain text. Read at the moment the bubble is drawn or timed, never kept:
// the language changes without a restart. The question about the queue (FR-MC-055, #2986) is told here too: its line and
// the sub-line that says it is answered by a click.

import { baseName, type QueueQuestion } from "../agent-queue/queue-model";
import type { TFunction } from "../i18n/i18n";
import { formatShortcutById } from "../shortcuts/format";
import { splitTipText, TipBubble, TipEntry, TipMarkToken, tipPlainText } from "./brokk-tips";

export type TipWords =
    | { kind: "tip"; lead: string; before: string; mark: string; after: string; marked: boolean; plain: string }
    | { kind: "off"; text: string; plain: string }
    | { kind: "ask"; text: string; sub: string; plain: string };

export function tipMarkText(entry: TipEntry): string {
    if (entry.mark == null) {
        return "";
    }
    return "shortcut" in entry.mark ? formatShortcutById(entry.mark.shortcut) : entry.mark.code;
}

// "Notes #12": the project that joined the queue and the ticket of its first waiting task, when it has one.
export function questionWhat(question: QueueQuestion): string {
    const project = baseName(question.dir);
    return question.ticket > 0 ? `${project} #${question.ticket}` : project;
}

export function askWords(question: QueueQuestion, tr: TFunction): { text: string; sub: string } {
    if (question.dir === "") {
        return {
            text: tr("boss.queue.ask.priorities", { projects: question.projects }),
            sub: tr("boss.queue.ask.prioritiesSub", { tasks: question.tasks }),
        };
    }
    return {
        text: tr("boss.queue.ask.project", { what: questionWhat(question), project: baseName(question.dir) }),
        sub: "",
    };
}

export function tipWords(bubble: TipBubble, tr: TFunction, name: string): TipWords {
    if (bubble.kind === "off") {
        const text = tr("boss.tips.turnedOff", { name });
        return { kind: "off", text, plain: text };
    }
    if (bubble.kind === "ask") {
        const words = askWords(bubble.question, tr);
        return { kind: "ask", ...words, plain: `${words.text} ${words.sub}`.trim() };
    }
    const lead = tr("boss.tips.lead");
    const text = tr(bubble.entry.key, { name, mark: TipMarkToken });
    const mark = tipMarkText(bubble.entry);
    return { kind: "tip", lead, ...splitTipText(text), mark, plain: tipPlainText(lead, text, mark) };
}
