// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What the Integration panel's row says of its pull request's ticket and of who worked on it, in the shape the window of the
// explanation takes. It stands apart from the explanation's model: the store of the panel reads it when a window opens, and the
// model (the words of the explanation, the place, the tickets) loads with the window, not with the app (NFR-PERF-003).

import type { ExplainPanelTicket } from "./review-explanation-model";

// What the Integration panel's row says of the PR's ticket and of who worked on it: the shape of a row of the panel, so
// the Validate window opened from it has the ticket's words before its own read of GitHub answers. A PR with no ticket
// has none, and a closing keyword the panel did not read leaves the doubt (closes absent).
export type PanelRow = {
    title?: string;
    ticket?: number;
    tickettitle?: string;
    ticketurl?: string;
    ticketcloses?: "yes" | "no";
    agents?: { firstname?: string }[];
};

// title is the pull request's own: a Validate sheet knows the ticket's, which the row prefers for its heading.
export function panelOf(row: PanelRow | undefined): { ticket?: ExplainPanelTicket; agent: string; title?: string } {
    const agent = row?.agents?.find((a) => !!a.firstname)?.firstname ?? "";
    const title = row?.title || undefined;
    if (!row?.ticket || row.ticket <= 0) {
        return { agent, title };
    }
    return {
        agent,
        title,
        ticket: {
            number: row.ticket,
            title: row.tickettitle || undefined,
            url: row.ticketurl || undefined,
            closes: row.ticketcloses == null ? undefined : row.ticketcloses === "yes",
        },
    };
}
