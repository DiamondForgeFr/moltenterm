// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What a window opened from the Integration panel knows of the ticket its pull request is a part of, taken from the panel's
// own ticket card (reviews-ticket-model.ts): the same parts, in the same order and in the same states, so the place the
// window draws and the card never disagree (FR-REV-040 AC-3). The pure side of the place (review-place-model.ts) takes the
// type below and imports nothing of the panel.

import type { PlaceFamily, PlaceFamilyPart } from "../review/review-place-model";
import type { TicketGroup, TicketPart } from "./reviews-ticket-model";

function mineOf(part: TicketPart, prNumber: number): boolean {
    return (
        part.pr?.number === prNumber || part.prNumber === prNumber || (part.kind === "pr" && part.number === prNumber)
    );
}

// The ticket group a pull request is a part of: the card of its ticket, when the panel has one.
export function groupOfPr(groups: readonly TicketGroup[], prNumber: number): TicketGroup | undefined {
    return groups.find((g) => g.parts.some((p) => mineOf(p, prNumber)));
}

export function placeFamilyOf(group: TicketGroup | undefined, prNumber: number): PlaceFamily | undefined {
    if (group == null) {
        return undefined;
    }
    const parts: PlaceFamilyPart[] = group.parts.map((p) => ({
        key: p.key,
        kind: p.kind,
        number: p.number,
        title: p.title,
        state: p.state,
        draft: p.draft === true ? true : undefined,
        mine: mineOf(p, prNumber) ? true : undefined,
    }));
    return { ticket: group.ticket, title: group.title, url: group.url, by: group.by, total: group.total, parts };
}
