// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The search of the Materials section (FR-MAT-018, #3003): one field that reads typed filters (#N, agent:<name>,
// type:<kind>) as removable labels and anything else as words. This file is the rules: how a word becomes a filter, which
// materials match, where a match was found, how the groups narrow and what the suggestions count. It reads the materials
// the section already holds, the index of FR-MAT-020 included, and nothing else: no call, no network, no index of its own
// (AC8; build/materials-search-local.test.ts keeps it so).

import {
    linkHost,
    type Material,
    materialAt,
    MaterialCopySecret,
    materialDisplayTitle,
    type MaterialGroup,
    MaterialKindDocument,
    MaterialKindImage,
    MaterialKindLink,
    MaterialKindOther,
    MaterialKindPage,
    MaterialKindPdf,
    MaterialKindText,
    MaterialKindVideo,
} from "./materials-model";

const CombiningMarks = /[̀-ͯ]/g;

// Case and accents aside, as every search of the library does (library-model.ts): "Éléphant" is found by "elephant", a
// decomposed "é" by "é".
export function fold(text: string): string {
    return (text ?? "").toLowerCase().normalize("NFD").replace(CombiningMarks, "");
}

export type Range = [start: number, end: number];

type Folded = { folded: string; from: number[]; to: number[] };

// The folded text, and for each of its characters the span of the source that gave it, so that a match found in the folded
// text is marked in the text as it is written.
function foldMapped(source: string): Folded {
    let folded = "";
    const from: number[] = [];
    const to: number[] = [];
    let at = 0;
    for (const ch of source ?? "") {
        const next = at + ch.length;
        const piece = ch.toLowerCase().normalize("NFD").replace(CombiningMarks, "");
        for (let i = 0; i < piece.length; i++) {
            from.push(at);
            to.push(next);
        }
        folded += piece;
        at = next;
    }
    return { folded, from, to };
}

export function searchWords(text: string): string[] {
    return fold(text).split(/\s+/).filter(Boolean);
}

// The spans of `source` that hold one of the words, merged where they touch.
export function markRanges(source: string, words: string[]): Range[] {
    const wanted = (words ?? []).filter(Boolean);
    if (!source || wanted.length === 0) {
        return [];
    }
    const { folded, from, to } = foldMapped(source);
    const found: Range[] = [];
    for (const word of wanted) {
        for (let at = folded.indexOf(word); at >= 0; at = folded.indexOf(word, at + word.length)) {
            found.push([from[at], to[at + word.length - 1]]);
        }
    }
    found.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const merged: Range[] = [];
    for (const range of found) {
        const last = merged[merged.length - 1];
        if (last != null && range[0] <= last[1]) {
            last[1] = Math.max(last[1], range[1]);
        } else {
            merged.push([range[0], range[1]]);
        }
    }
    return merged;
}

// ---------- The filters ----------

export type SearchFilter =
    | { kind: "ticket"; value: number }
    | { kind: "agent"; value: string }
    | { kind: "type"; value: string };

export type SearchFilterKind = SearchFilter["kind"];

export type MaterialsSearch = { filters: SearchFilter[]; text: string };

export const EmptySearch: MaterialsSearch = { filters: [], text: "" };

// The kinds `type:` knows, in the order they are listed when nothing orders them.
export const SearchKinds: string[] = [
    MaterialKindPage,
    MaterialKindImage,
    MaterialKindPdf,
    MaterialKindText,
    MaterialKindLink,
    MaterialKindVideo,
    MaterialKindDocument,
    MaterialKindOther,
];

// What the words of the search need to know to recognise a filter: the agents that have materials in the list, and how the
// interface says a kind ("PDF", "Texte"): `type:` takes the kind's key or that word.
export type SearchContext = {
    agents: string[];
    kindWord: (kind: string) => string;
};

export function sameFilter(a: SearchFilter, b: SearchFilter): boolean {
    if (a.kind !== b.kind) {
        return false;
    }
    return a.kind === "agent" ? fold(a.value) === fold(b.value as string) : a.value === b.value;
}

// The label's text, as it is typed: `#2969`, `agent:Arthur`, `type:pdf`.
export function filterLabel(filter: SearchFilter, kindWord: (kind: string) => string): string {
    switch (filter.kind) {
        case "ticket":
            return `#${filter.value}`;
        case "agent":
            return `agent:${filter.value}`;
    }
    return `type:${fold(kindWord(filter.value))}`;
}

