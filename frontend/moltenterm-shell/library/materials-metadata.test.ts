// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The rules of the metadata index in the viewer (FR-MAT-020): what is shown of a material's index, the keyword as the
// registry keeps it, what the field proposes and what each key does.

import { describe, expect, it } from "vitest";
import {
    answerOf,
    keywordKey,
    keywordRefusal,
    keywordSuggestions,
    makeLatestCall,
    materialAbout,
    materialFileName,
    materialIndexed,
    materialKeywords,
    MaterialMaxKeywords,
    materialTextRow,
    materialTicketRow,
    normalizeKeyword,
    projectKeywords,
} from "./materials-metadata";
import { filterMaterials, type Material } from "./materials-model";

function material(over: Partial<Material> = {}): Material {
    return {
        id: "m1",
        project: "p1",
        title: "Plan",
        kind: "text",
        source: "declared",
        created: 1,
        updated: 1,
        ...over,
    };
}

describe("a keyword as the registry keeps it", () => {
    it.each([
        ["Maquette", "maquette"],
        ["  #Work Folder ", "work-folder"],
        ["aperçu-PDF", "aperçu-pdf"],
        ["c++", "c++"],
        ["v1.2", "v1.2"],
        [".hidden", "hidden"],
        ["a,b", "a-b"],
        ["--", ""],
        ["", ""],
        ["long".repeat(20), "long".repeat(8)],
    ])("reads %j as %j", (typed, kept) => {
        expect(normalizeKeyword(typed)).toBe(kept);
    });

    it("never ends on a dash after the cut", () => {
        expect(normalizeKeyword(`${"a".repeat(31)}-bcd`)).toBe("a".repeat(31));
    });
});

describe("a material with no index entry (AC8)", () => {
    const refused = material({ copy: "secret", tags: ["leak"], about: "a line", ticket: 41, tickettitle: "A title" });

    it("shows none of what the index would hold", () => {
        expect(materialIndexed(refused)).toBe(false);
        expect(materialKeywords(refused)).toEqual([]);
        expect(materialAbout(refused)).toBe("");
        expect(materialTicketRow(refused)).toBeNull();
        expect(materialTextRow({ ...refused, index: { version: 1, words: 40, lead: "Leak" } })).toBeNull();
    });

    it("is indexed once its copy is kept", () => {
        expect(materialIndexed(material({ copy: "kept" }))).toBe(true);
        expect(materialIndexed(material())).toBe(true);
    });
});

describe("the rows of 'To find it again'", () => {
    it("gives the ticket's number alone when no title is known (AC2)", () => {
        expect(materialTicketRow(material({ ticket: 2969 }))).toEqual({ ticket: 2969, title: "" });
        expect(materialTicketRow(material({ ticket: 2969, tickettitle: " Work folder " }))).toEqual({
            ticket: 2969,
            title: "Work folder",
        });
        expect(materialTicketRow(material())).toBeNull();
    });

    it("has a text row only for a file that was read (AC3)", () => {
        expect(materialTextRow(material())).toBeNull();
        expect(materialTextRow(material({ index: { version: 1, words: 0 } }))).toBeNull();
        expect(materialTextRow(material({ index: { version: 1, words: 812, headings: 3, lead: "Audit" } }))).toEqual({
            lead: "Audit",
            words: 812,
            headings: 3,
            pages: 0,
        });
    });
});

describe("the file row of 'Where it comes from'", () => {
    it("is the name of the file, not its folder", () => {
        expect(materialFileName(material({ originalname: "report.pdf", original: "/work/a/b.pdf" }))).toBe(
            "report.pdf"
        );
        expect(materialFileName(material({ original: "/work/2969/mockup/index.html" }))).toBe("index.html");
        expect(materialFileName(material({ copypath: "C:\\store\\v1\\plan.md" }))).toBe("plan.md");
        expect(materialFileName(material({ kind: "link" }))).toBe("");
    });
});

