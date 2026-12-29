// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Brokk's tips (FR-BOSS-015, #2941): now and then, at most once a day, a tip about MoltenTerm in his bubble. What is told,
// in which order, and when a tip may show itself: pure, so the rules are tested without a window. The window's side is
// brokk-tips-store.ts, and the showing is use-brokk-tip.ts.
//
// It is part of the avatar's up-front JavaScript: it imports nothing of the portrait.

import type { QueueQuestion } from "../agent-queue/queue-model";
import { helloDayKey } from "./brokk-colleague";

// A tip may carry one mark, drawn as code inside its line: a shortcut (the id of the shortcut registry, shown with the
// keys of this platform) or a literal text.
export type TipMark = { shortcut: string } | { code: string };

// `key` is the tip's line in the dictionaries (`{name}` is Brokk's name, `{mark}` its mark). `feature` is what the tip
// talks about, when that is not shipped yet: the tip waits in the catalogue until it is.
export type TipEntry = { id: string; key: string; feature?: string; mark?: TipMark };

// What the bubble holds: a tip, the line that says the tips are off, or Brokk's question about the queue (FR-MC-055,
// #2986). The question is no tip: it is asked when the queue needs the developer's priorities, once per situation, and
// it speaks under the same calm rules.
export type TipBubble = { kind: "tip"; entry: TipEntry } | { kind: "off" } | { kind: "ask"; question: QueueQuestion };

// In the order they are told: the developer chooses which one comes first.
export const BrokkTipCatalogue: TipEntry[] = [
    { id: "topfield", key: "boss.tips.items.topfield", mark: { shortcut: "top-field" } },
    { id: "newview", key: "boss.tips.items.newview", mark: { shortcut: "new-tab" } },
    { id: "menu", key: "boss.tips.items.menu" },
    { id: "quiet", key: "boss.tips.items.quiet" },
    { id: "pwp", key: "boss.tips.items.pwp", feature: "pwp-prefix", mark: { code: "pwp:" } },
];

// The features a tip may talk about that exist. A feature that ships later (#2939, the private page prefix) is added here
// by the ticket that ships it, and its tip starts to show; until then it is in PendingFeatures, which a test reads so
// that no feature is forgotten there.
export const ShippedFeatures: ReadonlySet<string> = new Set<string>();
export const PendingFeatures: Readonly<Record<string, number>> = { "pwp-prefix": 2939 };

// No key for this long, and the developer is not typing: a tip must never come under the hands of someone who writes.
export const TypingQuietMs = 8000;
// An input in this long, and the developer is here: a tip is never shown to an empty room, where it would close unseen
// and spend the day.
export const PresenceMs = 60000;
// How often a tip that waits looks again, and how often a tip that is up looks at what may have opened over it (a menu,
// a dialog have no event to wait for).
export const IdleCheckMs = 10000;
export const UpCheckMs = 250;

// The memory of the tips, kept once for every window of this computer (brokk-marks.ts, TipsMetaKey): the day of the last
// tip seen (the day turns at 05:00, like the hello's), the last one told, and the ones told in this round. `asked` is
// what Brokk asked about the queue (a question's `ask`): it is never part of a round, so that a question is never asked twice.
export type TipMemory = { day: string; last: string; seen: string[]; asked: string[] };

export const EmptyTips: TipMemory = { day: "", last: "", seen: [], asked: [] };

const MaxSeen = 64;

function textOf(value: unknown): string {
    return typeof value === "string" ? value : "";
}

// The memory as the meta holds it, EmptyTips when there is none or it cannot be read.
export function decodeTips(raw: unknown): TipMemory {
    let value = raw;
    if (typeof raw === "string") {
        try {
            value = JSON.parse(raw);
        } catch {
            return EmptyTips;
        }
    }
    if (value == null || typeof value !== "object" || Array.isArray(value)) {
        return EmptyTips;
    }
    const memory = value as Record<string, unknown>;
    if (memory.v !== 1) {
        return EmptyTips;
    }
    return {
        day: textOf(memory.day),
        last: textOf(memory.last),
        seen: wordsOf(memory.seen),
        asked: wordsOf(memory.asked),
    };
}

function wordsOf(list: unknown): string[] {
    if (!Array.isArray(list)) {
        return [];
    }
    return [...new Set(list.filter((id): id is string => typeof id === "string" && id !== ""))].slice(-MaxSeen);
}

export function encodeTips(memory: TipMemory): string {
    return JSON.stringify({ v: 1, day: memory.day, last: memory.last, seen: memory.seen, asked: memory.asked });
}

// The tips that may be told: the ones whose feature exists.
export function tipsToTell(
    catalogue: TipEntry[] = BrokkTipCatalogue,
    shipped: ReadonlySet<string> = ShippedFeatures
): TipEntry[] {
    return catalogue.filter((entry) => entry.feature == null || shipped.has(entry.feature));
}

// The next tip: the first of the catalogue that was not told in this round and is not the one told last. When every tip
// was told, a new round starts, and the last one is still skipped: a tip comes back only after all the others, and never
// twice in a row. With one tip to tell, it shows once, and shows again only when a second one exists.
export function nextTip(
    memory: TipMemory,
    catalogue: TipEntry[] = BrokkTipCatalogue,
    shipped: ReadonlySet<string> = ShippedFeatures
): TipEntry {
    return (
        tipsToTell(catalogue, shipped).find((entry) => !memory.seen.includes(entry.id) && entry.id !== memory.last) ??
        null
    );
}

