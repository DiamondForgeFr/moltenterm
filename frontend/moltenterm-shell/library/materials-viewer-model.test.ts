// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from "vitest";
import type { Material } from "./materials-model";
import {
    clampPage,
    clampZoom,
    dataDoc,
    dataFormat,
    fileExtension,
    fitScale,
    isSensitiveFile,
    materialShownName,
    neighborId,
    nextZoom,
    pdfPageUrl,
    pinchStep,
    PinchStepDelta,
    readInPlace,
    stripFrontMatter,
    textRangeHeader,
    textRead,
    ticketTitleFromFolder,
    viewerKeyAction,
    ViewerKeyContext,
    ViewerMaxLineChars,
    ViewerMaxLines,
    viewerOpenAction,
    viewerPlan,
    wordCount,
    zoomText,
} from "./materials-viewer-model";

function mat(over: Partial<Material>): Material {
    return {
        id: "m1",
        project: "p",
        title: "Fixture",
        kind: "page",
        source: "published",
        created: 1,
        updated: 1,
        ...over,
    };
}

const kept = (path: string, over: Partial<Material> = {}) =>
    mat({ copy: "kept", copypath: path, versions: [{ n: 1, at: 1, size: 3 }], ...over });
const inPlace = (original: string, over: Partial<Material> = {}) => mat({ original, copy: "type", ...over });

describe("what a material is shown as", () => {
    it("shows a page in the sandboxed frame, from its kept copy", () => {
        expect(viewerPlan(kept("/d/items/m1/v1/index.html"))).toEqual({
            kind: "page",
            path: "/d/items/m1/v1/index.html",
        });
        expect(viewerPlan(kept("/d/items/m1/v1/INDEX.HTM")).kind).toBe("page");
    });

    it("draws the card of the address for a page or a file that has no local file", () => {
        expect(viewerPlan(mat({ link: "https://example.test/p" }))).toEqual({ kind: "link", path: "" });
        expect(viewerPlan(mat({ kind: "link", link: "https://example.test/p" }))).toEqual({ kind: "link", path: "" });
        expect(viewerPlan(mat({ kind: "pdf", link: "https://example.test/a.pdf" })).kind).toBe("link");
        expect(viewerPlan(mat({ kind: "pdf", original: "/gone/a.pdf", originalgone: true }))).toEqual({
            kind: "file",
            path: "",
            reason: "gone",
        });
        expect(viewerPlan(mat({ kind: "link" }))).toEqual({ kind: "file", path: "", reason: "gone" });
        expect(viewerPlan(null).kind).toBe("file");
    });

    it("reads the copy when there is one, else the original while it exists", () => {
        expect(viewerPlan(kept("/d/a.pdf", { kind: "pdf", original: "/w/a.pdf" })).path).toBe("/d/a.pdf");
        expect(viewerPlan(mat({ kind: "pdf", original: "/w/a.pdf" })).path).toBe("/w/a.pdf");
        expect(viewerPlan(mat({ kind: "image", original: "/w/a.png" }))).toEqual({ kind: "image", path: "/w/a.png" });
    });

    it("renders Markdown and reads a data file where it is, with its format", () => {
        expect(viewerPlan(kept("/d/notes.md", { kind: "text" })).kind).toBe("markdown");
        expect(viewerPlan(kept("/d/notes.MARKDOWN", { kind: "text" })).kind).toBe("markdown");
        expect(viewerPlan(kept("/d/a.txt", { kind: "text" }))).toEqual({
            kind: "data",
            path: "/d/a.txt",
            format: "plain",
        });
        expect(viewerPlan(inPlace("/w/2969/fixtures.json", { kind: "other" }))).toEqual({
            kind: "data",
            path: "/w/2969/fixtures.json",
            format: "json",
        });
        expect(viewerPlan(inPlace("/w/table.csv", { kind: "other" })).format).toBe("csv");
        expect(viewerPlan(inPlace("/w/run.yaml", { kind: "other" })).format).toBe("plain");
        expect(viewerPlan(inPlace("/w/main.go", { kind: "other" })).kind).toBe("data");
        expect(viewerPlan(inPlace("/w/notes.md", { kind: "other" })).kind).toBe("markdown");
    });

    it("draws a card for a type no viewer reads", () => {
        expect(viewerPlan(inPlace("/w/build.zip", { kind: "other" }))).toEqual({
            kind: "file",
            path: "/w/build.zip",
            reason: "type",
        });
        expect(viewerPlan(kept("/d/clip.mp4", { kind: "video" })).reason).toBe("type");
        expect(viewerPlan(kept("/d/a.docx", { kind: "document" })).reason).toBe("type");
        expect(viewerPlan(kept("/d/a.txt", { kind: "page" })).reason).toBe("type");
    });

    it("never reads a file that may hold a secret", () => {
        for (const path of ["/w/.env", "/w/.env.local", "/w/id_rsa", "/w/server.pem", "/w/api.key", "/w/.npmrc"]) {
            expect(isSensitiveFile(path), path).toBe(true);
            expect(viewerPlan(inPlace(path, { kind: "other" })), path).toEqual({ kind: "file", path, reason: "held" });
        }
        expect(isSensitiveFile("/w/environment.json")).toBe(false);
        expect(isSensitiveFile("/w/keys.md")).toBe(false);
        expect(isSensitiveFile("")).toBe(false);
        // The registry held the copy back for a secret: the original it names is held back too.
        expect(viewerPlan(mat({ kind: "text", original: "/w/notes.md", copy: "secret" })).reason).toBe("held");
    });

    it("tells an extension, and none for a dotfile", () => {
        expect(fileExtension("/a/b/Report.Final.PDF")).toBe("pdf");
        expect(fileExtension("/a/.env")).toBe("");
        expect(fileExtension("/a/Makefile")).toBe("");
        expect(fileExtension("C:\\a\\b.json")).toBe("json");
        expect(dataFormat("/a.jsonl")).toBe("json");
        expect(dataFormat("/a.tsv")).toBe("csv");
        expect(dataFormat("/a.log")).toBe("plain");
    });

    it("names the file it shows", () => {
        expect(materialShownName(kept("/d/items/m1/v1/index.html"))).toBe("index.html");
        expect(materialShownName(mat({ originalname: "maquette.html", originalgone: true }))).toBe("maquette.html");
        expect(readInPlace(inPlace("/w/a.json"))).toBe(true);
        expect(readInPlace(kept("/d/a.pdf", { original: "/w/a.pdf" }))).toBe(false);
        expect(readInPlace(mat({ original: "/w/a.json", originalgone: true }))).toBe(false);
    });
});

