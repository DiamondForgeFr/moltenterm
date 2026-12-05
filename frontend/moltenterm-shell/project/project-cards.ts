// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The Project tab's cards (FR-SHELL-015, DS-SHELL-015): the core lays them out, the cards themselves are
// contributions. Every built-in card registers here the way a mod's card will; there is no mod loader yet, only this
// list. A card names its region and its order inside it. The regions are the overview's slots, top to bottom
// (FR-MC-020, DS-MC-012): the header band, the line map, the band of what runs (FR-MC-024, #2188), the row of cards, then
// the foot under the row.

import type { ComponentType } from "react";
import type { SuiteIcon } from "../suite/suite";

// What a framed card or the band, drawn as a section block, adds to the block's own style (#2613): the block's margin
// above is the room of its tile and chip, which hang over its top border, so the core's gap does not have to grow.
export const ProjectBlockClass = "mt-4 min-w-0";

export type ProjectCardRegion = "header" | "map" | "band" | "cards" | "foot";

export const ProjectCardRegions: ProjectCardRegion[] = ["header", "map", "band", "cards", "foot"];

export type ProjectCard<P = any> = {
    id: string;
    title: string;
    region: ProjectCardRegion;
    order: number;
    // The icon of the card's tile (#2613): a card framed by the core is a section block, whose brass tile wears it. A
    // card that names none gets the grid icon.
    icon?: SuiteIcon;
    // Drawn without the core's frame and title: the card frames itself (or shows nothing when it has nothing to say).
    bare?: boolean;
    // A card that has nothing to show leaves its place to the others (#2188): the Project steps card of a pipeline that
    // declares none gives its cell to the cards beside it.
    visible?: (props: P) => boolean;
    component: ComponentType<P>;
};

export function shownProjectCards<P>(cards: readonly ProjectCard<P>[], props: P): ProjectCard<P>[] {
    return cards.filter((card) => card.visible == null || card.visible(props));
}

export class ProjectCardRegistry<P = any> {
    cards: ProjectCard<P>[] = [];
    listeners = new Set<() => void>();

    // Registering an id again replaces its card (a mod overriding a built-in one); the returned function removes it.
    register(card: ProjectCard<P>): () => void {
        this.cards = [...this.cards.filter((c) => c.id !== card.id), card];
        this.notify();
        return () => {
            if (!this.cards.includes(card)) {
                return;
            }
            this.cards = this.cards.filter((c) => c !== card);
            this.notify();
        };
    }

    subscribe(listener: () => void): () => void {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
    }

    notify(): void {
        for (const listener of this.listeners) {
            listener();
        }
    }
}

// The cards of each region, in order; ties keep the registration order, so a contribution never jumps.
export function layoutProjectCards<P>(cards: readonly ProjectCard<P>[]): Record<ProjectCardRegion, ProjectCard<P>[]> {
    const rtn: Record<ProjectCardRegion, ProjectCard<P>[]> = { header: [], map: [], band: [], cards: [], foot: [] };
    cards.forEach((card) => {
        if (!ProjectCardRegions.includes(card.region)) {
            return;
        }
        rtn[card.region].push(card);
    });
    for (const region of ProjectCardRegions) {
        rtn[region] = rtn[region]
            .map((card, index) => ({ card, index }))
            .sort((a, b) => a.card.order - b.card.order || a.index - b.index)
            .map((e) => e.card);
    }
    return rtn;
}
