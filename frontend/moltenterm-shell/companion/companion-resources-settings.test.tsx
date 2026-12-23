// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The gear of the Resources block (#2773, FR-SHELL-161): the popover's four numbers, each with its field and what automatic
// gives in words, the same rows and the same words as Settings. A field's decisions are the model's
// (settings/resources-settings-model.test.ts); here the markup is checked, in both languages.

import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { writeSettings } from "../command-panel/bindings";
import { I18nModel } from "../i18n/i18n";
import { busyReading, freeIdleOff, gib, setBy } from "./companion-resources-fixture";
import { focusFirstField, ResourcesSettingsBody, writeFreeIdleSetting } from "./companion-resources-settings";

vi.mock("../command-panel/bindings", async (original) => ({
    ...(await original<typeof import("../command-panel/bindings")>()),
    writeSettings: vi.fn(() => Promise.resolve()),
}));

const Now = 1_760_000_000_000;

function inLanguage<T>(language: string, run: () => T): T {
    const i18n = I18nModel.getInstance();
    try {
        i18n.setLanguageSetting(language);
        return run();
    } finally {
        i18n.setLanguageSetting("");
    }
}

const plain = (text: string) => text.replace(/\s/g, " ");
const body = (view = busyReading(Now)) =>
    renderToStaticMarkup(<ResourcesSettingsBody view={view} write={vi.fn(() => Promise.resolve())} />);

