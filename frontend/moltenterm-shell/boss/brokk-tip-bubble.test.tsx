// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What a tip puts in Brokk's bubble (FR-BOSS-015, #2941): the words as the developer reads them, in both languages, and the
// bubble's content drawn from them. The tests run in a plain Node environment, which has no DOM and no page to draw on: the
// bubble's behaviour is tested through its pure parts (brokk-bubble-model.test.ts, use-brokk-tip.test.ts).

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/app/store/jotaiStore", async () => ({ globalStore: (await import("jotai")).createStore() }));

import { translate } from "../i18n/i18n-core";
import { formatShortcutById } from "../shortcuts/format";
import { BrokkTipBubble, TipContent, turnOffClick } from "./brokk-tip-bubble";
import { tipMarkText, tipWords } from "./brokk-tip-words";
import { BrokkTipCatalogue, TipBubble, TipEntry } from "./brokk-tips";

const en = (key: string, vars?: Record<string, string | number>) => translate("en", key, vars);
const fr = (key: string, vars?: Record<string, string | number>) => translate("fr", key, vars);

const entry = (id: string): TipEntry => BrokkTipCatalogue.find((e) => e.id === id);
const tip = (id: string): TipBubble => ({ kind: "tip", entry: entry(id) });

describe("the mark of a tip", () => {
    it("is the shortcut with the keys of this platform, or the text the developer types", () => {
        expect(formatShortcutById("top-field", true)).toBe("⌘L");
        expect(formatShortcutById("new-tab", true)).toBe("⌘N");
        expect(tipMarkText(entry("topfield"))).toBe(formatShortcutById("top-field"));
        expect(tipMarkText(entry("newview"))).toBe(formatShortcutById("new-tab"));
        expect(tipMarkText(entry("pwp"))).toBe("pwp:");
        expect(tipMarkText(entry("menu"))).toBe("");
    });
});

describe("the words of a tip", () => {
    it("reads in English with its lead, the mark cut out as code and Brokk's name where it speaks of him", () => {
        const words = tipWords(tip("menu"), en, "Léa");
        expect(words).toMatchObject({ kind: "tip", lead: "Did you know:", marked: false, mark: "" });
        expect(words.kind === "tip" && words.before).toBe(
            "right-click Léa for his menu: when he comes to fetch you, his preferences, or turn him off"
        );
        expect(words.plain).toBe(
            "Did you know: right-click Léa for his menu: when he comes to fetch you, his preferences, or turn him off"
        );
    });

    it("cuts the line at its mark", () => {
        const words = tipWords(tip("pwp"), en, "Brokk");
        expect(words).toMatchObject({
            kind: "tip",
            before: "type ",
            after: " followed by a search or an address to open a private page",
            mark: "pwp:",
            marked: true,
        });
        expect(words.plain).toBe("Did you know: type pwp: followed by a search or an address to open a private page");
    });

    it("carries the shortcut of the top field and of a new view in its line", () => {
        const topfield = tipWords(tip("topfield"), en, "Brokk");
        expect(topfield.plain).toContain(formatShortcutById("top-field"));
        expect(topfield.kind === "tip" && topfield.after).toBe(
            " to search, go to a view or open an address, wherever you are"
        );
        const newview = tipWords(tip("newview"), en, "Brokk");
        expect(newview.plain).toContain(formatShortcutById("new-tab"));
        expect(newview.kind === "tip" && newview.after).toBe(" for a new view, and choose what goes in it");
    });

    it("names the setting by his name where it points to Settings", () => {
        expect(tipWords(tip("quiet"), en, "Léa").plain).toContain("Settings › Léa");
        expect(tipWords(tip("quiet"), fr, "Léa").plain).toContain("Réglages › Léa");
        expect(tipWords({ kind: "off" }, en, "Léa")).toEqual({
            kind: "off",
            text: "Tips are off. Turn them back on in Settings › Léa.",
            plain: "Tips are off. Turn them back on in Settings › Léa.",
        });
    });

    it("reads in French, with vous and the no-break space before the colon", () => {
        const words = tipWords(tip("pwp"), fr, "Brokk");
        expect(words.plain).toBe(
            "Le saviez-vous : tapez pwp: suivi d'une recherche ou d'une adresse pour ouvrir une page privée"
        );
        const menu = tipWords(tip("menu"), fr, "Brokk");
        expect(menu.plain).toBe(
            "Le saviez-vous : faites un clic droit sur Brokk pour ouvrir son menu : quand il vient vous chercher, ses préférences, ou l'éteindre"
        );
        expect(tipWords({ kind: "off" }, fr, "Brokk")).toMatchObject({
            text: "Astuces désactivées. Vous pouvez les rallumer dans Réglages › Brokk.",
        });
    });

    it("never puts a name in the markup: the words are text", () => {
        const words = tipWords(tip("menu"), en, "<b>Léa</b>");
        const html = renderToStaticMarkup(
            <TipContent words={words} closeLabel="Close" turnOffLabel="Off" onClose={() => {}} onTurnOff={() => {}} />
        );
        expect(html).toContain("&lt;b&gt;Léa&lt;/b&gt;");
        expect(html).not.toContain("<b>");
    });
});

