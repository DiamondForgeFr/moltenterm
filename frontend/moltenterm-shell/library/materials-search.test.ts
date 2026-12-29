// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The search of the Materials section (FR-MAT-018, #3003): words in any order without regard to case or accents (AC3, on
// French words), the filters that become labels (AC2), the suggestions and their counts (AC1), the groups that narrow to
// "2 of 3" (AC4, AC7), the marked words and the one place a match was found (AC5), the line when nothing matches (AC6).

import { describe, expect, it } from "vitest";
import { matchesQuery } from "./library-model";
import { filterMaterials, groupMaterials, type Material, materialSearchTexts } from "./materials-model";
import {
    appliedText,
    chooseFilter,
    commitWords,
    EmptySearch,
    fieldsOf,
    filterLabel,
    fold,
    hitOf,
    markRanges,
    matchesWords,
    type MaterialsSearch,
    narrowGroups,
    parseFilterWord,
    pendingOf,
    removeFilter,
    searchAgents,
    type SearchContext,
    searchIsActive,
    searchKey,
    searchMaterials,
    searchQuery,
    searchSummary,
    searchWords,
    suggestionsFor,
} from "./materials-search";

const Day = 24 * 3600 * 1000;
const Now = new Date(2026, 11, 19, 12, 0, 0).getTime();

function mat(id: string, over: Partial<Material> = {}): Material {
    return {
        id,
        project: "p",
        title: id,
        kind: "page",
        source: "work",
        created: Now,
        updated: Now,
        ...over,
    };
}

const KindWords: Record<string, string> = {
    page: "Page",
    image: "Image",
    pdf: "PDF",
    text: "Texte",
    link: "Lien",
    video: "Vidéo",
    document: "Document",
    other: "Fichier",
};
const kindWord = (kind: string) => KindWords[kind] ?? kind;

function ctxOf(materials: Material[]): SearchContext {
    return { agents: searchAgents(materials), kindWord };
}

// Invented French materials, an accent in most of what is searched.
const Compte = mat("compte", {
    title: "Compte rendu de la réunion",
    agent: "Élodie",
    ticket: 2969,
    tickettitle: "Dossier de travail des agents",
    workfolder: "2969-dossier-de-travail",
    subject: "Préparer la synthèse",
    originalname: "compte-rendu.md",
    kind: "text",
    tags: ["synthèse", "réunion"],
    about: "Les décisions prises à l'été",
    index: { version: 1, lead: "Ordre du jour de la réunion d'été", terms: "ordre jour réunion été décisions budget" },
    created: Now - 1 * Day,
});
const Capture = mat("capture", {
    title: "Capture du groupe",
    agent: "Basile",
    ticket: 2969,
    kind: "image",
    originalname: "groupe-écran.png",
    created: Now - 2 * Day,
});
const Rapport = mat("rapport", {
    title: "Rapport d'audit",
    agent: "Élodie",
    ticket: 2877,
    tickettitle: "Aperçu des PDF",
    kind: "pdf",
    index: { version: 1, terms: "audit performance bibliothèque crème" },
    created: Now - 3 * Day,
});
const Lien = mat("lien", {
    title: "Plan de la version",
    agent: "Basile",
    kind: "link",
    link: "https://exemple.fr/plan",
    pinned: true,
    created: Now - 4 * Day,
});
const Divers = mat("divers", { title: "Notes de la séance", kind: "text", created: Now - 5 * Day });
const All = [Compte, Capture, Rapport, Lien, Divers];
const Ctx = ctxOf(All);

const text = (t: string): MaterialsSearch => ({ filters: [], text: t });
const ids = (list: Material[]) => list.map((m) => m.id);

