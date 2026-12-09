// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The public notes of a release as the GitHub release body carries them (FR-REL-003): the markdown of
// releases/<tag>.md after its front matter, then the same notes in each language of versions.notelanguages (#2834)
// under a heading that names the language and carries its code, `## Français <!-- notes:fr -->`. UPSTREAM.md, "Release
// notes", says why: the app's update notification splits the body at those headings
// (frontend/moltenterm-shell/update/release-feed.ts), and a 1.0.0 app, which knows nothing of them, shows the English
// notes first and reads the heading as a title with nothing under it. The Go reader is
// pkg/molten/release/notes_format.go, the app's catalog frontend/moltenterm-shell/releases.
//
//   node scripts/moltenterm-release-notes-body.mjs releases/v1.0.0.md          prints the release body's notes
//   node scripts/moltenterm-release-notes-body.mjs --draft releases/v1.0.0.md  exits 0 when marked draft: true, else 1
//   node scripts/moltenterm-release-notes-body.mjs --check releases/v1.0.0.md  exits 1, naming each file that a release
//                                                                              must not ship: a draft, or a declared
//                                                                              language that is missing or empty
//
// The other languages come from `versions.notelanguages` in .molten/project.json (--project <file> to name another),
// each in the file named like the reference with the language before its extension: releases/v1.0.0.fr.md.

/* global console, process */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const KeyLine = /^([a-z][a-z0-9]*)\s*:\s*(.*?)\s*$/;
const LanguageCode = /^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/;
const DefaultProject = ".molten/project.json";

export function parseReleaseNotes(text) {
  const normalized = text.replace(/\r\n/g, "\n").replace(new RegExp("^" + String.fromCharCode(0xfeff)), "");
  if (!normalized.startsWith("---\n")) {
    return { front: {}, body: normalized };
  }
  const lines = normalized.slice(4).split("\n");
  const front = {};
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].trim() === "---") {
      return {
        front,
        body: lines
          .slice(i + 1)
          .join("\n")
          .replace(/^\n+/, ""),
      };
    }
    const m = KeyLine.exec(lines[i]);
    if (m) {
      front[m[1]] = m[2].replace(/^["']|["']$/g, "");
    }
  }
  return { front: {}, body: normalized };
}

export function isDraft(front) {
  return ["true", "yes", "1"].includes(String(front.draft ?? "").toLowerCase());
}

// releases/v1.0.0.md in "fr": releases/v1.0.0.fr.md (the same rule as molten.NotesLanguagePath in Go).
export function languagePath(referencePath, language) {
  const ext = path.extname(referencePath);
  return referencePath.slice(0, referencePath.length - ext.length) + "." + language + ext;
}

// The languages a project declares for its notes, in order; none for a project file that says nothing of them.
export function declaredLanguages(projectText) {
  let project;
  try {
    project = JSON.parse(projectText);
  } catch {
    return [];
  }
  const list = project?.versions?.notelanguages;
  return Array.isArray(list) ? list.filter((code) => typeof code === "string" && LanguageCode.test(code)) : [];
}

// A language named in itself, with a capital: "Français". The code stands for a name the runtime does not know.
export function languageName(language) {
  let name = "";
  try {
    name = new Intl.DisplayNames([language], { type: "language" }).of(language) ?? "";
  } catch {
    name = "";
  }
  if (!name || name === language) {
    return language;
  }
  return name.charAt(0).toLocaleUpperCase(language) + name.slice(1);
}

export function languageHeading(language) {
  return `## ${languageName(language)} <!-- notes:${language} -->`;
}

// The notes of the release body: the reference notes first, then each other language under its heading.
export function composeReleaseBody(reference, others) {
  const parts = [reference.trimEnd()];
  for (const { language, body } of others) {
    parts.push(`${languageHeading(language)}\n\n${body.trim()}`);
  }
  return parts.join("\n\n") + "\n";
}

function readNotes(file) {
  let text;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    return null;
  }
  return text.trim() === "" ? null : parseReleaseNotes(text);
}

// What a release must not ship: the notes in a language that is a draft, empty or absent. The reference notes may be
// absent (the release text then says so); a draft is never shipped.
export function releaseNotesProblems(referencePath, languages, read = readNotes) {
  const problems = [];
  const reference = read(referencePath);
  if (reference != null && isDraft(reference.front)) {
    problems.push(
      `${referencePath} is marked draft: true: its notes were never finished (molten release finalize refuses them)`
    );
  }
  for (const language of languages) {
    const file = languagePath(referencePath, language);
    const notes = read(file);
    if (notes == null) {
      problems.push(
        `${file} is missing or empty: ${language} is a language of versions.notelanguages, so the notes must exist in it (molten release notes --translate)`
      );
    } else if (isDraft(notes.front)) {
      problems.push(
        `${file} is marked draft: true: its translation was never finished (molten release finalize refuses it)`
      );
    }
  }
  return problems;
}

function projectLanguages(project) {
  try {
    return declaredLanguages(fs.readFileSync(project, "utf8"));
  } catch {
    return [];
  }
}

function main() {
  const args = process.argv.slice(2);
  let mode = "body";
  let project = DefaultProject;
  let file = "";
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--draft" || args[i] === "--check") {
      mode = args[i].slice(2);
    } else if (args[i] === "--project") {
      project = args[++i] ?? "";
    } else {
      file = args[i];
    }
  }
  if (!file || !project) {
    console.error(
      "usage: moltenterm-release-notes-body.mjs [--draft|--check] [--project <project.json>] <releases/vX.Y.Z.md>"
    );
    process.exit(2);
  }
  if (mode === "draft") {
    process.exit(isDraft(parseReleaseNotes(fs.readFileSync(file, "utf8")).front) ? 0 : 1);
  }
  const languages = projectLanguages(project);
  if (mode === "check") {
    const problems = releaseNotesProblems(file, languages);
    for (const problem of problems) {
      console.log(process.env.GITHUB_ACTIONS === "true" ? `::error::${problem}` : problem);
    }
    process.exit(problems.length > 0 ? 1 : 0);
  }
  const reference = parseReleaseNotes(fs.readFileSync(file, "utf8"));
  const others = [];
  for (const language of languages) {
    const notes = readNotes(languagePath(file, language));
    if (notes != null && !isDraft(notes.front)) {
      others.push({ language, body: notes.body });
    }
  }
  process.stdout.write(composeReleaseBody(reference.body, others));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  main();
}