describe("the one action that leaves the viewer", () => {
    const page = (over: Partial<Material> = {}) => kept("/d/index.html", over);

    it("is orange only on a link the viewer cannot show without the network", () => {
        const link = mat({ kind: "link", link: "https://example.test/plan" });
        expect(viewerOpenAction(link, viewerPlan(link), false)).toEqual({ key: "showInPanel", primary: true });
        const noCopy = mat({ link: "https://example.test/plan" });
        expect(viewerOpenAction(noCopy, viewerPlan(noCopy), false)).toEqual({ key: "showInPanel", primary: true });
        const shown = page({ link: "https://example.test/plan" });
        expect(viewerOpenAction(shown, viewerPlan(shown), false)).toEqual({ key: "openInPanel", primary: false });
        const pdf = kept("/d/a.pdf", { kind: "pdf" });
        expect(viewerOpenAction(pdf, viewerPlan(pdf), false)).toEqual({ key: "openInPanel", primary: false });
        const image = kept("/d/a.png", { kind: "image" });
        expect(viewerOpenAction(image, viewerPlan(image), false)?.primary).toBe(false);
    });

    it("says Show it when a panel already holds it, and stays calm unless it is the link card", () => {
        const pdf = kept("/d/a.pdf", { kind: "pdf" });
        expect(viewerOpenAction(pdf, viewerPlan(pdf), true)).toEqual({ key: "showIt", primary: false });
        const link = mat({ kind: "link", link: "https://example.test/plan" });
        expect(viewerOpenAction(link, viewerPlan(link), true)).toEqual({ key: "showIt", primary: true });
    });

    it("has nothing to offer when only the folder is left, and opens a document where it opens", () => {
        const zip = inPlace("/w/build.zip", { kind: "other" });
        expect(viewerOpenAction(zip, viewerPlan(zip), false)).toBeNull();
        const gone = mat({ kind: "pdf", original: "/w/a.pdf", originalgone: true });
        expect(viewerOpenAction(gone, viewerPlan(gone), false)).toBeNull();
        const doc = kept("/d/a.docx", { kind: "document" });
        expect(viewerOpenAction(doc, viewerPlan(doc), false)).toEqual({ key: "openFile", primary: false });
    });
});

