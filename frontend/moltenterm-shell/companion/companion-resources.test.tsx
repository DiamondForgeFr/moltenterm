// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The companion's Resources block as the suite draws it (FR-SHELL-162, #2769): the suite's block with its brass tile and a
// summary line, the slots on its line, the sentence, the suite's meters, the heavy-work rows in the agents block's own rows,
// the agents' line with "How it is worked out". The words are the model's (companion-resources-model.test.ts); here the
// markup is checked, in both languages.

import { readFileSync } from "fs";
import { atom } from "jotai";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { I18nModel } from "../i18n/i18n";
import { AgentsLine, ResourcesBody, ResourcesSection } from "./companion-resources";
import {
    busyReading,
    calmReading,
    loadedReading,
    ResourcesStates,
    unknownReading,
} from "./companion-resources-fixture";
import { resourcesBlock } from "./companion-resources-model";

// The agents' states the app keeps come over the event bus, which a test has none of: the block is given its states.
vi.mock("../agent-state-store", () => ({
    AgentStates: { getInstance: () => ({ dataAtom: atom({ states: {}, versions: {} }) }) },
}));

const Now = 1_760_000_000_000;
const css = readFileSync(`${__dirname}/companion-resources.css`, "utf8");

function inLanguage<T>(language: string, run: () => T): T {
    const i18n = I18nModel.getInstance();
    try {
        i18n.setLanguageSetting(language);
        return run();
    } finally {
        i18n.setLanguageSetting("");
    }
}

const section = (view = busyReading(Now)) =>
    renderToStaticMarkup(<ResourcesSection workspaceId="ws1" fixture={view} states={ResourcesStates} />);