// What the filter says, without its syntax: the ticket's number, the agent's name, the kind's word.
export function filterValue(filter: SearchFilter, kindWord: (kind: string) => string): string {
    switch (filter.kind) {
        case "ticket":
            return `#${filter.value}`;
        case "agent":
            return filter.value;
    }
    return kindWord(filter.value);
}

const TicketWord = /^#(\d{1,9})$/;
const AgentPrefix = /^agent:/i;
const TypePrefix = /^type:/i;

// The filter a whole word stands for, or null: a word that is not a recognised filter stays text (AC2). A ticket is any
// number; an agent has to be one the list has, and a kind one `type:` knows, so that a label always says something the
// search can do.
export function parseFilterWord(word: string, ctx: SearchContext): SearchFilter {
    const w = (word ?? "").trim();
    const ticket = TicketWord.exec(w);
    if (ticket != null) {
        const value = Number(ticket[1]);
        return value > 0 ? { kind: "ticket", value } : null;
    }
    if (AgentPrefix.test(w)) {
        const wanted = fold(w.slice("agent:".length));
        const agent = wanted ? (ctx.agents ?? []).find((a) => fold(a) === wanted) : null;
        return agent != null ? { kind: "agent", value: agent } : null;
    }
    if (TypePrefix.test(w)) {
        const wanted = fold(w.slice("type:".length));
        if (!wanted) {
            return null;
        }
        const kind = SearchKinds.find((k) => k === wanted || fold(ctx.kindWord(k)) === wanted);
        return kind != null ? { kind: "type", value: kind } : null;
    }
    return null;
}

export type Pending = { family: SearchFilterKind; prefix: string; word: string };