describe("the zoom of an image", () => {
    it("steps up and down the scale, never past either end", () => {
        expect(nextZoom(1, 1)).toBe(1.25);
        expect(nextZoom(1, -1)).toBe(0.75);
        expect(nextZoom(0.4, 1)).toBe(0.5);
        expect(nextZoom(0.4, -1)).toBe(0.33);
        expect(nextZoom(8, 1)).toBe(8);
        expect(nextZoom(0.1, -1)).toBe(0.1);
        expect(nextZoom(0, 1)).toBe(1.25);
        expect(nextZoom(NaN, -1)).toBe(0.75);
    });

    it("keeps a scale in range, and fits a picture whole without growing it", () => {
        expect(clampZoom(100)).toBe(8);
        expect(clampZoom(0.001)).toBe(0.1);
        expect(clampZoom(-3)).toBe(1);
        expect(fitScale({ width: 400, height: 300 }, { width: 1440, height: 900 })).toBeCloseTo(0.2778, 3);
        expect(fitScale({ width: 400, height: 300 }, { width: 100, height: 50 })).toBe(1);
        expect(fitScale({ width: 0, height: 300 }, { width: 100, height: 50 })).toBe(1);
        expect(fitScale({ width: 400, height: 300 }, { width: 0, height: 0 })).toBe(1);
    });

    it("says a scale as a percentage in the language", () => {
        expect(zoomText(1, "en").replace(/\s/g, "")).toBe("100%");
        expect(zoomText(0.5, "fr").replace(/\s/g, "")).toBe("50%");
    });

    it("takes a pinch a step at a time: spreading zooms in, pinching zooms out", () => {
        let carry = 0;
        const steps: number[] = [];
        for (let i = 0; i < 6; i++) {
            const next = pinchStep(carry, -PinchStepDelta / 3);
            carry = next.carry;
            steps.push(next.dir);
        }
        expect(steps).toEqual([0, 0, 1, 0, 0, 1]);
        expect(pinchStep(0, PinchStepDelta)).toEqual({ dir: -1, carry: 0 });
    });

    it("keeps what a small wheel event adds, and ignores a value that is not a number", () => {
        expect(pinchStep(5, 6)).toEqual({ dir: 0, carry: 11 });
        expect(pinchStep(NaN, NaN)).toEqual({ dir: 0, carry: 0 });
    });
});

describe("a PDF page by page", () => {
    it("keeps the page between the first and the last when the last is known", () => {
        expect(clampPage(0, 6)).toBe(1);
        expect(clampPage(9, 6)).toBe(6);
        expect(clampPage(3, 6)).toBe(3);
        expect(clampPage(9)).toBe(9);
        expect(clampPage(-2)).toBe(1);
        expect(clampPage(NaN, 6)).toBe(1);
        expect(clampPage(2.9, 6)).toBe(2);
    });

    it("asks the native viewer for one fitted page with no chrome of its own", () => {
        const url = pdfPageUrl("http://127.0.0.1:1/wave/preview-resource/" + "a".repeat(64), 3);
        expect(url.endsWith("#page=3&view=Fit&toolbar=0&navpanes=0&scrollbar=0")).toBe(true);
        expect(pdfPageUrl("http://x/r", 0)).toContain("#page=1&");
    });
});