describe("a word is found without regard to case or accents (AC3)", () => {
    it("folds the accents of French words, composed or not", () => {
        expect(fold("Éléphant")).toBe("elephant");
        expect(fold("garçon, hôtel, naïve, où")).toBe("garcon, hotel, naive, ou");
        expect(fold("été")).toBe("ete");
        expect(fold("ÉTÉ")).toBe("ete");
        expect(fold(null)).toBe("");
    });

    it("splits the words on any space", () => {
        expect(searchWords("  Réunion   d'été\tÉlodie ")).toEqual(["reunion", "d'ete", "elodie"]);
        expect(searchWords("")).toEqual([]);
    });

    it("finds the title by words in any order, an accent or not, a capital or not", () => {
        expect(ids(searchMaterials(All, text("reunion compte"), false).matches)).toEqual(["compte"]);
        expect(ids(searchMaterials(All, text("RÉUNION"), false).matches)).toEqual(["compte"]);
        expect(ids(searchMaterials(All, text("la reunion rendu"), false).matches)).toEqual(["compte"]);
        expect(ids(searchMaterials(All, text("comptes"), false).matches)).toEqual([]);
    });

    it("finds each of the places FR-MAT-002 AC6 names, and what the index adds", () => {
        const found = (q: string) => ids(searchMaterials(All, text(q), false).matches);
        expect(found("elodie")).toEqual(["compte", "rapport"]);
        expect(found("preparer synthese")).toEqual(["compte"]);
        expect(found("compte-rendu.md")).toEqual(["compte"]);
        expect(found("groupe-ecran")).toEqual(["capture"]);
        expect(found("exemple.fr")).toEqual(["lien"]);
        expect(found("2969")).toEqual(["compte", "capture"]);
        expect(found("#2877")).toEqual(["rapport"]);
        expect(found("dossier travail")).toEqual(["compte"]);
        expect(found("decisions ete")).toEqual(["compte"]);
        expect(found("creme")).toEqual(["rapport"]);
        expect(found("budget")).toEqual(["compte"]);
    });

    it("asks every word to be somewhere, and a word of nothing to match nothing", () => {
        expect(ids(searchMaterials(All, text("elodie zzz"), false).matches)).toEqual([]);
        expect(ids(searchMaterials(All, text("elodie audit"), false).matches)).toEqual(["rapport"]);
    });

    it("answers as the library's own search does, for the words alone", () => {
        for (const q of [
            "",
            "reunion",
            "ELODIE basile",
            "2969",
            "#2969",
            "plan",
            "exemple",
            "creme",
            "xyz",
            "ete decisions",
        ]) {
            expect(ids(searchMaterials(All, text(q), false).matches), q).toEqual(ids(filterMaterials(All, q)));
        }
    });

    it("reads the texts the section's own list reads, so that the two cannot drift apart", () => {
        for (const m of [
            ...All,
            mat("s", {
                copy: "secret",
                tags: ["x"],
                about: "y",
                tickettitle: "z",
                index: { version: 1, lead: "l", terms: "t" },
                autotitle: "auto",
            }),
        ]) {
            const fields = fieldsOf(m).map((f) => f.folded);
            const texts = materialSearchTexts(m)
                .filter(Boolean)
                .map((t) => fold(t.trim()))
                .filter(Boolean);
            expect(new Set(fields), m.id).toEqual(new Set(texts));
        }
    });

    it("leaves what the index adds out for a file refused for a possible secret", () => {
        const held = mat("held", {
            title: "clé",
            copy: "secret",
            tags: ["secret"],
            about: "mot de passe",
            tickettitle: "coffre",
            index: { version: 1, lead: "jeton", terms: "jeton" },
        });
        for (const w of ["secret", "passe", "coffre", "jeton"]) {
            expect(matchesWords(held, [w]), w).toBe(false);
        }
        expect(matchesWords(held, ["cle"])).toBe(true);
    });
});

