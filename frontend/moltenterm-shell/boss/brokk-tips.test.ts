// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Brokk's tips (FR-BOSS-015, #2941): what is told, in which order, and when a tip may show itself. The rules run on a clock
// moved by hand and on facts given by the test: nothing here waits.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { QueueQuestion } from "../agent-queue/queue-model";
import enLocale from "../i18n/locales/en.json";
import frLocale from "../i18n/locales/fr.json";
import { findShortcut } from "../shortcuts/registry";
import { helloDayKey } from "./brokk-colleague";
import {
    afterAsked,
    afterTipSeen,
    BrokkTipCatalogue,
    decodeTips,
    EmptyTips,
    encodeTips,
    nextTip,
    PendingFeatures,
    PresenceMs,
    questionToAsk,
    ShippedFeatures,
    splitTipText,
    tipCue,
    TipEntry,
    TipFacts,
    TipMarkToken,
    TipMemory,
    tipPlainText,
    tipsCalm,
    tipsToTell,
    TypingQuietMs,
} from "./brokk-tips";

const at = (day: number, hour: number, minute = 0) => new Date(2026, 11, day, hour, minute, 0).getTime();
const Now = at(10, 14);

const Calm: TipFacts = {
    now: Now,
    on: true,
    visible: true,
    front: true,
    quiet: false,
    overlay: false,
    groupOpen: false,
    sceneUp: false,
    cue: false,
    helloWaiting: false,
    helloUp: false,
    talking: false,
    lastKeyAt: Now - 20000,
    lastInputAt: Now - 5000,
    queue: null,
};

const ids = (entries: TipEntry[]) => entries.map((entry) => entry.id);