describe("reading a text file where it is", () => {
    const bytes = (s: string) => new TextEncoder().encode(s);

    it("asks for one byte more than it shows", () => {
        expect(textRangeHeader(256)).toBe("bytes=0-256");
    });

    it("says whether the file went on past the first bytes", () => {
        expect(textRead(bytes("hello"), 5)).toEqual({ text: "hello", truncated: false });
        expect(textRead(bytes("hello!"), 5)).toEqual({ text: "hello", truncated: true });
        expect(textRead(bytes("hello world"), 5)).toEqual({ text: "hello", truncated: true });
        expect(textRead(bytes(""), 5)).toEqual({ text: "", truncated: false });
    });

    it("drops a character cut in two at the end of the read", () => {
        const text = "ab\u00e9z"; // the e acute takes two bytes
        const read = textRead(bytes(text), 3);
        expect(read.text).toBe("ab");
        expect(read.truncated).toBe(true);
    });

    it("counts words and strips a front matter block", () => {
        expect(wordCount("  one two\nthree  ")).toBe(3);
        expect(wordCount("")).toBe(0);
        expect(wordCount(null)).toBe(0);
        expect(stripFrontMatter("---\nabout: x\ntags: [a]\n---\n# Title\n")).toBe("# Title\n");
        expect(stripFrontMatter("---\r\nabout: x\r\n---\r\nBody")).toBe("Body");
        expect(stripFrontMatter("# Title\n---\nnot front matter\n---")).toBe("# Title\n---\nnot front matter\n---");
        expect(stripFrontMatter("---\nnever closed\n")).toBe("---\nnever closed\n");
    });
});

describe("a data file, coloured by its structure", () => {
    const kinds = (text: string, line = 0) =>
        dataDoc(text, "json").lines[line].tokens.map((t) => `${t.kind}:${t.text}`);

    it("colours a JSON key, a string, a number and the punctuation", () => {
        expect(kinds('  "title": "Maquette",')).toEqual(["x:  ", 'k:"title"', "p::", "x: ", 's:"Maquette"', "p:,"]);
        expect(kinds('{ "ticket": 2969, "ok": true, "none": null }')).toEqual([
            "p:{",
            "x: ",
            'k:"ticket"',
            "p::",
            "x: ",
            "n:2969",
            "p:,",
            "x: ",
            'k:"ok"',
            "p::",
            "x: ",
            "n:true",
            "p:,",
            "x: ",
            'k:"none"',
            "p::",
            "x: ",
            "n:null",
            "x: ",
            "p:}",
        ]);
        expect(kinds('"a \\"quoted\\" word"')).toEqual(['s:"a \\"quoted\\" word"']);
    });

    it("numbers the lines and keeps an empty one empty", () => {
        const doc = dataDoc('{\n  "a": 1\n}\n', "json");
        expect(doc.lines.map((l) => l.n)).toEqual([1, 2, 3]);
        expect(dataDoc("a\n\nb", "plain").lines[1].tokens).toEqual([]);
        expect(doc.moreLines).toBe(false);
    });

    it("reads a header row and its cells in a CSV, quotes kept whole", () => {
        const doc = dataDoc('title,"a, b",n\nx,"y, z",3', "csv");
        expect(doc.lines[0].tokens.map((t) => `${t.kind}:${t.text}`)).toEqual([
            "k:title",
            "p:,",
            'k:"a, b"',
            "p:,",
            "k:n",
        ]);
        expect(doc.lines[1].tokens.map((t) => `${t.kind}:${t.text}`)).toEqual(["x:x", "p:,", 'x:"y, z"', "p:,", "x:3"]);
        expect(dataDoc("a\tb", "csv").lines[0].tokens.map((t) => t.kind)).toEqual(["k", "p", "k"]);
    });

    it("draws any other text as plain lines", () => {
        expect(dataDoc("key: value", "plain").lines[0].tokens).toEqual([{ kind: "x", text: "key: value" }]);
    });

    it("stops at the line cap and cuts a very long line", () => {
        const many = Array.from({ length: ViewerMaxLines + 40 }, (_, i) => `line ${i}`).join("\n");
        const doc = dataDoc(many, "plain");
        expect(doc.lines).toHaveLength(ViewerMaxLines);
        expect(doc.moreLines).toBe(true);
        const long = dataDoc("x".repeat(ViewerMaxLineChars + 500), "plain").lines[0];
        expect(long.cut).toBe(true);
        expect(long.tokens[0].text).toHaveLength(ViewerMaxLineChars);
    });

    it("reads a CRLF file like any other", () => {
        expect(dataDoc("a\r\nb\r\n", "plain").lines.map((l) => l.tokens[0].text)).toEqual(["a", "b"]);
    });
});