describe("a filter is recognised, and anything else stays text (AC2)", () => {
    it("reads #N, agent:<name> and type:<kind>, with the case and the accents of what was typed aside", () => {
        expect(parseFilterWord("#2969", Ctx)).toEqual({ kind: "ticket", value: 2969 });
        expect(parseFilterWord("agent:elodie", Ctx)).toEqual({ kind: "agent", value: "Élodie" });
        expect(parseFilterWord("AGENT:ÉLODIE", Ctx)).toEqual({ kind: "agent", value: "Élodie" });
        expect(parseFilterWord("type:pdf", Ctx)).toEqual({ kind: "type", value: "pdf" });
        expect(parseFilterWord("type:texte", Ctx)).toEqual({ kind: "type", value: "text" });
        expect(parseFilterWord("type:video", Ctx)).toEqual({ kind: "type", value: "video" });
        expect(parseFilterWord("Type:LIEN", Ctx)).toEqual({ kind: "type", value: "link" });
    });

    it("leaves a word that is not a filter as text", () => {
        for (const word of [
            "#",
            "#0",
            "#abc",
            "#12ab",
            "#1234567890",
            "2969",
            "agent:",
            "agent:inconnu",
            "agent",
            "type:",
            "type:film",
            "types:pdf",
            "réunion",
        ]) {
            expect(parseFilterWord(word, Ctx), word).toBeNull();
        }
    });

    it("writes a label as it is typed, with the kind in the words of the interface", () => {
        expect(filterLabel({ kind: "ticket", value: 12 }, kindWord)).toBe("#12");
        expect(filterLabel({ kind: "agent", value: "Élodie" }, kindWord)).toBe("agent:Élodie");
        expect(filterLabel({ kind: "type", value: "text" }, kindWord)).toBe("type:texte");
        expect(filterLabel({ kind: "type", value: "video" }, kindWord)).toBe("type:video");
    });

    it("turns the words that are done into labels, and keeps the others where they are", () => {
        const done = commitWords(text("agent:elodie "), Ctx);
        expect(done).toEqual({ filters: [{ kind: "agent", value: "Élodie" }], text: "" });
        const mixed = commitWords(text("compte #2969 type:pdf rendu"), Ctx);
        expect(mixed.filters).toEqual([
            { kind: "ticket", value: 2969 },
            { kind: "type", value: "pdf" },
        ]);
        expect(mixed.text).toBe("compte rendu");
        expect(commitWords(text("compte rendu"), Ctx)).toEqual(text("compte rendu"));
        expect(commitWords(text("agent:inconnu "), Ctx)).toEqual(text("agent:inconnu "));
    });

    it("leaves the word being typed until it is done, and makes it a label when the field is left", () => {
        expect(commitWords(text("compte #2969"), Ctx).filters).toEqual([]);
        expect(commitWords(text("compte #2969"), Ctx).text).toBe("compte #2969");
        const left = commitWords(text("compte #2969"), Ctx, true);
        expect(left.filters).toEqual([{ kind: "ticket", value: 2969 }]);
        expect(left.text).toBe("compte");
        expect(commitWords(text("compte agent:zzz"), Ctx, true)).toEqual(text("compte agent:zzz"));
    });

    it("keeps one label of a kind of filter once, whatever the way it was typed", () => {
        const twice = commitWords({ filters: [{ kind: "agent", value: "Élodie" }], text: "agent:ELODIE #1 #1 " }, Ctx);
        expect(twice.filters).toEqual([
            { kind: "agent", value: "Élodie" },
            { kind: "ticket", value: 1 },
        ]);
    });

    it("removes one label and leaves the others", () => {
        const search: MaterialsSearch = {
            filters: [
                { kind: "ticket", value: 1 },
                { kind: "type", value: "pdf" },
            ],
            text: "x",
        };
        expect(removeFilter(search, 0)).toEqual({ filters: [{ kind: "type", value: "pdf" }], text: "x" });
        expect(removeFilter(search, 5)).toEqual(search);
    });

    it("tells the word being typed, by what it starts like", () => {
        expect(pendingOf("#")).toEqual({ family: "ticket", prefix: "", word: "#" });
        expect(pendingOf("compte #29")).toEqual({ family: "ticket", prefix: "29", word: "#29" });
        expect(pendingOf("agent:")).toEqual({ family: "agent", prefix: "", word: "agent:" });
        expect(pendingOf("x Agent:ÉL")).toEqual({ family: "agent", prefix: "ÉL", word: "Agent:ÉL" });
        expect(pendingOf("type:pd")).toEqual({ family: "type", prefix: "pd", word: "type:pd" });
        expect(pendingOf("#abc")).toBeNull();
        expect(pendingOf("agent")).toBeNull();
        expect(pendingOf("type:pdf ")).toBeNull();
        expect(pendingOf("")).toBeNull();
    });

    it("leaves the word being typed out of the words the list is filtered by, until the field is left", () => {
        expect(appliedText("compte agent:El", true)).toBe("compte ");
        expect(appliedText("compte agent:El", false)).toBe("compte agent:El");
        expect(appliedText("compte agent:El ", true)).toBe("compte agent:El ");
        expect(appliedText("compte", true)).toBe("compte");
        expect(searchIsActive(text("agent:El"), true)).toBe(false);
        expect(searchIsActive(text("agent:El"), false)).toBe(true);
        expect(searchIsActive(EmptySearch, false)).toBe(false);
        expect(searchIsActive({ filters: [{ kind: "type", value: "pdf" }], text: "" }, false)).toBe(true);
    });

    it("turns the word being typed, or a suggestion, into its label", () => {
        const pending = pendingOf("compte agent:El");
        const next = chooseFilter(text("compte agent:El"), pending, { kind: "agent", value: "Élodie" });
        expect(next).toEqual({ filters: [{ kind: "agent", value: "Élodie" }], text: "compte " });
    });
});