function placeholders(text: string): string[] {
    return [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
}

function lookup(locale: unknown, key: string): string {
    let node: any = locale;
    for (const part of key.split(".")) {
        node = node?.[part];
    }
    return typeof node === "string" ? node : null;
}

describe("the catalogue", () => {
    it("holds the five tips in the order they are told, the private page one last", () => {
        expect(ids(BrokkTipCatalogue)).toEqual(["topfield", "newview", "menu", "quiet", "pwp"]);
        expect(new Set(ids(BrokkTipCatalogue)).size).toBe(BrokkTipCatalogue.length);
    });

    it("tells four tips today: the private page prefix waits for the ticket that ships it", () => {
        expect(ids(tipsToTell())).toEqual(["topfield", "newview", "menu", "quiet"]);
        expect(PendingFeatures).toEqual({ "pwp-prefix": 2939 });
        expect([...ShippedFeatures]).toEqual([]);
    });

    it("forgets no feature: each one a tip talks about is shipped or pending, never both", () => {
        const features = BrokkTipCatalogue.map((entry) => entry.feature).filter((feature) => feature != null);
        for (const feature of features) {
            expect(ShippedFeatures.has(feature) !== feature in PendingFeatures).toBe(true);
        }
        for (const feature of [...ShippedFeatures, ...Object.keys(PendingFeatures)]) {
            expect(features).toContain(feature);
        }
    });

    it("tells the private page tip once its feature ships, with the mark the developer types", () => {
        const shipped = new Set(["pwp-prefix"]);
        expect(ids(tipsToTell(BrokkTipCatalogue, shipped))).toEqual(["topfield", "newview", "menu", "quiet", "pwp"]);
        const entry = BrokkTipCatalogue.find((e) => e.id === "pwp");
        expect(entry.mark).toEqual({ code: "pwp:" });
        expect(entry.key).toBe("boss.tips.items.pwp");
    });

    it("marks the two shortcuts by their id in the registry, which exists", () => {
        const marks = BrokkTipCatalogue.filter((entry) => entry.mark != null && "shortcut" in entry.mark).map(
            (entry) => (entry.mark as { shortcut: string }).shortcut
        );
        expect(marks).toEqual(["top-field", "new-tab"]);
        for (const id of marks) {
            expect(findShortcut(id)).toBeTruthy();
        }
    });

    it("has a line in both dictionaries, with the same placeholders, and {mark} exactly where there is a mark", () => {
        for (const entry of BrokkTipCatalogue) {
            const en = lookup(enLocale, entry.key);
            const fr = lookup(frLocale, entry.key);
            expect(en, `${entry.key} in en.json`).toBeTruthy();
            expect(fr, `${entry.key} in fr.json`).toBeTruthy();
            expect(placeholders(fr), entry.key).toEqual(placeholders(en));
            expect(placeholders(en).includes("mark"), entry.key).toBe(entry.mark != null);
        }
    });

    it("speaks to the developer as vous in French, and never opens with a capital: the lead gives the sentence its start", () => {
        for (const entry of BrokkTipCatalogue) {
            const fr = lookup(frLocale, entry.key);
            expect(fr).not.toMatch(/\b(tu|toi|ton|ta|tes|te)\b/i);
            expect(fr[0]).toBe(fr[0].toLowerCase());
            const en = lookup(enLocale, entry.key);
            expect(en[0]).toBe(en[0].toLowerCase());
        }
    });
});

// The prefix was renamed from its first name: no source, no dictionary and no catalogue keeps the old one (#2941). Spelled
// in two parts so that this file does not hold it either.
const OldPrefix = "p" + "vp";
const Sources = [
    "brokk-tips.ts",
    "brokk-tips-store.ts",
    "use-brokk-tip.ts",
    "brokk-tip-words.ts",
    "brokk-tip-bubble.tsx",
].map((file) => [file, readFileSync(join(__dirname, file), "utf8")] as const);

describe("the private page prefix is pwp:", () => {
    it("never appears under its first name", () => {
        for (const [file, source] of Sources) {
            expect(source.toLowerCase().includes(OldPrefix), file).toBe(false);
        }
        expect(JSON.stringify(enLocale).toLowerCase().includes(OldPrefix)).toBe(false);
        expect(JSON.stringify(frLocale).toLowerCase().includes(OldPrefix)).toBe(false);
    });
});

describe("the memory of the tips", () => {
    it("is kept as JSON in the meta and read back whole", () => {
        const memory: TipMemory = {
            day: "2026-12-10",
            last: "menu",
            seen: ["topfield", "menu"],
            asked: ["priorities", "project:/work/notes"],
        };
        expect(decodeTips(encodeTips(memory))).toEqual(memory);
        expect(decodeTips(JSON.parse(encodeTips(memory)))).toEqual(memory);
    });

    it("starts empty when there is none, it cannot be read or it is of another version", () => {
        for (const raw of [undefined, null, "", "not json", "[]", "7", { v: 2, day: "x" }, [], 3, '{"day":"x"}']) {
            expect(decodeTips(raw)).toEqual(EmptyTips);
        }
    });

    it("drops what is not an id and an id told twice", () => {
        const raw = JSON.stringify({ v: 1, day: 4, last: "menu", seen: ["menu", "", 3, null, "menu", "quiet"] });
        expect(decodeTips(raw)).toEqual({ day: "", last: "menu", seen: ["menu", "quiet"], asked: [] });
    });

    it("reads a memory written before the questions: nothing was asked", () => {
        const raw = JSON.stringify({ v: 1, day: "2026-12-10", last: "menu", seen: ["menu"] });
        expect(decodeTips(raw).asked).toEqual([]);
    });
});

describe("which tip comes next", () => {
    it("is the first of the catalogue that was not told in this round", () => {
        expect(nextTip(EmptyTips).id).toBe("topfield");
        expect(nextTip({ day: "d", last: "topfield", seen: ["topfield"], asked: [] }).id).toBe("newview");
        expect(nextTip({ day: "d", last: "newview", seen: ["topfield", "newview"], asked: [] }).id).toBe("menu");
    });

    it("never repeats the one told last, and has none to tell once every tip to tell was told", () => {
        expect(nextTip({ day: "d", last: "topfield", seen: [], asked: [] }).id).toBe("newview");
        expect(
            nextTip({ day: "d", last: "quiet", seen: ["topfield", "newview", "menu", "quiet"], asked: [] })
        ).toBeNull();
    });

    it("tells every tip once, then starts a new round that does not open with the one told last", () => {
        let memory = EmptyTips;
        const told: string[] = [];
        for (let day = 0; day < 9; day++) {
            const tip = nextTip(memory);
            told.push(tip.id);
            memory = afterTipSeen(memory, tip.id, at(1 + day, 14));
        }
        expect(told).toEqual([
            "topfield",
            "newview",
            "menu",
            "quiet",
            "topfield",
            "newview",
            "menu",
            "quiet",
            "topfield",
        ]);
    });

    it("tells the private page tip in its place once it ships, without losing the round", () => {
        const shipped = new Set(["pwp-prefix"]);
        let memory: TipMemory = { day: "d", last: "quiet", seen: [], asked: [] };
        const told: string[] = [];
        for (let day = 0; day < 5; day++) {
            const tip = nextTip(memory, BrokkTipCatalogue, shipped);
            told.push(tip.id);
            memory = afterTipSeen(memory, tip.id, at(1 + day, 14), BrokkTipCatalogue, shipped);
        }
        expect(told).toEqual(["topfield", "newview", "menu", "quiet", "pwp"]);
        expect(memory.seen).toEqual([]);
        expect(memory.last).toBe("pwp");
    });

    it("never repeats a tip twice in a row, whatever the catalogue", () => {
        const two: TipEntry[] = [
            { id: "a", key: "a" },
            { id: "b", key: "b" },
        ];
        let memory = EmptyTips;
        const told: string[] = [];
        for (let day = 0; day < 6; day++) {
            const tip = nextTip(memory, two);
            told.push(tip.id);
            memory = afterTipSeen(memory, tip.id, at(1 + day, 14), two);
        }
        expect(told).toEqual(["a", "b", "a", "b", "a", "b"]);
        const one: TipEntry[] = [{ id: "a", key: "a" }];
        const after = afterTipSeen(EmptyTips, "a", Now, one);
        expect(nextTip(EmptyTips, one).id).toBe("a");
        expect(nextTip(after, one)).toBeNull();
    });

    it("spends the day it was seen on, and the day turns at 05:00", () => {
        const memory = afterTipSeen(EmptyTips, "topfield", at(10, 14));
        expect(memory.day).toBe(helloDayKey(at(10, 14)));
        expect(helloDayKey(at(11, 4, 59))).toBe(memory.day);
        expect(helloDayKey(at(11, 5, 0))).not.toBe(memory.day);
    });
});

describe("when a tip may show itself", () => {
    it("shows the first tip to a developer who is here, does not type and has seen none today", () => {
        expect(tipCue(EmptyTips, Calm)).toEqual({ tip: BrokkTipCatalogue[0], ask: null, wakeAt: null });
    });

    it("shows at most one a day, and the next one once the day has turned at 05:00", () => {
        const seenToday = afterTipSeen(EmptyTips, "topfield", at(10, 14));
        const here = (now: number): TipFacts => ({ ...Calm, now, lastInputAt: now - 1000, lastKeyAt: null });
        expect(tipCue(seenToday, Calm).tip).toBeNull();
        expect(tipCue(seenToday, here(at(10, 23, 30))).tip).toBeNull();
        expect(tipCue(seenToday, here(at(11, 4, 59))).tip).toBeNull();
        expect(tipCue(seenToday, here(at(11, 5, 0))).tip.id).toBe("newview");
    });

    it("waits for anything else that is up or waiting, and tells why nothing shows", () => {
        const blockers: Partial<TipFacts>[] = [
            { on: false },
            { visible: false },
            { front: false },
            { quiet: true },
            { overlay: true },
            { groupOpen: true },
            { sceneUp: true },
            { cue: true },
            { helloWaiting: true },
            { helloUp: true },
            { talking: true },
        ];
        for (const blocker of blockers) {
            const facts = { ...Calm, ...blocker };
            expect(tipsCalm(facts), JSON.stringify(blocker)).toBe(false);
            expect(tipCue(EmptyTips, facts), JSON.stringify(blocker)).toEqual({ tip: null, ask: null, wakeAt: null });
        }
        expect(tipsCalm(Calm)).toBe(true);
    });

    it("does not come under the hands of someone who types, and says when to look again", () => {
        const typing = { ...Calm, lastKeyAt: Now - 2000 };
        expect(tipCue(EmptyTips, typing)).toEqual({ tip: null, ask: null, wakeAt: Now - 2000 + TypingQuietMs });
        expect(tipCue(EmptyTips, { ...Calm, lastKeyAt: Now - TypingQuietMs + 1 }).tip).toBeNull();
        expect(tipCue(EmptyTips, { ...Calm, lastKeyAt: Now - TypingQuietMs }).tip.id).toBe("topfield");
        expect(tipCue(EmptyTips, { ...Calm, lastKeyAt: null }).tip.id).toBe("topfield");
    });

    it("does not come to an empty room: it would close unseen and spend the day", () => {
        expect(tipCue(EmptyTips, { ...Calm, lastInputAt: null }).tip).toBeNull();
        expect(tipCue(EmptyTips, { ...Calm, lastInputAt: Now - PresenceMs }).tip).toBeNull();
        expect(tipCue(EmptyTips, { ...Calm, lastInputAt: Now - PresenceMs + 1 }).tip.id).toBe("topfield");
    });

    it("has nothing to say once every tip to tell was told", () => {
        const told: TipMemory = { day: "d", last: "quiet", seen: ["topfield", "newview", "menu", "quiet"], asked: [] };
        expect(tipCue(told, Calm)).toEqual({ tip: null, ask: null, wakeAt: null });
    });

    it("keeps standing while the tips are off when it is the line that says so", () => {
        const off = { ...Calm, on: false };
        expect(tipsCalm(off)).toBe(false);
        expect(tipsCalm(off, { ignoreOff: true })).toBe(true);
        expect(tipsCalm({ ...off, overlay: true }, { ignoreOff: true })).toBe(false);
    });
});

describe("a line with its mark", () => {
    it("is cut where the dictionary puts {mark}, so the mark is drawn as code and the rest as text", () => {
        const text = `press ${TipMarkToken} to search`;
        expect(splitTipText(text)).toEqual({ before: "press ", after: " to search", marked: true });
        expect(splitTipText("right-click him")).toEqual({ before: "right-click him", after: "", marked: false });
    });

    it("is read whole, mark included, which gives the time it stays", () => {
        expect(tipPlainText("Did you know:", `press ${TipMarkToken} to search`, "⌘L")).toBe(
            "Did you know: press ⌘L to search"
        );
        expect(tipPlainText("Did you know:", "right-click him", "")).toBe("Did you know: right-click him");
    });

    it("uses a stand-in no dictionary text holds", () => {
        expect(JSON.stringify(enLocale).includes(TipMarkToken)).toBe(false);
        expect(JSON.stringify(frLocale).includes(TipMarkToken)).toBe(false);
    });
});

describe("Brokk's question about the queue (FR-MC-055)", () => {
    const Priorities: QueueQuestion = { ask: "priorities", dir: "", ticket: 0, projects: 3, tasks: 9 };
    const Notes: QueueQuestion = { ask: "project:/work/notes", dir: "/work/notes", ticket: 12, projects: 1, tasks: 1 };
    const asking = (question: QueueQuestion): TipFacts => ({ ...Calm, queue: question });

    it("is put to a developer who is here, under the same calm as a tip", () => {
        expect(tipCue(EmptyTips, asking(Priorities))).toEqual({ tip: null, ask: Priorities, wakeAt: null });
        expect(questionToAsk(EmptyTips, asking(Priorities))).toBe(Priorities);
        expect(questionToAsk(EmptyTips, Calm)).toBeNull();
    });

    it("goes before a tip, and is Brokk's word of the day without touching the round of tips", () => {
        const seenToday = afterTipSeen(EmptyTips, "topfield", Now);
        expect(tipCue(seenToday, asking(Notes)).ask).toBe(Notes);
        const asked = afterAsked(EmptyTips, Priorities.ask, Now);
        expect(asked.day).toBe(helloDayKey(Now));
        expect(asked.seen).toEqual([]);
        expect(asked.last).toBe("");
        expect(tipCue(asked, Calm).tip).toBeNull();
        const nextDay = { ...Calm, now: at(11, 5, 0), lastInputAt: at(11, 5, 0) - 1000, lastKeyAt: null };
        expect(tipCue(asked, nextDay).tip.id).toBe("topfield");
    });

    it("is never put twice, whether it was answered or closed", () => {
        const asked = afterAsked(EmptyTips, Priorities.ask, Now);
        expect(tipCue(asked, asking(Priorities))).toEqual({ tip: null, ask: null, wakeAt: null });
        expect(afterAsked(asked, Priorities.ask, Now).asked).toEqual([Priorities.ask]);
        expect(tipCue(asked, asking(Notes)).ask).toBe(Notes);
        expect(decodeTips(encodeTips(afterAsked(asked, Notes.ask, Now))).asked).toEqual([Priorities.ask, Notes.ask]);
    });

    it("stays in the memory when a round of tips turns", () => {
        const asked = afterAsked(EmptyTips, Notes.ask, Now);
        const told = ["topfield", "newview", "menu", "quiet"].reduce(
            (memory, id) => afterTipSeen(memory, id, Now),
            asked
        );
        expect(told.seen).toEqual([]);
        expect(told.asked).toEqual([Notes.ask]);
    });

    it("waits for whatever else is up, and for the hands that type", () => {
        for (const blocker of [
            { on: false },
            { quiet: true },
            { overlay: true },
            { groupOpen: true },
            { talking: true },
        ]) {
            expect(tipCue(EmptyTips, { ...asking(Priorities), ...blocker }), JSON.stringify(blocker)).toEqual({
                tip: null,
                ask: null,
                wakeAt: null,
            });
        }
        const typing = { ...asking(Priorities), lastKeyAt: Now - 2000 };
        expect(tipCue(EmptyTips, typing)).toEqual({ tip: null, ask: null, wakeAt: Now - 2000 + TypingQuietMs });
        expect(tipCue(EmptyTips, { ...asking(Priorities), lastInputAt: Now - PresenceMs }).ask).toBeNull();
    });

    it("is asked even when a tip was seen today and the round has nothing left to tell", () => {
        const told: TipMemory = { day: helloDayKey(Now), last: "quiet", seen: ["topfield"], asked: [] };
        expect(tipCue(told, asking(Priorities)).ask).toBe(Priorities);
    });
});
