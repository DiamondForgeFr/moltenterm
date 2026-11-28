// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { Activity, Rocket, Tag } from "lucide-react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { BuiltinProjectCards } from "./project-builtin-cards";
import { ProjectBlockClass, ProjectCard } from "./project-cards";
import { ProjectCardProps } from "./project-context";
import { CardSlot } from "./project-view";

// The cards of the Project view are suite section blocks (#2613): the card's icon on the brass tile, its title in the
// label chip, its content unchanged inside. A card that frames itself stays as it is.
const props = {} as ProjectCardProps;

function Content() {
    return <p data-testid="content">what the card says</p>;
}

function card(over: Partial<ProjectCard<ProjectCardProps>> = {}): ProjectCard<ProjectCardProps> {
    return { id: "mod:card", title: "A mod's card", region: "cards", order: 10, component: Content, ...over };
}

const render = (c: ProjectCard<ProjectCardProps>) => renderToStaticMarkup(<CardSlot card={c} props={props} />);

describe("the framed cards of the Project view (#2613)", () => {
    it("is a section block: the brass tile, the title in the label chip, the content inside", () => {
        const html = render(card({ icon: Rocket }));
        expect(html).toMatch(/^<section aria-labelledby="[^"]+" data-card="mod:card" class="df-block /);
        expect(html).toContain('class="df-icon-tile"');
        expect(html).toContain("lucide-rocket");
        expect(html).toMatch(/<span class="df-chip"><h3[^>]*>A mod&#x27;s card<\/h3><\/span>/);
        expect(html).toContain('<p data-testid="content">what the card says</p>');
    });

    it("leaves room above itself for the tile and the chip, and may shrink in its column", () => {
        expect(ProjectBlockClass).toBe("mt-4 min-w-0");
        expect(render(card())).toMatch(/class="df-block mt-4 min-w-0"/);
    });

    it("gives a mod's card that names no icon the grid icon", () => {
        expect(render(card())).toContain("lucide-layout-grid");
    });

    it("draws a card that frames itself as it is: no block, no tile, no chip", () => {
        const html = render(card({ bare: true, icon: Rocket }));
        expect(html).toBe(
            '<div class="min-w-0 empty:hidden" data-card="mod:card"><p data-testid="content">what the card says</p></div>'
        );
    });

    it("gives the built-in cards of the row their icon: a rocket, a tag, a pulse, a checklist", () => {
        const framed = BuiltinProjectCards.filter((c) => !c.bare);
        expect(framed.map((c) => c.id)).toEqual([
            "moltenterm:next-release",
            "moltenterm:releases",
            "moltenterm:now",
            "moltenterm:steps",
        ]);
        const icons = Object.fromEntries(framed.map((c) => [c.id, c.icon]));
        expect(icons["moltenterm:next-release"]).toBe(Rocket);
        expect(icons["moltenterm:releases"]).toBe(Tag);
        expect(icons["moltenterm:now"]).toBe(Activity);
        expect(icons["moltenterm:steps"]).toBeDefined();
    });

    it("titles a built-in card in the interface language, and draws its icon", () => {
        const next = BuiltinProjectCards.find((c) => c.id === "moltenterm:next-release");
        const html = render({ ...next, component: Content });
        expect(html).toMatch(/<h3[^>]*>Next public release<\/h3>/);
        expect(html).toContain("lucide-rocket");
    });
});