describe("filters and words combine by AND (AC3)", () => {
    it("narrows by each label, and by the words on top", () => {
        const by = (filters: MaterialsSearch["filters"], t = "") =>
            ids(searchMaterials(All, { filters, text: t }, false).matches);
        expect(by([{ kind: "agent", value: "Élodie" }])).toEqual(["compte", "rapport"]);
        expect(by([{ kind: "ticket", value: 2969 }])).toEqual(["compte", "capture"]);
        expect(by([{ kind: "type", value: "pdf" }])).toEqual(["rapport"]);
        expect(
            by([
                { kind: "agent", value: "Élodie" },
                { kind: "ticket", value: 2969 },
            ])
        ).toEqual(["compte"]);
        expect(by([{ kind: "agent", value: "Élodie" }], "audit")).toEqual(["rapport"]);
        expect(by([{ kind: "agent", value: "Basile" }], "audit")).toEqual([]);
        expect(
            by([
                { kind: "type", value: "pdf" },
                { kind: "type", value: "image" },
            ])
        ).toEqual([]);
    });

    it("lists no hit for labels alone, and one per match once words are searched", () => {
        const labels = searchMaterials(All, { filters: [{ kind: "ticket", value: 2969 }], text: "" }, false);
        expect(labels.active).toBe(true);
        expect(labels.hits.size).toBe(0);
        const words = searchMaterials(All, { filters: [{ kind: "ticket", value: 2969 }], text: "groupe" }, false);
        expect(ids(words.matches)).toEqual(["capture"]);
        expect([...words.hits.keys()]).toEqual(["capture"]);
    });

    it("is not active, and holds every material, with no label and no word", () => {
        const none = searchMaterials(All, EmptySearch, false);
        expect(none.active).toBe(false);
        expect(none.matches).toHaveLength(All.length);
    });
});