describe("what a tip puts in the bubble", () => {
    const render = (bubble: TipBubble, name = "Brokk") =>
        renderToStaticMarkup(
            <TipContent
                words={tipWords(bubble, en, name)}
                closeLabel={en("boss.tips.close")}
                turnOffLabel={en("boss.tips.turnOff")}
                onClose={() => {}}
                onTurnOff={() => {}}
            />
        );

    it("is the light bulb, the lead, the line with its mark as code, a close button and the one action", () => {
        const html = render(tip("pwp"));
        expect(html).toContain("mt-brokk-tip-bulb");
        expect(html).toMatch(/lucide-lightbulb/);
        expect(html).toContain('<span class="mt-brokk-tip-lead">Did you know:</span>');
        expect(html).toMatch(/<code>pwp:<\/code>/);
        expect(html).toContain('aria-label="Close"');
        expect(html).toContain('data-tip="Close"');
        expect(html).toContain("Don&#x27;t show tips again");
        expect(html.match(/<button/g)).toHaveLength(2);
    });

    it("draws a line with no mark without code", () => {
        expect(render(tip("quiet"))).not.toContain("<code>");
    });

    it("has no action on the line that says the tips are off, and only its close button", () => {
        const html = render({ kind: "off" });
        expect(html).toContain("Tips are off. Turn them back on in Settings › Brokk.");
        expect(html).not.toContain("Don&#x27;t show tips again");
        expect(html).not.toContain("mt-brokk-tip-lead");
        expect(html.match(/<button/g)).toHaveLength(1);
        expect(html).toContain('aria-label="Close"');
    });

    it("uses the suite's buttons and Lucide, never an emoji, and a plain button type", () => {
        const html = render(tip("pwp"));
        expect(html).toContain("molten-btn-icon");
        expect(html).toContain("molten-btn-secondary");
        expect(html.match(/type="button"/g)).toHaveLength(2);
        expect(html).not.toMatch(/\p{Extended_Pictographic}/u);
    });

    it("draws nothing where there is no page: the bubble is drawn over the page, in the body", () => {
        const html = renderToStaticMarkup(
            <BrokkTipBubble
                tip={{ bubble: tip("menu"), dismiss: () => {}, turnOff: () => {} }}
                anchor={{ current: null }}
                name="Brokk"
            />
        );
        expect(html).toBe("");
    });
});

describe("the action does not dismiss the bubble", () => {
    it("turns the tips off and goes no further: a click that reached the bubble would send the confirmation away at once", () => {
        const calls: string[] = [];
        turnOffClick(() => calls.push("off"))({ stopPropagation: () => calls.push("stop") });
        expect(calls).toEqual(["stop", "off"]);
    });
});

// A stylesheet without its comments, which explain the rules in words the patterns below would catch.
function css(file: string): string {
    return readFileSync(join(__dirname, file), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
}

describe("the look of the tip", () => {
    const sheet = css("brokk-tip-bubble.css");

    it("lights the bulb once as the tip appears and rests it in the ink of the brass tiles", () => {
        expect(sheet).toMatch(/\.mt-brokk-tip-bulb\s*\{[^}]*color:\s*var\(--df-tile-fg\)/);
        expect(sheet).toMatch(/animation:\s*mt-brokk-tip-glow var\(--mt-duration-glow\) var\(--mt-ease\) 1;/);
        expect(sheet).toMatch(/@keyframes mt-brokk-tip-glow/);
    });

    it("keeps the bulb still under reduced motion, asked by the system or by the app", () => {
        expect(sheet).toMatch(
            /@media \(prefers-reduced-motion: reduce\)\s*\{\s*\.mt-brokk-tip-bulb\s*\{\s*animation:\s*none;/
        );
        expect(sheet).toMatch(/\.prefers-reduced-motion \.mt-brokk-tip-bulb\s*\{\s*animation:\s*none;/);
    });

    it("draws no frame inside the bubble: the mark is a code well, the bubble is the only box", () => {
        expect(sheet).not.toMatch(/border(?!-radius)/);
        expect(sheet).toMatch(/\.mt-brokk-tip-text code\s*\{[^}]*font-family:\s*var\(--font-mono/);
    });

    it("takes its colours, weights and sizes from the tokens", () => {
        expect(sheet).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i);
        expect(sheet).toMatch(/font-weight:\s*var\(--mt-weight-semibold\)/);
        expect(sheet).toMatch(/font-size:\s*var\(--mt-text-12\)/);
    });
});