describe("the block is the suite's block with the companion's brass tile", () => {
    const html = section();

    it("is a companion block of the flow, named Resources, with its tile, its count and its summary", () => {
        expect(html).toContain('data-flow-id="resources"');
        expect(html).toContain('class="df-block mt-cb mt-cres"');
        expect(html).toContain('data-testid="companion-resources-block"');
        expect(html).toContain("df-icon-tile");
        expect(html).toContain('class="df-chip-text"');
        expect(html).toContain(">Resources<");
        expect(html).toContain('data-summary=""');
        expect(html).toMatch(
            /<p class="df-block-summary" data-tip="This computer · 10 cores · 64 GB · load 0\.9 per core · memory normal">/
        );
    });

    it("counts the slots in use over the ceiling on its line, with the tag of the run outside the queue", () => {
        expect(html).toContain('<span data-testid="companion-resources-count" class="df-count">2 / 2</span>');
        expect(html).toContain(
            '<span data-testid="companion-resources-tag" class="df-tag" data-tone="warning">+1 unqueued</span>'
        );
    });

    it("has two tools on its bar, named and tipped: the Processes view, then the gear of its settings", () => {
        expect(html).toContain('data-testid="companion-resources-processes"');
        expect(html).toContain('aria-label="Processes"');
        expect(html).toContain('data-tip="Processes"');
        expect(html).toContain('data-testid="companion-resources-settings-tool"');
        expect(html).toContain('aria-label="Resources settings"');
        expect(html).toContain('data-tip="Resources settings"');
        expect(html.indexOf("companion-resources-processes")).toBeLessThan(
            html.indexOf("companion-resources-settings-tool")
        );
        expect(html.match(/class="df-bar-btn mt-cb-tool"/g)).toHaveLength(2);
    });

    it("draws the suite's pieces and none of its own: the meter, the group bands, the rows' marks and tags", () => {
        expect(html.match(/class="df-meter"/g)).toHaveLength(2);
        expect(html.match(/class="df-group-header[^"]*"[^>]*data-form="band"/g)).toHaveLength(2);
        expect(html).toContain("df-block-rows");
        expect(html).toContain("df-status-dot");
        expect(html).not.toMatch(/mk-meter|mt-meter|border-line|rounded-/);
    });

    it("stays flat: no bordered, rounded box of its own inside the block", () => {
        const body = css.replace(/\/\*[\s\S]*?\*\//g, "");
        expect(body).not.toMatch(/\bborder(?:-[a-z]+)?:\s*(?!0\b)[^;]*\b\d+px\b/);
        expect(body).not.toMatch(/box-shadow|background:\s*var\(--(?:mt|df)-surface/);
    });
});

describe("what the block says", () => {
    it("says the sentence first, with its strong part, and one warning only when the computer is loaded", () => {
        const html = section();
        expect(html).toContain(
            '<p class="mt-cres-say" data-testid="companion-resources-say">You can launch <strong>2 more agents</strong>. Their tests will wait their turn'
        );
        expect(html).not.toContain("companion-resources-warning");
        const loaded = section(loadedReading(Now));
        expect(loaded).toContain('class="df-callout"');
        expect(loaded).toContain('data-tone="warning"');
        expect(loaded).toContain('data-compact=""');
        expect(loaded).toContain("This computer is loaded (2.3 per core)");
        expect(loaded).toContain("<strong>Do not launch another one for now</strong>");
        expect(loaded).toContain(
            '<span data-testid="companion-resources-tag" class="df-tag" data-tone="warning">loaded</span>'
        );
    });

    it("draws the processor and the memory with their ceilings marked and their parts in words", () => {
        const html = section();
        expect(html).toContain('data-testid="companion-resources-meter-cpu"');
        expect(html).toContain('data-testid="companion-resources-meter-mem"');
        expect(html).toContain("8.3 cores of 10");
        expect(html).toContain("35.1 GB of 64");
        expect(html).toContain('data-tip="Heavy-work ceiling: 7 cores of 10"');
        expect(html).toContain('data-tip="Ceiling: 51.2 GB of 64"');
        for (const part of ["heavy work 5.6", "unqueued 1.6", "you and your apps 1.1", "free 1.7", "agents 8.4 GB"]) {
            expect(html, part).toContain(part);
        }
    });

    it("lists the heavy work in the agents block's rows: who holds a slot, who waits, who runs outside the queue", () => {
        const html = section();
        expect(html).toContain(
            '<span class="df-group-title">Heavy work<span class="df-group-count"> · 2 slots of 2</span>'
        );
        expect(html.match(/data-testid="companion-resources-row"/g)).toHaveLength(3);
        expect(html).toContain('data-kind="holder"');
        expect(html).toContain('data-kind="queued"');
        expect(html).toContain('data-kind="outside"');
        expect(html).toContain('<span class="mt-cwork-sub-id">#2758</span>Hilda · tests (vitest)');
        expect(html).toContain("2.9 cores · 1.8 GB · fix/2758-telemetry-flood");
        expect(html).toContain("queued · 1<sup>st</sup>");
        expect(html).toContain('<span class="df-tag" data-tone="warning">unqueued</span>');
        expect(html).toContain("started without a slot · 1.6 cores · 0.9 GB");
        expect(html).toContain('data-state="running">4 min<');
        expect(html).toContain(">for 2 min<");
    });

    it("counts a slot of another workspace in one line and never names its agent", () => {
        const html = section();
        expect(html).toContain('data-testid="companion-resources-elsewhere"');
        expect(html).toContain("1 slot taken in another space");
        expect(html).not.toContain("Rémy");
        expect(html).not.toContain("#2763");
    });

    it("counts a holder of another workspace by its terminal's workspace, and by its agent's first name when it says none", () => {
        const byWorkspace = section();
        expect(byWorkspace).toContain("1 slot taken in another space");
        expect(byWorkspace).not.toContain("Rémy");
        const view = busyReading(Now);
        for (const holder of view.slots.holders) {
            delete holder.workspaceid;
        }
        const byName = section(view);
        expect(byName).toContain("1 slot taken in another space");
        expect(byName).not.toContain("Rémy");
        expect(byName).toContain("Hilda");
        // Another workspace's window names the holder the first one counts.
        const elsewhere = renderToStaticMarkup(
            <ResourcesSection workspaceId="ws2" fixture={busyReading(Now)} states={ResourcesStates} />
        );
        expect(elsewhere).toContain("Rémy");
        expect(elsewhere).not.toContain("#2758");
    });

    it("says an empty list in words, and draws no rows", () => {
        const html = section(calmReading(Now));
        expect(html).toContain('data-testid="companion-resources-none"');
        expect(html).toContain("No heavy work running: the 2 slots are free.");
        expect(html).not.toContain("companion-resources-row");
        expect(html).toContain("You can launch <strong>4 more agents</strong>; 2 heavy runs can start right away.");
    });

    it("draws the agents' line: a mark per agent, the words and the closed reckoning", () => {
        const html = section();
        expect(html).toContain('data-testid="companion-resources-agents"');
        expect(html).toMatch(/<span class="mt-cres-dots" role="img" aria-label="4 working of 6 possible">/);
        expect(html.match(/data-state="draft"/g)?.length).toBeGreaterThanOrEqual(2);
        expect(html).toContain("4 working of 6 possible");
        expect(html).toContain('<span class="mt-cres-strong">2 more</span>');
        expect(html).toMatch(/class="molten-btn-link molten-btn-sm mt-cres-how"[^>]*aria-expanded="false"/);
        expect(html).not.toContain("companion-resources-how-list");
    });

    it("opens the budget in words with this computer's numbers", () => {
        const block = resourcesBlock(calmReading(Now), { locale: "en", now: Now, narrow: false });
        const html = renderToStaticMarkup(<AgentsLine block={block} defaultOpen />);
        expect(html).toMatch(/aria-expanded="true"/);
        expect(html).toContain('data-testid="companion-resources-how-list"');
        expect(html).toContain("<li>10 cores, 3 kept for you: 7 for heavy work.</li>");
        expect(html.match(/<li>/g)).toHaveLength(4);
    });

    it("says the safe default, in words, for a system that tells too little", () => {
        const html = section(unknownReading(Now));
        expect(html).toContain("This computer could not be read");
        expect(html).toContain("the safe default applies");
        expect(html).toContain("This computer · 4 cores · load unknown · memory: unknown");
        expect(html.match(/class="df-meter"/g)).toHaveLength(1);
        expect(html).toContain("busy share unknown");
    });
});

describe("the block in French", () => {
    it("is named Ressources and speaks in the interface language, every word", () => {
        inLanguage("fr", () => {
            const html = section();
            expect(html).toContain(">Ressources<");
            expect(html).toContain("Vous pouvez lancer encore <strong>2 agents</strong>");
            expect(html).toContain("Cet ordinateur · 10 cœurs · 64 Go · charge 0,9 par cœur · mémoire normale");
            expect(html).toContain("Travail lourd");
            expect(html).toContain("2 places sur 2");
            expect(html).toContain("en file · 1<sup>er</sup>");
            expect(html).toContain("+1 hors file");
            expect(html).toContain('aria-label="Processus"');
            expect(html).toContain("Comment c&#x27;est calculé");
            expect(html).toContain("1 place prise dans un autre espace");
            expect(html).not.toMatch(/companion\.resources\./);
        });
    });
});

describe("the body", () => {
    it("draws a narrow block's rows without the cores and the memory", () => {
        const block = resourcesBlock(busyReading(Now), {
            locale: "en",
            now: Now,
            narrow: true,
            elsewhere: new Set(["rémy"]),
        });
        const html = renderToStaticMarkup(<ResourcesBody block={block} />);
        expect(html).toContain("fix/2758-telemetry-flood");
        expect(html).not.toContain("2.9 cores");
        expect(html).not.toContain("started without a slot · 1.6");
        expect(html).toContain(">started without a slot<");
    });
});

describe("asking for the reading", () => {
    const source = readFileSync(`${__dirname}/companion-resources.tsx`, "utf8");

    it("asks only while the block's panel is on screen, through the panel's activity, and not for a reading it was given", () => {
        expect(source).toContain("everyInPanel(panelId, whileShown(ResourcesPollMs), ask,");
        expect(source).toContain("shown: () => onScreen(panelId)");
        expect(source).toMatch(/if \(given != null\) \{\s*return;\s*\}/);
        expect(source).not.toMatch(/setInterval|setTimeout/);
    });

    it("is read whole: the block is never capped, so no 'Show all' bar closes it a few pixels past the cap", () => {
        expect(source).toMatch(/\n\s+uncapped\n/);
        const block = readFileSync(`${__dirname}/companion-block.tsx`, "utf8");
        expect(block).toContain("const enabled = cap != null && id != null && !uncapped;");
    });

    it("opens the Processes view from its tool and reads nothing of the machine's own system", () => {
        expect(source).toContain('openMoltentermView("processviewer")');
        expect(source).not.toMatch(/navigator\.(?:platform|userAgent)|process\.platform|isMacOS|isWindows|isLinux/);
    });
});