describe("the matched words are marked, and one place names where they were found (AC5)", () => {
    it("marks the words in the title as it is written, accents and capitals as they are", () => {
        const title = "Compte rendu de la RÉUNION d'été";
        expect(markRanges(title, searchWords("reunion ete"))).toEqual([
            [19, 26],
            [29, 32],
        ]);
        const [[s, e]] = markRanges(title, ["reunion"]);
        expect(title.slice(s, e)).toBe("RÉUNION");
    });

    it("marks a word written with decomposed accents over both of its characters", () => {
        const title = "Réunion";
        const [[s, e]] = markRanges(title, ["reunion"]);
        expect(title.slice(s, e)).toBe(title);
        expect(markRanges("été", ["ete"])).toEqual([[0, 3]]);
    });

    it("merges the marks that touch, and marks a word wherever it comes", () => {
        expect(markRanges("groupe groupes", ["groupe"])).toEqual([
            [0, 6],
            [7, 13],
        ]);
        expect(markRanges("abcd", ["ab", "bc"])).toEqual([[0, 3]]);
        expect(markRanges("", ["a"])).toEqual([]);
        expect(markRanges("abc", [])).toEqual([]);
    });

    it("names the title first, whatever else holds the word", () => {
        const hit = hitOf(Compte, ["reunion"]);
        expect(hit.place).toBe("title");
        expect(hit.snippet).toBe("");
    });

    it("names the places in the order of the criterion", () => {
        const where = (m: Material, word: string) => hitOf(m, [word])?.place;
        const full = mat("full", {
            title: "Alpha",
            tickettitle: "Beta",
            tags: ["gamma"],
            about: "delta",
            subject: "epsilon",
            agent: "Zeta",
            originalname: "kappa.md",
            index: { version: 1, lead: "theta", terms: "iota" },
        });
        expect(where(full, "alpha")).toBe("title");
        expect(where(full, "beta")).toBe("ticketTitle");
        expect(where(full, "gamma")).toBe("keyword");
        expect(where(full, "delta")).toBe("about");
        expect(where(full, "epsilon")).toBe("subject");
        expect(where(full, "zeta")).toBe("agent");
        expect(where(full, "kappa")).toBe("fileName");
        expect(where(full, "theta")).toBe("text");
        expect(where(full, "iota")).toBe("text");
        expect(where(mat("n", { title: "x", ticket: 77 }), "77")).toBe("ticket");
        expect(where(mat("l", { title: "x", kind: "link", link: "https://exemple.fr/p" }), "exemple")).toBe("address");
        expect(where(mat("r", { title: "Nouveau", autotitle: "Ancien" }), "ancien")).toBe("formerTitle");
    });

    it("takes the earlier place when two hold the word", () => {
        const both = mat("both", { title: "x", tags: ["synthèse"], about: "une synthèse", agent: "Synthia" });
        expect(hitOf(both, ["synthese"]).place).toBe("keyword");
        expect(hitOf(mat("b2", { title: "x", about: "une synthèse", agent: "Synthia" }), ["synthese"]).place).toBe(
            "about"
        );
    });

    it("quotes the place, the word marked in what was quoted", () => {
        const keyword = hitOf(mat("k", { title: "x", tags: ["regroupement"] }), ["groupe"]);
        expect(keyword).toEqual({ place: "keyword", snippet: "regroupement", marks: [[2, 8]] });
        const agent = hitOf(Rapport, ["elodie"]);
        expect(agent.snippet).toBe("Élodie");
        expect(agent.marks).toEqual([[0, 6]]);
    });

    it("quotes a long line around the word, cut with an ellipsis", () => {
        const long = mat("long", {
            title: "x",
            about: `${"mot ".repeat(20)}Le décor du hall est refait.${" suite".repeat(20)}`,
        });
        const hit = hitOf(long, ["decor"]);
        expect(hit.place).toBe("about");
        expect(hit.snippet.startsWith("…")).toBe(true);
        expect(hit.snippet.endsWith("…")).toBe(true);
        expect(hit.snippet.length).toBeLessThan(90);
        const [[s, e]] = hit.marks;
        expect(hit.snippet.slice(s, e)).toBe("décor");
    });

    it("brings a match past the first words to the front of a short text too, since the line is clipped by its column", () => {
        const short = mat("short", { title: "x", about: "Fixtures of the work folder: materials groups of the day" });
        const hit = hitOf(short, ["groups"]);
        expect(hit.place).toBe("about");
        expect(hit.snippet.startsWith("…")).toBe(true);
        expect(hit.snippet.endsWith("…")).toBe(false);
        const [[s, e]] = hit.marks;
        expect(hit.snippet.slice(s, e)).toBe("groups");
        expect(s).toBe(1);
        expect(hit.snippet).toBe("…groups of the day");
        const inWord = hitOf(mat("inword", { title: "x", about: "A text that regroups the rest of it, late" }), [
            "group",
        ]);
        expect(inWord.snippet.startsWith("…regroups")).toBe(true);
        const early = hitOf(mat("early", { title: "x", about: "Groups of the day, written early" }), ["groups"]);
        expect(early.snippet).toBe("Groups of the day, written early");
    });

    it("quotes the one word of a text where the match is, as the index keeps the first distinct words", () => {
        const hit = hitOf(Rapport, ["bibliotheque"]);
        expect(hit.place).toBe("text");
        expect(hit.snippet).toBe("bibliothèque");
        expect(hit.marks).toEqual([[0, 12]]);
        const lead = hitOf(Compte, ["jour"]);
        expect(lead.place).toBe("text");
        expect(lead.snippet).toContain("Ordre du jour");
    });

    it("gives every match of a text search a hit", () => {
        const result = searchMaterials(All, text("reunion"), false);
        expect([...result.hits.keys()]).toEqual(ids(result.matches));
    });
});

