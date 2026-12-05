// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { notesIn } from "../releases/notes-language";
import {
    GithubRelease,
    notesAsText,
    offerNotes,
    pickReleaseOffer,
    releaseNotesByLanguage,
    ReleaseNotesMaxChars,
    releaseNotesOf,
    splitReleaseNotes,
} from "./release-feed";

// The release notes in every interface language (#2834): the GitHub release body is the English notes, then each other
// language under a heading that carries its code, then the install text.

const Rules = { tagprefix: "v", firstpublic: "1.0.0" };
const Root = path.resolve(__dirname, "../../..");
const BodyScript = path.join(Root, "scripts/moltenterm-release-notes-body.mjs");

const English = "## What this version brings\n\nMoltenTerm starts faster.\n\n- Opening a tab takes less.\n";
const French = "## Ce qu'apporte cette version\n\nMoltenTerm démarre plus vite.\n\n- Ouvrir un onglet prend moins.\n";
const Install = "\n## Install\n\n- **macOS**: open the dmg.\n";
const Body = `${English}\n## Français <!-- notes:fr -->\n\n${French}${Install}`;

function release(tag: string, body: string): GithubRelease {
    return {
        tag_name: tag,
        prerelease: false,
        draft: false,
        html_url: `https://github.com/DiamondForgeFr/moltenterm/releases/tag/${tag}`,
        body,
        published_at: "2026-12-05T10:00:00Z",
    };
}

// What the 1.0.0 app does with a release body, copied as it shipped (release-feed.ts at v1.0.0): it cuts the body at the
// install heading and at 600 characters, and shows the headings as labels. It knows nothing of language headings.
function releaseNotesOf100(body: string): string {
    let text = (body ?? "").replace(/\r\n/g, "\n");
    const install = /^##\s+Install\b/m.exec(text);
    if (install) {
        text = text.slice(0, install.index);
    }
    text = text.trim();
    if (text.length <= 600) {
        return text;
    }
    const cut = text.lastIndexOf("\n", 600);
    return text.slice(0, cut > 300 ? cut : 600).trimEnd() + "\n…";
}

function notesAsText100(notes: string): string {
    const sections: string[] = [];
    let label = "";
    let items: string[] = [];
    const flush = () => {
        if (items.length > 0) {
            sections.push(`${label ? `${label}: ` : ""}${items.join("; ")}.`.replace(/([.!?…])\.$/, "$1"));
        }
        items = [];
    };
    for (const raw of (notes ?? "").split("\n")) {
        const line = raw.trim();
        if (line === "") {
            continue;
        }
        const heading = /^#{1,6}\s+(.*)$/.exec(line);
        if (heading) {
            flush();
            label = heading[1].trim();
            continue;
        }
        const text = line
            .replace(/^[-*+]\s+|^\d+\.\s+/, "")
            .replace(/[*_`]/g, "")
            .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
            .trim();
        if (text) {
            items.push(text.replace(/[.;]$/, ""));
        }
    }
    flush();
    return sections.join(" ");
}

const Projects: string[] = [];

afterAll(() => {
    for (const dir of Projects) {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

// The body release.yml writes for a project that declares French, made by the script itself.
function bodyOf(files: Record<string, string>): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "release-feed-languages-"));
    Projects.push(dir);
    fs.mkdirSync(path.join(dir, "releases"));
    fs.mkdirSync(path.join(dir, ".molten"));
    fs.writeFileSync(path.join(dir, ".molten/project.json"), '{"versions":{"notelanguages":["fr"]}}');
    for (const [name, text] of Object.entries(files)) {
        fs.writeFileSync(path.join(dir, "releases", name), text);
    }
    return execFileSync(process.execPath, [BodyScript, "releases/v1.0.1.md"], { cwd: dir, encoding: "utf8" });
}

describe("the notes of each language in a release body", () => {
    it("splits the body at the language headings, the install text left out", () => {
        const split = splitReleaseNotes(Body);
        expect(split.reference.trim()).toBe(English.trim());
        expect(Object.keys(split.others)).toEqual(["fr"]);
        expect(split.others.fr.trim()).toBe(French.trim());
    });

    it("reads a body of one language as it always did", () => {
        const body = `${English}${Install}`;
        expect(splitReleaseNotes(body)).toEqual({ reference: `${English}\n`, others: {} });
        expect(releaseNotesOf(body)).toBe(English.trim());
        expect(releaseNotesByLanguage(body)).toBeUndefined();
        expect(releaseNotesOf("Hello\r\n\r\n## Install\r\nxattr")).toBe("Hello");
    });

    it("keeps English as the reference notes of the offer and gives each other language its own, cut the same way", () => {
        expect(releaseNotesOf(Body)).toBe(English.trim());
        expect(releaseNotesByLanguage(Body)).toEqual({ fr: French.trim() });
        const long = `## Ce qu'apporte\n\n${"- une ligne assez longue pour remplir\n".repeat(40)}`;
        const cut = releaseNotesByLanguage(`${English}\n## Français <!-- notes:fr -->\n\n${long}${Install}`).fr;
        expect(cut.length).toBeLessThanOrEqual(ReleaseNotesMaxChars + 2);
        expect(cut.endsWith("\n…")).toBe(true);
    });

    it("reads several languages, the first heading of a language winning, and any heading level", () => {
        const body = `${English}\n# Deutsch <!--notes:de-->\n\nDeutsch.\n\n### Português <!-- notes:pt-br -->\n\nPortuguês.\n\n## Français <!-- notes:fr -->\n\nUn.\n\n## Français <!-- notes:fr -->\n\nDeux.\n`;
        expect(releaseNotesByLanguage(body)).toEqual({ de: "Deutsch.", "pt-br": "Português.", fr: "Un." });
        expect(releaseNotesOf(body)).toBe(English.trim());
    });

    it("takes a comment that is not a language heading for text", () => {
        const body = `${English}\nA line <!-- notes:fr --> in the middle.\n`;
        expect(releaseNotesByLanguage(body)).toBeUndefined();
        expect(releaseNotesOf(body)).toContain("in the middle");
    });

    it("puts the other languages on the offer, and only when the release has them", () => {
        const offer = pickReleaseOffer([release("v1.0.1", Body)], false, "1.0.0", Rules);
        expect(offer.notes).toBe(English.trim());
        expect(offer.localized).toEqual({ fr: French.trim() });
        const english = pickReleaseOffer([release("v1.0.1", `${English}${Install}`)], false, "1.0.0", Rules);
        expect(english.notes).toBe(English.trim());
        expect("localized" in english).toBe(false);
    });

    it("shows the notification the notes in the interface language, English when the language has none", () => {
        const offer = pickReleaseOffer([release("v1.0.1", Body)], false, "1.0.0", Rules);
        expect(offerNotes(offer, "en")).toBe(English.trim());
        expect(offerNotes(offer, "fr")).toBe(French.trim());
        expect(offerNotes(offer, "fr-CA")).toBe(French.trim());
        expect(offerNotes(offer, "FR")).toBe(French.trim());
        expect(offerNotes(offer, "de")).toBe(English.trim());
        expect(offerNotes(offer, "")).toBe(English.trim());
        expect(offerNotes(null, "fr")).toBe("");
        expect(notesAsText(offerNotes(offer, "fr"))).toBe(
            "Ce qu'apporte cette version: MoltenTerm démarre plus vite; Ouvrir un onglet prend moins."
        );
        expect(notesIn("English", { fr: "  " }, "fr")).toBe("English");
    });
});