// The tip was seen at `now`: its day is spent, and the round moves on (it starts again once every tip to tell was told).
export function afterTipSeen(
    memory: TipMemory,
    id: string,
    now: number,
    catalogue: TipEntry[] = BrokkTipCatalogue,
    shipped: ReadonlySet<string> = ShippedFeatures
): TipMemory {
    const seen = [...memory.seen.filter((told) => told !== id), id];
    const roundOver = tipsToTell(catalogue, shipped).every((entry) => seen.includes(entry.id));
    return { day: helloDayKey(now), last: id, seen: roundOver ? [] : seen.slice(-MaxSeen), asked: memory.asked };
}

// The question was put to the developer, answered or closed: it is not put again. It is Brokk's word of the day, so no tip
// follows it at once; the round of tips is left as it was.
export function afterAsked(memory: TipMemory, ask: string, now: number): TipMemory {
    const asked = memory.asked.includes(ask) ? memory.asked : [...memory.asked, ask].slice(-MaxSeen);
    return { ...memory, day: helloDayKey(now), asked };
}

// What decides whether a tip may show itself. Most of it is read again at every look, as the world changes without an event.
export type TipFacts = {
    now: number;
    // boss:tips (on when unset).
    on: boolean;
    // The avatar can be seen: in a view on screen, and not the one that hangs when there is no sidebar. The collapsed
    // sidebar's strip is out of sight at rest, but a tip brings it out.
    visible: boolean;
    // This page is the one in front (visible and focused): with several windows, only one shows the tip.
    front: boolean;
    quiet: boolean;
    // A menu, a dialog, the brainstorm mode or his group is open.
    overlay: boolean;
    groupOpen: boolean;
    // A visit scene stands in his place.
    sceneUp: boolean;
    // He has something to tell, and the gate holds him back (the halo).
    cue: boolean;
    // A hello waits to be shown, or its bubble is up.
    helloWaiting: boolean;
    helloUp: boolean;
    // A talk with him is in progress.
    talking: boolean;
    // The last keystroke, and the last input of any kind, on this page (Unix ms); null before any.
    lastKeyAt: number;
    lastInputAt: number;
    // What the queue needs him to answer (FR-MC-055), or null; read once the queue's snapshot is in.
    queue: QueueQuestion;
};

// Nothing else is up or waiting, so that a tip never speaks over something. `ignoreOff`: the confirmation that tips are
// off stands while the setting is off, since that is what it tells.
export function tipsCalm(facts: TipFacts, options: { ignoreOff?: boolean } = {}): boolean {
    return (
        (facts.on || options.ignoreOff === true) &&
        facts.visible &&
        facts.front &&
        !facts.quiet &&
        !facts.overlay &&
        !facts.groupOpen &&
        !facts.sceneUp &&
        !facts.cue &&
        !facts.helloWaiting &&
        !facts.helloUp &&
        !facts.talking
    );
}

export type TipCue = {
    // The tip to show now, or null.
    tip: TipEntry;
    // The question about the queue to put now, or null: it goes before a tip.
    ask: QueueQuestion;
    // When to look again for a reason that ends at a known time (the typing), or null.
    wakeAt: number;
};

// The question that waits for its turn: the queue has one and it was not put yet. The question is part of the queue's
// snapshot, which the developer's own priorities answer, so asking it once is enough.
export function questionToAsk(memory: TipMemory, facts: TipFacts): QueueQuestion {
    const question = facts.queue;
    return question != null && !memory.asked.includes(question.ask) ? question : null;
}

// The bubble to show now: only when nothing else is up (tipsCalm), the developer is here and is not typing, and either the
// queue has a question not put yet, or none tip was seen today and one is left to tell. The question goes first and
// spends no day of the tips.
export function tipCue(
    memory: TipMemory,
    facts: TipFacts,
    catalogue: TipEntry[] = BrokkTipCatalogue,
    shipped: ReadonlySet<string> = ShippedFeatures
): TipCue {
    const none: TipCue = { tip: null, ask: null, wakeAt: null };
    if (!tipsCalm(facts)) {
        return none;
    }
    if (facts.lastInputAt == null || facts.now - facts.lastInputAt >= PresenceMs) {
        return none;
    }
    const question = questionToAsk(memory, facts);
    const next = memory.day === helloDayKey(facts.now) ? null : nextTip(memory, catalogue, shipped);
    if (question == null && next == null) {
        return none;
    }
    if (facts.lastKeyAt != null && facts.now - facts.lastKeyAt < TypingQuietMs) {
        return { tip: null, ask: null, wakeAt: facts.lastKeyAt + TypingQuietMs };
    }
    return question != null ? { tip: null, ask: question, wakeAt: null } : { tip: next, ask: null, wakeAt: null };
}

// A translated line carries its mark where the dictionary puts `{mark}`: the view asks for the line with this stand-in
// (a character no text holds) and cuts it there, so that the mark is drawn as code and the rest is plain text, never HTML.
export const TipMarkToken = "\uE000";

export function splitTipText(text: string): { before: string; after: string; marked: boolean } {
    const at = text.indexOf(TipMarkToken);
    if (at < 0) {
        return { before: text, after: "", marked: false };
    }
    return { before: text.slice(0, at), after: text.slice(at + TipMarkToken.length), marked: true };
}

// The line as it is read, mark included: what its length gives the time it stays.
export function tipPlainText(lead: string, text: string, mark: string): string {
    return `${lead} ${text.split(TipMarkToken).join(mark ?? "")}`;
}
