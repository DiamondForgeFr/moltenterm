// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

/* global process */

import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import {
  composeReleaseBody,
  declaredLanguages,
  isDraft,
  languageHeading,
  languageName,
  languagePath,
  parseReleaseNotes,
  releaseNotesProblems,
} from "./moltenterm-release-notes-body.mjs";

const Script = path.join(path.dirname(fileURLToPath(import.meta.url)), "moltenterm-release-notes-body.mjs");

const Projects = [];

afterAll(() => {
  for (const dir of Projects) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function makeProject(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "notes-body-"));
  Projects.push(dir);
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), text);
  }
  return dir;
}

function run(dir, args) {
  return spawnSync(process.execPath, [Script, ...args], { cwd: dir, encoding: "utf8" });
}

describe("release notes body", () => {
  it("drops the front matter and reads its keys", () => {
    const notes = parseReleaseNotes("---\ndate: 2026-10-20\ndraft: true\n---\n\n## New\n\n- A thing\n");
    expect(notes.front).toEqual({ date: "2026-10-20", draft: "true" });
    expect(notes.body).toBe("## New\n\n- A thing\n");
    expect(isDraft(notes.front)).toBe(true);
  });

  it("keeps a file without front matter, or with an unclosed one, as it is", () => {
    expect(parseReleaseNotes("## New\n").body).toBe("## New\n");
    expect(parseReleaseNotes("---\nnever closed\n").body).toBe("---\nnever closed\n");
    expect(isDraft(parseReleaseNotes("---\ndate: 2026-10-20\n---\n- x\n").front)).toBe(false);
  });
});