describe("the keys", () => {
    const base: ViewerKeyContext = {
        quickLook: false,
        paneOpen: false,
        typing: false,
        activating: false,
        zoomable: false,
    };
    const key = (
        k: string,
        mods: Partial<{ metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean }> = {}
    ) => ({
        key: k,
        metaKey: false,
        ctrlKey: false,
        altKey: false,
        shiftKey: false,
        ...mods,
    });

    it("goes through the list with the arrows and opens the quick look with Space", () => {
        expect(viewerKeyAction(key("ArrowDown"), base)).toBe("next");
        expect(viewerKeyAction(key("ArrowUp"), base)).toBe("previous");
        expect(viewerKeyAction(key(" "), base)).toBe("quicklook-open");
        expect(viewerKeyAction(key("a"), base)).toBe("none");
        expect(viewerKeyAction(key("ArrowDown", { shiftKey: true }), base)).toBe("none");
        expect(viewerKeyAction(key("ArrowDown", { altKey: true }), base)).toBe("none");
    });

    it("leaves Space to a button and every key to a field", () => {
        expect(viewerKeyAction(key(" "), { ...base, activating: true })).toBe("none");
        expect(viewerKeyAction(key("ArrowDown"), { ...base, typing: true })).toBe("none");
        expect(viewerKeyAction(key(" "), { ...base, typing: true })).toBe("none");
    });

    it("moves inside the quick look and closes it with Space or Escape", () => {
        const q = { ...base, quickLook: true };
        expect(viewerKeyAction(key("ArrowRight"), q)).toBe("quicklook-next");
        expect(viewerKeyAction(key("ArrowLeft"), q)).toBe("quicklook-previous");
        expect(viewerKeyAction(key("ArrowDown"), q)).toBe("quicklook-next");
        expect(viewerKeyAction(key("ArrowUp"), q)).toBe("quicklook-previous");
        expect(viewerKeyAction(key(" "), q)).toBe("quicklook-close");
        expect(viewerKeyAction(key("Escape"), q)).toBe("quicklook-close");
        expect(viewerKeyAction(key("x"), q)).toBe("none");
    });

    it("closes the quick look first, then the pane, and otherwise leaves Escape to the library", () => {
        expect(viewerKeyAction(key("Escape"), { ...base, quickLook: true, paneOpen: true })).toBe("quicklook-close");
        expect(viewerKeyAction(key("Escape"), { ...base, paneOpen: true })).toBe("pane-close");
        expect(viewerKeyAction(key("Escape"), base)).toBe("none");
    });

    it("drives the zoom of an image with the modified plus, minus and zero", () => {
        const z = { ...base, zoomable: true };
        expect(viewerKeyAction(key("+", { metaKey: true }), z)).toBe("zoom-in");
        expect(viewerKeyAction(key("=", { ctrlKey: true }), z)).toBe("zoom-in");
        expect(viewerKeyAction(key("-", { metaKey: true }), z)).toBe("zoom-out");
        expect(viewerKeyAction(key("0", { metaKey: true }), z)).toBe("zoom-fit");
        expect(viewerKeyAction(key("+", { metaKey: true }), base)).toBe("none");
        expect(viewerKeyAction(key("+"), z)).toBe("none");
        expect(viewerKeyAction(key("ArrowDown", { metaKey: true }), z)).toBe("none");
    });

    it("finds the neighbour of an id without leaving the list", () => {
        const order = ["a", "b", "c"];
        expect(neighborId(order, "b", 1)).toBe("c");
        expect(neighborId(order, "b", -1)).toBe("a");
        expect(neighborId(order, "c", 1)).toBe("c");
        expect(neighborId(order, "a", -1)).toBe("a");
        expect(neighborId(order, "zz", 1)).toBe("zz");
        expect(neighborId([], "a", 1)).toBe("a");
    });
});

describe("the side column", () => {
    it("reads a ticket's title from the name of its folder", () => {
        expect(ticketTitleFromFolder("2969-work-folder", 2969)).toBe("work folder");
        expect(ticketTitleFromFolder("/p/.molten/work/2969-dossier_de_travail", 2969)).toBe("dossier de travail");
        expect(ticketTitleFromFolder("2969-work-folder", 0)).toBe("work folder");
        expect(ticketTitleFromFolder("2969-work-folder", 1234)).toBe("");
        expect(ticketTitleFromFolder("misc/2026-12-15", 0)).toBe("");
        expect(ticketTitleFromFolder("", 2969)).toBe("");
        expect(ticketTitleFromFolder("misc", 0)).toBe("");
    });
});