describe("the groups narrow to what matches, in their own order (AC4, AC7)", () => {
    const groups = () => groupMaterials(All, Now, "fr-FR");

    it("keeps the pinned group first, the days in order, and counts what matches of what the group holds", () => {
        const wide = groupMaterials(
            [...All, mat("autre", { title: "Autre réunion", created: Now - 1 * Day, agent: "Basile" })],
            Now,
            "fr-FR"
        );
        const result = searchMaterials(
            [...All, mat("autre", { title: "Autre réunion", created: Now - 1 * Day, agent: "Basile" })],
            text("reunion"),
            false
        );
        const narrowed = narrowGroups(wide, result);
        expect(narrowed.map((g) => g.key)).toEqual(
            wide.filter((g) => g.items.some((m) => result.ids.has(m.id))).map((g) => g.key)
        );
        const day = narrowed.find((g) => g.items.some((m) => m.id === "compte"));
        expect(ids(day.items).sort()).toEqual(["autre", "compte"]);
        expect(day.total).toBe(2);
        expect(narrowed.every((g) => g.items.length <= g.total)).toBe(true);
    });

    it("counts 2 of 3 for a group that holds three and two of them match", () => {
        const three = [
            mat("a", { title: "Groupe un", created: Now }),
            mat("b", { title: "Groupe deux", created: Now - 1000 }),
            mat("c", { title: "Autre chose", created: Now - 2000 }),
        ];
        const narrowed = narrowGroups(
            groupMaterials(three, Now, "fr-FR"),
            searchMaterials(three, text("groupe"), false)
        );
        expect(narrowed).toHaveLength(1);
        expect(narrowed[0].items).toHaveLength(2);
        expect(narrowed[0].total).toBe(3);
    });

    it("hides a group with no match, and shows the groups whole when nothing is searched", () => {
        const all = groups();
        expect(narrowGroups(all, searchMaterials(All, EmptySearch, false)).map((g) => g.key)).toEqual(
            all.map((g) => g.key)
        );
        const narrowed = narrowGroups(all, searchMaterials(All, text("capture"), false));
        expect(narrowed).toHaveLength(1);
        expect(ids(narrowed[0].items)).toEqual(["capture"]);
        expect(narrowGroups(all, searchMaterials(All, text("introuvable"), false))).toEqual([]);
    });

    it("keeps a pinned material above the days, and the group of no ticket last, whatever the grouping", () => {
        const pinned = mat("p", { title: "Épinglé", pinned: true });
        const grouped = [
            { key: "pinned", labelKey: "pinned", timeOnly: false, items: [pinned] },
            { key: "t:2969", labelKey: "", label: "#2969", timeOnly: true, items: [Compte, Capture] },
            { key: "t:2877", labelKey: "", label: "#2877", timeOnly: true, items: [Rapport] },
            { key: "t:none", labelKey: "", label: "No ticket", timeOnly: true, items: [Divers, Lien] },
        ];
        const everything = [pinned, ...All];
        const narrowed = narrowGroups(grouped, searchMaterials(everything, text("e"), false));
        expect(narrowed.map((g) => g.key)).toEqual(["pinned", "t:2969", "t:2877", "t:none"]);
        const labels = narrowGroups(
            grouped,
            searchMaterials(everything, { filters: [{ kind: "agent", value: "Basile" }], text: "" }, false)
        );
        expect(labels.map((g) => g.key)).toEqual(["t:2969", "t:none"]);
        expect(labels[labels.length - 1].key).toBe("t:none");
        expect(ids(labels[1].items)).toEqual(["lien"]);
        expect(labels[1].total).toBe(2);
    });
});