describe("release notes in every language (#2834)", () => {
  it("names a language's file beside the reference, as the Go reader does", () => {
    expect(languagePath("releases/v1.0.1.md", "fr")).toBe("releases/v1.0.1.fr.md");
    expect(languagePath("releases/v1.0.1-3.md", "pt-br")).toBe("releases/v1.0.1-3.pt-br.md");
    expect(languagePath("NOTES", "fr")).toBe("NOTES.fr");
  });

  it("reads the declared languages and ignores anything that cannot be part of a file name", () => {
    expect(declaredLanguages('{"versions":{"notelanguages":["fr","pt-br"]}}')).toEqual(["fr", "pt-br"]);
    expect(declaredLanguages('{"versions":{"notelanguages":["FR","../x","fr/b",3,"de"]}}')).toEqual(["de"]);
    expect(declaredLanguages('{"versions":{}}')).toEqual([]);
    expect(declaredLanguages("not json")).toEqual([]);
  });

  it("heads each other language with its name in itself and its code", () => {
    expect(languageName("fr")).toBe("Français");
    expect(languageName("de")).toBe("Deutsch");
    expect(languageHeading("fr")).toBe("## Français <!-- notes:fr -->");
    expect(languageName("zzzz")).toBe("zzzz");
  });

  it("composes the reference notes first, then each language under its heading", () => {
    const body = composeReleaseBody("## What this version brings\n\nText.\n\n", [
      { language: "fr", body: "## Ce qu'apporte cette version\n\nTexte.\n" },
    ]);
    expect(body).toBe(
      "## What this version brings\n\nText.\n\n## Français <!-- notes:fr -->\n\n## Ce qu'apporte cette version\n\nTexte.\n"
    );
    expect(composeReleaseBody("## One\n", [])).toBe("## One\n");
  });

  it("names every file a release must not ship, and lets a missing reference file be said by the release text", () => {
    const files = {
      "releases/v1.md": "---\ndraft: true\n---\n- a\n",
      "releases/v1.fr.md": "---\ndate: 2026-12-05\n---\n- a\n",
      "releases/v1.de.md": "---\ndraft: yes\n---\n- a\n",
    };
    const read = (file) => (files[file] == null ? null : parseReleaseNotes(files[file]));
    const problems = releaseNotesProblems("releases/v1.md", ["fr", "de", "es"], read);
    expect(problems).toHaveLength(3);
    expect(problems[0]).toContain("releases/v1.md is marked draft: true");
    expect(problems[1]).toContain("releases/v1.de.md is marked draft: true");
    expect(problems[2]).toContain("releases/v1.es.md is missing or empty");
    expect(releaseNotesProblems("releases/none.md", [], read)).toEqual([]);
  });

  it("prints the notes of every declared language, English first, and only those fit to ship", () => {
    const dir = makeProject({
      ".molten/project.json": '{"versions":{"notelanguages":["fr","de"]}}',
      "releases/v1.0.1.md": "---\ndate: 2026-12-05\n---\n\n## What this version brings\n\nEnglish.\n",
      "releases/v1.0.1.fr.md": "---\ndate: 2026-12-05\n---\n\n## Ce qu'apporte cette version\n\nFrançais.\n",
      "releases/v1.0.1.de.md": "---\ndraft: true\n---\n\n## Das bringt diese Version\n\nDeutsch.\n",
    });
    const result = run(dir, ["releases/v1.0.1.md"]);
    expect(result.status).toBe(0);
    expect(result.stdout).toBe(
      "## What this version brings\n\nEnglish.\n\n## Français <!-- notes:fr -->\n\n## Ce qu'apporte cette version\n\nFrançais.\n"
    );
  });

  it("prints the reference notes alone for a project that declares no other language", () => {
    const dir = makeProject({
      ".molten/project.json": '{"versions":{"notes":"releases/{tag}.md"}}',
      "releases/v1.0.1.md": "---\ndate: 2026-12-05\n---\n\n## What this version brings\n\nEnglish.\n",
      "releases/v1.0.1.fr.md": "## Français.\n",
    });
    expect(run(dir, ["releases/v1.0.1.md"]).stdout).toBe("## What this version brings\n\nEnglish.\n");
    expect(run(dir, ["--draft", "releases/v1.0.1.md"]).status).toBe(1);
  });

  it("refuses, as a workflow annotation, a declared language that is missing or a draft", () => {
    const dir = makeProject({
      ".molten/project.json": '{"versions":{"notelanguages":["fr"]}}',
      "releases/v1.0.1.md": "---\ndate: 2026-12-05\n---\n\n- English.\n",
    });
    const missing = spawnSync(process.execPath, [Script, "--check", "releases/v1.0.1.md"], {
      cwd: dir,
      encoding: "utf8",
      env: { ...process.env, GITHUB_ACTIONS: "true" },
    });
    expect(missing.status).toBe(1);
    expect(missing.stdout).toContain("::error::releases/v1.0.1.fr.md is missing or empty");
    fs.writeFileSync(path.join(dir, "releases/v1.0.1.fr.md"), "---\ndraft: true\n---\n\n- Français.\n");
    expect(run(dir, ["--check", "releases/v1.0.1.md"]).stdout).toContain("releases/v1.0.1.fr.md is marked draft: true");
    fs.writeFileSync(path.join(dir, "releases/v1.0.1.fr.md"), "---\ndate: 2026-12-05\n---\n\n- Français.\n");
    expect(run(dir, ["--check", "releases/v1.0.1.md"])).toMatchObject({ status: 0, stdout: "" });
  });

  it("composes the real v1.0.0 pair, English first", () => {
    const project = makeProject({ ".molten/project.json": '{"versions":{"notelanguages":["fr"]}}' });
    const output = execFileSync(
      process.execPath,
      [Script, "--project", path.join(project, ".molten/project.json"), "releases/v1.0.0.md"],
      { cwd: path.resolve(path.dirname(Script), ".."), encoding: "utf8" }
    );
    expect(output.indexOf("## What this version brings")).toBe(0);
    expect(output.indexOf("## Français <!-- notes:fr -->")).toBeGreaterThan(
      output.indexOf("### Brokk, the browser and updates")
    );
    expect(output).toContain("## Ce qu'apporte cette version");
  });
});