describe("a 1.0.0 app reading a body that carries two languages", () => {
    it("shows the English notes first, with no trace of the heading, when they fill the notification", () => {
        const body = bodyOf({
            "v1.0.1.md": fs.readFileSync(path.join(Root, "releases/v1.0.0.md"), "utf8"),
            "v1.0.1.fr.md": fs.readFileSync(path.join(Root, "releases/v1.0.0.fr.md"), "utf8"),
        });
        expect(body).toContain("## Français <!-- notes:fr -->");
        const shown = releaseNotesOf100(`${body}${Install}`);
        expect(shown.startsWith("## What this version brings")).toBe(true);
        expect(shown.length).toBeLessThanOrEqual(602);
        expect(shown).not.toContain("notes:fr");
        expect(shown).not.toContain("Ce qu'apporte");
        const text = notesAsText100(shown);
        expect(text.startsWith("What this version brings: MoltenTerm 1.0.0 is the first public release")).toBe(true);
        expect(text).not.toContain("<!--");
    });

    it("reads the heading as a title with nothing under it when the English notes are short: both languages, no marker", () => {
        const body = bodyOf({
            "v1.0.1.md": `---\ndate: 2026-12-05\n---\n\n${English}`,
            "v1.0.1.fr.md": `---\ndate: 2026-12-05\n---\n\n${French}`,
        });
        const shown = releaseNotesOf100(`${body}${Install}`);
        expect(shown).toContain("Ce qu'apporte cette version");
        const text = notesAsText100(shown);
        expect(text).toBe(
            "What this version brings: MoltenTerm starts faster; Opening a tab takes less. Ce qu'apporte cette version: MoltenTerm démarre plus vite; Ouvrir un onglet prend moins."
        );
    });

    it("is read by this app as the notes in each language", () => {
        const body = bodyOf({
            "v1.0.1.md": fs.readFileSync(path.join(Root, "releases/v1.0.0.md"), "utf8"),
            "v1.0.1.fr.md": fs.readFileSync(path.join(Root, "releases/v1.0.0.fr.md"), "utf8"),
        });
        const offer = pickReleaseOffer([release("v1.0.1", `${body}${Install}`)], false, "1.0.0", Rules);
        expect(offer.notes.startsWith("## What this version brings")).toBe(true);
        expect(offer.localized.fr.startsWith("## Ce qu'apporte cette version")).toBe(true);
        expect(offerNotes(offer, "fr")).toBe(offer.localized.fr);
        expect(offerNotes(offer, "en")).toBe(offer.notes);
        expect(offer.notes).not.toContain("Français");
        expect(offer.localized.fr).not.toContain("What this version brings");
    });
});