const FilterShape = /^(?:#\d*|agent:.*|type:.*)$/i;

// The word being typed when it starts like a filter: it is not text yet, it is what the suggestions complete. Null when the
// text ends on a space (the word is done) or the word starts like nothing in particular.
export function pendingOf(text: string): Pending {
    if (!text || /\s$/.test(text)) {
        return null;
    }
    const word = text.split(/\s+/).pop();
    if (!FilterShape.test(word)) {
        return null;
    }
    if (word.startsWith("#")) {
        return { family: "ticket", prefix: word.slice(1), word };
    }
    return AgentPrefix.test(word)
        ? { family: "agent", prefix: word.slice("agent:".length), word }
        : { family: "type", prefix: word.slice("type:".length), word };
}

// The text the list is filtered by: while the developer types, the word that starts like a filter is left out, so that
// "agent:Ar" does not empty the list on its way to "agent:Arthur".
export function appliedText(text: string, typing: boolean): string {
    if (!typing) {
        return text ?? "";
    }
    const pending = pendingOf(text);
    return pending == null ? (text ?? "") : text.slice(0, text.length - pending.word.length);
}

function without(text: string, word: string): string {
    return text.slice(0, text.length - word.length);
}

function withFilter(filters: SearchFilter[], filter: SearchFilter): SearchFilter[] {
    return filters.some((f) => sameFilter(f, filter)) ? filters : [...filters, filter];
}

// The words of the text that are done (followed by a space, or all of them with `final`) and are filters become labels;
// the others stay as they were typed (AC2).
export function commitWords(search: MaterialsSearch, ctx: SearchContext, final = false): MaterialsSearch {
    const parts = (search.text ?? "").split(/(\s+)/);
    let filters = search.filters;
    const kept: string[] = [];
    for (let i = 0; i < parts.length; i += 2) {
        const word = parts[i];
        const space = parts[i + 1];
        const done = space != null || final;
        const filter = done && word ? parseFilterWord(word, ctx) : null;
        if (filter != null) {
            filters = withFilter(filters, filter);
            continue;
        }
        kept.push(word, space ?? "");
    }
    const text = kept.join("");
    return { filters, text: final ? text.trim() : text };
}

// The pending word, completed by a suggestion or as typed, becomes a label.
export function chooseFilter(search: MaterialsSearch, pending: Pending, filter: SearchFilter): MaterialsSearch {
    return { filters: withFilter(search.filters, filter), text: without(search.text, pending.word) };
}

export function removeFilter(search: MaterialsSearch, index: number): MaterialsSearch {
    return { ...search, filters: search.filters.filter((_, i) => i !== index) };
}

export function searchIsActive(search: MaterialsSearch, typing: boolean): boolean {
    return (search?.filters?.length ?? 0) > 0 || searchWords(appliedText(search?.text, typing)).length > 0;
}

// ---------- What a material is searched by ----------

// The ranks of the places a match is named by (AC5): the title, the ticket's title, a keyword, the subject, the agent, the
// file name, the text of the file. A rank holds the places of the same standing: the title and the one it had before it
// was renamed, the ticket's title and its number and folder, the about line an agent gave and the subject of its session
// (the mockup lists "about" where the criterion says "subject"), the file's name and the host of a link.
export type SearchPlace =
    | "title"
    | "formerTitle"
    | "ticketTitle"
    | "ticket"
    | "keyword"
    | "about"
    | "subject"
    | "agent"
    | "fileName"
    | "address"
    | "text";

export type Field = { place: SearchPlace; text: string; folded: string; terms?: boolean };

const Fields = new WeakMap<Material, Field[]>();

// What a material holds that a word can be found in, in the order of the places. A file refused for a possible secret has
// none of what the index adds (FR-MAT-020 AC8). The texts are the ones materialSearchTexts lists (materials-model.ts).
export function fieldsOf(m: Material): Field[] {
    const known = Fields.get(m);
    if (known != null) {
        return known;
    }
    const fields: Field[] = [];
    const put = (place: SearchPlace, text: string, terms?: boolean) => {
        const value = (text ?? "").trim();
        if (value) {
            fields.push({ place, text: value, folded: fold(value), terms });
        }
    };
    const indexed = m.copy !== MaterialCopySecret;
    put("title", m.title);
    const display = materialDisplayTitle(m);
    if (display !== (m.title ?? "").trim()) {
        put("title", display);
    }
    if (m.autotitle && ![fold(m.title), fold(display)].includes(fold(m.autotitle))) {
        put("formerTitle", m.autotitle);
    }
    if (indexed) {
        put("ticketTitle", m.tickettitle);
    }
    put("ticket", m.ticket ? `#${m.ticket}` : "");
    put("ticket", m.workfolder);
    for (const tag of indexed ? (m.tags ?? []) : []) {
        put("keyword", tag);
    }
    if (indexed) {
        put("about", m.about);
    }
    put("subject", m.subject);
    put("agent", m.agent);
    put("fileName", m.originalname);
    put("address", linkHost(m.link));
    if (indexed) {
        put("text", m.index?.lead);
        put("text", m.index?.terms, true);
    }
    Fields.set(m, fields);
    return fields;
}

export function matchesFilter(m: Material, filter: SearchFilter): boolean {
    switch (filter.kind) {
        case "ticket":
            return m.ticket === filter.value;
        case "agent":
            return fold(m.agent) === fold(filter.value);
    }
    return m.kind === filter.value;
}

// Every word is in one of the places, in any order (AC3).
export function matchesWords(m: Material, words: string[]): boolean {
    if (words.length === 0) {
        return true;
    }
    const fields = fieldsOf(m);
    return words.every((w) => fields.some((f) => f.folded.includes(w)));
}

export type SearchHit = {
    place: SearchPlace;
    // What the line quotes: the place of a match in the title says no more than "title", since the title is marked.
    snippet: string;
    marks: Range[];
};

const SnippetLength = 72;
const SnippetWordMax = 14;
const SnippetLead = 12;

// A row's line is clipped by the width of its column, which a badge on the row can cut to twenty characters: past the
// first words, the quote starts at the word of the match whatever the length of the text, or the line would hide the
// very word it names.
function excerpt(text: string, words: string[]): { text: string; marks: Range[] } {
    const marks = markRanges(text, words);
    if (marks.length === 0) {
        return { text, marks };
    }
    let start = marks[0][0];
    if (start <= SnippetLead) {
        start = 0;
    } else {
        const wordStart = text.lastIndexOf(" ", start) + 1;
        if (start - wordStart <= SnippetWordMax) {
            start = wordStart;
        }
    }
    const end = Math.min(text.length, Math.max(start + SnippetLength, marks[0][1]));
    const lead = start > 0 ? "…" : "";
    const tail = end < text.length ? "…" : "";
    const shift = lead.length - start;
    return {
        text: `${lead}${text.slice(start, end)}${tail}`,
        marks: marks
            .filter(([s, e]) => e > start && s < end)
            .map(([s, e]) => [Math.max(s, start) + shift, Math.min(e, end) + shift] as Range),
    };
}

// The single place a match was found, the first in the order of the places that holds one of the words (AC5), with what to
// quote of it. The words of a text are the first distinct ones the index keeps: the one found is quoted by itself.
export function hitOf(m: Material, words: string[]): SearchHit {
    if (words.length === 0) {
        return null;
    }
    for (const field of fieldsOf(m)) {
        if (!words.some((w) => field.folded.includes(w))) {
            continue;
        }
        if (field.place === "title") {
            return { place: "title", snippet: "", marks: [] };
        }
        if (field.terms) {
            const term = field.text.split(/\s+/).find((word) => words.some((w) => fold(word).includes(w)));
            return { place: field.place, snippet: term, marks: markRanges(term, words) };
        }
        const quoted = excerpt(field.text, words);
        return { place: field.place, snippet: quoted.text, marks: quoted.marks };
    }
    return null;
}

// ---------- The result ----------

export type SearchResult = {
    // Whether anything narrows the list: a label, or a word.
    active: boolean;
    words: string[];
    matches: Material[];
    ids: Set<string>;
    // One per material, only when words are searched: filters alone say no more than the row already does.
    hits: Map<string, SearchHit>;
};

export function searchMaterials(materials: Material[], search: MaterialsSearch, typing: boolean): SearchResult {
    const list = (materials ?? []).filter((m) => m != null);
    const words = searchWords(appliedText(search?.text, typing));
    const filters = search?.filters ?? [];
    if (filters.length === 0 && words.length === 0) {
        return { active: false, words, matches: list, ids: new Set(list.map((m) => m.id)), hits: new Map() };
    }
    const matches = list.filter((m) => filters.every((f) => matchesFilter(m, f)) && matchesWords(m, words));
    const hits = new Map<string, SearchHit>();
    if (words.length > 0) {
        for (const m of matches) {
            const hit = hitOf(m, words);
            if (hit != null) {
                hits.set(m.id, hit);
            }
        }
    }
    return { active: true, words, matches, ids: new Set(matches.map((m) => m.id)), hits };
}

export type NarrowedGroup = MaterialGroup & {
    // How many the group holds before the search: its heading says "2 of 3".
    total: number;
};

// The groups as they are, narrowed to what matches, those with nothing left dropped (AC4). The groups are made from the
// whole list first, so a search changes neither their order, nor what is pinned, nor the group that stays last (AC7).
export function narrowGroups(groups: MaterialGroup[], result: SearchResult): NarrowedGroup[] {
    return (groups ?? [])
        .map((g) => ({
            ...g,
            total: g.items.length,
            items: result.active ? g.items.filter((m) => result.ids.has(m.id)) : g.items,
        }))
        .filter((g) => g.items.length > 0);
}

export function searchAgents(materials: Material[]): string[] {
    const seen = new Map<string, string>();
    for (const m of materials ?? []) {
        const name = (m?.agent ?? "").trim();
        if (name && !seen.has(fold(name))) {
            seen.set(fold(name), name);
        }
    }
    return Array.from(seen.values()).sort((a, b) => a.localeCompare(b));
}

// ---------- The suggestions ----------

export type Suggestion = {
    filter: SearchFilter;
    // `#2969`, `Arthur`, `PDF`: what the row says.
    name: string;
    // The ticket's title, when it is known.
    detail?: string;
    // How many materials the list would hold once the label is added.
    count: number;
};

const SuggestionLimit = 50;

// What typing `#`, `agent:` or `type:` lists (AC1): the tickets, the agents or the kinds that start with what follows, each
// with its number of materials among those the other labels and the words leave. A value no material has is not listed.
export function suggestionsFor(
    pending: Pending,
    materials: Material[],
    search: MaterialsSearch,
    typing: boolean,
    kindWord: (kind: string) => string
): Suggestion[] {
    if (pending == null) {
        return [];
    }
    const words = searchWords(appliedText(search.text, typing));
    const base = (materials ?? []).filter(
        (m) => m != null && search.filters.every((f) => matchesFilter(m, f)) && matchesWords(m, words)
    );
    const taken = (filter: SearchFilter) => search.filters.some((f) => sameFilter(f, filter));
    const prefix = fold(pending.prefix);
    switch (pending.family) {
        case "ticket": {
            const tickets = new Map<number, { count: number; title: string; at: number }>();
            for (const m of base) {
                if (!(m.ticket > 0) || !String(m.ticket).startsWith(prefix)) {
                    continue;
                }
                const entry = tickets.get(m.ticket) ?? { count: 0, title: "", at: 0 };
                entry.count++;
                entry.title = entry.title || (m.copy === MaterialCopySecret ? "" : (m.tickettitle ?? "").trim());
                entry.at = Math.max(entry.at, materialAt(m));
                tickets.set(m.ticket, entry);
            }
            return Array.from(tickets, ([value, e]) => ({
                filter: { kind: "ticket", value } as SearchFilter,
                name: `#${value}`,
                detail: e.title || undefined,
                count: e.count,
                at: e.at,
            }))
                .filter((s) => !taken(s.filter))
                .sort(
                    (a, b) =>
                        Number(String(b.filter.value) === prefix) - Number(String(a.filter.value) === prefix) ||
                        b.at - a.at ||
                        (b.filter.value as number) - (a.filter.value as number)
                )
                .slice(0, SuggestionLimit)
                .map(({ at: _at, ...s }) => s);
        }
        case "agent": {
            const agents = new Map<string, { name: string; count: number }>();
            for (const m of base) {
                const name = (m.agent ?? "").trim();
                if (!name || !fold(name).startsWith(prefix)) {
                    continue;
                }
                const entry = agents.get(fold(name)) ?? { name, count: 0 };
                entry.count++;
                agents.set(fold(name), entry);
            }
            return Array.from(agents.values())
                .map((e) => ({
                    filter: { kind: "agent", value: e.name } as SearchFilter,
                    name: e.name,
                    count: e.count,
                }))
                .filter((s) => !taken(s.filter))
                .sort(
                    (a, b) =>
                        Number(fold(b.name) === prefix) - Number(fold(a.name) === prefix) ||
                        b.count - a.count ||
                        a.name.localeCompare(b.name)
                )
                .slice(0, SuggestionLimit);
        }
    }
    const kinds = new Map<string, number>();
    for (const m of base) {
        const word = fold(kindWord(m.kind));
        if (m.kind === "" || !(m.kind.startsWith(prefix) || word.startsWith(prefix))) {
            continue;
        }
        kinds.set(m.kind, (kinds.get(m.kind) ?? 0) + 1);
    }
    return Array.from(kinds, ([kind, count]) => ({
        filter: { kind: "type", value: kind } as SearchFilter,
        name: kindWord(kind),
        count,
    }))
        .filter((s) => !taken(s.filter))
        .sort(
            (a, b) =>
                Number(fold(b.name) === prefix) - Number(fold(a.name) === prefix) ||
                b.count - a.count ||
                a.name.localeCompare(b.name)
        );
}

// ---------- The keys ----------

export type SearchKey =
    | { do: "choose"; index: number }
    | { do: "commit" }
    | { do: "highlight"; index: number }
    | { do: "close" }
    | { do: "removeLast" }
    | { do: "type" };

export type SearchKeyState = {
    // How many suggestions are listed, and which one is highlighted.
    suggestions: number;
    highlighted: number;
    text: string;
    labels: number;
    // The word being typed is a whole filter (`#2969`, `agent:Arthur`).
    wholeFilter: boolean;
};

// What the field does with a key (AC1): Enter or a click turns the highlighted suggestion, or the filter typed in full,
// into its label; the arrows walk the suggestions; Escape closes them; Backspace on an empty field takes the last label
// back.
export function searchKey(key: string, state: SearchKeyState): SearchKey {
    const count = state.suggestions;
    switch (key) {
        case "Enter":
            if (count > 0 && state.highlighted >= 0 && state.highlighted < count) {
                return { do: "choose", index: state.highlighted };
            }
            return state.wholeFilter ? { do: "commit" } : { do: "type" };
        case "ArrowDown":
            return count > 0
                ? { do: "highlight", index: state.highlighted + 1 >= count ? 0 : state.highlighted + 1 }
                : { do: "type" };
        case "ArrowUp":
            return count > 0
                ? { do: "highlight", index: state.highlighted <= 0 ? count - 1 : state.highlighted - 1 }
                : { do: "type" };
        case "Escape":
            return count > 0 ? { do: "close" } : { do: "type" };
        case "Backspace":
            return state.text === "" && state.labels > 0 ? { do: "removeLast" } : { do: "type" };
    }
    return { do: "type" };
}

// ---------- What the search says it understood ----------

// The words of "No match for «…»" (AC6): what was typed, or the labels when only labels narrow the list.
export function searchQuery(search: MaterialsSearch, kindWord: (kind: string) => string): string {
    const text = (search.text ?? "").trim();
    return text || search.filters.map((f) => filterLabel(f, kindWord)).join(" ");
}

export type SummaryPart = { kind: "filter" | "text"; text: string };

// The line over the list: how many, then what narrows them, the labels' values and the words.
export function searchSummary(
    search: MaterialsSearch,
    typing: boolean,
    kindWord: (kind: string) => string
): SummaryPart[] {
    const parts: SummaryPart[] = search.filters.map((f) => ({ kind: "filter", text: filterValue(f, kindWord) }));
    const text = appliedText(search.text, typing).trim();
    if (text) {
        parts.push({ kind: "text", text });
    }
    return parts;
}