describe("the gear's popover", () => {
    it("lists the four numbers in the order Settings gives them, each with its label and its field", () => {
        const html = body();
        const labels = ["Cores kept for you", "Memory kept for you", "Heavy commands at once", "Agents at once"];
        let from = 0;
        for (const label of labels) {
            const at = html.indexOf(label, from);
            expect(at, label).toBeGreaterThan(from - 1);
            from = at;
        }
        for (const id of ["reservecores", "reservemem", "slots", "agents"]) {
            expect(html).toContain(`data-testid="companion-resources-setting-${id}"`);
            expect(html).toContain(`data-testid="companion-resources-setting-field-${id}"`);
        }
        expect(html.match(/<input /g)).toHaveLength(4);
        expect(html).toContain('<h3 class="mt-cb-settings-title">Resources</h3>');
        expect(html).toContain("A number wins over the formula. Empty is automatic.");
    });

    it("says automatic in words with what it gives now, and leaves the field empty with Auto in it", () => {
        const html = body();
        for (const [id, words] of Object.entries({
            reservecores: "auto: 3 cores",
            reservemem: "auto: 12.8 GB",
            slots: "auto: 2 slots",
            agents: "auto: 6 agents",
        })) {
            expect(html, id).toMatch(
                new RegExp(`data-testid="companion-resources-setting-auto-${id}">${words}</span>`)
            );
        }
        expect(html.match(/placeholder="Auto"/g)).toHaveLength(4);
        expect(html).not.toMatch(/<input[^>]*value="[^"]+"/);
    });

    it("shows the numbers the developer set in their fields, and keeps saying what automatic would give", () => {
        const html = body(setBy(busyReading(Now), { slots: 4, agents: 9, reservecores: 5, reservemem: gib(20) }));
        const fieldOf = (id: string) =>
            new RegExp(`<input[^>]*companion-resources-setting-field-${id}[^>]*>`).exec(html)[0];
        expect(fieldOf("reservecores")).toContain('value="5"');
        expect(fieldOf("reservemem")).toContain('value="20"');
        expect(fieldOf("slots")).toContain('value="4"');
        expect(fieldOf("agents")).toContain('value="9"');
        expect(html).toContain("auto: 2 slots");
        expect(html).toContain("auto: 6 agents");
        expect(html).toContain("auto: 3 cores");
    });

    it("says no failure before anything was written", () => {
        expect(body()).not.toContain('role="alert"');
    });

    it("says it in French, with the words of Settings", () => {
        const html = inLanguage("fr", () => body());
        expect(plain(html)).toContain("Cœurs gardés pour vous");
        expect(plain(html)).toContain("Travaux lourds à la fois");
        expect(plain(html)).toContain("auto : 2 places");
        expect(plain(html)).toContain("auto : 3 cœurs");
        expect(plain(html)).toContain("auto : 12,8 Go");
        expect(plain(html)).toContain("Un nombre l&#x27;emporte sur le calcul. Vide, c&#x27;est automatique.");
        expect(plain(html)).toContain('placeholder="Auto"');
    });

    it("names no operating system and shows no word it could not find", () => {
        for (const language of ["en", "fr"]) {
            const html = inLanguage(language, () => body());
            expect(html, language).not.toMatch(/\b(?:mac|macos|linux|windows|ubuntu|darwin|finder)\b/i);
            expect(html, language).not.toMatch(/companion\.resources\.|settings\.items\./);
        }
    });

    // The card must not hold the focus: its ring is the action colour, which marks actions only. The focus goes to the first
    // field once the card stands at its place (a node environment has no DOM, so the elements are stand-ins).
    it("moves the focus to the first field, and leaves a focus that is inside the body where it is", () => {
        const field = { focus: vi.fn() };
        const inside = {};
        const card = {};
        const body = (active: object) =>
            ({
                querySelector: (selector: string) => (selector === "input" ? field : null),
                contains: (node: object) => node === field || node === inside,
                ownerDocument: { activeElement: active },
            }) as unknown as HTMLElement;
        expect(focusFirstField(body(card))).toBe(true);
        expect(field.focus).toHaveBeenCalledTimes(1);
        expect(focusFirstField(body(inside))).toBe(false);
        expect(focusFirstField(body(field))).toBe(false);
        expect(field.focus).toHaveBeenCalledTimes(1);
    });

    it("moves the focus nowhere when the body has no field or is not there", () => {
        const empty = {
            querySelector: () => null,
            contains: () => false,
            ownerDocument: { activeElement: {} },
        } as unknown as HTMLElement;
        expect(focusFirstField(empty)).toBe(false);
        expect(focusFirstField(null)).toBe(false);
    });

    // #3063 (FR-MC-058, AC-6): the switch "Free an idle slot by itself", on by default, in the block's own settings.
    it("has the switch that frees an idle slot by itself, on unless the developer turned it off (AC-6)", () => {
        const on = body();
        expect(on).toMatch(
            /<button[^>]*role="switch"[^>]*aria-checked="true"[^>]*data-testid="companion-resources-setting-freeidle"/
        );
        expect(on).toContain("Free an idle slot by itself");
        expect(on).toContain("After 30 min without activity, when another run waits. The command is not stopped.");
        expect(on).toMatch(/class="df-switch" data-on=""/);
        const off = body(freeIdleOff(busyReading(Now)));
        expect(off).toMatch(/aria-checked="false"/);
        expect(off).not.toMatch(/class="df-switch" data-on=""/);
        expect(on.indexOf("companion-resources-setting-agents")).toBeLessThan(
            on.indexOf("companion-resources-setting-freeidle")
        );
        expect(on.match(/<input /g)).toHaveLength(4);
    });

    it("says the switch in French, and draws none for a wavesrv that does not give it", () => {
        const html = inLanguage("fr", () => body());
        expect(plain(html)).toContain("Libérer seul une place inactive");
        expect(plain(html)).toContain(
            "Après 30 min sans activité, quand un autre travail attend. La commande n&#x27;est pas arrêtée."
        );
        const old = busyReading(Now);
        delete old.settings.freeidle;
        expect(body(old)).not.toContain("companion-resources-setting-freeidle");
        expect(body(null)).not.toContain("companion-resources-setting-freeidle");
    });

    it("writes off as false and clears the key to turn it on, so that on stays what automatic gives", async () => {
        await writeFreeIdleSetting(false);
        expect(writeSettings).toHaveBeenLastCalledWith({ "molten:resources:freeidle": false });
        await writeFreeIdleSetting(true);
        expect(writeSettings).toHaveBeenLastCalledWith({ "molten:resources:freeidle": null });
    });

    it("works with no reading: the fields stay, and nothing is said of automatic", () => {
        const html = body(null);
        expect(html.match(/<input /g)).toHaveLength(4);
        expect(html).not.toContain("companion-resources-setting-auto-");
    });
});