describe("the keywords the project proposes", () => {
    const list = [
        material({ id: "a", tags: ["apercu", "pdf"] }),
        material({ id: "b", tags: ["pdf", "audit"] }),
        material({ id: "c", tags: ["pdf"] }),
        material({ id: "d", project: "other", tags: ["elsewhere"] }),
        material({ id: "e", copy: "secret", tags: ["leak"] }),
    ];

    it("counts those of the project, the most used first, and none of another project or of a refused file", () => {
        expect(projectKeywords(list, "p1")).toEqual([
            { keyword: "pdf", count: 3 },
            { keyword: "apercu", count: 1 },
            { keyword: "audit", count: 1 },
        ]);
    });

    it("proposes those that start with what is typed, then those that hold it, never one the material has", () => {
        const known = projectKeywords(list, "p1");
        expect(keywordSuggestions(known, "a", []).map((k) => k.keyword)).toEqual(["apercu", "audit"]);
        expect(keywordSuggestions(known, "p", []).map((k) => k.keyword)).toEqual(["pdf", "apercu"]);
        expect(keywordSuggestions(known, "p", ["pdf"]).map((k) => k.keyword)).toEqual(["apercu"]);
        expect(keywordSuggestions(known, "pdf", [])).toEqual([]);
        expect(keywordSuggestions(known, "  ", [])).toEqual([]);
        expect(keywordSuggestions(known, "a", [], 1)).toHaveLength(1);
    });
});

describe("what the field does with a key (AC5)", () => {
    const proposals = [
        { keyword: "apercu", count: 2 },
        { keyword: "audit", count: 1 },
    ];

    it("adds the typed keyword on Enter, as the registry keeps it", () => {
        expect(keywordKey("Enter", "  Work Folder", [], -1)).toEqual({ do: "add", keyword: "work-folder" });
    });

    it("adds the highlighted proposal on Enter, not what was typed", () => {
        expect(keywordKey("Enter", "a", proposals, 1)).toEqual({ do: "add", keyword: "audit" });
    });

    it("cancels on Escape, and on Enter with nothing typed", () => {
        expect(keywordKey("Escape", "text", proposals, 0)).toEqual({ do: "cancel" });
        expect(keywordKey("Enter", "  ", [], -1)).toEqual({ do: "cancel" });
        expect(keywordKey("Enter", "--", [], -1)).toEqual({ do: "cancel" });
    });

    it("walks the proposals with the arrows, round the ends", () => {
        expect(keywordKey("ArrowDown", "a", proposals, -1)).toEqual({ do: "highlight", index: 0 });
        expect(keywordKey("ArrowDown", "a", proposals, 1)).toEqual({ do: "highlight", index: 0 });
        expect(keywordKey("ArrowUp", "a", proposals, 0)).toEqual({ do: "highlight", index: 1 });
        expect(keywordKey("ArrowUp", "a", proposals, -1)).toEqual({ do: "highlight", index: 1 });
    });

    it("leaves every other key, and the arrows without a proposal, to the field", () => {
        expect(keywordKey("a", "", [], -1)).toEqual({ do: "type" });
        expect(keywordKey("ArrowDown", "a", [], -1)).toEqual({ do: "type" });
    });
});

describe("why a keyword is not added", () => {
    it("says nothing for a keyword that can be", () => {
        expect(keywordRefusal(["a"], "b")).toBe("");
    });

    it("refuses an empty one, one the material has and one past the limit", () => {
        expect(keywordRefusal([], "--")).toBe("empty");
        expect(keywordRefusal(["audit"], "Audit")).toBe("present");
        const full = Array.from({ length: MaterialMaxKeywords }, (_, i) => `k${i}`);
        expect(keywordRefusal(full, "one-more")).toBe("full");
        expect(keywordRefusal(full, "k3")).toBe("present");
    });
});