describe("typing #, agent: or type: lists what there is, with the number of materials (AC1)", () => {
    const list = (pendingText: string, search: MaterialsSearch = EmptySearch, typing = true) =>
        suggestionsFor(pendingOf(pendingText), All, search, typing, kindWord);
    const names = (s: ReturnType<typeof list>) => s.map((x) => `${x.name}:${x.count}`);

    it("lists the tickets that have materials, the latest first, with their title", () => {
        const tickets = list("#");
        expect(names(tickets)).toEqual(["#2969:2", "#2877:1"]);
        expect(tickets[0].detail).toBe("Dossier de travail des agents");
        expect(tickets[0].filter).toEqual({ kind: "ticket", value: 2969 });
    });

    it("lists the agents with their count, the most first", () => {
        expect(names(list("agent:"))).toEqual(["Basile:2", "Élodie:2"]);
        expect(names(list("agent:el"))).toEqual(["Élodie:2"]);
        expect(names(list("agent:ÉL"))).toEqual(["Élodie:2"]);
    });

    it("lists the kinds in the words of the interface, by count", () => {
        expect(names(list("type:"))).toEqual(["Texte:2", "Image:1", "Lien:1", "PDF:1"]);
        expect(names(list("type:te"))).toEqual(["Texte:2"]);
        expect(names(list("type:pd"))).toEqual(["PDF:1"]);
        expect(names(list("type:image"))).toEqual(["Image:1"]);
        expect(names(list("type:li"))).toEqual(["Lien:1"]);
    });

    it("lists the exact match first, whatever the counts", () => {
        const more = [...All, mat("t2", { title: "Autre", ticket: 29690, created: Now - 9 * Day })];
        const [first] = suggestionsFor(pendingOf("#2969"), more, EmptySearch, true, kindWord);
        expect(first.name).toBe("#2969");
        const agents = [mat("a1", { agent: "Eli" }), mat("a2", { agent: "Elisa" }), mat("a3", { agent: "Elisa" })];
        expect(suggestionsFor(pendingOf("agent:eli"), agents, EmptySearch, true, kindWord).map((s) => s.name)).toEqual([
            "Eli",
            "Elisa",
        ]);
    });

    it("shows nothing for a filter that matches nothing", () => {
        expect(list("#9")).toEqual([]);
        expect(list("agent:zzz")).toEqual([]);
        expect(list("type:video")).toEqual([]);
        expect(suggestionsFor(null, All, EmptySearch, true, kindWord)).toEqual([]);
    });

    it("counts what the other labels and the words leave, and lists no value with none", () => {
        const withAgent: MaterialsSearch = { filters: [{ kind: "agent", value: "Basile" }], text: "" };
        expect(names(list("#", withAgent))).toEqual(["#2969:1"]);
        expect(names(list("type:", withAgent))).toEqual(["Image:1", "Lien:1"].sort());
        const withWords: MaterialsSearch = { filters: [], text: "elodie " };
        expect(names(list("type:", withWords))).toEqual(["PDF:1", "Texte:1"].sort());
        expect(names(list("#", { filters: [], text: "audit #" }))).toEqual(["#2877:1"]);
    });

    it("does not offer a label that is there already", () => {
        const search: MaterialsSearch = { filters: [{ kind: "ticket", value: 2969 }], text: "" };
        expect(list("#", search)).toEqual([]);
        expect(names(list("agent:", search))).toEqual(["Basile:1", "Élodie:1"]);
    });

    it("lists a ticket of a file refused for a secret with no title", () => {
        const held = mat("h", { title: "k", ticket: 55, copy: "secret", tickettitle: "ne pas montrer" });
        const [only] = suggestionsFor(pendingOf("#5"), [held], EmptySearch, true, kindWord);
        expect(only.name).toBe("#55");
        expect(only.detail).toBeUndefined();
    });
});

