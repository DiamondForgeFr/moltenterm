// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What the Validate window's Explanation step reads from GitHub, never from an agent (FR-REV-038, FR-REV-039 AC7): the size
// of the change, its main files, and the tickets the pull request is for with the place of each in its parent.
// must match ExplainFacts in pkg/molten/review/explainfacts.go

export type ExplainState = "open" | "closed";

export type ExplainFile = { path: string; additions: number; deletions: number };

export type ExplainPart = { number: number; title?: string; url?: string; state: ExplainState; type?: string };

export type ExplainParent = {
    number: number;
    title?: string;
    url?: string;
    state: ExplainState;
    type?: string;
    parts: ExplainPart[];
    total?: number;
};

export type ExplainTicket = {
    number: number;
    title?: string;
    url?: string;
    state: ExplainState;
    type?: string;
    body?: string;
    closes?: boolean;
    parent?: ExplainParent;
};

export type ExplainFacts = {
    number: number;
    title: string;
    body?: string;
    state: string;
    headoid: string;
    headref: string;
    baseref: string;
    files: number;
    additions: number;
    deletions: number;
    top: ExplainFile[];
    closing: number[];
    ticket?: number;
    tickets: ExplainTicket[];
    ticketsread: boolean;
};

// A Go list that holds nothing can come as null: the window reads lists, so a missing one is an empty one (#3137).
export function withLists(facts: ExplainFacts): ExplainFacts {
    if (facts == null) {
        return facts;
    }
    return {
        ...facts,
        top: facts.top ?? [],
        closing: facts.closing ?? [],
        tickets: (facts.tickets ?? []).map((tk) =>
            tk.parent ? { ...tk, parent: { ...tk.parent, parts: tk.parent.parts ?? [] } } : tk
        ),
    };
}
