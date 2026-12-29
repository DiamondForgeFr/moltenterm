// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What the Validate window's Explanation step reads from GitHub, never from an agent (FR-REV-038, FR-REV-039 AC7): the size
// of the change, its main files, and the tickets the pull request is for with the place of each in its parent.
// must match ExplainFacts in pkg/molten/review/explainfacts.go

export type ExplainState = "open" | "closed";

export type ExplainFile = { path: string; additions: number; deletions: number };

export type ExplainPart = { number: number; title?: string; url?: string; state: ExplainState; type?: string };

// How far the sub-tickets of a ticket are, as GitHub counts them: absent when it gave no count, never a guess.
export type ExplainCounts = { done: number; total: number };

export type ExplainParent = {
    number: number;
    title?: string;
    url?: string;
    state: ExplainState;
    type?: string;
    parts: ExplainPart[];
    total?: number;
    counts?: ExplainCounts;
    // The ticket this one is a part of (an Epic, usually), read for its counts alone.
    parent?: ExplainParent;
};

export type ExplainTicket = {
    number: number;
    title?: string;
    url?: string;
    state: ExplainState;
    type?: string;
    body?: string;
    closes?: boolean;
    counts?: ExplainCounts;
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

function parentWithLists(parent: ExplainParent): ExplainParent {
    return {
        ...parent,
        parts: parent.parts ?? [],
        ...(parent.parent ? { parent: parentWithLists(parent.parent) } : {}),
    };
}

// A Go list that holds nothing can come as null: the window reads lists, so a missing one is an empty one (#3137), at every
// level of the ticket's ancestors.
export function withLists(facts: ExplainFacts): ExplainFacts {
    if (facts == null) {
        return facts;
    }
    return {
        ...facts,
        top: facts.top ?? [],
        closing: facts.closing ?? [],
        tickets: (facts.tickets ?? []).map((tk) => (tk.parent ? { ...tk, parent: parentWithLists(tk.parent) } : tk)),
    };
}