describe("the keys of the field (AC1)", () => {
    const state = (over: Partial<Parameters<typeof searchKey>[1]> = {}) => ({
        suggestions: 3,
        highlighted: 0,
        text: "agent:",
        labels: 0,
        wholeFilter: false,
        ...over,
    });

    it("turns the highlighted suggestion into its label on Enter", () => {
        expect(searchKey("Enter", state({ highlighted: 1 }))).toEqual({ do: "choose", index: 1 });
    });

    it("turns a filter typed in full into its label on Enter when nothing is highlighted", () => {
        expect(searchKey("Enter", state({ suggestions: 0, wholeFilter: true }))).toEqual({ do: "commit" });
        expect(searchKey("Enter", state({ suggestions: 0 }))).toEqual({ do: "type" });
    });

    it("walks the suggestions with the arrows, round the ends", () => {
        expect(searchKey("ArrowDown", state({ highlighted: 0 }))).toEqual({ do: "highlight", index: 1 });
        expect(searchKey("ArrowDown", state({ highlighted: 2 }))).toEqual({ do: "highlight", index: 0 });
        expect(searchKey("ArrowUp", state({ highlighted: 0 }))).toEqual({ do: "highlight", index: 2 });
        expect(searchKey("ArrowUp", state({ highlighted: 2 }))).toEqual({ do: "highlight", index: 1 });
        expect(searchKey("ArrowDown", state({ suggestions: 0 }))).toEqual({ do: "type" });
    });

    it("closes the suggestions on Escape, and lets the field's Escape go when none is open", () => {
        expect(searchKey("Escape", state())).toEqual({ do: "close" });
        expect(searchKey("Escape", state({ suggestions: 0 }))).toEqual({ do: "type" });
    });

    it("takes the last label back on Backspace in an empty field, and only then", () => {
        expect(searchKey("Backspace", state({ suggestions: 0, text: "", labels: 2 }))).toEqual({ do: "removeLast" });
        expect(searchKey("Backspace", state({ suggestions: 0, text: "a", labels: 2 }))).toEqual({ do: "type" });
        expect(searchKey("Backspace", state({ suggestions: 0, text: "", labels: 0 }))).toEqual({ do: "type" });
        expect(searchKey("a", state())).toEqual({ do: "type" });
    });
});

describe("what the search says it understood (AC6)", () => {
    it("quotes the words, or the labels when only labels narrow the list", () => {
        expect(searchQuery({ filters: [{ kind: "ticket", value: 2969 }], text: " kanban " }, kindWord)).toBe("kanban");
        expect(
            searchQuery(
                {
                    filters: [
                        { kind: "ticket", value: 9999 },
                        { kind: "type", value: "pdf" },
                    ],
                    text: "",
                },
                kindWord
            )
        ).toBe("#9999 type:pdf");
        expect(searchQuery(EmptySearch, kindWord)).toBe("");
    });

    it("sums the labels' values, then the words", () => {
        expect(
            searchSummary(
                {
                    filters: [
                        { kind: "agent", value: "Élodie" },
                        { kind: "type", value: "text" },
                    ],
                    text: "synthèse ",
                },
                false,
                kindWord
            )
        ).toEqual([
            { kind: "filter", text: "Élodie" },
            { kind: "filter", text: "Texte" },
            { kind: "text", text: "synthèse" },
        ]);
        expect(searchSummary({ filters: [], text: "agent:El" }, true, kindWord)).toEqual([]);
    });
});

describe("the cost of a search", () => {
    it("reads each material's fields once, whatever the number of searches", () => {
        const first = fieldsOf(Compte);
        searchMaterials(All, text("reunion"), false);
        searchMaterials(All, text("elodie"), false);
        expect(fieldsOf(Compte)).toBe(first);
    });

    it("is the same as the library's rule for any one word", () => {
        for (const m of All) {
            for (const w of ["reunion", "elodie", "2969", "xyz", "plan"]) {
                expect(matchesWords(m, searchWords(w)), `${m.id} ${w}`).toBe(matchesQuery(materialSearchTexts(m), w));
            }
        }
    });
});