// The column asks the registry for the keyword edit and the text, and the answer comes later: it is for the material that
// asked, not for the one that is shown when it comes.
describe("an answer that comes late", () => {
    // A call that ends when the test says so.
    function held<T>() {
        let release: (value: T) => void;
        let fail: (error: unknown) => void;
        const promise = new Promise<T>((resolve, reject) => {
            release = resolve;
            fail = reject;
        });
        return { call: () => promise, release: (value: T) => release(value), fail: (error: unknown) => fail(error) };
    }

    it("is applied when nothing changed meanwhile", async () => {
        const answer = await answerOf(makeLatestCall(), () => Promise.resolve(["audit"]));
        expect(answer).toEqual({ late: false, ok: true, value: ["audit"] });
    });

    it("is late when another material is shown before it comes", async () => {
        const latest = makeLatestCall();
        const slow = held<string[]>();
        const pending = answerOf(latest, slow.call);
        latest.cancel();
        slow.release(["the-first-materials-keyword"]);
        expect((await pending).late).toBe(true);
    });

    it("is late when a later call began, which is the one that is applied", async () => {
        const latest = makeLatestCall();
        const first = held<string[]>();
        const early = answerOf(latest, first.call);
        const later = await answerOf(latest, () => Promise.resolve(["a", "b"]));
        first.release(["a"]);
        expect((await early).late).toBe(true);
        expect(later).toEqual({ late: false, ok: true, value: ["a", "b"] });
    });

    it("is not late for a call begun after the material changed", async () => {
        const latest = makeLatestCall();
        latest.cancel();
        const answer = await answerOf(latest, () => Promise.resolve("the second material's text"));
        expect(answer).toEqual({ late: false, ok: true, value: "the second material's text" });
    });

    it("keeps a failure a failure, and tells whether it is late", async () => {
        const latest = makeLatestCall();
        const slow = held<string>();
        const pending = answerOf(latest, slow.call);
        slow.fail(new Error("not read"));
        const failed = await pending;
        expect(failed.ok).toBe(false);
        expect(failed.late).toBe(false);
        expect((failed.error as Error).message).toBe("not read");

        const other = held<string>();
        const lateOne = answerOf(latest, other.call);
        latest.cancel();
        other.fail(new Error("too late"));
        expect(await lateOne).toMatchObject({ ok: false, late: true });
    });
});

describe("the search reads the index", () => {
    const list = [
        material({ id: "a", title: "Plan A", tags: ["regrouping"], about: "The FRs that group the materials" }),
        material({ id: "b", title: "Plan B", ticket: 2952, tickettitle: "Cost badge per view" }),
        material({
            id: "c",
            title: "Zeta",
            copy: "secret",
            tags: ["regrouping"],
            about: "group",
            tickettitle: "Cost badge",
        }),
    ];

    it("finds a material by one of its keywords, its about line or its ticket's title", () => {
        expect(filterMaterials(list, "regrouping").map((m) => m.id)).toEqual(["a"]);
        expect(filterMaterials(list, "group materials").map((m) => m.id)).toEqual(["a"]);
        expect(filterMaterials(list, "cost badge").map((m) => m.id)).toEqual(["b"]);
    });

    it("reads nothing of a file refused for a possible secret", () => {
        expect(filterMaterials(list, "regrouping").map((m) => m.id)).not.toContain("c");
        expect(filterMaterials(list, "Zeta").map((m) => m.id)).toEqual(["c"]);
    });

    describe("the text read out of the copy (AC4)", () => {
        const texts = [
            material({
                id: "t1",
                title: "Report",
                index: {
                    version: 1,
                    words: 40,
                    lead: "Audit of the sign-in page",
                    terms: "audit of the sign-in page the contrast of the badge is too low été",
                },
            }),
            material({ id: "t2", title: "Report", index: { version: 1, words: 0 } }),
            material({
                id: "t3",
                title: "Held back",
                copy: "secret",
                index: { version: 1, words: 9, terms: "contrast badge" },
            }),
        ];

        it("finds a material that has no title word or keyword in common with the search by a word of its text", () => {
            expect(filterMaterials(texts, "contrast").map((m) => m.id)).toEqual(["t1"]);
            expect(filterMaterials(texts, "badge low").map((m) => m.id)).toEqual(["t1"]);
            expect(filterMaterials(texts, "sign-in").map((m) => m.id)).toEqual(["t1"]);
        });

        it("finds it by a word whatever its case and accents", () => {
            expect(filterMaterials(texts, "ETE").map((m) => m.id)).toEqual(["t1"]);
            expect(filterMaterials(texts, "Contrast").map((m) => m.id)).toEqual(["t1"]);
        });

        it("finds nothing of a word the text does not hold, and nothing of a held-back file's text", () => {
            expect(filterMaterials(texts, "colour")).toEqual([]);
            expect(filterMaterials(texts, "contrast badge").map((m) => m.id)).toEqual(["t1"]);
        });

        it("still reads the other fields with the words of the text", () => {
            expect(filterMaterials(texts, "report contrast").map((m) => m.id)).toEqual(["t1"]);
        });
    });
});
